from contextlib import asynccontextmanager
from pathlib import Path
import subprocess
import sys

from fastapi import FastAPI, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from starlette.staticfiles import StaticFile

from app import auth, expenses, groups
from app.db import close_database, connect_to_database, get_database
from app.settings import get_settings


@asynccontextmanager
async def lifespan(_: FastAPI):
    await connect_to_database()
    
    # Copy frontend build output to root of app directory for serving
    source_dist = Path(__file__).parent.parent / "frontend" / "dist"
    target_dir = Path(__file__).parent.parent
    
    if source_dist.exists() and source_dist.is_dir():
        import shutil
        print(f"Copying frontend from {source_dist} to {target_dir}/", file=sys.stderr)
        shutil.copytree(str(source_dist), str(target_dir / "dist"), dirs_exist_ok=True)
    
    yield
    
    await close_database()


settings = get_settings()
app = FastAPI(title="BillSnap API", version="1.0.0", lifespan=lifespan)

# Create root static directory if it doesn't exist and serve frontend from there
root_static_dir = Path(__file__).parent.parent / "dist"
root_static_dir.mkdir(parents=True, exist_ok=True)

if root_static_dir.exists() and (root_static_dir / "index.html").exists():
    # Mount at root path to serve React SPA
    app.mount("/", StaticFiles(directory=str(root_static_dir), html=True), name="static")
else:
    print("Warning: Frontend assets not found. Build may have failed.", file=sys.stderr)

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
