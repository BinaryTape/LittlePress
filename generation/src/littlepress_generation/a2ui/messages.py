"""Builders and compile-time checks for A2UI v1.0 message sequences."""

from __future__ import annotations

from typing import Any, Iterable

from littlepress_foundation.catalog import (
    LITTLEPRESS_CATALOG_ID,
    catalog_data_shapes,
    catalog_schema,
)
from littlepress_generation.a2ui.contract import A2UI_PROTOCOL_VERSION, build_renderer_metadata
from littlepress_generation.a2ui.schema import A2uiSchemaError, catalog_data_shape_validator
from littlepress_generation.json_pointer import (
    MISSING as _MISSING,
    pointer_exists,
    resolve_pointer,
)

A2UI_VERSION = A2UI_PROTOCOL_VERSION
ROOT_COMPONENT_ID = "root"


def build_create_surface(
    *,
    surface_id: str,
    catalog_id: str,
    renderer_hints: dict[str, Any],
    components: list[dict[str, Any]],
    data_model: dict[str, Any],
    send_data_model: bool = True,
) -> dict[str, Any]:
    return {
        "version": A2UI_VERSION,
        "createSurface": {
            "surfaceId": surface_id,
            "catalogId": catalog_id,
            "sendDataModel": send_data_model,
            "metadata": build_renderer_metadata(renderer_hints),
            "components": components,
            "dataModel": data_model,
        },
    }


def build_update_data_model(
    surface_id: str,
    path: str,
    value: Any = None,
    *,
    delete: bool = False,
) -> dict[str, Any]:
    """One incremental data-model patch: the travel-book "change one page" pipe.

    A literal JSON ``null`` removes the key at ``path`` in the current v1
    candidate. ``value`` is required even for deletion.
    """

    if not surface_id:
        raise ValueError("updateDataModel requires a surfaceId.")
    if not path.startswith("/"):
        raise ValueError("updateDataModel path must be a JSON Pointer starting with '/'.")
    payload: dict[str, Any] = {"surfaceId": surface_id, "path": path, "value": None if delete else value}
    return {"version": A2UI_VERSION, "updateDataModel": payload}


def create_surface_of(messages: Any) -> dict[str, Any]:
    if not isinstance(messages, list) or not messages:
        return {}
    first = messages[0]
    if not isinstance(first, dict):
        return {}
    payload = first.get("createSurface")
    return payload if isinstance(payload, dict) else {}


def components_of(messages: Any) -> list[dict[str, Any]]:
    components = create_surface_of(messages).get("components")
    if not isinstance(components, list):
        return []
    return [component for component in components if isinstance(component, dict)]


def data_model_of(messages: Any) -> dict[str, Any]:
    data_model = create_surface_of(messages).get("dataModel")
    return data_model if isinstance(data_model, dict) else {}


def component_by_name(messages: Any, component: str) -> list[dict[str, Any]]:
    return [entry for entry in components_of(messages) if entry.get("component") == component]


def structural_errors(messages: Any) -> list[A2uiSchemaError]:
    """Component-graph invariants the JSON Schema layer cannot express."""

    errors: list[A2uiSchemaError] = []
    components = components_of(messages)

    ids: set[str] = set()
    for index, component in enumerate(components):
        component_id = component.get("id")
        if not isinstance(component_id, str) or not component_id:
            continue
        if component_id in ids:
            errors.append(
                A2uiSchemaError(
                    path=f"/a2ui/messages/0/createSurface/components/{index}/id",
                    message=f"Duplicate component id {component_id!r} in one surface.",
                )
            )
        ids.add(component_id)

    if components and ROOT_COMPONENT_ID not in ids:
        errors.append(
            A2uiSchemaError(
                path="/a2ui/messages/0/createSurface/components",
                message="A2UI surfaces need exactly one component with id 'root'.",
            )
        )

    known = ids
    parent_by_child: dict[str, str] = {}
    for index, component in enumerate(components):
        children = component.get("children")
        if isinstance(children, list):
            for child_index, child_id in enumerate(children):
                if isinstance(child_id, str) and child_id not in known:
                    errors.append(
                        A2uiSchemaError(
                            path=f"/a2ui/messages/0/createSurface/components/{index}/children/{child_index}",
                            message=f"Component references missing child id {child_id!r}.",
                        )
                    )
                elif isinstance(child_id, str):
                    parent_by_child[child_id] = str(component.get("id") or "")
        elif isinstance(children, dict):
            template_id = children.get("componentId")
            if isinstance(template_id, str) and template_id not in known:
                errors.append(
                    A2uiSchemaError(
                        path=f"/a2ui/messages/0/createSurface/components/{index}/children/componentId",
                        message=f"Child template references missing component id {template_id!r}.",
                    )
                    )
            elif isinstance(template_id, str):
                parent_by_child[template_id] = str(component.get("id") or "")

    catalog = catalog_schema()
    definitions = catalog.get("components")
    definitions = definitions if isinstance(definitions, dict) else {}
    by_id = {str(component.get("id")): component for component in components if component.get("id")}
    for index, component in enumerate(components):
        component_name = component.get("component")
        if not isinstance(component_name, str):
            continue
        effective_catalog = component.get("catalogId") or create_surface_of(messages).get("catalogId")
        if effective_catalog != LITTLEPRESS_CATALOG_ID:
            errors.append(
                A2uiSchemaError(
                    path=f"/a2ui/messages/0/createSurface/components/{index}/catalogId",
                    message=f"Component {component_name!r} resolves to unsupported catalog {effective_catalog!r}.",
                )
            )
        definition = definitions.get(component_name)
        if not isinstance(definition, dict):
            continue
        parent_id = parent_by_child.get(str(component.get("id") or ""))
        parent_name = "Surface"
        if parent_id:
            parent = by_id.get(parent_id, {})
            parent_name = str(parent.get("component") or "")
        allowed_parents = definition.get("allowedParents")
        if isinstance(allowed_parents, list) and parent_name not in allowed_parents:
            errors.append(
                A2uiSchemaError(
                    path=f"/a2ui/messages/0/createSurface/components/{index}",
                    message=f"{component_name} is not allowed under parent {parent_name}.",
                )
            )
        if parent_id:
            parent_definition = definitions.get(parent_name)
            allowed_children = parent_definition.get("allowedChildren") if isinstance(parent_definition, dict) else None
            if isinstance(allowed_children, list) and component_name not in allowed_children:
                errors.append(
                    A2uiSchemaError(
                        path=f"/a2ui/messages/0/createSurface/components/{index}",
                        message=f"{parent_name} does not allow child {component_name}.",
                    )
                )

    seen_surface_ids: set[str] = set()
    active_surface_ids: set[str] = set()
    for index, message in enumerate(messages if isinstance(messages, list) else []):
        if not isinstance(message, dict):
            continue
        create = message.get("createSurface")
        if isinstance(create, dict):
            surface_id = create.get("surfaceId")
            if isinstance(surface_id, str):
                if surface_id in seen_surface_ids:
                    errors.append(
                        A2uiSchemaError(
                            path=f"/a2ui/messages/{index}/createSurface/surfaceId",
                            message=f"Surface id {surface_id!r} is not globally unique for this renderer lifetime.",
                        )
                    )
                seen_surface_ids.add(surface_id)
                active_surface_ids.add(surface_id)
            continue
        for kind in ("updateComponents", "updateDataModel", "deleteSurface"):
            payload = message.get(kind)
            if not isinstance(payload, dict):
                continue
            surface_id = payload.get("surfaceId")
            if isinstance(surface_id, str) and surface_id not in active_surface_ids:
                errors.append(
                    A2uiSchemaError(
                        path=f"/a2ui/messages/{index}/{kind}/surfaceId",
                        message=f"{kind} targets surface {surface_id!r} before createSurface or after deleteSurface.",
                    )
                )
            if kind == "deleteSurface" and isinstance(surface_id, str):
                active_surface_ids.discard(surface_id)

        call = message.get("callRendererFunction")
        if isinstance(call, dict):
            function_call = call.get("callFunction")
            function_name = function_call.get("call") if isinstance(function_call, dict) else None
            definition = catalog.get("functions", {}).get(function_name)
            callers = definition.get("allowedCallers") if isinstance(definition, dict) else None
            if callers not in {"agentOnly", "rendererOrAgent"}:
                errors.append(
                    A2uiSchemaError(
                        path=f"/a2ui/messages/{index}/callRendererFunction/callFunction/call",
                        message=f"Function {function_name!r} is not callable by the agent.",
                    )
                )
    return errors


# What to do about a block the catalog cannot draw, in words a partner can act on.
# Keyed by the Atlas component id, which is the name a partner already reads off the
# artifact; there is no public alias layer yet (atlas/docs/external-component-names.md
# is still a design). Deliberately free of authoring vocabulary: these lines travel in
# `error.details[]`, and ADR 0004 keeps `ui-*` tags off the Host contract.
CATALOG_SHAPE_REMEDIES: dict[str, str] = {
    "InsightChart_PieChart": 'Keep the top 5 rows and group the rest into one "Other" row.',
    "InsightChart_RadarInsightChart": "Keep the strongest axes, or send a bar chart instead.",
    "InsightChart_RadialBarChart": "Keep the largest amounts, or send a bar chart instead.",
    "InsightChart_QuadrantMap": "Filter the records, or group the tail into one point.",
    "MetricStrip_MetricRow": "Keep the headline values and move the rest into a result list.",
    "ComparisonTable_Default": (
        "Keep the rows and columns that carry the decision, or split a wide table into "
        "two tables that repeat the same row labels."
    ),
    "BenefitList_StepFlow": "Keep the ordered steps, or move the records into a result list.",
}
_DEFAULT_SHAPE_REMEDY = "Send a block inside that range, or split it across two components."


def _allowed_range(schema: dict[str, Any], low_key: str, high_key: str) -> str:
    low = schema.get(low_key)
    high = schema.get(high_key)
    if isinstance(low, int) and isinstance(high, int):
        return f"{low} to {high}"
    if isinstance(high, int):
        return f"at most {high}"
    if isinstance(low, int):
        return f"at least {low}"
    return "a different size"


_LENGTH_REMEDIES = {
    "maxLength": "Write it shorter.",
    "minLength": "Write it out; it cannot be empty.",
}


def _shape_reason(error: Any) -> str:
    """Say what the catalog data shape refused, without repeating any of the data.

    `jsonschema` builds its own message by printing the offending instance, which for a
    bound block is the partner's rows verbatim. The partner API promises errors never
    echo request data, so every branch here reports counts, limits and names only
    (2026-09-21 review, D-13a).
    """

    validator = str(error.validator)
    expected = error.validator_value
    schema = error.schema if isinstance(error.schema, dict) else {}
    instance = error.instance
    if validator in {"maxItems", "minItems"}:
        count = len(instance) if isinstance(instance, (list, tuple)) else 0
        noun = "item" if count == 1 else "items"
        return (
            f"has {count} {noun}; the catalog data shape allows "
            f"{_allowed_range(schema, 'minItems', 'maxItems')}"
        )
    if validator in {"maxLength", "minLength"}:
        count = len(instance) if isinstance(instance, str) else 0
        noun = "character" if count == 1 else "characters"
        return (
            f"is {count} {noun}; the catalog data shape allows "
            f"{_allowed_range(schema, 'minLength', 'maxLength')}"
        )
    if validator == "type":
        names = expected if isinstance(expected, list) else [expected]
        return "must be " + " or ".join(str(name) for name in names)
    if validator == "required":
        missing = [
            name
            for name in (expected if isinstance(expected, list) else [])
            if not (isinstance(instance, dict) and name in instance)
        ]
        if missing:
            return "is missing the required field " + ", ".join(repr(name) for name in missing)
        return "is missing a field the catalog data shape requires"
    if validator == "enum":
        return "must be one of " + ", ".join(repr(str(value)) for value in expected or [])
    if validator == "additionalProperties":
        return "carries a field the catalog data shape does not declare"
    return f"breaks the catalog data shape rule {validator!r}"


def data_shape_errors(messages: Any, *, allow_empty_blocks: bool = False) -> list[A2uiSchemaError]:
    """Compile-time type check for whole-block bindings (ADR 0004 pre-decision 3).

    A2UI v1.0 has no ``DynamicObject``. Semantic components bind entire objects
    and arrays through ``DynamicValue``, which also accepts bare scalars, so the
    protocol drops the type constraint. The catalog declares the missing shape
    under ``metadata.extensions.littlepress.dataShapes`` and this check enforces it against the
    data the compiler actually emitted.

    ``allow_empty_blocks`` is for a data refresh, where the component is already on the
    card and cannot be skipped the way generation skips an empty block. A block that
    arrived with no rows at all is let through and the renderer's own fallback draws it;
    a block with too few rows to read is still refused.
    """

    errors: list[A2uiSchemaError] = []
    data_model = data_model_of(messages)
    for index, component in enumerate(components_of(messages)):
        component_name = component.get("component")
        if not isinstance(component_name, str):
            continue
        shapes = catalog_data_shapes(component_name)
        if not shapes:
            continue
        base = f"/a2ui/messages/0/createSurface/components/{index}"
        for property_name, shape in shapes.items():
            if property_name not in component:
                continue
            bound = component[property_name]
            path = f"{base}/{property_name}"
            data_path = ""
            if isinstance(bound, dict) and "call" in bound:
                continue
            resolved: Any
            if isinstance(bound, dict) and "path" in bound:
                pointer = str(bound["path"])
                if not pointer.startswith("/"):
                    # Relative pointers only occur inside ChildList templates,
                    # where the surrounding list item is the document root.
                    continue
                resolved = resolve_pointer(data_model, pointer)
                if resolved is _MISSING:
                    errors.append(
                        A2uiSchemaError(
                            path=path,
                            message=f"Binding {pointer!r} does not resolve in the surface data model.",
                            data_path=pointer,
                        )
                    )
                    continue
                data_path = pointer
            else:
                resolved = bound
            if allow_empty_blocks and isinstance(resolved, list) and not resolved:
                continue
            remedy = CATALOG_SHAPE_REMEDIES.get(component_name, _DEFAULT_SHAPE_REMEDY)
            for error in catalog_data_shape_validator(shape).iter_errors(resolved):
                pointer_suffix = "/".join(str(part) for part in error.absolute_path)
                error_path = f"{path}/{pointer_suffix}" if pointer_suffix else path
                # The place inside the property (columns[3].unit), so a too-long unit is not
                # read as a table with too many columns. The component's remedy is about too
                # many or too few items; a length has its own, and a missing field or a value
                # outside a list says what it needs already.
                place = "".join(
                    f"[{part}]" if isinstance(part, int) else f".{part}" for part in error.absolute_path
                )
                validator = str(error.validator)
                advice = remedy if validator in {"maxItems", "minItems"} else _LENGTH_REMEDIES.get(validator, "")
                errors.append(
                    A2uiSchemaError(
                        path=error_path,
                        message=(
                            f"{component_name}.{property_name}{place} {_shape_reason(error)}."
                            + (f" {advice}" if advice else "")
                        ),
                        data_path=(
                            f"{data_path}/{pointer_suffix}" if data_path and pointer_suffix
                            else data_path
                        ),
                    )
                )
    return errors


def iter_component_names(messages: Any) -> Iterable[str]:
    for component in components_of(messages):
        name = component.get("component")
        if isinstance(name, str):
            yield name


__all__ = [
    "A2UI_VERSION",
    "CATALOG_SHAPE_REMEDIES",
    "ROOT_COMPONENT_ID",
    "build_create_surface",
    "build_update_data_model",
    "component_by_name",
    "components_of",
    "create_surface_of",
    "data_model_of",
    "data_shape_errors",
    "iter_component_names",
    "pointer_exists",
    "resolve_pointer",
    "structural_errors",
]
