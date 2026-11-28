from __future__ import annotations

from littlepress_generation.surface.models import (
    PublishPolicyResult,
    QaReport,
    ValidationReport,
)


def evaluate_publish_policy(
    validation_report: ValidationReport,
    qa_report: QaReport,
) -> PublishPolicyResult:
    """Only errors block and only warnings ask for a human.

    ``validation_report.notes`` is never read here. A note records something the
    compiler did on purpose - a presentation attribute the routed component cannot
    draw - so it is not a reason to hold a Widget back.
    """

    if validation_report.errors or any(issue.level == "error" for issue in qa_report.issues):
        return PublishPolicyResult(
            status="blocked",
            reasons=["Blocking validation or QA issues must be fixed before publish."],
        )
    if validation_report.warnings or qa_report.issues:
        return PublishPolicyResult(
            status="needs_human_review",
            reasons=["Non-blocking warnings exist. A human can review before publish if project policy requires it."],
        )
    return PublishPolicyResult(
        status="publishable",
        reasons=["Validation and QA passed without blocking issues."],
    )
