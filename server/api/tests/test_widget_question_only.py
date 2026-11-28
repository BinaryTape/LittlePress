"""A Widget request with only a question: the partner API refuses it, the Playground opts in.

The same rule as a Report (`test_report_question_only.py`). The partner contract says
`missing_material`, and that stays exactly as it is for a request without the Playground's
header, and on a deployment with no live model. With that header and the live engine, the model
answers the question first and the widget is built from that answer. The run keeps that request
and where its material came from.
The model is a scripted local client and the widget is built offline: nothing here spends money.
"""

from __future__ import annotations

import json
from typing import Any

import pytest
from fastapi.testclient import TestClient

from littlepress_api import main
from littlepress_api.report.routes import MATERIAL_FALLBACK_HEADER
from littlepress_api.runs.repository import InMemoryGenerationRepository
from littlepress_foundation.contracts import GenerateRequest
from littlepress_generation import CommercialSurfaceGenerator
from littlepress_generation.widget import generator as generator_module
from littlepress_generation import InferenceSettings
from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
from littlepress_generation.widget.foundation_adapter import create_widget_artifact_result
from test_live_model_wiring import TOKEN, _settings, _widget_body

SAMPLE = {
    "material": "sample_data",
    "answer": "This is made-up sample data for illustration, not real data: three headlines.",
    "data": {"headlines": [{"title": "Headline 1"}, {"title": "Headline 2"}, {"title": "Headline 3"}]},
}


def _question() -> dict[str, Any]:
    body = _widget_body()
    body.pop("answer", None)
    body.pop("data", None)
    body["question"] = "What are today's top headlines?"
    body["actions"] = {"allowed": [], "required": []}
    return body


class Scripted:
    def __init__(self) -> None:
        self.calls = 0

    def generate_text(self, _developer: str, _user: str) -> ProviderTextResult:
        self.calls += 1
        usage = UsageRecord(provider="gemini", model="gemini-3.8-flash", input_tokens=300, output_tokens=120)
        return ProviderTextResult(text=json.dumps(SAMPLE), run=ProviderRunResult(usage=usage))


def _offline_widget(request: GenerateRequest, _settings: InferenceSettings, **kwargs: Any) -> Any:
    return create_widget_artifact_result(request, None, run_id=kwargs.get("run_id"))


def _app(
    monkeypatch: pytest.MonkeyPatch,
    client: Scripted,
    *,
    live_model: bool = True,
    repository: InMemoryGenerationRepository | None = None,
) -> Any:
    monkeypatch.setattr(generator_module, "build_surface_authoring_client", lambda settings: client)
    if not live_model:
        return main.create_app(_settings(), inference=InferenceSettings.model_construct(), repository=repository)
    live = InferenceSettings(base_url="https://example.invalid/v1", model="gemini-3.8-flash")
    return main.create_app(
        _settings(),
        generator=CommercialSurfaceGenerator(live, artifact_factory=_offline_widget),
        repository=repository,
    )


def _headers(key: str, **extra: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {TOKEN}", "Idempotency-Key": key, **extra}


def _refused(response: Any) -> None:
    assert response.status_code == 422, response.text
    error = response.json()["error"]
    assert error["code"] == "validation"
    assert [(detail["code"], detail["path"]) for detail in error["details"]] == [("missing_material", "")]


def test_without_a_live_model_the_header_changes_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    client = Scripted()
    repository = InMemoryGenerationRepository()
    with TestClient(_app(monkeypatch, client, live_model=False, repository=repository)) as api:
        plain = api.post("/v1/widget-generations", json=_question(), headers=_headers("w-1"))
        flagged = api.post(
            "/v1/widget-generations", json=_question(), headers=_headers("w-2", **{MATERIAL_FALLBACK_HEADER: "model"})
        )

    _refused(plain)
    _refused(flagged)
    assert plain.json() == flagged.json(), "the caller sees exactly the same refusal"
    assert client.calls == 0 and len(repository) == 0


def test_the_fallback_needs_the_header_and_the_live_engine(monkeypatch: pytest.MonkeyPatch) -> None:
    client = Scripted()
    with TestClient(_app(monkeypatch, client)) as api:
        without_header = api.post("/v1/widget-generations", json=_question(), headers=_headers("w-3"))
        offline = api.post(
            "/v1/widget-generations?engine=offline",
            json=_question(),
            headers=_headers("w-4", **{MATERIAL_FALLBACK_HEADER: "model"}),
        )
        other_value = api.post(
            "/v1/widget-generations", json=_question(), headers=_headers("w-5", **{MATERIAL_FALLBACK_HEADER: "yes"})
        )

    for response in (without_header, offline, other_value):
        _refused(response)
    assert client.calls == 0


def test_the_playground_gets_a_widget_built_from_the_models_material(monkeypatch: pytest.MonkeyPatch) -> None:
    client = Scripted()
    repository = InMemoryGenerationRepository()
    with TestClient(_app(monkeypatch, client, repository=repository)) as api:
        response = api.post(
            "/v1/widget-generations", json=_question(), headers=_headers("w-6", **{MATERIAL_FALLBACK_HEADER: "model"})
        )
        body = response.json()
        replay = api.post(
            "/v1/widget-generations", json=_question(), headers=_headers("w-6", **{MATERIAL_FALLBACK_HEADER: "model"})
        )

    assert response.status_code == 200, response.text
    assert body["status"] == "completed" and body["artifact"] is not None
    assert client.calls == 1
    # The same question with the same key returns this run: the key compares what was sent.
    assert replay.json()["run_id"] == body["run_id"] and client.calls == 1

    # The run keeps the request with the model's material, and where that material came from.
    stored = repository.find_run(body["run_id"])
    assert stored is not None
    assert (stored.request["answer"], stored.request["data"]) == (SAMPLE["answer"], SAMPLE["data"])
    assert stored.material_source == "sample_data"
    GenerateRequest.model_validate(stored.request)  # an older release reads it as a partner request
