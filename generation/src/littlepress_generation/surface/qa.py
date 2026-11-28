from __future__ import annotations

from typing import Any, Literal

from littlepress_generation.a2ui.messages import iter_component_names
from littlepress_generation.a2ui.contract import renderer_hints_of
from littlepress_generation.surface.models import QaReport, ValidationIssue

COMPONENTS_PATH = "/a2ui/messages/0/createSurface/components"


def _validate_chat_widget(messages: Any, issues: list[ValidationIssue]) -> None:
    """Only what a renderer needs from the card itself (decided 2026-10-10).

    A card is not refused for having no ``title`` in the Host's data or for having fewer
    than three components: a Host's tool result rarely names a title, the compiler already
    takes the surface title from ``header`` or the intent instead, and a card holding one
    figure still reads. Neither could be repaired, since these checks run after the model's
    one repair, so both failed the whole run.
    """
    hints = renderer_hints_of(messages)
    present = set(iter_component_names(messages))

    if hints.get("footprint") not in {"narrow", "medium", "wide"}:
        issues.append(
            ValidationIssue(
                level="error",
                code="widget_footprint_missing",
                message="A chat Widget must declare a narrow, medium, or wide host footprint.",
                path="/a2ui/messages/0/createSurface/metadata/extensions/littlepress/footprint",
            )
        )
    if any(name.startswith("Layout") for name in present):
        issues.append(
            ValidationIssue(
                level="error",
                code="widget_uses_print_layout",
                message="Chat Widgets must use flow layout components.",
                path=COMPONENTS_PATH,
            )
        )


def qa_report_for_a2ui(bundle: dict[str, Any]) -> QaReport:
    messages = bundle.get("messages") if isinstance(bundle, dict) else None
    issues: list[ValidationIssue] = []

    hints = renderer_hints_of(messages)
    surface_type = hints.get("surfaceType")
    if surface_type == "chat_widget":
        _validate_chat_widget(messages, issues)

    status: Literal["pass", "warning", "fail"]
    if any(issue.level == "error" for issue in issues):
        status = "fail"
    elif issues:
        status = "warning"
    else:
        status = "pass"
    return QaReport(status=status, issues=issues)


__all__ = ["qa_report_for_a2ui"]
