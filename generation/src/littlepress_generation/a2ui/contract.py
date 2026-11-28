"""LittlePress's pinned A2UI v1 contract and release-bundle boundary."""

from __future__ import annotations

from copy import deepcopy
from typing import Any

from littlepress_foundation.contracts.a2ui import (
    A2UI_MEDIA_TYPE,
    A2UI_PROTOCOL_SEMVER,
    A2UI_PROTOCOL_VERSION,
    A2UI_SCHEMA_COMMIT,
    protocol_descriptor,
)

RELEASE_MANIFEST_SCHEMA = "littlepress.release-manifest.v1"
LITTLEPRESS_EXTENSION_KEY = "littlepress"

RENDER_HINT_KEYS = (
    "surfaceTitle",
    "surfaceType",
    "language",
    "mode",
    "flowModel",
    "pageFormatPreset",
)


def build_renderer_metadata(hints: dict[str, Any]) -> dict[str, Any]:
    """Wrap the small renderer-owned hint set in A2UI's extension namespace."""

    return {"extensions": {LITTLEPRESS_EXTENSION_KEY: deepcopy(hints)}}


def renderer_hints_of(messages: Any) -> dict[str, Any]:
    if not isinstance(messages, list) or not messages:
        return {}
    first = messages[0]
    if not isinstance(first, dict):
        return {}
    create_surface = first.get("createSurface")
    if not isinstance(create_surface, dict):
        return {}
    metadata = create_surface.get("metadata")
    if not isinstance(metadata, dict):
        return {}
    extensions = metadata.get("extensions")
    if not isinstance(extensions, dict):
        return {}
    hints = extensions.get(LITTLEPRESS_EXTENSION_KEY)
    return hints if isinstance(hints, dict) else {}


def release_manifest_of(bundle: Any) -> dict[str, Any]:
    if not isinstance(bundle, dict):
        return {}
    manifest = bundle.get("release_manifest")
    return manifest if isinstance(manifest, dict) else {}


def protocol_of(bundle: Any) -> dict[str, Any]:
    if not isinstance(bundle, dict):
        return {}
    protocol = bundle.get("protocol")
    return protocol if isinstance(protocol, dict) else {}


def build_release_manifest(
    *,
    surface_id: str,
    title: str,
    surface_type: str,
    language: str,
    project_id: str,
    source_content_id: str,
    style_pack: str,
    style_pack_hint: str,
    mode: str,
    flow_model: str,
    page_format_preset: str,
    catalog_id: str,
    catalog_version: str,
    style_pack_version: str,
    generated_at: str,
) -> dict[str, Any]:
    return {
        "schema_version": RELEASE_MANIFEST_SCHEMA,
        "surface": {
            "id": surface_id,
            "title": title,
            "type": surface_type,
            "language": language,
        },
        "source": {
            "project_id": project_id,
            "content_id": source_content_id,
        },
        "presentation": {
            "style_pack": style_pack,
            "style_pack_hint": style_pack_hint,
            "mode": mode,
            "flow_model": flow_model,
            "page_format_preset": page_format_preset,
        },
        "compatibility": {
            "a2ui_schema_commit": A2UI_SCHEMA_COMMIT,
            "catalog_id": catalog_id,
            "catalog_version": catalog_version,
            "style_pack_version": style_pack_version,
        },
        "publication": {
            "state": "draft",
            "generated_at": generated_at,
        },
        "validation": {
            "status": "pending",
            "warnings": [],
        },
    }


__all__ = [
    "A2UI_MEDIA_TYPE",
    "A2UI_PROTOCOL_SEMVER",
    "A2UI_PROTOCOL_VERSION",
    "A2UI_SCHEMA_COMMIT",
    "LITTLEPRESS_EXTENSION_KEY",
    "RELEASE_MANIFEST_SCHEMA",
    "build_release_manifest",
    "build_renderer_metadata",
    "protocol_descriptor",
    "protocol_of",
    "release_manifest_of",
    "renderer_hints_of",
]
