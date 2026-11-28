"""Private retrieval of already-collected generation diagnostics, behind the shared token.

Off unless `LITTLEPRESS_INTERNAL_DIAGNOSTICS_ENABLED` is set, and never in the published
contract. A run is found in the caller's own scope only.
"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from typing import Any, Literal, cast

from fastapi import APIRouter, HTTPException, Request, Response, status
from pydantic import BaseModel, ConfigDict

from littlepress_api.api.auth import CallerPrincipal
from littlepress_api.runs.diagnostics import DiagnosticRepository
from littlepress_api.runs.models import OperationStatus, UsageSummary
from littlepress_api.runs.repository import GenerationRepository
from littlepress_api.runs.store import Principal


class _DiagnosticStageResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    sequence: int
    stage: str
    attempt: int | None
    outcome: Literal["started", "success", "failed", "partial", "cancelled"]
    elapsed_ms: float | None
    raw_text: str | None
    lpml: str | None
    validation: dict[str, Any] | None
    qa: dict[str, Any] | None
    publish_policy: dict[str, Any] | None
    timings_ms: dict[str, float] | None
    auxiliary_run_id: str | None
    check_error: str | None
    error_code: str | None


class _DiagnosticRunResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schema_version: Literal[1] = 1
    run_id: str
    run_status: OperationStatus
    availability: Literal["available", "unavailable", "expired"]
    collection_status: Literal["collecting", "complete", "incomplete", "unavailable"]
    expires_at: datetime | None
    truncated: bool
    stages: list[_DiagnosticStageResponse]
    usage: UsageSummary | None


router = APIRouter(prefix="/internal/diagnostics", include_in_schema=False)


def diagnostic_not_found() -> HTTPException:
    """One response for a missing run and one outside the caller's scope."""
    return HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail="Not found.",
        headers={"Cache-Control": "no-store"},
    )


@router.get("/runs/{run_id}", response_model=_DiagnosticRunResponse)
async def get_run_diagnostics(
    run_id: str,
    request: Request,
    response: Response,
    principal: Principal = CallerPrincipal,
) -> _DiagnosticRunResponse:
    response.headers["Cache-Control"] = "no-store"
    formal_repository = cast(GenerationRepository, request.app.state.generation_repository)
    formal = await asyncio.to_thread(
        formal_repository.find_run_scoped,
        run_id=run_id,
        tenant_id=principal.tenant_id,
        project_id=principal.project_id,
        environment=principal.environment,
    )
    if formal is None:
        raise diagnostic_not_found()

    diagnostic_repository = cast(
        DiagnosticRepository, request.app.state.diagnostic_repository
    )
    now = datetime.now(UTC)
    diagnostic = await asyncio.to_thread(diagnostic_repository.find, run_id, now=now)
    if diagnostic is None:
        return _DiagnosticRunResponse(
            run_id=formal.run_id,
            run_status=formal.status,
            availability="unavailable",
            collection_status="unavailable",
            expires_at=None,
            truncated=False,
            stages=[],
            usage=formal.usage,
        )
    if diagnostic.expires_at <= now:
        return _DiagnosticRunResponse(
            run_id=formal.run_id,
            run_status=formal.status,
            availability="expired",
            collection_status="unavailable",
            expires_at=diagnostic.expires_at,
            truncated=diagnostic.truncated,
            stages=[],
            usage=formal.usage,
        )
    return _DiagnosticRunResponse(
        run_id=formal.run_id,
        run_status=formal.status,
        availability="available",
        collection_status=diagnostic.collection_status,
        expires_at=diagnostic.expires_at,
        truncated=diagnostic.truncated,
        stages=[_DiagnosticStageResponse.model_validate(stage) for stage in diagnostic.stages],
        usage=formal.usage,
    )


__all__ = ["router"]
