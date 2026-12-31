"""Refresh original business JSON through the private frozen projection plan.

Only selected leaves reach the runtime. Source names are relocated on every update;
missing reads, wrong types, duplicate IDs and invalid actions reject the entire update.
Cloud commits the projected artifact and revision atomically; raw refresh data is not retained.
"""

from __future__ import annotations

from collections.abc import Sequence
from copy import deepcopy
from dataclasses import asdict
from math import isfinite
import re
from typing import Any

from pydantic import BaseModel, ConfigDict, ValidationError

from littlepress_generation.lpml.host_components import host_component_problem, is_host_component

from littlepress_generation.lpml import (
    MISSING,
    WIDGET_LPML_FORMAT,
    AuthoringCompileError,
    compile_widget_components,
    read_source,
    refresh_widget_data,
)
from littlepress_contracts.contracts import (
    CONTRACT_VERSION,
    ArtifactSource,
    AuthoringDocument,
    AuthoringNode,
    GenerateRequest,
    HostActions,
    HostComponentDeclaration,
    pinned_protocol_descriptor,
    validate_input_json,
)
from littlepress_generation.a2ui.messages import (
    CATALOG_SHAPE_REMEDIES,
    components_of,
    data_model_of,
    data_shape_errors,
    resolve_pointer,
)
from littlepress_generation.widget.answer_tables import restore_answer_tables
from littlepress_generation.widget.compiler import (
    WHOLE_DATA_BINDINGS,
    _empty_block,
    _compile_components,
    _walk,
    WIDGET_MAX_BAR_ROWS,
    WIDGET_MAX_COMPARISON_ROWS,
)
from littlepress_generation.widget.filled_text import fill_text, is_recipe


_PROTOCOL = pinned_protocol_descriptor()
A2UI_PROTOCOL_VERSION = _PROTOCOL.version
A2UI_SCHEMA_COMMIT = _PROTOCOL.schema_commit


class SurfaceDataUpdate(BaseModel):
    """A data-only payload for a surface the renderer already has.

    Deliberately not a `SurfaceArtifact`. That contract requires its first message to
    create the declared surface, which is exactly what this payload must not do: the
    components stay as they were compiled, and only the values move. Folding the two into
    one type in the Foundation contract is a reasonable follow-up, but it would change a
    shared, versioned wire shape, so it is not done here.
    """

    model_config = ConfigDict(extra="forbid")

    contract_version: str = CONTRACT_VERSION
    update_id: str
    request_id: str
    run_id: str
    surface_id: str
    revision: int
    protocol: dict[str, Any]
    catalog: dict[str, str]
    messages: list[dict[str, Any]]
    source: dict[str, str]


class DataUpdateRejected(ValueError):
    """The replacement data would leave the surface referring to values it cannot find."""

    def __init__(self, message: str, *, path: str = "", code: str = "data_update_rejected") -> None:
        super().__init__(message)
        self.path = path
        self.code = code


def request_data(request: GenerateRequest) -> Any:
    """Return the original raw materials for server storage, never for the wire."""
    return deepcopy(request.data)


_REGENERATE_PLAN = "The stored surface has a projection plan this version cannot refresh; generate it again."
_REGENERATE_DECLARATIONS = "The stored surface has incompatible authoring declarations; generate it again."


class DataUpdateFailed(RuntimeError):
    """A refresh failed in a way no rule explains: a server bug, not the caller's data and
    not a stored surface a new generation would fix. The same request fails the same way,
    so it is not retryable. The cause stays chained for the server log; the message is fixed
    because the cause may quote request material."""

    def __init__(self) -> None:
        super().__init__("The surface could not be refreshed because of an internal error.")


def _regenerate(message: str) -> DataUpdateRejected:
    """A stored surface this version cannot refresh. The caller's data is not at fault and
    sending it again gives the same answer; only a new generation helps."""
    return DataUpdateRejected(message, code="regenerate_required")


def _with_answer_tables(request: GenerateRequest, data: Any, plan: dict[str, Any]) -> Any:
    """Recreate answer-owned sources without allowing refresh data to impersonate them."""
    validation = plan.get("validation", {})
    key = validation.get("answer_tables_key") if isinstance(validation, dict) else None
    if key is None:
        return data
    if not isinstance(key, str):
        raise _regenerate(_REGENERATE_DECLARATIONS)
    from littlepress_generation.widget.foundation_adapter import widget_request_from_generate_request
    return restore_answer_tables(widget_request_from_generate_request(request), data, key)


def _with_filled_text(data: Any, plan: dict[str, Any]) -> Any:
    """Fill the card's texts from the new data; a source one of them reads must still be there."""
    validation = plan.get("validation", {})
    recipe = validation.get("filled_text") if isinstance(validation, dict) else None
    if recipe is None:
        return data
    if not is_recipe(recipe):
        raise _regenerate(_REGENERATE_DECLARATIONS)
    return fill_text(data, recipe)


def validate_data_update(request: GenerateRequest, data: Any, *, projection_plan: dict[str, Any]) -> dict[str, Any]:
    """Re-read the frozen sources and reject the entire update on any invalid read."""
    try:
        # Refresh may clear an existing collection; missing_material only gates generation.
        validate_input_json(data)
        answer_data = _with_answer_tables(request, data, projection_plan)
        validation = projection_plan.get("validation", {})
        inline = validation.get("answer_tables_inline", False) if isinstance(validation, dict) else False
        if not isinstance(inline, bool):
            raise _regenerate(_REGENERATE_DECLARATIONS)
        projection_data = data if inline else answer_data
        return refresh_widget_data(
            _with_filled_text(projection_data, projection_plan), projection_plan
        )
    except ValueError as exc:
        # ValidationError may contain submitted data. Keep only the rule and its location.
        from pydantic import ValidationError
        if isinstance(exc, ValidationError):
            errors = exc.errors(include_input=False)
            first = errors[0]
            path = '/' + '/'.join(str(part) for part in first['loc'])
            raise DataUpdateRejected('Replacement input violates the material contract.', path=path) from exc
        code = str(getattr(exc, 'code', 'data_update_rejected'))
        path = str(getattr(exc, 'path', ''))
        if code == "unsupported_projection" and not path:
            # Without a location the plan itself is the problem (an older plan version, or
            # rows that depend on each other in a way this version cannot rebuild), not the
            # data, so the only remedy is a new generation.
            raise _regenerate(_REGENERATE_PLAN) from exc
        raise DataUpdateRejected(str(exc), path=path, code=code) from exc


def _refresh_declarations(plan: Any) -> dict[str, Any]:
    """The stored plan's declarations, or a refusal that asks for a new generation."""
    validation = plan.get("validation") if isinstance(plan, dict) else None
    if not isinstance(validation, dict):
        raise _regenerate("The stored surface has unsupported refresh declarations; generate it again.")
    return validation


def _validate_frozen_authoring(request: GenerateRequest, data: Any, plan: dict[str, Any],
                               validation: dict[str, Any]) -> None:
    """Re-use generation's initial-value rules without projecting or replacing the layout."""
    from littlepress_generation.widget.foundation_adapter import widget_request_from_generate_request
    try:
        answer_data = _with_filled_text(_with_answer_tables(request, data, plan), plan)
        refreshed = widget_request_from_generate_request(request).model_copy(update={"data": answer_data})
    except ValueError as exc:
        raise _regenerate("The stored surface uses an unsupported catalog or render target; generate it again.") from exc
    try:
        root = AuthoringNode.model_validate(validation["root"])
        omitted = [(AuthoringNode.model_validate(block["node"]), block["empty_attribute"])
                   for block in validation["omitted_blocks"]]
        for node, attribute in omitted:
            token = node.attributes.get(attribute, "")
            if (attribute not in WHOLE_DATA_BINDINGS.get(node.tag, ())
                    or not (token.startswith("{$") and token.endswith("}"))):
                raise ValueError("Missing omitted binding declaration.")
        icons = _names(validation.get("allowed_icon_names"))
    except (ValueError, KeyError, TypeError) as exc:
        raise _regenerate(_REGENERATE_DECLARATIONS) from exc
    for node, attribute in omitted:
        _check_omitted_block(node, attribute, answer_data)
    try:
        _compile_components(root, refreshed, icons, action_data=data)
    except ValueError as exc:
        if getattr(exc, "code", None) == "empty_surface":
            return  # Existing rows may be cleared without deleting their compiled layout.
        # This tree compiled with this compiler when the card was generated, so a refusal
        # now comes from the data: pass on its own rule.
        path = str(getattr(exc, "path", ""))
        code = str(getattr(exc, "code", "component_value_invalid"))
        # The compiler names the source of every value rule it checks. A rule it can only
        # pin to a markup node (`/root/<tag>`) has no place in the Host's data, so it keeps
        # the rule and no path rather than a location the Host cannot find.
        node_paths = {"/root"} | {f"/root/{node.tag}" for node in _walk(root)}
        if path in node_paths and path not in {entry["source"] for entry in plan["entries"]}:
            path = ""
        # The compiler writes to the model that wrote the markup. A Host never saw a binding,
        # so it reads the plain pointer inside.
        message = re.sub(r"\{\$([^{}]*)\}", r"\1", str(exc))
        raise DataUpdateRejected(message, path=path, code=code) from exc


def _under_a_shorter_list(pointer: str, data: Any) -> bool:
    """Whether a source is missing only because a list above it now has fewer rows.

    An omitted block can read inside a row the card draws, such as ``/metrics/0/history``.
    When that list is emptied or shortened, the row and its source are gone with it: the
    block is as empty as it was, not a source the Host's data lost.
    """
    tokens = pointer.split("/")[1:] if pointer.startswith("/") else []
    container = data
    for depth, token in enumerate(tokens, start=1):
        try:
            value = read_source(data, "/" + "/".join(tokens[:depth]))
        except ValueError:
            return False  # A missing or repeated tool is generation's refusal to make.
        if value is MISSING:
            return (isinstance(container, list) and re.fullmatch(r"0|[1-9][0-9]*", token) is not None
                    and int(token) >= len(container))
        container = value
    return False


def _names(declared: Any) -> frozenset[str] | None:
    """A stored list of names (icons, components), or None when the generation set none."""
    if declared is None:
        return None
    if not isinstance(declared, list) or not all(isinstance(name, str) for name in declared):
        raise ValueError("A stored name list is not a list of names.")
    return frozenset(declared)


def _check_omitted_block(node: AuthoringNode, attribute: str, data: Any) -> None:
    """A block left out at generation because its source was an empty list.

    The card keeps its layout, so the block stays out while its source is still empty. When
    the source has rows, only a new generation can draw it: `regenerate_required`, at the
    source, like any other refresh only a new generation can answer. Any other value gets generation's own refusal for that source (a missing or
    repeated tool, a missing path, a value that is not a list), because generating again
    would fail the same way: Foundation compiles the stored declaration, and a refusal it
    makes at one of the block's sources is passed on. Its rules for the rows themselves are
    not this check's to apply, since only a new generation draws the block.
    """
    if _empty_block(node, data) is not None or _under_a_shorter_list(node.attributes[attribute][2:-1], data):
        return
    sources = {"" if node.attributes[name] == "{$/}" else node.attributes[name][2:-1]
               for name in WHOLE_DATA_BINDINGS[node.tag] if name in node.attributes}
    document = AuthoringDocument(format=WIDGET_LPML_FORMAT, root=AuthoringNode(tag="ui-surface", attributes={}, children=[node]))
    try:
        compile_widget_components(document, data=data, actions=HostActions(allowed=[], required=[]),
                                  icon_names=frozenset())
    except AuthoringCompileError as exc:
        if exc.code in {"invalid_tool_source", "missing_binding", "invalid_binding"} and exc.path in sources:
            raise DataUpdateRejected(str(exc), path=exc.path, code=exc.code) from exc
    pointer = node.attributes[attribute][2:-1]
    raise DataUpdateRejected(
        f"The previously omitted <{node.tag}> source now has rows; generate it again to show it.",
        path="" if pointer == "/" else pointer, code="regenerate_required")


def validate_host_props(
    request: GenerateRequest,
    surface_messages: Sequence[dict[str, Any]],
    data: dict[str, Any],
    validation: dict[str, Any],
) -> None:
    """Raise `DataUpdateRejected` when the new data breaks a Host node's declared props.

    Generation checks a Host node's props against its `props_schema` once. A refresh
    replaces the values they bind, so it checks them again, against the declarations the
    card was compiled with. A refreshing request that declares a used component
    differently cannot be checked against what the card draws, so it asks for a new
    generation instead.
    """
    create = surface_messages[0].get("createSurface") if surface_messages else None
    components = create.get("components") if isinstance(create, dict) else None
    hosts = [
        component
        for component in components or []
        if isinstance(component, dict) and is_host_component(component.get("component"))
    ]
    if not hosts:
        return
    try:
        stored = {
            declaration.name: declaration
            for declaration in (
                HostComponentDeclaration.model_validate(item)
                for item in validation["host_components"]
            )
        }
    except (KeyError, TypeError, ValidationError) as exc:
        raise _regenerate(_REGENERATE_DECLARATIONS) from exc
    declared = {
        declaration.name: declaration
        for declaration in request.render_target.host_components or []
    }
    data_model = {"data": data}
    for component in hosts:
        name = component["component"]
        declaration = stored.get(name)
        current = declared.get(name)
        if declaration is None or current is None:
            raise _regenerate(
                f"The request does not declare Host component {name!r}, which this surface "
                "draws; generate it again."
            )
        if _drawn(current) != _drawn(declaration):
            raise _regenerate(
                f"The request declares Host component {name!r} differently from the "
                "declaration this surface was generated with; generate it again."
            )
        problem = host_component_problem(component, declaration, data_model)
        if problem is None:
            continue
        relative, message = problem
        runtime = ""
        parts = relative.split("/")
        if len(parts) >= 3 and parts[1] == "props":
            binding = component.get("props", {}).get(parts[2])
            if isinstance(binding, dict) and isinstance(binding.get("path"), str):
                runtime = binding["path"].removeprefix("/data") + relative[len(f"/props/{parts[2]}"):]
        raise DataUpdateRejected(message, path=runtime, code="invalid_component_props")


def _drawn(declaration: HostComponentDeclaration) -> tuple[Any, ...]:
    """The parts of a declaration that decide what the card draws; summary and guidance don't."""
    return (
        declaration.props_schema,
        declaration.actions,
        declaration.fallback_text,
    )


def validate_component_limits(
    surface_messages: Sequence[dict[str, Any]], data: dict[str, Any]
) -> None:
    """Raise `DataUpdateRejected` when the new data overflows a component already drawn.

    The check is the one generation runs: the catalog's `dataShapes` for every component
    that binds a whole block, read through the same `data_shape_errors`. Nothing is
    recompiled; the existing component list is simply paired with a data model whose
    `/data` is the replacement.

    A block that arrived completely empty is allowed through. Generation skips an empty
    block before compiling, but here the component already exists and cannot be taken off
    the card, so the renderer's own fallback draws it. A block with rows but too few to
    read is still refused, which matches what the compiler does at generation time.

    A chart row that lacks a number for one of the chart's `seriesFields` is refused too,
    as it is at generation: the fields were fixed when the card was compiled. So is a
    comparison table or a bar chart longer than the Widget's own row limit, which is
    shorter than the catalog's (the Atlas table and bar chart take more rows for a Flow
    Report).
    """
    if not surface_messages:
        return
    first = surface_messages[0]
    create = first.get("createSurface") if isinstance(first, dict) else None
    if not isinstance(create, dict):
        return
    data_model = create.get("dataModel")
    updated_model = dict(data_model) if isinstance(data_model, dict) else {}
    updated_model["data"] = data
    replayed = [{**first, "createSurface": {**create, "dataModel": updated_model}}]
    # Before the catalog shapes, whose limit for a table or a bar chart is the Report's, not
    # the card's.
    overlong = _over_widget_row_limit(replayed)
    if overlong is not None:
        message, pointer = overlong
        raise DataUpdateRejected(message, path=_caller_path(pointer))
    for error in data_shape_errors(replayed, allow_empty_blocks=True):
        # The caller sent data, so point at the data. `/data` is the surface's own
        # wrapper and is not part of the body the caller posted.
        raise DataUpdateRejected(error.message, path=_caller_path(error.data_path or error.path))
    missing = _missing_series_value(replayed)
    if missing is not None:
        message, pointer = missing
        raise DataUpdateRejected(message, path=_caller_path(pointer))
    from littlepress_generation.surface.validation import text_budget_issue
    over_budget = text_budget_issue(replayed)
    if over_budget is not None:
        raise DataUpdateRejected(over_budget.message, path="", code=over_budget.code)


def _caller_path(path: str) -> str:
    """A surface pointer in the caller's terms: without the surface's own `/data` wrapper."""
    return path[len("/data") :] if path.startswith("/data") else path


# The components whose Atlas data shape takes more rows than a Chat Widget card shows
# (the extra rows are for a Flow Report): the card's own limit, what to call the
# component, and what to send instead.
_WIDGET_ROW_LIMITS: dict[str, tuple[int, str, str]] = {
    "ComparisonTable_Default": (
        WIDGET_MAX_COMPARISON_ROWS,
        "table",
        CATALOG_SHAPE_REMEDIES["ComparisonTable_Default"],
    ),
    "InsightChart_BarChart": (
        WIDGET_MAX_BAR_ROWS,
        "bar chart",
        "Keep the rows that matter and group the rest into one row.",
    ),
}


def _over_widget_row_limit(messages: Sequence[dict[str, Any]]) -> tuple[str, str] | None:
    """The first table or bar chart the refreshed rows make longer than a Widget shows."""
    data_model = data_model_of(messages)
    for component in components_of(messages):
        limit = _WIDGET_ROW_LIMITS.get(str(component.get("component")))
        if limit is None:
            continue
        most, noun, remedy = limit
        items = component.get("items")
        pointer = items.get("path") if isinstance(items, dict) else None
        if not isinstance(pointer, str) or not pointer.startswith("/"):
            continue
        rows = resolve_pointer(data_model, pointer)
        if isinstance(rows, list) and len(rows) > most:
            return (
                f"{component.get('component')}.items has {len(rows)} items; a Chat Widget "
                f"{noun} shows at most {most}. {remedy}",
                pointer,
            )
    return None


def _is_chart_number(value: Any) -> bool:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    # An integer too large for a float (``10**401`` parses from JSON) is not a number here,
    # and isfinite would raise on it.
    try:
        return isfinite(value)
    except OverflowError:
        return False


def _missing_series_value(messages: Sequence[dict[str, Any]]) -> tuple[str, str] | None:
    """The first refreshed row that lacks a number for a series its chart draws.

    A chart keeps the `seriesFields` it was compiled with; a refresh cannot rename them.
    Generation refuses a row without a number in every named field, so a refresh does too
    rather than quietly drawing a gap, or a fallback when no row has the field any more.
    The message names the component, the row and the field, never a value.
    """
    data_model = data_model_of(messages)
    for component in components_of(messages):
        fields = component.get("seriesFields")
        items = component.get("items")
        if not (isinstance(fields, list) and fields and isinstance(items, dict)):
            continue
        pointer = items.get("path")
        if not isinstance(pointer, str) or not pointer.startswith("/"):
            continue
        rows = resolve_pointer(data_model, pointer)
        if not isinstance(rows, list):
            continue
        for index, row in enumerate(rows):
            for field in fields:
                value = row.get(field) if isinstance(row, dict) else None
                if not _is_chart_number(value):
                    return (
                        f"{component.get('component')}.items row {index + 1} has no number in "
                        f'"{field}". Every row must carry a number for each field the chart '
                        f"draws ({', '.join(str(name) for name in fields)}); send the same "
                        "fields as the data the card was generated from.",
                        f"{pointer}/{index}",
                    )
    return None


def compile_data_update(
    request: GenerateRequest,
    data: Any,
    *,
    projection_plan: dict[str, Any],
    surface_messages: Sequence[dict[str, Any]],
    surface_id: str,
    run_id: str,
    update_id: str,
    revision: int,
    source: ArtifactSource,
    catalog_id: str,
    catalog_version: str,
) -> SurfaceDataUpdate:
    """Replace business data while preserving runtime state and surface metadata.

    The components are untouched, so the renderer keeps the card it already drew and only
    rebinds the values under `/data`. The new data replaces the old one as given, the same
    way generation used the original data.

    `surface_messages` are the A2UI messages of the artifact being refreshed. They are
    required, not optional: they are the only way to know what the card is actually
    drawing, and a refresh that skipped them would be the hole this parameter closes.
    """
    try:
        validation = _refresh_declarations(projection_plan)
        projected = validate_data_update(request, data, projection_plan=projection_plan)
        try:
            validate_component_limits(surface_messages, projected)
            validate_host_props(request, surface_messages, projected, validation)
        except DataUpdateRejected as exc:
            path = exc.path
            # Shared rows may live under an aliased field in a parent row. Use their
            # final runtime location and prefer that specific source over its parent.
            locations = [(entry.get("shared_runtime", "/" + entry["runtime"]), entry["source"])
                         for entry in projection_plan.get("entries", [])]
            for runtime, original in sorted(locations, key=lambda item: len(item[0]), reverse=True):
                if path == runtime or path.startswith(runtime + "/"):
                    path = original + path[len(runtime):]
                    break
            raise DataUpdateRejected(str(exc), path=path, code=exc.code) from exc
        _validate_frozen_authoring(request, data, projection_plan, validation)
    except DataUpdateRejected as exc:
        from littlepress_generation.lpml import canonical_pointer
        path = exc.path
        error_message = str(exc)
        if exc.code == "invalid_tool_source" and path:
            error_message += f" Selected source declaration: {path}."
        if path and exc.code != "invalid_action_payload":
            try:
                canonical, problem = canonical_pointer(data, path, strict_tools=True)
                path = canonical if problem is None else ""
            except ValueError:
                path = ""
        raise DataUpdateRejected(error_message, path=path, code=exc.code) from exc
    except Exception as exc:
        # The plan is this compiler's, and the data broke no rule: a server bug.
        raise DataUpdateFailed() from exc
    message: dict[str, Any] = {
        "version": A2UI_PROTOCOL_VERSION,
        "updateDataModel": {"surfaceId": surface_id, "path": "/data", "value": projected},
    }
    return SurfaceDataUpdate(
        update_id=update_id,
        request_id=request.request_id,
        run_id=run_id,
        surface_id=surface_id,
        revision=revision,
        protocol=asdict(_PROTOCOL),
        catalog={"id": catalog_id, "version": catalog_version},
        messages=[message],
        source={str(k): str(v) for k, v in source.model_dump(mode="json").items()},
    )


__all__ = [
    "A2UI_SCHEMA_COMMIT",
    "DataUpdateFailed",
    "DataUpdateRejected",
    "SurfaceDataUpdate",
    "compile_data_update",
    "request_data",
    "validate_component_limits",
    "validate_data_update",
]
