"""Atlas generation knowledge keyed by Foundation-owned catalog definitions.

The public wire catalog, component metadata, runtime icon manifest and style packs live in
``littlepress_foundation.catalog``. Atlas keeps generation scopes and authoring metadata in
``catalog-extension.json``. Compatibility exports below delegate public catalog reads to
Foundation; Atlas never rebuilds the wire catalog.
"""

from __future__ import annotations

from copy import deepcopy
from functools import lru_cache
from importlib.resources import files
import json
from pathlib import Path
from typing import Any

from littlepress_foundation.catalog import (
    A2UI_CATALOG_ALIAS_URI,
    A2UI_SPEC_BASE,
    COMMON_TYPES_URI,
    LAYOUT_CONTAINER_ROLE,
    LITTLEPRESS_CATALOG_ID,
    LITTLEPRESS_CATALOG_VERSION,
    catalog_component_names,
    catalog_component_role,
    catalog_core_icon_names,
    catalog_data_shapes,
    catalog_icon_manifest_hash,
    catalog_icon_names,
    catalog_icon_version,
    catalog_schema,
    catalog_uax31_violations,
    component_archetypes,
    icon_runtime_manifest,
    scrollable_component_names,
    semantic_component_names,
    style_pack_choices,
    style_tokens_export,
)

CATALOG_EXTENSION_FILENAME = "catalog-extension.json"


def _load_resource(filename: str) -> dict[str, Any]:
    payload = json.loads(
        files("littlepress_atlas.resources").joinpath(filename).read_text(encoding="utf-8")
    )
    if not isinstance(payload, dict):
        raise ValueError(f"Atlas resource {filename} must contain a JSON object.")
    return payload


@lru_cache(maxsize=1)
def atlas_export() -> dict[str, Any]:
    """Return the packaged Atlas knowledge export."""

    return _load_resource(CATALOG_EXTENSION_FILENAME)


def atlas_icon_names() -> tuple[str, ...]:
    """Compatibility name for the Foundation-owned runtime icon list."""

    return catalog_icon_names()


def atlas_core_icon_names() -> tuple[str, ...]:
    """Compatibility name for the Foundation-owned core runtime icons."""

    return catalog_core_icon_names()


def atlas_icon_manifest_hash() -> str:
    return catalog_icon_manifest_hash()


def atlas_icon_catalog_version() -> str:
    return catalog_icon_version()


def build_catalog_schema() -> dict[str, Any]:
    """Return an isolated copy of the Foundation-owned wire catalog."""

    return deepcopy(catalog_schema())


def write_catalog_schema(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(catalog_schema(), ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    return path


__all__ = [
    "A2UI_CATALOG_ALIAS_URI",
    "A2UI_SPEC_BASE",
    "COMMON_TYPES_URI",
    "LAYOUT_CONTAINER_ROLE",
    "LITTLEPRESS_CATALOG_ID",
    "LITTLEPRESS_CATALOG_VERSION",
    "atlas_core_icon_names",
    "atlas_export",
    "atlas_icon_catalog_version",
    "atlas_icon_manifest_hash",
    "atlas_icon_names",
    "build_catalog_schema",
    "catalog_component_names",
    "catalog_component_role",
    "catalog_data_shapes",
    "catalog_schema",
    "catalog_uax31_violations",
    "component_archetypes",
    "icon_runtime_manifest",
    "scrollable_component_names",
    "semantic_component_names",
    "style_pack_choices",
    "style_tokens_export",
    "write_catalog_schema",
]
