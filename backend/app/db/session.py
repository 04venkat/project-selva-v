"""Async SQLAlchemy engine, session factory and FastAPI dependency.

Why this shape:
- ``create_async_engine`` is module-level so the FastAPI ``lifespan`` hook can
  call ``await engine.dispose()`` on shutdown, releasing pooled connections.
- ``expire_on_commit=False`` keeps ORM attributes readable after commit. Without
  it, every attribute access after a commit would trigger a lazy load, which is
  not allowed in an async session and raises ``MissingGreenlet``.
- ``get_db`` yields one session per request. Transactions are opened explicitly
  by callers (``async with session.begin():``) so that locking reads such as
  ``SELECT ... FOR UPDATE`` on ``darshan_slots`` stay inside a single transaction.
"""

from collections.abc import AsyncIterator

from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.config import settings

engine: AsyncEngine = create_async_engine(
    settings.DATABASE_URL,
    pool_pre_ping=True,
)

AsyncSessionLocal = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
)


async def get_db() -> AsyncIterator[AsyncSession]:
    """FastAPI dependency yielding a request-scoped session."""
    async with AsyncSessionLocal() as session:
        yield session
