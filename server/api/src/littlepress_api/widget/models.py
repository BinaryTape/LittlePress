"""Widget generation and data-update request and response models."""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from littlepress_foundation.contracts import GenerationError, SurfaceArtifact, UsageSummary
from littlepress_api.runs.models import OperationStatus


class GenerationOperationResponse(BaseModel):
    run_id: str
    request_id: str
    status: OperationStatus
    event_url: str
    status_url: str
    artifact: SurfaceArtifact | None = None
    error: GenerationError | None = None
    usage: UsageSummary = Field(default_factory=UsageSummary)


class DataUpdateRequest(BaseModel):
    """Replacement data for a surface that has already been generated."""

    model_config = ConfigDict(extra="forbid")

    data: Any = Field(
        description=(
            "Complete replacement original business JSON. The frozen projection reads only "
            "fields used by the existing surface and Host actions."
        )
    )


class DataUpdateResponse(BaseModel):
    """One A2UI `updateDataModel` message for a surface the renderer already has."""

    contract_version: str
    update_id: str
    request_id: str
    run_id: str
    surface_id: str
    revision: int
    protocol: dict[str, Any]
    catalog: dict[str, str]
    messages: list[dict[str, Any]]
    source: dict[str, str]


__all__ = [
    "DataUpdateRequest",
    "DataUpdateResponse",
    "GenerationOperationResponse",
]
