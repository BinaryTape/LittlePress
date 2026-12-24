import asyncio
from datetime import timedelta
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from functools import partial
from typing import Any
import logging

from fastapi import FastAPI

from littlepress_api.api.compression import ResponseCompressionMiddleware
from littlepress_api.api.errors import UnexpectedErrorBoundary, install_error_handlers
from littlepress_api.platform.health import router as health_router
from littlepress_api.platform.metrics import ServerMetrics
from littlepress_api.platform.metrics_routes import router as metrics_router
from littlepress_api.platform.models import ModelDefaults, ModelListResponse, ModelSummary
from littlepress_api.aegis.routes import router as aegis_programs_router
from littlepress_api.runs.diagnostics_routes import router as internal_diagnostics_router
from littlepress_api.platform.routes import router as platform_router
from littlepress_api.report.routes import router as report_generations_router
from littlepress_api.runs.routes import add_event_schemas
from littlepress_api.widget.routes import router as widget_generations_router
from littlepress_api.answer.routes import router as answers_router
from littlepress_api.api.auth import token_digest
from littlepress_api.core.config import Settings
from littlepress_api.core.token import resolve_token
from littlepress_api.local_keys import LocalKeyManager
from littlepress_api.local_keys.routes import router as local_keys_router
from littlepress_api.runs import (
    GenerationService,
    GenerationStore,
    SurfaceGenerator,
)
from littlepress_api.runs.repository import GenerationRepository, InMemoryGenerationRepository
from littlepress_api.runs.diagnostics import (
    DiagnosticRepository,
    DiagnosticStore,
    InMemoryDiagnosticRepository,
)
from littlepress_api.runs.service import ReportGenerator as ReportGeneratorPort
from littlepress_contracts.contracts import CONTRACT_VERSION
from littlepress_generation import (
    CommercialSurfaceGenerator,
    AegisProgramWriter,
    InferenceSettings,
    ReportGenerator,
    offline_report_generator,
    offline_surface_generator,
)


logger = logging.getLogger(__name__)


def create_app(
    settings: Settings | None = None,
    *,
    inference: InferenceSettings | None = None,
    generator: SurfaceGenerator | None = None,
    offline_generator: SurfaceGenerator | None = None,
    repository: GenerationRepository | None = None,
    report_generator: ReportGeneratorPort | None = None,
    offline_report: ReportGeneratorPort | None = None,
    diagnostic_repository: DiagnosticRepository | None = None,
) -> FastAPI:
    settings = settings or Settings()
    # The token is resolved once, here: a deployment's own, or the one this machine keeps
    # (`littlepress_api.core.token`). Only its digest stays on the app.
    token = resolve_token(settings)
    # Direct generator/settings injection remains a narrow test seam; those tests keep their one
    # injected runtime and never get the local key manager.
    injected_runtime = any(
        item is not None for item in (inference, generator, report_generator)
    )
    local_keys: LocalKeyManager | None = None
    if settings.local_key_management and not injected_runtime:
        # A developer's studio: the endpoint and its key follow `.env` and the keys saved
        # through the studio, so the manager builds (and later replaces) the settings.
        local_keys = LocalKeyManager(settings.data_dir)
        local_keys.refresh()
        inference = local_keys.settings
    if inference is None:
        inference = InferenceSettings() if generator is None and report_generator is None else InferenceSettings.model_construct()
    widget_model = inference.model
    report_model = (inference.report_model or widget_model) if widget_model is not None else None
    model_defaults = ModelDefaults(widget=widget_model, report=report_model)
    models = ModelListResponse(
        models=[
            ModelSummary(id=model, provider="chat_completions", model=model)
            for model in dict.fromkeys((widget_model, report_model))
            if model is not None
        ],
        defaults=model_defaults,
    )
    if settings.internal_diagnostics_enabled and diagnostic_repository is None:
        # Bounded and in this process, like the runs it describes.
        diagnostic_repository = InMemoryDiagnosticRepository()
    store = GenerationStore(
        event_retention_limit=settings.event_retention_limit,
        repository=repository
        if repository is not None
        else InMemoryGenerationRepository(
            max_runs=settings.run_retention_count,
            finished_ttl=timedelta(hours=settings.run_retention_hours),
        ),
    )
    diagnostic_store = (
        DiagnosticStore(
            diagnostic_repository,
            enabled=settings.internal_diagnostics_enabled,
        )
        if settings.internal_diagnostics_enabled and diagnostic_repository is not None
        else None
    )
    widget_generators: dict[str, SurfaceGenerator] = {
        entry.id: generator if generator is not None else CommercialSurfaceGenerator(
            inference.model_copy(update={"model": entry.id}),
            usage_sink=store.record_usage,
            projection_sink=store.record_projection,
        )
        for entry in models.models
    }
    if widget_model is not None:
        generator = widget_generators[widget_model]
    if offline_generator is None:
        # `engine=offline` must not reach a paid provider even when the deployment is
        # configured for one, so it gets its own generator rather than a flag on the
        # configured settings.
        offline_generator = offline_surface_generator(
            usage_sink=store.record_usage, projection_sink=store.record_projection
        )
    report_generators: dict[str, ReportGeneratorPort] = {
        entry.id: report_generator if report_generator is not None else ReportGenerator(
            inference.model_copy(update={"report_model": entry.id}), usage_sink=store.record_usage,
        )
        for entry in models.models
    }
    if report_model is not None:
        report_generator = report_generators[report_model]
    if offline_report is None:
        offline_report = offline_report_generator(usage_sink=store.record_usage)
    server_metrics = (
        ServerMetrics(entry.id for entry in models.models) if settings.metrics_enabled else None
    )
    grace_seconds = settings.shutdown_grace_seconds

    @asynccontextmanager
    async def lifespan(instance: FastAPI) -> AsyncIterator[None]:
        """Drain detached generations, ideally before the connections are drained.

        A generation started by `GenerationService.start` outlives the request that created
        it, so without this nothing waits for it and an ordinary deploy can cut a run in
        half. Draining is bounded: in-flight runs are asked to stop, then cancelled, and
        every one of them ends with a terminal event.

        Timing matters as much as the draining itself. Uvicorn closes connections before it
        runs this shutdown, and an open SSE stream will not close until its run is finished,
        so waiting until here would deadlock the two against each other. `begin_draining`
        exists so the server entrypoint can start this work from the exit signal instead;
        see `littlepress_api.server`. This block stays as the final sweep for hosts that do
        not call it.
        """
        await asyncio.to_thread(store.repository.start)
        diagnostic_cleanup_stop: asyncio.Event | None = None
        diagnostic_cleanup_task: asyncio.Task[None] | None = None
        if diagnostic_store is not None:
            await asyncio.to_thread(diagnostic_store.repository.start)
            diagnostic_cleanup_stop = asyncio.Event()
            diagnostic_cleanup_task = asyncio.create_task(
                diagnostic_store.cleanup_loop(diagnostic_cleanup_stop)
            )
        # Finished runs leave the in-memory run store after a while, also when no new run
        # arrives (docs/architecture/generation-history.md).
        from littlepress_api.runs.history import purge_loop

        retention_stop = asyncio.Event()
        retention_task = asyncio.create_task(
            purge_loop(store.sweep_finished_runs, retention_stop)
        )
        draining = asyncio.Event()
        instance.state.draining = draining
        loop = asyncio.get_running_loop()
        # Where a changed endpoint is swapped in (see `rebind_endpoint`).
        instance.state.event_loop = loop
        service = instance.state.generations

        def begin_draining() -> None:
            """Start draining from a signal handler, which may run off the event loop."""

            def _start() -> None:
                if draining.is_set():
                    return
                draining.set()
                task = loop.create_task(service.shutdown(grace_seconds=grace_seconds))
                task.add_done_callback(
                    partial(service._task_finished, operation="shutdown")
                )

            loop.call_soon_threadsafe(_start)

        instance.state.begin_draining = begin_draining
        key_watch_stop = asyncio.Event()
        key_watch_task = (
            asyncio.create_task(local_keys.watch(key_watch_stop))
            if local_keys is not None
            else None
        )
        yield
        if key_watch_task is not None:
            key_watch_stop.set()
            await key_watch_task
        draining.set()
        await service.shutdown(grace_seconds=grace_seconds)
        retention_stop.set()
        await retention_task
        if diagnostic_cleanup_stop is not None and diagnostic_cleanup_task is not None:
            diagnostic_cleanup_stop.set()
            await diagnostic_cleanup_task
            if diagnostic_store is not None:
                await asyncio.to_thread(diagnostic_store.repository.close)
        await asyncio.to_thread(store.repository.close)

    app = FastAPI(
        title="LittlePress Cloud API",
        # The partner contract version, as api-conventions.md asks; the build lives in /health.
        version=CONTRACT_VERSION,
        description=(
            "Versioned generation API, served identically by a developer's local studio and "
            "by a self-hosted deployment."
        ),
        lifespan=lifespan,
        # One schema per model. FastAPI documents a `response_model` in Pydantic's
        # serialization mode but any model named under `responses={...}` in validation
        # mode, so a model used both ways (`GenerationOperationResponse` answers 200 and
        # 202) would be exported twice as `-Input` and `-Output`. No model here differs
        # between the two modes, so the split only costs partners a second name.
        separate_input_output_schemas=False,
        # No built-in /docs, /redoc or /openapi.json. The partner contract is the committed
        # contracts/openapi.json that scripts/export_openapi.py builds from app.openapi().
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )
    base_openapi = app.openapi
    documented: dict[str, Any] | None = None

    def openapi() -> dict[str, Any]:
        nonlocal documented
        document = base_openapi()
        if document is not documented:
            add_event_schemas(document)
            documented = document
        return document

    app.openapi = openapi  # type: ignore[method-assign]
    install_error_handlers(app)
    app.state.settings = settings
    app.state.models = models
    app.state.token_digest = token_digest(token.value)
    app.state.token_is_explicit = token.explicit
    app.state.generation_repository = store.repository
    app.state.diagnostic_repository = diagnostic_repository
    app.state.generations = GenerationService(
        store,
        generator,
        offline_generator,
        report_generator=report_generator,
        offline_report_generator=offline_report,
        live_model_ids={"widget": widget_model, "report": report_model},
        widget_generators=widget_generators,
        report_generators=report_generators,
        diagnostic_store=diagnostic_store,
        metrics=server_metrics,
    )
    app.state.metrics = server_metrics
    app.include_router(health_router)
    app.include_router(platform_router, prefix="/v1")
    app.include_router(widget_generations_router, prefix="/v1")
    app.include_router(answers_router, prefix="/v1")
    app.include_router(report_generations_router, prefix="/v1")
    if settings.internal_diagnostics_enabled:
        app.include_router(internal_diagnostics_router)
    if server_metrics is not None:
        app.include_router(metrics_router)
    aegis_programs = AegisProgramWriter(inference) if settings.aegis_programs_enabled else None
    if aegis_programs is not None:
        app.state.aegis_programs = aegis_programs
        app.include_router(aegis_programs_router)
    if local_keys is not None:
        app.state.local_keys = local_keys
        generations = app.state.generations

        def rebind_endpoint(endpoint: InferenceSettings | None, _model_ids: tuple[str, ...]) -> None:
            """Point generation at the endpoint the selected keys now describe, without a restart."""
            if endpoint is None:
                return
            widget = endpoint.model
            report = (endpoint.report_model or widget) if widget is not None else None
            models = ModelListResponse(
                models=[
                    ModelSummary(id=model, provider="chat_completions", model=model)
                    for model in dict.fromkeys((widget, report))
                    if model is not None
                ],
                defaults=ModelDefaults(widget=widget, report=report),
            )
            # Built here, off the event loop when the watcher calls; swapped in below on the
            # loop in one step, so no request sees half of the old models and half of the new.
            widgets: dict[str, SurfaceGenerator] = {
                entry.id: CommercialSurfaceGenerator(
                    endpoint.model_copy(update={"model": entry.id}),
                    usage_sink=store.record_usage,
                    projection_sink=store.record_projection,
                )
                for entry in models.models
            }
            reports: dict[str, ReportGeneratorPort] = {
                entry.id: ReportGenerator(
                    endpoint.model_copy(update={"report_model": entry.id}),
                    usage_sink=store.record_usage,
                )
                for entry in models.models
            }

            def apply() -> None:
                app.state.models = models
                if aegis_programs is not None:
                    aegis_programs.use_settings(endpoint)
                generations.use_live_generators(
                    widgets, reports, live_model_ids={"widget": widget, "report": report}
                )

            loop: asyncio.AbstractEventLoop | None = getattr(app.state, "event_loop", None)
            if loop is None or loop.is_closed():
                apply()
                return
            try:
                running = asyncio.get_running_loop()
            except RuntimeError:
                running = None
            if running is loop:
                apply()
            else:
                loop.call_soon_threadsafe(apply)

        local_keys.on_change(rebind_endpoint)
        app.include_router(local_keys_router)
    # Starlette inserts the most recently added user middleware at the outside, so the last
    # one added is the outermost. Compression is added first and therefore sits *inside*
    # `UnexpectedErrorBoundary`. That order matters: compression holds
    # `http.response.start` until the first body chunk, so a boundary outside it still sees
    # "no response yet" when a route fails in between, and can answer the standard 500.
    # Registered the other way round, a failure after `start` but before the first body
    # produced no response at all — `tests/test_response_compression.py` holds that.
    app.add_middleware(ResponseCompressionMiddleware)
    # Added last, so this stays the outermost user middleware: a failure from a route or
    # from compression itself becomes the standard 500 instead of escaping to Starlette's
    # server-error middleware, which would log the exception message.
    app.add_middleware(UnexpectedErrorBoundary)
    return app

