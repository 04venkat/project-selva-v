"""Resilience tests for the generation chain. No live LLM quota is consumed.

The fake client raises the same ``APIError`` the SDK raises for each HTTP status,
so these tests exercise the real retry and classification logic.
"""

from __future__ import annotations

import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
import pytest_asyncio
from google.genai.errors import APIError
from redis.asyncio import Redis

from app.api import chat as chat_api
from app.config import settings
from app.main import app
from app.rag import llm
from app.rag.llm import FALLBACK_MODEL, PRIMARY_MODEL, UpstreamUnavailable, generate_answer
from app.schemas import Passage

pytestmark = pytest.mark.asyncio(loop_scope="session")


def _api_error(code: int) -> APIError:
    return APIError(code, {"error": {"code": code, "message": "test", "status": "TEST"}})


def _fake_client(side_effects: dict[str, list]) -> SimpleNamespace:
    """Each model gets a queue of outcomes: an exception to raise, or a text string."""
    queues = {m: list(v) for m, v in side_effects.items()}
    calls: list[str] = []

    async def generate_content(model, contents, config):
        calls.append(model)
        outcome = queues[model].pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return SimpleNamespace(text=outcome)

    client = SimpleNamespace(aio=SimpleNamespace(models=SimpleNamespace(generate_content=generate_content)))
    client.calls = calls  # type: ignore[attr-defined]
    return client


PASSAGES = [
    Passage(source_doc="Test Doc", section_title="Test Section", content="Each window is fifteen minutes.", distance=0.2)
]


@pytest.fixture(autouse=True)
def _no_backoff_sleep(monkeypatch):
    # Keep the jitter but remove the wall-clock wait, so the tests run quickly.
    monkeypatch.setattr(llm, "BACKOFF_BASE_S", 0.0)


async def test_primary_429_then_success_on_retry_stays_on_primary():
    client = _fake_client({PRIMARY_MODEL: [_api_error(429), "ok from primary"], FALLBACK_MODEL: []})
    text, model = await generate_answer(client, "q?", PASSAGES, "2026-12-01")
    assert (text, model) == ("ok from primary", PRIMARY_MODEL)
    assert client.calls == [PRIMARY_MODEL, PRIMARY_MODEL]


async def test_primary_exhausted_falls_back_to_secondary_model():
    client = _fake_client(
        {PRIMARY_MODEL: [_api_error(503), _api_error(503)], FALLBACK_MODEL: ["ok from fallback"]}
    )
    text, model = await generate_answer(client, "q?", PASSAGES, "2026-12-01")
    assert (text, model) == ("ok from fallback", FALLBACK_MODEL)
    assert client.calls == [PRIMARY_MODEL, PRIMARY_MODEL, FALLBACK_MODEL]


async def test_both_models_unavailable_raises_for_degradation():
    client = _fake_client(
        {
            PRIMARY_MODEL: [_api_error(503), _api_error(429)],
            FALLBACK_MODEL: [_api_error(503), _api_error(503)],
        }
    )
    with pytest.raises(UpstreamUnavailable):
        await generate_answer(client, "q?", PASSAGES, "2026-12-01")
    assert len(client.calls) == 4  # 2 attempts per model, no more


async def test_non_retryable_error_is_not_retried_or_failed_over():
    client = _fake_client({PRIMARY_MODEL: [_api_error(404)], FALLBACK_MODEL: ["unused"]})
    with pytest.raises(APIError):
        await generate_answer(client, "q?", PASSAGES, "2026-12-01")
    assert client.calls == [PRIMARY_MODEL]


@pytest_asyncio.fixture(loop_scope="session")
async def chat_client():
    redis = Redis.from_url(settings.REDIS_URL, decode_responses=True)
    app.state.redis = redis
    # ASGITransport skips lifespan, so the Gemini client is wired here as well.
    app.state.genai = llm.make_genai_client()
    app.dependency_overrides[chat_api.enforce_chat_rate_limit] = lambda: None
    transport = httpx.ASGITransport(app=app)
    try:
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
            yield c
    finally:
        app.dependency_overrides.clear()
        await redis.aclose()


async def test_degraded_response_returns_raw_passages_with_200(chat_client, monkeypatch):
    """When every LLM call fails, the endpoint returns the retrieved chunks, not an error."""
    monkeypatch.setattr(
        chat_api, "generate_answer", AsyncMock(side_effect=UpstreamUnavailable("down"))
    )
    # A unique question skips the answer cache, so the generation path actually runs.
    question = f"Who are Ganesha's parents? {uuid.uuid4().hex[:8]}"
    r = await chat_client.post("/api/chat", json={"question": question})

    assert r.status_code == 200
    body = r.json()
    assert body["mode"] == "degraded"
    assert body["answer"]
    assert body["passages"], "degraded responses must include the raw passages"
    assert body["citations"]
    assert all(p["content"] and p["source_doc"] for p in body["passages"])
    assert body["model_used"] is None


async def test_degraded_responses_are_not_cached(chat_client, monkeypatch):
    """A degraded answer must not be cached, or an outage would outlive itself by an hour."""
    question = f"What should I remove before entering the shrine? {uuid.uuid4().hex[:8]}"
    monkeypatch.setattr(
        chat_api, "generate_answer", AsyncMock(side_effect=UpstreamUnavailable("down"))
    )
    first = await chat_client.post("/api/chat", json={"question": question})
    assert first.json()["mode"] == "degraded"

    # The model is back. The same question must now get a generated answer, not a cached degraded one.
    monkeypatch.setattr(
        chat_api, "generate_answer", AsyncMock(return_value=("Remove footwear.", PRIMARY_MODEL))
    )
    second = await chat_client.post("/api/chat", json={"question": question})
    assert second.json()["mode"] == "generated"


async def test_model_refusal_shows_no_citations_and_is_not_cached(chat_client, monkeypatch):
    """Passages can be close but still not answer the question. The model's refusal
    must not be presented as sourced, and must not be cached.
    """
    from app.cache.redis_client import query_hash

    question = f"Who is Ganesha's mother? {uuid.uuid4().hex[:8]}"
    monkeypatch.setattr(
        chat_api,
        "generate_answer",
        AsyncMock(return_value=("I can't find that in the shrine's documents.", PRIMARY_MODEL)),
    )
    r = await chat_client.post("/api/chat", json={"question": question})
    body = r.json()
    assert body["mode"] == "refused"
    assert body["citations"] == []

    redis: Redis = app.state.redis
    assert await redis.get(f"rag:answer:{query_hash(question)}") is None
