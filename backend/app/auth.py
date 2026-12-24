from datetime import timedelta
import secrets

from bson import ObjectId
from bson.errors import InvalidId
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pymongo import ReturnDocument
import httpx

from app.db import get_database, utcnow
from app.dependencies import get_current_user
from app.group_service import get_valid_invite, join_invite
from app.schemas import RequestOtp, UpdateProfile, VerifyOtp
from app.security import create_access_token, hash_secret, new_session_token
from app.settings import get_settings

router = APIRouter(prefix="/auth", tags=["authentication"])


def clean_email(email: str) -> str:
    return email.strip().lower()


def public_user(user: dict) -> dict:
    return {
        "id": str(user["_id"]),
        "email": user["email"],
        "display_name": user["display_name"],
    }


def set_refresh_cookie(response: Response, token: str) -> None:
    settings = get_settings()
    response.set_cookie(
        "billsnap_session",
        token,
        httponly=True,
        secure=settings.cookie_secure,
        samesite=settings.cookie_samesite,
        max_age=settings.session_days * 24 * 60 * 60,
        path="/api/auth",
    )


def access_response(user: dict, session_id: str, is_new_user: bool) -> dict:
    return {
        "access_token": create_access_token(str(user["_id"]), session_id),
        "token_type": "bearer",
        "user": public_user(user),
        "is_new_user": is_new_user,
    }


@router.post("/request-otp", status_code=202)
async def request_otp(payload: RequestOtp):
    settings = get_settings()
    if not settings.brevo_api_key or not settings.brevo_sender_email:
        raise HTTPException(status_code=503, detail="Email delivery is not configured.")

    email = clean_email(str(payload.email))
    database = get_database()
    now = utcnow()
    existing = await database.otp_challenges.find_one({"_id": email})
    if existing and existing.get("last_sent_at") and existing["last_sent_at"] > now - timedelta(seconds=60):
        raise HTTPException(status_code=429, detail="Wait a minute before requesting another code.")

    code = f"{secrets.randbelow(1000000):06d}"
    expires_at = now + timedelta(minutes=settings.otp_ttl_minutes)
    await database.otp_challenges.update_one(
        {"_id": email},
        {"$set": {
            "code_hash": hash_secret(f"{email}:{code}"),
            "created_at": now,
            "last_sent_at": now,
            "expires_at": expires_at,
            "attempts": 0,
        }},
        upsert=True,
    )
    email_payload = {
        "sender": {"name": settings.brevo_sender_name, "email": settings.brevo_sender_email},
        "to": [{"email": email}],
        "subject": "Your BillSnap sign-in code",
        "textContent": f"Your BillSnap verification code is {code}. It expires in {settings.otp_ttl_minutes} minutes.",
    }
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            result = await client.post(
                "https://api.brevo.com/v3/smtp/email",
                headers={"api-key": settings.brevo_api_key, "content-type": "application/json"},
                json=email_payload,
            )
    except httpx.HTTPError as exc:
        await database.otp_challenges.delete_one({"_id": email, "code_hash": hash_secret(f"{email}:{code}")})
        raise HTTPException(status_code=502, detail="Could not reach the email service. Please try again.") from exc
    if result.is_error:
        await database.otp_challenges.delete_one({"_id": email, "code_hash": hash_secret(f"{email}:{code}")})
        raise HTTPException(status_code=502, detail="Could not send the verification code. Please try again.")
    return {"message": "If the address can receive mail, a verification code has been sent."}


@router.post("/verify-otp")
async def verify_otp(payload: VerifyOtp, response: Response):
    email = clean_email(str(payload.email))
    database = get_database()
    now = utcnow()
    if payload.invite_token:
        await get_valid_invite(payload.invite_token, email)
    challenge = await database.otp_challenges.find_one({
        "_id": email,
        "expires_at": {"$gt": now},
        "attempts": {"$lt": 5},
    })
    if challenge is None:
        raise HTTPException(status_code=400, detail="The code is invalid or expired. Request a new code.")

    expected_hash = hash_secret(f"{email}:{payload.code}")
    if not secrets.compare_digest(challenge["code_hash"], expected_hash):
        await database.otp_challenges.update_one(
            {"_id": email, "attempts": {"$lt": 5}},
            {"$inc": {"attempts": 1}},
        )
        raise HTTPException(status_code=400, detail="The code is invalid or expired. Request a new code.")

    consumed = await database.otp_challenges.find_one_and_delete({
        "_id": email,
        "code_hash": expected_hash,
        "expires_at": {"$gt": now},
        "attempts": {"$lt": 5},
    })
    if consumed is None:
        raise HTTPException(status_code=400, detail="The code is invalid or expired. Request a new code.")

    user = await database.users.find_one({"email": email})
    is_new_user = user is None
    if user is None:
        user = {
            "email": email,
            "display_name": email.split("@", 1)[0][:64] or "Member",
            "created_at": now,
        }
        inserted = await database.users.insert_one(user)
        user["_id"] = inserted.inserted_id

    joined_group_id = None
    if payload.invite_token:
        joined_group_id = await join_invite(payload.invite_token, user)

    session_id = secrets.token_urlsafe(24)
    refresh_token = new_session_token()
    session_expires = now + timedelta(days=get_settings().session_days)
    await database.sessions.insert_one({
        "_id": session_id,
        "user_id": str(user["_id"]),
        "refresh_token_hash": hash_secret(refresh_token),
        "created_at": now,
        "expires_at": session_expires,
    })
    result = access_response(user, session_id, is_new_user)
    response.set_cookie(
        "billsnap_session",
        refresh_token,
        httponly=True,
        secure=get_settings().cookie_secure,
        samesite=get_settings().cookie_samesite,
        max_age=get_settings().session_days * 24 * 60 * 60,
        path="/api/auth",
    )
    result["joined_group_id"] = joined_group_id
    return result


@router.post("/refresh")
async def refresh_session(response: Response, request: Request):
    raw_token = request.cookies.get("billsnap_session")
    if not raw_token:
        raise HTTPException(status_code=401, detail="Sign in to continue.")
    database = get_database()
    now = utcnow()
    next_token = new_session_token()
    session = await database.sessions.find_one_and_update(
        {"refresh_token_hash": hash_secret(raw_token), "expires_at": {"$gt": now}},
        {"$set": {"refresh_token_hash": hash_secret(next_token)}},
        return_document=ReturnDocument.AFTER,
    )
    if session is None:
        raise HTTPException(status_code=401, detail="Your session has expired. Sign in again.")
    try:
        user = await database.users.find_one({"_id": ObjectId(session["user_id"])})
    except InvalidId as exc:
        raise HTTPException(status_code=401, detail="Your session is invalid.") from exc
    if user is None:
        raise HTTPException(status_code=401, detail="Your account is no longer available.")
    set_refresh_cookie(response, next_token)
    return {
        "access_token": create_access_token(str(user["_id"]), session["_id"]),
        "token_type": "bearer",
        "user": public_user(user),
    }


@router.get("/me")
async def me(user: dict = Depends(get_current_user)):
    return {"user": public_user(user)}


@router.patch("/profile")
async def update_profile(payload: UpdateProfile, user: dict = Depends(get_current_user)):
    database = get_database()
    await database.users.update_one(
        {"_id": user["_id"]},
        {"$set": {"display_name": payload.display_name.strip()}},
    )
    user["display_name"] = payload.display_name.strip()
    return {"user": public_user(user)}


@router.post("/logout", status_code=204)
async def logout(response: Response, request: Request):
    raw_token = request.cookies.get("billsnap_session")
    if raw_token:
        await get_database().sessions.delete_one({"refresh_token_hash": hash_secret(raw_token)})
    response.delete_cookie("billsnap_session", path="/api/auth")
    return response
