from datetime import timedelta
import secrets

from bson import ObjectId
from fastapi import HTTPException

from app.db import get_database, utcnow
from app.security import hash_secret
from app.settings import get_settings


def group_id_or_404(group_id: str) -> ObjectId:
    if not ObjectId.is_valid(group_id):
        raise HTTPException(status_code=404, detail="Group not found.")
    return ObjectId(group_id)


async def require_group_member(group_id: str, user_id: str) -> dict:
    database = get_database()
    object_id = group_id_or_404(group_id)
    member = await database.memberships.find_one({
        "group_id": object_id,
        "user_id": user_id,
        "active": {"$ne": False},
    })
    if member is None:
        raise HTTPException(status_code=404, detail="Group not found.")
    group = await database.groups.find_one({"_id": object_id})
    if group is None:
        raise HTTPException(status_code=404, detail="Group not found.")
    return group


async def add_group_member(group_id: ObjectId, email: str) -> dict:
    database = get_database()
    normalized_email = email.strip().lower()
    user = await database.users.find_one({"email": normalized_email})
    existing = await database.memberships.find_one({"group_id": group_id, "email": normalized_email})
    now = utcnow()
    if existing is None and user is not None:
        existing = await database.memberships.find_one({
            "group_id": group_id,
            "user_id": str(user["_id"]),
        })

    member_id = existing.get("member_id") if existing else (str(user["_id"]) if user else f"guest:{ObjectId()}")
    values = {
        "member_id": member_id,
        "email": normalized_email,
        "display_name": user["display_name"] if user else (existing or {}).get("display_name", normalized_email.split("@", 1)[0]),
        "user_id": str(user["_id"]) if user else (existing or {}).get("user_id"),
        "active": True,
        "removed_at": None,
    }
    if existing:
        await database.memberships.update_one({"_id": existing["_id"]}, {"$set": values})
        return {**existing, **values}

    membership = {
        **values,
        "group_id": group_id,
        "role": "member",
        "joined_at": now if user else None,
    }
    result = await database.memberships.insert_one(membership)
    membership["_id"] = result.inserted_id
    return membership


async def issue_invite(group_id: ObjectId, member_id: str, invited_by: str) -> dict:
    database = get_database()
    member = await database.memberships.find_one({
        "group_id": group_id,
        "member_id": member_id,
        "active": {"$ne": False},
    })
    if member is None:
        raise HTTPException(status_code=404, detail="Group member not found.")
    if member.get("user_id"):
        return {"email": member["email"], "joined": True, "invite_url": None}

    created_at = utcnow()
    await database.invitations.update_many(
        {"group_id": group_id, "email": member["email"], "joined_at": None},
        {"$set": {"revoked_at": created_at}},
    )
    token = secrets.token_urlsafe(32)
    expires_at = created_at + timedelta(hours=24)
    await database.invitations.insert_one({
        "token_hash": hash_secret(token),
        "group_id": group_id,
        "member_id": member_id,
        "email": member["email"],
        "invited_by": invited_by,
        "created_at": created_at,
        "expires_at": expires_at,
        "joined_at": None,
    })
    invite_url = f"{get_settings().frontend_url.rstrip('/')}/join?token={token}"
    return {
        "email": member["email"],
        "joined": False,
        "invite_url": invite_url,
        "expires_at": expires_at.isoformat(),
    }


async def join_invite(token: str, user: dict) -> str:
    database = get_database()
    invite = await get_valid_invite(token, user["email"])
    member_query = {"group_id": invite["group_id"]}
    if invite.get("member_id"):
        member_query["member_id"] = invite["member_id"]
    else:
        member_query["email"] = user["email"]
    member = await database.memberships.find_one(member_query)
    if member and member.get("active") is False:
        raise HTTPException(status_code=400, detail="This invite is no longer active.")
    if member is None:
        member = await add_group_member(invite["group_id"], user["email"])
    linked = await database.memberships.update_one(
        {"_id": member["_id"], "active": {"$ne": False}},
        {"$set": {
            "user_id": str(user["_id"]),
            "display_name": user["display_name"],
            "email": user["email"],
            "active": True,
            "joined_at": utcnow(),
            "removed_at": None,
        }},
    )
    if linked.matched_count == 0:
        raise HTTPException(status_code=400, detail="This invite is no longer active.")
    await database.invitations.update_one(
        {"_id": invite["_id"]},
        {"$set": {"joined_at": utcnow()}},
    )
    return str(invite["group_id"])


async def get_valid_invite(token: str, email: str) -> dict:
    invite = await find_invite(token)
    if invite["email"] != email.strip().lower():
        raise HTTPException(
            status_code=400,
            detail=f"This invite was issued to {invite['email']}. Continue with that email address.",
        )
    return invite


async def find_invite(token: str) -> dict:
    invite = await get_database().invitations.find_one({
        "token_hash": hash_secret(token),
        "expires_at": {"$gt": utcnow()},
        "revoked_at": {"$exists": False},
    })
    if invite is None:
        raise HTTPException(status_code=400, detail="This invite link is invalid or expired.")
    if invite.get("member_id"):
        member = await get_database().memberships.find_one({
            "group_id": invite["group_id"],
            "member_id": invite["member_id"],
            "active": {"$ne": False},
        })
        if member is None:
            raise HTTPException(status_code=400, detail="This invite link is no longer active.")
    return invite


async def get_invite_details(token: str) -> dict:
    database = get_database()
    invite = await find_invite(token)
    group = await database.groups.find_one({"_id": invite["group_id"]})
    if group is None:
        raise HTTPException(status_code=400, detail="The group for this invite no longer exists.")
    return {
        "email": invite["email"],
        "group_name": group["name"],
        "expires_at": invite["expires_at"].isoformat(),
    }
