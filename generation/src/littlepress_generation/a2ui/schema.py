"""A2UI v1.0 schema suite plumbing and the LittlePress double check.

The validation gate runs two passes over every compiled message sequence:

1. **Envelope pass** - the vendored ``agent_to_renderer.json`` with a permissive
   catalog registered. Answers "is this a well-formed A2UI v1.0 message?"
   independently of our component vocabulary.
2. **Catalog pass** - the same envelope schema with the generated LittlePress
   LittlePress catalog registered under the ``catalog.json`` slot. Answers "does it
   use LittlePress components correctly?"

Both passes are needed: a message can be envelope-legal and catalog-illegal
(unknown component, stray property), and separating them keeps the diagnostics
readable. ``littlepress-contracts`` owns and packages the exact vendored
schema suite, so this service does not locate contract files through repo paths.

Each pass first asks a cheaper question that has the same answer: does every
message pass on its own, does every component pass the one catalog entry its
``component`` value names, and does every function call pass the entry its ``call``
value names. Only when that finds something does the pass run the way it always
has, so the errors it reports never change.

The cheaper question is put to ``jsonschema-rs`` (the Rust ``jsonschema`` crate), built
from the same schema and the same resources as the ``jsonschema`` validator it stands in
for, which makes it two orders of magnitude faster. Its "valid" is trusted, so
it should not be the more permissive engine. The two differ in three ways; the first two
are handled, the third is a limit on the inputs:

- ``format`` is an annotation in both: the Python validators have no format checker, and
  the Rust ones are built with ``validate_formats=False``.
- Regular expressions and ``multipleOf``: ``jsonschema-rs`` reads patterns as ECMA 262,
  where ``\\d``, ``\\w`` and ``$`` are narrower than Python's (``$`` does not match before a
  trailing newline, ``\\d`` is ASCII). Every pattern in the pinned schemas and the generated
  catalog is built from ASCII classes, so a pattern can only match less often in Rust. That makes
  Rust the stricter engine only where a match helps the value: ``not``, ``if``, a ``oneOf`` whose
  branches can overlap, ``contains`` with ``maxContains``, and ``patternProperties`` without
  ``additionalProperties: false`` turn a missed match into acceptance (``{"not": {"pattern":
  "^a$"}}`` accepts ``"a\\n"`` in Rust and refuses it in Python). ``multipleOf`` rounds
  differently in the two engines (``0.3`` against ``0.1``). The pinned schemas use none of
  these shapes (their ``oneOf`` unions are exclusive by type, tag or required keys), and ``test_every_schema_pattern_is_safe_for_both_engines`` and
  ``test_no_schema_shape_lets_the_fast_path_accept_what_the_full_pass_refuses`` refuse a schema
  change that introduces one.
- Python values outside JSON. A ``Decimal`` or ``bytes`` raises in Rust, and
  ``_fast_is_valid`` treats that as "not clean". A dict with a non-string key raises only
  when Rust inspects the keys (``additionalProperties``, ``propertyNames``); against a
  schema that does not, both engines call it valid. A ``tuple`` is an array to
  ``jsonschema-rs`` but not to ``jsonschema``, so ``{"type": "array"}`` accepts ``(1, 2)``
  in Rust and refuses it in Python: here Rust is the more permissive engine. The messages
  that reach ``_catalog_pass_is_clean`` come from ``json.loads`` or the core's JSON output,
  so none of these values occurs today. A caller that builds messages in Python with
  tuples or non-string keys must not rely on the fast "valid".

A value the fast check refuses goes to the full pass, which reports exactly what it
always did. ``test_the_fast_checks_agree_with_the_full_validators`` holds the two engines
to the same verdicts on the parity corpus and on mutations of its components.
The catalog's ``anyComponent`` offers its 75 entries as a ``oneOf``; checked as
written, every component is tried against every entry twice (once for the
``oneOf``, once more to find which properties ``unevaluatedProperties`` may
accept), which took about 9 ms a component. ``_catalog_pass_is_clean`` says why
checking the one named entry gives the same verdict.
"""

from __future__ import annotations

from collections.abc import Iterator
from copy import deepcopy
from functools import lru_cache
from typing import Any, NamedTuple
from urllib.parse import urljoin

import jsonschema_rs
from jsonschema import Draft202012Validator
from littlepress_contracts.contracts.a2ui import load_a2ui_schemas
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012

from littlepress_contracts.catalog import (
    A2UI_CATALOG_ALIAS_URI,
    A2UI_SPEC_BASE,
    catalog_schema,
)

AGENT_TO_RENDERER_URI = f"{A2UI_SPEC_BASE}agent_to_renderer.json"
AGENT_TO_RENDERER_LIST_URI = f"{A2UI_SPEC_BASE}json/agent_to_renderer_list.json"
CATALOG_DEFINITION_URI = f"{A2UI_SPEC_BASE}catalog_definition.json"

# Envelope-only catalog: every component and function shape is accepted so the
# first pass isolates protocol errors from catalog errors. `@index` is excluded
# because common_types.json puts anyFunction and indexSystemFunction in a
# oneOf, and a catch-all would match both branches.
PERMISSIVE_CATALOG: dict[str, Any] = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": A2UI_CATALOG_ALIAS_URI,
    "title": "A2UI v1.0 envelope-only catalog",
    "protocolVersion": "1.0",
    "catalogId": "littlepress.ai:envelope-check",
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


class A2uiSchemaError(NamedTuple):
    path: str
    message: str
    #: Where the offending value sits in the surface data model, when the failing
    #: property was bound rather than inlined. A data refresh reports this instead of
    #: the artifact path, because the caller only ever sent data.
    data_path: str = ""


def _aliased_catalog(catalog: dict[str, Any]) -> dict[str, Any]:
    """Register a catalog under the slot agent_to_renderer.json hard-codes.

    ``agent_to_renderer.json`` refers to ``catalog.json#/$defs/anyComponent`` via a
    fixed relative URI, so a custom catalog can only be installed by rewriting
    its ``$id``. The official ``test/run_tests.py`` does the same thing. One ajv
    or jsonschema registry can therefore only hold one catalog at a time.
    """

    aliased = deepcopy(catalog)
    aliased["$id"] = A2UI_CATALOG_ALIAS_URI
    return aliased


_KEEP = object()


def _registry(catalog: dict[str, Any], *, component: Any = _KEEP) -> Registry:
    """The schema suite with ``catalog`` installed.

    ``component`` replaces the envelope's ``Component`` definition, only for a first check
    whose failures are checked again in full: ``True`` checks a message without its
    components (``_catalog_pass_is_clean`` checks them one by one), and
    ``_quick_envelope_message_validator`` leaves out a walk that cannot fail.
    """
    resources: list[tuple[str, Resource]] = []
    for payload in load_a2ui_schemas().values():
        runtime_payload = deepcopy(payload)
        if runtime_payload.get("$id") == f"{A2UI_SPEC_BASE}common_types.json":
            # JSON Schema uses the ECMAScript `\p{XID_*}` classes; Python's
            # `re` cannot compile them. The exact vendored bytes stay pinned,
            # while runtime validation uses this Unicode-aware approximation.
            extensions = runtime_payload.get("$defs", {}).get("Extensions", {})
            patterns = extensions.get("patternProperties")
            if isinstance(patterns, dict) and patterns:
                value_schema = next(iter(patterns.values()))
                extensions["patternProperties"] = {r"^(?:[^\W\d]|_)\w*$": value_schema}
        if component is not _KEEP and runtime_payload.get("$id") == AGENT_TO_RENDERER_URI:
            runtime_payload["$defs"]["Component"] = component
        uri = str(runtime_payload.get("$id") or "")
        if not uri:
            continue
        resources.append((uri, Resource.from_contents(runtime_payload, default_specification=DRAFT202012)))
    resources.append(
        (
            A2UI_CATALOG_ALIAS_URI,
            Resource.from_contents(_aliased_catalog(catalog), default_specification=DRAFT202012),
        )
    )
    return Registry().with_resources(resources)


@lru_cache(maxsize=1)
def _littlepress_registry() -> Registry:
    return _registry(catalog_schema())


@lru_cache(maxsize=1)
def _quick_littlepress_registry() -> Registry:
    """Catalog registry whose named function union is checked separately.

    Nested calculation calls make the full ``anyFunction.oneOf`` exponential because
    every rejected function branch still walks its arguments. The quick pass validates
    each call against its one named entry, then lets the surrounding component schema
    treat that already-checked call as opaque.
    """

    catalog = deepcopy(catalog_schema())
    catalog["$defs"]["anyFunction"] = deepcopy(
        PERMISSIVE_CATALOG["$defs"]["anyFunction"]
    )
    return _registry(catalog)


@lru_cache(maxsize=1)
def _envelope_registry() -> Registry:
    return _registry(PERMISSIVE_CATALOG)


def _validator(uri: str, registry: Registry) -> Draft202012Validator:
    return Draft202012Validator(
        {"$schema": "https://json-schema.org/draft/2020-12/schema", "$ref": uri},
        registry=registry,
    )


_FAST_REGISTRIES: dict[int, tuple[Registry, jsonschema_rs.Registry]] = {}


def _fast_registry(registry: Registry) -> jsonschema_rs.Registry:
    """The ``jsonschema-rs`` twin of a resource registry, built once per registry.

    Keyed by identity because ``Registry`` is not hashable; the entry keeps the registry
    alive so its id cannot be reused. The dict is never pruned: it relies on every registry
    coming from a ``maxsize=1`` ``lru_cache`` above, so it holds a handful of entries. A
    per-request registry would grow it without bound.
    """

    found = _FAST_REGISTRIES.get(id(registry))
    if found is None or found[0] is not registry:
        found = (registry, jsonschema_rs.Registry([(uri, registry.contents(uri)) for uri in registry]))
        _FAST_REGISTRIES[id(registry)] = found
    return found[1]


def _fast(schema: dict[str, Any], registry: Registry) -> jsonschema_rs.Draft202012Validator:
    """The ``jsonschema-rs`` twin of a validator: same schema, same resources.

    ``validate_formats=False`` matches the Python validators, which have no format checker.
    """

    return jsonschema_rs.Draft202012Validator(
        schema, registry=_fast_registry(registry), validate_formats=False
    )


def _fast_is_valid(validator: jsonschema_rs.Draft202012Validator, value: Any) -> bool:
    """A fast verdict, where a value Rust cannot read counts as "not clean"."""

    try:
        return bool(validator.is_valid(value))
    except (TypeError, ValueError, OverflowError):
        return False


@lru_cache(maxsize=1)
def envelope_message_validator() -> Draft202012Validator:
    return _validator(AGENT_TO_RENDERER_URI, _envelope_registry())


@lru_cache(maxsize=1)
def envelope_list_validator() -> Draft202012Validator:
    return _validator(AGENT_TO_RENDERER_LIST_URI, _envelope_registry())


@lru_cache(maxsize=1)
def catalog_message_validator() -> Draft202012Validator:
    return _validator(AGENT_TO_RENDERER_URI, _littlepress_registry())


@lru_cache(maxsize=1)
def catalog_list_validator() -> Draft202012Validator:
    return _validator(AGENT_TO_RENDERER_LIST_URI, _littlepress_registry())


def catalog_data_shape_validator(shape: dict[str, Any]) -> Draft202012Validator:
    """Validate one Atlas data shape against the pinned local A2UI registry."""

    return Draft202012Validator(shape, registry=_littlepress_registry())


def _collect(validator: Draft202012Validator, payload: Any, prefix: str) -> list[A2uiSchemaError]:
    errors: list[A2uiSchemaError] = []
    for error in validator.iter_errors(payload):
        pointer = "/".join(str(part) for part in error.absolute_path)
        path = f"{prefix}/{pointer}" if pointer else prefix
        errors.append(A2uiSchemaError(path=path, message=error.message))
    return errors


def validate_envelope_messages(messages: Any) -> list[A2uiSchemaError]:
    """Pass 1: the A2UI v1.0 envelope, catalog-agnostic."""

    if not isinstance(messages, list) or not messages:
        return [A2uiSchemaError(path="/a2ui/messages", message="A2UI message list must be a non-empty array.")]
    # The list schema is only ``items`` over the message schema, so when every message
    # passes, nothing is left for the list to report.
    if all(_fast_is_valid(_fast_quick_envelope_message_validator(), message) for message in messages):
        return []
    errors = _collect(envelope_list_validator(), messages, "/a2ui/messages")
    for index, message in enumerate(messages):
        errors.extend(_collect(envelope_message_validator(), message, f"/a2ui/messages/{index}"))
    return errors


def validate_catalog_messages(messages: Any) -> list[A2uiSchemaError]:
    """Pass 2: the same envelope with the LittlePress catalog installed."""

    if not isinstance(messages, list) or not messages:
        return []
    if _catalog_pass_is_clean(messages):
        return []
    errors = _collect(catalog_list_validator(), messages, "/a2ui/messages")
    for index, message in enumerate(messages):
        errors.extend(_collect(catalog_message_validator(), message, f"/a2ui/messages/{index}"))
    return errors


# --- The same verdicts, found cheaply ------------------------------------------------
#
# Each function below answers "would the full pass report nothing?" and returns False
# when it finds anything, so the full pass runs and reports exactly what it always did.
# Their reasoning relies on the shape of the pinned schemas and the generated catalog;
# ``test_the_quick_checks_apply_to_the_pinned_schemas_and_catalog`` checks that shape and
# runs whenever Foundation (the pin) or Atlas (the catalog) changes.

_DRAFT_2020_12 = "https://json-schema.org/draft/2020-12/schema"
_ANY_COMPONENT_URI = f"{A2UI_CATALOG_ALIAS_URI}#/$defs/anyComponent"
# Where the envelope applies ``Component``: each item of these two lists, and nowhere else.
_COMPONENT_LISTS = (("createSurface", "components"), ("updateComponents", "components"))


def _component_definition() -> dict[str, Any]:
    definition: dict[str, Any] = load_a2ui_schemas()["agent_to_renderer.json"]["$defs"]["Component"]
    return definition


@lru_cache(maxsize=1)
def _quick_envelope_message_validator() -> Draft202012Validator:
    """The envelope pass's message schema without a walk that cannot fail.

    ``Component`` is an ``allOf`` that includes the catalog's ``anyComponent``, plus
    ``unevaluatedProperties: false``. The envelope pass's ``anyComponent``
    (``PERMISSIVE_CATALOG``) takes ``additionalProperties: true``, so whenever the
    ``allOf`` passes, every property has been evaluated and ``unevaluatedProperties`` has
    nothing to refuse. Finding that out walks the ``allOf`` again, more than half the cost
    of the pass, so this check leaves it out and passes exactly the same messages.
    """
    return _validator(AGENT_TO_RENDERER_URI, _quick_envelope_registry())


@lru_cache(maxsize=1)
def _quick_envelope_registry() -> Registry:
    quick = {key: value for key, value in _component_definition().items() if key != "unevaluatedProperties"}
    return _registry(PERMISSIVE_CATALOG, component=quick)


@lru_cache(maxsize=1)
def _fast_quick_envelope_message_validator() -> jsonschema_rs.Draft202012Validator:
    return _fast(_quick_envelope_message_validator().schema, _quick_envelope_registry())


def _entry_schema(name: str) -> dict[str, Any]:
    """``Component`` with the catalog's ``anyComponent`` narrowed to the entry ``name``."""

    def narrowed(node: Any) -> Any:
        if isinstance(node, dict):
            if isinstance(node.get("$ref"), str):
                uri = urljoin(AGENT_TO_RENDERER_URI, node["$ref"])
                if uri == _ANY_COMPONENT_URI:
                    uri = f"{A2UI_CATALOG_ALIAS_URI}#/components/{name}"
                return {**node, "$ref": uri}
            return {key: narrowed(value) for key, value in node.items()}
        if isinstance(node, list):
            return [narrowed(value) for value in node]
        return node

    return {"$schema": _DRAFT_2020_12, **narrowed(_component_definition())}


@lru_cache(maxsize=None)
def _entry_validator(name: str) -> Draft202012Validator:
    return Draft202012Validator(_entry_schema(name), registry=_quick_littlepress_registry())


@lru_cache(maxsize=None)
def _fast_entry_validator(name: str) -> jsonschema_rs.Draft202012Validator:
    return _fast(_entry_schema(name), _quick_littlepress_registry())


def _function_schema(name: str) -> dict[str, Any]:
    """One catalog function entry with nested calls accepted for their own check."""

    return {"$schema": _DRAFT_2020_12, **catalog_schema()["functions"][name]}


@lru_cache(maxsize=None)
def _function_validator(name: str) -> Draft202012Validator:
    return Draft202012Validator(_function_schema(name), registry=_quick_littlepress_registry())


@lru_cache(maxsize=None)
def _fast_function_validator(name: str) -> jsonschema_rs.Draft202012Validator:
    return _fast(_function_schema(name), _quick_littlepress_registry())


def _named_functions_are_valid(value: Any) -> bool:
    """Validate every ordinary FunctionCall against the entry named by ``call``."""

    if isinstance(value, list):
        return all(_named_functions_are_valid(item) for item in value)
    if not isinstance(value, dict):
        return True
    name = value.get("call")
    if isinstance(name, str) and name != "@index":
        functions = catalog_schema()["functions"]
        if name not in functions or not _fast_is_valid(_fast_function_validator(name), value):
            return False
    return all(_named_functions_are_valid(child) for child in value.values())


@lru_cache(maxsize=1)
def _without_components_registry() -> Registry:
    return _registry(catalog_schema(), component=True)


@lru_cache(maxsize=1)
def _without_components_validator() -> Draft202012Validator:
    """The catalog pass's message schema with every component accepted as it is."""
    return _validator(AGENT_TO_RENDERER_URI, _without_components_registry())


@lru_cache(maxsize=1)
def _fast_without_components_validator() -> jsonschema_rs.Draft202012Validator:
    return _fast(_without_components_validator().schema, _without_components_registry())


def _component_lists(message: Any) -> Iterator[list[Any]]:
    if not isinstance(message, dict):
        return
    for operation, key in _COMPONENT_LISTS:
        body = message.get(operation)
        components = body.get(key) if isinstance(body, dict) else None
        if isinstance(components, list):
            yield components


_ANY_FUNCTION_POINTER = "/$defs/anyFunction"


def _resolve_ref(base_uri: str, ref: str, registry: Registry) -> tuple[str, Any] | None:
    """The resource URI and the node a ``$ref`` points at, or None when it cannot be found."""

    target = urljoin(base_uri, ref)
    uri, _, fragment = target.partition("#")
    try:
        node: Any = registry.contents(uri)
    except Exception:  # noqa: BLE001 - an unknown resource is "cannot tell", handled by the caller
        return None
    for part in [p for p in fragment.split("/") if p]:
        part = part.replace("~1", "/").replace("~0", "~")
        if isinstance(node, dict) and part in node:
            node = node[part]
        elif isinstance(node, list) and part.isdigit() and int(part) < len(node):
            node = node[int(part)]
        else:
            return None
    return uri, node


def _reaches_any_function(start: Any, base_uri: str, registry: Registry) -> bool:
    """Whether a schema, following ``$ref`` through the registry, can reach ``anyFunction``.

    A reference to the component union stops the search: a child component is a separate
    list item checked by its own entry, never an inline object. An unresolved reference
    counts as reaching, so the caller keeps the full walk rather than skipping on a guess.
    """

    seen: set[tuple[str, int]] = set()
    stack: list[tuple[str, Any]] = [(base_uri, start)]
    while stack:
        base, node = stack.pop()
        if isinstance(node, dict):
            ref = node.get("$ref")
            if isinstance(ref, str):
                if "anyFunction" in ref:
                    return True
                if "anyComponent" in ref or ref.endswith("/Component"):
                    continue
                resolved = _resolve_ref(base, ref, registry)
                if resolved is None:
                    return True
                uri, target = resolved
                key = (uri, id(target))
                if key not in seen:
                    seen.add(key)
                    stack.append((uri, target))
            stack.extend((base, value) for key, value in node.items() if key != "$ref")
        elif isinstance(node, list):
            stack.extend((base, value) for value in node)
    return False


@lru_cache(maxsize=None)
def _function_capable_properties(name: str) -> frozenset[str] | None:
    """The properties of catalog entry ``name`` under which a FunctionCall may appear.

    Collected from every ``properties`` map the entry's schema reaches (its own and the
    envelope's common component properties), keeping those whose schema can reach
    ``anyFunction``. ``None`` means the shape could not be read and the whole component is
    walked. A property outside the set is never read as a function call by the full pass
    either, so ``_named_functions_are_valid`` has nothing to check beneath it.
    """

    registry = _quick_littlepress_registry()
    capable: set[str] = set()
    seen: set[tuple[str, int]] = set()
    stack: list[tuple[str, Any]] = [(A2UI_CATALOG_ALIAS_URI, _entry_schema(name))]
    while stack:
        base, node = stack.pop()
        if not isinstance(node, dict):
            if isinstance(node, list):
                stack.extend((base, value) for value in node)
            continue
        properties = node.get("properties")
        if isinstance(properties, dict):
            for key, subschema in properties.items():
                if _reaches_any_function(subschema, base, registry):
                    capable.add(key)
        for key in ("additionalProperties", "patternProperties", "unevaluatedProperties"):
            if isinstance(node.get(key), dict):
                return None
        ref = node.get("$ref")
        if isinstance(ref, str):
            if "anyComponent" in ref or ref.endswith("/Component"):
                continue
            resolved = _resolve_ref(base, ref, registry)
            if resolved is None:
                return None
            uri, target = resolved
            key = (uri, id(target))
            if key not in seen:
                seen.add(key)
                stack.append((uri, target))
        for key in ("allOf", "anyOf", "oneOf", "then", "else", "if"):
            if key in node:
                stack.append((base, node[key]))
    return frozenset(capable)


def _functions_in_component_are_valid(name: str, component: dict[str, Any]) -> bool:
    capable = _function_capable_properties(name)
    if capable is None:
        return _named_functions_are_valid(component)
    return all(_named_functions_are_valid(component[key]) for key in capable if key in component)


def _catalog_pass_is_clean(messages: list[Any]) -> bool:
    """True only when the full catalog pass would report nothing.

    Why one entry decides: the catalog's ``anyComponent`` and ``anyFunction`` are
    ``oneOf`` unions whose entries fix ``component`` or ``call`` to their own name. A
    value with a catalog name fails every other entry on that property alone, so each
    union passes exactly when the named entry does. ``_entry_validator`` and
    ``_function_validator`` make those checks independently; nested calls are walked
    recursively instead of rechecking the whole function union at every level.
    ``Component`` is applied only to the items of the two component lists, so a message
    passes the full pass when it passes with every component accepted as it is
    (``_without_components_validator``) and every component in those lists passes its entry.
    A component with any other ``component`` value fails ``anyComponent``; here it returns
    False, and the full pass reports it.
    """
    names = catalog_schema()["components"]
    structure = _fast_without_components_validator()
    for message in messages:
        if not _fast_is_valid(structure, message):
            return False
        for components in _component_lists(message):
            for component in components:
                name = component.get("component") if isinstance(component, dict) else None
                if not isinstance(name, str) or name not in names:
                    return False
                if not _functions_in_component_are_valid(name, component):
                    return False
                if not _fast_is_valid(_fast_entry_validator(name), component):
                    return False
    return True


@lru_cache(maxsize=1)
def catalog_structure_validator() -> Draft202012Validator:
    return Draft202012Validator(
        {
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "$ref": CATALOG_DEFINITION_URI,
        },
        registry=_envelope_registry(),
    )


def catalog_structure_errors(catalog: dict[str, Any] | None = None) -> list[str]:
    """Structural integrity of our catalog against catalog_definition.json."""

    document = catalog or catalog_schema()
    return [error.message for error in catalog_structure_validator().iter_errors(document)]


def named_functions_are_valid(value: Any) -> bool:
    """Whether every ``{"call": ...}`` inside ``value`` names a catalog function correctly.

    The catalog pass checks this on catalog components; a Host node, which the catalog pass
    does not see, is checked with this directly.
    """

    return _named_functions_are_valid(value)


__all__ = [
    "A2uiSchemaError",
    "named_functions_are_valid",
    "AGENT_TO_RENDERER_LIST_URI",
    "AGENT_TO_RENDERER_URI",
    "CATALOG_DEFINITION_URI",
    "catalog_data_shape_validator",
    "catalog_structure_errors",
    "validate_catalog_messages",
    "validate_envelope_messages",
]
