"""Idempotent seed: sacred days, darshan windows and heritage entries.

Run from ``backend/`` as a module so that ``import app`` resolves:
    uv run python -m data.seed

Idempotency per table:
- darshan_slots: INSERT ... ON CONFLICT ON CONSTRAINT uq_darshan_slots_window DO NOTHING.
  Re-running never touches ``booked_count``, so real bookings are safe.
- heritage_entries: upsert on section_key.
- shrine_events: insert only when no row with the same (event_date, title) exists.
  The table has no unique key, so this check is done in application code.

Lunar dates are approximate. Chaturthi is computed from the mean synodic month,
which can be off by about a day. Confirm against the local panchang.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from redis.asyncio import Redis
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert as pg_insert

from app.cache.redis_client import delete_matching
from app.config import settings
from app.db.models import DarshanSlot, HeritageEntry, ShrineEvent
from app.db.session import AsyncSessionLocal, engine

SEED_START = date(2026, 11, 1)
SEED_END = date(2027, 1, 31)
LOCAL_TZ = ZoneInfo("Asia/Kolkata")

# Reference new moon (2000-01-06 18:14 UTC) and mean synodic month.
EPOCH_NEW_MOON = datetime(2000, 1, 6, 18, 14, tzinfo=UTC)
SYNODIC_DAYS = 29.530588853
# Chaturthi begins about 3.0 days after a new or full moon and ends about 3.9
# days after. The midpoint is used.
CHATURTHI_OFFSET_DAYS = 3.5
SLOT_MINUTES = 15
SLOT_CAPACITY = 6


@dataclass(frozen=True)
class Window:
    start: time
    end: time


REGULAR_WINDOWS = [Window(time(6, 0), time(9, 0)), Window(time(17, 0), time(20, 0))]
EVENING_WINDOW = [Window(time(18, 30), time(21, 30))]  # Sankashti: after moonrise.


@dataclass(frozen=True)
class EventSpec:
    event_date: date
    title: str
    lunar_tithi: str | None
    description: str
    windows: list[Window]
    # False for walk-in observances: no slots are created and no booking is needed.
    requires_slot_booking: bool = True


def _moon_instants(start: date, end: date) -> tuple[list[datetime], list[datetime]]:
    """Return new-moon and full-moon instants (local time) near ``[start, end]``.

    Mean-phase approximation. The true phase can differ by up to about 14 hours.
    The window is padded by two lunations so that chaturthi dates at the edges of
    the range are not dropped.
    """
    first_k = int((start - EPOCH_NEW_MOON.date()).days / SYNODIC_DAYS) - 2
    last_k = int((end - EPOCH_NEW_MOON.date()).days / SYNODIC_DAYS) + 2
    new_moons, full_moons = [], []
    for k in range(first_k, last_k + 1):
        new_moons.append((EPOCH_NEW_MOON + timedelta(days=k * SYNODIC_DAYS)).astimezone(LOCAL_TZ))
        full_moons.append((EPOCH_NEW_MOON + timedelta(days=(k + 0.5) * SYNODIC_DAYS)).astimezone(LOCAL_TZ))
    return new_moons, full_moons


def build_events(start: date, end: date) -> list[EventSpec]:
    new_moons, full_moons = _moon_instants(start, end)
    specs: dict[date, EventSpec] = {}

    def chaturthi_date(moon: datetime) -> date:
        # Add the fractional offset to the instant, then take the local date. Taking
        # the date first would round the moon's date and push the result a day late.
        return (moon + timedelta(days=CHATURTHI_OFFSET_DAYS)).astimezone(LOCAL_TZ).date()

    # Vinayaka Chaturthi is a yearly festival in the Bhadrapada month (usually August or
    # September). Other waxing-moon chaturthis are not festivals, so they are not listed.
    # Only dates in this window are kept.
    for nm in new_moons:
        d = chaturthi_date(nm)
        in_bhadrapada = (d.month, d.day) >= (8, 15) and (d.month, d.day) <= (9, 30)
        if start <= d <= end and in_bhadrapada:
            specs[d] = EventSpec(
                d,
                "Vinayaka Chaturthi (approx.)",
                "Shukla Chaturthi, Bhadrapada",
                "The yearly Vinayaka Chaturthi festival, celebrated in the Bhadrapada month. Date approximate: confirm with the local panchang.",
                REGULAR_WINDOWS,
            )

    for fm in full_moons:
        d = chaturthi_date(fm)
        if start <= d <= end:
            specs[d] = EventSpec(
                d,
                "Sankashti Chaturthi (approx.)",
                "Krishna Chaturthi",
                "Waning-moon chaturthi, observed with a fast broken after moonrise. Date approximate: confirm with the local panchang.",
                EVENING_WINDOW,
            )

    # Tuesdays are exact. A Tuesday that is already a chaturthi keeps the
    # chaturthi entry, since it has its own windows.
    d = start
    while d <= end:
        if d.weekday() == 1 and d not in specs:
            specs[d] = EventSpec(
                d,
                "Tuesday Darshan",
                None,
                "Weekly darshan for Ganesha, with booked windows.",
                REGULAR_WINDOWS,
            )
        d += timedelta(days=1)

    # Walk-in observances: the full and new moon days. They need no booking, and
    # a date that already has a slot-enforced event keeps that event only, so a
    # visitor is never told both rules apply to the same day.
    for fm in full_moons:
        d = fm.astimezone(LOCAL_TZ).date()
        if start <= d <= end and d not in specs:
            specs[d] = EventSpec(
                d,
                "Purnima, full moon (approx.)",
                "Purnima",
                "Full-moon day, observed by many devotees with prayer, fasting or charity. Walk-in visitors are welcome without a booking. Date approximate: confirm with the local panchang.",
                [],
                requires_slot_booking=False,
            )
    for nm in new_moons:
        d = nm.astimezone(LOCAL_TZ).date()
        if start <= d <= end and d not in specs:
            specs[d] = EventSpec(
                d,
                "Amavasya, new moon (approx.)",
                "Amavasya",
                "New-moon day, observed by many families with prayer and charity. Walk-in visitors are welcome without a booking. Date approximate: confirm with the local panchang.",
                [],
                requires_slot_booking=False,
            )

    return sorted(specs.values(), key=lambda s: s.event_date)


def _slot_rows(spec: EventSpec) -> list[dict]:
    rows = []
    for w in spec.windows:
        cursor = datetime.combine(spec.event_date, w.start)
        stop = datetime.combine(spec.event_date, w.end)
        while cursor < stop:
            nxt = cursor + timedelta(minutes=SLOT_MINUTES)
            rows.append(
                {
                    "slot_date": spec.event_date,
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
        "section_key": "founder-word",
        "title": "A Word from the Founder",
        "subtitle": "In the founder's own voice",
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
    specs = build_events(SEED_START, SEED_END)
    stats = {"events_inserted": 0, "events_existing": 0, "slots_inserted": 0, "heritage_upserted": 0}

    async with AsyncSessionLocal() as db, db.begin():
        # Events: check for an existing (date, title) pair first.
        existing = set(
            (
                await db.execute(
                    select(ShrineEvent.event_date, ShrineEvent.title).where(
                        ShrineEvent.event_date.between(SEED_START, SEED_END)
                    )
                )
            ).all()
        )
        for spec in specs:
            if (spec.event_date, spec.title) in existing:
                stats["events_existing"] += 1
                continue
            db.add(
                ShrineEvent(
                    event_date=spec.event_date,
                    title=spec.title,
                    lunar_tithi=spec.lunar_tithi,
                    description=spec.description,
                    requires_slot_booking=spec.requires_slot_booking,
                    ritual_schedule_json={
                        "windows": [
                            {"start": w.start.strftime("%H:%M"), "end": w.end.strftime("%H:%M")}
                            for w in spec.windows
                        ],
                        "slot_minutes": SLOT_MINUTES,
                    },
                )
            )
            stats["events_inserted"] += 1

        # Slots: a conflict on (slot_date, start_time) leaves the existing row alone.
        slot_rows = [row for spec in specs for row in _slot_rows(spec)]
        if slot_rows:
            result = await db.execute(
                pg_insert(DarshanSlot)
                .values(slot_rows)
                .on_conflict_do_nothing(constraint="uq_darshan_slots_window")
                .returning(DarshanSlot.id)
            )
            stats["slots_inserted"] = len(result.all())

        # Retired heritage entry. Upserting does not remove old rows, so delete it here.
        await db.execute(delete(HeritageEntry).where(HeritageEntry.section_key == "six-person-street"))

        # Heritage: upsert, so edits to the text in this file propagate on re-seed.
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

    # Clear cached reads so the new data is visible without waiting for the TTL.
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
