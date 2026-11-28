"""Flow Report behind the same run shell as the Widget generator (`generation.report-generator`).

Cloud serves Report from this module only: it cannot import the private workflow, and the
Playground facade is registered for debugging, not for a partner endpoint. What goes in is
the partner's request body, a ``ReportRequest`` plus the run shell and optional model
selection; what comes out is a stream of ``ReportGenerationEvent``. Its shell
(``contract_version``, ``event``, ``request_id``, ``run_id``, ``sequence``, ``stage``,
``detail``, ``error``) is the Foundation ``GenerationEvent`` shell field for field; the
payload is ``report``, ``answer`` and ``sections_written`` instead of ``artifact``
(partner API v1, section 5.5).

Report has its own types, so they live here rather than in Foundation's base
contracts. The prompt, the repair, raw model output and stage timings stay private.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from typing import Any, ClassVar, Literal
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, model_validator

from littlepress_foundation.contracts import CONTRACT_VERSION, GenerationError, GenerationEvent
from littlepress_generation.config import (
    InferenceSettings,
    configured_max_output_tokens,
    configured_model,
)
from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.providers.errors import billed_usage
from littlepress_generation.providers.registry import build_surface_authoring_client
from littlepress_generation.providers.run_calls import CallObserver, CallRefused, RunCalls, RunCancelled
from littlepress_generation.report.document import ReportDocument
from littlepress_generation.report.knowledge import answer_from_knowledge
from littlepress_generation.report.models import (
    MISSING_MATERIAL_MESSAGE,
    ReportOutput,
    ReportRequest,
)
from littlepress_generation.report.streaming import ReportPartial, stream_report
from littlepress_generation.report.workflow import (
    ReportGenerationError,
    create_report,
    report_settings,
)

from ..core.failures import logger, provider_failure
from ..core.diagnostics import DiagnosticSink, diagnostic_emitter, supports_diagnostic_emit
from ..widget.generator import CancellationSignal, GenerationUsage, UsageSink, _iterate_in_thread

# The run shell's ids follow Foundation's pattern; read it from the public model so the two
# can never drift.
_ID_PATTERN: str = GenerationEvent.model_json_schema()["properties"]["request_id"]["pattern"]

ReportEventKind = Literal["started", "progress", "surface", "completed", "failed", "cancelled"]


class ReportGenerationRequest(ReportRequest):
    """The body of ``POST /v1/report-generations`` with run shell and model selection.

    ``request_id`` names one attempt, as in a Widget ``GenerateRequest``: the Host's
    client also sends it as the ``Idempotency-Key``.

    A request with only a question parses here, so the route that receives it decides:
    Cloud refuses it as ``missing_material`` on the partner API, and lets one through only
    on the Playground path, where ``ReportGenerator`` asks the model for the material first
    (``workflows/report_surface/knowledge.py``) and hands ``with_material()`` to its
    ``on_material`` sink. ``report_request()`` keeps the rule.
    """

    material_required: ClassVar[bool] = False

    contract_version: Literal["1.0"] = Field(description='Always "1.0".')
    request_id: str = Field(
        pattern=_ID_PATTERN,
        description="A unique id for this attempt, carried by every event and the result.",
    )
    model: str | None = Field(
        default=None,
        description="A model id returned by the deployment's authenticated model list.",
    )

    def with_material(self, material: ReportRequest) -> "ReportGenerationRequest":
        """This request with the ``answer``, ``data`` and ``sources`` of ``material``: the
        request a report asked with a question alone was really written from. The run shell
        and an omitted ``model`` stay as they are."""
        payload = self.model_dump(mode="json")
        if "model" not in self.model_fields_set:
            payload.pop("model")
        payload.update(material.model_dump(mode="json", include={"answer", "data", "sources"}))
        return ReportGenerationRequest.model_validate(payload)

    def report_request(self) -> ReportRequest:
        """The request without its run shell, as the workflow takes it. A request with only a
        question raises ``ValidationError`` (``missing_material``)."""
        return ReportRequest.model_validate(
            self.model_dump(
                mode="json", exclude={"contract_version", "request_id", "model"}
            )
        )


class ReportGenerationEvent(BaseModel):
    """One event of a Report run. The shell matches Foundation's ``GenerationEvent``.

    - ``progress`` with stage ``streaming`` carries a partial ``report`` (the sections
      written so far and every issue written so far), the provisional ``answer`` and
      ``sections_written``. It is never the result; replace the previous partial whole.
    - ``surface`` and ``completed`` carry the checked ``report`` and its ``answer``.
    - ``failed`` carries ``error`` for technical failures.
    """

    # Like Foundation's response models: a newer server may add fields, so an unknown one
    # is ignored rather than refused.
    model_config = ConfigDict(extra="ignore")

    contract_version: Literal["1.0"]
    event: ReportEventKind
    request_id: str = Field(pattern=_ID_PATTERN)
    run_id: str = Field(pattern=_ID_PATTERN)
    sequence: int = Field(ge=0)
    stage: str = Field(min_length=1, max_length=80)
    detail: str | None = Field(default=None, max_length=500)
    error: GenerationError | None = None
    report: ReportDocument | None = None
    answer: str | None = Field(
        default=None,
        description=(
            "A paragraph for a chat bubble, read from the report's first section. Provisional "
            "in a `progress` event; the one in `surface` and `completed` counts."
        ),
    )
    sections_written: int | None = Field(
        default=None,
        ge=0,
        description="How many sections `report` holds. How many will follow is not known.",
    )

    @model_validator(mode="after")
    def validate_event_payload(self) -> "ReportGenerationEvent":
        if self.event in {"surface", "completed"} and (self.report is None or self.answer is None):
            raise ValueError(f"{self.event} events require a report and its answer")
        if self.event == "failed" and self.error is None:
            raise ValueError("failed events require an error")
        if self.event != "failed" and self.error is not None:
            raise ValueError("only failed events may carry an error")
        return self


ReportFactory = Callable[..., ReportOutput]
#: Receives the request a question-only report is written from, once the model has supplied
#: its material and before the report is written (Cloud stores it on the run).
MaterialSink = Callable[[ReportGenerationRequest], Awaitable[None]]
ReportStreamFactory = Callable[..., Iterator[ReportPartial | ReportOutput]]


class ReportGenerator:
    """Write one report and report it as run-shell events.

    The same lifecycle as ``CommercialSurfaceGenerator``: ``started``, ``progress``
    (``authoring``), then either partial reports and the result, or a ``failed`` or
    ``cancelled`` event.

    Every model call goes through a ``RunCalls`` (the run-level call record): once the
    run is cancelled no further call is sent and a stream being read is closed; a passing
    429 or 502-504 is retried once; and the run records every call it paid for, with
    ``model_calls``, whether it succeeds, fails or is cancelled. A plain call already sent
    runs to its end and is billed. A failed call becomes the partner error of
    ``provider_failure``.

    A request with only a question is answered from the model's own knowledge first (the
    run's ``knowledge`` call), and the report is written from that answer. ``on_material``
    then receives ``request.with_material(...)``, unless the run was cancelled meanwhile. The
    offline engine has no model to answer from, so it fails such a request as
    ``missing_material``.
    """

    def __init__(
        self,
        settings: InferenceSettings | None = None,
        *,
        usage_sink: UsageSink | None = None,
        report_factory: ReportFactory = create_report,
        stream_factory: ReportStreamFactory = stream_report,
        call_observer: Callable[[str], CallObserver | None] | None = None,
    ) -> None:
        self._settings = settings or InferenceSettings.model_construct()
        self._usage_sink = usage_sink
        #: Given a run id, the observer that sees each model call of that run.
        self._call_observer = call_observer
        self._report_factory = report_factory
        self._stream_factory = stream_factory
        self._report_diagnostics_supported = supports_diagnostic_emit(report_factory)
        self._stream_diagnostics_supported = supports_diagnostic_emit(stream_factory)

    @property
    def diagnostics_supported(self) -> bool:
        """Whether every generation mode can forward private diagnostics.

        Custom factories without the optional callback keep their ordinary behavior;
        Cloud can use this flag to mark their diagnostic collection incomplete.
        """

        return self._report_diagnostics_supported and self._stream_diagnostics_supported

    def _record(
        self,
        request: ReportGenerationRequest,
        run_id: str,
        usage: UsageRecord,
        cost: float,
        model_calls: int,
    ) -> None:
        if self._usage_sink is None:
            return
        self._usage_sink(
            GenerationUsage(
                request_id=request.request_id,
                run_id=run_id,
                provider=usage.provider,
                model=usage.model,
                input_tokens=usage.input_tokens,
                output_tokens=usage.output_tokens,
                estimated_cost_usd=cost or usage.estimated_cost_usd,
                reasoning_tokens=usage.reasoning_tokens,
                model_calls=model_calls,
            )
        )

    def _record_calls(
        self,
        request: ReportGenerationRequest,
        run_id: str,
        calls: RunCalls | None,
        error: BaseException,
    ) -> None:
        """A run that did not finish still records every call it paid for."""
        if calls is not None:
            usage = calls.usage()
            self._record(request, run_id, usage, usage.estimated_cost_usd, calls.model_calls)
            return
        if isinstance(error, ReportGenerationError):
            self._record(request, run_id, error.run.usage, error.run.cost_usd, 0)
            return
        billed = billed_usage(error)
        if billed is not None:
            self._record(request, run_id, billed, 0.0, 0)

    def _calls(self, signal: CancellationSignal, run_id: str) -> RunCalls | None:
        """The run's call record around the provider client; None for the offline engine."""
        settings = report_settings(self._settings)
        if settings.provider == "deterministic":
            return None
        return RunCalls(
            build_surface_authoring_client(settings),
            provider=settings.provider,
            model=configured_model(settings) or settings.provider,
            cancellation=signal,
            observer=self._call_observer(run_id) if self._call_observer is not None else None,
            max_output_tokens=configured_max_output_tokens(settings),
        )

    def generate(
        self,
        request: ReportGenerationRequest,
        *,
        run_id: str | None = None,
        cancellation: CancellationSignal | None = None,
        stream_sections: bool = False,
        on_material: MaterialSink | None = None,
    ) -> AsyncIterator[ReportGenerationEvent]:
        """Emit the ordinary generation stream without collecting private diagnostics."""
        return self._generate(
            request,
            run_id=run_id,
            cancellation=cancellation,
            stream_sections=stream_sections,
            on_material=on_material,
        )

    async def _generate(
        self,
        request: ReportGenerationRequest,
        *,
        run_id: str | None = None,
        cancellation: CancellationSignal | None = None,
        stream_sections: bool = False,
        diagnostic_sink: DiagnosticSink | None = None,
        on_material: MaterialSink | None = None,
    ) -> AsyncIterator[ReportGenerationEvent]:
        """Emit the events of one report.

        With ``stream_sections`` every finished section arrives early as a ``progress``
        event (stage ``streaming``) carrying a partial report; the checked report still ends
        the run with ``surface`` and ``completed``.
        """
        effective_run_id = run_id or f"run.{uuid4().hex}"
        signal = cancellation or CancellationSignal()
        core = None if request.question_only() else request.report_request()
        emit_diagnostic = diagnostic_emitter(diagnostic_sink)

        def event(sequence: int, kind: ReportEventKind, stage: str, **payload: Any) -> ReportGenerationEvent:
            return ReportGenerationEvent.model_validate(
                {
                    "contract_version": CONTRACT_VERSION,
                    "event": kind,
                    "request_id": request.request_id,
                    "run_id": effective_run_id,
                    "sequence": sequence,
                    "stage": stage,
                    **payload,
                }
            )

        def failed(
            sequence: int,
            code: str,
            message: str,
            retryable: bool,
            details: list[dict[str, str]] | None = None,
        ) -> ReportGenerationEvent:
            error = GenerationError.model_validate(
                {
                    "code": code,
                    "message": message[:500] or code,
                    "retryable": retryable,
                    "details": details or [],
                }
            )
            return event(sequence, "failed", "failed", error=error)

        def cancelled(sequence: int, calls: RunCalls | None) -> ReportGenerationEvent:
            sent = calls is not None and calls.model_calls > 0
            return event(sequence, "cancelled", "cancelled_after_provider" if sent else "cancelled")

        yield event(0, "started", "accepted")
        if signal.cancelled:
            if emit_diagnostic is not None:
                emit_diagnostic(
                    stage="report.run",
                    outcome="cancelled",
                    error_code="cancelled",
                )
            yield event(1, "cancelled", "cancelled")
            return
        yield event(1, "progress", "authoring")
        sequence = 1
        result: ReportOutput | None = None
        calls: RunCalls | None = None
        try:
            calls = self._calls(signal, effective_run_id)
            # The offline engine takes no client: without one it makes no call.
            client: dict[str, Any] = {} if calls is None else {"client": calls}
            selected_diagnostics_supported = (
                self._stream_diagnostics_supported
                if stream_sections
                else self._report_diagnostics_supported
            )
            if emit_diagnostic is not None and selected_diagnostics_supported:
                client["diagnostic_emit"] = emit_diagnostic
            if core is None:
                if calls is None:
                    if emit_diagnostic is not None:
                        emit_diagnostic(stage="report.run", outcome="failed", error_code="missing_material")
                    yield failed(
                        sequence + 1,
                        "validation",
                        MISSING_MATERIAL_MESSAGE,
                        False,
                        [{"code": "missing_material", "path": "", "message": MISSING_MATERIAL_MESSAGE}],
                    )
                    return
                calls.name_next_call("knowledge")
                knowledge = await asyncio.to_thread(
                    answer_from_knowledge, request, calls, diagnostic_emit=emit_diagnostic
                )
                core = knowledge.request
                client["knowledge"] = knowledge
                if on_material is not None and not signal.cancelled:
                    await on_material(request.with_material(core))
            if stream_sections:
                async for item in _iterate_in_thread(
                    lambda: self._stream_factory(core, self._settings, **client)
                ):
                    if not isinstance(item, ReportPartial):
                        result = item
                        break
                    if signal.cancelled:
                        # Show no more partials; the call record closes the stream at
                        # its next piece.
                        continue
                    sequence += 1
                    written = item.sections_written
                    yield event(
                        sequence,
                        "progress",
                        "streaming",
                        detail=(
                            f"{written} section{'s' if written != 1 else ''} written; "
                            "not checked as a whole yet."
                        ),
                        report=item.document,
                        answer=item.answer,
                        sections_written=written,
                    )
            else:
                result = await asyncio.to_thread(
                    self._report_factory, core, self._settings, **client
                )
        except asyncio.CancelledError:
            signal.cancel()
            if emit_diagnostic is not None:
                emit_diagnostic(
                    stage="report.run",
                    outcome="cancelled",
                    error_code="cancelled",
                )
            raise
        except CallRefused as exc:
            # The allowance cannot cover the next call: nothing more was sent.
            self._record_calls(request, effective_run_id, calls, exc)
            if emit_diagnostic is not None:
                emit_diagnostic(stage="report.run", outcome="failed", error_code=exc.code)
            yield failed(
                sequence + 1,
                exc.family,
                str(exc),
                False,
                [{"code": exc.code, "path": "", "message": str(exc)}],
            )
            return
        except RunCancelled as exc:
            self._record_calls(request, effective_run_id, calls, exc)
            if emit_diagnostic is not None:
                emit_diagnostic(
                    stage="report.run",
                    outcome="cancelled",
                    error_code="cancelled",
                )
            yield cancelled(sequence + 1, calls)
            return
        except ReportGenerationError as exc:
            self._record_calls(request, effective_run_id, calls, exc)
            if emit_diagnostic is not None:
                emit_diagnostic(
                    stage="report.run",
                    outcome="failed",
                    auxiliary_run_id=exc.run.run_id,
                    check_error=str(exc),
                    error_code="validation_error",
                )
            # The partner reads only the step; the operator needs the check's own words.
            logger.warning("Run %s: the report failed at %s: %s", effective_run_id, exc.stage, exc)
            if exc.run.method == "offline_compile":
                # The offline engine is deterministic: retrying the same input fails the same check.
                yield failed(
                    sequence + 1,
                    "internal",
                    "The offline engine could not write this report. This is a bug in LittlePress.",
                    False,
                )
            elif exc.stage == "knowledge":
                yield failed(
                    sequence + 1,
                    "validation",
                    "The model's answer to the question could not be used to write a report.",
                    False,
                )
            else:
                yield failed(
                    sequence + 1,
                    "validation",
                    f"The model's answer still failed at the {exc.stage} step after one repair.",
                    False,
                )
            return
        except Exception as exc:
            self._record_calls(request, effective_run_id, calls, exc)
            if emit_diagnostic is not None:
                provider_failed = calls is not None and calls.last_error is exc
                emit_diagnostic(
                    stage="report.run",
                    outcome="failed",
                    error_code="provider_error" if provider_failed else "generation_error",
                )
            error = provider_failure(exc, run_id=effective_run_id)
            yield event(sequence + 1, "failed", "failed", error=error)
            return

        if result is None:
            if signal.cancelled:
                if emit_diagnostic is not None:
                    emit_diagnostic(
                        stage="report.run",
                        outcome="cancelled",
                        error_code="cancelled",
                    )
                yield cancelled(sequence + 1, calls)
                return
            if emit_diagnostic is not None:
                emit_diagnostic(
                    stage="report.run",
                    outcome="failed",
                    error_code="provider_error",
                )
            yield failed(sequence + 1, "provider", "Generation ended without a report.", True)
            return

        self._record(
            request,
            effective_run_id,
            result.run.usage,
            result.run.cost_usd,
            0 if calls is None else calls.model_calls,
        )
        # Markup structure fixed without a repair goes to the service log, not the result:
        # partners cannot act on it. Each note is a fixed sentence with a count, never the
        # Host's material or the model's text.
        for note in result.run.warnings:
            logger.warning("Run %s: the report markup was fixed without a repair: %s", effective_run_id, note)
        if signal.cancelled:
            if emit_diagnostic is not None:
                emit_diagnostic(
                    stage="report.run",
                    outcome="cancelled",
                    error_code="cancelled",
                )
            yield cancelled(sequence + 1, calls)
            return
        written = len(result.document.sections)
        payload = {
            "report": result.document,
            "answer": result.answer,
            "sections_written": written,
        }
        yield event(sequence + 1, "surface", "validated", **payload)
        yield event(sequence + 2, "completed", "completed", **payload)

    def generate_with_diagnostics(
        self,
        request: ReportGenerationRequest,
        *,
        diagnostic_sink: DiagnosticSink,
        run_id: str | None = None,
        cancellation: CancellationSignal | None = None,
        stream_sections: bool = False,
        on_material: MaterialSink | None = None,
    ) -> AsyncIterator[ReportGenerationEvent]:
        """Generate normally while copying private checkpoints to ``diagnostic_sink``."""

        return self._generate(
            request,
            run_id=run_id,
            cancellation=cancellation,
            stream_sections=stream_sections,
            diagnostic_sink=diagnostic_sink,
            on_material=on_material,
        )


def offline_report_generator(*, usage_sink: UsageSink | None = None) -> ReportGenerator:
    """A Report generator that never calls a model provider.

    The offline engine writes a real, checked report from the data alone (it lists the
    numbers without interpreting them), so partners can run the whole contract in their own
    tests and CI without paying for tokens. Cloud serves it as ``engine=offline``.
    """
    return ReportGenerator(
        InferenceSettings.model_construct(),
        usage_sink=usage_sink,
    )


__all__ = [
    "ReportDocument",
    "ReportEventKind",
    "ReportGenerationEvent",
    "ReportGenerationRequest",
    "ReportGenerator",
    "offline_report_generator",
]
