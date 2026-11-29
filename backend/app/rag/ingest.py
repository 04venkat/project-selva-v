"""Ingest Markdown documents into ``knowledge_chunks``.

Pipeline: split by heading, pack paragraphs into chunks of about 1,000 characters,
SHA-256 each chunk, skip hashes already in the table, embed only the new chunks,
then insert with ``ON CONFLICT (content_hash) DO NOTHING``.

Why hash-first: re-running ingest on unchanged documents costs zero embedding
calls. Embedding is the only paid step, so it is the one to avoid.

Run from ``backend/``:  ``uv run python -m app.rag.ingest``
"""

from __future__ import annotations

import asyncio
import hashlib
import re
import sys
from dataclasses import dataclass
from pathlib import Path

from collections import defaultdict
from datetime import date

from redis.asyncio import Redis
from sqlalchemy import select, text
from sqlalchemy.dialects.postgresql import insert as pg_insert

from app.cache.redis_client import delete_matching
from app.config import settings
from app.db.models import KnowledgeChunk, ShrineEvent
from app.db.session import AsyncSessionLocal, engine
from app.rag.llm import embed_texts, make_genai_client

DOCS_DIR = Path(__file__).resolve().parents[2] / "data" / "docs"
MAX_CHUNK_CHARS = 1000
EMBED_BATCH = 32

_HEADING = re.compile(r"^(#{1,6})\s+(.*)$")


@dataclass(frozen=True)
class Chunk:
    source_doc: str
    section_title: str | None
    content: str

    @property
    def content_hash(self) -> str:
        return hashlib.sha256(self.content.encode("utf-8")).hexdigest()


def _split_sections(markdown: str) -> list[tuple[str | None, str]]:
    """Return ``(heading, body)`` pairs. Text before the first heading gets ``None``.

    Blockquote lines (``> ...``) are dropped. In these documents they are reviewer
    notes, such as "the shrine committee should confirm this" or placeholders. If
    embedded, they would surface in visitor answers.
    """
    sections: list[tuple[str | None, list[str]]] = [(None, [])]
    for line in markdown.splitlines():
        m = _HEADING.match(line)
        if m:
            sections.append((m.group(2).strip(), []))
        elif line.lstrip().startswith(">"):
            continue
        else:
            sections[-1][1].append(line)
    return [(h, "\n".join(body).strip()) for h, body in sections if "\n".join(body).strip()]


def _pack(paragraphs: list[str], limit: int) -> list[str]:
    chunks: list[str] = []
    buf = ""
    for para in paragraphs:
        if buf and len(buf) + len(para) + 2 > limit:
            chunks.append(buf)
            buf = para
        else:
            buf = f"{buf}\n\n{para}" if buf else para
    if buf:
        chunks.append(buf)
    return chunks


def chunk_document(path: Path) -> list[Chunk]:
    markdown = path.read_text(encoding="utf-8")
    title_match = next((_HEADING.match(l) for l in markdown.splitlines() if _HEADING.match(l)), None)
    source_doc = title_match.group(2).strip() if title_match and len(title_match.group(1)) == 1 else path.stem

    chunks: list[Chunk] = []
    for heading, body in _split_sections(markdown):
        paragraphs = [p.strip() for p in re.split(r"\n\s*\n", body) if p.strip()]
        for piece in _pack(paragraphs, MAX_CHUNK_CHARS):
            # The heading is prepended so the embedding carries the section's topic.
            content = f"{heading}\n\n{piece}" if heading else piece
            chunks.append(Chunk(source_doc=source_doc, section_title=heading, content=content))
    return chunks


def calendar_chunks(events: list[ShrineEvent]) -> list[Chunk]:
    """One chunk per month from the events table, so "what is this month" has a source.

    Built from the database rather than a hand-written file, so it always matches
    what the calendar page shows. Dates are the approximations stored by the seed.
    """
    by_month: dict[str, list[ShrineEvent]] = defaultdict(list)
    for e in events:
        by_month[e.event_date.strftime("%Y-%m")].append(e)

    chunks: list[Chunk] = []
    for month_key in sorted(by_month):
        year, month = (int(p) for p in month_key.split("-"))
        label = date(year, month, 1).strftime("%B %Y")
        lines = [
            f"Sacred calendar for {label}.",
        ]
        for e in sorted(by_month[month_key], key=lambda x: x.event_date):
            booking = "Booking required." if e.requires_slot_booking else "Walk-in, no booking needed."
            tithi = f" {e.lunar_tithi}." if e.lunar_tithi else ""
            day = e.event_date.strftime("%A %d %B")
            lines.append(f"- {day}: {e.title}.{tithi} {e.description or ''} {booking}".rstrip())
        chunks.append(Chunk(source_doc="Sacred Calendar", section_title=label, content="\n".join(lines)))

    # One chunk listing every full and new moon in the calendar, so questions such
    # as "when is the next full moon" match directly. The visitor's "today" is in
    # the prompt, so the model can pick the next date from this list.
    moons = sorted((e for e in events if e.title.startswith(("Purnima", "Amavasya"))), key=lambda x: x.event_date)
    if moons:
        full = [e.event_date.strftime("%A %d %B %Y") for e in moons if e.title.startswith("Purnima")]
        new = [e.event_date.strftime("%A %d %B %Y") for e in moons if e.title.startswith("Amavasya")]
        chunks.append(
            Chunk(
                source_doc="Sacred Calendar",
                section_title="Moon Phases: Full Moon and New Moon Dates",
                content=(
                    "Moon phases in the shrine's calendar: the full moon (Purnima) and new moon (Amavasya) days.\n"
                    f"Full moon (Purnima) dates: {'; '.join(full) or 'none listed'}.\n"
                    f"New moon (Amavasya) dates: {'; '.join(new) or 'none listed'}."
                ),
            )
        )
    return chunks


async def ingest(paths: list[Path]) -> dict[str, int]:
    """Ingest the corpus and prune chunks that are no longer part of it.

    Pruning matters: without it, a rewritten document keeps its old chunks, and
    the assistant keeps citing text that was removed.
    """
    chunks: list[Chunk] = []
    for path in paths:
        chunks.extend(chunk_document(path))

    async with AsyncSessionLocal() as db:
        events = list((await db.execute(select(ShrineEvent))).scalars())
    chunks.extend(calendar_chunks(events))

    # Dedupe within this run as well as against the table.
    unique: dict[str, Chunk] = {}
    for c in chunks:
        unique.setdefault(c.content_hash, c)

    async with AsyncSessionLocal() as db, db.begin():
        # Delete every chunk whose hash is not in the current corpus.
        pruned = (
            await db.execute(
                text("DELETE FROM knowledge_chunks WHERE NOT (content_hash = ANY(:hashes))"),
                {"hashes": list(unique)},
            )
        ).rowcount

        existing_rows = await db.execute(
            text("SELECT content_hash FROM knowledge_chunks WHERE content_hash = ANY(:hashes)"),
            {"hashes": list(unique)},
        )
        existing = {row[0] for row in existing_rows}
        new_chunks = [c for h, c in unique.items() if h not in existing]

        client = make_genai_client()
        inserted = 0
        for i in range(0, len(new_chunks), EMBED_BATCH):
            batch = new_chunks[i : i + EMBED_BATCH]
            vectors = await embed_texts(client, [c.content for c in batch], task_type="RETRIEVAL_DOCUMENT")
            rows = [
                {
                    "source_doc": c.source_doc,
                    "section_title": c.section_title,
                    "content": c.content,
                    "content_hash": c.content_hash,
                    "embedding": v,
                }
                for c, v in zip(batch, vectors, strict=True)
            ]
            result = await db.execute(
                pg_insert(KnowledgeChunk)
                .values(rows)
                .on_conflict_do_nothing(index_elements=["content_hash"])
                .returning(KnowledgeChunk.id)
            )
            inserted += len(result.all())

    return {
        "pruned": pruned,
        "chunks_found": len(chunks),
        "unique_chunks": len(unique),
        "already_present": len(unique) - len(new_chunks),
        "embedded": len(new_chunks),
        "inserted": inserted,
    }


async def _main() -> None:
    paths = sorted(DOCS_DIR.glob("*.md"))
    if not paths:
        sys.exit(f"No Markdown documents found in {DOCS_DIR}")
    stats = await ingest(paths)
    # Answers cached before this ingest may cite text that has just changed.
    redis = Redis.from_url(settings.REDIS_URL, decode_responses=True)
    try:
        stats["answer_cache_cleared"] = await delete_matching(redis, "rag:answer:*")
    finally:
        await redis.aclose()
    print(f"Ingested {len(paths)} documents from {DOCS_DIR}: {stats}")
    await engine.dispose()


if __name__ == "__main__":
    asyncio.run(_main())
