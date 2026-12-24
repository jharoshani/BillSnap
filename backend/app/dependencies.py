from bson import ObjectId
from bson.errors import InvalidId
from fastapi import Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
import jwt

from app.db import get_database, utcnow
from app.settings import get_settings

bearer_scheme = HTTPBearer(auto_error=False)


async def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
):
    if credentials is None:
        raise HTTPException(status_code=401, detail="Sign in to continue.")
    try:
        payload = jwt.decode(
            credentials.credentials,
            get_settings().jwt_secret_key,
            algorithms=["HS256"],
        )
        user_id = payload["sub"]
        session_id = payload["sid"]
    except (jwt.PyJWTError, KeyError) as exc:
        raise HTTPException(status_code=401, detail="Your session has expired. Sign in again.") from exc

    database = get_database()
    session = await database.sessions.find_one(
        {"_id": session_id, "user_id": user_id, "expires_at": {"$gt": utcnow()}}
    )
    if session is None:
        raise HTTPException(status_code=401, detail="Your session has expired. Sign in again.")
    try:
        user = await database.users.find_one({"_id": ObjectId(user_id)})
    except InvalidId as exc:
        raise HTTPException(status_code=401, detail="Your session is invalid.") from exc
    if user is None:
        raise HTTPException(status_code=401, detail="Your account is no longer available.")
    return user
