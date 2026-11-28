# syntax=docker/dockerfile:1
# Multi-stage build. The builder resolves dependencies from uv.lock; the runtime stage
# gets only the venv and the application code, and runs as an unprivileged user.

ARG PYTHON_IMAGE=python:3.12-slim-bookworm
ARG UV_IMAGE=ghcr.io/astral-sh/uv:0.13.10

FROM ${UV_IMAGE} AS uv

# ---- builder: resolve and install locked dependencies ----------------------------
FROM ${PYTHON_IMAGE} AS builder
COPY --from=uv /uv /uvx /bin/

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    UV_PROJECT_ENVIRONMENT=/opt/venv

WORKDIR /build
# Only the files that define the environment, so this layer caches until they change.
COPY pyproject.toml uv.lock .python-version ./
# --frozen: fail if uv.lock does not match pyproject.toml, so builds are reproducible.
# --no-dev: test tooling stays out of the image.
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --frozen --no-dev --no-install-project

# ---- runtime ----------------------------------------------------------------------
FROM ${PYTHON_IMAGE} AS runtime

ENV PATH=/opt/venv/bin:$PATH \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

RUN groupadd --system --gid 10001 app \
 && useradd --system --uid 10001 --gid app --home-dir /app --shell /usr/sbin/nologin app

COPY --from=builder /opt/venv /opt/venv

WORKDIR /app
# Copied owned by root and readable by all: the app user can read code but not change it.
COPY alembic.ini ./
COPY alembic ./alembic
COPY app ./app
COPY data ./data

USER app
EXPOSE 8000

HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=5 \
  CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/healthz', timeout=2)"]

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
