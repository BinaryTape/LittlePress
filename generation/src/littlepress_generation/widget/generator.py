"""Small module boundary around the private generation workflow."""

from __future__ import annotations

import asyncio
import logging
import threading
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from dataclasses import dataclass
from threading import Event
from typing import Any, TypeVar, cast
from uuid import uuid4

from littlepress_foundation.contracts import (
    CONTRACT_VERSION,
    GenerateRequest,
    GenerationError,
    GenerationEvent,
    SurfaceArtifact,
)
from littlepress_generation.config import (
    InferenceSettings,
    configured_max_output_tokens,
    configured_model,
)
from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.providers.errors import ProviderError, billed_usage
from littlepress_generation.providers.registry import build_surface_authoring_client
from littlepress_generation.providers.run_calls import CallObserver, CallRefused, RunCalls, RunCancelled
from littlepress_generation.pricing import estimate_cost_usd
from littlepress_generation.widget.compiler import UnexpectedCompileError
from littlepress_generation.widget.knowledge import (
    WidgetKnowledge,
    WidgetKnowledgeError,
    widget_material_from_knowledge,
)

from ..core.failure_log import failure_trace
from ..core.diagnostics import DiagnosticSink, diagnostic_emitter, supports_diagnostic_emit
from littlepress_generation.widget.foundation_adapter import (
    WidgetArtifactResult,
    create_widget_artifact_result,
    stream_widget_artifact_results,
)

from ..core.failures import provider_failure

#: The partner contract's words for a request with neither ``answer`` nor ``data``.
MISSING_MATERIAL_MESSAGE = "answer or data must contain material"

T = TypeVar("T")
_log = logging.getLogger("littlepress_generation.core.generator")

#: Receives the request a question-only widget is built from and where its material came from
#: (``model_knowledge`` or ``sample_data``), once the model has supplied it and before the
#: widget is built (Cloud stores both on the run).
MaterialSink = Callable[[GenerateRequest, str], Awaitable[None]]
#: The ``progress`` stage that says where a question-only widget's material came from:
#: ``model_knowledge``, or ``sample_data`` (made-up figures). The Playground reads it to show its
#: note; a partner request carries material, so it never sees this stage.
MATERIAL_STAGES = {"model_knowledge": "model_knowledge", "sample_data": "sample_data"}
_MATERIAL_DETAIL = {
    "model_knowledge": "Answered from the model's own knowledge; it may not be up to date.",
    "sample_data": "The model supplied illustrative sample data; it is not real data.",
}


@dataclass(frozen=True, slots=True)
class GenerationUsage:
    request_id: str
    run_id: str
    provider: str
    model: str
    input_tokens: int
    output_tokens: int
    estimated_cost_usd: float
    #: The part of ``output_tokens`` the model spent thinking; None when the provider sent
    #: no count. Last and defaulted so positional callers keep working.
    reasoning_tokens: int | None = None
    #: Model calls the run sent, retries and failed calls included; 0 offline. None when
    #: not known: a Widget run that failed (it moves to the run-level call record later).
    model_calls: int | None = None


UsageSink = Callable[[GenerationUsage], None]


@dataclass(frozen=True, slots=True)
class WidgetProjectionMetadata:
    """Private server storage metadata, never part of an artifact or event."""
    request_id: str
    run_id: str
    plan: dict[str, Any]


ProjectionSink = Callable[[WidgetProjectionMetadata], None]


class CancellationSignal:
    """Thread-safe cooperative cancellation shared with Cloud job control."""

    def __init__(self) -> None:
        self._event = Event()

    @property
    def cancelled(self) -> bool:
        return self._event.is_set()

    def cancel(self) -> None:
        self._event.set()


class CommercialSurfaceGenerator:
    """Generate validated Foundation events without exposing private workflow types."""

    def __init__(
        self,
        settings: InferenceSettings | None = None,
        *,
        usage_sink: UsageSink | None = None,
        projection_sink: ProjectionSink | None = None,
        artifact_factory: Callable[..., WidgetArtifactResult] = create_widget_artifact_result,
        stream_factory: Callable[..., Iterator[SurfaceArtifact | WidgetArtifactResult]] = (
            stream_widget_artifact_results
        ),
        call_observer: Callable[[str], CallObserver | None] | None = None,
    ) -> None:
        self._settings = settings or InferenceSettings.model_construct()
        self._usage_sink = usage_sink
        #: Given a run id, the observer that sees each model call of that run.
        self._call_observer = call_observer
        self._projection_sink = projection_sink
        self._artifact_factory = artifact_factory
        self._stream_factory = stream_factory
        self._artifact_control_supported = artifact_factory is create_widget_artifact_result
        self._stream_control_supported = stream_factory is stream_widget_artifact_results
        self._artifact_diagnostics_supported = supports_diagnostic_emit(artifact_factory)
        self._stream_diagnostics_supported = supports_diagnostic_emit(stream_factory)

    @property
    def diagnostics_supported(self) -> bool:
        """Whether every generation mode can forward private diagnostics.

        A custom factory may predate the optional callback. ``False`` lets Cloud mark
        collection incomplete; the selected mode still runs normally either way.
        """

        return self._artifact_diagnostics_supported and self._stream_diagnostics_supported

    def _record_usage(
        self,
        request: GenerateRequest,
        run_id: str,
        usage: UsageRecord,
        model_calls: int | None = None,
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
                estimated_cost_usd=usage.estimated_cost_usd,
                reasoning_tokens=usage.reasoning_tokens,
                model_calls=model_calls,
            )
        )

    def _record_billed_usage(
        self,
        request: GenerateRequest,
        run_id: str,
        error: BaseException,
        calls: RunCalls | None = None,
    ) -> None:
        """A failed run still records the model calls billed before it failed.

        The run's call record knows every call sent, failed ones and retries included, so it
        is used whenever the run had one; ``model_calls`` is then known too. Without it (a
        custom factory), the Widget workflow's total on the error (``billed_usage``) is the
        fallback: every call that completed plus the failed one when the provider reported
        its usage.
        """
        if calls is not None and calls.model_calls:
            self._record_usage(request, run_id, calls.usage(), calls.model_calls)
            return
        usage = billed_usage(error)
        if usage is not None:
            # How many calls a failed Widget run sent is not known yet, except offline: none.
            offline = usage.provider == "deterministic"
            self._record_usage(request, run_id, usage, 0 if offline else None)

    def _widget_calls(self, signal: CancellationSignal, run_id: str) -> RunCalls | None:
        """Wrap one live Widget run so cancellation (and the observer) reach every model call."""

        if self._settings.provider == "deterministic":
            return None
        return RunCalls(
            build_surface_authoring_client(self._settings),
            provider=self._settings.provider,
            model=configured_model(self._settings) or self._settings.provider,
            cancellation=signal,
            observer=self._call_observer(run_id) if self._call_observer is not None else None,
            max_output_tokens=configured_max_output_tokens(self._settings),
        )

    def _record_widget_calls(
        self,
        request: GenerateRequest,
        run_id: str,
        calls: RunCalls | None,
    ) -> None:
        if calls is None:
            return
        self._record_usage(request, run_id, calls.usage(), calls.model_calls)

    def generate(
        self,
        request: GenerateRequest,
        *,
        run_id: str | None = None,
        cancellation: CancellationSignal | None = None,
        stream_sections: bool = False,
        on_material: MaterialSink | None = None,
    ) -> AsyncIterator[GenerationEvent]:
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
        request: GenerateRequest,
        *,
        run_id: str | None = None,
        cancellation: CancellationSignal | None = None,
        stream_sections: bool = False,
        diagnostic_sink: DiagnosticSink | None = None,
        on_material: MaterialSink | None = None,
    ) -> AsyncIterator[GenerationEvent]:
        """Emit Foundation events for one request.

        With ``stream_sections`` every completed section arrives early as a ``progress`` event
        (stage ``streaming``) carrying a partial artifact; the validated result still ends the
        run with the usual ``surface`` and ``completed`` events.

        A request with only a question (the Playground path; Cloud refuses it on the partner
        API) is answered from the model's own knowledge first, the run's ``knowledge`` call
        (``widget/knowledge.py``), and the widget is built from that answer.
        A ``progress`` event with stage ``model_knowledge`` or ``sample_data`` then says where
        the material came from, and ``on_material`` receives the request with it and that
        source, unless the run was cancelled meanwhile. The offline engine has no model to answer from, so it
        fails such a request as ``missing_material``.
        """
        effective_run_id = run_id or f"run.{uuid4().hex}"
        signal = cancellation or CancellationSignal()
        emit_diagnostic = diagnostic_emitter(diagnostic_sink)
        yield _event(request, effective_run_id, 0, "started", "accepted")
        if signal.cancelled:
            if emit_diagnostic is not None:
                emit_diagnostic(
                    stage="widget.run",
                    outcome="cancelled",
                    error_code="cancelled",
                )
            yield _event(request, effective_run_id, 1, "cancelled", "cancelled")
            return

        yield _event(request, effective_run_id, 1, "progress", "authoring")
        sequence = 1
        result: WidgetArtifactResult | None = None
        calls: RunCalls | None = None
        knowledge: WidgetKnowledge | None = None
        built_from = request
        try:
            if request.question_only():
                calls = self._widget_calls(signal, effective_run_id)
                if calls is None:
                    if emit_diagnostic is not None:
                        emit_diagnostic(stage="widget.run", outcome="failed", error_code="missing_material")
                    yield _failed(
                        request,
                        effective_run_id,
                        sequence + 1,
                        "validation",
                        MISSING_MATERIAL_MESSAGE,
                        False,
                        [{"code": "missing_material", "path": "", "message": MISSING_MATERIAL_MESSAGE}],
                    )
                    return
                calls.name_next_call("knowledge")
                knowledge = await asyncio.to_thread(
                    widget_material_from_knowledge, request, calls, diagnostic_emit=emit_diagnostic
                )
                built_from = knowledge.request
                if signal.cancelled:
                    raise RunCancelled("The run was cancelled after the model answered the question.")
                sequence += 1
                yield _event(
                    request,
                    effective_run_id,
                    sequence,
                    "progress",
                    MATERIAL_STAGES[knowledge.source],
                    detail=_MATERIAL_DETAIL[knowledge.source],
                )
                if on_material is not None:
                    await on_material(built_from, knowledge.source)
            if stream_sections:
                stream_arguments: dict[str, object] = {"run_id": effective_run_id}
                if self._stream_control_supported:
                    if calls is None:
                        calls = self._widget_calls(signal, effective_run_id)
                    stream_arguments["cancellation"] = signal
                    if calls is not None:
                        stream_arguments["client"] = calls
                if emit_diagnostic is not None and self._stream_diagnostics_supported:
                    stream_arguments["diagnostic_emit"] = emit_diagnostic
                async for item in _iterate_in_thread(
                    lambda: self._stream_factory(built_from, self._settings, **stream_arguments)
                ):
                    if isinstance(item, WidgetArtifactResult):
                        result = item
                        break
                    if signal.cancelled:
                        # A partial may already be queued when the event loop receives the
                        # cancel request. Do not expose anything after that point while the
                        # worker closes its stream.
                        continue
                    sequence += 1
                    yield _event(
                        request,
                        effective_run_id,
                        sequence,
                        "progress",
                        "streaming",
                        artifact=item,
                        detail=(
                            f"Showing the first {item.revision} completed sections "
                            "while the model keeps writing."
                        ),
                    )
            else:
                artifact_arguments: dict[str, object] = {"run_id": effective_run_id}
                if self._artifact_control_supported:
                    if calls is None:
                        calls = self._widget_calls(signal, effective_run_id)
                    artifact_arguments["cancellation"] = signal
                    if calls is not None:
                        artifact_arguments["client"] = calls
                if emit_diagnostic is not None and self._artifact_diagnostics_supported:
                    artifact_arguments["diagnostic_emit"] = emit_diagnostic
                result = await asyncio.to_thread(
                    self._artifact_factory,
                    built_from,
                    self._settings,
                    **artifact_arguments,
                )
        except asyncio.CancelledError:
            signal.cancel()
            if emit_diagnostic is not None:
                emit_diagnostic(
                    stage="widget.run",
                    outcome="cancelled",
                    error_code="cancelled",
                )
            raise
        except RunCancelled:
            self._record_widget_calls(request, effective_run_id, calls)
            if emit_diagnostic is not None:
                emit_diagnostic(
                    stage="widget.run",
                    outcome="cancelled",
                    error_code="cancelled",
                )
            stage = "cancelled_after_provider" if calls and calls.model_calls else "cancelled"
            yield _event(request, effective_run_id, sequence + 1, "cancelled", stage)
            return
        except CallRefused as exc:
            # The allowance cannot cover the next call: nothing more was sent.
            self._record_billed_usage(request, effective_run_id, exc, calls)
            if emit_diagnostic is not None:
                emit_diagnostic(stage="widget.run", outcome="failed", error_code=exc.code)
            yield _failed(
                request,
                effective_run_id,
                sequence + 1,
                exc.family,
                str(exc),
                False,
                [{"code": exc.code, "path": "", "message": str(exc)}],
            )
            return
        except ProviderError as exc:
            # Before ValueError: a truncated answer is both, and it is the provider's limit.
            self._record_billed_usage(request, effective_run_id, exc, calls)
            if emit_diagnostic is not None:
                emit_diagnostic(
                    stage="widget.run",
                    outcome="failed",
                    error_code="provider_error",
                )
            yield _failed_with(
                request, effective_run_id, sequence + 1, provider_failure(exc, run_id=effective_run_id)
            )
            return
        except WidgetKnowledgeError as exc:
            # The model's answer to a question asked alone could not be used; nothing was built.
            self._record_billed_usage(request, effective_run_id, exc, calls)
            if emit_diagnostic is not None:
                emit_diagnostic(stage="widget.run", outcome="failed", error_code="validation_error")
            yield _failed(
                request,
                effective_run_id,
                sequence + 1,
                "validation",
                "The model's answer to the question could not be used to build a widget.",
                False,
            )
            return
        except ValueError as exc:
            self._record_billed_usage(request, effective_run_id, exc, calls)
            if emit_diagnostic is not None:
                emit_diagnostic(
                    stage="widget.run",
                    outcome="failed",
                    error_code="validation_error",
                )
            yield _failed(
                request,
                effective_run_id,
                sequence + 1,
                "validation",
                str(exc),
                False,
                _compile_details(exc),
            )
            return
        except UnexpectedCompileError as exc:
            # A compiler bug: the same request fails the same way, and the cause may quote
            # request material, so it goes to the server log only.
            self._record_billed_usage(request, effective_run_id, exc, calls)
            if emit_diagnostic is not None:
                emit_diagnostic(
                    stage="widget.run",
                    outcome="failed",
                    error_code="internal_error",
                )
            _log.error("Widget compile failed unexpectedly (run_id=%s) trace=%s", effective_run_id, failure_trace(exc))
            yield _failed(request, effective_run_id, sequence + 1, "internal",
                          "The surface could not be compiled because of an internal error.", False)
            return
        except Exception as exc:
            self._record_billed_usage(request, effective_run_id, exc, calls)
            if emit_diagnostic is not None:
                emit_diagnostic(
                    stage="widget.run",
                    outcome="failed",
                    error_code="generation_error",
                )
            yield _failed_with(
                request, effective_run_id, sequence + 1, provider_failure(exc, run_id=effective_run_id)
            )
            return
        if result is None:
            if signal.cancelled:
                if emit_diagnostic is not None:
                    emit_diagnostic(
                        stage="widget.run",
                        outcome="cancelled",
                        error_code="cancelled",
                    )
                yield _event(request, effective_run_id, sequence + 1, "cancelled", "cancelled")
                return
            if emit_diagnostic is not None:
                emit_diagnostic(
                    stage="widget.run",
                    outcome="failed",
                    error_code="provider_error",
                )
            yield _failed(
                request,
                effective_run_id,
                sequence + 1,
                "provider",
                "Generation ended without a complete surface.",
                True,
            )
            return

        # The knowledge call that supplied a question-only request's material is the run's too.
        extra = knowledge.usage if knowledge is not None else None
        usage = GenerationUsage(
            request_id=request.request_id,
            run_id=effective_run_id,
            provider=result.provider,
            model=result.model,
            input_tokens=result.input_tokens + (extra.input_tokens if extra else 0),
            output_tokens=result.output_tokens + (extra.output_tokens if extra else 0),
            estimated_cost_usd=result.estimated_cost_usd + (_knowledge_cost(extra, result.model) if extra else 0.0),
            reasoning_tokens=_add_optional(result.reasoning_tokens, extra.reasoning_tokens if extra else None),
            model_calls=(
                result.model_calls + 1
                if extra is not None and result.model_calls is not None
                else result.model_calls
            ),
        )
        if self._usage_sink is not None:
            self._usage_sink(usage)

        if signal.cancelled:
            if emit_diagnostic is not None:
                emit_diagnostic(
                    stage="widget.run",
                    outcome="cancelled",
                    error_code="cancelled",
                )
            yield _event(
                request, effective_run_id, sequence + 1, "cancelled", "cancelled_after_provider"
            )
            return
        if self._projection_sink is not None and result.projection_plan is not None:
            self._projection_sink(WidgetProjectionMetadata(
                request.request_id, effective_run_id, result.projection_plan))
        yield _event(
            request,
            effective_run_id,
            sequence + 1,
            "surface",
            "validated",
            artifact=result.artifact,
        )
        yield _event(
            request,
            effective_run_id,
            sequence + 2,
            "completed",
            "completed",
            artifact=result.artifact,
        )

    def generate_with_diagnostics(
        self,
        request: GenerateRequest,
        *,
        diagnostic_sink: DiagnosticSink,
        run_id: str | None = None,
        cancellation: CancellationSignal | None = None,
        stream_sections: bool = False,
        on_material: MaterialSink | None = None,
    ) -> AsyncIterator[GenerationEvent]:
        """Generate normally while copying private checkpoints to ``diagnostic_sink``."""

        return self._generate(
            request,
            run_id=run_id,
            cancellation=cancellation,
            stream_sections=stream_sections,
            diagnostic_sink=diagnostic_sink,
            on_material=on_material,
        )


def _knowledge_cost(usage: UsageRecord, model: str) -> float:
    """The provider's own estimate, or pricing.py's when the provider left it at 0."""
    if usage.estimated_cost_usd:
        return usage.estimated_cost_usd
    return estimate_cost_usd(
        usage.model if usage.model not in {"", "stub"} else model,
        input_tokens=usage.input_tokens,
        output_tokens=usage.output_tokens,
        cached_input_tokens=usage.cached_input_tokens,
        cache_write_input_tokens=usage.cache_write_input_tokens,
    )


def _add_optional(left: int | None, right: int | None) -> int | None:
    return None if left is None and right is None else (left or 0) + (right or 0)


async def _iterate_in_thread(factory: Callable[[], Iterator[T]]) -> AsyncIterator[T]:
    """Run a blocking iterator in a worker thread and yield its items on the event loop."""
    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[object] = asyncio.Queue()
    done = object()
    stop = threading.Event()

    def publish(value: object) -> None:
        try:
            loop.call_soon_threadsafe(queue.put_nowait, value)
        except RuntimeError:
            # The event loop may already be gone during interpreter or task shutdown.
            return

    def worker() -> None:
        iterator: Iterator[T] | None = None
        try:
            iterator = iter(factory())
            while not stop.is_set():
                try:
                    item = next(iterator)
                except StopIteration:
                    return
                if stop.is_set():
                    return
                publish(item)
        except BaseException as exc:  # noqa: BLE001 - re-raised on the event loop below
            publish(exc)
        finally:
            try:
                if iterator is not None:
                    close = getattr(iterator, "close", None)
                    if callable(close):
                        close()
            except BaseException as exc:  # noqa: BLE001 - iterator cleanup failed
                publish(exc)
            finally:
                publish(done)

    threading.Thread(target=worker, daemon=True).start()
    try:
        while True:
            item = await queue.get()
            if item is done:
                return
            if isinstance(item, BaseException):
                raise item
            yield cast(T, item)
    finally:
        # The worker owns and closes the synchronous iterator. Calling ``close`` from the
        # event-loop thread while the iterator is running would be unsafe.
        stop.set()


def _event(
    request: GenerateRequest,
    run_id: str,
    sequence: int,
    event: str,
    stage: str,
    *,
    artifact: SurfaceArtifact | None = None,
    detail: str | None = None,
) -> GenerationEvent:
    return GenerationEvent.model_validate(
        {
            "contract_version": CONTRACT_VERSION,
            "event": event,
            "request_id": request.request_id,
            "run_id": run_id,
            "sequence": sequence,
            "stage": stage,
            "detail": detail,
            "artifact": artifact,
        }
    )


def _compile_details(exc: BaseException) -> list[dict[str, str]]:
    """Keep the compiler's own verdict instead of flattening it into a sentence.

    A refusal already knows which rule fired and which path it was judging; turning that
    into `str(exc)` throws away the only part a host could act on. The codes are the ones
    the Foundation compiler uses, so a Lite integration and a Cloud one read the same
    vocabulary. Anything without that structure yields nothing rather than an exception
    name, which would leak an implementation detail and help no one.
    """
    if not getattr(exc, "code", None) and exc.__cause__ is not None:
        exc = exc.__cause__  # The repair wrapper must not erase the compiler verdict.
    code = getattr(exc, "code", None)
    if not isinstance(code, str) or not code:
        return []
    path = getattr(exc, "path", "")
    return [
        {
            "code": code,
            "path": path if isinstance(path, str) else "",
            "message": str(exc)[:500] or code,
        }
    ]


def _failed(
    request: GenerateRequest,
    run_id: str,
    sequence: int,
    code: str,
    message: str,
    retryable: bool,
    details: list[dict[str, str]] | None = None,
) -> GenerationEvent:
    error = GenerationError.model_validate(
        {
            "code": code,
            "message": message[:500] or code,
            "retryable": retryable,
            "details": details or [],
        }
    )
    return _failed_with(request, run_id, sequence, error)


def _failed_with(
    request: GenerateRequest, run_id: str, sequence: int, error: GenerationError
) -> GenerationEvent:
    return GenerationEvent(
        contract_version=CONTRACT_VERSION,
        event="failed",
        request_id=request.request_id,
        run_id=run_id,
        sequence=sequence,
        stage="failed",
        error=error,
    )


def offline_surface_generator(*, usage_sink: UsageSink | None = None,
                              projection_sink: ProjectionSink | None = None) -> CommercialSurfaceGenerator:
    """Build a generator that never calls a model provider.

    Partners need to exercise the whole request, event and artifact contract in their own
    tests and CI without paying for tokens, and Cloud needs to offer that as `engine=offline`
    without reaching for inference settings it does not own. The workflow is deterministic,
    so the surface is real and compiled, and the reported usage is zero.
    """
    return CommercialSurfaceGenerator(
        InferenceSettings.model_construct(),
        usage_sink=usage_sink,
        projection_sink=projection_sink,
    )


__all__ = [
    "CancellationSignal",
    "CommercialSurfaceGenerator",
    "GenerationUsage",
    "ProjectionSink",
    "WidgetProjectionMetadata",
    "UsageSink",
    "offline_surface_generator",
]
