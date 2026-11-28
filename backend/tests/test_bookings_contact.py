"""Contact verification on booking lookup and cancellation.

The reference code alone must not be enough to read or cancel a booking. These
tests run against the dev database on an isolated 2099 date, and clean up after
themselves.
"""

from __future__ import annotations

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

TEST_DATE = date(2099, 6, 2)
CONTACT = "Asha.Rao@Example.com"


@pytest_asyncio.fixture(scope="session", loop_scope="session")
async def redis_client():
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
            delete(DarshanSlot).where(DarshanSlot.slot_date == TEST_DATE, DarshanSlot.start_time == start)
        )


@pytest_asyncio.fixture(loop_scope="session")
async def window():
    """A fresh six-place window at 10:00 for one test, removed afterwards."""
    start = time(10, 0)
    await _drop_slot(start)
    async with AsyncSessionLocal() as db, db.begin():
        slot = DarshanSlot(
            slot_date=TEST_DATE,
            start_time=start,
            end_time=time(10, 15),
            max_capacity=6,
            booked_count=0,
            status="open",
        )
        db.add(slot)
        await db.flush()
        slot_id = slot.id
    yield slot_id
    await _drop_slot(start)


async def _book(client: httpx.AsyncClient, slot_id: int, party: int = 2) -> str:
    r = await client.post(
        "/api/bookings",
        json={"slot_id": slot_id, "devotee_name": "Asha Rao", "contact_info": CONTACT, "party_size": party},
        headers={"Idempotency-Key": f"contact-{uuid.uuid4().hex}"},
    )
    assert r.status_code == 201, r.text
    return r.json()["booking_code"]


async def _booked_count(slot_id: int) -> int:
    async with AsyncSessionLocal() as db:
        return (await db.get(DarshanSlot, slot_id, populate_existing=True)).booked_count


async def test_lookup_requires_contact(client, window):
    code = await _book(client, window)
    r = await client.get(f"/api/bookings/{code}")
    assert r.status_code == 422


async def test_lookup_with_wrong_contact_is_404(client, window):
    code = await _book(client, window)
    r = await client.get(f"/api/bookings/{code}", params={"contact_info": "someone.else@example.com"})
    assert r.status_code == 404
    assert "No booking matches" in r.json()["detail"]


async def test_lookup_with_correct_contact_returns_the_booking(client, window):
    code = await _book(client, window)
    r = await client.get(f"/api/bookings/{code}", params={"contact_info": CONTACT})
    assert r.status_code == 200
    assert r.json()["booking_code"] == code


async def test_contact_match_ignores_case_spaces_and_punctuation(client, window):
    code = await _book(client, window)
    r = await client.get(f"/api/bookings/{code}", params={"contact_info": "  asha.rao@example.COM "})
    assert r.status_code == 200
    phone_style = await client.get(f"/api/bookings/{code}", params={"contact_info": "asha.rao@ex ample.com"})
    assert phone_style.status_code == 200


async def test_non_ascii_contact_is_rejected_cleanly(client, window):
    code = await _book(client, window)
    r = await client.get(f"/api/bookings/{code}", params={"contact_info": "अशा@उदाहरण.in"})
    assert r.status_code == 404


async def test_cancel_requires_contact_body(client, window):
    code = await _book(client, window)
    r = await client.post(f"/api/bookings/{code}/cancel")
    assert r.status_code == 422


async def test_cancel_with_wrong_contact_is_404_and_releases_nothing(client, window):
    code = await _book(client, window, party=2)
    assert await _booked_count(window) == 2

    r = await client.post(f"/api/bookings/{code}/cancel", json={"contact_info": "someone.else@example.com"})
    assert r.status_code == 404
    assert await _booked_count(window) == 2  # no seats released by a rejected request

    still_booked = await client.get(f"/api/bookings/{code}", params={"contact_info": CONTACT})
    assert still_booked.json()["status"] == "confirmed"


async def test_cancel_with_correct_contact_releases_the_seats(client, window):
    code = await _book(client, window, party=3)
    assert await _booked_count(window) == 3

    r = await client.post(f"/api/bookings/{code}/cancel", json={"contact_info": "ASHA.RAO@example.com"})
    assert r.status_code == 200
    assert r.json()["status"] == "cancelled"
    assert await _booked_count(window) == 0


async def test_unknown_code_with_contact_is_404(client, window):
    r = await client.get("/api/bookings/NOSUCHCODE1", params={"contact_info": CONTACT})
    assert r.status_code == 404
    r = await client.post("/api/bookings/NOSUCHCODE1/cancel", json={"contact_info": CONTACT})
    assert r.status_code == 404
