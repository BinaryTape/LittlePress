#!/usr/bin/env python3
"""Validate business-owned Atlas records, ownership, and local references."""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import json
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator
from littlepress_atlas import (
    A2UI_CATALOG_ALIAS_URI,
    COMMON_TYPES_URI,
    atlas_icon_names,
)
from littlepress_foundation.catalog import base_catalog_manifest
from littlepress_foundation.contracts.a2ui import load_a2ui_schemas
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012

REPO_ROOT = Path(__file__).resolve().parents[2]
FOUNDATION_DEFINITIONS = (
    REPO_ROOT / "ui-foundation/surface/contracts/catalog/generated/component-definitions.json"
)


def public_definitions_by_id() -> dict[str, dict[str, Any]]:
    """Load the Foundation export that Atlas knowledge records join by stable id."""

    exported = json.loads(FOUNDATION_DEFINITIONS.read_text(encoding="utf-8"))
    return {entry["atlasId"]: entry for entry in exported["components"]}


def merge_public_definition(
    knowledge: dict[str, Any],
    public_by_id: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Join one Atlas knowledge record with its Foundation-owned public fields."""

    definitions = public_by_id or public_definitions_by_id()
    definition = definitions.get(knowledge["id"])
    if definition is None:
        raise ValueError(f"Atlas knowledge {knowledge['id']} has no Foundation definition")
    return {
        **knowledge,
        "id": definition["atlasId"],
        **({"family": definition["family"]} if definition["variantSource"] == "explicit" else {}),
        "role": definition["roleKey"],
        "name": definition["name"],
        "cn": definition["nameCn"],
        "type": definition["layer"],
        "cluster": definition["cluster"],
        "archetype": definition["archetype"],
        "platforms": definition["platforms"],
        "events": " · ".join(definition["events"]),
        **(
            {"scrollability": definition["scrollability"]}
            if definition.get("scrollability")
            else {}
        ),
        **({"printSize": definition["printSize"]} if definition.get("printSize") else {}),
        **({"contract": definition["contract"]} if definition.get("contract") else {}),
    }


#: Every usage entry carries these two; they frame the node and are not component props.
_USAGE_FRAME_KEYS = frozenset({"id", "component"})
#: Container slots whose string values name other usage entries.
_CHILD_SLOTS = ("child", "children")
_ATLAS_REF_KEY = "$littlepressAtlasRef"


def _a2ui_registry() -> Registry:
    """The pinned A2UI schema suite, so `$ref`s into common_types.json resolve offline.

    Built from the Foundation-owned vendored bytes the same way the Foundation envelope
    validator and Generation Core build theirs (the only ready-made registry is private to
    Foundation): the ECMAScript Unicode pattern Python cannot compile is approximated, and
    catalog.json gets a permissive stand-in because each component schema is checked on
    its own here rather than through a whole catalog.
    """

    resources: list[tuple[str, Resource]] = []
    for payload in load_a2ui_schemas().values():
        if payload.get("$id") == COMMON_TYPES_URI:
            extensions = payload.get("$defs", {}).get("Extensions", {})
            patterns = extensions.get("patternProperties")
            if isinstance(patterns, dict) and patterns:
                value_schema = next(iter(patterns.values()))
                extensions["patternProperties"] = {r"^(?:[^\W\d]|_)\w*$": value_schema}
        uri = payload.get("$id")
        if isinstance(uri, str) and uri:
            resources.append(
                (uri, Resource.from_contents(payload, default_specification=DRAFT202012))
            )
    permissive_catalog = {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$id": A2UI_CATALOG_ALIAS_URI,
        "$defs": {
            "anyComponent": {"type": "object", "required": ["component"]},
            "anyFunction": {
                "type": "object",
                "required": ["call"],
                "properties": {"call": {"type": "string", "not": {"const": "@index"}}},
            },
        },
    }
    resources.append(
        (
            A2UI_CATALOG_ALIAS_URI,
            Resource.from_contents(permissive_catalog, default_specification=DRAFT202012),
        )
    )
    return Registry().with_resources(resources)


def _expand_atlas_refs(value: Any, icons: list[str]) -> Any:
    """Replace the one controlled Atlas reference with the schema the catalog exports."""

    if isinstance(value, list):
        return [_expand_atlas_refs(item, icons) for item in value]
    if not isinstance(value, dict):
        return value
    if _ATLAS_REF_KEY in value:
        return {
            "oneOf": [
                {"type": "string", "enum": icons},
                {"$ref": f"{COMMON_TYPES_URI}#/$defs/DataBinding"},
            ]
        }
    return {key: _expand_atlas_refs(item, icons) for key, item in value.items()}


@dataclass(frozen=True)
class DocsContext:
    """What `docs` is checked against: every component's property schema, by wire name."""

    #: Wire name -> (property schemas, required property names), `component` excluded.
    properties: dict[str, tuple[dict[str, Any], list[str]]]
    #: Wire name -> Atlas contract dataShapes, icon references already expanded.
    data_shapes: dict[str, dict[str, Any]]
    registry: Registry

    def validator(self, schema: dict[str, Any]) -> Draft202012Validator:
        return Draft202012Validator(schema, registry=self.registry)


def build_docs_context(components: list[dict[str, Any]]) -> DocsContext:
    """Foundation props come from the Foundation catalog, Atlas props from each contract."""

    icons = list(atlas_icon_names())
    properties: dict[str, tuple[dict[str, Any], list[str]]] = {}
    for component in base_catalog_manifest().components:
        schema = component.model_dump(mode="json")["props_schema"]
        properties[str(component.wire_name)] = (
            schema.get("properties", {}),
            list(schema.get("required", [])),
        )
    data_shapes: dict[str, dict[str, Any]] = {}
    for component in components:
        contract = component.get("contract")
        if not contract:
            continue
        name = _wire_name(component)
        properties[name] = (
            _expand_atlas_refs(contract["properties"], icons),
            [item for item in contract["required"] if item != "component"],
        )
        data_shapes[name] = _expand_atlas_refs(contract["dataShapes"], icons)
    return DocsContext(properties=properties, data_shapes=data_shapes, registry=_a2ui_registry())


def _wire_name(component: dict[str, Any]) -> str:
    family = component.get("family", component["name"])
    return f"{family}_{component['name'] if 'family' in component else 'Default'}"


def _resolve_pointer(data: Any, pointer: str) -> tuple[bool, Any]:
    """Resolve an absolute JSON Pointer; `(False, None)` when any step is missing."""

    if not pointer.startswith("/"):
        return False, None
    node = data
    for raw in pointer[1:].split("/"):
        part = raw.replace("~1", "/").replace("~0", "~")
        if isinstance(node, dict) and part in node:
            node = node[part]
        elif isinstance(node, list) and part.isdigit() and int(part) < len(node):
            node = node[int(part)]
        else:
            return False, None
    return True, node


def _bindings(value: Any) -> list[str]:
    """Every `{"path": …}` binding inside one property value."""

    if isinstance(value, dict):
        if set(value) == {"path"} and isinstance(value["path"], str):
            return [value["path"]]
        return [path for item in value.values() for path in _bindings(item)]
    if isinstance(value, list):
        return [path for item in value for path in _bindings(item)]
    return []


def _schema_errors(validator: Draft202012Validator, value: Any, where: str) -> list[str]:
    errors = []
    for error in sorted(validator.iter_errors(value), key=lambda item: list(item.absolute_path)):
        pointer = "/".join(str(part) for part in error.absolute_path)
        errors.append(f"{where}{'/' + pointer if pointer else ''}: {error.message}")
    return errors


def docs_errors(component: dict[str, Any], context: DocsContext) -> list[str]:
    """Every problem with one record's `docs`, so an author can fix them in one pass.

    The shape of `docs` itself (both languages present, no unknown fields) is the source
    schema's job; this checks what a schema cannot: that the props table names exactly the
    component's properties, and that the usage example is a real, fully bound artifact.
    """

    docs = component.get("docs")
    if docs is None:
        return []
    identity = component["id"]
    name = _wire_name(component)
    if name not in context.properties:
        return [f"{identity}: no Foundation or Atlas schema for {name}, so docs cannot be checked"]
    errors: list[str] = []
    properties, _ = context.properties[name]

    expected = set(properties) - _USAGE_FRAME_KEYS - {"visible"}
    missing = sorted(expected - set(docs["props"]))
    unknown = sorted(set(docs["props"]) - (set(properties) - _USAGE_FRAME_KEYS))
    if missing:
        errors.append(f"{identity}: docs.props is missing schema properties {missing}")
    if unknown:
        errors.append(f"{identity}: docs.props names properties the schema does not have {unknown}")
    for prop, entry in docs["props"].items():
        if prop not in properties or "default" not in entry:
            continue
        default = entry["default"]
        errors.extend(
            _schema_errors(
                context.validator(properties[prop]),
                default,
                f"{identity}: docs.props.{prop}.default",
            )
        )
        declared = properties[prop].get("default")
        if declared is not None and declared != default:
            errors.append(
                f"{identity}: docs.props.{prop}.default {default!r} contradicts the schema "
                f"default {declared!r}"
            )

    usage = docs["usage"]
    entries = usage["components"]
    data = usage["data"]
    if entries[0]["component"] != name:
        errors.append(
            f"{identity}: docs.usage.components[0] must be {name}, not {entries[0]['component']}"
        )
    ids = [entry["id"] for entry in entries]
    duplicates = sorted({item for item in ids if ids.count(item) > 1})
    if duplicates:
        errors.append(f"{identity}: docs.usage has duplicate ids {duplicates}")
    referenced: set[str] = set()
    for index, entry in enumerate(entries):
        where = f"{identity}: docs.usage.components[{index}] ({entry['id']})"
        wire = entry["component"]
        if wire not in context.properties:
            errors.append(f"{where}: unknown component {wire}")
            continue
        props = {key: value for key, value in entry.items() if key not in _USAGE_FRAME_KEYS}
        entry_properties, required = context.properties[wire]
        schema = {
            "type": "object",
            "properties": entry_properties,
            "required": required,
            "additionalProperties": False,
        }
        errors.extend(_schema_errors(context.validator(schema), props, where))
        for slot in _CHILD_SLOTS:
            children = props.get(slot)
            names = [children] if isinstance(children, str) else children
            if not isinstance(names, list):
                continue
            for child in names:
                referenced.add(child)
                if child not in ids:
                    errors.append(f"{where}: {slot} names {child!r}, which is not a usage entry")
        for prop, value in props.items():
            for path in _bindings(value):
                found, _ = _resolve_pointer(data, path)
                if not found:
                    errors.append(f"{where}: {prop} binds {path!r}, which usage.data lacks")
        for prop, shape in context.data_shapes.get(wire, {}).items():
            if prop not in props:
                continue
            value = props[prop]
            if isinstance(value, dict) and set(value) == {"path"}:
                found, value = _resolve_pointer(data, value["path"])
                if not found:
                    continue  # Already reported as an unresolved binding.
            errors.extend(_schema_errors(context.validator(shape), value, f"{where}: {prop} data"))
    orphans = [item for item in ids[1:] if item not in referenced]
    if orphans:
        errors.append(f"{identity}: docs.usage entries no other entry uses as a child {orphans}")
    return errors


def en_sibling_errors(component: dict[str, Any]) -> list[str]:
    """Check that localized catalog prose has matching English fields for Atlas Lab.

    The English view reads `descEn`, `titleEn`, and `noteEn`. Those fields are required
    when the corresponding localized text is present.
    """

    identity = component["id"]
    errors: list[str] = []
    if component.get("desc") and not component.get("descEn"):
        errors.append(f"{identity}: desc has no descEn")
    for index, example in enumerate(component.get("examples", [])):
        where = f"{identity}: examples[{index}]"
        if example.get("title") and not example.get("titleEn"):
            errors.append(f"{where}: title has no titleEn")
        if example.get("note") and not example.get("noteEn"):
            errors.append(f"{where}: note has no noteEn")
    return errors


def check_docs_complete(missing: list[str]) -> None:
    """The completeness rule: every component the Lab lists has a reference page.

    Kept apart from the per-record checks, which always run, so the gate can stay green
    while pages are still being written; `--require-docs` turns this one on.
    """

    if missing:
        raise ValueError(f"Components the Lab lists without docs ({len(missing)}): {missing}")


def validate_sources(root: Path, *, require_docs: bool = False) -> dict[str, int]:
    root = root.resolve()

    def local(name: str) -> Path:
        candidate = (root / name).resolve()
        if Path(name).is_absolute() or not candidate.is_relative_to(root):
            raise ValueError(f"Source escapes Atlas: {name}")
        if not candidate.is_file():
            raise ValueError(f"Missing source: {name}")
        return candidate

    def read(name: str) -> Any:
        return json.loads(local(name).read_text())

    manifest = read("sources.json")
    if manifest["schemaVersion"] != "atlas-business-sources-v3":
        raise ValueError("Unsupported source manifest version")
    if "components" in manifest:
        raise ValueError("Business records belong in owner manifests")
    source_manifests = manifest["manifests"]
    if len(set(source_manifests)) != len(source_manifests):
        raise ValueError("Duplicate owner manifest")
    # Samples and layouts left Atlas on 2026-09-19; owner manifests register components only.
    components: list[str] = []
    for filename in source_manifests:
        owner = read(filename)
        owner_root = local(filename).parent
        if owner["schemaVersion"] != "atlas-owner-sources-v2":
            raise ValueError(f"Unsupported owner manifest: {filename}")
        for relative in owner["components"]:
            if (
                Path(relative).is_absolute()
                or "\\" in relative
                or any(part in ("", ".", "..") for part in relative.split("/"))
            ):
                raise ValueError(f"Invalid owner source path: {relative}")
            source = (owner_root / relative).resolve()
            if not source.is_relative_to(owner_root):
                raise ValueError(f"Source escapes owner: {relative}")
            name = source.relative_to(root).as_posix()
            local(name)
            if name in components:
                raise ValueError(f"Duplicate source file: {name}")
            components.append(name)
    validator = Draft202012Validator(read("component-source.schema.json"))
    public_by_id = public_definitions_by_id()
    ids: set[str] = set()
    names: set[str] = set()
    records: list[dict[str, Any]] = []
    for filename in components:
        knowledge = read(filename)
        validator.validate(knowledge)
        component = merge_public_definition(knowledge, public_by_id)
        records.append(component)
        identity = component["id"]
        name = (
            component.get("family", component["name"])
            + "_"
            + (component["name"] if "family" in component else "Default")
        )
        if identity in ids or name in names:
            raise ValueError(f"Duplicate component: {identity} / {name}")
        ids.add(identity)
        names.add(name)
        is_foundation = component["role"] == "foundation"
        if filename.startswith("foundation-guidance/") != is_foundation:
            raise ValueError(f"Incorrect Foundation ownership: {filename}")
        contract = component.get("contract")
        if contract:
            for required in contract["required"]:
                if required != "component" and required not in contract["properties"]:
                    raise ValueError(f"Unknown required property {identity}.{required}")
        for example in component["examples"]:
            for key in ("htmlFile", "previewHtmlFile"):
                if key in example:
                    local(example[key])
    if len(records) != len(public_by_id):
        raise ValueError(
            f"Atlas has {len(records)} knowledge records for {len(public_by_id)} Foundation definitions"
        )
    widget = read(manifest["widget"])
    for identity in widget["componentRefs"]:
        if identity not in ids:
            raise ValueError(f"Unknown Widget component: {identity}")
    navigation = read(manifest["browseNavigation"])
    declared = {*components, manifest["widget"], *source_manifests}
    scope_sources = [entry["source"] for entry in navigation["destinations"] if "source" in entry]
    declared.update(scope_sources)
    for source in scope_sources:
        refs = read(source)["componentRefs"]
        if len(refs) != len(set(refs)) or not set(refs) <= ids:
            raise ValueError(f"Invalid browse componentRefs: {source}")
    actual = {
        p.relative_to(root).as_posix()
        for folder in ["widget", "long-form", "flow", "content-components", "foundation-guidance"]
        for p in (root / folder).rglob("*.json")
    }
    if declared != actual:
        raise ValueError(f"Unregistered or missing business sources: {sorted(actual ^ declared)}")
    for entry in read("assets/manifest.json")["assets"]:
        local(entry["path"])
        provenance = entry.get("sourceRecord")
        if provenance and not provenance.startswith("docs/brand/"):
            local(provenance)
        elif provenance and not (root.parent.parent / provenance).is_file():
            raise ValueError(f"Missing brand provenance: {provenance}")
    # Reference pages: a record that has one must be right; whether every record has one
    # is the separate completeness rule.
    context = build_docs_context(records)
    docs_problems = [problem for record in records for problem in docs_errors(record, context)]
    if docs_problems:
        raise ValueError("Invalid component docs:\n- " + "\n- ".join(docs_problems))
    en_problems = [problem for record in records for problem in en_sibling_errors(record)]
    if en_problems:
        raise ValueError("Missing English sibling fields:\n- " + "\n- ".join(en_problems))
    undocumented = [record["id"] for record in records if "docs" not in record]
    if require_docs:
        check_docs_complete(undocumented)
    return {
        "components": len(ids),
        "documented": len(records) - len(undocumented),
        "docsPending": len(undocumented),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--root", type=Path, default=Path(__file__).resolve().parents[1] / "catalog"
    )
    parser.add_argument(
        "--require-docs",
        action="store_true",
        help="Also fail when a component the Lab lists has no docs (the completeness rule).",
    )
    args = parser.parse_args()
    result = validate_sources(args.root, require_docs=args.require_docs)
    print(f"Atlas business sources validated: {result}")


if __name__ == "__main__":
    main()
