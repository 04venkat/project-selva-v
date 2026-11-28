# Architecture: Selva Vinayagar Shrine

A full-stack platform for a Hindu temple: timed darshan booking, a sacred calendar, heritage pages, and a grounded assistant. The design concentrates on four concerns: correct concurrency under contention, Redis-backed coordination, resilient LLM calls, and a retrieval pipeline that refuses off-topic questions.

```
browser ── FastAPI (uvicorn) ──┬── PostgreSQL 16 + pgvector   bookings, slots, calendar, knowledge chunks
  (nginx)                       └── Redis 7                     caches, rate limits, idempotency keys
                                        └── Gemini (generation, condensing, embeddings)
```

## 1. Booking capacity: `SELECT ... FOR UPDATE`

Each darshan window is a row in `darshan_slots` with `max_capacity` (6) and `booked_count`. The rule is `booked_count + party_size <= max_capacity`, and it has to hold under concurrent requests.

A read-check-write without a lock fails. Two requests read `booked_count = 5` and both see room for one more. Both write `6`, and two bookings succeed in a window with room for one. The reservation runs in one explicit transaction:

1. `SELECT ... FROM darshan_slots WHERE id = :id FOR UPDATE`. This takes a row lock. A second request for the same window blocks here until the first commits, and then reads the updated count.
2. Check that the slot is open and that the party fits. If it doesn't, return `409 Conflict`.
3. Increment `booked_count`, insert the booking, flush, and commit.

Three backstops sit behind the lock:
- A `CHECK (booked_count BETWEEN 0 AND max_capacity)` constraint. If the lock were ever bypassed, PostgreSQL rejects the overbooked row, and the application maps that violation to `409`.
- `party_size` is validated to `1..6` before any lock is taken.
- `populate_existing` on locked reads, so the session never works from a stale in-memory count.

The concurrency tests (`backend/tests/test_concurrency.py`) fire 20 concurrent single-place requests at a six-place window and expect exactly six `201`s and fourteen `409`s, with no `500`s. Removing the `FOR UPDATE` makes them fail with all 20 accepted, so the tests exercise the lock.

## 2. Deadlock-safe lock ordering

PostgreSQL deadlocks when two transactions hold locks the other needs in opposite orders. The code avoids that with one global rule: **slot locks come first, booking locks second, and no transaction holds more than one slot lock.**

- **Create** locks one slot row. It then checks for an existing booking with the same `Idempotency-Key`. It never locks a booking row. If a unique violation occurs and the transaction is retried, the first transaction has already rolled back, so the retry never holds two slot locks.
- **Cancel** reads the booking without a lock, only to learn which slot to lock. It then locks the slot, then locks the booking, and re-checks the booking's status under that lock. Two cancels of the same booking therefore serialize on the slot and cannot release the same seats twice.

Because every transaction takes at most one slot lock, and booking locks are taken only after the slot lock, no cycle can form. The contact check in cancel runs on the unlocked read, before any lock, so a rejected request changes nothing.

## 3. Redis: caching, rate limiting, idempotency

Redis holds state that every API worker must share. Per-process memory would let a client get ten requests per worker, and would lose replay protection on restart.

**Cache-aside JSON (TTL 3600 s).** Monthly calendar events and heritage entries are loaded from PostgreSQL on a miss and stored as JSON. The seed clears `events:*` with `SCAN`, not `KEYS`, because `KEYS` blocks Redis for the whole keyspace walk.

**Sliding-window rate limit on `/api/chat` (10 requests per minute per IP).** Each request is a member of a sorted set scored by its timestamp, in a `MULTI` pipeline:
- `ZREMRANGEBYSCORE` removes entries older than the window.
- `ZADD` adds this request. The member includes a UUID, so two requests in the same millisecond count separately.
- `ZCARD` counts the window. Over the limit, the request is removed again and gets `429` with `Retry-After`.

The key is the socket peer address. `X-Forwarded-For` is client-controlled, so trusting it would let a client choose a new bucket on every request.

**Idempotency for bookings.** The client sends `Idempotency-Key`. The first request claims it with `SET NX`, storing a fingerprint of the request body and a `pending` state. A duplicate that arrives while the first is pending polls for up to two seconds, then gets the stored `201`. The same key with a different body gets `422`. Any failure releases the claim, so a retry can run. A database unique constraint on `idempotency_key` backs this up if Redis state is ever lost.

## 4. LLM resilience and degradation

The assistant makes up to three kinds of model call: condensing a follow-up, embedding the query, and generating the answer. Each one has the same failure policy.

- **Retries.** HTTP `429` and `503` are retried with full-jitter exponential backoff: a random delay between zero and `min(4 s, 0.5 s × 2^attempt)`, two attempts per model. Full jitter spreads clients that failed together, so they don't retry together. The SDK's own retries are disabled, so the backoff is not multiplied underneath.
- **Fallback.** After the primary model's attempts are exhausted, the fallback model gets the same policy.
- **Not retried.** Any other error, such as `400`, `404`, `500`, or an empty response, goes straight to the next step. Retrying a request that will fail the same way only adds load.
- **Budgets.** Generation has a 10-second budget. Condensing has 4 seconds, and falls back to the joined last visitor message if it runs out.
- **Degradation.** If generation fails, the endpoint returns HTTP `200` with `mode: "degraded"` and the retrieved passages with their citations, so the visitor still gets the source material. Degraded answers are never cached, so an outage can't outlive itself.
- **Embedding failure** returns `503`. Without a query vector there is nothing to retrieve, so there is no passage fallback.

## 5. Multi-turn RAG over pgvector

**Ingestion** (`app/rag/ingest.py`):
1. Split each Markdown document by heading, then pack paragraphs into chunks of about 1,000 characters. The heading is prepended, so the embedding carries the section topic.
2. Hash each chunk with SHA-256. The hash column is unique, and `ON CONFLICT DO NOTHING` handles races.
3. Query existing hashes with `= ANY(:hashes)` and embed only new chunks, so re-ingesting an unchanged corpus costs no embedding calls.
4. Prune every chunk whose hash is no longer in the corpus. Without pruning, a rewritten document would keep citing its old text.
5. Generate a `Sacred Calendar` chunk per month, and a moon-phases chunk, from the events table. The calendar answers come from the same database the calendar page reads.

The vectors are 768-dimensional (`gemini-embedding-001`, `output_dimensionality=768`), stored in an HNSW index with `vector_cosine_ops`.

**Retrieval** (`app/rag/retriever.py`) runs raw SQL: `ORDER BY embedding <=> CAST(:q AS vector) LIMIT 4`, using cosine distance (0 is identical, 2 is opposite).

**Refusal gate.** If the top distance exceeds **0.42**, the answer is refused without calling the model. The cutoff was calibrated on the corpus. In-scope questions scored 0.17 to 0.37, and out-of-scope questions scored 0.46 to 0.51. The cutoff sits in the gap. A model-generated refusal is also detected, and shown as a refusal rather than as a sourced answer.

**Multi-turn memory.** A follow-up such as "elaborate on that" has no retrievable meaning alone, so with history present the last four turns and the new question are condensed into a standalone query. Two rules matter here:
- The gate runs on the standalone query. A follow-up about Apple after a conversation about Ganesha condenses to "Apple stock price today", scores 0.49, and is refused. The conversation can't make an off-topic question in scope.
- History is untrusted client input. It goes in its own block that says facts come only from CONTEXT. Its `[n]` citation markers are stripped, so old numbering can't point at the wrong passage. Citations are built by the server from retrieved chunks, never taken from the model's text.

**Caching** keys standalone answers by query hash and date. Contextual answers use a separate namespace, keyed by a hash of the history and the question. Two conversations can condense to the same query, and each still needs its own answer.

## Known limitations

- **Redis is a hard dependency.** If it is down, rate limiting and idempotency fail, and requests return `500`. A production deployment would need an explicit policy here.
- **The contact check is server-enforced but not a second factor.** Anyone holding a booking code who guesses the contact can read or cancel the booking. The contact travels in the query string of the lookup, so it appears in access logs.
- **Lunar dates are approximate.** They come from mean synodic-month arithmetic, not an ephemeris. The assistant states this and does not invent nakshatras or planetary positions.
- **Content review.** The scriptural and festival text is starter material and needs review by the shrine committee and a qualified teacher before publication.
