from contextlib import asynccontextmanager
from pathlib import Path
import sys

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse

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

# Determine frontend dist path (works both locally and on Render rootDir: backend)
static_dir = Path(__file__).resolve().parent.parent.parent / "frontend" / "dist"

if static_dir.exists() and (static_dir / "index.html").exists():
    print(f"Serving frontend from: {static_dir}", file=sys.stderr)
    # Mount static assets (CSS, JS, images) from build
    app.mount("/assets", StaticFiles(directory=str(static_dir / "assets")), name="assets")

    # Serve logo at root path
    @app.get("/logo-b.png")
    async def serve_logo():
        logo_path = static_dir / "logo-b.png"
        if logo_path.exists():
            return FileResponse(str(logo_path))
        return {"error": "Logo not found"}
else:
    print(f"Warning: Frontend dist not found at {static_dir}", file=sys.stderr)

# API routes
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


# Health check
@app.get("/health")
async def health():
    await get_database().command("ping")
    return {"status": "ok"}


# SPA fallback - serve index.html for all non-API, non-asset routes
@app.get("/{full_path:path}")
async def serve_spa(full_path: str):
    index_path = static_dir / "index.html"
    if index_path.exists():
        return FileResponse(str(index_path))
    return {"error": "Frontend not built"}
