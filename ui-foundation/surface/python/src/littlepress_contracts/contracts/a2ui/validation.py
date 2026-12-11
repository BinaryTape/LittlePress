"""Catalog-neutral validation for the pinned A2UI agent-to-renderer envelope."""

from __future__ import annotations

from copy import deepcopy
from functools import lru_cache
import hashlib
import json
import re
from typing import Any, NamedTuple

from jsonschema import Draft202012Validator
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012

from . import load_a2ui_schemas


A2UI_SPEC_BASE = "https://a2ui.org/specification/v1_0/"
A2UI_MESSAGE_LIST_URI = f"{A2UI_SPEC_BASE}json/agent_to_renderer_list.json"
A2UI_CATALOG_ALIAS_URI = f"{A2UI_SPEC_BASE}catalog.json"
A2UI_CATALOG_DEFINITION_URI = f"{A2UI_SPEC_BASE}catalog_definition.json"

_PERMISSIVE_CATALOG: dict[str, Any] = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": A2UI_CATALOG_ALIAS_URI,
    "title": "A2UI v1.0 catalog-neutral envelope",
    "protocolVersion": "1.0",
    "catalogId": "littlepress.ai:foundation-envelope",
    "$defs": {
        "anyComponent": {
            "type": "object",
            "required": ["component"],
            "properties": {"component": {"type": "string"}},
            "additionalProperties": True,
        },
        "anyFunction": {
            "type": "object",
            "required": ["call"],
            "properties": {"call": {"type": "string", "not": {"const": "@index"}}},
            "additionalProperties": True,
        },
    },
}


class A2UIValidationIssue(NamedTuple):
    path: str
    message: str


_ENVELOPE_URI = f"{A2UI_SPEC_BASE}agent_to_renderer.json"
_ANNOTATIONS = frozenset({"title", "description", "$comment"})
# Matches the runtime regex in `_registry` (`^(?:[^\W\d]|_)\w*$`), using `\Z` instead of `$`
# so a key ending with `\n` falls back to the full validator rather than being accepted early.
_EXTENSION_KEY_RE = re.compile(r"^(?:[^\W\d]|_)\w*\Z")
_CREATE_SURFACE_KEYS = frozenset(
    {"surfaceId", "catalogId", "sendDataModel", "components", "dataModel", "metadata"}
)
_UPDATE_DATA_MODEL_KEYS = frozenset({"surfaceId", "path", "value"})
_ACCESSIBILITY_KEYS = frozenset({"label", "description", "live", "hidden"})
_ACCESSIBILITY_LIVE = frozenset({"off", "polite", "assertive"})
#: SHA-256 of the whole pinned A2UI suite (canonical JSON, filenames sorted). The direct
#: structural check below is sound only for the exact bytes it was written against: it assumes,
#: for example, that ``surfaceId``/``id``/``component``/``path`` carry no ``pattern`` or length, that
#: ``live`` is exactly these three values, and that the ``Extensions`` key pattern is the one
#: ``_EXTENSION_KEY_RE`` approximates. Any edit to the pin turns the fast path off until this
#: constant and a reading of ``_fast_envelope_is_valid`` move together —
#: ``test_the_fast_envelope_check_is_pinned_to_the_schema_bytes`` fails until they do.
_PINNED_SUITE_SHA256 = "bf8cb177114114baea6a074ac4f66e46a3456796b0399dbe534ddb49625dbe4f"


def _suite_sha256() -> str:
    """A stable digest of the pinned suite, so a schema edit cannot silently widen the fast path."""
    schemas = load_a2ui_schemas()
    payload = json.dumps(
        {name: schemas[name] for name in sorted(schemas)},
        sort_keys=True,
        ensure_ascii=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def _fast_metadata(meta: Any) -> bool:
    if type(meta) is not dict:
        return False
    if not meta:
        return True
    if len(meta) != 1 or "extensions" not in meta:
        return False
    extensions = meta["extensions"]
    if type(extensions) is not dict:
        return False
    for key in extensions:
        if type(key) is not str or _EXTENSION_KEY_RE.match(key) is None:
            return False
    return True


def _fast_data_binding(value: Any) -> bool:
    return type(value) is dict and len(value) == 1 and type(value.get("path")) is str


def _fast_accessibility(accessibility: Any) -> bool:
    if type(accessibility) is not dict:
        return False
    for key, value in accessibility.items():
        if key not in _ACCESSIBILITY_KEYS:
            return False
        if key == "label" or key == "description":
            if type(value) is not str and not _fast_data_binding(value):
                return False
        elif key == "live":
            if type(value) is not str or value not in _ACCESSIBILITY_LIVE:
                return False
        elif key == "hidden":
            if type(value) is not bool and not _fast_data_binding(value):
                return False
    return True


def _fast_components_list(components: Any) -> bool:
    if type(components) is not list or not components:
        return False
    for comp in components:
        if type(comp) is not dict:
            return False
        comp_id = comp.get("id")
        if type(comp_id) is not str:
            return False
        comp_name = comp.get("component")
        if type(comp_name) is not str or comp_name == "Surface":
            return False
        if "catalogId" in comp and type(comp["catalogId"]) is not str:
            return False
        if "metadata" in comp and not _fast_metadata(comp["metadata"]):
            return False
        if "accessibility" in comp and not _fast_accessibility(comp["accessibility"]):
            return False
    return True


def _fast_envelope_is_valid(messages: list[Any]) -> bool:
    """Fast structural check equivalent to the pinned A2UI envelope for standard messages.

    Returns ``True`` only when every message is guaranteed to pass ``_envelope_validator()``.
    Any unrecognized message variant, subclass, or edge case returns ``False`` so the full
    JSON Schema validator decides and produces exact diagnostics.
    """
    if type(messages) is not list or not messages:
        return False
    for msg in messages:
        if type(msg) is not dict or len(msg) != 2 or msg.get("version") != "v1.0":
            return False
        if "createSurface" in msg:
            body = msg["createSurface"]
            if type(body) is not dict or type(body.get("surfaceId")) is not str:
                return False
            for key, value in body.items():
                if key not in _CREATE_SURFACE_KEYS:
                    return False
                if key == "surfaceId":
                    continue
                if key == "catalogId":
                    if type(value) is not str:
                        return False
                elif key == "sendDataModel":
                    if type(value) is not bool:
                        return False
                elif key == "components":
                    if not _fast_components_list(value):
                        return False
                elif key == "dataModel":
                    if type(value) is not dict:
                        return False
                elif key == "metadata":
                    if not _fast_metadata(value):
                        return False
        elif "updateComponents" in msg:
            body = msg["updateComponents"]
            if type(body) is not dict or len(body) != 2:
                return False
            if type(body.get("surfaceId")) is not str:
                return False
            if not _fast_components_list(body.get("components")):
                return False
        elif "updateDataModel" in msg:
            body = msg["updateDataModel"]
            if (
                type(body) is not dict
                or type(body.get("surfaceId")) is not str
                or "value" not in body
            ):
                return False
            for key, value in body.items():
                if key not in _UPDATE_DATA_MODEL_KEYS:
                    return False
                if key == "path" and type(value) is not str:
                    return False
        elif "deleteSurface" in msg:
            body = msg["deleteSurface"]
            if (
                type(body) is not dict
                or len(body) != 1
                or type(body.get("surfaceId")) is not str
            ):
                return False
        else:
            return False
    return True


@lru_cache(maxsize=1)
def _pinned_suite_matches() -> bool:
    """Whether the loaded suite is byte-for-byte the one the fast path was written for."""
    return _suite_sha256() == _PINNED_SUITE_SHA256


def _envelope_fast_path_safe() -> bool:
    """Whether the pinned A2UI schemas still match ``_fast_envelope_is_valid``'s assumptions.

    The digest pins the exact bytes; the structural checks below catch a rewrite of the same
    meaning and document which definitions the fast path depends on. Either failing sends every
    message to the full validator, which is slower but complete.
    """
    try:
        return _envelope_fast_path_safe_unchecked()
    except Exception:
        # A pinned suite shaped so unexpectedly that reading it raised is never a fast path.
        return False


def _envelope_fast_path_safe_unchecked() -> bool:
    if not _pinned_suite_matches():
        return False
    if not _component_unevaluated_is_vacuous():
        return False
    schemas = load_a2ui_schemas()
    list_schema = schemas.get("agent_to_renderer_list.json")
    envelope_schema = schemas.get("agent_to_renderer.json")
    common_schema = schemas.get("common_types.json")
    if (
        not isinstance(list_schema, dict)
        or not isinstance(envelope_schema, dict)
        or not isinstance(common_schema, dict)
    ):
        return False
    if list_schema.get("type") != "array" or list_schema.get("items") != {"$ref": _ENVELOPE_URI}:
        return False
    defs = envelope_schema.get("$defs")
    common_defs = common_schema.get("$defs")
    if not isinstance(defs, dict) or not isinstance(common_defs, dict):
        return False
    # Verify the four message definitions checked by `_fast_envelope_is_valid` still match
    # the exact pinned property keys and required sets.
    create = defs.get("CreateSurfaceMessage", {}).get("properties", {}).get("createSurface", {})
    update_comp = (
        defs.get("UpdateComponentsMessage", {}).get("properties", {}).get("updateComponents", {})
    )
    update_data = (
        defs.get("UpdateDataModelMessage", {}).get("properties", {}).get("updateDataModel", {})
    )
    delete = defs.get("DeleteSurfaceMessage", {}).get("properties", {}).get("deleteSurface", {})
    comp_common = common_defs.get("ComponentCommon", {})
    accessibility = common_defs.get("AccessibilityAttributes", {})
    return (
        set(create.get("properties", ())) == _CREATE_SURFACE_KEYS
        and set(create.get("required", ())) == {"surfaceId"}
        and set(update_comp.get("properties", ())) == {"surfaceId", "components"}
        and set(update_comp.get("required", ())) == {"surfaceId", "components"}
        and set(update_data.get("properties", ())) == _UPDATE_DATA_MODEL_KEYS
        and set(update_data.get("required", ())) == {"surfaceId", "value"}
        and set(delete.get("properties", ())) == {"surfaceId"}
        and set(delete.get("required", ())) == {"surfaceId"}
        and set(comp_common.get("properties", ())) == {"id", "catalogId", "accessibility", "metadata"}
        and set(comp_common.get("required", ())) == {"id"}
        and set(accessibility.get("properties", ())) == _ACCESSIBILITY_KEYS
    )


def _component_unevaluated_is_vacuous() -> bool:
    """Whether ``Component``'s ``unevaluatedProperties: false`` can never fail here.

    ``Component`` is an ``allOf`` that includes the catalog's ``anyComponent``, plus
    ``unevaluatedProperties: false``. This envelope's ``anyComponent`` takes
    ``additionalProperties: true``, so whenever the ``allOf`` passes, ``anyComponent``
    has evaluated every property and none is left for ``unevaluatedProperties`` to
    refuse. Checking that walk costs more than half of each check, so the first check
    leaves it out (``_quick_envelope_validator``).
    """
    definition = load_a2ui_schemas()["agent_to_renderer.json"].get("$defs", {}).get("Component")
    any_component = _PERMISSIVE_CATALOG["$defs"]["anyComponent"]
    return (
        isinstance(definition, dict)
        and not set(definition) - {"allOf", "unevaluatedProperties"} - _ANNOTATIONS
        and definition.get("unevaluatedProperties") is False
        and {"$ref": "catalog.json#/$defs/anyComponent"} in (definition.get("allOf") or [])
        and any_component.get("additionalProperties") is True
    )


def _registry(*, quick: bool = False) -> Registry:
    """The pinned suite with the catalog-neutral catalog installed.

    ``quick`` leaves out ``Component``'s ``unevaluatedProperties``; only for a first check
    whose failures are checked again in full (``validate_a2ui_envelope_messages``).
    """
    resources: list[tuple[str, Resource]] = []
    for payload in load_a2ui_schemas().values():
        runtime_payload = deepcopy(payload)
        if runtime_payload.get("$id") == f"{A2UI_SPEC_BASE}common_types.json":
            # The pinned schema uses ECMAScript Unicode classes that Python's
            # regular-expression engine cannot compile.
            extensions = runtime_payload.get("$defs", {}).get("Extensions", {})
            patterns = extensions.get("patternProperties")
            if isinstance(patterns, dict) and patterns:
                value_schema = next(iter(patterns.values()))
                extensions["patternProperties"] = {r"^(?:[^\W\d]|_)\w*$": value_schema}
        if quick and runtime_payload.get("$id") == _ENVELOPE_URI:
            runtime_payload["$defs"]["Component"].pop("unevaluatedProperties")
        uri = runtime_payload.get("$id")
        if isinstance(uri, str) and uri:
            resources.append(
                (
                    uri,
                    Resource.from_contents(runtime_payload, default_specification=DRAFT202012),
                )
            )
    resources.append(
        (
            A2UI_CATALOG_ALIAS_URI,
            Resource.from_contents(_PERMISSIVE_CATALOG, default_specification=DRAFT202012),
        )
    )
    return Registry().with_resources(resources)


@lru_cache(maxsize=1)
def _a2ui_registry() -> Registry:
    return _registry()


def _list_validator(registry: Registry) -> Draft202012Validator:
    return Draft202012Validator(
        {
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "$ref": A2UI_MESSAGE_LIST_URI,
        },
        registry=registry,
    )


@lru_cache(maxsize=1)
def _envelope_validator() -> Draft202012Validator:
    return _list_validator(_a2ui_registry())


@lru_cache(maxsize=1)
def _quick_envelope_validator() -> Draft202012Validator | None:
    """The envelope without the walk that cannot fail, or None when it could."""
    return _list_validator(_registry(quick=True)) if _component_unevaluated_is_vacuous() else None


def validate_a2ui_envelope_messages(messages: Any) -> list[A2UIValidationIssue]:
    """Validate message structure against the exact pin without choosing a catalog.

    Messages that pass the quick check pass the full one; anything else is checked in
    full, so the issues reported are the full check's.
    """

    if not isinstance(messages, list) or not messages:
        return [A2UIValidationIssue(path="/messages", message="must be a non-empty array")]
    if _envelope_fast_path_safe() and _fast_envelope_is_valid(messages):
        return []
    quick = _quick_envelope_validator()
    if quick is not None and quick.is_valid(messages):
        return []
    issues: list[A2UIValidationIssue] = []
    for error in _envelope_validator().iter_errors(messages):
        pointer = "/".join(str(part) for part in error.absolute_path)
        path = f"/messages/{pointer}" if pointer else "/messages"
        issues.append(A2UIValidationIssue(path=path, message=error.message))
    return sorted(issues)


def validate_a2ui_catalog(catalog: Any) -> list[A2UIValidationIssue]:
    """Validate a custom catalog against the exact pinned A2UI definition."""

    validator = Draft202012Validator(
        {
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "$ref": A2UI_CATALOG_DEFINITION_URI,
        },
        registry=_a2ui_registry(),
    )
    issues: list[A2UIValidationIssue] = []
    for error in validator.iter_errors(catalog):
        pointer = "/".join(str(part) for part in error.absolute_path)
        path = f"/catalog/{pointer}" if pointer else "/catalog"
        issues.append(A2UIValidationIssue(path=path, message=error.message))
    return sorted(issues)


__all__ = [
    "A2UIValidationIssue",
    "validate_a2ui_catalog",
    "validate_a2ui_envelope_messages",
]
