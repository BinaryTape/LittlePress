"""Shared run status, cancellation, and usage models."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel

from littlepress_foundation.contracts import UsageSummary


OperationStatus = Literal["accepted", "running", "completed", "failed", "cancelled"]


class CancellationResponse(BaseModel):
    run_id: str
    status: OperationStatus


__all__ = [
    "CancellationResponse",
    "OperationStatus",
    "UsageSummary",
]
