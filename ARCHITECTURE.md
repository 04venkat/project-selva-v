# Architecture: Selva Vinayagar Shrine

A full-stack platform for a Hindu temple covering timed darshan booking, a sacred calendar, heritage pages and a grounded assistant. The design concentrates on four concerns: correct concurrency under contention, Redis-backed coordination, resilient LLM calls and a retrieval pipeline that refuses off-topic questions.

```
browser ── FastAPI (uvicorn) ──┬── PostgreSQL 16 + pgvector   bookings, slots, calendar, knowledge chunks
  (nginx)                       └── Redis 7                     caches, rate limits, idempotency keys
                                        └── Gemini (generation, condensing, embeddings)
```

## 1. Booking capacity: `SELECT ... FOR UPDATE`

Each darshan window is a row in `darshan_slots` with `max_capacity` (6) and `booked_count`. The invariant `booked_count + party_size <= max_capacity` has to hold under concurrent requests.

A read-check-write without a lock fails when two requests read `booked_count = 5` at the same time, see room for one more and both write `6`, letting two bookings succeed in a window with one spot left. The reservation runs inside one explicit transaction:

1. Run `SELECT ... FROM darshan_slots WHERE id = :id FOR UPDATE` to acquire a row lock so any concurrent request for the same window blocks until the first commits and then reads the updated count.
2. Verify that the slot is open and the party fits; return `409 Conflict` if it does not.
3. Increment `booked_count`, insert the booking, flush and commit.

Three checks back up the lock:
- A `CHECK (booked_count BETWEEN 0 AND max_capacity)` constraint rejects an overbooked row at the database level if the lock were ever bypassed, and the application maps that violation to `409`.
- `party_size` is validated to `1..6` before any lock is taken.
- Locked reads pass `populate_existing` so the SQLAlchemy session never works from a stale in-memory count.

The concurrency tests (`backend/tests/test_concurrency.py`) fire 20 concurrent single-place requests at a six-place window and expect exactly six `201`s and fourteen `409`s with no `500`s. Removing `FOR UPDATE` causes all 20 to succeed, confirming the tests exercise the lock.

## 2. Deadlock-safe lock ordering

PostgreSQL deadlocks when two transactions acquire locks the other needs in opposite orders. The application prevents cycles with one rule: slot locks come first, booking locks come second and no transaction holds more than one slot lock.

Creating a booking locks one slot row and checks for an existing booking with the same `Idempotency-Key` without locking any booking row. If a unique violation occurs and the transaction retries, the first transaction has already rolled back, so the retry still holds at most one slot lock.

Cancelling a booking reads the booking row unlocked just to find which slot to lock. It then locks the slot first and the booking second, re-checking the booking status under that lock so two concurrent cancellations serialize on the slot and cannot release the same seats twice. The contact check runs on the initial unlocked read before any lock is taken, so a rejected request modifies nothing.

## 3. Redis: caching, rate limiting and idempotency

Redis holds shared state across API workers. Per-process memory would give a client ten requests per worker and drop replay protection on restart.

Monthly calendar events and heritage entries use cache-aside JSON with a 3600 s TTL and load from PostgreSQL on a miss. The seed script clears `events:*` with `SCAN` because `KEYS` blocks Redis while walking the full keyspace.

`/api/chat` enforces a sliding-window rate limit of 10 requests per minute per IP. Each request enters a sorted set scored by timestamp inside a `MULTI` pipeline:
- `ZREMRANGEBYSCORE` drops entries older than the window.
- `ZADD` adds the request using a member string with a UUID so two requests in the same millisecond count separately.
- `ZCARD` counts active entries; if the count exceeds the limit, the request is removed and rejected with `429` and `Retry-After`.

The rate-limit key uses the socket peer address because `X-Forwarded-For` is client-controlled and would let callers pick a fresh bucket on every request.

Bookings support an `Idempotency-Key` header. The first request claims the key with `SET NX`, storing a body fingerprint and a `pending` state. A duplicate arriving while the first is pending polls for up to two seconds and returns the stored `201`, while reusing the key with a different payload returns `422`. Any failure releases the claim so a retry can proceed, and a database unique constraint on `idempotency_key` backs this up if Redis loses state.

## 4. LLM resilience and degradation

The assistant makes up to three model calls per turn: condensing a follow-up, embedding the query and generating the answer.

HTTP `429` and `503` responses are retried up to two attempts per model with full-jitter exponential backoff, sleeping a random duration between zero and `min(4 s, 0.5 s × 2^attempt)` to spread out clients that failed together. The SDK's built-in retries are disabled so backoff is not multiplied underneath. Once the primary model exhausts its attempts, the fallback model runs with the same policy. Other errors (`400`, `404`, `500` or an empty response) skip retries and move straight to the next step.

Generation has a 10-second budget; condensing has 4 seconds and falls back to the joined last visitor message if it times out. When generation fails, the endpoint returns HTTP `200` with `mode: "degraded"` and the retrieved passages with their citations so the visitor still gets the source text, and degraded responses are excluded from the cache. An embedding failure returns `503` because retrieval cannot run without a query vector.

## 5. Multi-turn RAG over pgvector

Ingestion (`app/rag/ingest.py`) builds the knowledge index in five steps:
1. Split each Markdown document by heading and pack paragraphs into chunks of about 1,000 characters, prepending the heading so each embedding carries its section topic.
2. Hash each chunk with SHA-256 into a unique column and handle races with `ON CONFLICT DO NOTHING`.
3. Query existing hashes with `= ANY(:hashes)` and embed only new chunks so re-ingesting an unchanged corpus makes zero embedding calls.
4. Prune chunks whose hashes are no longer in the corpus so rewritten documents stop citing outdated text.
5. Generate one `Sacred Calendar` chunk per month and one moon-phases chunk directly from the events table so calendar answers match the calendar page.

Vectors are 768-dimensional (`gemini-embedding-001`, `output_dimensionality=768`) and indexed with HNSW using `vector_cosine_ops`.

Retrieval (`app/rag/retriever.py`) queries `ORDER BY embedding <=> CAST(:q AS vector) LIMIT 4` by cosine distance, where 0 is identical and 2 is opposite. If the top distance exceeds **0.42**, the pipeline refuses without calling the generation model. That threshold falls between the in-scope scores (0.17 to 0.37) and out-of-scope scores (0.46 to 0.51) measured on the corpus. Model-generated refusals are also detected and returned as refusals without attaching sources.

Follow-up turns such as "elaborate on that" carry no standalone retrieval signal, so when chat history is present, the last four turns and the new message are condensed into a standalone query before retrieval. The `0.42` gate runs on that condensed query: a follow-up about Apple after a Ganesha conversation condenses to "Apple stock price today", scores 0.49 and is refused. Client history is treated as untrusted input inside a separate prompt block instructing the model to take facts only from `CONTEXT`, with `[n]` citation markers stripped so old numbering cannot point to the wrong passage. The server attaches citations directly from the retrieved chunks.

Standalone answers are cached by query hash and date, while contextual answers use a separate namespace keyed by a hash of the history and question so two conversations condensing to the same query still keep distinct answers.

## Known limitations

- Redis is a single point of failure; if it goes down, rate limiting and idempotency fail with `500`.
- The contact check is server-enforced, though it is not a second authentication factor: anyone with a booking code who guesses the contact can view or cancel the booking, and the contact appears in access logs because it is passed in the lookup query string.
- Lunar dates are calculated with mean synodic-month arithmetic, so the assistant notes that they are approximate and avoids naming nakshatras or planetary positions.
- The scriptural and festival copy is starter content awaiting review by the shrine committee and a qualified teacher before public release.
