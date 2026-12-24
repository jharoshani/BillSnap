from decimal import Decimal, InvalidOperation

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Query

from app.db import get_database, utcnow
from app.dependencies import get_current_user
from app.balance_service import public_balance
from app.group_service import require_group_member
from app.schemas import ExpenseInput
from app.time_utils import current_local_date

router = APIRouter(prefix="/groups/{group_id}/expenses", tags=["expenses"])


def to_amount_tenths(amount: Decimal) -> int:
    try:
        tenths = amount * 10
    except InvalidOperation as exc:
        raise HTTPException(status_code=422, detail="Amount must be a valid number.") from exc
    if tenths != tenths.to_integral_value() or tenths <= 0:
        raise HTTPException(status_code=422, detail="Amount must be positive and use at most one decimal place.")
    return int(tenths)


def public_expense(expense: dict, names: dict[str, str]) -> dict:
    paid_by_member_id = expense.get("paid_by_member_id", expense.get("paid_by_id"))
    return {
        "id": str(expense["_id"]),
        "group_id": str(expense["group_id"]),
        "topic": expense["topic"],
        "date": expense["date"],
        "amount": f"{Decimal(expense['amount_tenths']) / 10:.1f}",
        "paid_by_member_id": paid_by_member_id,
        "paid_by_name": names.get(paid_by_member_id, "Member"),
        "splits": [
            {
                "member_id": item.get("member_id", item.get("user_id")),
                "display_name": names.get(item.get("member_id", item.get("user_id")), "Member"),
                "shares": item["shares"],
            }
            for item in expense["splits"]
        ],
        "created_by": expense["created_by"],
        "created_at": expense["created_at"].isoformat(),
        "updated_at": expense["updated_at"].isoformat(),
    }


async def member_names(group_id: ObjectId) -> tuple[set[str], dict[str, str]]:
    database = get_database()
    members = await database.memberships.find({"group_id": group_id}).to_list(length=None)
    user_ids = [
        ObjectId(item["user_id"])
        for item in members
        if item.get("user_id") and ObjectId.is_valid(item["user_id"])
    ]
    users = await database.users.find({"_id": {"$in": user_ids}}).to_list(length=None)
    names = {
        item.get("member_id", item.get("user_id")): item.get("display_name", "Member")
        for item in members
    }
    member_by_user_id = {
        item.get("user_id"): item.get("member_id", item.get("user_id"))
        for item in members if item.get("user_id")
    }
    for user in users:
        names[member_by_user_id[str(user["_id"])]] = user["display_name"]
    active_member_ids = {
        item.get("member_id", item.get("user_id"))
        for item in members if item.get("active") is not False
    }
    return active_member_ids, names


async def normalized_expense(
    payload: ExpenseInput,
    group_id: ObjectId,
    existing_member_ids: set[str] | None = None,
) -> dict:
    member_ids, _ = await member_names(group_id)
    member_ids.update(existing_member_ids or set())
    if payload.paid_by_member_id not in member_ids:
        raise HTTPException(status_code=422, detail="The payer must be a member of this group.")
    if any(split.member_id not in member_ids for split in payload.splits):
        raise HTTPException(status_code=422, detail="Every split participant must be a member of this group.")
    if payload.date > current_local_date():
        raise HTTPException(status_code=422, detail="Expense date cannot be in the future.")
    return {
        "topic": payload.topic,
        "date": payload.date.isoformat(),
        "amount_tenths": to_amount_tenths(payload.amount),
        "paid_by_member_id": payload.paid_by_member_id,
        "splits": [split.model_dump() for split in payload.splits],
    }


async def record_event(group_id: ObjectId, user: dict, event_type: str, summary: str, expense_id: str):
    await get_database().events.insert_one({
        "group_id": group_id,
        "actor_id": str(user["_id"]),
        "actor_name": user["display_name"],
        "event_type": event_type,
        "summary": summary,
        "expense_id": expense_id,
        "created_at": utcnow(),
    })


@router.get("")
async def list_expenses(
    group_id: str,
    page: int = Query(default=1, ge=1),
    user: dict = Depends(get_current_user),
):
    group = await require_group_member(group_id, str(user["_id"]))
    database = get_database()
    query = {"group_id": group["_id"]}
    total = await database.expenses.count_documents(query)
    expenses = await database.expenses.find(query).sort(
        [("date", -1), ("created_at", -1)]
    ).skip((page - 1) * 20).limit(20).to_list(length=20)
    _, names = await member_names(group["_id"])
    return {
        "expenses": [public_expense(expense, names) for expense in expenses],
        "page": page,
        "page_size": 20,
        "total": total,
        "pages": (total + 19) // 20,
    }


@router.post("", status_code=201)
async def create_expense(
    group_id: str,
    payload: ExpenseInput,
    user: dict = Depends(get_current_user),
):
    group = await require_group_member(group_id, str(user["_id"]))
    database = get_database()
    values = await normalized_expense(payload, group["_id"])
    now = utcnow()
    expense = {
        **values,
        "group_id": group["_id"],
        "created_by": str(user["_id"]),
        "created_at": now,
        "updated_at": now,
    }
    result = await database.expenses.insert_one(expense)
    expense["_id"] = result.inserted_id
    await record_event(
        group["_id"],
        user,
        "expense_created",
        f"{user['display_name']} added “{expense['topic']}”",
        str(result.inserted_id),
    )
    balance = await public_balance(group["_id"])
    _, names = await member_names(group["_id"])
    return {"expense": public_expense(expense, names), "balance": balance}


@router.put("/{expense_id}")
async def update_expense(
    group_id: str,
    expense_id: str,
    payload: ExpenseInput,
    user: dict = Depends(get_current_user),
):
    group = await require_group_member(group_id, str(user["_id"]))
    if not ObjectId.is_valid(expense_id):
        raise HTTPException(status_code=404, detail="Expense not found.")
    database = get_database()
    query = {"_id": ObjectId(expense_id), "group_id": group["_id"]}
    previous = await database.expenses.find_one(query)
    if previous is None:
        raise HTTPException(status_code=404, detail="Expense not found.")
    existing_member_ids = {
        previous.get("paid_by_member_id", previous.get("paid_by_id")),
        *(
            split.get("member_id", split.get("user_id"))
            for split in previous["splits"]
        ),
    }
    values = await normalized_expense(payload, group["_id"], existing_member_ids)
    now = utcnow()
    await database.expenses.update_one(query, {"$set": {**values, "updated_at": now}})
    updated = {**previous, **values, "updated_at": now}
    await record_event(
        group["_id"],
        user,
        "expense_updated",
        f"{user['display_name']} updated “{updated['topic']}”",
        expense_id,
    )
    balance = await public_balance(group["_id"])
    _, names = await member_names(group["_id"])
    return {"expense": public_expense(updated, names), "balance": balance}


@router.delete("/{expense_id}")
async def delete_expense(
    group_id: str,
    expense_id: str,
    user: dict = Depends(get_current_user),
):
    group = await require_group_member(group_id, str(user["_id"]))
    if not ObjectId.is_valid(expense_id):
        raise HTTPException(status_code=404, detail="Expense not found.")
    database = get_database()
    result = await database.expenses.find_one_and_delete({
        "_id": ObjectId(expense_id),
        "group_id": group["_id"],
    })
    if result is None:
        raise HTTPException(status_code=404, detail="Expense not found.")
    await record_event(
        group["_id"],
        user,
        "expense_deleted",
        f"{user['display_name']} deleted “{result['topic']}”",
        expense_id,
    )
    balance = await public_balance(group["_id"])
    return {"balance": balance}
