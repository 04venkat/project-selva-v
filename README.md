# Selva: Concurrency-safe booking and grounded RAG platform

Full-stack web application for Selva Vinayagar Shrine in Chennai. Visitors can book 15-minute darshan slots, check an astronomically computed observance calendar, read shrine heritage pages and ask questions to an assistant grounded in shrine documents.

[`ARCHITECTURE.md`](./ARCHITECTURE.md) covers design rationale, concurrency invariants and trade-offs.

## Architecture and implementation

- Each darshan slot holds six people. PostgreSQL pessimistic row locking (`SELECT ... FOR UPDATE`) and database-level `CHECK` constraints prevent overbooking, while cancellations lock `darshan_slots` before `bookings` to avoid deadlocks.
- Redis stores an `Idempotency-Key` state machine (`pending` and `done`) so network retries do not create duplicate bookings. It also handles cache-aside reads (`3600s` TTL) with non-blocking `SCAN` invalidation and a `ZSET` sliding-window rate limiter (`10 req/min` per IP) on `/chat`.
- The Q&A pipeline indexes 57 heading-chunked Markdown documents in PostgreSQL (`pgvector` HNSW with SHA-256 deduplication) and rewrites multi-turn follow-up questions before vector search.
- An empirically calibrated `0.42` cosine-distance refusal gate (`0.19` to `0.34` in-scope vs. `0.45` to `0.51` out-of-scope) rejects off-topic queries before calling the model.
- LLM calls disable SDK retries and use application-level full-jitter exponential backoff with primary-to-fallback model routing (`gemini-3.5-flash-lite` to `gemini-3.1-flash-lite`). During upstream `429` or `503` errors, the endpoint returns HTTP `200` in degraded mode with raw retrieved passages.
- The calendar generator computes monthly Chennai observances (Nov 2026 to Mar 2027) using `ephem` with 15-minute tithi sampling.

## Tech stack

- Backend: Python 3.12, FastAPI, Async SQLAlchemy 2.0, Alembic, PostgreSQL 16 (`pgvector`), Redis and Google Gemini API
- Frontend: React 19, TypeScript, Vite and Tailwind CSS v4
- Infrastructure and testing: multi-stage non-root Docker Compose, `pytest` (34 backend tests) and `Vitest` (62 frontend tests)

## Running locally with Docker Compose

1. Create `backend/.env` with your Gemini API key:

```env
GEMINI_API_KEY=your_gemini_api_key
```

2. Build and start the stack (`db`, `redis`, `api` and `frontend`):

```bash
docker compose up -d --build
```

3. Seed initial slots and observances, then ingest the RAG documents:

```bash
docker compose run --rm api python -m data.seed
docker compose run --rm api python -m app.rag.ingest
```

4. Open the services:
   - Frontend: `http://localhost:5173`
   - Backend health check: `http://localhost:8000/healthz`

## Running tests

```bash
# Backend (34 tests: concurrency, contact verification, RAG/LLM resilience)
cd backend && uv run pytest

# Frontend (62 tests: booking flow, assistant drawer, layout stability)
cd frontend && npx vitest run
```

## Current limits

- Built as an independent community project. It runs locally in Docker Compose and has not served production traffic.
- Shrine timings, founder history and several heritage entries still contain placeholder text pending review by the shrine committee.
