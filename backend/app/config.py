"""Application settings loaded from ``backend/.env``.

The env file path is anchored to this module's location rather than the
process working directory, so ``uv run`` and ``alembic`` behave the same
regardless of where they are launched from.
"""

from functools import lru_cache
from pathlib import Path

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[1]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=BACKEND_DIR / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    DATABASE_URL: str
    REDIS_URL: str
    # SecretStr keeps the key out of reprs, logs and tracebacks.
    GEMINI_API_KEY: SecretStr


@lru_cache
def get_settings() -> Settings:
    """Cached so the .env file is parsed once per process."""
    return Settings()  # type: ignore[call-arg]


settings = get_settings()
