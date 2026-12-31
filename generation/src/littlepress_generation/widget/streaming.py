"""Compile streaming for the Widget workflow: partial surfaces while the model still writes.

Three layers stay separate (ADR 0004 section 6): the provider streams text deltas, the
Foundation section scanner turns closed sections into parseable snapshots, and each
snapshot compiles into a complete partial bundle that a renderer shows as a whole surface.
The final result still goes through ``create_widget_surface`` with its validation, QA and
repair, so a partial surface is never mistaken for a publishable one.
"""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any

from littlepress_atlas import IconMatchRequest
from littlepress_contracts.catalog import LITTLEPRESS_CATALOG_ID
from littlepress_generation.surface.versions import CATALOG_VERSION
from littlepress_generation.lpml import WIDGET_LPML_FORMAT, WidgetLpmlFrontend
from littlepress_generation.lpml import compile_surface_ir, project_widget_data
from littlepress_generation.lpml.streaming import LpmlSectionStream, strip_pending_actions
from littlepress_contracts.contracts import (
    CONTRACT_VERSION,
    ArtifactSource,
    AuthoringDocument,
    CatalogReference,
    SurfaceIR,
)
from littlepress_generation.config import InferenceSettings
from littlepress_generation.diagnostics import DiagnosticEmitter
from littlepress_generation.providers.run_calls import Cancellation, RunCancelled
from littlepress_generation.providers.model_client import (
    ProviderRunResult,
    ProviderTextResult,
    TextGenerationClient,
)
from littlepress_generation.providers.registry import build_surface_authoring_client

from .answer_tables import inline_answer_tables, prepare_answer_tables
from .compiler import (
    _compile_components,
    _drop_host_action_buttons,
    _required_renderer_capabilities,
    _validate_widget_kpi_bindings,
    _surface_contract,
    widget_surface_id,
    widget_host_actions,
)
from .filled_text import fill_text
from .models import WidgetSurfaceOutput, WidgetSurfaceRequest
from .prompts import widget_developer_prompt, widget_user_prompt
from .workflow import (
    _deterministic_authoring,
    _icon_request_for_surface,
    _safe_icon_match,
    create_widget_surface,
)

class WidgetLpmlTextStream:
    """Pass a streamed Widget answer through as LPML, from its ``<ui-surface`` tag.

    The Widget model answers with the markup itself. Anything before the root (a code fence
    or a stray line) is held back and anything after ``</ui-surface>`` is dropped, so the
    section scanner only sees the document. ``raw`` keeps the whole reply for the final parse.
    """

    def __init__(self) -> None:
        self.raw = ""
        self._emitted = 0

    def push(self, delta: str) -> str:
        """Append a text delta; return the markup it adds to the document."""
        self.raw += delta
        start = self.raw.find("<ui-surface")
        if start < 0:
            return ""
        end = self.raw.find("</ui-surface>", start)
        body = self.raw[start:] if end < 0 else self.raw[start : end + len("</ui-surface>")]
        added = body[self._emitted :]
        self._emitted = len(body)
        return added


@dataclass(frozen=True)
class WidgetPartialSurface:
    """One intermediate surface: every section closed so far, actions held back."""

    sections: int
    a2ui: dict[str, Any]


def compile_partial_widget(
    request: WidgetSurfaceRequest,
    document: AuthoringDocument,
    workflow_version: str,
    allowed_icon_names: frozenset[str] | None,
) -> dict[str, Any]:
    """Compile a partial document into a bundle shaped like ``compile_widget``'s output.

    The required-action check and the repeated-button cleanup are skipped on purpose: a
    partial document cannot carry every action yet, nor know whether a later copy of a
    button is still to come. The final document is gated by ``create_widget_surface``.
    """
    surface_id = widget_surface_id(request)
    business_data = request.data
    materials = prepare_answer_tables(request)
    request = materials.request
    # A partial document cannot carry every required action yet; the final compile enforces them.
    relaxed = request.model_copy(update={"required_actions": []})
    chart_windows: dict[str, int] = {}
    filled_text: dict[str, Any] = {}
    # A button for an action a declared Host component lists is held back until the stream
    # ends: a ui-host carrying it may still come, even after a header button, and the final
    # compile then drops the button. So a partial never shows a button that later disappears;
    # on a card that ends with no ui-host, the button shows only in the final card. A required
    # action keeps its button, as it will at the end.
    held = {action for declaration in request.host_components for action in declaration.actions}
    root = _drop_host_action_buttons(document.root, request.required_actions, None, held=held)
    components = _compile_components(
        root,
        relaxed,
        allowed_icon_names,
        action_data=business_data,
        chart_windows=chart_windows,
        filled_text=filled_text,
    )
    business_data = fill_text(business_data, filled_text)
    _validate_widget_kpi_bindings(document.root, request.data, answer_tables_key=materials.key)
    components = inline_answer_tables(components, request.data, materials.key)
    projection = project_widget_data(
        business_data, components, widget_host_actions(relaxed), chart_windows=chart_windows
    )
    components = projection.components
    renderer_hints, manifest, page_format = _surface_contract(
        request,
        workflow_version,
        surface_id,
        title="Widget",
        required_capabilities=_required_renderer_capabilities(components),
    )
    artifact = compile_surface_ir(
        SurfaceIR(
            contract_version=CONTRACT_VERSION,
            surface_id=surface_id,
            catalog=CatalogReference(id=LITTLEPRESS_CATALOG_ID, version=CATALOG_VERSION),
            renderer_hints=renderer_hints,
            components=components,
            data_model={
                "data": projection.data,
                "runtimeState": {"widgetState": request.state},
                "meta": {"benchmarkId": request.benchmark_id},
            },
            authoring=WIDGET_LPML_FORMAT,
        ),
        request_id=request.benchmark_id or surface_id,
        run_id=f"stream.{surface_id}",
        artifact_id=f"artifact.{surface_id}.0",
        source=ArtifactSource(id="littlepress.generation-core", version=workflow_version),
        host_components=request.host_components or None,
    )
    payload = artifact.model_dump(mode="json")
    return {
        "protocol": payload["protocol"],
        "messages": payload["messages"],
        "catalog_id": artifact.catalog.id,
        "page_format": page_format,
        "release_manifest": manifest,
        "authoring": {
            "profile": "elemental-authoring/a2ui-runtime",
            "footprint": request.footprint,
            "state": request.state,
            "streaming": True,
        },
    }


def _partial_from_snapshot(
    request: WidgetSurfaceRequest,
    snapshot: str,
    section_depth: int,
    sections: int,
    workflow_version: str,
    allowed_icon_names: frozenset[str],
    frontend: WidgetLpmlFrontend,
) -> WidgetPartialSurface | None:
    try:
        document = strip_pending_actions(frontend.parse(snapshot), section_depth)
        if document is None:
            return None
        return WidgetPartialSurface(
            sections=sections,
            a2ui=compile_partial_widget(request, document, workflow_version, allowed_icon_names),
        )
    except Exception:  # noqa: BLE001 - a partial that does not compile is simply not shown
        return None


def stream_widget_surface(
    request: WidgetSurfaceRequest,
    settings: InferenceSettings | None = None,
    *,
    icon_match_request: IconMatchRequest | None = None,
    client: TextGenerationClient | None = None,
    cancellation: Cancellation | None = None,
    diagnostic_emit: DiagnosticEmitter | None = None,
) -> Iterator[WidgetPartialSurface | WidgetSurfaceOutput]:
    """Yield partial surfaces as sections close, then the fully validated result.

    Providers without ``stream_text`` fall back to the non-streaming workflow and yield only
    the final result. The deterministic provider replays its markup line by line so the
    offline demo streams too.
    """
    settings = settings or InferenceSettings()
    icon_match, _ = _safe_icon_match(icon_match_request or _icon_request_for_surface(request))
    allowed = frozenset(icon_match.allowed_names)
    frontend = WidgetLpmlFrontend()
    sections = LpmlSectionStream()

    def partial() -> WidgetPartialSurface | None:
        snapshot = sections.snapshot()
        if snapshot is None or sections.closed:
            return None
        return _partial_from_snapshot(
            request,
            snapshot,
            sections.section_depth,
            sections.sections,
            settings.workflow_version,
            allowed,
            frontend,
        )

    if settings.provider == "deterministic":
        if diagnostic_emit is not None:
            diagnostic_emit(stage="widget.authoring", attempt=1, outcome="started")
        widget_lpml, _run, _raw = _deterministic_authoring(request)
        try:
            for line in widget_lpml.splitlines(keepends=True):
                _raise_if_cancelled(cancellation)
                if sections.push(line) and (surface := partial()) is not None:
                    yield surface
            _raise_if_cancelled(cancellation)
        except RunCancelled:
            if diagnostic_emit is not None:
                diagnostic_emit(
                    stage="widget.authoring",
                    attempt=1,
                    outcome="cancelled",
                    error_code="cancelled",
                )
            raise
        yield create_widget_surface(
            request,
            settings,
            icon_match_request=icon_match_request,
            cancellation=cancellation,
            diagnostic_emit=diagnostic_emit,
            first_diagnostic_started=True,
        )
        return

    client_ = client or build_surface_authoring_client(settings)
    stream_text = getattr(client_, "stream_text", None)
    if stream_text is None:
        yield create_widget_surface(
            request,
            settings,
            icon_match_request=icon_match_request,
            client=client_,
            cancellation=cancellation,
            diagnostic_emit=diagnostic_emit,
        )
        return

    text_stream = WidgetLpmlTextStream()
    run = ProviderRunResult()
    if diagnostic_emit is not None:
        diagnostic_emit(stage="widget.authoring", attempt=1, outcome="started")
    try:
        _raise_if_cancelled(cancellation)
        for item in stream_text(widget_developer_prompt(request), widget_user_prompt(request, icon_match)):
            _raise_if_cancelled(cancellation, raw_text=text_stream.raw or None)
            if isinstance(item, ProviderRunResult):
                run = item
                continue
            lpml_delta = text_stream.push(item)
            if not lpml_delta or not sections.push(lpml_delta):
                continue
            if (surface := partial()) is not None:
                yield surface
        _raise_if_cancelled(cancellation, raw_text=text_stream.raw or None)
    except (RunCancelled, GeneratorExit):
        if diagnostic_emit is not None:
            diagnostic_emit(
                stage="widget.authoring",
                attempt=1,
                outcome="cancelled",
                raw_text=text_stream.raw or None,
                error_code="cancelled",
            )
        raise
    except Exception:
        if diagnostic_emit is not None:
            diagnostic_emit(
                stage="widget.authoring",
                attempt=1,
                outcome="partial" if text_stream.raw else "failed",
                raw_text=text_stream.raw or None,
                error_code="provider_error",
            )
        raise
    first = ProviderTextResult(text=text_stream.raw.strip(), run=run)
    yield create_widget_surface(
        request,
        settings,
        icon_match_request=icon_match_request,
        client=client_,
        cancellation=cancellation,
        first_response=first,
        diagnostic_emit=diagnostic_emit,
        first_diagnostic_started=True,
    )


def _raise_if_cancelled(
    cancellation: Cancellation | None,
    *,
    raw_text: str | None = None,
) -> None:
    if cancellation is not None and cancellation.cancelled:
        raise RunCancelled(
            "The run was cancelled while the model was writing.",
            raw_text=raw_text,
        )


__all__ = [
    "WidgetLpmlTextStream",
    "WidgetPartialSurface",
    "compile_partial_widget",
    "stream_widget_surface",
]
