from contextlib import asynccontextmanager
from pathlib import Path
import os

from fastapi import FastAPI, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from app import auth, expenses, groups
from app.db import close_database, connect_to_database, get_database
from app.settings import get_settings


@asynccontextmanager
async def lifespan(_: FastAPI):
    await connect_to_database()
    yield
    await close_database()


settings = get_settings()
app = FastAPI(title="BillSnap API", version="1.0.0", lifespan=lifespan)

# Add static files middleware to serve frontend assets from the root of the repo
# Works with Render's rootDir: backend configuration
static_path = Path("/frontend/dist")
if not static_path.exists():
    # Fallback to relative path if absolute doesn't work
    static_path = Path(__file__).parent.parent / "frontend" / "dist"
    
# Create the frontend directory structure for static file serving
static_path.mkdir(parents=True, exist_ok=True)

if static_path.exists() and static_path.is_dir():
    # Mount at root path to serve React app
    app.mount("/", StaticFiles(directory=str(static_path), html=True), name="static")
else:
    print(f"Warning: Frontend dist not found at {static_path}")

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.allowed_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)

app.include_router(auth.router, prefix="/api")
app.include_router(groups.router, prefix="/api")
app.include_router(expenses.router, prefix="/api")


@app.get("/health")
async def health():
    await get_database().command("ping")
    return {"status": "ok"}
