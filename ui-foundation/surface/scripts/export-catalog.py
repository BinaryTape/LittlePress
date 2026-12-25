"""Machine generation of the LittlePress A2UI v1.0 catalog extension.

ADR 0004 current v1 candidate pin:

- A2UI v1.0 outsources component validation to a ``catalog.json`` slot that the
  specification directory never ships. Declaring a custom catalog means writing
  a document that satisfies ``catalog_definition.json`` and
  registering it under ``https://a2ui.org/specification/v1_0/catalog.json``.
- The catalog structure is locked down: ``$defs`` may only hold
  ``anyComponent`` / ``anyFunction``, so components
  cannot share a helper fragment. Every Atlas component has to
  inline its own copy, which is exactly why this file exists instead of a
  hand-written schema.
- Entity names must satisfy UAX #31, so ``Family.variant`` is illegal on the
  wire. The Atlas exporter already ships ``a2uiComponent = Family_variant``.

Passive telemetry (``impression`` / ``visible_50`` / ``dwell``) has no place in
the A2UI envelope (ADR 0004 N1 pre-decision 1). It is carried here as component
metadata under ``ComponentDefinition.metadata.extensions.littlepress`` so
renderers can report canonical events through the LittlePress SDK channel.
"""

from __future__ import annotations

import argparse
from copy import deepcopy
import json
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator

LITTLEPRESS_CATALOG_ID = "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json"
# The product version an artifact stamps as `catalog.version` (docs/architecture/version-scheme.md).
# Mirrors `catalog.a2uiCatalogVersion` in the exported catalog; scripts/ci/tests keeps every copy equal.
LITTLEPRESS_CATALOG_VERSION = "1.0.0"
A2UI_SPEC_BASE = "https://a2ui.org/specification/v1_0/"
A2UI_CATALOG_ALIAS_URI = f"{A2UI_SPEC_BASE}catalog.json"
COMMON_TYPES_URI = f"{A2UI_SPEC_BASE}common_types.json"

FOUNDATION_ROOT = Path(__file__).resolve().parents[1]
CATALOG_ROOT = FOUNDATION_ROOT / "contracts/catalog"
COMPONENT_SCHEMA_PATH = CATALOG_ROOT / "component-definition.schema.json"
CATALOG_SOURCE_PATH = CATALOG_ROOT / "catalog.json"
DEFINITIONS_PATH = CATALOG_ROOT / "generated/component-definitions.json"
WIRE_CATALOG_PATH = CATALOG_ROOT / "generated/littlepress-atlas-catalog.json"
BASE_CATALOG_PATH = CATALOG_ROOT / "base-catalog.json"
ICON_RUNTIME_MANIFEST_PATH = CATALOG_ROOT / "generated/icon-runtime-manifest.json"
STYLE_TOKENS_PATH = CATALOG_ROOT / "generated/style-tokens.json"
PACKAGE_CATALOG_ROOT = FOUNDATION_ROOT / "python/src/littlepress_contracts/catalog"
PACKAGE_WIRE_CATALOG_PATH = PACKAGE_CATALOG_ROOT / "littlepress-atlas-catalog.json"
PACKAGE_BASE_CATALOG_PATH = PACKAGE_CATALOG_ROOT / "base-catalog.json"
CALCULATION_FUNCTIONS_PATH = CATALOG_ROOT / "calculation-functions.json"
PACKAGE_CALCULATION_FUNCTIONS_PATH = PACKAGE_CATALOG_ROOT / "calculation-functions.json"

# Passive exposure telemetry never travels through an A2UI Action. Everything
# else maps onto action_requested / action_outcome canonical events.
PASSIVE_TELEMETRY = frozenset(
    {
        "impression",
        "visible_50",
        "dwell",
        "offer_view",
        "segment_view",
        "segment_complete",
        "step_complete",
        "page_complete",
        "countdown_expire",
        "source_open",
    }
)

# Foundation owns every base primitive and its wire name. Atlas may enrich
# those public schemas with private design metadata, but never redefines them.
LAYOUT_CONTAINER_ROLE = "layout_container"
FOUNDATION_ROLE_KEY = "foundation"


def _ref(name: str) -> dict[str, Any]:
    return {"$ref": f"{COMMON_TYPES_URI}#/$defs/{name}"}


ATLAS_CONTRACT_REF_KEY = "$littlepressAtlasRef"
ATLAS_ICON_CONTRACT_REF = "iconNameOrBinding"

FALLBACK_PROPERTY: dict[str, Any] = {
    "type": "object",
    "description": (
        "LittlePress governance field. A2UI v1.0 has no fallback concept in the envelope, "
        "so degrade strategy rides on the catalog extension."
    ),
    "properties": {
        "strategy": {"type": "string", "enum": ["hide", "replace_with_text", "render_degraded"]},
        "text": {"type": "string"},
    },
    "required": ["strategy"],
    "additionalProperties": False,
}

VISIBLE_PROPERTY: dict[str, Any] = {
    "description": (
        "Conditional visibility for any component. Defaults to true; when false (literally or via "
        "a /data/ binding), the component renders nothing and drops out of the accessibility tree."
    ),
    "anyOf": [
        {"type": "boolean"},
        {
            "type": "object",
            "properties": {"path": {"type": "string", "minLength": 1, "pattern": "^/data/"}},
            "required": ["path"],
            "additionalProperties": False,
        },
    ],
}

CATALOG_FUNCTIONS: dict[str, Any] = {
    "openUrl": {
        "type": "object",
        "description": "Open a URL in the browser or a host-provided handler.",
        "returnType": "void",
        "allowedCallers": "rendererOnly",
        "requiresUserActivation": True,
        "properties": {
            "call": {"const": "openUrl"},
            "catalogId": {"type": "string"},
            "args": {
                "type": "object",
                "properties": {"url": _ref("DynamicString")},
                "required": ["url"],
                "additionalProperties": False,
            },
        },
        "required": ["call", "args"],
        "unevaluatedProperties": False,
    },
    "openHostAdapter": {
        "type": "object",
        "description": "Hand control to a host app adapter (player, comments, story reader).",
        "returnType": "void",
        "allowedCallers": "rendererOnly",
        "requiresUserActivation": True,
        "properties": {
            "call": {"const": "openHostAdapter"},
            "catalogId": {"type": "string"},
            "args": {
                "type": "object",
                "properties": {"adapter": {"type": "string"}, "ref": _ref("DynamicString")},
                "required": ["adapter"],
                "additionalProperties": False,
            },
        },
        "required": ["call", "args"],
        "unevaluatedProperties": False,
    },
    "formatDuration": {
        "type": "object",
        "description": "Format a millisecond duration into a localized short label.",
        "returnType": "string",
        "allowedCallers": "rendererOnly",
        "properties": {
            "call": {"const": "formatDuration"},
            "catalogId": {"type": "string"},
            "args": {
                "type": "object",
                "properties": {"ms": _ref("DynamicNumber")},
                "required": ["ms"],
                "additionalProperties": False,
            },
        },
        "required": ["call", "args"],
        "unevaluatedProperties": False,
    },
    "toggleLocalFlag": {
        "type": "object",
        "description": (
            "Flip a local boolean slot in the data model. Fills the v1.0 gap: the protocol has no "
            "client-local state primitive, so an expand toggle has nowhere else to live."
        ),
        "returnType": "void",
        "allowedCallers": "rendererOnly",
        "properties": {
            "call": {"const": "toggleLocalFlag"},
            "catalogId": {"type": "string"},
            "args": {
                "type": "object",
                "properties": {"path": {"type": "string", "minLength": 1, "pattern": "^/data/"}},
                "required": ["path"],
                "additionalProperties": False,
            },
        },
        "required": ["call", "args"],
        "unevaluatedProperties": False,
    },
    "setValue": {
        "type": "object",
        "description": (
            "Write a local scalar value into a writable /data/ slot in the surface data model "
            "on user tap."
        ),
        "returnType": "void",
        "allowedCallers": "rendererOnly",
        "requiresUserActivation": True,
        "properties": {
            "call": {"const": "setValue"},
            "catalogId": {"type": "string"},
            "args": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "minLength": 1, "pattern": "^/data/"},
                    "value": {"type": ["string", "number", "boolean", "null"]},
                },
                "required": ["path", "value"],
                "additionalProperties": False,
            },
        },
        "required": ["call", "args"],
        "unevaluatedProperties": False,
    },
    "copyText": {
        "type": "object",
        "description": "Copy a literal or /data/-bound string to the system clipboard on user tap.",
        "returnType": "void",
        "allowedCallers": "rendererOnly",
        "requiresUserActivation": True,
        "properties": {
            "call": {"const": "copyText"},
            "catalogId": {"type": "string"},
            "args": {
                "type": "object",
                "properties": {
                    "text": {
                        "anyOf": [
                            {"type": "string", "minLength": 1, "maxLength": 4096},
                            {
                                "type": "object",
                                "properties": {
                                    "path": {"type": "string", "minLength": 1, "pattern": "^/data/"}
                                },
                                "required": ["path"],
                                "additionalProperties": False,
                            },
                        ]
                    }
                },
                "required": ["text"],
                "additionalProperties": False,
            },
        },
        "required": ["call", "args"],
        "unevaluatedProperties": False,
    },
}

def _calculation_function_schemas(spec: dict[str, Any]) -> dict[str, Any]:
    """Translate the canonical fixed-function contract into A2UI catalog schemas."""

    dynamic_type = {
        "integer-source": "DynamicValue",
        "rational": "DynamicNumber",
        "currency": "DynamicString",
    }
    capability = spec.get("capability")
    rendered: dict[str, Any] = {}
    for function in spec.get("functions", []):
        name = function["name"]
        arguments = function["arguments"]
        rendered[name] = {
            "type": "object",
            "description": f"LittlePress {capability} fixed pure function {name}.",
            "returnType": "string" if function["return_type"] == "string" else "number",
            "allowedCallers": "rendererOnly",
            "properties": {
                "call": {"const": name},
                "catalogId": {"type": "string"},
                "args": {
                    "type": "object",
                    "properties": {
                        argument: _ref(dynamic_type[kind])
                        for argument, kind in arguments.items()
                    },
                    "required": list(arguments),
                    "additionalProperties": False,
                },
            },
            "required": ["call", "args"],
            "unevaluatedProperties": False,
        }
    return rendered


CATALOG_INSTRUCTIONS = (
    "LittlePress semantic components are editorial layout recipes, not atoms. Each component owns "
    "its internal composition and binds a whole block of structured data rather than a single "
    "string; the renderer holds the pen and the model only supplies governed data fields. No "
    "arbitrary font sizes, icons or chart DSLs: presentation belongs to the style pack. At most "
    "one PageHero_* per surface. Conversion colour is reserved for real conversion actions. "
    "Compliance disclosures (disclosureLabel / disclaimer) are schema fields, not footer decoration."
)


def _read_json(path: Path) -> dict[str, Any]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise ValueError(f"{path.relative_to(FOUNDATION_ROOT)} must contain a JSON object.")
    return payload


def _split_events(value: object) -> list[str]:
    if not value:
        return []
    return [part.strip() for part in str(value).split("·") if part.strip()]


def _wire_identity(definition: dict[str, Any]) -> tuple[str, str, str, str]:
    base = definition.get("baseCatalog")
    if isinstance(base, dict):
        wire_name = str(base["wire_name"])
        if definition.get("family"):
            family = str(definition["family"])
            variant = str(definition["name"])
            variant_source = "explicit"
        else:
            family = wire_name.removesuffix("_Default")
            variant = "Default"
            variant_source = "implicit"
        return wire_name, family, variant, variant_source
    family = str(definition.get("family") or definition["name"])
    variant = str(definition["name"] if definition.get("family") else "Default")
    safe = lambda value: "".join(character if character.isalnum() or character == "_" else "_" for character in value)
    return f"{safe(family)}_{safe(variant)}", family, variant, "explicit" if definition.get("family") else "implicit"


def load_component_sources() -> tuple[dict[str, Any], list[dict[str, Any]]]:
    manifest = _read_json(CATALOG_SOURCE_PATH)
    schema = _read_json(COMPONENT_SCHEMA_PATH)
    validator = Draft202012Validator(schema)
    definitions: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    seen_wire_names: set[str] = set()
    for relative in manifest.get("components", []):
        if not isinstance(relative, str):
            raise ValueError("catalog.json components must contain relative paths.")
        path = CATALOG_ROOT / relative
        definition = _read_json(path)
        errors = sorted(validator.iter_errors(definition), key=lambda error: list(error.absolute_path))
        if errors:
            raise ValueError(f"{relative}: {errors[0].message}")
        wire_name, _, _, _ = _wire_identity(definition)
        if wire_name in seen_wire_names:
            raise ValueError(f"Duplicate component wire name {wire_name!r}.")
        seen_wire_names.add(wire_name)
        identifier = definition.get("id")
        if isinstance(identifier, str):
            if identifier in seen_ids:
                raise ValueError(f"Duplicate component id {identifier!r}.")
            seen_ids.add(identifier)
        definitions.append(definition)
    if len(definitions) != 72:
        raise ValueError(f"catalog.json must list 72 component definitions; got {len(definitions)}.")
    return manifest, definitions


def build_definitions_export(
    manifest: dict[str, Any], definitions: list[dict[str, Any]]
) -> dict[str, Any]:
    role_labels = {entry["key"]: entry["label"] for entry in manifest["roleVocabulary"]}
    components: list[dict[str, Any]] = []
    for definition in definitions:
        wire_name, family, variant, variant_source = _wire_identity(definition)
        identifier = definition.get("id")
        role_key = definition.get("role")
        if not isinstance(identifier, str):
            # The three layout containers have no Atlas-facing public metadata.
            continue
        component: dict[str, Any] = {
            "id": f"{family}.{variant}",
            "a2uiComponent": wire_name,
            "atlasId": identifier,
            "family": family,
            "variant": variant,
            "variantSource": variant_source,
            "name": definition["name"],
            "nameCn": definition["cn"],
            "role": role_labels.get(role_key, role_key),
            "roleKey": role_key,
            "layer": "meta" if definition["type"] == "meta" else "semantic",
            "cluster": definition["cluster"],
            "archetype": definition["archetype"],
            "platforms": list(definition["platforms"]),
            "events": _split_events(definition.get("events")),
            "scrollability": deepcopy(definition.get("scrollability")),
            "printSize": deepcopy(definition.get("printSize")),
        }
        if definition.get("deprecated") is True:
            component["deprecated"] = True
        if isinstance(definition.get("contract"), dict):
            component["contract"] = deepcopy(definition["contract"])
        components.append(component)
    icon_manifest = _read_json(ICON_RUNTIME_MANIFEST_PATH)
    icons = icon_manifest.get("icons")
    if not isinstance(icons, list):
        raise ValueError("icon-runtime-manifest.json must expose icons.")
    return {
        "schemaVersion": "littlepress-component-definitions-v1",
        "catalog": deepcopy(manifest["catalog"]),
        "roleVocabulary": deepcopy(manifest["roleVocabulary"]),
        "icons": {
            "iconCatalogVersion": icon_manifest["iconCatalogVersion"],
            "manifestHash": icon_manifest["manifestHash"],
            "coreNames": [entry["name"] for entry in icons if entry.get("core") is True],
            "names": [entry["name"] for entry in icons],
        },
        "components": components,
    }


def atlas_export() -> dict[str, Any]:
    # Keep the old local name inside the byte-compatible builder below.
    return _DEFINITIONS_EXPORT


def atlas_icon_names() -> tuple[str, ...]:
    names = atlas_export()["icons"]["names"]
    if not isinstance(names, list) or not names or not all(isinstance(name, str) for name in names):
        raise ValueError("component-definitions.json must expose the runtime icon names.")
    return tuple(names)


def atlas_core_icon_names() -> tuple[str, ...]:
    names = atlas_export()["icons"]["coreNames"]
    if not isinstance(names, list) or len(names) != 60 or not all(isinstance(name, str) for name in names):
        raise ValueError("component-definitions.json must expose the 60 core icon names.")
    return tuple(names)


def _atlas_icon_property_schema() -> dict[str, Any]:
    return {
        "oneOf": [
            {"type": "string", "enum": list(atlas_icon_names())},
            _ref("DataBinding"),
        ]
    }


def _expand_contract_references(value: Any, *, component: str) -> Any:
    """Expand the small set of controlled references allowed in source contracts."""

    if isinstance(value, list):
        return [_expand_contract_references(item, component=component) for item in value]
    if not isinstance(value, dict):
        return deepcopy(value)
    if ATLAS_CONTRACT_REF_KEY in value:
        if set(value) != {ATLAS_CONTRACT_REF_KEY}:
            raise ValueError(
                f"Atlas component {component!r} contract reference must not have sibling fields."
            )
        reference = value[ATLAS_CONTRACT_REF_KEY]
        if reference != ATLAS_ICON_CONTRACT_REF:
            raise ValueError(
                f"Atlas component {component!r} has unknown contract reference {reference!r}."
            )
        return _atlas_icon_property_schema()
    return {
        key: _expand_contract_references(item, component=component) for key, item in value.items()
    }


def _component_contract(
    entry: dict[str, Any],
) -> tuple[dict[str, dict[str, Any]], list[str], dict[str, dict[str, Any]]]:
    """Read and validate the Atlas-owned wire contract carried by one source entry."""

    name = str(entry["a2uiComponent"])
    contract = entry.get("contract")
    if not isinstance(contract, dict):
        raise ValueError(f"Atlas component {name!r} is missing contract.")
    expected_fields = {"properties", "required", "dataShapes"}
    if set(contract) != expected_fields:
        missing = sorted(expected_fields - set(contract))
        unexpected = sorted(set(contract) - expected_fields)
        details = []
        if missing:
            details.append("missing " + ", ".join(missing))
        if unexpected:
            details.append("unexpected " + ", ".join(unexpected))
        raise ValueError(
            f"Atlas component {name!r} has invalid contract fields: {'; '.join(details)}."
        )

    raw_properties = contract["properties"]
    if not isinstance(raw_properties, dict):
        raise ValueError(f"Atlas component {name!r} contract properties must be an object.")
    reserved = sorted({"component", "fallback", "visible"}.intersection(raw_properties))
    if reserved:
        raise ValueError(
            f"Atlas component {name!r} contract must not redefine reserved properties: "
            + ", ".join(reserved)
        )
    properties: dict[str, dict[str, Any]] = {}
    for property_name, raw_schema in raw_properties.items():
        if not isinstance(property_name, str) or not property_name:
            raise ValueError(f"Atlas component {name!r} has an invalid contract property name.")
        schema = _expand_contract_references(raw_schema, component=name)
        if not isinstance(schema, dict):
            raise ValueError(
                f"Atlas component {name!r} property {property_name!r} schema must be an object."
            )
        properties[property_name] = schema

    raw_required = contract["required"]
    if (
        not isinstance(raw_required, list)
        or not all(isinstance(item, str) and item for item in raw_required)
        or len(set(raw_required)) != len(raw_required)
    ):
        raise ValueError(
            f"Atlas component {name!r} contract required must contain unique property names."
        )
    required = list(raw_required)
    if "component" not in required:
        raise ValueError(f"Atlas component {name!r} contract must require component.")
    unknown_required = sorted(set(required) - {"component", *properties})
    if unknown_required:
        raise ValueError(
            f"Atlas component {name!r} contract requires unknown properties: "
            + ", ".join(unknown_required)
        )

    raw_data_shapes = contract["dataShapes"]
    if not isinstance(raw_data_shapes, dict):
        raise ValueError(f"Atlas component {name!r} contract dataShapes must be an object.")
    data_shapes: dict[str, dict[str, Any]] = {}
    for property_name, raw_schema in raw_data_shapes.items():
        if property_name not in properties:
            raise ValueError(
                f"Atlas component {name!r} declares dataShapes for unknown property "
                f"{property_name!r}."
            )
        schema = _expand_contract_references(raw_schema, component=name)
        if not isinstance(schema, dict):
            raise ValueError(
                f"Atlas component {name!r} dataShapes entry {property_name!r} must be an object."
            )
        data_shapes[property_name] = schema
    return properties, required, data_shapes


def _parse_telemetry(events: list[str] | None) -> list[dict[str, Any]]:
    """Normalize the Atlas event vocabulary into machine-readable telemetry."""

    parsed: list[dict[str, Any]] = []
    seen: set[str] = set()
    for raw_event in events or []:
        for chunk in str(raw_event).split("/"):
            token = chunk.strip()
            if not token:
                continue
            context: str | None = None
            if token.endswith(")") and "(" in token:
                name, _, remainder = token.partition("(")
                context = remainder[:-1].strip() or None
                token = name.strip()
            if token in seen:
                continue
            seen.add(token)
            entry: dict[str, Any] = {
                "event": token,
                "kind": "passive" if token in PASSIVE_TELEMETRY else "interactive",
            }
            if context:
                entry["context"] = context
            parsed.append(entry)
    return parsed


def _atlas_metadata(
    entry: dict[str, Any],
    *,
    data_shapes: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    telemetry = _parse_telemetry(entry.get("events"))
    metadata: dict[str, Any] = {
        "atlasId": entry.get("atlasId"),
        "atlasName": entry.get("id"),
        "family": entry.get("family"),
        "variant": entry.get("variant"),
        "role": entry.get("role"),
        "cluster": entry.get("cluster"),
        "layer": entry.get("layer"),
        "archetype": str(entry.get("archetype") or "text_section"),
        "roleKey": entry.get("roleKey"),
        "contractOwner": "atlas",
        "source": "littlepress_atlas.catalog",
        "telemetry": {
            "channel": "littlepress_sdk",
            "note": (
                "Passive exposure telemetry has no A2UI Action equivalent; renderers report these "
                "through the LittlePress SDK analytics channel, never through the protocol envelope."
            ),
            "events": telemetry,
        },
    }
    if data_shapes:
        metadata["dataShapes"] = deepcopy(data_shapes)
    scroll = entry.get("scrollability")
    if isinstance(scroll, dict) and scroll.get("scrollable") is True:
        metadata["scrollable"] = True
        metadata["scrollAxis"] = str(scroll.get("axis") or "unknown")
        metadata["scrollableProvenance"] = str(scroll.get("provenance") or "declared")
        metadata["scrollableSource"] = "atlas/catalog"
    print_size = entry.get("printSize")
    if isinstance(print_size, dict):
        # D-30 widget sizes: renderers enforce these (crop/clamp/fixed boxes),
        # and the engine looks demand up from the same Foundation definition.
        metadata["printSize"] = deepcopy(print_size)
    return metadata


def _component_schema(entry: dict[str, Any]) -> dict[str, Any]:
    if entry.get("roleKey") == FOUNDATION_ROLE_KEY:
        raise ValueError("Foundation components must be generated from the Foundation catalog.")
    name = str(entry["a2uiComponent"])
    contract_properties, required, data_shapes = _component_contract(entry)

    properties: dict[str, Any] = {"component": {"const": name}}
    for property_name in sorted(contract_properties):
        properties[property_name] = deepcopy(contract_properties[property_name])
    properties.setdefault("fallback", deepcopy(FALLBACK_PROPERTY))
    properties.setdefault("visible", deepcopy(VISIBLE_PROPERTY))

    metadata = _atlas_metadata(entry, data_shapes=data_shapes)

    description_bits = [
        f"Atlas {entry.get('atlasId')} {entry.get('id')}",
        str(entry.get("name") or ""),
        f"{entry.get('role')} · cluster {entry.get('cluster')}",
    ]
    description = " · ".join(bit for bit in description_bits if bit)

    return {
        "type": "object",
        "description": description,
        "metadata": {"extensions": {"littlepress": metadata}},
        "properties": properties,
        "required": required,
    }


def _foundation_component_schema(
    component: dict[str, Any],
    atlas_entry: dict[str, Any] | None,
) -> dict[str, Any]:
    """Build one wire schema from the Foundation-owned component contract."""

    foundation_name = str(component["name"])
    name = str(component["wire_name"])
    properties: dict[str, Any] = {"component": {"const": name}}
    props_schema = component.get("props_schema")
    if not isinstance(props_schema, dict):
        raise ValueError(f"Foundation component {foundation_name!r} has no props_schema.")
    source_properties = props_schema.get("properties")
    if not isinstance(source_properties, dict):
        raise ValueError(f"Foundation component {foundation_name!r} has no properties.")
    def wire_property(value: Any) -> Any:
        if isinstance(value, list):
            return [wire_property(child) for child in value]
        if not isinstance(value, dict):
            return value
        if value == {"$ref": "#/$defs/functionCall"}:
            return _ref("FunctionCall")
        return {key: wire_property(child) for key, child in value.items()}

    for property_name in sorted(source_properties):
        properties[property_name] = wire_property(source_properties[property_name])
    if atlas_entry is not None:
        icon_property = {
            "oneOf": [
                {"type": "string", "enum": list(atlas_icon_names())},
                _ref("DataBinding"),
            ]
        }
        for property_name in ("name", "leadingIcon", "trailingIcon"):
            if property_name in properties and (
                foundation_name == "lp.icon" or property_name != "name"
            ):
                properties[property_name] = deepcopy(icon_property)
    properties.setdefault("fallback", deepcopy(FALLBACK_PROPERTY))
    properties.setdefault("visible", deepcopy(VISIBLE_PROPERTY))

    if atlas_entry is None:
        metadata: dict[str, Any] = {
            "atlasId": None,
            "atlasName": foundation_name,
            "family": name.removesuffix("_Default"),
            "variant": "Default",
            "role": LAYOUT_CONTAINER_ROLE,
            "cluster": "layout",
            "layer": "layout",
            "archetype": None,
            "roleKey": FOUNDATION_ROLE_KEY,
            "telemetry": {"channel": "littlepress_sdk", "events": []},
        }
    else:
        metadata = _atlas_metadata(atlas_entry)
    metadata.update(
        {
            "contractOwner": "ui-foundation",
            "foundationName": foundation_name,
            "source": "littlepress_contracts.catalog",
            "rendererFallback": component.get("fallback"),
        }
    )
    if LAYOUT_CONTAINER_ROLE == metadata.get("role"):
        metadata["budget"] = "excluded_from_semantic_component_budget"

    return {
        "type": "object",
        "description": f"Foundation base primitive {foundation_name} ({name})",
        "metadata": {"extensions": {"littlepress": metadata}},
        "properties": properties,
        "required": ["component", *list(props_schema.get("required") or [])],
    }


def build_catalog_schema() -> dict[str, Any]:
    """Generate the full LittlePress catalog extension from the Atlas export."""

    export = atlas_export()
    entries = export.get("components")
    if not isinstance(entries, list) or not entries:
        raise ValueError("catalog-extension.json must expose a non-empty components list.")

    components: dict[str, Any] = {}
    foundation_metadata: dict[str, dict[str, Any]] = {}
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        name = str(entry.get("a2uiComponent") or "")
        if not name:
            raise ValueError(f"Atlas component {entry.get('id')!r} is missing a2uiComponent.")
        if name in components or name in foundation_metadata:
            raise ValueError(f"Duplicate a2uiComponent name {name!r} in the Atlas export.")
        if entry.get("roleKey") == FOUNDATION_ROLE_KEY:
            foundation_metadata[name] = entry
        else:
            components[name] = _component_schema(entry)

    foundation_components = [
        definition["baseCatalog"]
        for definition in _SOURCE_DEFINITIONS
        if isinstance(definition.get("baseCatalog"), dict)
    ]
    for component in foundation_components:
        name = str(component["wire_name"])
        if name in components:
            raise ValueError(
                f"Foundation component {name!r} collides with an Atlas component name."
            )
        components[name] = _foundation_component_schema(
            component,
            foundation_metadata.pop(name, None),
        )
    if foundation_metadata:
        raise ValueError(
            "Atlas foundation metadata has no Foundation contract: "
            + ", ".join(sorted(foundation_metadata))
        )

    # The mark sits on the definition, so Foundation and Atlas components both carry it here.
    for definition in _SOURCE_DEFINITIONS:
        if definition.get("deprecated") is True:
            components[_wire_identity(definition)[0]]["deprecated"] = True

    # Current v1 composition constraints are catalog metadata. Every component
    # may be the implicit Surface root or live under a declared container; only
    # schemas with a child slot may themselves own children.
    container_names = sorted(
        name
        for name, definition in components.items()
        if isinstance(definition.get("properties"), dict)
        and any(slot in definition["properties"] for slot in ("child", "children"))
    )
    all_names = sorted(components)
    for definition in components.values():
        definition["allowedParents"] = ["Surface", *container_names]
        properties = definition.get("properties")
        is_container = isinstance(properties, dict) and any(
            slot in properties for slot in ("child", "children")
        )
        definition["allowedChildren"] = all_names if is_container else []

    raw_catalog_meta = export.get("catalog")
    catalog_meta: dict[str, Any] = raw_catalog_meta if isinstance(raw_catalog_meta, dict) else {}
    catalog_id = str(catalog_meta.get("a2uiCatalogId") or LITTLEPRESS_CATALOG_ID)

    return {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$id": catalog_id,
        "protocolVersion": "1.0",
        "title": "LittlePress Atlas Catalog Extension (A2UI v1.0)",
        "description": (
            "Generated from ui-foundation/surface/contracts/catalog component definitions by "
            "ui-foundation/surface/scripts/export-catalog.py. Do not edit by hand: fix the "
            "Foundation catalog source, then run the Foundation catalog exporter."
        ),
        "catalogId": catalog_id,
        "instructions": CATALOG_INSTRUCTIONS,
        "components": components,
        "functions": deepcopy(CATALOG_FUNCTIONS),
        "$defs": {
            "anyComponent": {
                "oneOf": [{"$ref": f"#/components/{name}"} for name in components],
                "discriminator": {"propertyName": "component"},
            },
            "anyFunction": {
                "oneOf": [{"$ref": f"#/functions/{name}"} for name in CATALOG_FUNCTIONS]
            },
        },
    }


def rendered_json(payload: dict[str, Any]) -> str:
    return f"{json.dumps(payload, ensure_ascii=False, indent=2)}\n"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    global _SOURCE_MANIFEST, _SOURCE_DEFINITIONS, _DEFINITIONS_EXPORT
    _SOURCE_MANIFEST, _SOURCE_DEFINITIONS = load_component_sources()
    _DEFINITIONS_EXPORT = build_definitions_export(_SOURCE_MANIFEST, _SOURCE_DEFINITIONS)
    calculation_spec = _read_json(CALCULATION_FUNCTIONS_PATH)
    CATALOG_FUNCTIONS.update(_calculation_function_schemas(calculation_spec))
    base_components = []
    for definition in _SOURCE_DEFINITIONS:
        if isinstance(definition.get("baseCatalog"), dict):
            component = deepcopy(definition["baseCatalog"])
            props_schema = component.get("props_schema")
            if isinstance(props_schema, dict) and isinstance(props_schema.get("properties"), dict):
                props_schema["properties"].setdefault("visible", deepcopy(VISIBLE_PROPERTY))
            base_components.append(component)
    base_catalog = {
        **deepcopy(_SOURCE_MANIFEST["baseCatalog"]),
        "components": base_components,
    }
    wire_catalog = build_catalog_schema()
    targets = {
        DEFINITIONS_PATH: rendered_json(_DEFINITIONS_EXPORT),
        BASE_CATALOG_PATH: rendered_json(base_catalog),
        WIRE_CATALOG_PATH: rendered_json(wire_catalog),
        PACKAGE_BASE_CATALOG_PATH: rendered_json(base_catalog),
        PACKAGE_WIRE_CATALOG_PATH: rendered_json(wire_catalog),
        PACKAGE_CALCULATION_FUNCTIONS_PATH: CALCULATION_FUNCTIONS_PATH.read_text(encoding="utf-8"),
        PACKAGE_CATALOG_ROOT / ICON_RUNTIME_MANIFEST_PATH.name: ICON_RUNTIME_MANIFEST_PATH.read_text(
            encoding="utf-8"
        ),
        PACKAGE_CATALOG_ROOT / STYLE_TOKENS_PATH.name: STYLE_TOKENS_PATH.read_text(encoding="utf-8"),
    }
    if args.check:
        stale = [path for path, content in targets.items() if not path.is_file() or path.read_text(encoding="utf-8") != content]
        if stale:
            for path in stale:
                print(f"stale Foundation catalog artifact: {path.relative_to(FOUNDATION_ROOT)}")
            return 1
        print(f"[export-catalog] checked {len(_SOURCE_DEFINITIONS)} component definitions, base catalog and wire catalog")
        return 0
    for path, content in targets.items():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
    print(f"[export-catalog] wrote {len(_SOURCE_DEFINITIONS)} component definitions, base catalog and wire catalog")
    return 0


_SOURCE_MANIFEST: dict[str, Any] = {}
_SOURCE_DEFINITIONS: list[dict[str, Any]] = []
_DEFINITIONS_EXPORT: dict[str, Any] = {}


if __name__ == "__main__":
    raise SystemExit(main())
