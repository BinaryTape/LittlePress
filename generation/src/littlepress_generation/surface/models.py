"""Report shapes shared by every surface workflow.

These carry the outcome of validation, QA and the publish gate. They say nothing
about how the surface was authored, which is why they are not in either workflow.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


class ValidationIssue(BaseModel):
    level: Literal["error", "warning", "info"]
    code: str
    message: str
    path: str | None = None


class ValidationReport(BaseModel):
    """Errors block, warnings degrade, notes only record.

    ``notes`` is the non-degrading channel: things worth writing down that are
    correct by design, such as a presentation-only attribute the routed component
    cannot draw. They never move ``status`` and never reach the publish policy, so
    a Widget is not sent for human review over a dropped ``orientation``.
    """

    status: Literal["pass", "warning", "fail"]
    errors: list[ValidationIssue] = Field(default_factory=list)
    warnings: list[ValidationIssue] = Field(default_factory=list)
    notes: list[ValidationIssue] = Field(default_factory=list)


class QaReport(BaseModel):
    status: Literal["pass", "warning", "fail"]
    issues: list[ValidationIssue] = Field(default_factory=list)


class PublishPolicyResult(BaseModel):
    status: Literal["publishable", "needs_human_review", "blocked"]
    reasons: list[str] = Field(default_factory=list)
