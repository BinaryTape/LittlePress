"""Contract tests for the saved Flow Report document.

A document carries the conflicts and gaps it found (``issues``) and may name no sources. It
has no time range or completeness fields: those live in the Host's data.
"""

from __future__ import annotations

from copy import deepcopy
import json
from typing import Any

from jsonschema import Draft202012Validator
from pydantic import ValidationError
import pytest

from littlepress_generation.report.body import report_body_artifact
from littlepress_generation.report.document import (
    ReportDocument,
    report_document_schema,
    validate_report_document,
)
from littlepress_generation.config import InferenceSettings
from littlepress_generation.surface.models import PublishPolicyResult
from littlepress_generation.widget.models import WidgetCompileRequest
from littlepress_generation.widget.workflow import compile_widget_surface


TITLE = "Sales rose but profit fell in a test shop"
BODY_LPML = (
    "<ui-surface>"
    '<ui-title value="Summary" role="title" />'
    '<ui-text value="{$/summary}" />'
    '<ui-title value="Limits" role="title" />'
    '<ui-text value="{$/limits}" />'
    '<ui-title value="{$/bound_heading}" role="title" />'
    "</ui-surface>"
)
BODY_DATA = {
    "title": TITLE,
    "summary": "Sales rose while profit fell.",
    "limits": "Refund reasons are not provided.",
    "bound_heading": "Bound heading",
}
CONFLICT = {
    "kind": "conflict",
    "message": "The earlier answer says profit rose, but the data shows it fell.",
}
MISSING_CONTEXT = {
    "kind": "missing_context",
    "message": "Refund reasons are not provided, so the report cannot say why profit fell.",
}


def _compile(lpml: str, data: dict[str, Any]) -> Any:
    request = WidgetCompileRequest.model_validate(
        {
            "request": {
                "question": "Show a test report body",
                "data": data,

                "footprint": "wide",
                "benchmark_id": "test-report",
                "chrome": {"frame": "none"},
            },
            "widget_lpml": lpml,
        }
    )
    return compile_widget_surface(request, InferenceSettings.model_construct())


@pytest.fixture
def body() -> dict[str, Any]:
    artifact = report_body_artifact(_compile(BODY_LPML, BODY_DATA), report_id="test-report")
    return artifact.model_dump(mode="json")


def _headings(body: dict[str, Any]) -> list[dict[str, Any]]:
    components = body["messages"][0]["createSurface"]["components"]
    return [item for item in components if item.get("role") == "title"]


def _document(body: dict[str, Any]) -> dict[str, Any]:
    """A valid report: one mock source, two issues and two sections."""
    summary, limits, _bound = _headings(body)
    return {
        "format_version": "0",
        "report_id": "test-report",
        "title": TITLE,
        "question": "Sales went up, so why did profit go down?",
        "data": {"input_id": "test-input.0"},
        "sources": [{"id": "mock-orders", "label": "Mock orders", "mock": True}],
        "issues": [deepcopy(CONFLICT), deepcopy(MISSING_CONTEXT)],
        "sections": [
            {
                "id": "summary",
                "title": "Summary",
                "target": {"surface_id": body["surface_id"], "component_id": summary["id"]},
            },
            {
                "id": "limits",
                "title": "Limits",
                "target": {"surface_id": body["surface_id"], "component_id": limits["id"]},
            },
        ],
        "provenance": {
            "method": "hand_authored",
            "compiler": "compile_widget_surface",
            "compiler_version": "test",
            "model_run": None,
            "note": None,
        },
        "body": deepcopy(body),
    }


def _rejects(document: dict[str, Any], message: str) -> None:
    with pytest.raises(ValidationError, match=message):
        validate_report_document(document)


def test_valid_document_round_trips_through_json(body: dict[str, Any]) -> None:
    document = validate_report_document(_document(body))
    assert isinstance(document, ReportDocument)
    again = validate_report_document(document.model_dump_json())
    assert again == document


# --- Required and unknown fields -------------------------------------------------------


def test_data_names_the_input_the_numbers_came_from(body: dict[str, Any]) -> None:
    payload = _document(body)
    del payload["data"]["input_id"]
    _rejects(payload, "Field required")
    payload["data"]["input_id"] = "not a valid id!"
    _rejects(payload, "String should match pattern")


def test_question_is_required_and_not_blank(body: dict[str, Any]) -> None:
    payload = _document(body)
    del payload["question"]
    _rejects(payload, "question")
    payload["question"] = "   "
    _rejects(payload, "question must not be blank")


def test_extra_fields_are_rejected_at_every_level(body: dict[str, Any]) -> None:
    places: list[list[str | int]] = [
        [],
        ["data"],
        ["sources", 0],
        ["issues", 0],
        ["sections", 0],
        ["sections", 0, "target"],
        ["provenance"],
    ]
    for place in places:
        payload = _document(body)
        holder: Any = payload
        for step in place:
            holder = holder[step]
        holder["generated_at"] = "2026-09-25T00:00:00Z"
        _rejects(payload, "Extra inputs are not permitted")


# --- Issues ----------------------------------------------------------------------------


def test_issues_round_trip_with_their_kind_and_message(body: dict[str, Any]) -> None:
    payload = _document(body)
    document = validate_report_document(payload)
    assert [issue.model_dump() for issue in document.issues] == [CONFLICT, MISSING_CONTEXT]
    again = validate_report_document(document.model_dump_json())
    assert [issue.model_dump() for issue in again.issues] == [CONFLICT, MISSING_CONTEXT]
    # A report that found nothing says so with an empty list, or with no field at all.
    payload["issues"] = []
    assert validate_report_document(payload).issues == []
    del payload["issues"]
    assert validate_report_document(payload).issues == []


def test_an_issue_kind_is_conflict_or_missing_context(body: dict[str, Any]) -> None:
    payload = _document(body)
    payload["issues"][0]["kind"] = "warning"
    _rejects(payload, "Input should be 'conflict' or 'missing_context'")
    del payload["issues"][0]["kind"]
    _rejects(payload, "Field required")


def test_an_issue_message_has_words_and_fits(body: dict[str, Any]) -> None:
    payload = _document(body)
    payload["issues"][0]["message"] = ""
    _rejects(payload, "String should have at least 1 character")
    payload["issues"][0]["message"] = "   "
    _rejects(payload, "an issue message must not be blank")
    del payload["issues"][0]["message"]
    _rejects(payload, "Field required")
    payload["issues"][0]["message"] = "x" * 1_001
    _rejects(payload, "String should have at most 1000 characters")
    payload["issues"][0]["message"] = "x" * 1_000
    assert validate_report_document(payload).issues[0].message == "x" * 1_000


def test_an_issue_carries_only_a_kind_and_a_message(body: dict[str, Any]) -> None:
    payload = _document(body)
    payload["issues"][0]["severity"] = "high"
    _rejects(payload, "Extra inputs are not permitted")


def test_a_report_holds_as_many_issues_as_it_finds(body: dict[str, Any]) -> None:
    """No cap on issues (decided 2026-10-10: as few limits as possible)."""
    payload = _document(body)
    payload["issues"] = [{"kind": "conflict", "message": f"Conflict {number}."} for number in range(51)]
    assert len(validate_report_document(payload).issues) == 51


# --- Sources ---------------------------------------------------------------------------


def test_a_document_may_name_no_sources(body: dict[str, Any]) -> None:
    payload = _document(body)
    payload["sources"] = []
    document = validate_report_document(payload)
    assert document.sources == []
    assert validate_report_document(document.model_dump_json()).sources == []
    # None is invented for it: leaving the field out reads the same.
    del payload["sources"]
    assert validate_report_document(payload).sources == []


def test_duplicate_source_ids_are_rejected(body: dict[str, Any]) -> None:
    payload = _document(body)
    payload["sources"].append(deepcopy(payload["sources"][0]))
    _rejects(payload, "duplicate source id 'mock-orders'")


# --- Sections and the body -------------------------------------------------------------


def test_a_report_has_one_section_or_more(body: dict[str, Any]) -> None:
    payload = _document(body)
    first = payload["sections"][0]
    payload["sections"] = [first]
    assert len(validate_report_document(payload).sections) == 1
    payload["sections"] = []
    _rejects(payload, "List should have at least 1 item")


def test_duplicate_section_ids_are_rejected(body: dict[str, Any]) -> None:
    payload = _document(body)
    payload["sections"][1]["id"] = "summary"
    _rejects(payload, "duplicate section id 'summary'")


def test_two_sections_cannot_share_one_heading(body: dict[str, Any]) -> None:
    payload = _document(body)
    payload["sections"][1] = {**payload["sections"][0], "id": "again"}
    _rejects(payload, "duplicate section target")


def test_section_must_target_the_body_surface(body: dict[str, Any]) -> None:
    payload = _document(body)
    payload["sections"][0]["target"]["surface_id"] = "widget.other.0"
    _rejects(payload, "targets surface 'widget.other.0', not the body")


def test_section_must_target_an_existing_component(body: dict[str, Any]) -> None:
    payload = _document(body)
    payload["sections"][0]["target"]["component_id"] = "title_99"
    _rejects(payload, "targets missing component 'title_99'")


def test_section_title_must_equal_its_heading(body: dict[str, Any]) -> None:
    payload = _document(body)
    payload["sections"][0]["title"] = "Overview"
    _rejects(payload, "title differs from its heading text 'Summary'")


def test_section_must_target_a_heading(body: dict[str, Any]) -> None:
    payload = _document(body)
    components = body["messages"][0]["createSurface"]["components"]
    text = next(item for item in components if item.get("role") == "body")
    payload["sections"][0]["target"]["component_id"] = text["id"]
    _rejects(payload, "must target a heading with role 'title'")


def test_bound_heading_text_is_rejected(body: dict[str, Any]) -> None:
    payload = _document(body)
    bound = _headings(body)[2]
    payload["sections"].append(
        {
            "id": "bound",
            "title": "Bound heading",
            "target": {"surface_id": body["surface_id"], "component_id": bound["id"]},
        }
    )
    _rejects(payload, "text is not a literal")


def test_sections_follow_the_body_order(body: dict[str, Any]) -> None:
    payload = _document(body)
    payload["sections"].reverse()
    _rejects(payload, "out of the body's reading order")


def test_body_must_not_repeat_the_document_title(body: dict[str, Any]) -> None:
    payload = _document(body)
    payload["title"] = "Summary"
    _rejects(payload, "repeats the document title")


def test_model_run_is_recorded_only_for_model_output(body: dict[str, Any]) -> None:
    payload = _document(body)
    payload["provenance"]["method"] = "model"
    _rejects(payload, "a model-written body needs model_run")
    run = {"provider": "openai_responses", "model": "m", "prompt_version": "p", "run_id": "r.1"}
    payload["provenance"]["model_run"] = run
    assert validate_report_document(payload).provenance.model_run is not None
    payload["provenance"]["method"] = "hand_authored"
    _rejects(payload, "model_run is only allowed when method is model")


def test_body_keeps_foundation_artifact_checks(body: dict[str, Any]) -> None:
    payload = _document(body)
    payload["body"]["surface_id"] = "widget.other.0"
    _rejects(payload, "first artifact message must create the declared surface_id")


def test_unpublishable_body_is_not_wrapped() -> None:
    # No check an ordinary body meets holds it for review any more (a title under four
    # characters did until 2026-10-10), so the hold is set by hand to keep the guard tested.
    output = _compile(BODY_LPML, BODY_DATA)
    held = output.model_copy(update={"publish_policy": PublishPolicyResult(status="needs_human_review")})
    with pytest.raises(ValueError, match="not publishable"):
        report_body_artifact(held, report_id="test-report")


# --- The saved schema ------------------------------------------------------------------


def test_schema_accepts_a_valid_document(body: dict[str, Any]) -> None:
    schema = report_document_schema()
    assert schema["$id"] == "https://littlepress.ai/schemas/report-document-v0.json"
    assert schema["additionalProperties"] is False
    # Every field is required except the two lists, which default to empty.
    optional = {"sources", "issues"}
    assert set(schema["required"]) == set(ReportDocument.model_fields) - optional
    assert schema["$defs"]["ReportDataStatus"]["required"] == ["input_id"]
    assert schema["$defs"]["ReportIssue"]["required"] == ["kind", "message"]
    assert schema["$defs"]["ReportIssue"]["properties"]["kind"]["enum"] == [
        "conflict",
        "missing_context",
    ]
    assert "maxItems" not in schema["properties"]["issues"]
    assert "maxItems" not in schema["properties"]["sections"]
    Draft202012Validator.check_schema(schema)
    validator = Draft202012Validator(schema)
    payload = _document(body)
    assert not list(validator.iter_errors(payload))
    saved = json.loads(validate_report_document(payload).model_dump_json())
    assert not list(validator.iter_errors(saved))
    # Without sources or issues it is still a document; with an unknown issue kind it is not.
    bare = _document(body)
    del bare["sources"], bare["issues"]
    assert validator.is_valid(bare)
    wrong = _document(body)
    wrong["issues"][0]["kind"] = "warning"
    assert not validator.is_valid(wrong)
    wrong = _document(body)
    wrong["issues"][0]["message"] = ""
    assert not validator.is_valid(wrong)
