"""Generation-side A2UI v1.0 runtime protocol layer.

Foundation owns the complete component catalog. This package validates A2UI messages
against that public Module API and builds deterministic protocol messages.
"""

from littlepress_generation.a2ui.messages import (
    A2UI_VERSION,
    build_create_surface,
    build_update_data_model,
)
from littlepress_generation.a2ui.contract import (
    A2UI_SCHEMA_COMMIT,
    release_manifest_of,
    renderer_hints_of,
)
from littlepress_generation.a2ui.schema import (
    catalog_structure_errors,
    validate_catalog_messages,
    validate_envelope_messages,
)

__all__ = [
    "A2UI_VERSION",
    "A2UI_SCHEMA_COMMIT",
    "build_create_surface",
    "build_update_data_model",
    "catalog_structure_errors",
    "release_manifest_of",
    "renderer_hints_of",
    "validate_catalog_messages",
    "validate_envelope_messages",
]
