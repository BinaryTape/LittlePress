"""Stable in-process API for LittlePress commercial generation."""

from .aegis.program_writer import (
    AegisProgram,
    AegisProgramError,
    AegisProgramRequest,
    AegisProgramWriter,
)
from .answer.artifact import AnswerRequestRejected, compile_answer_artifact
from .answer.guide import authoring_guide, authoring_guide_sha256
from .core.capabilities import (
    A2UI_PROTOCOL_VERSION,
    CatalogDescriptor,
    DEFAULT_THEME_ID,
    ThemeDescriptor,
    installed_catalogs,
    installed_themes,
)
from .core.failure_log import failure_trace
from .core.diagnostics import DiagnosticCheckpoint, DiagnosticSink
from .widget.data_updates import (
    DataUpdateFailed,
    DataUpdateRejected,
    SurfaceDataUpdate,
    compile_data_update,
    request_data,
    validate_component_limits,
    validate_data_update,
)
from .widget.generator import (
    CancellationSignal,
    CommercialSurfaceGenerator,
    GenerationUsage,
    ProjectionSink,
    WidgetProjectionMetadata,
    UsageSink,
    offline_surface_generator,
)
from .config import InferenceSettings
from .core.provider_keys import (
    PROVIDER_KEYS,
    ConfiguredKey,
    KeyProvider,
    ProviderKeySpec,
    configured_provider_keys,
    env_files,
    provider_key_spec,
)
from .core.provider_probe import (
    KeyProbeResult,
    ProbeStatus,
    checked_at,
    probe_provider_key,
)

from .report.generator import (
    ReportDocument,
    ReportGenerationEvent,
    ReportGenerationRequest,
    ReportGenerator,
    offline_report_generator,
)

__all__ = [
    "AegisProgram",
    "AegisProgramError",
    "AegisProgramRequest",
    "AegisProgramWriter",
    "AnswerRequestRejected",
    "compile_answer_artifact",
    "authoring_guide",
    "authoring_guide_sha256",
    "A2UI_PROTOCOL_VERSION",
    "DEFAULT_THEME_ID",
    "CancellationSignal",
    "CatalogDescriptor",
    "CommercialSurfaceGenerator",
    "DataUpdateFailed",
    "DiagnosticCheckpoint",
    "DiagnosticSink",
    "failure_trace",
    "DataUpdateRejected",
    "GenerationUsage",
    "InferenceSettings",
    "ConfiguredKey",
    "KeyProbeResult",
    "KeyProvider",
    "PROVIDER_KEYS",
    "ProbeStatus",
    "ProviderKeySpec",
    "checked_at",
    "configured_provider_keys",
    "env_files",
    "probe_provider_key",
    "provider_key_spec",
    "ProjectionSink",
    "WidgetProjectionMetadata",
    "ReportDocument",
    "ReportGenerationEvent",
    "ReportGenerationRequest",
    "ReportGenerator",
    "SurfaceDataUpdate",
    "ThemeDescriptor",
    "UsageSink",
    "compile_data_update",
    "installed_catalogs",
    "installed_themes",
    "offline_report_generator",
    "offline_surface_generator",
    "request_data",
    "validate_component_limits",
    "validate_data_update",
]
