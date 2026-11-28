"""Concurrency tests for darshan-window capacity.

These run against the live dev database (``backend/.env``). Each test uses its own
slot on an isolated far-future date (2099-06-01) and removes its rows afterwards,
so real data is untouched.

The tests run on one session-scoped event loop. The module-level engine's asyncpg
connections are bound to the loop that created them, so the app and the tests
must share it.
"""

from __future__ import annotations

import asyncio
import uuid
from datetime import date, time

import httpx
import pytest
import pytest_asyncio
from redis.asyncio import Redis
from sqlalchemy import delete, select

from app.config import settings
from app.db.models import Booking, DarshanSlot
from app.db.session import AsyncSessionLocal
from app.main import app

pytestmark = pytest.mark.asyncio(loop_scope="session")

TEST_DATE = date(2099, 6, 1)


@pytest_asyncio.fixture(scope="session", loop_scope="session")
async def redis_client():
    # ASGITransport does not run the lifespan hook, so wire the shared client here.
    r = Redis.from_url(settings.REDIS_URL, decode_responses=True)
    app.state.redis = r
    yield r
    await r.aclose()


@pytest_asyncio.fixture(scope="session", loop_scope="session")
async def client(redis_client):
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        yield c


async def _drop_slot(start: time) -> None:
    async with AsyncSessionLocal() as db, db.begin():
        slot_ids = select(DarshanSlot.id).where(
            DarshanSlot.slot_date == TEST_DATE, DarshanSlot.start_time == start
        )
        await db.execute(delete(Booking).where(Booking.slot_id.in_(slot_ids)))
        await db.execute(
            delete(DarshanSlot).where(
                DarshanSlot.slot_date == TEST_DATE, DarshanSlot.start_time == start
            )
        )


async def _make_slot(start: time, max_capacity: int = 6) -> int:
    await _drop_slot(start)
    async with AsyncSessionLocal() as db, db.begin():
        slot = DarshanSlot(
            slot_date=TEST_DATE,
            start_time=start,
            end_time=time(start.hour, start.minute + 15) if start.minute < 45 else time(start.hour + 1, 0),
            max_capacity=max_capacity,
            booked_count=0,
            status="open",
        )
        db.add(slot)
        await db.flush()
        return slot.id


async def _slot_state(slot_id: int) -> tuple[int, int]:
    async with AsyncSessionLocal() as db:
        slot = await db.get(DarshanSlot, slot_id, populate_existing=True)
        rows = (
            await db.execute(select(Booking.id).where(Booking.slot_id == slot_id))
        ).all()
        return slot.booked_count, len(rows)


def _payload(slot_id: int, party: int) -> dict:
    return {
        "slot_id": slot_id,
        "devotee_name": f"Test Devotee {uuid.uuid4().hex[:6]}",
        "contact_info": "test@example.invalid",
        "party_size": party,
    }


async def _book(client: httpx.AsyncClient, slot_id: int, party: int, key: str | None = None):
    return await client.post(
        "/api/bookings",
        json=_payload(slot_id, party),
        headers={"Idempotency-Key": key or uuid.uuid4().hex},
    )


@pytest_asyncio.fixture(loop_scope="session")
async def isolated_slot(request):
    """A fresh window with capacity six, for one test, removed afterwards."""
    start = time(*request.param)
    slot_id = await _make_slot(start)
    yield slot_id
    await _drop_slot(start)


@pytest.mark.parametrize("isolated_slot", [(6, 0)], indirect=True)
async def test_twenty_single_bookings_never_overbook(client, isolated_slot):
    """20 concurrent single-person requests for a 6-person window: exactly 6 succeed."""
    responses = await asyncio.gather(*(_book(client, isolated_slot, 1) for _ in range(20)))

    statuses = [r.status_code for r in responses]
    assert 500 not in statuses, f"server errors under contention: {statuses}"
    assert statuses.count(201) == 6, statuses
    assert statuses.count(409) == 14, statuses

    booked, rows = await _slot_state(isolated_slot)
    assert booked == 6
    assert rows == 6


@pytest.mark.parametrize("isolated_slot", [(7, 0)], indirect=True)
async def test_mixed_party_sizes_never_exceed_capacity(client, isolated_slot):
    """Mixed party sizes race for the same window. Accepted seats must match the
    count and must never exceed six.
    """
    parties = [4, 3, 2, 5, 1, 3, 6, 2, 1, 4]
    responses = await asyncio.gather(*(_book(client, isolated_slot, p) for p in parties))

    statuses = [r.status_code for r in responses]
    assert 500 not in statuses, f"server errors under contention: {statuses}"
    assert set(statuses) <= {201, 409}, statuses

    accepted_seats = sum(p for p, r in zip(parties, responses, strict=True) if r.status_code == 201)
    accepted_count = statuses.count(201)
    booked, rows = await _slot_state(isolated_slot)

    assert accepted_seats <= 6
    assert booked == accepted_seats
    assert rows == accepted_count
    assert accepted_count >= 1


@pytest.mark.parametrize("isolated_slot", [(8, 0)], indirect=True)
async def test_same_idempotency_key_creates_one_booking(client, isolated_slot):
    """Five concurrent submissions with one Idempotency-Key create one booking.
    Every caller receives the same booking code.
    """
    key = f"idem-{uuid.uuid4().hex}"
    payload = _payload(isolated_slot, 2)
    responses = await asyncio.gather(
        *(
            client.post("/api/bookings", json=payload, headers={"Idempotency-Key": key})
            for _ in range(5)
        )
    )

    statuses = [r.status_code for r in responses]
    assert statuses == [201] * 5, statuses
    codes = {r.json()["booking_code"] for r in responses}
    assert len(codes) == 1, codes

    booked, rows = await _slot_state(isolated_slot)
    assert rows == 1
    assert booked == 2


@pytest.mark.parametrize("isolated_slot", [(9, 0)], indirect=True)
async def test_reused_key_with_different_body_is_rejected(client, isolated_slot):
    key = f"idem-{uuid.uuid4().hex}"
    first = await client.post(
        "/api/bookings", json=_payload(isolated_slot, 1), headers={"Idempotency-Key": key}
    )
    assert first.status_code == 201
    second = await client.post(
        "/api/bookings", json=_payload(isolated_slot, 3), headers={"Idempotency-Key": key}
    )
    assert second.status_code == 422
