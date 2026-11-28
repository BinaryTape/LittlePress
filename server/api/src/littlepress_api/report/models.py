"""Report generation response models."""

from __future__ import annotations

from pydantic import BaseModel, Field

from littlepress_foundation.contracts import GenerationError, UsageSummary
from littlepress_generation import ReportDocument
from littlepress_api.runs.models import OperationStatus


class ReportOperationResponse(BaseModel):
    """A Report run: the same shell as a Widget run, with `report` and `answer` for `artifact`.

    `report` and `answer` stay `null` until the checked report exists; partial reports
    (`partial_ui=true`) arrive on the event stream only. A run that fails or is cancelled
    has no report. Reports use the available material without a material-sufficiency outcome.
    """

    run_id: str
    request_id: str
    status: OperationStatus
    event_url: str
    status_url: str
    report: ReportDocument | None = None
    answer: str | None = None
    error: GenerationError | None = None
    usage: UsageSummary = Field(default_factory=UsageSummary)


__all__ = [
    "ReportOperationResponse",
]
