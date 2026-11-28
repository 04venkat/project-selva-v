# Selva Vinayagar Shrine: frontend

React, TypeScript, Vite and Tailwind CSS v4. Talks to the FastAPI backend at `http://localhost:8000/api`.

## Run

```
npm install
npm run dev          # serves http://localhost:5173 (strict port: the backend's CORS allows only this origin)
```

Start the backend first (`backend/`: `uv run uvicorn app.main:app --port 8000`).

Open the app at `http://localhost:5173`, not `127.0.0.1`: the backend's CORS allowlist is `localhost` only.

## Checks

```
npm run lint         # oxlint
npm test             # Vitest: API classification, idempotency keys, time helpers, every page, drawer and chat states
npm run build        # type check and production build
npm run check:api    # compares src/api/types.ts with the backend's live /openapi.json (backend must be running)
```

## Design notes

- Visual system: `.claude/skills/shrine-editorial-ui/SKILL.md`. Tokens live in `src/index.css`.
- Motion: the `animate` skill's ease-out curve and duration bands. Everything animated is cut to a short fade under `prefers-reduced-motion`.
- Shrine time is Asia/Kolkata wherever the visitor is (`src/lib/time.ts`).
- Idempotency-Key: one UUID per submission attempt. Reused only to resend the same body after a network error or a "still being processed" response (`src/lib/idempotency.ts`).
- Editorial content the backend does not supply is in `src/content/shrine.ts`. Aarti times and sanctum hours are provisional.

## Known limits

- `GET /api/bookings/{code}` and `POST /api/bookings/{code}/cancel` need only the code. The contact check on the manage page is a convenience, not a security control.
- `crypto.randomUUID()` needs a secure context. `localhost` is one; a LAN address over plain HTTP is not.
- Fonts load from Google Fonts.
