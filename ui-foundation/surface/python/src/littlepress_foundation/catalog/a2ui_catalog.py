"""The LittlePress A2UI v1.0 catalog that artifacts name as their ``catalog``.

``ui-foundation/surface/scripts/export-catalog.py`` generates it from the component definitions in
``ui-foundation/surface/contracts/catalog``; this package carries a byte copy, so an installed
wheel answers the same questions as the repository. Nothing here builds or edits it.

Passive telemetry (``impression`` / ``visible_50`` / ``dwell``) has no place in the A2UI
envelope (ADR 0004 N1 pre-decision 1). The catalog carries it as component metadata under
``ComponentDefinition.metadata.extensions.littlepress`` so renderers can report canonical
events through the LittlePress SDK channel.
"""

from __future__ import annotations

from functools import lru_cache
from importlib.resources import files
import json
from typing import Any

LITTLEPRESS_CATALOG_ID = "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json"
# The product version an artifact stamps as `catalog.version` (docs/architecture/version-scheme.md).
# Mirrors `catalog.a2uiCatalogVersion` in contracts/catalog/catalog.json; scripts/ci/tests keeps
# every copy equal.
LITTLEPRESS_CATALOG_VERSION = "1.0.0"
A2UI_SPEC_BASE = "https://a2ui.org/specification/v1_0/"
A2UI_CATALOG_ALIAS_URI = f"{A2UI_SPEC_BASE}catalog.json"
COMMON_TYPES_URI = f"{A2UI_SPEC_BASE}common_types.json"

CATALOG_FILENAME = "littlepress-atlas-catalog.json"
ICON_RUNTIME_MANIFEST_FILENAME = "icon-runtime-manifest.json"
STYLE_TOKENS_FILENAME = "style-tokens.json"
LAYOUT_CONTAINER_ROLE = "layout_container"
# The value `contractOwner` carries for every component that is not a base component.
SEMANTIC_CONTRACT_OWNER = "atlas"


def _load_resource(filename: str) -> dict[str, Any]:
    payload = json.loads(files(__package__).joinpath(filename).read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise ValueError(f"{filename} must contain a JSON object.")
    return payload


@lru_cache(maxsize=1)
def catalog_schema() -> dict[str, Any]:
    payload = _load_resource(CATALOG_FILENAME)
    if not isinstance(payload, dict) or not isinstance(payload.get("components"), dict):
        raise ValueError(f"{CATALOG_FILENAME} must contain a catalog with components.")
    return payload


@lru_cache(maxsize=1)
def icon_runtime_manifest() -> dict[str, Any]:
    return _load_resource(ICON_RUNTIME_MANIFEST_FILENAME)


def catalog_icon_names() -> tuple[str, ...]:
    icons = icon_runtime_manifest().get("icons")
    if not isinstance(icons, list) or not icons:
        raise ValueError(f"{ICON_RUNTIME_MANIFEST_FILENAME} must expose icons.")
    names: list[str] = []
    for item in icons:
        if not isinstance(item, dict) or not isinstance(item.get("name"), str):
            raise ValueError(f"{ICON_RUNTIME_MANIFEST_FILENAME} has an invalid icon name.")
        names.append(item["name"])
    return tuple(names)


def catalog_core_icon_names() -> tuple[str, ...]:
    icons = icon_runtime_manifest().get("icons")
    if not isinstance(icons, list):
        raise ValueError(f"{ICON_RUNTIME_MANIFEST_FILENAME} must expose icons.")
    names = tuple(
        item["name"]
        for item in icons
        if isinstance(item, dict) and item.get("core") is True and isinstance(item.get("name"), str)
    )
    if len(names) != 60:
        raise ValueError(f"{ICON_RUNTIME_MANIFEST_FILENAME} must expose the 60 core icons.")
    return names


def catalog_icon_manifest_hash() -> str:
    value = icon_runtime_manifest().get("manifestHash")
    if not isinstance(value, str) or not value:
        raise ValueError(f"{ICON_RUNTIME_MANIFEST_FILENAME} must expose manifestHash.")
    return value


def catalog_icon_version() -> str:
    value = icon_runtime_manifest().get("iconCatalogVersion")
    if not isinstance(value, str) or not value:
        raise ValueError(f"{ICON_RUNTIME_MANIFEST_FILENAME} must expose iconCatalogVersion.")
    return value


@lru_cache(maxsize=1)
def style_tokens_export() -> dict[str, Any]:
    return _load_resource(STYLE_TOKENS_FILENAME)


def style_pack_choices() -> list[str]:
    packs = style_tokens_export().get("packs")
    if not isinstance(packs, dict) or not packs:
        raise ValueError(f"{STYLE_TOKENS_FILENAME} must expose packs.")
    return sorted(packs)


def catalog_component_names() -> list[str]:
    return list(catalog_schema()["components"])


def _catalog_component_metadata(definition: dict[str, Any]) -> dict[str, Any]:
    metadata = definition.get("metadata")
    if not isinstance(metadata, dict):
        return {}
    extensions = metadata.get("extensions")
    if not isinstance(extensions, dict):
        return {}
    littlepress = extensions.get("littlepress")
    return littlepress if isinstance(littlepress, dict) else {}


def catalog_component_role(component: str) -> str | None:
    definition = catalog_schema()["components"].get(component)
    if not isinstance(definition, dict):
        return None
    role = _catalog_component_metadata(definition).get("role")
    return str(role) if isinstance(role, str) else None


@lru_cache(maxsize=1)
def component_archetypes() -> dict[str, str]:
    mapping: dict[str, str] = {}
    for name, definition in catalog_schema()["components"].items():
        archetype = _catalog_component_metadata(definition).get("archetype")
        if isinstance(archetype, str):
            mapping[name] = archetype
    return mapping


def semantic_component_names() -> list[str]:
    """Semantic components, excluding the base components."""

    return [
        name
        for name in catalog_component_names()
        if _catalog_component_metadata(catalog_schema()["components"][name]).get("contractOwner")
        == SEMANTIC_CONTRACT_OWNER
    ]


def scrollable_component_names() -> frozenset[str]:
    """Components whose own viewport scrolls inside a fixed page."""

    return frozenset(
        name
        for name, definition in catalog_schema()["components"].items()
        if _catalog_component_metadata(definition).get("scrollable") is True
    )


def catalog_data_shapes(component: str) -> dict[str, Any]:
    definition = catalog_schema()["components"].get(component)
    if not isinstance(definition, dict):
        return {}
    shapes = _catalog_component_metadata(definition).get("dataShapes")
    return shapes if isinstance(shapes, dict) else {}


def catalog_uax31_violations(catalog: dict[str, Any] | None = None) -> list[str]:
    """Replicate the official UAX #31 identifier gate from A2UI's run_tests.py."""

    document = catalog or catalog_schema()
    violations: list[str] = []

    def walk(node: Any) -> None:
        if isinstance(node, dict):
            properties = node.get("properties")
            if isinstance(properties, dict):
                for property_name, sub_schema in properties.items():
                    if not property_name.isidentifier():
                        violations.append(f"property {property_name!r}")
                    walk(sub_schema)
            for key, value in node.items():
                if key != "properties" and isinstance(value, (dict, list)):
                    walk(value)
        elif isinstance(node, list):
            for item in node:
                walk(item)

    for name, definition in (document.get("components") or {}).items():
        if not name.isidentifier():
            violations.append(f"component {name!r}")
        walk(definition)
    for name, definition in (document.get("functions") or {}).items():
        candidate = name[1:] if name.startswith("@") else name
        if not candidate.isidentifier():
            violations.append(f"function {name!r}")
        walk(definition)
    return violations


__all__ = [
    "A2UI_CATALOG_ALIAS_URI",
    "A2UI_SPEC_BASE",
    "COMMON_TYPES_URI",
    "LAYOUT_CONTAINER_ROLE",
    "LITTLEPRESS_CATALOG_ID",
    "LITTLEPRESS_CATALOG_VERSION",
    "catalog_core_icon_names",
    "catalog_icon_manifest_hash",
    "catalog_icon_names",
    "catalog_icon_version",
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
]
