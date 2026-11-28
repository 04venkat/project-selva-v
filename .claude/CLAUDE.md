# Project Selva — Selva Vinayagar Shrine Full-Stack System

## Core Context
- Community web platform for Selva Vinayagar Shrine, a Hindu temple devoted to Lord Ganesha. Darshan is offered in timed windows; each window has a fixed capacity of 6 people.
- Built to demonstrate production-grade database concurrency, caching, grounded RAG, LLM resilience, and restrained editorial UI design.

## Backend Rules (Python 3.12 + FastAPI)
- Use `uv` for dependency management inside `backend/` (`pyproject.toml`).
- FastAPI: Use `@asynccontextmanager` `lifespan` for DB/Redis connection pools. Never use deprecated `@app.on_event`.
- Pydantic v2: Use `model_config = ConfigDict(from_attributes=True)` and `.model_dump()`.
- SQLAlchemy 2.0 (Async): Use `async_sessionmaker`, `select()`, and explicit transaction blocks.
- Concurrency: Any slot reservation MUST lock the target `darshan_slots` row using `.with_for_update()` before checking `booked_count + party_size <= max_capacity`. Return HTTP `409 Conflict` if capacity is exceeded.
- Idempotency & Rate Limiting: Use Redis (`redis.asyncio`) to cache monthly event queries (TTL 3600s), enforce sliding-window rate limiting on `/api/chat` (10 req/min per IP -> HTTP `429`), and deduplicate booking submissions via an `Idempotency-Key` header.
- RAG Pipeline: Do NOT use LangChain or LlamaIndex. Implement direct chunking, SHA-256 content-hash deduplication in `ingest.py`, and raw `pgvector` cosine distance (`<=>`) retrieval in `retriever.py`. Every LLM response must cite source document titles/sections and refuse answers outside retrieved context.
- LLM Resilience: Use `gemini-3.5-flash-lite` as the primary generation model via `google-genai`. Implement automatic fallback to `gemini-3.1-flash-lite` on HTTP `503`/`429` with jittered backoff, Redis response caching for identical normalized queries, and graceful degradation returning raw retrieved `pgvector` chunks with citations if all upstream LLM calls fail.
- Documentation: Include concise architectural docstrings on locking, indexing, resilience fallback, and RAG retrieval functions explaining *why* each pattern is used.

## Frontend Rules (React + TypeScript)
- Strictly follow `.claude/skills/shrine-editorial-ui/SKILL.md`.
- Maintain strict TypeScript interfaces matching backend Pydantic schemas.
