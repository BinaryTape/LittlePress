"""`GET /metrics`: mounted only when `LITTLEPRESS_METRICS_ENABLED` is set, behind the shared token."""

from __future__ import annotations

from fastapi import APIRouter, Request, Response

from littlepress_api.api.auth import CallerPrincipal
from littlepress_api.platform.metrics import CONTENT_TYPE, ServerMetrics
from littlepress_api.runs.store import Principal

router = APIRouter(include_in_schema=False)


@router.get("/metrics")
async def metrics(request: Request, principal: Principal = CallerPrincipal) -> Response:
    server: ServerMetrics = request.app.state.metrics
    return Response(
        server.registry.render(), media_type=CONTENT_TYPE, headers={"Cache-Control": "no-store"}
    )


__all__ = ["router"]
