"""Request and response schemas. These mirror the TypeScript interfaces in the frontend.

All response models use ``from_attributes=True`` so they can be built straight from
ORM rows. Dates and times serialize as ISO-8601 strings.
"""

from datetime import date, datetime, time
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class SlotOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    slot_date: date
    start_time: time
    end_time: time
    max_capacity: int
    booked_count: int
    available: int
    status: str


class BookingCreate(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    slot_id: int = Field(ge=1)
    devotee_name: str = Field(min_length=1, max_length=120)
    contact_info: str = Field(min_length=3, max_length=255)
    # Party size is capped at the window's capacity.
    party_size: int = Field(ge=1, le=6)


class BookingCancel(BaseModel):
    """The contact details used at booking. Required to cancel."""

    model_config = ConfigDict(from_attributes=True)

    contact_info: str = Field(min_length=3, max_length=255)


class BookingOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    booking_code: str
    status: str
    slot_id: int
    slot_date: date
    start_time: time
    end_time: time
    devotee_name: str
    contact_info: str
    party_size: int
    created_at: datetime


class ShrineEventOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    event_date: date
    title: str
    lunar_tithi: str | None
    description: str | None
    requires_slot_booking: bool
    ritual_schedule_json: dict | list | None


class HeritageOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    section_key: str
    title: str
    subtitle: str | None
    body_markdown: str
    display_order: int


class ChatTurn(BaseModel):
    """One earlier message in the visitor's conversation. Sent by the client and
    treated as untrusted: it may resolve references, but it never supplies facts.
    """

    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=2000)


class ChatRequest(BaseModel):
    question: str = Field(min_length=3, max_length=500)
    # Up to six prior messages. Only the last four are used for contextualization.
    history: list[ChatTurn] = Field(default_factory=list, max_length=6)


class Citation(BaseModel):
    source_doc: str
    section_title: str | None


class Passage(Citation):
    content: str
    distance: float


class ChatResponse(BaseModel):
    answer: str
    citations: list[Citation]
    # generated: fresh LLM answer; cached: replayed LLM answer;
    # degraded: LLM unavailable, raw passages returned; refused: no relevant context.
    mode: Literal["generated", "cached", "degraded", "refused"]
    model_used: str | None = None
    passages: list[Passage] | None = None
