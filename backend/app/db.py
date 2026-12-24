from datetime import UTC, datetime

from pymongo import AsyncMongoClient

from app.settings import get_settings

client: AsyncMongoClient | None = None


def get_database():
    if client is None:
        raise RuntimeError("MongoDB has not been initialized.")
    return client[get_settings().mongo_database]


async def connect_to_database() -> None:
    global client
    settings = get_settings()
    if not settings.mongo_uri:
        raise RuntimeError("MONGO_URI is required.")
    client = AsyncMongoClient(settings.mongo_uri, tz_aware=True, serverSelectionTimeoutMS=10000)
    await client.admin.command("ping")
    database = get_database()
    await database.users.create_index("email", unique=True)
    await database.sessions.create_index("expires_at", expireAfterSeconds=0)
    await database.otp_challenges.create_index("expires_at", expireAfterSeconds=0)
    await database.invitations.create_index("token_hash", unique=True)
    await database.invitations.create_index("expires_at", expireAfterSeconds=0)
    await database.memberships.create_index([("group_id", 1), ("user_id", 1)], unique=True)
    await database.expenses.create_index([("group_id", 1), ("date", -1), ("created_at", -1)])
    await database.events.create_index([("group_id", 1), ("created_at", -1)])
    await database.settlements.create_index([("group_id", 1), ("created_at", -1)])


async def close_database() -> None:
    global client
    if client is not None:
        await client.close()
        client = None


def utcnow() -> datetime:
    return datetime.now(UTC)
