"""Idempotent seed: Chennai observances, darshan windows for every day, heritage entries.

Run from backend/ as a module so that ``import app`` resolves:
    uv run python -m data.seed

Inputs:
- data/chennai_observances.json, written by scripts/generate_chennai_observances.py from
  local astronomy (ephem). Sankatahara Chaturthi, Purnima and Amavasya dates come from it.

Idempotency per table:
- shrine_events: rows in the seeded range that are no longer in the observance file are
  removed, and missing rows are inserted. Event rows have no bookings, so this is safe.
- darshan_slots: unbooked slots outside the regular grid are removed; missing grid windows are
  inserted with ON CONFLICT DO NOTHING. Slot ids are stable across runs.
- heritage_entries: upsert on section_key. Retired keys are deleted explicitly.
"""

from __future__ import annotations

import asyncio
import json
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from pathlib import Path

from redis.asyncio import Redis
from sqlalchemy import delete, exists, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert

from app.cache.redis_client import delete_matching
from app.config import settings
from app.db.models import Booking, DarshanSlot, HeritageEntry, ShrineEvent
from app.db.session import AsyncSessionLocal, engine

SEED_START = date(2026, 11, 1)
SEED_END = date(2027, 3, 31)
OBSERVANCES_FILE = Path(__file__).resolve().parent / "chennai_observances.json"

SLOT_MINUTES = 15
SLOT_CAPACITY = 6


@dataclass(frozen=True)
class Window:
    start: time
    end: time


# Every day has these windows, observance days included, so every day is bookable.
REGULAR_WINDOWS = [Window(time(6, 0), time(9, 0)), Window(time(17, 0), time(20, 0))]


@dataclass(frozen=True)
class EventSpec:
    event_date: date
    title: str
    lunar_tithi: str | None
    description: str
    requires_slot_booking: bool
    ritual: dict


DESCRIPTIONS = {
    "sankatahara": (
        "Krishna Chaturthi, observed with a fast that is broken after moonrise. "
        "Darshan windows are booked as usual."
    ),
    "purnima": (
        "Full-moon day, observed with prayer, fasting or charity. Walk-in visitors are welcome "
        "without a booking."
    ),
    "amavasya": (
        "New-moon day, observed with prayer and charity. Walk-in visitors are welcome without a booking."
    ),
}
WALK_IN = {"purnima", "amavasya"}


def load_observances() -> list[EventSpec]:
    payload = json.loads(OBSERVANCES_FILE.read_text(encoding="utf-8"))
    specs: list[EventSpec] = []
    for o in payload["observances"]:
        d = date.fromisoformat(o["date"])
        if not (SEED_START <= d <= SEED_END):
            continue
        kind = o["kind"]
        specs.append(
            EventSpec(
                event_date=d,
                title=o["title"],
                lunar_tithi=o["tithi"],
                description=DESCRIPTIONS[kind],
                requires_slot_booking=kind not in WALK_IN,
                ritual={
                    "moment": o["moment"],
                    "moment_ist": o["moment_ist"],
                },
            )
        )
    return specs


def _days(start: date, end: date):
    d = start
    while d <= end:
        yield d
        d += timedelta(days=1)


def _slot_rows() -> list[dict]:
    rows: list[dict] = []
    for d in _days(SEED_START, SEED_END):
        for w in REGULAR_WINDOWS:
            cursor = datetime.combine(d, w.start)
            stop = datetime.combine(d, w.end)
            while cursor < stop:
                nxt = cursor + timedelta(minutes=SLOT_MINUTES)
                rows.append(
                    {
                        "slot_date": d,
                        "start_time": cursor.time(),
                        "end_time": nxt.time(),
                        "max_capacity": SLOT_CAPACITY,
                        "booked_count": 0,
                        "status": "open",
                    }
                )
                cursor = nxt
    return rows


HERITAGE = [
    {
        "section_key": "established",
        "title": "Established on 8 February 1992",
        "subtitle": "Selva Vinayagar Shrine, Chennai",
        "body_markdown": (
            "Selva Vinayagar Shrine was established on 8 February 1992, and its kumbhabhishekam "
            "(consecration) was held on the same day. "
            "It stands at Vada Agaram Street, 146 Nelson Manickam Road, Chennai 600027."
        ),
        "display_order": 0,
    },
    {
        "section_key": "founder-word",
        "title": "A Word from the Founder",
        "subtitle": "T R Ramachandran",
        "body_markdown": "> PLACEHOLDER: replace with the founder's own words.",
        "display_order": 1,
    },
    {
        "section_key": "history",
        "title": "How the Shrine Began",
        "subtitle": "The history of the shrine",
        "body_markdown": "> PLACEHOLDER: replace with the verified history from the shrine committee.",
        "display_order": 2,
    },
    {
        "section_key": "darshan-windows",
        "title": "Darshan Windows",
        "subtitle": "How visits are arranged",
        "body_markdown": "Darshan is offered in timed windows of fifteen minutes, so that every visitor can take their time at the shrine.",
        "display_order": 3,
    },
]


async def seed() -> dict[str, int]:
    specs = load_observances()
    wanted = {(s.event_date, s.title) for s in specs}
    stats = {"events_inserted": 0, "events_removed": 0, "slots_removed": 0, "slots_inserted": 0, "heritage_upserted": 0}

    async with AsyncSessionLocal() as db, db.begin():
        # Events: remove rows in the range that are no longer observances (e.g. weekly
        # Tuesdays, or the retired approximate dates), then insert the missing ones.
        existing = (
            await db.execute(
                select(ShrineEvent.id, ShrineEvent.event_date, ShrineEvent.title).where(
                    ShrineEvent.event_date.between(SEED_START, SEED_END)
                )
            )
        ).all()
        stale_ids = [row.id for row in existing if (row.event_date, row.title) not in wanted]
        if stale_ids:
            await db.execute(delete(ShrineEvent).where(ShrineEvent.id.in_(stale_ids)))
        stats["events_removed"] = len(stale_ids)

        have = {(row.event_date, row.title): row.id for row in existing}
        for spec in specs:
            row_id = have.get((spec.event_date, spec.title))
            if row_id is not None:
                # Keep the row (and its id), but refresh its text and flags to the current spec.
                await db.execute(
                    update(ShrineEvent)
                    .where(ShrineEvent.id == row_id)
                    .values(
                        lunar_tithi=spec.lunar_tithi,
                        description=spec.description,
                        requires_slot_booking=spec.requires_slot_booking,
                        ritual_schedule_json=spec.ritual,
                    )
                )
                continue
            db.add(
                ShrineEvent(
                    event_date=spec.event_date,
                    title=spec.title,
                    lunar_tithi=spec.lunar_tithi,
                    description=spec.description,
                    requires_slot_booking=spec.requires_slot_booking,
                    ritual_schedule_json=spec.ritual,
                )
            )
            stats["events_inserted"] += 1

        # Slots: only stale ones are removed. An unbooked slot whose window is not in the
        # regular grid goes. Everything else is kept, so slot ids stay stable across runs,
        # and missing grid windows are inserted. A slot with any booking row is never touched.
        rows = _slot_rows()
        grid = {(r["slot_date"], r["start_time"]) for r in rows}
        unbooked = (
            await db.execute(
                select(DarshanSlot.id, DarshanSlot.slot_date, DarshanSlot.start_time)
                .where(DarshanSlot.slot_date.between(SEED_START, SEED_END))
                .where(~exists().where(Booking.slot_id == DarshanSlot.id))
            )
        ).all()
        stale = [row.id for row in unbooked if (row.slot_date, row.start_time) not in grid]
        if stale:
            await db.execute(delete(DarshanSlot).where(DarshanSlot.id.in_(stale)))
        stats["slots_removed"] = len(stale)
        result = await db.execute(
            pg_insert(DarshanSlot)
            .values(rows)
            .on_conflict_do_nothing(constraint="uq_darshan_slots_window")
            .returning(DarshanSlot.id)
        )
        stats["slots_inserted"] = len(result.all())

        # Retired heritage keys: upserting does not remove old rows.
        await db.execute(delete(HeritageEntry).where(HeritageEntry.section_key.in_(["six-person-street"])))

        for entry in HERITAGE:
            stmt = pg_insert(HeritageEntry).values(**entry)
            await db.execute(
                stmt.on_conflict_do_update(
                    index_elements=[HeritageEntry.section_key],
                    set_={
                        "title": stmt.excluded.title,
                        "subtitle": stmt.excluded.subtitle,
                        "body_markdown": stmt.excluded.body_markdown,
                        "display_order": stmt.excluded.display_order,
                    },
                )
            )
            stats["heritage_upserted"] += 1

    redis = Redis.from_url(settings.REDIS_URL, decode_responses=True)
    try:
        stats["cache_keys_cleared"] = await delete_matching(redis, "events:*")
        await delete_matching(redis, "heritage:all")
    finally:
        await redis.aclose()
    return stats


async def _main() -> None:
    stats = await seed()
    print(f"Seed complete ({SEED_START} to {SEED_END}): {stats}")
    await engine.dispose()


if __name__ == "__main__":
    asyncio.run(_main())
