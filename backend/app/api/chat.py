"""POST /api/chat: grounded question answering over the shrine's documents.

Order of operations (each step can end the request early):
1. Rate limit (10 requests / minute / IP). Applies to cache hits too, so a cached
   answer can't be used to bypass the limit.
2. Answer cache by normalized question. Only LLM-generated answers are stored.
3. Embed the question and retrieve the top-4 chunks.
4. Refuse without calling the LLM if nothing is close enough.
5. Generate: primary model, then fallback, with jittered backoff on 429/503.
6. If generation fails, degrade: return the raw passages with citations, HTTP 200.

Why cache only generated answers: a degraded response cached for an hour would
keep serving raw excerpts after the model recovered.
"""

from __future__ import annotations

import asyncio
from datetime import datetime
from typing import Annotated
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Request
from google import genai
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.cache.redis_client import (
    CACHE_TTL_S,
    cache_get_json,
    cache_set_json,
    query_hash,
    sliding_window_allow,
)
from app.db.session import get_db
from app.deps import get_genai, get_redis
from app.rag.llm import generate_answer
from app.rag.retriever import RAG_MAX_DISTANCE, RetrievedChunk, embed_query_cached, search
from app.schemas import ChatRequest, ChatResponse, Citation, Passage

router = APIRouter(tags=["chat"])

CHAT_RATE_LIMIT = 10
CHAT_RATE_WINDOW_S = 60
GENERATION_BUDGET_S = 10.0

REFUSAL = (
    "I can't find that in the shrine's documents, so I won't guess. "
    "Please ask the shrine volunteers directly."
)
REFUSAL_MARKER = "i can't find that in the shrine's documents"  # must match SYSTEM_INSTRUCTION
DEGRADED = (
    "The answer service is busy right now. These are the most relevant passages "
    "from the shrine's documents."
)


async def enforce_chat_rate_limit(
    request: Request,
    redis: Annotated[Redis, Depends(get_redis)],
) -> None:
    """Key on the socket peer address. X-Forwarded-For is client-controlled, so
    trusting it would let any caller pick a new bucket per request.
    """
    ip = request.client.host if request.client else "unknown"
    allowed, retry_after = await sliding_window_allow(
        redis, f"ratelimit:chat:{ip}", CHAT_RATE_LIMIT, CHAT_RATE_WINDOW_S
    )
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail="Too many questions. Please wait a minute and try again.",
            headers={"Retry-After": str(retry_after)},
        )


def _citations(chunks: list[RetrievedChunk]) -> list[Citation]:
    seen: set[tuple[str, str | None]] = set()
    out: list[Citation] = []
    for c in chunks:
        key = (c.source_doc, c.section_title)
        if key not in seen:
            seen.add(key)
            out.append(Citation(source_doc=c.source_doc, section_title=c.section_title))
    return out


@router.post(
    "/chat",
    response_model=ChatResponse,
    dependencies=[Depends(enforce_chat_rate_limit)],
)
async def chat(
    payload: ChatRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    redis: Annotated[Redis, Depends(get_redis)],
    client: Annotated[genai.Client, Depends(get_genai)],
) -> ChatResponse:
    today = datetime.now(ZoneInfo("Asia/Kolkata")).date().isoformat()
    # Hashed so keys stay short. The date is part of the key so an answer about "the
    # next full moon" is not replayed after the day has changed.
    cache_key = f"rag:answer:{query_hash(payload.question)}:{today}"
    cached = await cache_get_json(redis, cache_key)
    if cached is not None:
        return ChatResponse(**cached, mode="cached")

    # Failing here means no vector exists, so the raw-passage fallback can't run.
    # That is a 503, not a degraded answer. See the README for this gap.
    try:
        vector = await embed_query_cached(redis, client, payload.question)
    except Exception as exc:
        raise HTTPException(503, "The assistant is temporarily unavailable. Please try again shortly.") from exc

    chunks = await search(db, vector)
    if not chunks or chunks[0].distance > RAG_MAX_DISTANCE:
        return ChatResponse(answer=REFUSAL, citations=[], mode="refused")

    passages = [
        Passage(
            source_doc=c.source_doc,
            section_title=c.section_title,
            content=c.content,
            distance=c.distance,
        )
        for c in chunks
    ]
    citations = _citations(chunks)

    try:
        answer, model_used = await asyncio.wait_for(
            generate_answer(client, payload.question, passages, today),
            timeout=GENERATION_BUDGET_S,
        )
    except Exception:
        # Any failure to produce an answer degrades instead of erroring. This
        # covers exhausted 429/503 retries, timeouts, non-retryable API errors,
        # and empty responses. Each one shows the same passages.
        return ChatResponse(
            answer=DEGRADED,
            citations=citations,
            mode="degraded",
            passages=passages,
        )

    # The model can refuse on its own when the passages are close but do not answer
    # the question. Show that as a refusal: no citations, and not cached.
    if REFUSAL_MARKER in answer.lower().replace("’", "'"):
        return ChatResponse(answer=REFUSAL, citations=[], mode="refused")

    result = {"answer": answer, "citations": [c.model_dump() for c in citations], "model_used": model_used}
    await cache_set_json(redis, cache_key, result, ttl=CACHE_TTL_S)
    return ChatResponse(**result, mode="generated")
