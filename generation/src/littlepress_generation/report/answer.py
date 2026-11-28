"""The short plain-text answer a Host puts in its chat bubble (report input design, section 5.4).

The chat answer says what this report found, in the first section's own words, taken from
the compiled body, so the chat bubble and the report can never disagree, and no extra model
call is made. It is never the Host's own ``answer`` handed back: that was material, and the
report may have completed it or found it in conflict with the data.

Rule: the answer is the first paragraph of narrative text in the first section, whole.

1. Read the body in reading order, from the first section's heading up to the second
   section's heading (or the end of the body).
2. Narrative text is an ``LPText`` component with role ``body`` (what ``ui-text``
   compiles to). Headings, captions, tables, charts and metrics are skipped. A text bound
   to data is read from the data model the body's ``createSurface`` carries; a binding
   that does not resolve to a string, or a text that is only whitespace, is skipped.
3. The first narrative text found is the answer, with only its leading and trailing
   whitespace removed. Nothing is cut and nothing from later paragraphs is added.
4. When the section has no narrative text, the answer is the section title. Nothing is
   invented. (A new report always has one: ``checks.body_errors`` requires a ``ui-text`` in
   the first section; the fallback serves reports saved before that rule.)
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from littlepress_generation.json_pointer import MISSING, resolve_pointer
from littlepress_generation.report.document import (
    ReportDocument,
    _components_by_id,
    _walk,
)

NARRATIVE_ROLE = "body"


def _data_model(messages: list[dict[str, Any]]) -> Any:
    model: Any = None
    for message in messages:
        created = message.get("createSurface")
        if isinstance(created, dict) and "dataModel" in created:
            model = created["dataModel"]
    return model


def _text(component: Mapping[str, Any], data: Any) -> str | None:
    text = component.get("text")
    if isinstance(text, str):
        return text
    if isinstance(text, dict) and isinstance(text.get("path"), str):
        value = resolve_pointer(data, text["path"])
        if value is not MISSING and isinstance(value, str):
            return value
    return None


def report_answer(document: ReportDocument | Mapping[str, Any]) -> str:
    """The first section's first paragraph of narrative text; see the module docstring."""
    payload = document.model_dump(mode="json") if isinstance(document, ReportDocument) else document
    sections = payload["sections"]
    first = sections[0]
    start = first["target"]["component_id"]
    stop = sections[1]["target"]["component_id"] if len(sections) > 1 else None
    messages = payload["body"]["messages"]
    components = _components_by_id(messages)
    data = _data_model(messages)

    inside = False
    for component_id in _walk(components):
        if component_id == start:
            inside = True
            continue
        if component_id == stop:
            break
        component = components[component_id]
        if not inside or not str(component.get("component", "")).startswith("LPText"):
            continue
        if component.get("role") != NARRATIVE_ROLE:
            continue
        text = _text(component, data)
        if text is not None and text.strip():
            return text.strip()
    return str(first["title"])


__all__ = ["report_answer"]
