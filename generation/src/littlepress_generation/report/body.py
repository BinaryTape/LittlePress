"""Turn a compiled report body into the Foundation artifact a ReportDocument carries.

Report A has no generation workflow of its own: the body is written as Widget LPML and
compiled by the existing ``compile_widget_surface``. This keeps the result a normal,
already-validated ``SurfaceArtifact`` instead of a second body format.
"""

from __future__ import annotations

from littlepress_foundation.contracts import (
    CONTRACT_VERSION,
    ArtifactSource,
    AuthoringFormat,
    CatalogReference,
    SurfaceArtifact,
    pinned_protocol_descriptor,
)

from littlepress_foundation.catalog import LITTLEPRESS_CATALOG_ID
from littlepress_generation.surface.models import ValidationIssue
from littlepress_generation.surface.versions import CATALOG_VERSION
from littlepress_generation.widget.models import WidgetSurfaceOutput


# The JSON Schema passes word their messages from the offending value, which can be the
# Host's data, so those name only the rule and the path. Every other message carries counts,
# limits and names only (partner API section 6: refusals never echo the data).
_VALUE_ECHOING_CODES = frozenset({"a2ui_envelope_error", "catalog_schema_error"})


def _reason(issue: ValidationIssue) -> str:
    if issue.code in _VALUE_ECHOING_CODES:
        return f"{issue.code} at {issue.path}"
    return issue.message


def report_body_artifact(output: WidgetSurfaceOutput, *, report_id: str) -> SurfaceArtifact:
    """Wrap one publishable compile result; refuse anything that still needs a person."""
    if output.validation_report.status == "fail":
        reasons = "; ".join(_reason(issue) for issue in output.validation_report.errors)
        raise ValueError(f"The report body failed validation: {reasons}")
    if output.publish_policy.status != "publishable":
        reasons = "; ".join(issue.message for issue in output.qa_report.issues) or ", ".join(
            warning.message for warning in output.validation_report.warnings
        )
        raise ValueError(f"The report body is not publishable: {reasons}")
    messages = output.a2ui.get("messages")
    if not isinstance(messages, list) or not messages:
        raise ValueError("The report body has no A2UI messages.")
    create = messages[0].get("createSurface") if isinstance(messages[0], dict) else None
    if not isinstance(create, dict) or not isinstance(create.get("surfaceId"), str):
        raise ValueError("The report body has no createSurface message.")
    protocol = pinned_protocol_descriptor()
    if output.a2ui.get("protocol") != {
        "version": protocol.version,
        "schema": protocol.schema,
        "schema_commit": protocol.schema_commit,
        "media_type": protocol.media_type,
    }:
        raise ValueError("The report body uses an incompatible A2UI protocol pin.")
    surface_id = create["surfaceId"]
    return SurfaceArtifact(
        contract_version=CONTRACT_VERSION,
        artifact_id=f"artifact.{surface_id}.0",
        request_id=report_id,
        run_id=f"compile.{surface_id}",
        surface_id=surface_id,
        revision=0,
        protocol=protocol,
        catalog=CatalogReference(id=LITTLEPRESS_CATALOG_ID, version=CATALOG_VERSION),
        messages=messages,
        source=ArtifactSource(
            id="littlepress.generation-core", version=output.trace.workflow_version
        ),
        authoring=AuthoringFormat(id="littlepress.widget-lpml", version="0.1"),
    )


__all__ = ["report_body_artifact"]
