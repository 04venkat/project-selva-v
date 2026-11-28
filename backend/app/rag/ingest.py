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

from sqlalchemy import text
from sqlalchemy.dialects.postgresql import insert as pg_insert

from app.db.models import KnowledgeChunk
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
    """Return ``(heading, body)`` pairs. Text before the first heading gets ``None``."""
    sections: list[tuple[str | None, list[str]]] = [(None, [])]
    for line in markdown.splitlines():
        m = _HEADING.match(line)
        if m:
            sections.append((m.group(2).strip(), []))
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


async def ingest(paths: list[Path]) -> dict[str, int]:
    chunks: list[Chunk] = []
    for path in paths:
        chunks.extend(chunk_document(path))

    # Dedupe within this run as well as against the table.
    unique: dict[str, Chunk] = {}
    for c in chunks:
        unique.setdefault(c.content_hash, c)

    async with AsyncSessionLocal() as db, db.begin():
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
    print(f"Ingested {len(paths)} documents from {DOCS_DIR}: {stats}")
    await engine.dispose()


if __name__ == "__main__":
    asyncio.run(_main())
