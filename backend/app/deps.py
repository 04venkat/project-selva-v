"""FastAPI dependencies for shared clients created in the lifespan hook."""

from fastapi import Request
from google import genai
from redis.asyncio import Redis


def get_redis(request: Request) -> Redis:
    return request.app.state.redis


def get_genai(request: Request) -> genai.Client:
    return request.app.state.genai
