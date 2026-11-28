from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path
from typing import Any

import pytest

from littlepress_foundation.catalog import LOCAL_CALCULATION_CAPABILITY
from littlepress_generation.lpml import FoundationCompileError
from littlepress_foundation.contracts import GenerateRequest
from littlepress_generation.config import InferenceSettings
from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
from littlepress_generation.surface.policy import evaluate_publish_policy
from littlepress_generation.surface.qa import qa_report_for_a2ui
from littlepress_generation.surface.validation import validate_a2ui
from littlepress_generation.widget import workflow
from littlepress_generation.widget.compiler import compile_widget
from littlepress_generation.widget.foundation_adapter import (
    artifact_from_widget_output,
    create_widget_artifact_result,
    widget_request_from_generate_request,
)
from littlepress_generation.widget.workflow import create_widget_surface


def _request(
    data: dict[str, Any] | None = None,
    locale: str = "en",
    capabilities: list[str] | None = None,
) -> GenerateRequest:
    return GenerateRequest.model_validate(
        {
            "contract_version": "1.0",
            "request_id": "req_adapter_001",
            "question": "Show a result.",
            "data": data or {"title": "Result"},
            "actions": {"allowed": [], "required": []},
            "locale": locale,
            "footprint": "medium",
            "state": "success",
            "chrome": {
                "frame": "card",
                "section_dividers": "subtle",
                "item_dividers": "inset",
            },
            "render_target": {
                "protocol": "a2ui",
                "protocol_version": "1.0",
                "catalog": {
                    "id": "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
                    "version": "1.0.0",
                },
                "capabilities": capabilities or [],
            },
        }
    )


def test_generate_request_adapter_keeps_the_partner_data_and_payload_contract() -> None:
    """The Host validates each tap against the schema it sent; nothing may be added to it."""
    payload = _request().model_dump(mode="json")
    tool_result = payload
    tool_result["data"] = {"title": "Result", "result_id": "partner-search-hit-7"}
    action = {
        "name": "result.open",
        "label": "Open",
        "risk": "low",
        "loading_behavior": "surface",
        "invokes_model": False,
        "payload_schema": {
            "type": "object",
            "properties": {"result_id": {"type": "string"}},
            "required": ["result_id"],
            "additionalProperties": False,
        },
        "payload_bindings": {"result_id": {"source": "data", "path": "/result_id"}},
    }
    payload["actions"] = {"allowed": [action], "required": ["result.open"]}

    adapted = widget_request_from_generate_request(GenerateRequest.model_validate(payload))

    assert adapted.data == tool_result["data"]
    [capability] = adapted.allowed_actions
    assert capability.payload_schema == action["payload_schema"]
    assert {
        field: binding.model_dump(mode="json")
        for field, binding in capability.payload_bindings.items()
    } == action["payload_bindings"]
    assert adapted.project_id == "foundation"
    assert adapted.benchmark_id is None


def test_generate_request_adapter_rejects_an_uninstalled_catalog() -> None:
    request = _request().model_copy(deep=True)
    request.render_target.catalog.id = "https://littlepress.ai/catalogs/base"

    with pytest.raises(ValueError, match="installed private Atlas"):
        widget_request_from_generate_request(request)


def test_generate_request_adapter_keeps_known_capabilities_and_ignores_the_rest() -> None:
    adapted = widget_request_from_generate_request(
        _request(capabilities=[LOCAL_CALCULATION_CAPABILITY])
    )
    assert adapted.render_capabilities == [LOCAL_CALCULATION_CAPABILITY]

    # A newer renderer's capability reaching this service is left out, not refused, so a Host
    # that upgraded its renderer first still gets a card (2026-10-28).
    request = _request(capabilities=["future-capability", "list-row-thumbnail"])
    assert widget_request_from_generate_request(request).render_capabilities == ["list-row-thumbnail"]


def test_core_rejects_integer_profile_without_capability_even_without_compute() -> None:
    lpml = (
        '<ui-surface><ui-input field-id="quantity" value="{$/quantity}" '
        'label="Quantity" input="text" validation="integer" min="1" step="1"/>'
        '</ui-surface>'
    )
    without_capability = widget_request_from_generate_request(
        _request(data={"quantity": "1"})
    )
    with pytest.raises(FoundationCompileError) as caught:
        compile_widget(without_capability, lpml, "test")
    assert (caught.value.code, caught.value.path) == (
        "unsupported_capability",
        "/render_target/capabilities",
    )

    with_capability = widget_request_from_generate_request(
        _request(
            data={"quantity": "1"},
            capabilities=[LOCAL_CALCULATION_CAPABILITY],
        )
    )
    bundle = compile_widget(with_capability, lpml, "test")
    hints = bundle["messages"][0]["createSurface"]["metadata"]["extensions"][
        "littlepress"
    ]
    assert hints["requiredCapabilities"] == [LOCAL_CALCULATION_CAPABILITY]


def test_shared_quote_fixture_compiles_through_core_with_required_capability_hint() -> None:
    root = Path(__file__).resolve().parent / "fixtures/lpml"
    payload = json.loads(
        (root / "requests/interactive-quote.json").read_text()
    )
    payload["render_target"]["catalog"] = {
        "id": "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
        "version": "1.0.0",
    }
    request = GenerateRequest.model_validate(payload)
    internal = widget_request_from_generate_request(request)
    lpml = (root / "model-output/interactive-quote.lpml").read_text()

    bundle = compile_widget(internal, lpml, "test")

    create = bundle["messages"][0]["createSurface"]
    hints = create["metadata"]["extensions"]["littlepress"]
    assert hints["requiredCapabilities"] == [LOCAL_CALCULATION_CAPABILITY]
    stats = [
        component
        for component in create["components"]
        if component["component"] == "LPStat_Default"
    ]
    assert stats[-1]["value"]["call"] == "formatMoney"
    assert bundle["_projection_plan"]["version"] == 1


def test_supported_calculation_capability_is_not_required_by_a_static_card() -> None:
    request = _request(
        data={"title": "Summary", "sales": 100},
        capabilities=[LOCAL_CALCULATION_CAPABILITY],
    )
    result = create_widget_artifact_result(
        request,
        InferenceSettings.model_construct(),
    )

    hints = result.artifact.messages[0]["createSurface"]["metadata"]["extensions"][
        "littlepress"
    ]
    assert "requiredCapabilities" not in hints


def test_public_offline_adapter_recognizes_quote_without_benchmark_id(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    root = Path(__file__).resolve().parent / "fixtures/lpml"
    payload = json.loads(
        (root / "requests/interactive-quote.json").read_text()
    )
    payload["render_target"]["catalog"] = {
        "id": "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
        "version": "1.0.0",
    }
    request = GenerateRequest.model_validate(payload)
    internal = widget_request_from_generate_request(request)
    assert internal.benchmark_id is None

    monkeypatch.setattr(
        workflow,
        "build_surface_authoring_client",
        lambda _settings: pytest.fail("offline quote must not create a model client"),
    )
    result = create_widget_artifact_result(
        request,
        InferenceSettings.model_construct(),
    )

    create = result.artifact.messages[0]["createSurface"]
    components = create["components"]
    hints = create["metadata"]["extensions"]["littlepress"]
    assert hints["requiredCapabilities"] == [LOCAL_CALCULATION_CAPABILITY]
    assert len(components) == 11
    assert any(component.get("text") == "单价" for component in components)
    unit_price = next(
        component
        for component in components
        if isinstance(component.get("text"), dict)
        and component["text"].get("call") == "formatMoney"
    )
    assert unit_price["text"]["args"]["minor"] == {"path": "/data/v0"}
    quantity = next(
        component for component in components if component.get("fieldId") == "quantity"
    )
    discount = next(
        component for component in components if component.get("fieldId") == "discount"
    )
    assert quantity["required"] is True
    assert discount["required"] is True


@pytest.mark.parametrize(
    ("field", "status", "message"),
    [
        ("validation_report", "fail", "failed validation"),
        ("publish_policy", "blocked", "publishable artifact"),
    ],
)
def test_artifact_adapter_rejects_unreleasable_private_output(
    field: str,
    status: str,
    message: str,
) -> None:
    request = _request()
    output = create_widget_surface(widget_request_from_generate_request(request))
    report = getattr(output, field).model_copy(update={"status": status})
    blocked = output.model_copy(update={field: report})

    with pytest.raises(ValueError, match=message):
        artifact_from_widget_output(request, blocked, run_id="run_adapter_001")


class _ShortTitleClient:
    """Answers the way a model would for a Host whose data is titled 销量."""

    def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult:
        raw = (
            '<ui-surface><ui-column><ui-title value="{$/title}" />'
            '<ui-text value="本月销量平稳。" /><ui-stat label="销量" value="{$/sales}" />'
            "</ui-column></ui-surface>"
        )
        return ProviderTextResult(
            text=raw,
            run=ProviderRunResult(usage=UsageRecord(provider="stub", model="stub"), raw_text=raw),
        )


@pytest.mark.parametrize("provider", ["deterministic", "gemini"])
def test_a_two_character_title_is_delivered(
    monkeypatch: pytest.MonkeyPatch, provider: str
) -> None:
    """A Widget's title is the Host's own data, so the model cannot shorten or lengthen it.
    销量 used to fail every run at the public exit; a title's length is not checked any more."""
    monkeypatch.setattr(
        workflow, "build_surface_authoring_client", lambda _settings: _ShortTitleClient()
    )
    request = _request({"title": "销量", "sales": 100}, locale="zh-CN")

    result = create_widget_artifact_result(
        request, (InferenceSettings.model_construct() if provider == "deterministic" else InferenceSettings(base_url="https://example.invalid/v1", model="fixture"))
    )

    surface = result.artifact.messages[0]["createSurface"]
    assert next(value for value in surface["dataModel"]["data"].values() if value == "销量") == "销量"
    assert surface["metadata"]["extensions"]["littlepress"]["surfaceTitle"] == "销量"


# --- What the public exit no longer refuses (decided 2026-10-10) --------------


class _AnswerClient:
    """Answers with the given markup the way a model would."""

    def __init__(self, raw: str) -> None:
        self.raw = raw

    def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult:
        return ProviderTextResult(
            text=self.raw,
            run=ProviderRunResult(usage=UsageRecord(provider="stub", model="stub"), raw_text=self.raw),
        )


def _deliver(
    monkeypatch: pytest.MonkeyPatch, provider: str, data: dict[str, Any], markup: str
) -> dict[str, Any]:
    """The first message of the delivered artifact; raises when the exit refuses it."""
    monkeypatch.setattr(
        workflow, "build_surface_authoring_client", lambda _settings: _AnswerClient(markup)
    )
    result = create_widget_artifact_result(
        _request(data, locale="zh-CN"),
        (InferenceSettings.model_construct() if provider == "deterministic" else InferenceSettings(base_url="https://example.invalid/v1", model="fixture")),
    )
    surface: dict[str, Any] = result.artifact.messages[0]["createSurface"]
    return surface


@pytest.mark.parametrize("provider", ["deterministic", "gemini"])
@pytest.mark.parametrize(
    ("data", "title"),
    [
        ({"sales": 100}, "Widget"),
        ({"header": {"title": "本周销量"}, "sales": 100}, "本周销量"),
    ],
)
def test_a_tool_result_without_a_title_is_delivered(
    monkeypatch: pytest.MonkeyPatch, provider: str, data: dict[str, Any], title: str
) -> None:
    """A Host's tool result rarely has a top-level ``title``. The model path used to fail
    every such run after compiling, and the offline engine failed on a binding to it."""
    surface = _deliver(
        monkeypatch,
        provider,
        data,
        '<ui-surface><ui-column><ui-title value="本月销量" /><ui-text value="本月销量平稳。" />'
        '<ui-stat label="销量" value="{$/sales}" /></ui-column></ui-surface>',
    )
    assert surface["metadata"]["extensions"]["littlepress"]["surfaceTitle"] == ("本月销量" if provider == "gemini" else title)
    if provider == "deterministic":
        # The offline engine binds the header's title, and writes no heading without one.
        headings = [item["text"] for item in surface["components"] if item.get("role") == "title"]
        assert headings == ([{"path": "/data/v0"}] if "header" in data else [])


@pytest.mark.parametrize("intent", ["Show {$/sales} now", "{$sales}", "$/sales", "Bell\x07 & <ring>"])
def test_the_offline_engine_never_reads_the_intent_as_markup(intent: str) -> None:
    request = _request({"sales": 100}).model_copy(update={"question": intent})
    result = create_widget_artifact_result(request, InferenceSettings.model_construct())
    components = result.artifact.messages[0]["createSurface"]["components"]
    assert [item for item in components if item.get("role") == "title"] == []


def test_a_card_holding_one_figure_is_delivered(monkeypatch: pytest.MonkeyPatch) -> None:
    """Fewer than three components used to fail the run, with no repair to add more."""
    surface = _deliver(
        monkeypatch,
        "gemini",
        {"title": "销量", "sales": 100},
        '<ui-surface><ui-stat label="销量" value="{$/sales}" /></ui-surface>',
    )
    assert [item["component"] for item in surface["components"]] == [
        "LPStack_Default",
        "LPStat_Default",
    ]


@pytest.mark.parametrize("provider", ["deterministic", "gemini"])
def test_data_the_card_does_not_show_does_not_count_toward_its_text(
    monkeypatch: pytest.MonkeyPatch, provider: str
) -> None:
    """The Host's whole tool result goes into the data model; only what the card draws
    counts toward the 8,000 characters."""
    notes = ["很长的备注" * 40 for _ in range(50)]
    surface = _deliver(
        monkeypatch,
        provider,
        {"title": "工单", "sales": 100, "notes": notes},
        '<ui-surface><ui-column><ui-title value="{$/title}" />'
        '<ui-stat label="销量" value="{$/sales}" /></ui-column></ui-surface>',
    )
    assert "notes" not in surface["dataModel"]["data"]


def test_text_the_card_shows_still_has_its_budget(monkeypatch: pytest.MonkeyPatch) -> None:
    with pytest.raises(ValueError, match="failed validation"):
        _deliver(
            monkeypatch,
            "gemini",
            {"title": "工单", "note": "x" * 8_001},
            '<ui-surface><ui-column><ui-title value="{$/title}" /><ui-text value="{$/note}" />'
            "</ui-column></ui-surface>",
        )


def test_flow_model_and_send_data_model_no_longer_hold_a_card_back() -> None:
    """These warnings could only fire on a bundle the compiler did not write, and any
    warning made the exit refuse the card. A bundle carrying both is delivered."""
    request = _request()
    output = create_widget_surface(widget_request_from_generate_request(request))
    bundle = deepcopy(output.a2ui)
    create = bundle["messages"][0]["createSurface"]
    create["sendDataModel"] = False
    create["metadata"]["extensions"]["littlepress"]["flowModel"] = "paged_deck"

    validation = validate_a2ui(bundle)
    qa = qa_report_for_a2ui(bundle)
    assert (validation.status, validation.warnings, qa.issues) == ("pass", [], [])
    held = output.model_copy(
        update={
            "a2ui": bundle,
            "validation_report": validation,
            "qa_report": qa,
            "publish_policy": evaluate_publish_policy(validation, qa),
        }
    )
    artifact = artifact_from_widget_output(request, held, run_id="run_adapter_001")
    assert artifact.messages[0]["createSurface"]["sendDataModel"] is False


def test_media_without_alt_text_is_no_longer_a_qa_issue() -> None:
    """``ui-image`` requires its ``alt`` when it compiles, and nothing the compiler writes
    has a ``media`` property, so this second check only ever held cards back."""
    output = create_widget_surface(widget_request_from_generate_request(_request()))
    bundle = deepcopy(output.a2ui)
    bundle["messages"][0]["createSurface"]["components"][1]["media"] = {"path": "/data/title"}
    assert qa_report_for_a2ui(bundle).issues == []
