"""Adapter between stable Foundation contracts and private Widget generation."""

from __future__ import annotations

from collections.abc import Iterator
from copy import deepcopy
from dataclasses import dataclass
from typing import Any
from uuid import uuid4

from littlepress_contracts.catalog import LOCAL_CALCULATION_CAPABILITY
from littlepress_contracts.contracts import (
    HOST_COMPONENTS_CAPABILITY,
    CONTRACT_VERSION,
    ArtifactSource,
    AuthoringFormat,
    GenerateRequest,
    HostAction,
    SurfaceArtifact,
    pinned_protocol_descriptor,
)

from littlepress_contracts.catalog import LITTLEPRESS_CATALOG_ID
from littlepress_generation.config import InferenceSettings
from littlepress_generation.diagnostics import DiagnosticEmitter
from littlepress_generation.providers.errors import carry_billed_usage
from littlepress_generation.providers.model_client import TextGenerationClient
from littlepress_generation.providers.run_calls import Cancellation
from littlepress_generation.surface.versions import CATALOG_VERSION

from littlepress_generation.lpml import LIST_ROW_TAP_CAPABILITY

from .models import (
    LIST_ROW_THUMBNAIL_CAPABILITY,
    WidgetActionCapability,
    WidgetChrome,
    WidgetSurfaceOutput,
    WidgetSurfaceRequest,
)
from .streaming import WidgetPartialSurface, stream_widget_surface
from .workflow import create_widget_surface


SUPPORTED_RENDER_TARGET_CAPABILITIES = frozenset(
    {
        LOCAL_CALCULATION_CAPABILITY,
        LIST_ROW_THUMBNAIL_CAPABILITY,
        LIST_ROW_TAP_CAPABILITY,
        HOST_COMPONENTS_CAPABILITY,
    }
)


@dataclass(frozen=True, slots=True)
class WidgetArtifactResult:
    artifact: SurfaceArtifact
    provider: str
    model: str
    input_tokens: int
    output_tokens: int
    estimated_cost_usd: float
    reasoning_tokens: int | None = None
    #: Model calls the run sent: the first and, when it was repaired, the repair; 0 offline.
    model_calls: int = 0
    projection_plan: dict[str, Any] | None = None


def _internal_action(action: HostAction) -> WidgetActionCapability:
    payload = action.model_dump(mode="json")
    payload["handler"] = "host"
    return WidgetActionCapability.model_validate(payload)


def widget_request_from_generate_request(request: GenerateRequest) -> WidgetSurfaceRequest:
    target = request.render_target
    if target.catalog.id != LITTLEPRESS_CATALOG_ID or target.catalog.version != CATALOG_VERSION:
        raise ValueError(
            "This generation-core adapter currently supports only the installed private Atlas catalog."
        )
    # A capability this service does not know is left out rather than refused: a Host that
    # passes a newer renderer's `rendererCapabilities` to an older service still gets a card,
    # drawn only with what the service can produce. Nothing here requires a capability.
    capabilities = [
        capability
        for capability in target.capabilities
        if capability in SUPPORTED_RENDER_TARGET_CAPABILITIES
    ]

    # The Host checks each tapped payload against the schema it sent here, which the
    # contract requires to be closed. So the data and the action schemas go to the
    # compiler unchanged: the tool call and result ids stay out of the payload, and the
    # Host finds them again from the event's request_id.
    actions = [_internal_action(action) for action in request.actions.allowed]

    return WidgetSurfaceRequest(
        project_id="foundation",
        question=request.question,
        answer=request.answer,
        data=deepcopy(request.data),
        instructions=request.instructions,
        allowed_actions=actions,
        required_actions=request.actions.required,
        footprint=request.footprint,
        state=request.state,
        style_ref="neutral",
        locale=request.locale,
        benchmark_id=None,
        chrome=WidgetChrome.model_validate(request.chrome.model_dump(mode="json")),
        render_capabilities=capabilities,
        host_components=list(target.host_components or []),
    )


def artifact_from_widget_output(
    request: GenerateRequest,
    output: WidgetSurfaceOutput,
    *,
    run_id: str,
) -> SurfaceArtifact:
    if output.validation_report.status == "fail":
        raise ValueError("Private Widget generation failed validation.")
    if output.publish_policy.status != "publishable":
        raise ValueError("Private Widget generation did not produce a publishable artifact.")
    messages = output.a2ui.get("messages")
    if not isinstance(messages, list) or not messages:
        raise ValueError("Private Widget generation returned no A2UI messages.")
    create = messages[0].get("createSurface") if isinstance(messages[0], dict) else None
    if not isinstance(create, dict) or not isinstance(create.get("surfaceId"), str):
        raise ValueError("Private Widget generation returned no createSurface message.")
    surface_id = create["surfaceId"]
    expected_protocol = pinned_protocol_descriptor()
    if output.a2ui.get("protocol") != {
        "version": expected_protocol.version,
        "schema": expected_protocol.schema,
        "schema_commit": expected_protocol.schema_commit,
        "media_type": expected_protocol.media_type,
    }:
        raise ValueError("Private Widget generation returned an incompatible A2UI protocol pin.")
    return SurfaceArtifact(
        contract_version=CONTRACT_VERSION,
        artifact_id=f"artifact.{surface_id}.0",
        request_id=request.request_id,
        run_id=run_id,
        surface_id=surface_id,
        revision=0,
        protocol=expected_protocol,
        catalog=request.render_target.catalog,
        messages=messages,
        source=ArtifactSource(
            id="littlepress.generation-core",
            version=output.trace.workflow_version,
        ),
        authoring=AuthoringFormat(id="littlepress.widget-lpml", version="0.1"),
    )


def widget_artifact_result_from_output(
    request: GenerateRequest, output: WidgetSurfaceOutput, *, run_id: str
) -> WidgetArtifactResult:
    usage = output.trace.usage
    try:
        artifact = artifact_from_widget_output(request, output, run_id=run_id)
    except Exception as error:
        # An output that fails validation or is held for review was still paid for; the
        # refusal carries the run's usage to whoever records it (see ``billed_usage``).
        carry_billed_usage(error, usage)
        raise
    return WidgetArtifactResult(
        artifact=artifact,
        provider=usage.provider,
        model=usage.model,
        input_tokens=usage.input_tokens,
        output_tokens=usage.output_tokens,
        estimated_cost_usd=usage.estimated_cost_usd,
        reasoning_tokens=usage.reasoning_tokens,
        model_calls=0 if usage.provider == "deterministic" else 1 + output.repair_count,
        projection_plan=output.projection_plan,
    )


def create_widget_artifact_result(
    request: GenerateRequest,
    settings: InferenceSettings | None = None,
    *,
    run_id: str | None = None,
    client: TextGenerationClient | None = None,
    cancellation: Cancellation | None = None,
    diagnostic_emit: DiagnosticEmitter | None = None,
) -> WidgetArtifactResult:
    effective_run_id = run_id or f"run.{uuid4().hex}"
    output = create_widget_surface(
        widget_request_from_generate_request(request),
        settings=settings,
        client=client,
        cancellation=cancellation,
        diagnostic_emit=diagnostic_emit,
    )
    return widget_artifact_result_from_output(request, output, run_id=effective_run_id)


def partial_artifact_from_bundle(
    request: GenerateRequest,
    bundle: dict[str, Any],
    *,
    run_id: str,
    revision: int,
    workflow_version: str,
) -> SurfaceArtifact:
    """A partial surface as a Foundation artifact: same surface, its own id, revision = sections so far.

    Partials are not publishable results; they exist so a renderer can show the sections that
    have closed while the model keeps writing. The final artifact keeps its usual id.
    """
    messages = bundle.get("messages")
    if not isinstance(messages, list) or not messages:
        raise ValueError("Partial Widget surface has no A2UI messages.")
    create = messages[0].get("createSurface") if isinstance(messages[0], dict) else None
    if not isinstance(create, dict) or not isinstance(create.get("surfaceId"), str):
        raise ValueError("Partial Widget surface has no createSurface message.")
    surface_id = create["surfaceId"]
    return SurfaceArtifact(
        contract_version=CONTRACT_VERSION,
        artifact_id=f"artifact.{surface_id}.partial",
        request_id=request.request_id,
        run_id=run_id,
        surface_id=surface_id,
        revision=revision,
        protocol=pinned_protocol_descriptor(),
        catalog=request.render_target.catalog,
        messages=messages,
        source=ArtifactSource(id="littlepress.generation-core", version=workflow_version),
        authoring=AuthoringFormat(id="littlepress.widget-lpml", version="0.1"),
    )


def stream_widget_artifact_results(
    request: GenerateRequest,
    settings: InferenceSettings | None = None,
    *,
    run_id: str | None = None,
    client: TextGenerationClient | None = None,
    cancellation: Cancellation | None = None,
    diagnostic_emit: DiagnosticEmitter | None = None,
) -> Iterator[SurfaceArtifact | WidgetArtifactResult]:
    """Partial artifacts as sections close, then the validated WidgetArtifactResult."""
    effective_run_id = run_id or f"run.{uuid4().hex}"
    effective_settings = settings or InferenceSettings()
    revision = 0
    for item in stream_widget_surface(
        widget_request_from_generate_request(request),
        effective_settings,
        client=client,
        cancellation=cancellation,
        diagnostic_emit=diagnostic_emit,
    ):
        if isinstance(item, WidgetPartialSurface):
            revision += 1
            try:
                yield partial_artifact_from_bundle(
                    request,
                    item.a2ui,
                    run_id=effective_run_id,
                    revision=revision,
                    workflow_version=effective_settings.workflow_version,
                )
            except ValueError:
                continue
        else:
            yield widget_artifact_result_from_output(request, item, run_id=effective_run_id)


__all__ = [
    "artifact_from_widget_output",
    "create_widget_artifact_result",
    "partial_artifact_from_bundle",
    "stream_widget_artifact_results",
    "SUPPORTED_RENDER_TARGET_CAPABILITIES",
    "WidgetArtifactResult",
    "widget_artifact_result_from_output",
    "widget_request_from_generate_request",
]
