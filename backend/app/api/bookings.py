"""Darshan slot listing and booking endpoints.

Capacity is enforced in ``_reserve``. The lock and the check happen in one
transaction, so concurrent requests for the same window queue behind each other.
"""

from __future__ import annotations

import hashlib
import secrets
from datetime import UTC, date, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from fastapi.responses import JSONResponse
from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.cache.redis_client import idem_begin, idem_finish, idem_release
from app.db.models import Booking, DarshanSlot
from app.db.session import get_db
from app.deps import get_redis
from app.schemas import BookingCancel, BookingCreate, BookingOut, SlotOut

router = APIRouter(tags=["bookings"])

# No 0/O/1/I, so codes read aloud or copied by hand stay unambiguous.
CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
CODE_LENGTH = 10  # 32^10 is about 2^50, which is hard to guess.
CAPACITY_CONSTRAINT = "ck_darshan_slots_booked_within_capacity"
MAX_SLOT_QUERY_DAYS = 120


def _new_booking_code() -> str:
    return "".join(secrets.choice(CODE_ALPHABET) for _ in range(CODE_LENGTH))


def _booking_out(booking: Booking, slot: DarshanSlot) -> BookingOut:
    return BookingOut(
        booking_code=booking.booking_code,
        status=booking.status,
        slot_id=slot.id,
        slot_date=slot.slot_date,
        start_time=slot.start_time,
        end_time=slot.end_time,
        devotee_name=booking.devotee_name,
        contact_info=booking.contact_info,
        party_size=booking.party_size,
        created_at=booking.created_at,
    )


def _normalize_contact(value: str) -> bytes:
    """Canonical form for comparing contact details: case-folded, without spaces,
    hyphens or parentheses, so "+91 98-765" and "+9198765" match.
    """
    cleaned = "".join(ch for ch in value.casefold() if not ch.isspace() and ch not in "-()")
    return cleaned.encode("utf-8")


def _contact_matches(stored: str, supplied: str) -> bool:
    """Constant-time comparison. Encoding to bytes first avoids TypeError on non-ASCII input."""
    return secrets.compare_digest(_normalize_contact(stored), _normalize_contact(supplied))


def _slot_full_detail(slot: DarshanSlot) -> dict:
    return {
        "error": "slot_full",
        "message": "This darshan window is full.",
        "available": max(0, slot.max_capacity - slot.booked_count),
    }


@router.get("/slots", response_model=list[SlotOut])
async def list_slots(
    db: Annotated[AsyncSession, Depends(get_db)],
    date_from: date | None = Query(default=None),
    date_to: date | None = Query(default=None),
    available_only: bool = Query(default=True),
) -> list[SlotOut]:
    start = date_from or date.today()
    end = date_to or (start + timedelta(days=60))
    if end < start or (end - start).days > MAX_SLOT_QUERY_DAYS:
        raise HTTPException(400, f"Date range must be ordered and at most {MAX_SLOT_QUERY_DAYS} days.")

    stmt = (
        select(DarshanSlot)
        .where(DarshanSlot.slot_date.between(start, end), DarshanSlot.status == "open")
        .order_by(DarshanSlot.slot_date, DarshanSlot.start_time)
    )
    if available_only:
        stmt = stmt.where(DarshanSlot.booked_count < DarshanSlot.max_capacity)

    slots = (await db.execute(stmt)).scalars().all()
    return [
        SlotOut(
            id=s.id,
            slot_date=s.slot_date,
            start_time=s.start_time,
            end_time=s.end_time,
            max_capacity=s.max_capacity,
            booked_count=s.booked_count,
            available=s.max_capacity - s.booked_count,
            status=s.status,
        )
        for s in slots
    ]


async def _reserve(
    db: AsyncSession, payload: BookingCreate, idem_key: str
) -> tuple[Booking, DarshanSlot]:
    """Reserve seats in one slot. Returns ``(booking, slot)``.

    Why ``SELECT ... FOR UPDATE`` on the slot row: without it, two requests read
    ``booked_count=5``, both see room for one more, and both write 6 (or 7 for
    a party of two). The row lock makes the second request wait until the first
    commits, then it reads the updated count. The window's capacity limit is a
    physical constraint, so the database must enforce it, not the client.

    Why the transaction is explicit: a query before ``begin()`` starts an
    implicit transaction, and then ``begin()`` raises. The lock must be taken
    inside the same transaction as the check and the update.

    The CHECK constraint on ``booked_count`` is a backstop. If the lock were
    ever bypassed, the database would reject an overbooked row. That rejection
    is mapped to 409 below.

    Retries: a booking-code collision or an idempotency race rolls back the
    transaction and tries once more, under a fresh lock.
    """
    for attempt in range(2):
        try:
            async with db.begin():
                slot = (
                    await db.execute(
                        select(DarshanSlot)
                        .where(DarshanSlot.id == payload.slot_id)
                        .with_for_update()
                        .execution_options(populate_existing=True)
                    )
                ).scalar_one_or_none()
                if slot is None:
                    raise HTTPException(404, "Slot not found.")

                # Checked under the lock, so a duplicate that committed while we
                # waited is visible here.
                existing = (
                    await db.execute(
                        select(Booking).where(Booking.idempotency_key == idem_key)
                    )
                ).scalar_one_or_none()
                if existing is not None:
                    if existing.slot_id != slot.id:
                        raise HTTPException(422, "Idempotency-Key was already used for another slot.")
                    return existing, slot

                if slot.status != "open":
                    raise HTTPException(409, "This darshan window is closed.")
                if slot.booked_count + payload.party_size > slot.max_capacity:
                    raise HTTPException(409, _slot_full_detail(slot))

                slot.booked_count += payload.party_size
                booking = Booking(
                    booking_code=_new_booking_code(),
                    slot_id=slot.id,
                    devotee_name=payload.devotee_name.strip(),
                    contact_info=payload.contact_info.strip(),
                    party_size=payload.party_size,
                    status="confirmed",
                    idempotency_key=idem_key,
                    # Set in Python, not server-side: an async session cannot
                    # lazy-load the server default after flush.
                    created_at=datetime.now(UTC),
                )
                db.add(booking)
                await db.flush()
                return booking, slot
        except IntegrityError as exc:
            if CAPACITY_CONSTRAINT in str(exc.orig):
                raise HTTPException(409, "This darshan window is full.") from exc
            if attempt == 1:
                raise
    raise AssertionError("unreachable")


@router.post("/bookings", status_code=201, response_model=BookingOut)
async def create_booking(
    payload: BookingCreate,
    db: Annotated[AsyncSession, Depends(get_db)],
    redis: Annotated[Redis, Depends(get_redis)],
    idempotency_key: Annotated[
        str, Header(alias="Idempotency-Key", min_length=8, max_length=128)
    ],
) -> JSONResponse:
    fingerprint = hashlib.sha256(payload.model_dump_json().encode("utf-8")).hexdigest()

    claim = await idem_begin(redis, idempotency_key, fingerprint)
    if claim.kind == "mismatch":
        raise HTTPException(422, "Idempotency-Key was already used with a different request body.")
    if claim.kind == "replay":
        return JSONResponse(status_code=claim.status, content=claim.body)
    if claim.kind == "pending":
        raise HTTPException(409, "A request with this Idempotency-Key is still being processed.")

    try:
        booking, slot = await _reserve(db, payload, idempotency_key)
    except Exception:
        # Any failure releases the claim, so the client's retry is not blocked.
        await idem_release(redis, idempotency_key)
        raise

    body = _booking_out(booking, slot).model_dump(mode="json")
    await idem_finish(redis, idempotency_key, fingerprint, 201, body)
    return JSONResponse(status_code=201, content=body)


@router.get("/bookings/{booking_code}", response_model=BookingOut)
async def get_booking(
    booking_code: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    contact_info: Annotated[str, Query(min_length=3, max_length=255)],
) -> BookingOut:
    """Look up a booking. The reference code alone is not enough: the contact
    details used at booking must match.

    Why 404 for both "no such code" and "wrong contact": a 403 would confirm that
    the code exists, which lets someone enumerate live references. Both cases
    return the same response, so the answer reveals nothing.

    Note: contact_info is in the query string, so it appears in server and proxy
    access logs. Treat those logs as sensitive.
    """
    code = booking_code.strip().upper()
    booking = (
        await db.execute(select(Booking).where(Booking.booking_code == code))
    ).scalar_one_or_none()
    if booking is None or not _contact_matches(booking.contact_info, contact_info):
        raise HTTPException(404, "No booking matches these details.")
    slot = await db.get(DarshanSlot, booking.slot_id)
    return _booking_out(booking, slot)


@router.post("/bookings/{booking_code}/cancel", response_model=BookingOut)
async def cancel_booking(
    booking_code: str,
    payload: BookingCancel,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> BookingOut:
    """Cancel a booking and free its seats. Requires the contact details used at booking.

    The contact check runs on the unlocked read, before any lock is taken, so a
    failed check changes nothing. A wrong contact and an unknown code both return
    404, for the same enumeration reason as the lookup.

    Lock order is slot first, then booking. ``_reserve`` also locks the slot
    first, so a cancel and a create on the same window cannot deadlock. The
    booking status is re-read under its lock, so two cancels cannot release the
    same seats twice.
    """
    code = booking_code.strip().upper()
    async with db.begin():
        # Unlocked read to learn the slot to lock, and to check the contact before any lock.
        ref = (
            await db.execute(
                select(Booking.id, Booking.slot_id, Booking.contact_info).where(Booking.booking_code == code)
            )
        ).one_or_none()
        if ref is None or not _contact_matches(ref.contact_info, payload.contact_info):
            raise HTTPException(404, "No booking matches these details.")

        slot = (
            await db.execute(
                select(DarshanSlot)
                .where(DarshanSlot.id == ref.slot_id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).scalar_one()
        booking = (
            await db.execute(
                select(Booking)
                .where(Booking.id == ref.id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).scalar_one()

        if booking.status != "cancelled":
            slot.booked_count -= booking.party_size
            booking.status = "cancelled"
        return _booking_out(booking, slot)
