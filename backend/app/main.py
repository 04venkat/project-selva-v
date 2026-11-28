"""FastAPI application entrypoint.

Run from ``backend/``:  ``uv run uvicorn app.main:app --reload``
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from redis.asyncio import Redis
from sqlalchemy import text

from app.api import bookings, chat, shrine
from app.config import settings
from app.db.session import engine
from app.rag.llm import make_genai_client


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Open shared clients once per process and close them on shutdown.

    Failing at startup (bad DATABASE_URL, Redis down) is preferable to failing
    on the first request, when a user is waiting.
    """
    redis = Redis.from_url(settings.REDIS_URL, decode_responses=True)
    await redis.ping()
    async with engine.connect() as conn:
        await conn.execute(text("SELECT 1"))

    app.state.redis = redis
    app.state.genai = make_genai_client()
    try:
        yield
    finally:
        await redis.aclose()
        await engine.dispose()


app = FastAPI(title="Selva Vinayagar Shrine API", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173"],
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    # Idempotency-Key is a custom header, so browsers send a preflight that must allow it.
    allow_headers=["Content-Type", "Idempotency-Key"],
    # Let the browser read Retry-After on a 429.
    expose_headers=["Retry-After"],
)

app.include_router(bookings.router, prefix="/api")
app.include_router(shrine.router, prefix="/api")
app.include_router(chat.router, prefix="/api")


@app.get("/healthz", tags=["ops"])
async def healthz() -> dict[str, str]:
    return {"status": "ok"}
