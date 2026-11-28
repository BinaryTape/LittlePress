from __future__ import annotations

import asyncio
import inspect
import threading
import time
from collections.abc import Iterator
from dataclasses import FrozenInstanceError
from typing import Any, cast

import pytest

from littlepress_foundation.contracts import GenerateRequest
from littlepress_generation import (
    CancellationSignal,
    CommercialSurfaceGenerator,
    DiagnosticCheckpoint,
    GenerationUsage,
    ReportGenerationRequest,
    ReportGenerator,
    offline_report_generator,
    offline_surface_generator,
)
from littlepress_generation.report import generator as report_module
from littlepress_generation.widget import generator as generator_module
from littlepress_generation.core.diagnostics import diagnostic_emitter
from littlepress_generation.config import InferenceSettings
from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
from littlepress_generation.surface.models import PublishPolicyResult, QaReport, ValidationReport
from littlepress_generation.report.offline import offline_answer
from littlepress_generation.report.workflow import create_report
from littlepress_generation.widget import streaming, workflow
from littlepress_generation.widget.foundation_adapter import (
    create_widget_artifact_result,
    widget_request_from_generate_request,
)
from widget_scenarios import list_widget_scenarios
from littlepress_generation.widget.streaming import stream_widget_surface


class _Sink:
    def __init__(self) -> None:
        self.checkpoints: list[DiagnosticCheckpoint] = []

    def record(self, checkpoint: DiagnosticCheckpoint) -> None:
        self.checkpoints.append(checkpoint)


def _widget_request(request_id: str = "req_diagnostic_001") -> GenerateRequest:
    return GenerateRequest.model_validate(
        {
            "contract_version": "1.0",
            "request_id": request_id,
            "question": "Show the result.",
            "data": {"title": "Result", "value": 42},
            "actions": {"allowed": [], "required": []},
            "locale": "en",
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
                "capabilities": [],
            },
        }
    )


def _report_request(request_id: str = "report.diagnostic.1") -> ReportGenerationRequest:
    return ReportGenerationRequest.model_validate(
        {
            "contract_version": "1.0",
            "request_id": request_id,
            "question": "How did each channel do?",
            "locale": "en",
            "data": [
                {
                    "tool": "get_channel_metrics",
                    "arguments": {"date": "2026-10-16"},
                    "result": [
                        {"channel": "Search", "leads": 340},
                        {"channel": "Social", "leads": 210},
                    ],
                }
            ],
        }
    )


async def _widget_events(
    generator: CommercialSurfaceGenerator,
    request: GenerateRequest,
    **kwargs: Any,
) -> list[dict[str, Any]]:
    if "diagnostic_sink" in kwargs:
        events = generator.generate_with_diagnostics(request, run_id="run.diagnostic.1", **kwargs)
    else:
        events = generator.generate(request, run_id="run.diagnostic.1", **kwargs)
    return [
        event.model_dump(mode="json")
        async for event in events
    ]


async def _report_events(
    generator: ReportGenerator,
    request: ReportGenerationRequest | None = None,
    **kwargs: Any,
) -> list[dict[str, Any]]:
    report_request = request or _report_request()
    if "diagnostic_sink" in kwargs:
        events = generator.generate_with_diagnostics(
            report_request, run_id="run.report.diagnostic", **kwargs
        )
    else:
        events = generator.generate(
            report_request, run_id="run.report.diagnostic", **kwargs
        )
    return [event.model_dump(mode="json") async for event in events]


def test_checkpoint_is_an_immutable_value() -> None:
    checkpoint = DiagnosticCheckpoint(stage="widget.authoring", outcome="started")

    with pytest.raises(FrozenInstanceError):
        checkpoint.stage = "changed"  # type: ignore[misc]
    assert not hasattr(checkpoint, "__dict__")
    for generator_type in (CommercialSurfaceGenerator, ReportGenerator):
        assert "diagnostic_sink" not in inspect.signature(generator_type.generate).parameters
        assert "diagnostic_sink" in inspect.signature(generator_type.generate_with_diagnostics).parameters
    assert CommercialSurfaceGenerator().diagnostics_supported is True
    assert ReportGenerator().diagnostics_supported is True


def test_disabled_widget_diagnostics_do_not_serialize_private_reports(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[str] = []

    def counted(name: str, original: Any) -> Any:
        def model_dump(self: object, *args: Any, **kwargs: Any) -> dict[str, Any]:
            calls.append(name)
            return cast(dict[str, Any], original(self, *args, **kwargs))

        return model_dump

    monkeypatch.setattr(
        ValidationReport, "model_dump", counted("validation", ValidationReport.model_dump)
    )
    monkeypatch.setattr(QaReport, "model_dump", counted("qa", QaReport.model_dump))
    monkeypatch.setattr(
        PublishPolicyResult, "model_dump", counted("policy", PublishPolicyResult.model_dump)
    )

    events = asyncio.run(_widget_events(offline_surface_generator(), _widget_request()))

    assert events[-1]["event"] == "completed"
    assert calls == []


def test_widget_diagnostics_keep_public_events_and_sink_failures_cannot_break_generation() -> None:
    request = _widget_request()
    baseline = asyncio.run(_widget_events(offline_surface_generator(), request))
    sink = _Sink()
    enabled = asyncio.run(
        _widget_events(offline_surface_generator(), request, diagnostic_sink=sink)
    )

    class BrokenSink:
        def record(self, checkpoint: DiagnosticCheckpoint) -> None:
            raise RuntimeError("diagnostic storage is down")

    with_broken_sink = asyncio.run(
        _widget_events(offline_surface_generator(), request, diagnostic_sink=BrokenSink())
    )

    assert enabled == baseline == with_broken_sink
    result = next(item for item in sink.checkpoints if item.stage == "widget.result")
    assert result.raw_text and result.lpml
    assert result.validation and result.qa and result.publish_policy and result.timings_ms


def test_report_diagnostics_keep_public_events_and_sink_failures_cannot_break_generation() -> None:
    baseline = asyncio.run(_report_events(offline_report_generator()))
    sink = _Sink()
    enabled = asyncio.run(
        _report_events(offline_report_generator(), diagnostic_sink=sink)
    )

    class BrokenSink:
        def record(self, checkpoint: DiagnosticCheckpoint) -> None:
            raise RuntimeError("diagnostic storage is down")

    with_broken_sink = asyncio.run(
        _report_events(offline_report_generator(), diagnostic_sink=BrokenSink())
    )

    assert enabled == baseline == with_broken_sink
    assert any(item.stage == "report.result" for item in sink.checkpoints)


def test_sink_cannot_mutate_widget_or_report_result_timings() -> None:
    class MutatingSink:
        def record(self, checkpoint: DiagnosticCheckpoint) -> None:
            if isinstance(checkpoint.timings_ms, dict):
                checkpoint.timings_ms["sink_mutation"] = 999

    emit = diagnostic_emitter(MutatingSink())
    assert emit is not None
    widget_request = list_widget_scenarios()[0].request
    widget_output = workflow.create_widget_surface(
        widget_request,
        InferenceSettings.model_construct(),
        diagnostic_emit=emit,
    )
    report_output = create_report(
        _report_request().report_request(),
        InferenceSettings.model_construct(),
        diagnostic_emit=emit,
    )

    assert "sink_mutation" not in widget_output.timings_ms
    assert "sink_mutation" not in report_output.run.timings_ms


def test_widget_first_attempt_and_repair_are_kept(monkeypatch: pytest.MonkeyPatch) -> None:
    request = next(item.request for item in list_widget_scenarios() if item.id == "flight-status")
    _markup, _run, valid = workflow._deterministic_authoring(request)
    replies = iter(["not lpml", valid])

    class Client:
        def generate_text(self, *_args: str) -> ProviderTextResult:
            text = next(replies)
            return ProviderTextResult(text=text, run=ProviderRunResult(raw_text=text))

    monkeypatch.setattr(workflow, "build_surface_authoring_client", lambda _settings: Client())
    values: list[dict[str, Any]] = []
    settings = InferenceSettings.model_construct().model_copy(
        update={"base_url": "https://example.invalid/v1", "model": "test"}
    )

    output = workflow.create_widget_surface(
        request,
        settings,
        diagnostic_emit=lambda **item: values.append(item),
    )

    attempts = [item for item in values if item["stage"] == "widget.authoring"]
    assert [(item["attempt"], item["outcome"]) for item in attempts] == [
        (1, "started"),
        (1, "failed"),
        (2, "started"),
        (2, "success"),
    ]
    assert attempts[1]["raw_text"] == "not lpml"
    assert attempts[-1]["raw_text"] == valid
    assert output.repair_count == 1


def test_widget_stream_failure_keeps_only_text_actually_received(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    request = next(item.request for item in list_widget_scenarios() if item.id == "flight-status")
    received = "preface<ui-surface><ui-column>"

    class Client:
        def stream_text(self, *_args: str) -> Iterator[str | ProviderRunResult]:
            yield received
            raise TimeoutError("provider stopped")

        def generate_text(self, *_args: str) -> ProviderTextResult:
            raise AssertionError("the failed stream must not be retried here")

    monkeypatch.setattr(streaming, "build_surface_authoring_client", lambda _settings: Client())
    values: list[dict[str, Any]] = []
    settings = InferenceSettings.model_construct().model_copy(
        update={"base_url": "https://example.invalid/v1", "model": "test"}
    )

    with pytest.raises(TimeoutError, match="provider stopped"):
        list(
            stream_widget_surface(
                request,
                settings,
                diagnostic_emit=lambda **item: values.append(item),
            )
        )

    assert values[0] == {
        "stage": "widget.authoring",
        "attempt": 1,
        "outcome": "started",
    }
    partial = values[1]
    assert (partial["outcome"], partial["raw_text"], partial["error_code"]) == (
        "partial",
        received,
        "provider_error",
    )


def test_widget_stream_cancellation_stops_before_the_remaining_model_output(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    signal = CancellationSignal()
    request = _widget_request("req_widget_stream_cancel")
    _markup, _run, valid = workflow._deterministic_authoring(
        widget_request_from_generate_request(request)
    )
    split = valid.index("/>") + len("/>")
    chunks = [valid[:split], *[valid[index : index + 16] for index in range(split, len(valid), 16)]]
    sent: list[str] = []

    class Client:
        def stream_text(self, *_args: str) -> Iterator[str | ProviderRunResult]:
            for chunk in chunks:
                sent.append(chunk)
                yield chunk
                time.sleep(0.01)

        def generate_text(self, *_args: str) -> ProviderTextResult:
            raise AssertionError("a cancelled stream must not send a repair")

    client = Client()
    monkeypatch.setattr(
        generator_module,
        "build_surface_authoring_client",
        lambda _settings: client,
        raising=False,
    )
    monkeypatch.setattr(streaming, "build_surface_authoring_client", lambda _settings: client)
    monkeypatch.setattr(workflow, "build_surface_authoring_client", lambda _settings: client)
    settings = InferenceSettings.model_construct().model_copy(
        update={"base_url": "https://example.invalid/v1", "model": "test"}
    )
    sink = _Sink()
    generator = CommercialSurfaceGenerator(settings)

    async def collect() -> list[str]:
        events: list[str] = []
        async for event in generator.generate_with_diagnostics(
            request,
            cancellation=signal,
            stream_sections=True,
            diagnostic_sink=sink,
        ):
            events.append(event.event)
            if event.stage == "streaming":
                signal.cancel()
        return events

    events = asyncio.run(collect())
    authoring = [
        (item.attempt, item.outcome)
        for item in sink.checkpoints
        if item.stage == "widget.authoring"
    ]
    assert events[-1] == "cancelled"
    assert len(sent) < len(chunks)
    assert authoring == [(1, "started"), (1, "cancelled")]
    assert not any(item.stage == "widget.result" for item in sink.checkpoints)


def test_widget_stream_cancellation_before_repair_sends_no_second_model_call(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    signal = CancellationSignal()

    class Client:
        repair_calls = 0

        def stream_text(self, *_args: str) -> Iterator[str | ProviderRunResult]:
            yield "not lpml"
            signal.cancel()

        def generate_text(self, *_args: str) -> ProviderTextResult:
            self.repair_calls += 1
            raise AssertionError("cancellation must stop before the repair call is sent")

    client = Client()
    monkeypatch.setattr(
        generator_module,
        "build_surface_authoring_client",
        lambda _settings: client,
        raising=False,
    )
    monkeypatch.setattr(streaming, "build_surface_authoring_client", lambda _settings: client)
    monkeypatch.setattr(workflow, "build_surface_authoring_client", lambda _settings: client)
    settings = InferenceSettings.model_construct().model_copy(
        update={"base_url": "https://example.invalid/v1", "model": "test"}
    )
    sink = _Sink()
    usage: list[GenerationUsage] = []
    events = asyncio.run(
        _widget_events(
            CommercialSurfaceGenerator(settings, usage_sink=usage.append),
            _widget_request("req_widget_repair_cancel"),
            cancellation=signal,
            stream_sections=True,
            diagnostic_sink=sink,
        )
    )

    authoring = [
        (item.attempt, item.outcome, item.raw_text)
        for item in sink.checkpoints
        if item.stage == "widget.authoring"
    ]
    assert events[-1]["event"] == "cancelled"
    assert client.repair_calls == 0
    assert [item.model_calls for item in usage] == [1]
    assert authoring == [
        (1, "started", None),
        (1, "cancelled", "not lpml"),
    ]
    assert not any(item.stage == "widget.result" for item in sink.checkpoints)


def test_default_widget_cancellation_before_repair_sends_no_second_model_call(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    signal = CancellationSignal()

    class Client:
        calls = 0

        def generate_text(self, *_args: str) -> ProviderTextResult:
            self.calls += 1
            signal.cancel()
            return ProviderTextResult(
                text="not lpml",
                run=ProviderRunResult(
                    raw_text="not lpml",
                    usage=UsageRecord(provider="lmstudio", model="test", output_tokens=2),
                ),
            )

    client = Client()
    monkeypatch.setattr(
        generator_module,
        "build_surface_authoring_client",
        lambda _settings: client,
    )
    monkeypatch.setattr(workflow, "build_surface_authoring_client", lambda _settings: client)
    settings = InferenceSettings.model_construct().model_copy(
        update={"base_url": "https://example.invalid/v1", "model": "test"}
    )
    sink = _Sink()
    usage: list[GenerationUsage] = []
    events = asyncio.run(
        _widget_events(
            CommercialSurfaceGenerator(settings, usage_sink=usage.append),
            _widget_request("req_widget_default_repair_cancel"),
            cancellation=signal,
            stream_sections=False,
            diagnostic_sink=sink,
        )
    )

    authoring = [
        (item.attempt, item.outcome, item.raw_text)
        for item in sink.checkpoints
        if item.stage == "widget.authoring"
    ]
    assert events[-1]["event"] == "cancelled"
    assert client.calls == 1
    assert [item.model_calls for item in usage] == [1]
    assert authoring == [
        (1, "started", None),
        (1, "failed", "not lpml"),
        (2, "started", None),
        (2, "cancelled", None),
    ]
    assert not any(item.stage == "widget.result" for item in sink.checkpoints)


def test_stopped_async_iteration_closes_the_sync_generator_on_its_worker_thread() -> None:
    worker_threads: list[int] = []
    close_threads: list[int] = []
    advances: list[int] = []
    release = threading.Event()
    second_read_started = threading.Event()

    def values() -> Iterator[int]:
        worker_threads.append(threading.get_ident())
        try:
            advances.append(1)
            yield 1
            second_read_started.set()
            release.wait(timeout=1)
            advances.append(2)
            yield 2
            advances.append(3)
            yield 3
        finally:
            close_threads.append(threading.get_ident())

    async def stop_after_one() -> None:
        stream = cast(Any, generator_module._iterate_in_thread(values))
        assert await anext(stream) == 1
        # Cover closing during a blocking next(), regardless of which thread runs first.
        assert await asyncio.to_thread(second_read_started.wait, 1)
        await stream.aclose()
        release.set()
        deadline = time.monotonic() + 1
        while not close_threads and time.monotonic() < deadline:
            await asyncio.sleep(0.01)

    main_thread = threading.get_ident()
    asyncio.run(stop_after_one())
    assert worker_threads == close_threads
    assert worker_threads != [main_thread]
    assert advances == [1, 2]


def test_cancelled_call_and_parallel_calls_have_separate_sinks() -> None:
    cancelled_sink = _Sink()
    signal = CancellationSignal()
    signal.cancel()
    cancelled = asyncio.run(
        _widget_events(
            offline_surface_generator(),
            _widget_request("req_cancelled_1"),
            cancellation=signal,
            diagnostic_sink=cancelled_sink,
        )
    )
    assert [event["event"] for event in cancelled] == ["started", "cancelled"]
    assert [(item.stage, item.outcome) for item in cancelled_sink.checkpoints] == [
        ("widget.run", "cancelled")
    ]

    def factory(
        request: GenerateRequest,
        settings: InferenceSettings,
        **kwargs: Any,
    ) -> Any:
        kwargs["diagnostic_emit"](
            stage="probe", outcome="success", raw_text=request.request_id
        )
        return create_widget_artifact_result(request, settings, run_id=kwargs["run_id"])

    generator = CommercialSurfaceGenerator(artifact_factory=factory)
    first_sink, second_sink = _Sink(), _Sink()

    async def collect_both() -> None:
        await asyncio.gather(
            _widget_events(
                generator,
                _widget_request("req_parallel_1"),
                diagnostic_sink=first_sink,
            ),
            _widget_events(
                generator,
                _widget_request("req_parallel_2"),
                diagnostic_sink=second_sink,
            ),
        )

    asyncio.run(collect_both())
    assert [item.raw_text for item in first_sink.checkpoints] == ["req_parallel_1"]
    assert [item.raw_text for item in second_sink.checkpoints] == ["req_parallel_2"]


def test_report_success_keeps_lpml_timings_internal_run_and_embedded_widget_checks() -> None:
    sink = _Sink()

    async def collect() -> list[str]:
        return [
            event.event
            async for event in offline_report_generator().generate_with_diagnostics(
                _report_request(),
                run_id="run.report.diagnostic",
                diagnostic_sink=sink,
            )
        ]

    events = asyncio.run(collect())
    assert events[-2:] == ["surface", "completed"]
    compiled = next(item for item in sink.checkpoints if item.stage == "report.body_compile")
    result = next(item for item in sink.checkpoints if item.stage == "report.result")
    assert compiled.lpml and compiled.validation and compiled.qa and compiled.publish_policy
    assert result.lpml and result.timings_ms and result.auxiliary_run_id


def test_report_stream_cancel_keeps_every_piece_received_by_run_calls(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    signal = CancellationSignal()
    text, _note = offline_answer(_report_request().report_request())
    sent: list[str] = []

    class Client:
        def generate_text(self, *_args: str) -> ProviderTextResult:
            raise AssertionError("a cancelled stream must not send a repair")

        def stream_text(self, *_args: str) -> Iterator[str | ProviderRunResult]:
            for start in range(0, len(text), 48):
                piece = text[start : start + 48]
                sent.append(piece)
                yield piece
                time.sleep(0.02)
            yield ProviderRunResult(
                usage=UsageRecord(provider="gemini", model="test", output_tokens=10)
            )

    monkeypatch.setattr(report_module, "build_surface_authoring_client", lambda _settings: Client())
    settings = InferenceSettings.model_construct().model_copy(
        update={
            "base_url": "https://example.invalid/v1",

            "model": "test",
        }
    )
    sink = _Sink()
    generator = ReportGenerator(settings)

    async def collect() -> list[str]:
        events: list[str] = []
        async for event in generator.generate_with_diagnostics(
            _report_request(),
            cancellation=signal,
            stream_sections=True,
            diagnostic_sink=sink,
        ):
            events.append(event.event)
            if event.stage == "streaming":
                signal.cancel()
        return events

    events = asyncio.run(collect())
    cancelled = [
        item
        for item in sink.checkpoints
        if item.stage == "report.authoring" and item.outcome == "cancelled"
    ]
    assert events[-1] == "cancelled"
    assert cancelled[-1].raw_text == "".join(sent)


def test_report_cancel_before_repair_records_only_the_cancelled_repair(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    signal = CancellationSignal()

    class Client:
        calls = 0

        def generate_text(self, *_args: str) -> ProviderTextResult:
            self.calls += 1
            signal.cancel()
            return ProviderTextResult(
                text="not lpml",
                run=ProviderRunResult(raw_text="not lpml"),
            )

    client = Client()
    monkeypatch.setattr(
        report_module, "build_surface_authoring_client", lambda _settings: client
    )
    settings = InferenceSettings.model_construct().model_copy(
        update={"base_url": "https://example.invalid/v1",  "model": "test"}
    )
    sink = _Sink()
    events = asyncio.run(
        _report_events(
            ReportGenerator(settings),
            cancellation=signal,
            diagnostic_sink=sink,
        )
    )

    authoring = [
        (item.attempt, item.outcome, item.raw_text)
        for item in sink.checkpoints
        if item.stage == "report.authoring"
    ]
    assert [event["event"] for event in events][-1] == "cancelled"
    assert client.calls == 1
    assert authoring == [
        (1, "started", None),
        (1, "failed", "not lpml"),
        (2, "started", None),
        (2, "cancelled", None),
    ]


def test_report_provider_failure_is_not_recorded_twice(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class Client:
        calls = 0

        def generate_text(self, *_args: str) -> ProviderTextResult:
            self.calls += 1
            if self.calls == 1:
                return ProviderTextResult(
                    text="not lpml",
                    run=ProviderRunResult(raw_text="not lpml"),
                )
            raise TimeoutError("repair provider stopped")

    client = Client()
    monkeypatch.setattr(
        report_module, "build_surface_authoring_client", lambda _settings: client
    )
    settings = InferenceSettings.model_construct().model_copy(
        update={"base_url": "https://example.invalid/v1",  "model": "test"}
    )
    sink = _Sink()
    events = asyncio.run(
        _report_events(ReportGenerator(settings), diagnostic_sink=sink)
    )

    authoring = [
        (item.attempt, item.outcome, item.raw_text)
        for item in sink.checkpoints
        if item.stage == "report.authoring"
    ]
    assert events[-1]["event"] == "failed"
    assert client.calls == 2
    assert authoring == [
        (1, "started", None),
        (1, "failed", "not lpml"),
        (2, "started", None),
        (2, "failed", None),
    ]


def test_report_diagnostics_do_not_add_model_calls(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    answer, _note = offline_answer(_report_request().report_request())

    class Client:
        calls = 0

        def generate_text(self, *_args: str) -> ProviderTextResult:
            self.calls += 1
            return ProviderTextResult(
                text=answer,
                run=ProviderRunResult(
                    raw_text=answer,
                    usage=UsageRecord(provider="gemini", model="test", output_tokens=10),
                ),
            )

    client = Client()
    monkeypatch.setattr(
        report_module, "build_surface_authoring_client", lambda _settings: client
    )
    settings = InferenceSettings.model_construct().model_copy(
        update={"base_url": "https://example.invalid/v1",  "model": "test"}
    )
    usage: list[GenerationUsage] = []
    generator = ReportGenerator(settings, usage_sink=usage.append)

    plain = asyncio.run(_report_events(generator, _report_request("report.calls.plain")))
    enabled = asyncio.run(
        _report_events(
            generator,
            _report_request("report.calls.diagnostics"),
            diagnostic_sink=_Sink(),
        )
    )

    assert plain[-1]["event"] == enabled[-1]["event"] == "completed"
    assert client.calls == 2
    assert [item.model_calls for item in usage] == [1, 1]


def test_custom_factories_without_diagnostic_callback_keep_formal_results() -> None:
    def widget_factory(
        request: GenerateRequest,
        settings: InferenceSettings,
        *,
        run_id: str,
    ) -> Any:
        return create_widget_artifact_result(request, settings, run_id=run_id)

    def report_factory(request: Any, settings: InferenceSettings) -> Any:
        return create_report(request, settings)

    widget_generator = CommercialSurfaceGenerator(artifact_factory=widget_factory)
    report_generator = ReportGenerator(report_factory=report_factory)
    widget_sink, report_sink = _Sink(), _Sink()

    widget_plain = asyncio.run(_widget_events(widget_generator, _widget_request()))
    widget_enabled = asyncio.run(
        _widget_events(
            widget_generator,
            _widget_request(),
            diagnostic_sink=widget_sink,
        )
    )
    report_plain = asyncio.run(_report_events(report_generator))
    report_enabled = asyncio.run(
        _report_events(report_generator, diagnostic_sink=report_sink)
    )

    assert widget_generator.diagnostics_supported is False
    assert report_generator.diagnostics_supported is False
    assert widget_enabled == widget_plain
    assert report_enabled == report_plain
    assert widget_sink.checkpoints == report_sink.checkpoints == []
