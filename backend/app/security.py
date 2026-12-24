import hashlib
import hmac
import secrets
from datetime import UTC, datetime, timedelta

import jwt

from app.settings import get_settings


def hash_secret(value: str) -> str:
    key = get_settings().jwt_secret_key.encode()
    return hmac.new(key, value.encode(), hashlib.sha256).hexdigest()


def create_access_token(user_id: str, session_id: str) -> str:
    settings = get_settings()
    now = datetime.now(UTC)
    return jwt.encode(
        {
            "sub": user_id,
            "sid": session_id,
            "iat": now,
            "exp": now + timedelta(minutes=settings.access_token_minutes),
        },
        settings.jwt_secret_key,
        algorithm="HS256",
    )


def new_session_token() -> str:
    return secrets.token_urlsafe(48)
