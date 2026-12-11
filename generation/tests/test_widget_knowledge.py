"""A Widget request with only a question (`widget/knowledge.py`).

On the Playground path the model first answers the question from its own knowledge, or writes
clearly illustrative sample data, and the widget is built from that. The knowledge call is the
run's own `knowledge` call, counted in its usage, and a `progress` event says where the material
came from. Everywhere else a question alone is still `missing_material`. The model here is a
scripted local client and the widget is built offline: nothing is sent anywhere.
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from littlepress_contracts.contracts import GenerateRequest, GenerationEvent
from littlepress_generation import CancellationSignal, CommercialSurfaceGenerator, GenerationUsage
from littlepress_generation.widget import generator as generator_module
from littlepress_generation.config import InferenceSettings
from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
from littlepress_generation.providers.run_calls import CallPlan
from littlepress_generation.widget.foundation_adapter import (
    WidgetArtifactResult,
    create_widget_artifact_result,
)
from littlepress_generation.widget.knowledge import (
    WIDGET_KNOWLEDGE_DEVELOPER_PROMPT,
    read_widget_knowledge,
)

KNOWLEDGE = json.dumps(
    {"material": "answer", "answer": "Water boils at 100 °C at sea level and at lower temperatures higher up."}
)
SAMPLE = json.dumps(
    {
        "material": "sample_data",
        "answer": "This is made-up sample data for illustration, not real data: three headlines.",
        "data": {"headlines": [{"title": "Headline 1"}, {"title": "Headline 2"}, {"title": "Headline 3"}]},
    }
)


def _question(**update: Any) -> GenerateRequest:
    """A question alone, parsed as Cloud's Widget route parses it."""

    class QuestionOnly(GenerateRequest):
        material_required = False

    return QuestionOnly.model_validate(
        {
            "contract_version": "1.0",
            "request_id": "request.widget.q1",
            "question": "What are today's top headlines?",
            "actions": {"allowed": [], "required": []},
            "locale": "en",
            "footprint": "medium",
            "state": "success",
            "chrome": {"frame": "card", "section_dividers": "subtle", "item_dividers": "inset"},
            "render_target": {
                "protocol": "a2ui",
                "protocol_version": "1.0",
                "catalog": {"id": "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json", "version": "1.0.0"},
                "capabilities": [],
            },
            **update,
        }
    )


class Scripted:
    """Answers the knowledge call; the widget itself is built offline by ``_offline_widget``."""

    def __init__(self, knowledge: str) -> None:
        self.knowledge = knowledge
        self.prompts: list[str] = []

    def generate_text(self, developer: str, _user: str) -> ProviderTextResult:
        self.prompts.append(developer)
        usage = UsageRecord(provider="gemini", model="gemini-3.8-flash", input_tokens=300, output_tokens=120)
        return ProviderTextResult(text=self.knowledge, run=ProviderRunResult(usage=usage))


class Kinds:
    def __init__(self) -> None:
        self.kinds: list[str] = []

    def before_call(self, plan: CallPlan) -> None:
        self.kinds.append(plan.kind)

    def after_call(self, plan: CallPlan, usage: UsageRecord | None, error: BaseException | None) -> None:
        pass


def _live(monkeypatch: pytest.MonkeyPatch, client: object) -> InferenceSettings:
    monkeypatch.setattr(generator_module, "build_surface_authoring_client", lambda settings: client)
    return InferenceSettings(_env_file=None).model_copy(  # type: ignore[call-arg]
        update={"base_url": "https://example.invalid/v1",  "model": "gemini-3.8-flash"}
    )


def _offline_widget(built_from: list[GenerateRequest]) -> Any:
    """An artifact factory that keeps the request it was given and builds it offline."""

    def factory(request: GenerateRequest, _settings: InferenceSettings, **_kwargs: Any) -> WidgetArtifactResult:
        built_from.append(request)
        return create_widget_artifact_result(request, None, run_id=_kwargs.get("run_id"))

    return factory


def _collect(generator: CommercialSurfaceGenerator, request: GenerateRequest, **kwargs: Any) -> list[GenerationEvent]:
    async def collect() -> list[GenerationEvent]:
        return [event async for event in generator.generate(request, run_id="run.cloud.wq1", **kwargs)]

    return asyncio.run(collect())


@pytest.mark.parametrize(("knowledge", "source"), [(KNOWLEDGE, "model_knowledge"), (SAMPLE, "sample_data")])
def test_a_question_alone_gets_its_material_from_the_model_first(
    monkeypatch: pytest.MonkeyPatch, knowledge: str, source: str
) -> None:
    client = Scripted(knowledge)
    observer = Kinds()
    usage: list[GenerationUsage] = []
    built_from: list[GenerateRequest] = []
    adopted: list[tuple[GenerateRequest, str]] = []

    async def keep(request: GenerateRequest, material_source: str) -> None:
        adopted.append((request, material_source))

    generator = CommercialSurfaceGenerator(
        _live(monkeypatch, client),
        usage_sink=usage.append,
        artifact_factory=_offline_widget(built_from),
        call_observer=lambda _run_id: observer,
    )

    events = _collect(generator, _question(), on_material=keep)

    assert [event.event for event in events][-2:] == ["surface", "completed"], events[-1]
    assert client.prompts == [WIDGET_KNOWLEDGE_DEVELOPER_PROMPT]
    assert observer.kinds == ["knowledge"]
    # One progress event says where the material came from, before the widget is built.
    [material] = [event for event in events if event.stage in {"model_knowledge", "sample_data"}]
    assert (material.event, material.stage) == ("progress", source)
    # The widget is built from the request with the model's material, which the sink keeps too.
    expected = json.loads(knowledge)
    [request] = built_from
    assert (request.question, request.answer, request.data) == (
        "What are today's top headlines?",
        expected["answer"],
        expected.get("data"),
    )
    assert type(request) is GenerateRequest and not request.question_only()
    assert adopted == [(request, source)]
    # The knowledge call is the run's: its tokens are added and it is counted.
    [summary] = usage
    assert summary.input_tokens >= 300 and summary.output_tokens >= 120
    assert summary.model_calls == 1


def test_the_offline_engine_has_no_model_to_answer_from() -> None:
    events = _collect(CommercialSurfaceGenerator(), _question())

    last = events[-1]
    assert last.event == "failed" and last.error is not None
    assert last.error.code == "validation"
    assert [detail.code for detail in last.error.details] == ["missing_material"]
    assert not any(event.stage in {"model_knowledge", "sample_data"} for event in events)


def test_an_answer_that_cannot_be_used_fails_without_building(monkeypatch: pytest.MonkeyPatch) -> None:
    built_from: list[GenerateRequest] = []
    generator = CommercialSurfaceGenerator(
        _live(monkeypatch, Scripted("not json at all")), artifact_factory=_offline_widget(built_from)
    )

    last = _collect(generator, _question())[-1]

    assert last.event == "failed" and last.error is not None
    assert (last.error.code, last.error.retryable) == ("validation", False)
    assert "could not be used to build a widget" in last.error.message
    assert built_from == []


def test_a_run_cancelled_during_the_knowledge_call_builds_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    signal = CancellationSignal()
    built_from: list[GenerateRequest] = []
    adopted: list[Any] = []

    class CancelsWhileAnswering(Scripted):
        def generate_text(self, developer: str, user: str) -> ProviderTextResult:
            signal.cancel()
            return super().generate_text(developer, user)

    async def keep(request: GenerateRequest, material_source: str) -> None:
        adopted.append(request)

    generator = CommercialSurfaceGenerator(
        _live(monkeypatch, CancelsWhileAnswering(KNOWLEDGE)), artifact_factory=_offline_widget(built_from)
    )

    events = _collect(generator, _question(), cancellation=signal, on_material=keep)

    assert events[-1].event == "cancelled"
    assert built_from == [] and adopted == []


def test_a_request_with_material_never_asks_the_model_for_more(monkeypatch: pytest.MonkeyPatch) -> None:
    client = Scripted(KNOWLEDGE)
    built_from: list[GenerateRequest] = []
    generator = CommercialSurfaceGenerator(_live(monkeypatch, client), artifact_factory=_offline_widget(built_from))

    events = _collect(generator, _question(answer="Three headlines from the newsroom feed."))

    assert events[-1].event == "completed"
    assert client.prompts == []
    assert not any(event.stage in {"model_knowledge", "sample_data"} for event in events)


def test_the_contract_still_refuses_a_question_alone() -> None:
    payload = _question().model_dump(mode="json")
    with pytest.raises(ValidationError) as caught:
        GenerateRequest.model_validate(payload)
    assert [error["type"] for error in caught.value.errors()] == ["missing_material"]


@pytest.mark.parametrize(
    "text",
    [
        json.dumps({"material": "answer", "answer": " "}),
        json.dumps({"material": "sample_data", "answer": "made up", "data": {}}),
        json.dumps({"material": "guess", "answer": "x"}),
    ],
)
def test_an_unusable_answer_is_named(text: str) -> None:
    with pytest.raises(ValueError):
        read_widget_knowledge(text, _question())


# --- Next steps the reader can pick (the Playground's follow-up action) ---------------------

from littlepress_generation.widget.knowledge import (  # noqa: E402
    wants_follow_ups,
    widget_knowledge_user_prompt,
)

ASK_NEXT = {
    "name": "followup.choose",
    "label": "Ask next",
    "risk": "low",
    "loading_behavior": "component",
    "invokes_model": True,
    "payload_schema": {
        "type": "object",
        "additionalProperties": False,
        "properties": {"id": {"type": "string"}, "label": {"type": "string"}},
        "required": ["id", "label"],
    },
    "payload_bindings": {"id": {"source": "item", "path": "/id"}, "label": {"source": "item", "path": "/label"}},
}
OPTIONS = [{"id": "cheapest", "label": "The cheapest one"}, {"id": "near-station", "label": "Near the station"}]


def _asking(**update: Any) -> GenerateRequest:
    return _question(actions={"allowed": [ASK_NEXT], "required": []}, **update)


def test_only_a_low_risk_row_action_that_calls_the_model_asks_for_next_steps() -> None:
    assert wants_follow_ups(_asking())
    assert '"follow_ups":true' in widget_knowledge_user_prompt(_asking())
    assert not wants_follow_ups(_question())
    assert "follow_ups" not in widget_knowledge_user_prompt(_question())
    for change in ({"risk": "medium"}, {"invokes_model": False}, {"payload_bindings": {"id": {"source": "data", "path": "/id"}, "label": {"source": "item", "path": "/label"}}}):
        assert not wants_follow_ups(_question(actions={"allowed": [{**ASK_NEXT, **change}], "required": []}))


def test_next_steps_become_data_in_both_kinds_of_answer() -> None:
    answer = json.dumps({"material": "answer", "answer": "Four stays fit.", "follow_ups": OPTIONS})
    request, source = read_widget_knowledge(answer, _asking())
    assert (source, request.data) == ("model_knowledge", {"follow_ups": OPTIONS})
    sample = json.dumps({"material": "sample_data", "answer": "Made up.", "data": {"stays": [{"name": "Stay A"}]}, "follow_ups": OPTIONS})
    request, source = read_widget_knowledge(sample, _asking())
    assert (source, request.data) == ("sample_data", {"stays": [{"name": "Stay A"}], "follow_ups": OPTIONS})
    records = json.dumps({"material": "sample_data", "answer": "Made up.", "data": [{"name": "Stay A"}], "follow_ups": OPTIONS})
    assert read_widget_knowledge(records, _asking())[0].data == {"records": [{"name": "Stay A"}], "follow_ups": OPTIONS}


@pytest.mark.parametrize(
    "follow_ups",
    [
        OPTIONS[:1],
        OPTIONS * 3,
        [{"id": "a b", "label": "x"}, {"id": "b", "label": "y"}],
        [{"id": "a", "label": "x"}, {"id": "a", "label": "y"}],
        [{"id": "a", "label": ""}, {"id": "b", "label": "y"}],
        "the cheapest",
    ],
)
def test_malformed_next_steps_are_dropped_and_the_answer_still_builds(follow_ups: Any) -> None:
    answer = json.dumps({"material": "answer", "answer": "Four stays fit.", "follow_ups": follow_ups})
    request, _source = read_widget_knowledge(answer, _asking())
    assert request.answer == "Four stays fit." and request.data is None


def test_next_steps_nobody_asked_for_are_ignored() -> None:
    answer = json.dumps({"material": "answer", "answer": "Four stays fit.", "follow_ups": OPTIONS})
    assert read_widget_knowledge(answer, _question())[0].data is None


def test_the_prompt_keeps_earlier_turns_as_context_not_facts() -> None:
    assert "not facts the user provided" in WIDGET_KNOWLEDGE_DEVELOPER_PROMPT
    assert "never an action with" in WIDGET_KNOWLEDGE_DEVELOPER_PROMPT


def test_material_the_model_wrote_offers_no_host_components() -> None:
    fixture = Path(__file__).resolve().parents[2] / (
        "ui-foundation/surface/contracts/fixtures/valid/generate-request-host-component.json"
    )
    declared = json.loads(fixture.read_text("utf-8"))
    question = _question(actions=declared["actions"], render_target=declared["render_target"])
    assert question.render_target.host_components
    reply = json.dumps(
        {
            "answer": "A sample group-buy offer.",
            "material": "sample_data",
            "data": {"sku": {"id": "SKU-X", "title": "Invented", "price": 99}},
        }
    )

    request, source = read_widget_knowledge(reply, question)

    assert source == "sample_data"
    assert request.render_target.host_components is None
