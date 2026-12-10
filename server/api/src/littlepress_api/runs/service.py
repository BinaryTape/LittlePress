from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from collections.abc import AsyncIterator, Awaitable, Coroutine
from functools import partial
import logging
from typing import Any, Callable, Literal, Protocol, TypeVar, cast, runtime_checkable
from uuid import uuid4

from littlepress_contracts.contracts import GenerateRequest, GenerationEvent
from littlepress_generation import (
    CancellationSignal,
    DiagnosticSink,
    ReportGenerationEvent,
    ReportGenerationRequest,
    failure_trace,
)

from littlepress_api.platform.metrics import ERROR_CODES, ServerMetrics, clamp
from littlepress_api.runs.store import (
    GenerationRecord, GenerationStore, Principal, Product, RunRequest,
    _finish_before_cancellation,
)
from littlepress_api.runs.diagnostics import DiagnosticCollector, DiagnosticStore


logger = logging.getLogger(__name__)


T = TypeVar("T")
_DIAGNOSTIC_CANCELLATION_POLL_SECONDS = 0.005


async def _wait_for_diagnostic_or_cancellation(
    operation: Callable[[], Coroutine[object, object, T]],
    cancellation: CancellationSignal,
) -> tuple[T | None, bool]:
    """Stop awaiting private storage promptly when the formal run is cancelled."""
    if cancellation.cancelled:
        return None, True
    task: asyncio.Task[T] = asyncio.create_task(operation())
    try:
        while True:
            done, _ = await asyncio.wait(
                {task}, timeout=_DIAGNOSTIC_CANCELLATION_POLL_SECONDS
            )
            if done:
                return await task, False
            if cancellation.cancelled:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
                return None, True
    except asyncio.CancelledError:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        raise


class EngineNotConfigured(Exception):
    """The deployment has no generator for this engine: `live` with no model configured."""

    def __init__(self, engine: str) -> None:
        super().__init__(f"This deployment has no {engine} engine.")


class ModelUnsupportedWithOffline(ValueError):
    """An offline run cannot honor a model choice because it makes no model call."""


class UnknownModelError(ValueError):
    """The requested model does not match the configured model for this product."""


class SurfaceGenerator(Protocol):
    def generate(
        self,
        request: GenerateRequest,
        *,
        run_id: str | None = None,
        cancellation: CancellationSignal | None = None,
        stream_sections: bool = False,
    ) -> AsyncIterator[GenerationEvent]: ...


#: Keeps the request a question-only Report was really written from (generation-core
#: `ReportGenerator`'s `on_material`).
MaterialSink = Callable[[ReportGenerationRequest], Awaitable[None]]
#: The same for a question-only Widget, with where its material came from (generation-core
#: `CommercialSurfaceGenerator`).
WidgetMaterialSink = Callable[[GenerateRequest, str], Awaitable[None]]


class ReportGenerator(Protocol):
    def generate(
        self,
        request: ReportGenerationRequest,
        *,
        run_id: str | None = None,
        cancellation: CancellationSignal | None = None,
        stream_sections: bool = False,
        on_material: MaterialSink | None = None,
    ) -> AsyncIterator[ReportGenerationEvent]: ...


@runtime_checkable
class _DiagnosticSurfaceGenerator(Protocol):
    def generate_with_diagnostics(
        self,
        request: GenerateRequest,
        *,
        diagnostic_sink: DiagnosticSink,
        run_id: str | None = None,
        cancellation: CancellationSignal | None = None,
        stream_sections: bool = False,
    ) -> AsyncIterator[GenerationEvent]: ...


@runtime_checkable
class _DiagnosticReportGenerator(Protocol):
    def generate_with_diagnostics(
        self,
        request: ReportGenerationRequest,
        *,
        diagnostic_sink: DiagnosticSink,
        run_id: str | None = None,
        cancellation: CancellationSignal | None = None,
        stream_sections: bool = False,
        on_material: MaterialSink | None = None,
    ) -> AsyncIterator[ReportGenerationEvent]: ...


class GenerationService:
    def __init__(
        self,
        store: GenerationStore,
        generator: SurfaceGenerator | None,
        offline_generator: SurfaceGenerator | None = None,
        *,
        report_generator: ReportGenerator | None = None,
        offline_report_generator: ReportGenerator | None = None,
        live_model_ids: dict[Product, str | None] | None = None,
        widget_generators: dict[str, SurfaceGenerator] | None = None,
        report_generators: dict[str, ReportGenerator] | None = None,
        diagnostic_store: DiagnosticStore | None = None,
        metrics: ServerMetrics | None = None,
    ) -> None:
        """`offline_generator` serves `engine=offline`, which never calls a paid model.

        Partners need a way to exercise the whole contract in their own tests and CI, so
        the offline engine produces a real compiled surface from a deterministic workflow.
        Its runs report no provider tokens and so cost nothing.

        The two Report generators play the same parts for `/v1/report-generations`.
        `generator` and `report_generator` are the live engine: None when the deployment
        has no model configured, and `submit` refuses that engine (`EngineNotConfigured`)
        rather than inventing a result with another one.
        """
        self.store = store
        self.generator = generator
        self.offline_generator = offline_generator or generator
        self.report_generator = report_generator
        self.offline_report_generator = offline_report_generator or report_generator
        self.live_model_ids = live_model_ids or {}
        self.widget_generators = widget_generators or {}
        self.report_generators = report_generators or {}
        self.diagnostic_store = diagnostic_store
        self.metrics = metrics
        #: The live generator each accepted run resolved, by run id, until the run starts: a
        #: changed endpoint (`use_live_generators`) must not take it away in between.
        self._resolved: dict[str, SurfaceGenerator | ReportGenerator] = {}
        self._tasks: dict[str, asyncio.Task[None]] = {}
        # accepted means no event yet, not necessarily that no task has started.
        self._lifecycle_lock = asyncio.Lock()

    async def start(
        self, run_id: str, *, draining: asyncio.Event | None = None
    ) -> bool:
        """Run the generation on the event loop now, not after the response is sent.

        A synchronous or same-connection streaming caller needs the run to progress while
        its own response is still open, so FastAPI BackgroundTasks (which only start after
        the response) cannot be used. The task map keeps a strong reference so the task is
        not garbage collected mid-run, and lets `shutdown` drain what is still in flight.
        """
        try:
            async with self._lifecycle_lock:
                record = self.store.find(run_id)
                if record is None or record.status != "accepted" or run_id in self._tasks:
                    if run_id not in self._tasks:
                        self._resolved.pop(run_id, None)
                    return False
                # The route may have waited for this lock while shutdown began. Check here,
                # immediately before scheduling, rather than relying on its earlier check.
                if draining is not None and draining.is_set():
                    self._resolved.pop(run_id, None)
                    await self.store.discard_unstarted(
                        run_id, message="The service shut down before this generation started."
                    )
                    return False
                task = asyncio.create_task(self.run(run_id))
                self._tasks[run_id] = task
                task.add_done_callback(partial(
                    self._task_finished, operation="generation", run_id=run_id,
                ))
                return True
        except asyncio.CancelledError:
            # A request can end while waiting behind another run's cleanup. It has a
            # stored accepted run but no task yet; free its key.
            await self.discard_unstarted(
                run_id, message="The request ended before this generation started."
            )
            raise

    def _task_finished(
        self, task: asyncio.Task[None], *, operation: str, run_id: str = "-"
    ) -> None:
        """Observe detached failures before asyncio can log their original messages."""
        if operation == "generation":
            self._tasks.pop(run_id, None)
        if task.cancelled():
            return
        error = task.exception()
        if error is not None:
            logger.error(
                "Detached task failed (operation=%s, run_id=%s) trace=%s",
                operation, run_id, failure_trace(error),
            )

    async def discard_unstarted(self, run_id: str, *, message: str) -> None:
        """Serialize a pre-start cleanup with task creation.

        A run whose task already started is left alone, even before its first event arrives.
        """
        await _finish_before_cancellation(self._discard_unstarted(run_id, message=message))

    async def _discard_unstarted(self, run_id: str, *, message: str) -> None:
        async with self._lifecycle_lock:
            if run_id in self._tasks:
                return
            self._resolved.pop(run_id, None)
            await self.store.discard_unstarted(run_id, message=message)

    @property
    def in_flight(self) -> int:
        return len(self._tasks)

    async def shutdown(self, *, grace_seconds: float) -> None:
        """Drain in-flight generations so a deploy does not silently drop them.

        Detached runs outlive the request that created them, so nothing else waits for
        them at shutdown. Each run is first asked to stop through its cancellation signal,
        which lets the provider close cleanly; whatever is still alive after the grace
        period is cancelled hard. Either way every run ends with a terminal event, so a
        consumer replaying `event_url` sees a conclusion instead of a stream that never
        closes.

        Runs live in this process only, so a crash or restart loses them; this bounds the
        loss of an orderly shutdown.
        """
        pending = dict(self._tasks)
        if not pending:
            return
        for run_id in pending:
            record = self.store.find(run_id)
            if record is not None:
                record.cancellation.cancel()
        _, alive = await asyncio.wait(set(pending.values()), timeout=grace_seconds)
        for task in alive:
            task.cancel()
        if alive:
            await asyncio.gather(*alive, return_exceptions=True)
        for run_id in pending:
            await self.store.finalize_unfinished(
                run_id,
                event="cancelled",
                code="cancelled",
                message="The service shut down before this generation finished.",
            )

    async def submit(
        self,
        request: RunRequest,
        principal: Principal,
        idempotency_key: str,
        *,
        partial_ui: bool = False,
        engine: Literal["live", "offline"] = "live",
    ) -> tuple[GenerationRecord, bool]:
        product: Product = "report" if isinstance(request, ReportGenerationRequest) else "widget"
        if (
            isinstance(request, GenerateRequest)
            and principal.allowed_catalogs
            and request.render_target.catalog.id not in principal.allowed_catalogs
        ):
            raise PermissionError("Project is not entitled to the requested catalog.")
        run_id = f"run.{uuid4().hex}"
        try:
            record, created = await self.store.create_or_get(
                run_id=run_id,
                principal=principal,
                idempotency_key=idempotency_key,
                request=request,
                partial_ui=partial_ui,
                engine=engine,
                product=product,
                select_model=self._select_model,
            )
            if created:
                resolved = self._live_generator(record)
                if resolved is not None:
                    self._resolved[record.run_id] = resolved
            logger.info(
                "event=generation.accepted run_id=%s product=%s replayed=%s",
                record.run_id, record.product, not created,
            )
            return record, created
        except asyncio.CancelledError:
            # The shielded create may have committed after this request was cancelled but
            # before control returned here. Drop that newly-created run so a retry cannot
            # find an accepted record with no generator task behind it, and so the retry
            # with the same key starts the generation instead of replaying a cancellation.
            if self.store.find(run_id) is not None:
                await self.discard_unstarted(
                    run_id, message="The request ended before this generation started."
                )
            raise

    def use_live_generators(
        self,
        widget_generators: dict[str, SurfaceGenerator],
        report_generators: dict[str, ReportGenerator],
        *,
        live_model_ids: dict[Product, str | None],
    ) -> None:
        """Serve a changed live endpoint from now on. Call on the event loop.

        Every field is replaced by assignment, never cleared and refilled, so a request in
        between sees the old set or the new one. Accepted runs keep what they resolved.
        """
        widget = live_model_ids.get("widget")
        report = live_model_ids.get("report")
        self.widget_generators = widget_generators
        self.report_generators = report_generators
        self.generator = widget_generators.get(widget) if widget is not None else None
        self.report_generator = report_generators.get(report) if report is not None else None
        self.live_model_ids = dict(live_model_ids)
        if self.metrics is not None:
            self.metrics.add_models((*widget_generators, *report_generators))

    def _live_generator(
        self, record: GenerationRecord
    ) -> SurfaceGenerator | ReportGenerator | None:
        """The live generator `record` runs with under the current endpoint, if any."""
        if record.engine == "offline":
            return None
        if isinstance(record.request, ReportGenerationRequest):
            if record.selected_model_id is not None:
                return self.report_generators.get(record.selected_model_id)
            return self.report_generator
        if record.selected_model_id is not None:
            return self.widget_generators.get(record.selected_model_id)
        return self.generator

    def _select_model(
        self,
        product: Product,
        request: RunRequest,
        engine: Literal["live", "offline"],
    ) -> str | None:
        requested = request.model
        if engine == "offline":
            if requested is not None:
                raise ModelUnsupportedWithOffline(
                    "A model cannot be selected with engine=offline because offline runs "
                    "make no model call."
                )
            if not self._has_engine(product, engine):
                raise EngineNotConfigured(engine)
            return None
        if not self._has_engine(product, engine):
            raise EngineNotConfigured(engine)
        models = self.report_generators.keys() if product == "report" else self.widget_generators.keys()
        if requested is not None and requested not in models:
            raise UnknownModelError(f"Unknown model id. Configured models: {', '.join(models) or 'none'}.")
        return requested if requested is not None else self.live_model_ids.get(product)

    def live_engine_configured(self, product: Product) -> bool:
        """Whether the deployment can run a live generation for this product."""
        return self._has_engine(product, "live")

    def _has_engine(self, product: Product, engine: Literal["live", "offline"]) -> bool:
        if product == "report":
            chosen = self.offline_report_generator if engine == "offline" else self.report_generator
            return chosen is not None
        return (self.offline_generator if engine == "offline" else self.generator) is not None

    def _events(
        self,
        record: GenerationRecord,
        collector: DiagnosticCollector | None = None,
    ) -> tuple[AsyncIterator[GenerationEvent | ReportGenerationEvent], bool]:
        offline = record.engine == "offline"
        pinned = self._resolved.pop(record.run_id, None)
        if isinstance(record.request, ReportGenerationRequest):
            report_generator = (
                self.offline_report_generator
                if offline
                else cast("ReportGenerator | None", pinned or self._live_generator(record))
            )
            if report_generator is None:
                raise EngineNotConfigured(record.engine)
            # A question asked alone (Playground) is written from the material the model
            # supplies; the run keeps that request, so it reads back like any other report.
            material: dict[str, MaterialSink] = (
                {"on_material": partial(self.store.adopt_request, record.run_id)}
                if record.request.question_only()
                else {}
            )
            if collector is not None and isinstance(report_generator, _DiagnosticReportGenerator):
                return (
                    report_generator.generate_with_diagnostics(
                        record.request,
                        diagnostic_sink=collector,
                        run_id=record.run_id,
                        cancellation=record.cancellation,
                        stream_sections=record.partial_ui,
                        **material,
                    ),
                    # Older test doubles expose the diagnostic method without this newer
                    # capability flag. Only an explicit False means the selected Core
                    # factory could not capture every stage.
                    getattr(report_generator, "diagnostics_supported", True) is not False,
                )
            return (
                report_generator.generate(
                    record.request,
                    run_id=record.run_id,
                    cancellation=record.cancellation,
                    stream_sections=record.partial_ui,
                    **material,
                ),
                False,
            )
        generator = (
            self.offline_generator
            if offline
            else cast("SurfaceGenerator | None", pinned or self._live_generator(record))
        )
        if generator is None:
            raise EngineNotConfigured(record.engine)
        # The same for a Widget question asked alone (Playground): the run keeps the request
        # with the material the model supplied. Only such a run passes `on_material`, and only
        # the Playground's live path lets one through, which generation-core's
        # `CommercialSurfaceGenerator` serves; the protocol above stays as every other
        # generator implements it.
        widget_material: dict[str, Any] = (
            {"on_material": partial(self.store.adopt_request, record.run_id)}
            if record.request.question_only()
            else {}
        )
        if collector is not None and isinstance(generator, _DiagnosticSurfaceGenerator):
            return (
                generator.generate_with_diagnostics(
                    record.request,
                    diagnostic_sink=collector,
                    run_id=record.run_id,
                    cancellation=record.cancellation,
                    stream_sections=record.partial_ui,
                    **widget_material,
                ),
                getattr(generator, "diagnostics_supported", True) is not False,
            )
        return (
            generator.generate(
                record.request,
                run_id=record.run_id,
                cancellation=record.cancellation,
                stream_sections=record.partial_ui,
                **widget_material,
            ),
            False,
        )

    def _model_label(self, record: GenerationRecord) -> str:
        assert self.metrics is not None
        return "offline" if record.engine == "offline" else self.metrics.model_label(record.selected_model_id)

    @staticmethod
    def _seconds_since_accepted(record: GenerationRecord) -> float:
        return max(0.0, (datetime.now(UTC) - record.created_at).total_seconds())

    def _observe_first_output(self, record: GenerationRecord) -> None:
        """Acceptance to the first event that carries output (`progress`, `surface`, ...).

        `started` is yielded before any model work, so it says nothing about latency; a run that
        ends in `failed` or `cancelled` without output is not observed.
        """
        assert self.metrics is not None
        self.metrics.first_output.observe(
            record.product, self._model_label(record), value=self._seconds_since_accepted(record)
        )

    def _observe_run(self, record: GenerationRecord, outcome: str, code: str | None) -> None:
        """Count a finished run from values the server already holds; never from content."""
        metrics = self.metrics
        assert metrics is not None
        product, model = record.product, self._model_label(record)
        metrics.runs.inc(product, model, clamp(outcome, ("completed", "failed", "cancelled")))
        metrics.duration.observe(
            product, model, clamp(outcome, ("completed", "failed", "cancelled")),
            value=self._seconds_since_accepted(record),
        )
        if outcome == "failed" and code is not None:
            metrics.errors.inc(product, clamp(code, ERROR_CODES))
        usage = record.usage
        calls = usage.model_calls or 0
        if calls > 1:
            metrics.extra_calls_runs.inc(product, model)
            metrics.extra_calls.inc(product, model, amount=calls - 1)
        for direction, tokens in (("input", usage.input_tokens), ("output", usage.output_tokens)):
            if tokens:
                metrics.tokens.inc(product, model, direction, amount=tokens)

    async def run(self, run_id: str) -> None:
        # Keep the record through logging, whatever the store's cache does with it meanwhile.
        record = self.store.find(run_id)
        try:
            await self._run(run_id)
        finally:
            logger.info(
                "event=generation.finished run_id=%s status=%s",
                run_id, record.status if record is not None else "unavailable",
            )

    async def _run(self, run_id: str) -> None:
        record = self.store.get_internal(run_id)
        diagnostic_store = self.diagnostic_store
        collector: DiagnosticCollector | None = None
        capture_supported = False
        #: Whether this run is already in the metrics; a run is counted exactly once, either from
        #: its terminal event or where `finalize_unfinished` closes it.
        counted = False
        try:
            if diagnostic_store is not None:
                collector = diagnostic_store.prepare(
                    run_id=record.run_id,
                )
                admitted, cancelled_during_admission = (
                    await _wait_for_diagnostic_or_cancellation(
                        lambda: diagnostic_store.admit(collector),
                        record.cancellation,
                    )
                )
                if not cancelled_during_admission:
                    collector = admitted
            events, capture_supported = self._events(record, collector)
            terminal_seen = False
            first_seen = False
            async for event in events:
                if (
                    self.metrics is not None
                    and not first_seen
                    and not terminal_seen
                    and event.event not in {"started", "failed", "cancelled"}
                ):
                    first_seen = True
                    self._observe_first_output(record)
                if terminal_seen:
                    # A terminal event finishes the formal run. Keep driving the owned
                    # iterator to completion so its normal post-yield cleanup can run,
                    # but do not let an invalid later event rewrite the terminal state.
                    continue
                await self.store.append_event(run_id, event)
                terminal_seen = event.event in {"completed", "failed", "cancelled"}
                if terminal_seen and self.metrics is not None:
                    counted = True
                    error = getattr(event, "error", None)
                    self._observe_run(record, event.event, error.code if error is not None else None)
                if diagnostic_store is not None:
                    if terminal_seen:
                        sealed = diagnostic_store.seal(
                            collector,
                            complete=(capture_supported and event.event != "cancelled"),
                        )
                        if event.event == "cancelled":
                            await diagnostic_store.persist_cancelled(sealed)
                        else:
                            await diagnostic_store.persist_sealed(sealed)
                        continue
                    await _wait_for_diagnostic_or_cancellation(
                        lambda: diagnostic_store.checkpoint(collector),
                        record.cancellation,
                    )
            if terminal_seen:
                return
        except asyncio.CancelledError:
            sealed = (
                self.diagnostic_store.seal(collector, complete=False)
                if self.diagnostic_store is not None
                else None
            )
            if self.metrics is not None and not counted:
                self._observe_run(record, "cancelled", "cancelled")
            await self.store.finalize_unfinished(
                run_id,
                event="cancelled",
                code="cancelled",
                message="Generation was cancelled.",
            )
            if self.diagnostic_store is not None:
                await self.diagnostic_store.persist_cancelled(sealed)
            raise
        except Exception as exc:
            # The terminal event is the client-visible record of this failure;
            # swallowing here keeps a dead background task from also surfacing
            # as an unhandled server error.
            logger.error(
                "Generation run failed unexpectedly (run_id=%s) trace=%s", run_id, failure_trace(exc)
            )
            sealed = (
                self.diagnostic_store.seal(collector, complete=False)
                if self.diagnostic_store is not None
                else None
            )
            if self.metrics is not None and not counted:
                self._observe_run(record, "failed", "internal")
            await self.store.finalize_unfinished(
                run_id,
                event="failed",
                code="internal",
                message="Generation failed because an internal service error occurred.",
            )
            if self.diagnostic_store is not None:
                await self.diagnostic_store.persist_sealed(sealed)
            return
        if self.metrics is not None and not counted:
            self._observe_run(record, "failed", "internal")
        await self.store.finalize_unfinished(
            run_id,
            event="failed",
            code="internal",
            message="Generation ended without a terminal event.",
        )
        if self.diagnostic_store is not None:
            sealed = self.diagnostic_store.seal(
                collector, complete=capture_supported
            )
            await self.diagnostic_store.persist_sealed(sealed)


__all__ = [
    "GenerationService",
    "ModelUnsupportedWithOffline",
    "ReportGenerator",
    "SurfaceGenerator",
]
