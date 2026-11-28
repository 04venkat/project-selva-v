"""Read-only shrine calendar and heritage endpoints, cached in Redis."""

from __future__ import annotations

from datetime import date, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, Query
from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.cache.redis_client import get_or_set_json
from app.db.models import HeritageEntry, ShrineEvent
from app.db.session import get_db
from app.deps import get_redis
from app.schemas import HeritageOut, ShrineEventOut

router = APIRouter(prefix="/shrine", tags=["shrine"])

MONTH_PATTERN = r"^\d{4}-(0[1-9]|1[0-2])$"


def _month_bounds(month: str) -> tuple[date, date]:
    year, mon = (int(p) for p in month.split("-"))
    first = date(year, mon, 1)
    next_first = date(year + (mon == 12), mon % 12 + 1, 1)
    return first, next_first - timedelta(days=1)


@router.get("/events", response_model=list[ShrineEventOut])
async def monthly_events(
    db: Annotated[AsyncSession, Depends(get_db)],
    redis: Annotated[Redis, Depends(get_redis)],
    month: str | None = Query(default=None, pattern=MONTH_PATTERN, examples=["2026-12"]),
) -> list[dict]:
    """Sacred days for one month (``YYYY-MM``, defaults to the current month).

    Cached per month for an hour. Seeding deletes ``events:*`` so an update
    shows up immediately instead of after the TTL.
    """
    key_month = month or date.today().strftime("%Y-%m")
    first, last = _month_bounds(key_month)

    async def load() -> list[dict]:
        rows = (
            await db.execute(
                select(ShrineEvent)
                .where(ShrineEvent.event_date.between(first, last))
                .order_by(ShrineEvent.event_date, ShrineEvent.id)
            )
        ).scalars().all()
        return [ShrineEventOut.model_validate(r).model_dump(mode="json") for r in rows]

    return await get_or_set_json(redis, f"events:{key_month}", load)


@router.get("/heritage", response_model=list[HeritageOut])
async def heritage_entries(
    db: Annotated[AsyncSession, Depends(get_db)],
    redis: Annotated[Redis, Depends(get_redis)],
) -> list[dict]:
    async def load() -> list[dict]:
        rows = (
            await db.execute(select(HeritageEntry).order_by(HeritageEntry.display_order))
        ).scalars().all()
        return [HeritageOut.model_validate(r).model_dump(mode="json") for r in rows]

    return await get_or_set_json(redis, "heritage:all", load)
