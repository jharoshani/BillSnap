from datetime import UTC, datetime
from decimal import Decimal

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException

from app.balance_service import public_balance
from app.db import get_database, utcnow
from app.dependencies import get_current_user
from app.group_service import get_invite_details, issue_invite, join_invite, require_group_member
from app.schemas import GroupCreate, InviteAccept, InviteCreate

router = APIRouter(tags=["groups"])


def public_group(group: dict, role: str | None = None) -> dict:
    result = {
        "id": str(group["_id"]),
        "name": group["name"],
        "created_at": group["created_at"].isoformat(),
    }
    if role:
        result["role"] = role
    return result

@router.get("/groups")
async def list_groups(user: dict = Depends(get_current_user)):
    database = get_database()
    memberships = await database.memberships.find({"user_id": str(user["_id"])}).to_list(length=None)
    group_ids = [item["group_id"] for item in memberships]
    groups = await database.groups.find({"_id": {"$in": group_ids}}).to_list(length=None)
    role_by_group = {str(item["group_id"]): item["role"] for item in memberships}
    result = []
    for group in sorted(groups, key=lambda item: item["created_at"], reverse=True):
        group_data = public_group(group, role_by_group.get(str(group["_id"])))
        balance = await public_balance(group["_id"], str(user["_id"]))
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
        "user_id": str(user["_id"]),
        "role": "owner",
        "joined_at": now,
    })
    results = []
    seen = {user["email"]}
    for raw_email in payload.member_emails:
        email = str(raw_email).strip().lower()
        if email in seen:
            continue
        seen.add(email)
        results.append(await issue_invite(group["_id"], email, str(user["_id"])))
    return {"group": public_group(group, "owner"), "invites": results}


@router.get("/groups/{group_id}")
async def get_group(group_id: str, user: dict = Depends(get_current_user)):
    group = await require_group_member(group_id, str(user["_id"]))
    member = await get_database().memberships.find_one({
        "group_id": group["_id"],
        "user_id": str(user["_id"]),
    })
    return {"group": public_group(group, member["role"])}


@router.get("/groups/{group_id}/members")
async def list_members(group_id: str, user: dict = Depends(get_current_user)):
    group = await require_group_member(group_id, str(user["_id"]))
    database = get_database()
    memberships = await database.memberships.find({"group_id": group["_id"]}).to_list(length=None)
    ids = [ObjectId(item["user_id"]) for item in memberships if ObjectId.is_valid(item["user_id"])]
    users = await database.users.find({"_id": {"$in": ids}}).to_list(length=None)
    by_id = {str(item["_id"]): item for item in users}
    members = [
        {
            "id": item["user_id"],
            "email": by_id.get(item["user_id"], {}).get("email", ""),
            "display_name": by_id.get(item["user_id"], {}).get("display_name", "Member"),
            "role": item["role"],
        }
        for item in memberships
    ]
    invitations = await database.invitations.find({
        "group_id": group["_id"],
        "joined_at": None,
        "expires_at": {"$gt": utcnow()},
    }).to_list(length=None)
    pending = [
        {
            "id": str(invite["_id"]),
            "email": invite["email"],
            "expires_at": invite["expires_at"].isoformat(),
        }
        for invite in invitations
    ]
    return {"members": members, "pending_invites": pending}


@router.post("/groups/{group_id}/invites", status_code=201)
async def create_group_invite(
    group_id: str,
    payload: InviteCreate,
    user: dict = Depends(get_current_user),
):
    group = await require_group_member(group_id, str(user["_id"]))
    result = await issue_invite(group["_id"], str(payload.email), str(user["_id"]))
    return result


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
    return await public_balance(group["_id"], str(user["_id"]))


@router.post("/groups/{group_id}/settle")
async def settle_user(group_id: str, user: dict = Depends(get_current_user)):
    group = await require_group_member(group_id, str(user["_id"]))
    database = get_database()
    balance = await public_balance(group["_id"], str(user["_id"]))
    transfers = balance["user_transfers"]
    if not transfers:
        return {"settled": [], **await public_balance(group["_id"], str(user["_id"]))}
    now = utcnow()
    created = []
    for transfer in transfers:
        amount_tenths = int(Decimal(transfer["amount"]) * 10)
        settlement = {
            "group_id": group["_id"],
            "from_user_id": transfer["from_user_id"],
            "to_user_id": transfer["to_user_id"],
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
            "from_user_id": transfer["from_user_id"],
            "to_user_id": transfer["to_user_id"],
            "amount": transfer["amount"],
        })
    return {"settled": created, **await public_balance(group["_id"], str(user["_id"]))}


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
