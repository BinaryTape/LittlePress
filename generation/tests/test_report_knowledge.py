"""A Report request with only a question (`report/knowledge.py`).

On the Playground path the model first answers the question from its own knowledge, or writes
clearly illustrative sample data, and the report is written from that. The knowledge call is
the run's own `knowledge` call, counted in its usage. Everywhere else a question alone is still
`missing_material`. Every model here is a scripted local client: nothing is sent anywhere.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import Iterator
from typing import Any

import pytest
from pydantic import ValidationError

from littlepress_generation import (
    CancellationSignal,
    GenerationUsage,
    ReportGenerationEvent,
    ReportGenerationRequest,
    ReportGenerator,
    offline_report_generator,
)
from littlepress_generation.config import InferenceSettings
from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.pricing import estimate_cost_usd
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
from littlepress_generation.providers.run_calls import CallPlan, RunCalls
from littlepress_generation.report.knowledge import (
    KNOWLEDGE_DEVELOPER_PROMPT,
    KNOWLEDGE_MATERIAL_MAX_BYTES,
    answer_from_knowledge,
    read_knowledge,
)
from littlepress_generation.report.models import ReportRequest
from littlepress_generation.report.offline import offline_answer
from littlepress_generation.report.prompts import report_developer_prompt
from littlepress_generation.report.workflow import ReportGenerationError, create_report

QUESTION = {"question": "搜索今天的美国头条，做一个简报", "locale": "zh-CN"}
KNOWLEDGE = json.dumps(
    {
        "material": "answer",
        "answer": "我无法得知今天的美国头条：我只能根据训练时学到的知识回答，看不到实时新闻。",
    },
    ensure_ascii=False,
)
SAMPLE = json.dumps(
    {
        "material": "sample_data",
        "answer": "下面的数据是为演示编写的示例数据，并非真实数据，列出三个产品的销量。",
        "data": {"products": [{"name": "产品 A", "sales": 100}, {"name": "产品 B", "sales": 80}, {"name": "产品 C", "sales": 50}]},
    },
    ensure_ascii=False,
)


def _usage(input_tokens: int, output_tokens: int) -> UsageRecord:
    return UsageRecord(
        provider="gemini", model="gemini-3.8-flash", input_tokens=input_tokens, output_tokens=output_tokens
    )


def _question() -> ReportGenerationRequest:
    return ReportGenerationRequest.model_validate({"contract_version": "1.0", "request_id": "report.q.1", **QUESTION})


# A report a model could write from the sample data: it passes every check.
SAMPLE_REPORT = """<ui-surface title="示例数据：三个产品的销量">
<ui-column gap="sm">
<ui-title id="answer" value="回答" role="title" />
<ui-text value="下面是为演示编写的示例数据，并非真实数据：产品 A 的销量是 100，产品 B 是 80，产品 C 是 50。" />
</ui-column>
<ui-column gap="sm">
<ui-title id="products" value="各产品销量" role="title" />
<ui-comparison source="{$/products}" label-path="name">
<data-field path="sales" label="销量" />
</ui-comparison>
</ui-column>
</ui-surface>"""


def _report_text(knowledge: str) -> str:
    """A report a model could write from the material in ``knowledge``: it passes every check."""
    if knowledge == SAMPLE:
        return SAMPLE_REPORT
    material, _source = read_knowledge(knowledge, _question())
    return offline_answer(material)[0]


class Scripted:
    """Answers the knowledge call, then the report call (plainly or as a stream)."""

    def __init__(self, knowledge: str, *, stream: bool = False) -> None:
        self.knowledge = knowledge
        self.prompts: list[str] = []
        if stream:
            self.stream_text = self._stream_text

    def generate_text(self, developer: str, _user: str) -> ProviderTextResult:
        self.prompts.append(developer)
        if len(self.prompts) == 1:
            return ProviderTextResult(text=self.knowledge, run=ProviderRunResult(usage=_usage(300, 120)))
        return ProviderTextResult(text=_report_text(self.knowledge), run=ProviderRunResult(usage=_usage(2_000, 900)))

    def _stream_text(self, developer: str, _user: str) -> Iterator[str | ProviderRunResult]:
        self.prompts.append(developer)
        text = _report_text(self.knowledge)
        for start in range(0, len(text), 64):
            yield text[start : start + 64]
        yield ProviderRunResult(usage=_usage(2_000, 900))


def _live(monkeypatch: pytest.MonkeyPatch, client: object) -> InferenceSettings:
    from littlepress_generation.report import generator as report_module

    monkeypatch.setattr(report_module, "build_surface_authoring_client", lambda settings: client)
    return InferenceSettings(_env_file=None).model_copy(  # type: ignore[call-arg]
        update={"base_url": "https://example.invalid/v1",  "model": "gemini-3.8-flash"}
    )


class Kinds:
    """A call observer that keeps the kind of every call the run sends."""

    def __init__(self) -> None:
        self.kinds: list[str] = []

    def before_call(self, plan: CallPlan) -> None:
        self.kinds.append(plan.kind)

    def after_call(self, plan: CallPlan, usage: UsageRecord | None, error: BaseException | None) -> None:
        pass


def _collect(generator: ReportGenerator, request: ReportGenerationRequest, **kwargs: Any) -> list[ReportGenerationEvent]:
    async def collect() -> list[ReportGenerationEvent]:
        return [event async for event in generator.generate(request, run_id="run.cloud.q1", **kwargs)]

    return asyncio.run(collect())


@pytest.mark.parametrize("stream", [False, True])
def test_a_question_alone_is_answered_from_model_knowledge_and_then_reported(
    monkeypatch: pytest.MonkeyPatch, stream: bool
) -> None:
    client = Scripted(KNOWLEDGE, stream=stream)
    observer = Kinds()
    usage: list[GenerationUsage] = []
    generator = ReportGenerator(
        _live(monkeypatch, client), usage_sink=usage.append, call_observer=lambda _run_id: observer
    )

    events = _collect(generator, _question(), stream_sections=stream)

    assert [event.event for event in events][-2:] == ["surface", "completed"], events[-1]
    assert client.prompts == [KNOWLEDGE_DEVELOPER_PROMPT, report_developer_prompt()]
    assert observer.kinds == ["knowledge", "first"]
    report = events[-1].report
    assert report is not None and report.question == QUESTION["question"]
    assert [source.model_dump() for source in report.sources] == [
        {"id": "model-knowledge", "label": "模型知识", "mock": False}
    ]
    # Both calls are the run's: their tokens are added up and both are counted.
    assert [(u.model_calls, u.input_tokens, u.output_tokens) for u in usage] == [(2, 2_300, 1_020)]
    assert usage[0].estimated_cost_usd == pytest.approx(
        estimate_cost_usd("gemini-3.8-flash", input_tokens=300, output_tokens=120)
        + estimate_cost_usd("gemini-3.8-flash", input_tokens=2_000, output_tokens=900)
    )


def test_figures_the_model_cannot_know_become_illustrative_sample_data(monkeypatch: pytest.MonkeyPatch) -> None:
    client = Scripted(SAMPLE)
    usage: list[GenerationUsage] = []
    adopted: list[ReportGenerationRequest] = []

    async def keep(request: ReportGenerationRequest) -> None:
        adopted.append(request)

    generator = ReportGenerator(_live(monkeypatch, client), usage_sink=usage.append)

    events = _collect(generator, _question(), on_material=keep)

    # The sink gets the request the report was written from, before the report is asked for:
    # the run shell, the question and the sample data with its source. It passes the plain rules.
    [effective] = adopted
    assert (effective.request_id, effective.question, effective.locale) == ("report.q.1", *QUESTION.values())
    assert effective.data == json.loads(SAMPLE)["data"] and effective.answer == json.loads(SAMPLE)["answer"]
    assert [source.id for source in effective.sources] == ["sample-data"]
    assert "model" not in effective.model_fields_set
    assert not effective.question_only() and effective.report_request().data == effective.data

    report = events[-1].report
    assert events[-1].event == "completed" and report is not None
    assert [source.model_dump() for source in report.sources] == [
        {"id": "sample-data", "label": "示例数据", "mock": True}
    ]
    assert [u.model_calls for u in usage] == [2]


def test_the_run_record_keeps_the_knowledge_call_first_with_its_usage_and_source() -> None:
    client = Scripted(SAMPLE)
    settings = InferenceSettings(_env_file=None)  # type: ignore[call-arg]
    material = answer_from_knowledge(_question(), client)

    output = create_report(material.request, settings, client=client, knowledge=material)

    run = output.run
    assert run.material_source == "sample_data"
    assert [call.kind for call in run.calls] == ["knowledge", "first"]
    assert (run.usage.input_tokens, run.usage.output_tokens) == (2_300, 1_020)
    assert run.cost_usd == pytest.approx(
        estimate_cost_usd("gemini-3.8-flash", input_tokens=300, output_tokens=120)
        + estimate_cost_usd("gemini-3.8-flash", input_tokens=2_000, output_tokens=900)
    )
    assert "knowledge_call" in run.timings_ms
    assert material.request.data == json.loads(SAMPLE)["data"]


def test_a_report_with_its_own_material_records_where_it_came_from() -> None:
    request = ReportRequest.model_validate({**QUESTION, "data": {"sales": 10}})

    output = create_report(request, InferenceSettings(_env_file=None))  # type: ignore[call-arg]

    assert output.run.material_source == "request"
    assert output.document.sources == []


def test_without_the_playground_path_a_question_alone_is_still_missing_material() -> None:
    with pytest.raises(ValidationError) as refused:
        ReportRequest.model_validate(QUESTION)
    assert refused.value.errors()[0]["type"] == "missing_material"
    # The run shell parses it so the route can decide; the workflow's request still refuses it.
    question = _question()
    assert question.question_only()
    with pytest.raises(ValidationError, match="missing_material"):
        question.report_request()

    usage: list[GenerationUsage] = []
    events = _collect(offline_report_generator(usage_sink=usage.append), question)

    error = events[-1].error
    assert events[-1].event == "failed" and error is not None
    assert (error.code, [detail.code for detail in error.details]) == ("validation", ["missing_material"])
    assert usage == [], "the offline engine has no model to answer from, so nothing was spent"


def test_an_answer_that_cannot_be_used_fails_the_run_and_bills_only_that_call(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = Scripted("I think the headlines are about the economy.")
    usage: list[GenerationUsage] = []
    adopted: list[ReportGenerationRequest] = []

    async def keep(request: ReportGenerationRequest) -> None:
        adopted.append(request)

    generator = ReportGenerator(_live(monkeypatch, client), usage_sink=usage.append)

    events = _collect(generator, _question(), on_material=keep)

    assert adopted == [], "there is no material to keep"

    error = events[-1].error
    assert events[-1].event == "failed" and error is not None
    assert (error.code, error.retryable) == ("validation", False)
    assert "could not be used" in error.message
    assert client.prompts == [KNOWLEDGE_DEVELOPER_PROMPT], "no report was asked for"
    assert [(u.model_calls, u.input_tokens, u.output_tokens) for u in usage] == [(1, 300, 120)]


def test_a_cancel_while_the_model_answers_keeps_no_material_and_sends_no_report(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    signal = CancellationSignal()

    class Cancelling(Scripted):
        def generate_text(self, developer: str, user: str) -> ProviderTextResult:
            signal.cancel()  # arrives while the knowledge call is out
            return super().generate_text(developer, user)

    client = Cancelling(KNOWLEDGE)
    usage: list[GenerationUsage] = []
    adopted: list[ReportGenerationRequest] = []

    async def keep(request: ReportGenerationRequest) -> None:
        adopted.append(request)

    generator = ReportGenerator(_live(monkeypatch, client), usage_sink=usage.append)
    events = _collect(generator, _question(), cancellation=signal, on_material=keep)

    assert (events[-1].event, events[-1].stage) == ("cancelled", "cancelled_after_provider")
    assert client.prompts == [KNOWLEDGE_DEVELOPER_PROMPT] and adopted == []
    assert [(u.model_calls, u.input_tokens, u.output_tokens) for u in usage] == [(1, 300, 120)]


def test_the_workflow_says_which_step_failed_and_keeps_the_call() -> None:
    with pytest.raises(ReportGenerationError) as failed:
        answer_from_knowledge(_question(), Scripted('{"material": "answer", "answer": "  "}'))

    assert failed.value.stage == "knowledge"
    run = failed.value.run
    assert [call.kind for call in run.calls] == ["knowledge"] and run.material_source is None
    assert (run.usage.input_tokens, run.usage.output_tokens) == (300, 120)


@pytest.mark.parametrize(
    ("text", "reason"),
    [
        ("Headlines today: none known.", "not one JSON object"),
        ('["answer"]', "not one JSON object"),
        ('{"material": "answer"}', "`answer` must be text"),
        ('{"material": "guess", "answer": "x"}', "`material` must be"),
        ('{"material": "sample_data", "answer": "示例", "data": {}}', "`data` must hold"),
        ('{"material": "sample_data", "answer": "示例", "data": 5}', "`data` must hold"),
        # The material is bounded, so the rest of the run's cost is too.
        (json.dumps({"material": "answer", "answer": "x" * KNOWLEDGE_MATERIAL_MAX_BYTES}), "longer than 16,384 bytes"),
    ],
)
def test_answers_that_are_not_usable_material_are_named(text: str, reason: str) -> None:
    with pytest.raises(ValueError, match=reason):
        read_knowledge(text, _question())


def test_an_answer_in_a_code_fence_or_with_words_around_it_is_read() -> None:
    fenced, source = read_knowledge(f"```json\n{KNOWLEDGE}\n```", _question())
    wrapped, _source = read_knowledge(f"Here it is:\n{KNOWLEDGE}\nDone.", _question())

    assert source == "model_knowledge"
    assert fenced.answer == wrapped.answer == json.loads(KNOWLEDGE)["answer"]
    english, _ = read_knowledge(KNOWLEDGE, _question().model_copy(update={"locale": "en"}))
    assert [source.label for source in english.sources] == ["Model knowledge"]


def test_a_named_knowledge_call_leaves_first_and_repair_to_the_report() -> None:
    observer = Kinds()
    calls = RunCalls(Scripted(KNOWLEDGE), provider="gemini", model="gemini-3.8-flash", observer=observer)

    calls.name_next_call("knowledge")
    for _ in range(3):
        calls.generate_text("d", "u")

    assert observer.kinds == ["knowledge", "first", "repair"]
    assert [call.kind for call in calls.calls] == ["knowledge", "first", "repair"]
