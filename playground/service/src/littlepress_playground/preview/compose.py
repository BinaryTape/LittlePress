"""Local compose PNG route; bounded transport policy is shared by native workers."""

from fastapi import APIRouter
from littlepress_playground.preview.native import COMPOSE, create_native_preview_router


def create_compose_preview_router() -> APIRouter:
    return create_native_preview_router(COMPOSE)
