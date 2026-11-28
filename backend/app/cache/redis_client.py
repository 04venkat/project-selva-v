"""Redis helpers: cache-aside JSON, sliding-window rate limiting, idempotency keys.

Why Redis for these: every API worker must see the same counters and the same
idempotency state. Per-process memory would let a client get 10 requests per
worker instead of 10 per minute, and would lose replay protection on restart.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import math
import time
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any, Literal

from redis.asyncio import Redis

# Shared TTL for cache-aside entries (monthly events, heritage, embeddings, answers).
CACHE_TTL_S = 3600
# How long an Idempotency-Key stays reserved. A day covers client retry windows.
IDEMPOTENCY_TTL_S = 86400
# How long a duplicate request waits for an in-flight original before giving up.
IDEM_WAIT_S = 2.0
IDEM_POLL_S = 0.1


# ---------------------------------------------------------------------------
# Cache-aside JSON
# ---------------------------------------------------------------------------

async def cache_get_json(redis: Redis, key: str) -> Any | None:
    raw = await redis.get(key)
    return json.loads(raw) if raw is not None else None


async def cache_set_json(redis: Redis, key: str, value: Any, ttl: int = CACHE_TTL_S) -> None:
    """Callers must pass JSON-safe values (e.g. ``model_dump(mode="json")``)."""
    await redis.set(key, json.dumps(value), ex=ttl)


async def get_or_set_json(
    redis: Redis,
    key: str,
    loader: Callable[[], Awaitable[Any]],
    ttl: int = CACHE_TTL_S,
) -> Any:
    """Cache-aside: return the cached value, or load, store and return it.

    Why cache-aside instead of write-through: the database stays the source of
    truth, and a seed or admin edit only needs to delete the affected keys.
    """
    hit = await cache_get_json(redis, key)
    if hit is not None:
        return hit
    value = await loader()
    await cache_set_json(redis, key, value, ttl)
    return value


async def delete_matching(redis: Redis, pattern: str) -> int:
    """Delete keys matching ``pattern`` using SCAN.

    Why SCAN and not KEYS: KEYS walks the whole keyspace in one blocking call,
    which stalls Redis on a busy instance. SCAN returns in small batches.
    """
    deleted = 0
    async for key in redis.scan_iter(match=pattern, count=200):
        deleted += await redis.delete(key)
    return deleted


def normalize_query(text: str) -> str:
    """Canonical form used for cache keys and embedding cache keys.

    Lowercase, collapse whitespace, drop trailing punctuation, so that
    "Is there a Tuesday darshan?" and "is there a tuesday darshan" share one entry.
    """
    collapsed = " ".join(text.lower().split())
    return collapsed.rstrip("?!.,;: ")


def query_hash(text: str) -> str:
    return hashlib.sha256(normalize_query(text).encode("utf-8")).hexdigest()


# ---------------------------------------------------------------------------
# Sliding-window rate limiting
# ---------------------------------------------------------------------------

async def sliding_window_allow(
    redis: Redis, key: str, limit: int, window_s: int
) -> tuple[bool, int]:
    """Return ``(allowed, retry_after_seconds)`` for a sliding window of ``window_s``.

    Why a sorted set of timestamps: a fixed window lets a client send ``limit``
    requests at 00:59 and another ``limit`` at 01:00. Scoring each request by
    its time gives a true sliding window.

    Why a uuid in the member: two requests in the same millisecond would
    otherwise share one member and count once.

    Denied requests are removed again so they don't push the client further
    into the penalty period.
    """
    now_ms = time.time() * 1000
    window_ms = window_s * 1000
    member = f"{now_ms:.3f}-{uuid.uuid4().hex}"

    async with redis.pipeline(transaction=True) as pipe:
        pipe.zremrangebyscore(key, 0, now_ms - window_ms)
        pipe.zadd(key, {member: now_ms})
        pipe.zcard(key)
        pipe.expire(key, window_s)
        _, _, count, _ = await pipe.execute()

    if count <= limit:
        return True, 0

    async with redis.pipeline(transaction=True) as pipe:
        pipe.zrem(key, member)
        pipe.zrange(key, 0, 0, withscores=True)
        _, oldest = await pipe.execute()

    if oldest:
        _, oldest_score = oldest[0]
        retry_after = math.ceil((oldest_score + window_ms - now_ms) / 1000)
    else:
        retry_after = window_s
    return False, max(1, retry_after)


# ---------------------------------------------------------------------------
# Idempotency-Key deduplication for booking submissions
# ---------------------------------------------------------------------------

IdemKind = Literal["new", "replay", "pending", "mismatch"]


@dataclass(frozen=True)
class IdemResult:
    kind: IdemKind
    status: int = 0
    body: Any = None


def _idem_key(key: str) -> str:
    return f"idem:{key}"


def body_fingerprint(body_json: str) -> str:
    return hashlib.sha256(body_json.encode("utf-8")).hexdigest()


async def idem_begin(redis: Redis, key: str, fingerprint: str) -> IdemResult:
    """Claim an Idempotency-Key, or report what happened to an earlier claim.

    Why SET NX: exactly one of several concurrent duplicates wins the claim. The
    others read the winner's state instead of running the booking again.

    The stored fingerprint is a hash of the request body. Reusing a key with a
    different body is a client bug, so it gets a 422 rather than a replay.
    """
    k = _idem_key(key)
    pending = json.dumps({"state": "pending", "hash": fingerprint})
    loop = asyncio.get_running_loop()
    deadline = loop.time() + IDEM_WAIT_S

    while True:
        if await redis.set(k, pending, nx=True, ex=IDEMPOTENCY_TTL_S):
            return IdemResult("new")

        raw = await redis.get(k)
        if raw is None:
            # The original request released its claim after failing. Try again.
            continue

        entry = json.loads(raw)
        if entry["hash"] != fingerprint:
            return IdemResult("mismatch")
        if entry["state"] == "done":
            return IdemResult("replay", status=entry["status"], body=entry["body"])
        if loop.time() >= deadline:
            return IdemResult("pending")
        await asyncio.sleep(IDEM_POLL_S)


async def idem_finish(
    redis: Redis, key: str, fingerprint: str, status: int, body: Any
) -> None:
    done = json.dumps({"state": "done", "hash": fingerprint, "status": status, "body": body})
    await redis.set(_idem_key(key), done, ex=IDEMPOTENCY_TTL_S)


async def idem_release(redis: Redis, key: str) -> None:
    """Drop the claim when the request failed, so the client can retry."""
    await redis.delete(_idem_key(key))
