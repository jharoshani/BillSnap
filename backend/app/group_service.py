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
    member = await database.memberships.find_one({"group_id": object_id, "user_id": user_id})
    if member is None:
        raise HTTPException(status_code=404, detail="Group not found.")
    group = await database.groups.find_one({"_id": object_id})
    if group is None:
        raise HTTPException(status_code=404, detail="Group not found.")
    return group


async def issue_invite(group_id: ObjectId, email: str, invited_by: str) -> dict:
    database = get_database()
    normalized_email = email.strip().lower()
    user = await database.users.find_one({"email": normalized_email})
    if user is not None:
        await database.memberships.update_one(
            {"group_id": group_id, "user_id": str(user["_id"])},
            {"$setOnInsert": {"joined_at": utcnow(), "role": "member"}},
            upsert=True,
        )
        return {"email": normalized_email, "joined": True, "invite_url": None}

    token = secrets.token_urlsafe(32)
    created_at = utcnow()
    expires_at = created_at + timedelta(hours=24)
    await database.invitations.insert_one({
        "token_hash": hash_secret(token),
        "group_id": group_id,
        "email": normalized_email,
        "invited_by": invited_by,
        "created_at": created_at,
        "expires_at": expires_at,
        "joined_at": None,
    })
    invite_url = f"{get_settings().frontend_url.rstrip('/')}/join?token={token}"
    return {
        "email": normalized_email,
        "joined": False,
        "invite_url": invite_url,
        "expires_at": expires_at.isoformat(),
    }


async def join_invite(token: str, user: dict) -> str:
    database = get_database()
    invite = await get_valid_invite(token, user["email"])
    await database.memberships.update_one(
        {"group_id": invite["group_id"], "user_id": str(user["_id"])},
        {"$setOnInsert": {"joined_at": utcnow(), "role": "member"}},
        upsert=True,
    )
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
    })
    if invite is None:
        raise HTTPException(status_code=400, detail="This invite link is invalid or expired.")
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
