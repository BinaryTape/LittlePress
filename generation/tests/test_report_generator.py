"""`ReportGenerator`: one report as run-shell events (`generation.report-generator`).

Cloud serves `/v1/report-generations` from this class alone, so every outcome a partner can
see has to come out of it in the contract's shape: the report, material that cannot support
one, a model that still fails after its repair, a provider that fails, and cancellation.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Iterator
from typing import Any, get_args

import pytest

from littlepress_foundation.contracts import CONTRACT_VERSION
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
from littlepress_generation.providers.errors import ProviderError, carry_billed_usage
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
from littlepress_generation.report.models import (
    ReportRequest,
    ReportRunRecord,
)
from littlepress_generation.report.streaming import ReportPartial, stream_report
from littlepress_generation.report.workflow import ReportGenerationError, create_report


def _request(**overrides: Any) -> ReportGenerationRequest:
    body: dict[str, Any] = {
        "contract_version": "1.0",
        "request_id": "report.daily.1",
        "question": "How did each channel do yesterday?",
        "locale": "en",
        "data": [
            {
                "tool": "get_channel_metrics",
                "arguments": {"date": "2026-10-11"},
                "result": [
                    {"channel": "Search", "leads": 340},
                    {"channel": "Social", "leads": 210},
                ],
            }
        ],
    }
    body.update(overrides)
    return ReportGenerationRequest.model_validate(body)


def _run(method: str = "model", cost: float = 0.004) -> ReportRunRecord:
    return ReportRunRecord(
        run_id="run.workflow",
        method=method,  # type: ignore[arg-type]
        provider="gemini",
        model="gemini-3.8-flash",
        prompt_version="test",
        prompt_sha256="0" * 64,
        repair_count=1,
        usage=UsageRecord(provider="gemini", model="gemini-3.8-flash", input_tokens=900, output_tokens=300),
        cost_usd=cost,
    )


def _collect(generator: ReportGenerator, request: ReportGenerationRequest, **kwargs: Any) -> list[ReportGenerationEvent]:
    async def collect() -> list[ReportGenerationEvent]:
        return [event async for event in generator.generate(request, run_id="run.cloud.1", **kwargs)]

    return asyncio.run(collect())


@pytest.mark.parametrize("stream", [False, True])
def test_the_offline_engine_ends_with_a_checked_report(stream: bool) -> None:
    usage: list[GenerationUsage] = []
    events = _collect(offline_report_generator(usage_sink=usage.append), _request(), stream_sections=stream)

    names = [event.event for event in events]
    assert names[:2] == ["started", "progress"] and names[-2:] == ["surface", "completed"]
    assert [event.sequence for event in events] == list(range(len(events)))
    assert {event.run_id for event in events} == {"run.cloud.1"}
    assert {event.request_id for event in events} == {"report.daily.1"}
    final = events[-1]
    assert final.report is not None and final.answer
    assert final.sections_written == len(final.report.sections)
    partials = [event for event in events if event.stage == "streaming"]
    if stream:
        assert partials and all(event.report and event.report.report_id.startswith("report.partial.") for event in partials)
    else:
        assert partials == []
    assert [(item.provider, item.input_tokens, item.estimated_cost_usd) for item in usage] == [
        ("deterministic", 0, 0.0)
    ]


def test_a_model_that_still_fails_after_its_repair_is_a_validation_failure() -> None:
    def fails(*_args: Any, **_kwargs: Any) -> Any:
        raise ReportGenerationError("compile: bad", stage="compile", run=_run())

    usage: list[GenerationUsage] = []
    events = _collect(ReportGenerator(usage_sink=usage.append, report_factory=fails), _request())

    error = events[-1].error
    assert error is not None
    assert (error.code, error.retryable, error.details) == ("validation", False, [])
    assert "compile step" in error.message
    assert "bad" not in error.message, "the check's own lines stay private"
    assert [item.output_tokens for item in usage] == [300]


def test_the_offline_engine_failing_a_check_is_our_bug_and_not_retryable() -> None:
    def fails(*_args: Any, **_kwargs: Any) -> Any:
        raise ReportGenerationError("document: bad", stage="document", run=_run("offline_compile", 0.0))

    error = _collect(ReportGenerator(report_factory=fails), _request())[-1].error
    assert error is not None
    assert (error.code, error.retryable) == ("internal", False)


@pytest.mark.parametrize(
    ("raised", "code", "retryable"),
    [
        (TimeoutError("slow"), "timeout", True),
        (ProviderError("new provider failure"), "provider", True),
        (RuntimeError("server bug"), "internal", False),
    ],
)
def test_known_provider_and_unknown_internal_failures_keep_their_mapping(
    raised: Exception, code: str, retryable: bool
) -> None:
    def fails(*_args: Any, **_kwargs: Any) -> Any:
        raise raised

    error = _collect(ReportGenerator(report_factory=fails), _request())[-1].error
    assert error is not None
    assert (error.code, error.retryable) == (code, retryable)


@pytest.mark.parametrize("retryable", [False, True])
def test_an_unlisted_provider_error_keeps_its_provider_defaults(retryable: bool) -> None:
    class FutureProviderError(ProviderError):
        pass

    upstream = FutureProviderError("new upstream failure", retry_after_seconds=1.25)
    upstream.retryable = retryable

    def fails(*_args: Any, **_kwargs: Any) -> Any:
        raise upstream

    error = _collect(ReportGenerator(report_factory=fails), _request())[-1].error

    assert error is not None
    assert (error.code, error.retryable) == ("provider", retryable)
    assert error.message == "The call to the model provider failed. Try again with a new request_id."
    assert error.retry_after_ms == (1_250 if retryable else None)
    assert error.details == []


@pytest.mark.parametrize("stream", [False, True], ids=["normal", "stream"])
def test_an_unexpected_report_crash_is_private_and_keeps_billed_usage(
    caplog: pytest.LogCaptureFixture, stream: bool
) -> None:
    canary = "ZZQX-private-report-material"
    crash = TypeError(f"report crash quoting {canary}")
    carry_billed_usage(
        crash,
        UsageRecord(
            provider="stub",
            model="stub-model",
            input_tokens=12,
            output_tokens=3,
            estimated_cost_usd=0.004,
        ),
    )

    def fails(*_args: Any, **_kwargs: Any) -> Any:
        raise crash

    def stream_fails(*_args: Any, **_kwargs: Any) -> Iterator[Any]:
        raise crash
        yield  # pragma: no cover - make this a generator without hiding the raised error

    usage: list[GenerationUsage] = []
    generator = (
        ReportGenerator(usage_sink=usage.append, stream_factory=stream_fails)
        if stream
        else ReportGenerator(usage_sink=usage.append, report_factory=fails)
    )

    with caplog.at_level("ERROR", logger="littlepress.generation"):
        failed = _collect(generator, _request(instructions=canary), stream_sections=stream)[-1]

    assert failed.event == "failed" and failed.error is not None
    assert (failed.error.code, failed.error.retryable) == ("internal", False)
    assert failed.error.message == "Generation failed because of an internal error."
    assert canary not in failed.model_dump_json()
    assert [
        (
            item.provider,
            item.model,
            item.input_tokens,
            item.output_tokens,
            item.estimated_cost_usd,
            item.model_calls,
        )
        for item in usage
    ] == [("stub", "stub-model", 12, 3, 0.004, 0)]
    assert "Run run.cloud.1" in caplog.text
    assert "builtins.TypeError" in caplog.text
    assert ("in stream_fails" if stream else "in fails") in caplog.text
    assert canary not in caplog.text


def test_a_run_cancelled_before_it_starts_writes_nothing() -> None:
    signal = CancellationSignal()
    signal.cancel()

    def never(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("a cancelled run must not call the workflow")

    events = _collect(ReportGenerator(report_factory=never), _request(), cancellation=signal)
    assert [event.event for event in events] == ["started", "cancelled"]


def test_an_offline_cancel_while_streaming_stops_after_the_current_section() -> None:
    signal = CancellationSignal()
    offline = offline_report_generator()
    partials: list[ReportGenerationEvent] = []

    async def collect() -> list[ReportGenerationEvent]:
        events: list[ReportGenerationEvent] = []
        async for event in offline.generate(_request(), cancellation=signal, stream_sections=True):
            events.append(event)
            if event.stage == "streaming":
                partials.append(event)
                signal.cancel()
        return events

    events = asyncio.run(collect())
    assert len(partials) == 1
    # The offline engine calls no model, so nothing was billed.
    assert (events[-1].event, events[-1].stage) == ("cancelled", "cancelled")
    assert all(event.event != "completed" for event in events)


def _live(monkeypatch: pytest.MonkeyPatch, client: object) -> InferenceSettings:
    """Settings for a live Gemini run whose provider client is ``client``."""
    from littlepress_generation.report import generator as report_module

    monkeypatch.setattr(report_module, "build_surface_authoring_client", lambda settings: client)
    return InferenceSettings(_env_file=None).model_copy(  # type: ignore[call-arg]
        update={
            "base_url": "https://example.invalid/v1",

            "model": "gemini-3.8-flash",
            "reasoning_effort": "low",
        }
    )


def _model_answer() -> str:
    from littlepress_generation.report.offline import offline_answer

    text, _note = offline_answer(_request().report_request())
    return text


def test_a_cancel_while_streaming_closes_the_models_stream(monkeypatch: pytest.MonkeyPatch) -> None:
    """Report stops reading at the next piece and closes the connection (live-model design 5.3).

    The call's tokens are billed but unknown until its last event, so the run records the
    call (``model_calls``) with the provider and model, and no tokens.
    """
    signal = CancellationSignal()
    text = _model_answer()
    closed: list[bool] = []

    class Client:
        def generate_text(self, *_args: str) -> Any:
            raise AssertionError("a cancelled run sends no repair")

        def stream_text(self, *_args: str) -> Any:
            try:
                for start in range(0, len(text), 48):
                    yield text[start : start + 48]
                    # Give the consumer time to show a partial and cancel.
                    time.sleep(0.05)
                yield ProviderRunResult(usage=UsageRecord(provider="gemini", model="m", output_tokens=9))
            finally:
                closed.append(True)

    usage: list[GenerationUsage] = []
    generator = ReportGenerator(_live(monkeypatch, Client()), usage_sink=usage.append)

    async def collect() -> list[ReportGenerationEvent]:
        events: list[ReportGenerationEvent] = []
        async for event in generator.generate(_request(), cancellation=signal, stream_sections=True):
            events.append(event)
            if event.stage == "streaming":
                signal.cancel()
        return events

    events = asyncio.run(collect())
    assert [event.stage for event in events].count("streaming") == 1
    assert (events[-1].event, events[-1].stage) == ("cancelled", "cancelled_after_provider")
    assert closed == [True], "the provider's stream was closed"
    assert [(u.provider, u.model, u.model_calls, u.output_tokens) for u in usage] == [
        ("chat_completions", "gemini-3.8-flash", 1, 0)
    ]


def test_a_cancel_during_the_first_call_sends_no_repair(monkeypatch: pytest.MonkeyPatch) -> None:
    signal = CancellationSignal()
    calls: list[str] = []

    class Client:
        def generate_text(self, *_args: str) -> Any:
            calls.append("call")
            signal.cancel()  # arrives while the first call is out
            return ProviderTextResult(
                text="not a report",
                run=ProviderRunResult(
                    usage=UsageRecord(
                        provider="gemini", model="gemini-3.8-flash", input_tokens=900, output_tokens=300
                    )
                ),
            )

    usage: list[GenerationUsage] = []
    generator = ReportGenerator(_live(monkeypatch, Client()), usage_sink=usage.append)
    events = _collect(generator, _request(), cancellation=signal)

    assert calls == ["call"], "the repair was not sent"
    assert (events[-1].event, events[-1].stage) == ("cancelled", "cancelled_after_provider")
    assert [(u.model_calls, u.input_tokens, u.output_tokens) for u in usage] == [(1, 900, 300)]


def test_the_partner_request_keeps_model_selection_out_of_the_report_prompt() -> None:
    request = _request(
        answer="  ",
        instructions="For the marketing lead.",
        model="gemini/publishers/acme/models/gemini-3.8-flash",
    )
    core = request.report_request()
    assert core.answer is None, "blank text is absent, as in the workflow's own request"
    assert core.instructions == "For the marketing lead."
    assert not hasattr(core, "request_id")
    assert not hasattr(core, "model")

    partner = ReportGenerationRequest.model_json_schema()
    workflow = ReportRequest.model_json_schema()
    assert set(partner["properties"]) == set(workflow["properties"]) | {
        "contract_version",
        "request_id",
        "model",
    }
    assert set(partner["required"]) == set(workflow["required"]) | {"contract_version", "request_id"}


@pytest.mark.parametrize("model", [ReportGenerationRequest, ReportGenerationEvent])
def test_report_contract_version_literal_is_the_foundation_constant(model: Any) -> None:
    assert get_args(model.model_fields["contract_version"].annotation) == (CONTRACT_VERSION,)
    with pytest.raises(ValueError):
        _request(contract_version="0.1")


def test_an_event_without_its_payload_is_refused() -> None:
    shell = {"contract_version": "1.0", "request_id": "r.1", "run_id": "run.1", "sequence": 1, "stage": "x"}
    with pytest.raises(ValueError, match="require a report"):
        ReportGenerationEvent.model_validate({**shell, "event": "completed"})
    with pytest.raises(ValueError, match="require an error"):
        ReportGenerationEvent.model_validate({**shell, "event": "failed"})
    # A newer server's extra field is ignored, as Foundation's response models do.
    ReportGenerationEvent.model_validate({**shell, "event": "started", "later_field": 1})


def test_the_service_log_says_why_a_report_failed_its_checks(caplog: pytest.LogCaptureFixture) -> None:
    def fails(*_args: Any, **_kwargs: Any) -> Any:
        raise ReportGenerationError("body: the table reads /0/result/nope, which is not in the data", stage="body", run=_run())

    events = _collect(ReportGenerator(report_factory=fails), _request())
    assert events[-1].error is not None and "/0/result/nope" not in events[-1].error.message
    assert "the table reads /0/result/nope" in caplog.text


@pytest.mark.parametrize("stream", [False, True])
def test_markup_fixed_without_a_repair_goes_to_the_service_log(
    stream: bool, caplog: pytest.LogCaptureFixture
) -> None:
    note = "The markup had a bare '&'; LittlePress escaped it as &amp;."

    def fixed(*args: Any, **kwargs: Any) -> Any:
        output = create_report(*args, **kwargs)
        output.run.warnings = [note]
        return output

    def fixed_stream(*args: Any, **kwargs: Any) -> Iterator[Any]:
        for item in stream_report(*args, **kwargs):
            if not isinstance(item, ReportPartial):
                item.run.warnings = [note]
            yield item

    generator = ReportGenerator(report_factory=fixed, stream_factory=fixed_stream)
    with caplog.at_level("WARNING", logger="littlepress.generation"):
        events = _collect(generator, _request(), stream_sections=stream)

    assert events[-1].event == "completed" and events[-1].report is not None
    assert f"Run run.cloud.1: the report markup was fixed without a repair: {note}" in caplog.text
    # The fix stays out of what the partner receives.
    assert "escaped it" not in events[-1].model_dump_json()


def test_a_report_with_nothing_fixed_logs_nothing(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level("WARNING", logger="littlepress.generation"):
        events = _collect(offline_report_generator(), _request())

    assert events[-1].event == "completed"
    assert "fixed without a repair" not in caplog.text
