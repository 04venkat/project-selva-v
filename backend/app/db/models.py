"""ORM models for the Street Ganesh shrine platform (SQLAlchemy 2.0 typed style).

Design notes:
- ``status`` columns are plain ``String`` rather than native PostgreSQL ENUMs.
  Native enums need explicit CREATE TYPE / DROP TYPE handling in every migration
  and are awkward to extend; a CHECK-free string keeps the schema simple for an
  application this size.
- ``DarshanSlot`` carries CHECK constraints so the database itself refuses an
  over-booked row. The application-level guarantee comes from locking the row
  with ``SELECT ... FOR UPDATE`` before the capacity check; these constraints are
  a last line of defence if that discipline is ever bypassed.
- ``KnowledgeChunk.content_hash`` is UNIQUE so ingestion can deduplicate by
  SHA-256 content hash at the database level as well as in ``ingest.py``.
- The HNSW index on ``embedding`` uses ``vector_cosine_ops`` because retrieval
  orders by cosine distance (``<=>``); the index is only usable when the operator
  class matches the operator in the query.
"""

import datetime as dt

from pgvector.sqlalchemy import Vector
from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    MetaData,
    String,
    Text,
    Time,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship

EMBEDDING_DIM = 768


class Base(DeclarativeBase):
    """Declarative base with deterministic constraint names.

    Without a naming convention PostgreSQL invents names such as
    ``bookings_booking_code_key``. Fixed names keep migrations reproducible and
    let ``alembic check`` compare schema to models without spurious diffs.
    Explicit names set on a constraint are passed through unchanged.
    """

    metadata = MetaData(
        naming_convention={
            "ix": "ix_%(column_0_label)s",
            "uq": "uq_%(table_name)s_%(column_0_name)s",
            "ck": "%(constraint_name)s",
            "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
            "pk": "pk_%(table_name)s",
        }
    )


class ShrineEvent(Base):
    """A calendar entry for the shrine (festival day, puja, lunar observance)."""

    __tablename__ = "shrine_events"

    id: Mapped[int] = mapped_column(primary_key=True)
    event_date: Mapped[dt.date] = mapped_column(Date, index=True)
    title: Mapped[str] = mapped_column(String(200))
    lunar_tithi: Mapped[str | None] = mapped_column(String(64))
    description: Mapped[str | None] = mapped_column(Text)
    requires_slot_booking: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=text("false")
    )
    ritual_schedule_json: Mapped[dict | list | None] = mapped_column(JSONB)


class DarshanSlot(Base):
    """A timed darshan window with a hard physical street capacity.

    Capacity is 6 by default (the street fits 6–7 people per window). Any change
    to ``booked_count`` must happen inside a transaction that first locks this row
    with ``.with_for_update()``.
    """

    __tablename__ = "darshan_slots"
    __table_args__ = (
        UniqueConstraint("slot_date", "start_time", name="uq_darshan_slots_window"),
        CheckConstraint("max_capacity > 0", name="ck_darshan_slots_max_positive"),
        CheckConstraint(
            "booked_count >= 0 AND booked_count <= max_capacity",
            name="ck_darshan_slots_booked_within_capacity",
        ),
        Index("ix_darshan_slots_slot_date", "slot_date"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    slot_date: Mapped[dt.date] = mapped_column(Date)
    start_time: Mapped[dt.time] = mapped_column(Time)
    end_time: Mapped[dt.time] = mapped_column(Time)
    max_capacity: Mapped[int] = mapped_column(
        Integer, default=6, server_default=text("6")
    )
    booked_count: Mapped[int] = mapped_column(
        Integer, default=0, server_default=text("0")
    )
    status: Mapped[str] = mapped_column(
        String(16), default="open", server_default=text("'open'")
    )

    bookings: Mapped[list["Booking"]] = relationship(back_populates="slot")


class Booking(Base):
    """A devotee's reservation against one darshan slot.

    ``idempotency_key`` is UNIQUE (nullable) so that a retried POST carrying the
    same ``Idempotency-Key`` header cannot create a second booking.
    """

    __tablename__ = "bookings"
    __table_args__ = (
        CheckConstraint("party_size > 0", name="ck_bookings_party_positive"),
        Index("ix_bookings_slot_id", "slot_id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    booking_code: Mapped[str] = mapped_column(String(16), unique=True)
    slot_id: Mapped[int] = mapped_column(
        ForeignKey("darshan_slots.id", ondelete="RESTRICT")
    )
    devotee_name: Mapped[str] = mapped_column(String(120))
    contact_info: Mapped[str] = mapped_column(String(255))
    party_size: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(
        String(16), default="confirmed", server_default=text("'confirmed'")
    )
    idempotency_key: Mapped[str | None] = mapped_column(String(128), unique=True)
    created_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )

    slot: Mapped[DarshanSlot] = relationship(back_populates="bookings")


class HeritageEntry(Base):
    """An editorial section of the shrine's heritage pages, stored as Markdown."""

    __tablename__ = "heritage_entries"

    id: Mapped[int] = mapped_column(primary_key=True)
    section_key: Mapped[str] = mapped_column(String(64), unique=True)
    title: Mapped[str] = mapped_column(String(200))
    subtitle: Mapped[str | None] = mapped_column(String(300))
    body_markdown: Mapped[str] = mapped_column(Text)
    display_order: Mapped[int] = mapped_column(
        Integer, default=0, server_default=text("0")
    )


class KnowledgeChunk(Base):
    """A retrievable passage for the grounded RAG assistant.

    ``content_hash`` is the SHA-256 of ``content`` (64 hex chars) and is UNIQUE,
    so re-ingesting an unchanged document is a no-op.
    """

    __tablename__ = "knowledge_chunks"
    __table_args__ = (
        Index(
            "ix_knowledge_chunks_embedding_hnsw",
            "embedding",
            postgresql_using="hnsw",
            postgresql_with={"m": 16, "ef_construction": 64},
            postgresql_ops={"embedding": "vector_cosine_ops"},
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    source_doc: Mapped[str] = mapped_column(String(255))
    section_title: Mapped[str | None] = mapped_column(String(255))
    content: Mapped[str] = mapped_column(Text)
    content_hash: Mapped[str] = mapped_column(String(64), unique=True)
    embedding: Mapped[list[float]] = mapped_column(Vector(EMBEDDING_DIM))
