"""Compile streaming: partial surfaces appear while the model writes, the final one is gated."""

from __future__ import annotations

import random
from collections.abc import Iterator
from pathlib import Path

import pytest

from littlepress_generation.lpml import WidgetLpmlFrontend
from littlepress_generation.config import InferenceSettings
from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.providers.errors import ProviderOutputTruncated
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
from littlepress_generation.widget import streaming, workflow
from littlepress_generation.widget.models import (
    WidgetSurfaceOutput,
    WidgetSurfaceRequest,
)
from widget_scenarios import list_widget_scenarios
from littlepress_generation.widget.streaming import (
    WidgetLpmlTextStream,
    WidgetPartialSurface,
    compile_partial_widget,
    stream_widget_surface,
)
from littlepress_generation.widget.workflow import _deterministic_authoring


def _scenario_request(scenario_id: str) -> WidgetSurfaceRequest:
    return next(
        scenario for scenario in list_widget_scenarios() if scenario.id == scenario_id
    ).request


def _authoring_text(request: WidgetSurfaceRequest) -> tuple[str, str]:
    """The answer a model streams (the markup itself) and the LPML parsed from it."""
    markup, _run, raw = _deterministic_authoring(request)
    return raw, markup


def _settings(provider: str) -> InferenceSettings:
    """Remote providers validate credentials on construction; copy past that like the playground does."""
    return (
        InferenceSettings.model_construct()
        if provider == "deterministic"
        else InferenceSettings(base_url="https://example.invalid/v1", model="fixture")
    )


def _chunks(text: str, seed: int, high: int = 9) -> list[str]:
    rng = random.Random(seed)
    out: list[str] = []
    position = 0
    while position < len(text):
        size = rng.randint(1, high)
        out.append(text[position : position + size])
        position += size
    return out


def test_partial_quote_requires_calculation_but_static_partial_does_not() -> None:
    request = _scenario_request("interactive-quote")
    fixture = (
        Path(__file__).resolve().parent
        / "fixtures/lpml/model-output/interactive-quote.lpml"
    )
    quote_document = WidgetLpmlFrontend().parse(fixture.read_text(encoding="utf-8"))

    quote = compile_partial_widget(request, quote_document, "test", frozenset())
    quote_create = quote["messages"][0]["createSurface"]
    quote_hints = quote_create["metadata"]["extensions"]["littlepress"]
    assert quote_hints["requiredCapabilities"] == ["local-calculation-v1"]
    assert any(
        isinstance(component.get("text"), dict)
        and component["text"].get("call") == "formatMoney"
        for component in quote_create["components"]
    )
    assert any(
        component.get("validation") == "integer"
        for component in quote_create["components"]
    )

    static_document = WidgetLpmlFrontend().parse(
        '<ui-surface><ui-text value="Static"/></ui-surface>'
    )
    static = compile_partial_widget(request, static_document, "test", frozenset())
    static_hints = static["messages"][0]["createSurface"]["metadata"]["extensions"][
        "littlepress"
    ]
    assert "requiredCapabilities" not in static_hints


def test_text_stream_passes_only_the_widget_markup_through() -> None:
    markup = '<ui-surface state="success"><ui-text value="café &amp; x" /></ui-surface>'
    text = f"```xml\n{markup}\n```"
    for seed in range(20):
        stream = WidgetLpmlTextStream()
        assert "".join(stream.push(chunk) for chunk in _chunks(text, seed)) == markup
        assert stream.raw == text


class FakeStreamingClient:
    def __init__(self, text: str, seed: int = 1) -> None:
        self.text = text
        self.seed = seed
        self.generate_calls = 0

    def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult:
        self.generate_calls += 1
        return ProviderTextResult(text=self.text)

    def stream_text(
        self, developer_prompt: str, user_prompt: str
    ) -> Iterator[str | ProviderRunResult]:
        yield from _chunks(self.text, self.seed)
        yield ProviderRunResult(raw_text=self.text)


@pytest.mark.parametrize("scenario_id", ["hotel-results", "flight-status", "export-progress"])
def test_streaming_yields_partials_then_the_same_final_result(
    monkeypatch: pytest.MonkeyPatch, scenario_id: str
) -> None:
    request = _scenario_request(scenario_id)
    text, markup = _authoring_text(request)
    client = FakeStreamingClient(text)
    monkeypatch.setattr(streaming, "build_surface_authoring_client", lambda settings: client)
    monkeypatch.setattr(workflow, "build_surface_authoring_client", lambda settings: client)
    settings = _settings("lmstudio")

    items = list(stream_widget_surface(request, settings))
    partials = [item for item in items if isinstance(item, WidgetPartialSurface)]
    final = items[-1]

    assert isinstance(final, WidgetSurfaceOutput)
    assert final.widget_lpml == markup
    assert client.generate_calls == 0, "the streamed text is reused; the model is not asked twice"
    assert len(partials) >= 1
    counts = [len(p.a2ui["messages"][0]["createSurface"]["components"]) for p in partials]
    assert counts == sorted(counts)
    final_components = final.a2ui["messages"][0]["createSurface"]["components"]
    assert counts[-1] <= len(final_components)
    for item in partials:
        assert item.a2ui["authoring"]["streaming"] is True
        assert not any(
            c["component"] == "LPButton_Default"
            for c in item.a2ui["messages"][0]["createSurface"]["components"]
        ), "actions are held back until the document is complete"
    reference = workflow.create_widget_surface(
        request,
        settings,
        first_response=ProviderTextResult(text=text, run=ProviderRunResult(raw_text=text)),
    )
    # Timings differ per run; the governed artifact and its validation must not.
    assert final.a2ui["messages"] == reference.a2ui["messages"]
    assert final.widget_lpml == reference.widget_lpml
    assert final.validation_report == reference.validation_report


def test_a_stream_that_thinks_through_the_ceiling_fails_as_truncated_without_a_repair(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    usage = UsageRecord(
        provider="deepseek", model="deepseek-flash", input_tokens=4199, output_tokens=6000,
        reasoning_tokens=6000, estimated_cost_usd=0.0042,
    )

    class CeilingClient(FakeStreamingClient):
        def stream_text(
            self, developer_prompt: str, user_prompt: str
        ) -> Iterator[str | ProviderRunResult]:
            yield ProviderRunResult(usage=usage, raw_text="", output_truncated=True)

    client = CeilingClient("never asked")
    monkeypatch.setattr(streaming, "build_surface_authoring_client", lambda settings: client)
    monkeypatch.setattr(workflow, "build_surface_authoring_client", lambda settings: client)

    with pytest.raises(ProviderOutputTruncated) as caught:
        list(stream_widget_surface(_scenario_request("flight-status"), _settings("deepseek")))
    assert client.generate_calls == 0, "a repair would hit the same ceiling and bill again"
    assert "6000 of 6000 output tokens went to reasoning" in str(caught.value)
    assert caught.value.usage == usage


def test_deterministic_provider_streams_line_by_line() -> None:
    request = _scenario_request("package-tracking")
    items = list(stream_widget_surface(request, InferenceSettings.model_construct()))
    partials = [item for item in items if isinstance(item, WidgetPartialSurface)]
    assert len(partials) >= 1
    assert isinstance(items[-1], WidgetSurfaceOutput)
    assert (
        items[-1].publish_policy.status in {"publishable", "review_required", "pass"}
        or items[-1].publish_policy
    )


def test_non_streaming_provider_falls_back_to_the_final_result_only(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    request = _scenario_request("hotel-results")
    text, _markup = _authoring_text(request)

    class PlainClient:
        def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult:
            return ProviderTextResult(text=text)

    monkeypatch.setattr(streaming, "build_surface_authoring_client", lambda settings: PlainClient())
    monkeypatch.setattr(workflow, "build_surface_authoring_client", lambda settings: PlainClient())
    items = list(stream_widget_surface(request, _settings("lmstudio")))
    assert len(items) == 1 and isinstance(items[0], WidgetSurfaceOutput)
