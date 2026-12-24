from datetime import UTC, datetime
from decimal import Decimal

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException

from app.balance_service import public_balance
from app.db import get_database, utcnow
from app.dependencies import get_current_user
from app.group_service import add_group_member, get_invite_details, issue_invite, join_invite, require_group_member
from app.schemas import GroupCreate, InviteAccept, MemberCreate

router = APIRouter(tags=["groups"])


def public_group(
    group: dict,
    role: str | None = None,
    current_member_id: str | None = None,
) -> dict:
    result = {
        "id": str(group["_id"]),
        "name": group["name"],
        "created_at": group["created_at"].isoformat(),
    }
    if role:
        result["role"] = role
    if current_member_id:
        result["current_member_id"] = current_member_id
    return result


@router.get("/groups")
async def list_groups(user: dict = Depends(get_current_user)):
    database = get_database()
    memberships = await database.memberships.find({
        "user_id": str(user["_id"]),
        "active": {"$ne": False},
    }).to_list(length=None)
    group_ids = [item["group_id"] for item in memberships]
    groups = await database.groups.find({"_id": {"$in": group_ids}}).to_list(length=None)
    role_by_group = {str(item["group_id"]): item["role"] for item in memberships}
    member_id_by_group = {
        str(item["group_id"]): item.get("member_id", item["user_id"])
        for item in memberships
    }
    result = []
    for group in sorted(groups, key=lambda item: item["created_at"], reverse=True):
        group_data = public_group(group, role_by_group.get(str(group["_id"])))
        balance = await public_balance(group["_id"], member_id_by_group[str(group["_id"])])
        group_data["net_amount"] = balance["net_amount"]
        group_data["suggested_transfers"] = balance["user_transfers"]
        result.append(group_data)
    return {"groups": result}


@router.post("/groups", status_code=201)
async def create_group(payload: GroupCreate, user: dict = Depends(get_current_user)):
    database = get_database()
    now = utcnow()
    group = {"name": payload.name, "owner_id": str(user["_id"]), "created_at": now}
    group_result = await database.groups.insert_one(group)
    group["_id"] = group_result.inserted_id
    await database.memberships.insert_one({
        "group_id": group["_id"],
        "member_id": str(user["_id"]),
        "user_id": str(user["_id"]),
        "email": user["email"],
        "display_name": user["display_name"],
        "role": "owner",
        "active": True,
        "joined_at": now,
    })
    seen = {user["email"].strip().lower()}
    for raw_email in payload.member_emails:
        email = str(raw_email).strip().lower()
        if email in seen:
            continue
        seen.add(email)
        await add_group_member(group["_id"], email)
    return {"group": public_group(group, "owner", str(user["_id"]))}


@router.get("/groups/{group_id}")
async def get_group(group_id: str, user: dict = Depends(get_current_user)):
    group = await require_group_member(group_id, str(user["_id"]))
    member = await get_database().memberships.find_one({
        "group_id": group["_id"],
        "user_id": str(user["_id"]),
        "active": {"$ne": False},
    })
    return {"group": public_group(group, member["role"], member.get("member_id", str(user["_id"])))}


@router.get("/groups/{group_id}/members")
async def list_members(group_id: str, user: dict = Depends(get_current_user)):
    group = await require_group_member(group_id, str(user["_id"]))
    database = get_database()
    memberships = await database.memberships.find({
        "group_id": group["_id"],
        "active": {"$ne": False},
    }).to_list(length=None)
    ids = [
        ObjectId(item["user_id"])
        for item in memberships
        if item.get("user_id") and ObjectId.is_valid(item["user_id"])
    ]
    users = await database.users.find({"_id": {"$in": ids}}).to_list(length=None)
    by_id = {str(item["_id"]): item for item in users}
    members = [
        {
            "id": item.get("member_id", item.get("user_id")),
            "email": item.get("email", ""),
            "display_name": by_id.get(item.get("user_id"), {}).get(
                "display_name",
                item.get("display_name", "Member"),
            ),
            "role": item["role"],
            "joined": bool(item.get("user_id")),
        }
        for item in memberships
    ]
    return {"members": members}


@router.post("/groups/{group_id}/members", status_code=201)
async def add_member(
    group_id: str,
    payload: MemberCreate,
    user: dict = Depends(get_current_user),
):
    group = await require_group_member(group_id, str(user["_id"]))
    member = await add_group_member(group["_id"], str(payload.email))
    return {"id": member["member_id"], "email": member["email"], "joined": bool(member.get("user_id"))}


@router.post("/groups/{group_id}/members/{member_id}/invite", status_code=201)
async def create_group_invite(
    group_id: str,
    member_id: str,
    user: dict = Depends(get_current_user),
):
    group = await require_group_member(group_id, str(user["_id"]))
    return await issue_invite(group["_id"], member_id, str(user["_id"]))


@router.delete("/groups/{group_id}/members/{member_id}")
async def remove_member(
    group_id: str,
    member_id: str,
    user: dict = Depends(get_current_user),
):
    group = await require_group_member(group_id, str(user["_id"]))
    database = get_database()
    target = await database.memberships.find_one({
        "group_id": group["_id"],
        "member_id": member_id,
        "active": {"$ne": False},
    })
    if target is None:
        raise HTTPException(status_code=404, detail="Group member not found.")
    if target["role"] == "owner":
        raise HTTPException(status_code=403, detail="The group owner cannot be removed.")
    if target.get("user_id") == str(user["_id"]):
        raise HTTPException(status_code=403, detail="You cannot remove yourself from the group.")

    removed_at = utcnow()
    removal = await database.memberships.update_one(
        {"_id": target["_id"], "active": {"$ne": False}},
        {"$set": {"active": False, "removed_at": removed_at}},
    )
    if removal.modified_count == 0:
        raise HTTPException(status_code=404, detail="Group member not found.")
    await database.invitations.update_many(
        {"group_id": group["_id"], "email": target.get("email"), "joined_at": None},
        {"$set": {"revoked_at": removed_at}},
    )
    target_user = None
    if target.get("user_id") and ObjectId.is_valid(target["user_id"]):
        target_user = await database.users.find_one({"_id": ObjectId(target["user_id"])})
    target_name = target_user["display_name"] if target_user else target.get("display_name", "Member")
    await database.events.insert_one({
        "group_id": group["_id"],
        "actor_id": str(user["_id"]),
        "actor_name": user["display_name"],
        "event_type": "member_removed",
        "summary": f"{user['display_name']} removed {target_name} from the group",
        "created_at": removed_at,
    })
    return {"removed": member_id}


@router.post("/invitations/accept")
async def accept_invitation(payload: InviteAccept, user: dict = Depends(get_current_user)):
    group_id = await join_invite(payload.token, user)
    return {"group_id": group_id}


@router.post("/invitations/lookup")
async def lookup_invitation(payload: InviteAccept):
    return await get_invite_details(payload.token)


@router.get("/groups/{group_id}/balance")
async def get_group_balance(group_id: str, user: dict = Depends(get_current_user)):
    group = await require_group_member(group_id, str(user["_id"]))
    member = await get_database().memberships.find_one({
        "group_id": group["_id"],
        "user_id": str(user["_id"]),
        "active": {"$ne": False},
    })
    return await public_balance(group["_id"], member.get("member_id", str(user["_id"])))


@router.post("/groups/{group_id}/settle")
async def settle_user(group_id: str, user: dict = Depends(get_current_user)):
    group = await require_group_member(group_id, str(user["_id"]))
    database = get_database()
    member = await database.memberships.find_one({
        "group_id": group["_id"],
        "user_id": str(user["_id"]),
        "active": {"$ne": False},
    })
    current_member_id = member.get("member_id", str(user["_id"]))
    balance = await public_balance(group["_id"], current_member_id)
    transfers = balance["user_transfers"]
    if not transfers:
        return {"settled": [], **await public_balance(group["_id"], current_member_id)}
    now = utcnow()
    created = []
    for transfer in transfers:
        amount_tenths = int(Decimal(transfer["amount"]) * 10)
        settlement = {
            "group_id": group["_id"],
            "from_member_id": transfer["from_member_id"],
            "to_member_id": transfer["to_member_id"],
            "amount_tenths": amount_tenths,
            "created_by": str(user["_id"]),
            "created_at": now,
        }
        result = await database.settlements.insert_one(settlement)
        settlement["_id"] = result.inserted_id
        await database.events.insert_one({
            "group_id": group["_id"],
            "actor_id": str(user["_id"]),
            "actor_name": user["display_name"],
            "event_type": "settlement_recorded",
            "summary": f"{transfer['from_name']} paid {transfer['to_name']} ₹{transfer['amount']}",
            "created_at": now,
        })
        created.append({
            "id": str(settlement["_id"]),
            "from_member_id": transfer["from_member_id"],
            "to_member_id": transfer["to_member_id"],
            "amount": transfer["amount"],
        })
    return {"settled": created, **await public_balance(group["_id"], current_member_id)}


@router.get("/groups/{group_id}/events")
async def list_group_events(
    group_id: str,
    limit: int = 50,
    before: str | None = None,
    user: dict = Depends(get_current_user),
):
    group = await require_group_member(group_id, str(user["_id"]))
    if limit < 1 or limit > 100:
        raise HTTPException(status_code=422, detail="Limit must be between 1 and 100.")
    query = {"group_id": group["_id"]}
    if before:
        try:
            cursor_date = datetime.fromisoformat(before.replace("Z", "+00:00"))
        except ValueError as exc:
            raise HTTPException(status_code=422, detail="Invalid event cursor.") from exc
        if cursor_date.tzinfo is None:
            cursor_date = cursor_date.replace(tzinfo=UTC)
        query["created_at"] = {"$lt": cursor_date}
    events = await get_database().events.find(query).sort("created_at", -1).limit(limit).to_list(length=limit)
    return {
        "events": [
            {
                "id": str(event["_id"]),
                "actor_name": event.get("actor_name", "Member"),
                "event_type": event["event_type"],
                "summary": event["summary"],
                "created_at": event["created_at"].isoformat(),
            }
            for event in events
        ]
    }
