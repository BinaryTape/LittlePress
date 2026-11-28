"""Opt-in local Mac Catalyst preview; production and non-Mac hosts reject it."""

import os
import sys

from fastapi import APIRouter, Depends, HTTPException
from littlepress_playground.preview.native import SWIFTUI, create_native_preview_router


def swiftui_preview_enabled() -> bool:
    return (
        sys.platform == "darwin"
        and os.environ.get("LITTLEPRESS_PLAYGROUND_ENV") == "local-debug"
        and os.environ.get("LITTLEPRESS_LOCAL_NATIVE_PREVIEW") == "1"
    )


def require_local_swiftui_preview() -> None:
    if not swiftui_preview_enabled():
        raise HTTPException(403, "SwiftUI preview is available only in opted-in local Mac debug mode.")


def create_swiftui_preview_router() -> APIRouter:
    router = APIRouter()

    @router.get("/api/preview/capabilities")
    async def capabilities() -> dict[str, bool]:
        return {"swiftui": swiftui_preview_enabled()}

    router.include_router(
        create_native_preview_router(SWIFTUI),
        dependencies=[Depends(require_local_swiftui_preview)],
    )
    return router
