"""Gemini client construction, embeddings and resilient answer generation.

Resilience policy (see ``generate_answer``):
- Retry 429/503 with full-jitter exponential backoff, at most 2 attempts per model.
- Fall back from the primary model to the fallback model after retries run out.
- Anything else (400, 404, 500, timeouts) is not retried. It goes to the caller,
  which degrades the response.

Why the SDK's own retries are disabled: the SDK retries 5 times by default, and
those retries sit underneath ours. Ten calls with our backoff would become fifty
HTTP requests during an outage, which is exactly the load we are trying to shed.
"""

from __future__ import annotations

import asyncio
import random
from collections.abc import Awaitable, Callable
from typing import Literal, TypeVar

from google import genai
from google.genai import types
from google.genai.errors import APIError

from app.config import settings
from app.schemas import Passage

PRIMARY_MODEL = "gemini-3.5-flash-lite"
FALLBACK_MODEL = "gemini-3.1-flash-lite"
EMBED_MODEL = "gemini-embedding-001"
EMBED_DIM = 768

RETRYABLE_STATUS = {429, 503}
ATTEMPTS_PER_MODEL = 2
EMBED_ATTEMPTS = 3
BACKOFF_BASE_S = 0.5
BACKOFF_CAP_S = 4.0

T = TypeVar("T")


class UpstreamUnavailable(Exception):
    """Primary and fallback models both returned retryable errors."""


class EmptyModelResponse(Exception):
    """The model returned no text."""


def make_genai_client() -> genai.Client:
    return genai.Client(
        api_key=settings.GEMINI_API_KEY.get_secret_value(),
        http_options=types.HttpOptions(
            retry_options=types.HttpRetryOptions(attempts=1),
        ),
    )


async def _call_with_backoff(make_call: Callable[[], Awaitable[T]], attempts: int) -> T:
    """Retry 429/503 with full-jitter backoff. Full jitter spreads retries across
    the interval, so clients that failed together don't all retry together.
    """
    for attempt in range(attempts):
        try:
            return await make_call()
        except APIError as exc:
            if exc.code not in RETRYABLE_STATUS or attempt == attempts - 1:
                raise
            delay = random.uniform(0, min(BACKOFF_CAP_S, BACKOFF_BASE_S * 2**attempt))
            await asyncio.sleep(delay)
    raise AssertionError("unreachable")


async def embed_texts(
    client: genai.Client,
    texts: list[str],
    task_type: Literal["RETRIEVAL_DOCUMENT", "RETRIEVAL_QUERY"],
) -> list[list[float]]:
    """Embed a batch. Every vector is checked to be 768-dimensional before use,
    because a mismatched dimension would fail at insert time with a confusing error.
    """
    async def call():
        return await client.aio.models.embed_content(
            model=EMBED_MODEL,
            contents=texts,
            config=types.EmbedContentConfig(
                task_type=task_type,
                output_dimensionality=EMBED_DIM,
            ),
        )

    response = await _call_with_backoff(call, EMBED_ATTEMPTS)
    vectors = [list(e.values or []) for e in response.embeddings or []]
    if len(vectors) != len(texts) or any(len(v) != EMBED_DIM for v in vectors):
        raise ValueError(f"Embedding shape mismatch: expected {len(texts)}x{EMBED_DIM}")
    return vectors


SYSTEM_INSTRUCTION = (
    "You are the assistant for Selva Vinayagar Shrine, a Hindu temple devoted to Lord Ganesha "
    "(Vinayagar). Visitors come from many traditions within Hinduism and from other faiths. "
    "Answer ONLY from the numbered context passages supplied with each question. Be respectful, "
    "warm and inclusive: where traditions differ, say so briefly and attribute the view "
    "(for example, \"in some traditions\"). Give the relevant context a visitor would want, "
    "such as family relationships, related deities, festival dates and rites, when the passages "
    "contain them. If the passages do not contain the answer, reply exactly: "
    "\"I can't find that in the shrine's documents.\" "
    "Never invent dates, times, lunar or planetary positions, nakshatras, rashis, prices or "
    "scripture quotations. The calendar gives only approximate dates for new moon, full moon and "
    "Chaturthi days; say so when relevant. Cite passages inline by their number, like [1]. "
    "Do not open with a greeting. Keep answers under 180 words."
)


def build_prompt(question: str, passages: list[Passage], today: str) -> str:
    """``today`` is the Indian Standard Time date, so questions like "next full moon"
    can be answered against the calendar passages.
    """
    context = "\n\n".join(
        f"[{i}] {p.source_doc} — {p.section_title or 'Untitled'}\n{p.content}"
        for i, p in enumerate(passages, start=1)
    )
    return f"TODAY (Indian Standard Time): {today}\n\nCONTEXT:\n{context}\n\nQUESTION: {question}"


async def generate_answer(
    client: genai.Client, question: str, passages: list[Passage], today: str
) -> tuple[str, str]:
    """Return ``(answer_text, model_used)``.

    Raises ``UpstreamUnavailable`` if both models return 429/503 after retries.
    Any other error propagates, and the caller degrades.
    """
    prompt = build_prompt(question, passages, today)
    config = types.GenerateContentConfig(
        system_instruction=SYSTEM_INSTRUCTION,
        temperature=0.2,
        max_output_tokens=512,
    )

    last_exc: APIError | None = None
    for model in (PRIMARY_MODEL, FALLBACK_MODEL):
        async def call(m: str = model):
            return await client.aio.models.generate_content(
                model=m, contents=prompt, config=config
            )

        try:
            response = await _call_with_backoff(call, ATTEMPTS_PER_MODEL)
        except APIError as exc:
            if exc.code in RETRYABLE_STATUS:
                last_exc = exc
                continue
            raise

        text = (response.text or "").strip()
        if not text:
            raise EmptyModelResponse(f"{model} returned no text")
        return text, model

    raise UpstreamUnavailable("Primary and fallback models unavailable") from last_exc
