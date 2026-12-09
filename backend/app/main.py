from contextlib import asynccontextmanager
import logging

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from app.routers import auth
from app.routers import analytics, face_emotion, monitoring, planner, study, tasks
from app.config import get_settings
from app.database import connect_database, close_database, database_is_connected

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()
    try:
        connect_database(settings)
    except RuntimeError:
        logger.exception("Application database initialization failed")
        raise
    try:
        yield
    finally:
        close_database()

app = FastAPI(
    title="FocusMind",
    description="Student study productivity and well-being platform",
    version="2.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=get_settings().allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router, prefix="/api/auth", tags=["Auth"])
app.include_router(face_emotion.router)
app.include_router(study.router)
app.include_router(planner.router)
app.include_router(analytics.router)
app.include_router(monitoring.router)
app.include_router(tasks.router)
for collection in tasks.TAXONOMIES:
    app.include_router(tasks.taxonomy_router(collection))

@app.get("/")
def root():
    return {"status": "Backend is running"}


@app.get("/api/health")
def health_check():
    if not database_is_connected():
        raise HTTPException(status_code=503, detail={"status": "not_ready", "database": "disconnected"})
    return {"status": "healthy", "database": "connected"}
