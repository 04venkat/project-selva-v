"""Vector retrieval over ``knowledge_chunks`` using raw pgvector cosine distance.

Why raw ``<=>`` SQL instead of the ORM's ``cosine_distance()``: the spec asks for
the operator to be visible, and the same SQL can be run directly against the
database when tuning. Cosine distance (0 = identical, 2 = opposite) is used
because the embeddings are not normalized to unit length by the caller.

Why retrieval reads from HNSW: the ``ORDER BY embedding <=> q LIMIT k`` shape is
the one the HNSW index serves. Filtering by distance in WHERE would not use it.
"""

from __future__ import annotations

from dataclasses import dataclass

from google import genai
from redis.asyncio import Redis
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.cache.redis_client import cache_get_json, cache_set_json, query_hash
from app.rag.llm import embed_texts

TOP_K = 4
# Top-1 cosine distance above this means off-topic: refuse without calling the LLM.
# Calibrated on the 57-chunk corpus (gemini-embedding-001, 768-d, RETRIEVAL_QUERY):
#   in-scope questions    0.19 - 0.34 (worst: "When is the next full moon?", 0.342;
#                         "Who is Kubera?", 0.323)
#   out-of-scope          0.45 - 0.51 (closest: the general election question, 0.448)
# 0.42 sits in the gap between the two groups. Re-measure after corpus changes.
RAG_MAX_DISTANCE = 0.42
QUERY_EMBEDDING_TTL_S = 86400

_SEARCH_SQL = text(
    """
    SELECT source_doc, section_title, content,
           embedding <=> CAST(:q AS vector) AS distance
    FROM knowledge_chunks
    ORDER BY embedding <=> CAST(:q AS vector)
    LIMIT :k
    """
)


@dataclass(frozen=True)
class RetrievedChunk:
    source_doc: str
    section_title: str | None
    content: str
    distance: float


async def embed_query_cached(
    redis: Redis, client: genai.Client, question: str
) -> list[float]:
    """Embed a question, caching the vector by normalized-query hash.

    Caching the embedding saves one upstream call per repeated question, and it
    also keeps repeats working when the embedding API is briefly down.
    """
    key = f"embed:query:{query_hash(question)}"
    cached = await cache_get_json(redis, key)
    if cached is not None:
        return cached
    (vector,) = await embed_texts(client, [question], task_type="RETRIEVAL_QUERY")
    await cache_set_json(redis, key, vector, ttl=QUERY_EMBEDDING_TTL_S)
    return vector


def _vector_literal(vector: list[float]) -> str:
    return "[" + ",".join(repr(float(x)) for x in vector) + "]"


async def search(db: AsyncSession, vector: list[float], k: int = TOP_K) -> list[RetrievedChunk]:
    rows = (
        await db.execute(
            _SEARCH_SQL,
            {"q": _vector_literal(vector), "k": k},
        )
    ).all()
    return [
        RetrievedChunk(
            source_doc=r.source_doc,
            section_title=r.section_title,
            content=r.content,
            distance=float(r.distance),
        )
        for r in rows
    ]
