"""Copy only component and action reads into a stable, shallow runtime data model."""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
import json
import math
from typing import Any

from littlepress_contracts.contracts import AuthoringNode, HostActions, validate_input_json
from littlepress_contracts.contracts import (
    UnusablePayloadSchema,
    has_text,
    json_byte_size,
    payload_schema_problem,
    validate_payload_instance,
)
from .calculation import (
    CalculationRuntimeError,
    MAX_SAFE_INTEGER,
    calculation_binding_rules,
    parse_integer_source,
)
from .host_components import is_host_component
from .pointers import MISSING, read_source, resolve_json_pointer
from .surface import FoundationCompileError


def _clone_json(value: Any) -> Any:
    """Fast recursive clone for JSON-shaped values (falls back to ``deepcopy`` for other types)."""
    t = type(value)
    if t is str or t is int or t is float or t is bool or value is None:
        return value
    if t is dict:
        return {k: _clone_json(v) for k, v in value.items()}
    if t is list:
        return [_clone_json(item) for item in value]
    return deepcopy(value)

PLAN_VERSION = 1
_CELL_KEYS = frozenset({"value", "previous", "highlight", "tone"})


@dataclass
class WidgetDataProjection:
    data: dict[str, Any]
    components: list[dict[str, Any]]
    actions: HostActions
    plan: dict[str, Any]


def _error(code: str, path: str, message: str) -> FoundationCompileError:
    return FoundationCompileError(code, path, message)


def _escape(token: str) -> str:
    return token.replace("~", "~0").replace("/", "~1")


def _source(data: Any, pointer: str) -> str:
    _read(data, pointer)
    return pointer


def _read(data: Any, pointer: str) -> Any:
    try:
        value = read_source(data, pointer)
    except FoundationCompileError:
        raise
    except ValueError as exc:
        raise _error("invalid_binding", pointer, str(exc)) from exc
    if value is MISSING:
        raise _error("missing_binding", pointer, "A selected source path is missing.")
    return value


def _input(data: Any) -> None:
    try:
        validate_input_json(data)
    except ValueError as exc:
        code = getattr(exc, "type", "invalid_json")
        raise _error(code, "/data", str(exc)) from exc
    if json_byte_size(data) > 1024 * 1024:
        raise _error("input_size", "/data", "Input JSON exceeds 1 MiB.")


def _type(value: Any) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, (int, float)):
        return "number"
    if isinstance(value, str):
        return "string"
    if isinstance(value, list):
        return "array"
    return "object"


def _cells(value: Any, path: str) -> Any:
    """Comparison cells have a fixed documented read set, including scalar cells."""
    if not isinstance(value, list):
        raise _error("invalid_binding_type", path, "Comparison cells must be an array.")
    result = []
    for cell in value:
        if isinstance(cell, dict):
            result.append(
                {
                    key: deepcopy(item)
                    for key, item in cell.items()
                    if key in _CELL_KEYS
                }
            )
            for item in result[-1].values():
                _leaf_rule(item, path)
        else:
            _leaf_rule(cell, path)
            result.append(cell)
    return result


def _leaf_rule(value: Any, path: str) -> dict[str, Any]:
    if isinstance(value, dict) or (
        isinstance(value, list) and any(isinstance(item, (dict, list)) for item in value)
    ):
        raise _error(
            "unsupported_projection",
            path,
            "This binding does not identify the leaf fields the component reads.",
        )
    return {
        "type": _type(value),
        "items": sorted({_type(item) for item in value}) if isinstance(value, list) else [],
    }


def _check_leaf(value: Any, rule: dict[str, Any], path: str) -> None:
    allowed_types = rule.get("types") or [rule["type"]]
    if _type(value) not in allowed_types:
        raise _error(
            "invalid_binding_type",
            path,
            "Expected JSON type: " + " or ".join(allowed_types) + ".",
        )
    if rule.get("safe_integer") and isinstance(value, (int, float)):
        if (
            isinstance(value, bool)
            or abs(value) > MAX_SAFE_INTEGER
            or not math.isfinite(value)
            or not float(value).is_integer()
        ):
            raise _error(
                "calculation_type", path, "A calculation number must be a safe integer."
            )
    if rule.get("integer_string") and isinstance(value, str):
        try:
            # This shared parser checks decimal grammar, the 512-character limit,
            # and the safe-integer bound for authoritative string sources.
            parse_integer_source(value, {path})
        except CalculationRuntimeError as exc:
            raise _error(exc.code, path, str(exc)) from exc
    allowed_values = rule.get("allowed")
    if isinstance(allowed_values, list) and value not in allowed_values:
        raise _error("unsupported_currency", path, "formatMoney currently accepts only CNY.")
    if isinstance(value, (dict, list)):
        _leaf_rule(value, path)
        items = rule.get("items", [])
        if (
            isinstance(value, list)
            and items
            and any(_type(item) not in items for item in value)
        ):
            raise _error(
                "invalid_binding_type",
                path,
                "Expected array item type: " + " or ".join(items) + ".",
            )


def _paths(value: Any, *, relative: bool = False) -> list[str]:
    result: list[str] = []
    if isinstance(value, dict):
        for key, item in value.items():
            if key == "path" and isinstance(item, str):
                if relative and not item.startswith("/"):
                    result.append("/" + item)
            else:
                result.extend(_paths(item, relative=relative))
    elif isinstance(value, list):
        for item in value:
            result.extend(_paths(item, relative=relative))
    return result


def _template_members(
    by_id: dict[str, dict[str, Any]], template_id: str
) -> list[dict[str, Any]]:
    """A repeated template: its component and the static children below it, root first.

    A nested repeated list (``children`` with a path) starts its own row scope, so the
    walk stops there.
    """
    found: list[dict[str, Any]] = []
    pending, seen = [template_id], set()
    for identifier in pending:
        if identifier in seen or identifier not in by_id:
            continue
        seen.add(identifier)
        component = by_id[identifier]
        found.append(component)
        for key in ("child", "children"):
            value = component.get(key)
            references = [value] if isinstance(value, str) else value
            if isinstance(references, list):
                pending.extend(item for item in references if isinstance(item, str))
    return found


def _windowed(value: Any, window: Any) -> tuple[Any, int]:
    """The rows a windowed reader sees, and the source index of the first of them.

    ``window`` is N from a chart's ``window="last:N"``: the last N rows of the list, in
    source order. Nothing is reordered, combined or added. Without a window, or for a value
    that is not a list (reported by the caller), the value is returned whole.
    """
    if window is None or not isinstance(value, list) or len(value) <= window:
        return value, 0
    return value[-window:], len(value) - window


def _window_key(source: str, window: Any) -> str:
    """The identity of a windowed read. Its rows are a different selection from the same
    source read whole, so the two never share a runtime copy or a read location."""
    return source if window is None else f"{source}#last:{window}"


def _put(row: dict[str, Any], path: str, value: Any) -> None:
    tokens = [raw.replace("~1", "/").replace("~0", "~") for raw in path[1:].split("/")]
    current: Any = row
    for token in tokens[:-1]:
        current = (
            current[int(token)] if isinstance(current, list) else current.setdefault(token, {})
        )
    if isinstance(current, list):
        current[int(tokens[-1])] = _clone_json(value)
    else:
        current[tokens[-1]] = _clone_json(value)


def project_widget_data(
    data: Any,
    components: list[dict[str, Any]],
    actions: HostActions,
    *,
    component_origins: dict[str, AuthoringNode] | None = None,
    chart_windows: dict[str, int] | None = None,
) -> WidgetDataProjection:
    """Freeze selected reads; the private plan must never be added to an artifact.

    ``chart_windows`` maps a chart component ID to N from its ``window="last:N"``. That
    chart's rows are copied as the last N rows of its source, and the plan records the
    window so a refresh takes the latest N of the new rows. Another reader of the same
    source still gets every row.
    """
    _input(data)
    calculation_rules = calculation_binding_rules(components)
    projected_components = _clone_json(components)
    # A shallow copy per component keeps the caller's dicts out of the returned plan (which
    # reads templates through this index) without paying for a second full deep copy.
    by_id = {component["id"]: dict(component) for component in components}
    entries: list[dict[str, Any]] = []
    slots: dict[str, str] = {}
    action_uses: list[dict[str, Any]] = []
    # Every reader as (holder, key, source, implicit row fields, template ID); the holder's
    # key ends up with the final runtime pointer once reads have been shared.
    readers: list[
        tuple[dict[str, Any], str, str, list[str] | None, str | None, int | None]
    ] = []
    windows = chart_windows or {}
    template_reads: dict[str, list[tuple[str, dict[str, Any]]]] = {}

    row_scope = {
        member["id"]: component["children"]["componentId"]
        for component in components
        if isinstance(component.get("children"), dict)
        for member in _template_members(by_id, component["children"].get("componentId", ""))
    }
    row_aliases: dict[str, str] = {}
    selected_paths = {path for component in components for path in _paths(component, relative=True)}
    reserved = {path.split("/")[1] for path in selected_paths}

    def row_path(path: str) -> str:
        if len(path.split("/")) <= 24 and not any(
            path.startswith(parent + "/") for parent in selected_paths
        ):
            return path
        if path not in row_aliases:
            candidate = f"__lp{len(row_aliases)}"
            while candidate in reserved:
                candidate += "_"
            reserved.add(candidate)
            row_aliases[path] = "/" + candidate
        return row_aliases[path]

    def slot(
        pointer: str,
        fields: list[str] | None = None,
        id_path: str | None = None,
        *,
        whole_json: bool = False,
        json_fields: set[str] | None = None,
        window: int | None = None,
    ) -> str:
        selected_json = json_fields or set()
        source = _source(data, pointer)
        signature = source + "|" + json.dumps(fields) + "|" + str(id_path) + "|" + str(window)
        previous_runtime = slots.get(signature)
        if previous_runtime and fields is None:
            if not whole_json and fields is None:
                previous_entry = entries[int(slots[signature].rsplit("v", 1)[1])]
                if previous_entry["kind"] == "json":
                    previous_entry.update(kind="leaf", rule=_leaf_rule(_read(data, source), source))
            return slots[signature]
        name = previous_runtime[6:] if previous_runtime else f"v{len(entries)}"
        value, offset = _windowed(_read(data, source), window)
        entry: dict[str, Any] = {"source": source, "runtime": name}
        if window is not None:
            entry["window"] = window
        if whole_json:
            entry.update(kind="json")
        elif fields is None:
            entry.update(kind="leaf", rule=_leaf_rule(value, source))
        else:
            if not isinstance(value, list):
                raise _error("invalid_binding_type", source, "A repeated source must be an array.")
            rules = []
            for field in sorted(set(fields)):
                values = [resolve_json_pointer(row, field) for row in value]
                present = [item for item in values if item is not MISSING]
                if not present:
                    rules.append(
                        {
                            "path": field,
                            "runtime_path": row_path(field),
                            "required": field in selected_json,
                            "types": [],
                            "items": [],
                            "selection": "json" if field in selected_json else None,
                        }
                    )
                    continue
                selection = (
                    "json"
                    if field in selected_json
                    else "comparison_cells"
                    if field == "/cells"
                    else None
                )
                leaf_rules: list[dict[str, Any]] = (
                    [{"type": "array", "items": []}]
                    if selection
                    else [
                        _leaf_rule(item, f"{source}/{offset + index}{field}")
                        for index, item in enumerate(values)
                        if item is not MISSING
                    ]
                )
                rules.append(
                    {
                        "path": field,
                        "runtime_path": row_path(field),
                        "required": True if selection == "json" else len(present) == len(values),
                        "types": []
                        if selection == "json"
                        else sorted({rule["type"] for rule in leaf_rules}),
                        "items": sorted({kind for rule in leaf_rules for kind in rule["items"]}),
                        "selection": selection,
                    }
                )
            entry.update(kind="rows", fields=rules, id_path=id_path)
        if previous_runtime:
            previous_entry = entries[int(previous_runtime.rsplit("v", 1)[1])]
            previous_entry["fields"] = entry["fields"]
        else:
            entries.append(entry)
        slots[signature] = "/data/" + name
        return slots[signature]

    def row_fields(component: dict[str, Any], prop: str) -> tuple[list[str], str | None] | None:
        name = component["component"]
        if prop == "options":
            return (["/value", "/label", "/disabled"], "/value")
        if prop == "columns" and name == "ComparisonTable_Default":
            return (["/label", "/unit"], None)
        if prop == "children" and isinstance(component[prop], dict):
            template = by_id.get(component[prop].get("componentId"))
            if template is None:
                raise _error("unsupported_projection", "", "Repeated template is missing.")
            members = _template_members(by_id, template["id"])
            fields = [path for member in members for path in _paths(member, relative=True)]
            item_id = template.get("itemId")
            id_path = "/" + item_id["path"] if isinstance(item_id, dict) else None
            if any(child.get("valuePath") for child in members):
                raise _error(
                    "unsupported_projection",
                    "",
                    "Repeated forms require stable field and row identity.",
                )
            return fields, id_path
        if prop not in {"items", "values"}:
            return None
        if name.startswith("InsightChart_"):
            return (
                [
                    "/" + component.get("labelField", "label"),
                    *["/" + field for field in component["seriesFields"]],
                ],
                None,
            )
        if name in {"MetricGroup_Default", "MetricStrip_MetricRow"}:
            return (["/label", "/value", "/icon", "/emphasis"], None)
        if name in {"StepTimeline_Default", "BenefitList_StepFlow"}:
            return (
                [
                    "/" + component.get(key, default)
                    for key, default in [
                        ("titleField", "title"),
                        ("detailField", "detail"),
                        ("stateField", "state"),
                    ]
                ],
                None,
            )
        if name == "ComparisonTable_Default":
            return (["/label", "/cells"], None)  # nested cells need explicit recursive declarations
        if name == "lp.chart-elements":
            origin = (component_origins or {}).get(component["id"])
            if origin is None:
                raise _error(
                    "unsupported_projection",
                    "",
                    "Chart leaf selection needs its authoring declaration.",
                )
            attrs = origin.attributes
            if origin.tag == "ui-chart":
                return (
                    [
                        "/" + attrs.get("label-path", "label"),
                        *[
                            "/" + field.strip()
                            for field in attrs.get("series-paths", "value").split(",")
                        ],
                    ],
                    None,
                )
            if origin.tag == "ui-metric-group":
                return (["/label", "/value", "/icon", "/emphasis"], None)
            if origin.tag == "ui-timeline":
                return (
                    [
                        "/" + attrs.get(key, default)
                        for key, default in [
                            ("title-path", "title"),
                            ("detail-path", "detail"),
                            ("state-path", "state"),
                        ]
                    ],
                    None,
                )
            raise _error(
                "unsupported_projection",
                "",
                "This complex component cannot declare its leaf reads in Lite.",
            )
        return None

    def declarations(component: dict[str, Any], prop: str, runtime_path: str) -> None:
        """Type rules come from the component read contract, including empty row sets."""
        entry = entries[int(runtime_path.rsplit("v", 1)[1])]
        name = component["component"]
        if entry["kind"] == "json" or prop in {"tapAction", "submitAction", "itemAction", "action"}:
            return
        if entry["kind"] == "leaf":
            rule = entry["rule"]
            if rule["type"] == "array" and prop not in {
                "valuePath",
                "seriesLabels",
                "tapAction",
                "submitAction",
                "itemAction",
                "action",
            }:
                raise _error(
                    "unsupported_projection",
                    entry["source"],
                    "This component property requires a scalar leaf binding.",
                )
            if prop == "valuePath" and rule["type"] == "array" and not rule["items"]:
                rule["items"] = ["string"]
            if prop == "valuePath" or prop == "value" and component.get("valuePath"):
                if name in {"lp.checkbox", "LPCheckbox_Default"}:
                    rule["types"] = ["boolean"]
                elif rule["type"] == "array":
                    rule["types"], rule["items"] = ["array"], ["string"]
                else:
                    rule["types"] = ["string", "number", "null"]
            elif name in {"lp.text", "LPText_Default", "lp.stat", "LPStat_Default"} or prop in {
                "text",
                "label",
                "title",
                "caption",
                "hint",
                "error",
                "placeholder",
                "summary",
                "unit",
                "tone",
                "heading",
                "alt",
                "accessibility",
            }:
                rule["types"] = ["null", "string", "number", "boolean"]
            elif rule["type"] == "null":
                rule["types"] = ["null", "string"]
            entry.setdefault("rules", []).append(deepcopy(rule))
            return
        policies: dict[str, tuple[list[str], bool]] = {}
        if prop == "options":
            policies = {
                "/value": (["string"], True),
                "/label": (["string"], True),
                "/disabled": (["boolean"], False),
            }
        elif prop == "children":
            template = by_id[component["children"]["componentId"]]
            members = _template_members(by_id, template["id"])
            for key, binding in [
                (key, member.get(key))
                for member in [*members[1:], template]
                for key in [
                    "itemId",
                    "title",
                    "subtitle",
                    "leadingIcon",
                    "text",
                    "label",
                    "value",
                    "meta",
                ]
            ]:
                if isinstance(binding, dict) and isinstance(binding.get("path"), str):
                    policies["/" + binding["path"]] = (
                        ["string"]
                        if key == "itemId"
                        else ["string", "number", "boolean"]
                        if key == "title"
                        else ["string", "null"]
                        if key == "leadingIcon"
                        else ["string", "number", "boolean", "null"],
                        key in {"itemId", "title"},
                    )
        elif name.startswith("InsightChart_"):
            policies["/" + component.get("labelField", "label")] = (["string", "number"], True)
            policies.update(
                {"/" + field: (["number"], True) for field in component["seriesFields"]}
            )
        elif name in {"MetricGroup_Default", "MetricStrip_MetricRow"}:
            policies = {
                "/label": (["string"], True),
                "/value": (["string", "number"], True),
                "/icon": (["string", "null"], False),
                "/emphasis": (["string"], False),
            }
        elif name in {"StepTimeline_Default", "BenefitList_StepFlow"}:
            policies = {
                "/" + component.get(key, default): (
                    ["string", "null"] if key in {"detailField", "stateField"} else ["string"],
                    key == "titleField",
                )
                for key, default in [
                    ("titleField", "title"),
                    ("detailField", "detail"),
                    ("stateField", "state"),
                ]
            }
        elif name == "ComparisonTable_Default":
            policies = {
                "/label": (["string"], True),
                "/unit": (["string", "null"], False),
                "/cells": (["array"], True),
            }
        elif name == "lp.chart-elements":
            origin = (component_origins or {})[component["id"]]
            attrs = origin.attributes
            if origin.tag == "ui-chart":
                legacy = attrs.get("kind", "bar") in {"bar", "line", "diverging"} and not any(
                    key in attrs for key in {"label-path", "series-paths", "series-labels"}
                )
                policies["/" + attrs.get("label-path", "label")] = (
                    ["string", "number", "null"],
                    not legacy,
                )
                policies.update(
                    {
                        "/" + field.strip(): (
                            ["string", "number", "boolean", "null"] if legacy else ["number"],
                            not legacy,
                        )
                        for field in attrs.get("series-paths", "value").split(",")
                    }
                )
            elif origin.tag == "ui-metric-group":
                policies = {
                    "/label": (["string"], True),
                    "/value": (["string", "number"], True),
                    "/icon": (["string", "null"], False),
                    "/emphasis": (["string"], False),
                }
            elif origin.tag == "ui-timeline":
                policies = {
                    "/" + attrs.get(key, default): (
                        ["string", "null"] if key in {"detail-path", "state-path"} else ["string"],
                        key == "title-path",
                    )
                    for key, default in [
                        ("title-path", "title"),
                        ("detail-path", "detail"),
                        ("state-path", "state"),
                    ]
                }
        for rule in entry["fields"]:
            if rule["path"] in policies:
                types, required = policies[rule["path"]]
                rule["types"], rule["required"] = types, required
                if prop == "children" and by_id[component["children"]["componentId"]].get(
                    "title"
                ) == {"path": rule["path"].lstrip("/")}:
                    rule["nonempty"] = True
                if rule["path"] == "/cells" and name == "ComparisonTable_Default":
                    rule["selection"] = "comparison_cells"
        entry.setdefault("field_checks", []).append(deepcopy(entry["fields"]))

    def json_fields_for(component: dict[str, Any], prop: str) -> set[str]:
        if prop != "children" or not isinstance(component.get("children"), dict):
            return set()
        names: set[str] = set()
        pending: list[Any] = _template_members(by_id, component["children"]["componentId"])
        while pending:
            value = pending.pop()
            if isinstance(value, dict):
                event = value.get("event")
                if isinstance(event, dict) and isinstance(event.get("name"), str):
                    names.add(event["name"])
                pending.extend(value.values())
            elif isinstance(value, list):
                pending.extend(value)
        return {
            binding.path
            for action in actions.allowed
            if action.name in names
            for binding in action.payload_bindings.values()
            if binding.source == "item"
        }

    def rewrite(value: Any, component: dict[str, Any], prop: str) -> Any:
        if isinstance(value, dict):
            value = dict(value)
            pointer = value.get("path")
            if isinstance(pointer, str) and (pointer == "/data" or pointer.startswith("/data/")):
                fields = row_fields(component, prop)
                window = windows.get(component["id"]) if prop == "items" and fields else None
                value["path"] = slot(
                    pointer[5:],
                    *(fields or (None, None)),
                    # A Host node's schema is the Host's, not a catalog read contract, so
                    # its reads are copied whole and checked against that schema later.
                    whole_json=prop in {"tapAction", "submitAction", "itemAction", "action"}
                    or is_host_component(component.get("component")),
                    json_fields=json_fields_for(component, prop),
                    window=window,
                )
                declarations(component, prop, value["path"])
                entry = entries[int(value["path"].rsplit("v", 1)[1])]
                for rule in calculation_rules.get(pointer, []):
                    entry.setdefault("rules", []).append(deepcopy(rule))
                template = value.get("componentId") if prop == "children" and fields else None
                implicit = fields[0] if fields and template is None else None
                readers.append((value, "path", pointer[5:], implicit, template, window))
            elif isinstance(pointer, str) and pointer and not pointer.startswith("/"):
                value["path"] = row_path("/" + pointer).lstrip("/")
                template_reads.setdefault(row_scope.get(component["id"], ""), []).append(
                    ("/" + pointer, value)
                )
            for key, child in value.items():
                if key != "path":
                    value[key] = rewrite(child, component, prop)
            return value
        if isinstance(value, list):
            return [rewrite(child, component, prop) for child in value]
        return value

    for component in projected_components:
        for prop, value in list(component.items()):
            if prop == "valuePath" and isinstance(value, str) and value.startswith("/data/"):
                component[prop] = slot(value[5:])
                declarations(component, prop, component[prop])
                readers.append((component, prop, value[5:], None, None, None))
            else:
                component[prop] = rewrite(value, component, prop)
    used_names: set[str] = set()

    def events(value: Any, item_runtime: str | None = None, form: bool = False) -> None:
        if isinstance(value, dict):
            if isinstance(value.get("event"), dict):
                name = value["event"].get("name")
                if isinstance(name, str):
                    used_names.add(name)
                    action_uses.append({"name": name, "item_runtime": item_runtime, "form": form})
            for child in value.values():
                events(child, item_runtime, form)
        elif isinstance(value, list):
            for child in value:
                events(child, item_runtime, form)

    repeated: dict[str, str] = {}
    for component in projected_components:
        children = component.get("children")
        if isinstance(children, dict) and isinstance(children.get("path"), str):
            repeated[children["componentId"]] = children["path"][6:]
    repeated = {member: repeated[root] for member, root in row_scope.items() if root in repeated}
    for component in projected_components:
        events(
            component,
            repeated.get(component["id"]),
            component.get("component") in {"lp.form", "LPForm_Default"},
        )
    source_actions = actions.model_dump(mode="json")
    action_copy = deepcopy(source_actions)
    action_reads: list[tuple[dict[str, Any], str]] = []
    for action in action_copy["allowed"]:
        if action["name"] not in used_names:
            continue
        for binding in action["payload_bindings"].values():
            if binding["source"] == "data":
                action_reads.append((binding, binding["path"]))
                binding["path"] = slot(binding["path"], whole_json=True)[5:]
            else:
                binding["path"] = row_path(binding["path"])
    item_sources = [
        entries[int(use["item_runtime"][1:])]["source"] if use["item_runtime"] else None
        for use in action_uses
    ]
    _share_reads(entries, projected_components, action_copy, action_uses, source_actions)

    reads: list[dict[str, Any]] = [
        {"source": source, "runtime": binding["path"]} for binding, source in action_reads
    ]
    for holder, key, source, fields, template, window in readers:
        read: dict[str, Any] = {"source": source, "runtime": holder[key][5:]}
        if window is not None:
            read["window"] = window
        if template is not None:
            read["fields"] = [
                {"path": field, "runtime_path": "/" + binding["path"]}
                for field, binding in template_reads.pop(template, [])
            ]
        elif fields is not None:
            read["fields"] = [
                {"path": field, "runtime_path": field}
                | ({"selection": "comparison_cells"} if field == "/cells" else {})
                for field in sorted(set(fields))
            ]
        reads.append(read)
    if template_reads:
        raise _error(
            "unsupported_projection", "", "A relative binding is outside a repeated template."
        )
    projected = {action["name"]: action["payload_bindings"] for action in action_copy["allowed"]}
    originals = {action["name"]: action for action in source_actions["allowed"]}
    for use, source in zip(action_uses, item_sources, strict=True):
        if source is None:
            continue
        original = originals[use["name"]]
        reads.append(
            {
                "source": source,
                "runtime": "/" + use["item_runtime"],
                "fields": [
                    {
                        "path": binding["path"],
                        "runtime_path": use.get("item_bindings", {}).get(
                            field, projected[use["name"]][field]["path"]
                        ),
                    }
                    for field, binding in original["payload_bindings"].items()
                    if binding["source"] == "item"
                ],
            }
        )

    plan = {
        "version": PLAN_VERSION,
        "entries": entries,
        "actions": action_copy["allowed"],
        "action_uses": action_uses,
        "source_actions": source_actions,
        "reads": reads,
    }
    runtime = _refresh(data, plan)
    return WidgetDataProjection(
        runtime, projected_components, HostActions.model_validate(action_copy), plan
    )


def _share_reads(
    entries: list[dict[str, Any]],
    components: list[dict[str, Any]],
    actions: dict[str, Any],
    uses: list[dict[str, Any]],
    sources: dict[str, Any],
) -> None:
    """Assign each selected value one runtime location, retaining all read validators."""
    whole = [entry for entry in entries if entry["kind"] in {"leaf", "json"}]
    rows = [entry for entry in entries if entry["kind"] == "rows"]
    groups: dict[str, dict[str, Any]] = {}
    member_group: dict[str, dict[str, Any]] = {}
    for entry in rows:
        key = _window_key(entry["source"], entry.get("window"))
        group = groups.setdefault(key, {"owner": entry, "members": [], "extra": []})
        group["members"].append(entry)
        member_group[entry["runtime"]] = group
    # A windowed group holds only the last rows of its source, so it is its own copy: it is
    # never placed inside a whole-value copy, nor holds or sits inside another row selection.
    plain = {key: group for key, group in groups.items() if "window" not in group["owner"]}
    shared: dict[str, str] = {}
    for group in groups.values():
        owner = group["owner"]
        parents = [
            entry
            for entry in whole
            if entry["kind"] == "json"
            and "window" not in owner
            and (
                entry["source"] == owner["source"]
                or not entry["source"]
                or owner["source"].startswith(entry["source"] + "/")
            )
        ]
        group["raw"] = bool(parents)
        if parents:
            parent = min(parents, key=lambda entry: len(entry["source"]))
            group["target"] = "/" + parent["runtime"] + owner["source"][len(parent["source"]) :]
        else:
            group["target"] = "/" + owner["runtime"]
        for entry in group["members"]:
            if "/" + entry["runtime"] != group["target"]:
                shared["/" + entry["runtime"]] = group["target"]
                entry["shared_runtime"] = group["target"]
    row_reads: list[tuple[dict[str, Any], dict[str, Any], int, str]] = []
    for entry in whole:
        parents = [
            parent
            for parent in whole
            if parent is not entry
            and (not parent["source"] or entry["source"].startswith(parent["source"] + "/"))
        ]
        if parents:
            owner = min(parents, key=lambda parent: len(parent["source"]))
            target = "/" + owner["runtime"] + entry["source"][len(owner["source"]) :]
            shared["/" + entry["runtime"]] = target
            entry["shared_runtime"] = target
            continue
        matching = [
            group
            for source, group in plain.items()
            if entry["source"].startswith(source + "/")
            and entry["source"][len(source) + 1 :].split("/", 1)[0].isascii()
            and entry["source"][len(source) + 1 :].split("/", 1)[0].isdecimal()
        ]
        if matching:
            group = max(matching, key=lambda item: len(item["owner"]["source"]))
            tail = entry["source"][len(group["owner"]["source"]) + 1 :].split("/", 1)
            index, field = int(tail[0]), "/" + tail[1] if len(tail) > 1 else ""
            group["extra"].append(
                {
                    "path": field,
                    "row_index": index,
                    "selection": "json" if entry["kind"] == "json" else None,
                }
            )
            row_reads.append((entry, group, index, field))
    # Nested collections are selections inside an existing row, not separate value copies.
    for group in sorted(plain.values(), key=lambda item: len(item["owner"]["source"])):
        source = group["owner"]["source"]
        parents = [
            parent
            for parent in plain.values()
            if parent is not group
            and source.startswith(parent["owner"]["source"] + "/")
            and source[len(parent["owner"]["source"]) + 1 :].split("/", 1)[0].isascii()
            and source[len(parent["owner"]["source"]) + 1 :].split("/", 1)[0].isdecimal()
        ]
        if not parents:
            continue
        parent = max(parents, key=lambda item: len(item["owner"]["source"]))
        tail = source[len(parent["owner"]["source"]) + 1 :].split("/", 1)
        if len(tail) != 2:
            raise _error(
                "unsupported_projection",
                source,
                "Nested row selections must identify an array field.",
            )
        index, field = int(tail[0]), "/" + tail[1]
        group["parent"] = (parent, index, field)
        parent.setdefault("children", []).append(group)
        selected = [
            rule
            for member in parent["members"]
            for check in member.get("field_checks", [member["fields"]])
            for rule in check
        ] + list(parent["extra"])
        group["raw"] = (
            group["raw"]
            or parent["raw"]
            or any(
                rule.get("row_index", index) == index
                and rule.get("selection") == "json"
                and (
                    not rule["path"]
                    or field == rule["path"]
                    or field.startswith(rule["path"] + "/")
                )
                for rule in selected
            )
        )
        for rule in selected:
            if rule.get("row_index", index) != index or not rule["path"].startswith(field + "/"):
                continue
            descendant = rule["path"][len(field) + 1 :].split("/", 1)
            if descendant[0].isascii() and descendant[0].isdecimal():
                group["extra"].append(
                    {
                        "path": "/" + descendant[1] if len(descendant) > 1 else "",
                        "row_index": int(descendant[0]),
                        "selection": rule.get("selection"),
                    }
                )
        parent["extra"].append(
            {
                "path": field,
                "row_index": index,
                "selection": "rows",
                "rows_runtime": group["owner"]["runtime"],
            }
        )
    for group in groups.values():
        fields = [
            rule
            for entry in group["members"]
            for check in entry.get("field_checks", [entry["fields"]])
            for rule in check
        ] + group["extra"]
        paths = sorted({rule["path"] for rule in fields})
        aliases: dict[str, str] = {}
        reserved = {path.split("/")[1] for path in paths if path}
        for path in paths:
            parents = [parent for parent in paths if parent and path.startswith(parent + "/")]
            root = min(parents, key=len) if parents else path
            if root not in aliases:
                if not root or len(root.split("/")) <= 24:
                    aliases[root] = root
                else:
                    candidate = f"__lp{len([value for value in aliases.values() if value.startswith('/__lp')])}"
                    while candidate in reserved:
                        candidate += "_"
                    reserved.add(candidate)
                    aliases[root] = "/" + candidate
            aliases[path] = aliases[root] + path[len(root) :]
        group["paths"] = {
            path: path if group["raw"] else target for path, target in aliases.items()
        }
        if not group["raw"]:
            group["owner"]["copy_fields"] = [
                {**rule, "runtime_path": group["paths"][rule["path"]]} for rule in fields
            ]

    def field_location(group: dict[str, Any], path: str, seen: set[str] | None = None) -> str:
        if group["raw"]:
            return path
        seen = set() if seen is None else seen
        marker = group["owner"]["runtime"]
        if marker in seen:
            raise _error(
                "unsupported_projection",
                group["owner"]["source"],
                "Selected row dependencies contain a cycle.",
            )
        alternatives: list[str] = []
        for child in group.get("children", []):
            field = child["parent"][2]
            if not path.startswith(field + "/"):
                continue
            tail = path[len(field) + 1 :].split("/", 1)
            if tail[0].isascii() and tail[0].isdecimal():
                suffix = "/" + tail[1] if len(tail) > 1 else ""
                if suffix in child["paths"]:
                    alternatives.append(
                        group["paths"][field]
                        + "/"
                        + tail[0]
                        + field_location(child, suffix, seen | {marker})
                    )
        if len(set(alternatives)) > 1:
            raise _error(
                "unsupported_projection",
                group["owner"]["source"] + path,
                "Overlapping rows require a common runtime field location.",
            )
        paths: dict[str, str] = group["paths"]
        return alternatives[0] if alternatives else paths[path]

    for group in groups.values():
        if not group["raw"]:
            for rule in group["owner"]["copy_fields"]:
                rule["runtime_path"] = field_location(group, rule["path"])
        group["paths"] = {path: field_location(group, path) for path in group["paths"]}

    def group_location(group: dict[str, Any]) -> str:
        if "parent" in group:
            parent, index, field = group["parent"]
            paths: dict[str, str] = parent["paths"]
            return group_location(parent) + "/" + str(index) + paths[field]
        target: str = group["target"]
        return target

    for group in groups.values():
        group["target"] = group_location(group)
        for entry in group["members"]:
            if "/" + entry["runtime"] != group["target"]:
                shared["/" + entry["runtime"]] = group["target"]
                entry["shared_runtime"] = group["target"]
    for entry, group, index, field in row_reads:
        target = group["target"] + "/" + str(index) + group["paths"][field]
        shared["/" + entry["runtime"]] = target
        entry["shared_runtime"] = target

    def shared_path(path: str) -> str:
        for _ in range(len(shared) + 1):
            rewritten = next(
                (
                    target + path[len(previous) :]
                    for previous, target in shared.items()
                    if path == previous or path.startswith(previous + "/")
                ),
                path,
            )
            if rewritten == path:
                return path
            path = rewritten
        raise _error("unsupported_projection", "", "Selected runtime locations contain a cycle.")

    def absolute(value: Any) -> None:
        if isinstance(value, dict):
            for key, child in value.items():
                if (
                    key in {"path", "valuePath"}
                    and isinstance(child, str)
                    and child.startswith("/data/")
                ):
                    value[key] = "/data" + shared_path(child[5:])
                else:
                    absolute(child)
        elif isinstance(value, list):
            for child in value:
                absolute(child)

    by_id = {component["id"]: component for component in components}
    templates = {
        member["id"]: component["children"]["path"][6:]
        for component in components
        if isinstance(component.get("children"), dict)
        and isinstance(component["children"].get("path"), str)
        for member in _template_members(by_id, component["children"]["componentId"])
    }

    def relative(value: Any, old: dict[str, str], group: dict[str, Any]) -> None:
        if isinstance(value, dict):
            pointer = value.get("path")
            if isinstance(pointer, str) and not pointer.startswith("/"):
                logical = old.get("/" + pointer, "/" + pointer)
                if logical in group["paths"]:
                    value["path"] = group["paths"][logical].lstrip("/")
            for key, child in value.items():
                if key != "path":
                    relative(child, old, group)
        elif isinstance(value, list):
            for child in value:
                relative(child, old, group)

    by_name = {action["name"]: action for action in actions["allowed"]}
    source_by_name = {action["name"]: action for action in sources["allowed"]}
    for component in components:
        runtime = templates.get(component["id"])
        if runtime in member_group:
            group = member_group[runtime]
            entry = next(member for member in group["members"] if member["runtime"] == runtime)
            relative(
                component,
                {rule.get("runtime_path", rule["path"]): rule["path"] for rule in entry["fields"]},
                group,
            )
    for use in uses:
        if use["item_runtime"] in member_group:
            group = member_group[use["item_runtime"]]
            use["item_runtime"] = shared_path(group["target"])[1:]
            bindings = {
                field: group["paths"].get(binding["path"], binding["path"])
                for field, binding in source_by_name[use["name"]]["payload_bindings"].items()
                if binding["source"] == "item"
            }
            use["item_bindings"] = bindings
            for field, path in bindings.items():
                by_name[use["name"]]["payload_bindings"][field]["path"] = path
    absolute(components)
    for action in actions["allowed"]:
        if not any(use["name"] == action["name"] for use in uses):
            continue
        for binding in action["payload_bindings"].values():
            if binding["source"] == "data":
                binding["path"] = shared_path(binding["path"])


def refresh_widget_data(data: Any, plan: dict[str, Any]) -> dict[str, Any]:
    """Re-read named sources, validate all selections, then return an atomic replacement."""
    _input(data)
    if not isinstance(plan, dict) or plan.get("version") != PLAN_VERSION:
        raise _error(
            "unsupported_projection",
            "",
            "This projection plan version is not supported; generate the surface again.",
        )
    damaged = _error(
        "unsupported_projection",
        "",
        "The stored projection plan is incomplete; generate the surface again.",
    )
    if not _plan_outline(plan):
        raise damaged
    try:
        return _refresh(data, plan)
    except FoundationCompileError:
        raise
    except (KeyError, IndexError, TypeError, AttributeError, ValueError) as exc:
        raise damaged from exc


def _plan_outline(plan: dict[str, Any]) -> bool:
    """Whether a stored plan still has its lists, each entry and read its pointers, and each
    Action a payload schema that is valid JSON Schema (a damaged one would fail as it is read).
    """
    lists = [plan.get(key) for key in ("entries", "actions", "action_uses", "reads")]
    return (
        all(isinstance(value, list) for value in lists)
        and all(
            isinstance(action, dict) and _valid_schema(action.get("payload_schema"))
            for action in plan["actions"]
        )
        and all(
            isinstance(entry, dict)
            and isinstance(entry.get("source"), str)
            and isinstance(entry.get("runtime"), str)
            and entry.get("kind") in {"leaf", "rows", "json"}
            and _valid_window(entry.get("window"))
            for entry in plan["entries"]
        )
        and all(
            isinstance(read, dict)
            and isinstance(read.get("source"), str)
            and isinstance(read.get("runtime"), str)
            and _valid_window(read.get("window"))
            for read in plan["reads"]
        )
    )


def _valid_window(window: Any) -> bool:
    """No window, or a stored ``last:N`` window: N a positive integer."""
    return window is None or (type(window) is int and window > 0)


def _valid_schema(schema: Any) -> bool:
    return isinstance(schema, dict) and payload_schema_problem(schema) is None


def _refresh(data: Any, plan: dict[str, Any]) -> dict[str, Any]:
    runtime: dict[str, Any] = {}
    for entry in plan["entries"]:
        source = entry["source"]
        value = _read(data, source)
        if entry["kind"] == "json":
            continue
        if entry["kind"] == "leaf":
            for rule in entry.get("rules", [entry["rule"]]):
                _check_leaf(value, rule, source)
            continue
        if not isinstance(value, list) or any(not isinstance(row, dict) for row in value):
            raise _error(
                "invalid_binding_type", source, "A repeated source must remain an array of objects."
            )
        # A windowed chart checks only the rows it draws, numbered as in the source.
        value, offset = _windowed(value, entry.get("window"))
        ids: set[str] = set()
        for row_index, row in enumerate(value, start=offset):
            if entry.get("id_path"):
                # One rule, one code: a row's ID is present, non-empty text and unique.
                item_id = resolve_json_pointer(row, entry["id_path"])
                id_problem = (
                    "A repeated row has no ID."
                    if item_id is MISSING
                    else "A repeated row ID must be non-empty text."
                    if not isinstance(item_id, str) or not has_text(item_id)
                    else "A repeated row ID repeats an earlier row's ID; IDs must be unique."
                    if item_id in ids
                    else None
                )
                if id_problem is not None:
                    raise _error(
                        "invalid_item_id",
                        source + "/" + str(row_index) + entry["id_path"],
                        id_problem,
                    )
                ids.add(item_id)
            for rule in [
                rule for check in entry.get("field_checks", [entry["fields"]]) for rule in check
            ]:
                field_path = source + "/" + str(row_index) + rule["path"]
                field = resolve_json_pointer(row, rule["path"])
                if field is MISSING:
                    # What an action sends must be there, even where showing it is optional.
                    if rule["required"] or rule.get("selection") == "json":
                        raise _error(
                            "missing_binding",
                            field_path,
                            "A repeated row is missing this required field.",
                        )
                    continue
                if rule.get("selection") == "comparison_cells":
                    field = _cells(field, field_path)
                elif rule.get("selection") != "json":
                    _leaf_rule(field, field_path)
                if rule["types"] and _type(field) not in rule["types"]:
                    raise _error(
                        "invalid_binding_type",
                        field_path,
                        "Expected JSON type: " + " or ".join(rule["types"]) + ".",
                    )
                if rule.get("nonempty") and isinstance(field, str) and not has_text(field):
                    raise _error(
                        "invalid_binding_type", field_path, "Expected a nonempty scalar title."
                    )
    entries = {entry["runtime"]: entry for entry in plan["entries"]}
    staged: dict[str, Any] = {}
    building: set[str] = set()

    def build(name: str) -> Any:
        if name in staged:
            return staged[name]
        if name in building or name not in entries:
            raise _error("unsupported_projection", "", "Selected row dependencies are invalid.")
        building.add(name)
        entry = entries[name]
        value, _ = _windowed(_read(data, entry["source"]), entry.get("window"))
        if entry["kind"] != "rows":
            result: Any = _clone_json(value)
        else:
            result = []
            for row_index, row in enumerate(value):
                selected = [
                    rule
                    for rule in entry.get("copy_fields", entry["fields"])
                    if rule.get("row_index", row_index) == row_index
                ]
                # Whole JSON reads win over display sanitization regardless of component order.
                widest: dict[str, dict[str, Any]] = {}
                ranks = {"json": 3, "rows": 2, "comparison_cells": 1, None: 0}
                for rule in selected:
                    previous = widest.get(rule["path"])
                    if (
                        previous is None
                        or ranks[rule.get("selection")] > ranks[previous.get("selection")]
                    ):
                        widest[rule["path"]] = rule
                copied: dict[str, Any] = {}
                for path in sorted(widest):
                    rule = widest[path]
                    if any(
                        parent != path
                        and widest[parent].get("selection") == "json"
                        and (not parent or path.startswith(parent + "/"))
                        for parent in widest
                    ):
                        continue
                    field = resolve_json_pointer(row, path)
                    if field is MISSING:
                        continue
                    if rule.get("selection") == "rows":
                        field = build(rule["rows_runtime"])
                    elif rule.get("selection") == "comparison_cells":
                        field = _cells(field, entry["source"] + "/" + str(row_index) + path)
                    if not path:
                        copied = _clone_json(field)
                    else:
                        _put(copied, rule.get("runtime_path", path), field)
                result.append(copied)
        building.remove(name)
        staged[name] = result
        return result

    for name, entry in entries.items():
        if not entry.get("shared_runtime"):
            runtime[name] = build(name)
    by_name = {action["name"]: action for action in plan["actions"]}
    for use in plan["action_uses"]:
        action = by_name[use["name"]]
        candidates = (
            resolve_json_pointer(runtime, "/" + use["item_runtime"])
            if use["item_runtime"]
            else [None]
        )
        for item in candidates:
            payload = {}
            for field, binding in action["payload_bindings"].items():
                value = (
                    resolve_json_pointer(runtime, binding["path"])
                    if binding["source"] == "data"
                    else resolve_json_pointer(
                        item, use.get("item_bindings", {}).get(field, binding["path"])
                    )
                )
                if value is MISSING:
                    raise _error("missing_action_binding", "", "An action parameter is missing.")
                payload[field] = value
            if use.get("form"):
                continue
            field_path = "/actions/" + _escape(action["name"]) + "/payload"
            try:
                issue = validate_payload_instance(action["payload_schema"], payload)
            except UnusablePayloadSchema as exc:
                detail = (
                    str(exc)
                    if exc.reason == "recursion"
                    else "registered action payload_schema is invalid"
                )
                raise _error(
                    "invalid_action_payload", field_path, detail
                ) from exc
            if issue is not None:
                field_path += issue.path
                raise _error("invalid_action_payload", field_path, issue.safe_message)
    try:
        validate_input_json(runtime, max_depth=31)
    except ValueError as exc:
        raise _error("runtime_depth", "", "Projected runtime data exceeds 32 layers.") from exc
    if json_byte_size({"data": runtime}) > 64 * 1024:
        raise _error("runtime_data_size", "", "Projected runtime data exceeds 64 KiB.")
    _check_reads(data, runtime, plan["reads"])
    return runtime


def _same(left: Any, right: Any) -> bool:
    """JSON equality that keeps ``1``, ``1.0`` and ``True`` apart."""
    if type(left) is not type(right):
        return False
    if isinstance(left, dict):
        return left.keys() == right.keys() and all(_same(v, right[k]) for k, v in left.items())
    if isinstance(left, list):
        return len(left) == len(right) and all(map(_same, left, right))
    return bool(left == right)


def _check_reads(data: Any, runtime: dict[str, Any], reads: list[dict[str, Any]]) -> None:
    """Fail closed unless every reader sees its source at exactly one runtime location.

    A reader is a component binding, a template field on each row, a ``valuePath`` or an
    Action binding. Each yields (source pointer, runtime pointer) pairs. The value read must
    equal its source; a source has one runtime location and a location one source,
    including inside whole-value copies; and every delivered value has a reader. Whole
    values selected by registered Action parameters are delivered as one read.
    """

    def refuse(path: str, problem: str) -> FoundationCompileError:
        return _error("unsupported_projection", path, problem + " This read shape is not supported.")

    # (source pointer, runtime pointer, view, source value, runtime value)
    pairs: list[tuple[str, str, str, Any, Any]] = []
    # Windowed reads: their rows are a separate selection, read under their own key.
    windowed: set[str] = set()
    for read in reads:
        source, location, value = read["source"], read["runtime"], _read(data, read["source"])
        if read.get("window") is not None:
            if not isinstance(value, list):
                raise refuse(source, "A windowed reader does not see a list.")
            value, _ = _windowed(value, read["window"])
            source = _window_key(source, read["window"])
            windowed.add(source)
        delivered = resolve_json_pointer(runtime, location)
        if "fields" not in read:
            pairs.append((source, location, "whole", value, delivered))
            continue
        if not isinstance(value, list) or not isinstance(delivered, list) or len(delivered) != len(value):
            raise refuse(source, "A repeated reader does not see one runtime row per source row.")
        pairs.append((source, location, "rows", None, None))
        for index, (row, copied) in enumerate(zip(value, delivered, strict=True)):
            pairs.append((f"{source}/{index}", f"{location}/{index}", "rows", None, None))
            for field in read["fields"]:
                pairs.append(
                    (
                        f"{source}/{index}{field['path']}",
                        f"{location}/{index}{field['runtime_path']}",
                        "cells" if field.get("selection") == "comparison_cells" else "whole",
                        resolve_json_pointer(row, field["path"]),
                        resolve_json_pointer(copied, field["runtime_path"]),
                    )
                )
    by_source: dict[str, str] = {}
    by_runtime: dict[str, str] = {}
    whole: dict[str, str] = {}
    whole_runtime: dict[str, str] = {}
    covered: set[str] = set()
    containers = {""}
    for source, location, view, expected, actual in pairs:
        if by_source.setdefault(source, location) != location:
            raise refuse(source, "One source value has two runtime locations.")
        if by_runtime.setdefault(location, source) != source:
            raise refuse(source, "One runtime location holds two source values.")
        if view == "rows":
            containers.add(location)
            continue
        if view == "whole":
            covered.add(location)
            if isinstance(expected, (dict, list)):
                whole[source], whole_runtime[location] = location, source
        elif isinstance(actual, list) and expected is not MISSING:
            containers.add(location)
            for index, cell in enumerate(actual):
                cell_path = f"{location}/{index}"
                if isinstance(cell, dict):
                    containers.add(cell_path)
                    covered.update(f"{cell_path}/{_escape(key)}" for key in cell if key in _CELL_KEYS)
                else:
                    covered.add(cell_path)
            expected, actual = _cells(expected, source), _cells(actual, source)
        if not _same(expected, actual):
            raise refuse(source, "A runtime value differs from its source.")
    # A whole object or array copy also places every value below it, so nested reads must
    # agree with it.
    sides = (
        (0, 1, whole, "source value has two runtime locations"),
        (1, 0, whole_runtime, "runtime location holds two source values"),
    )
    for pair in pairs if whole else []:
        if any(pair[0] == key or pair[0].startswith(key + "/") for key in windowed):
            continue  # A windowed copy is never inside a whole-value copy.
        for side, other, copies, problem in sides:
            ancestor = pointer = pair[side]
            while ancestor:
                ancestor = ancestor[: ancestor.rfind("/")]
                if ancestor in copies:
                    if copies[ancestor] + pointer[len(ancestor) :] != pair[other]:
                        raise refuse(pair[0], f"One {problem}.")
                    break

    def deliver(value: Any, pointer: str) -> None:
        if pointer in covered:
            return
        if not isinstance(value, (dict, list)) or (not value and pointer not in containers):
            raise refuse("", "Projected runtime data contains a value that nothing reads.")
        for key, child in value.items() if isinstance(value, dict) else enumerate(value):
            deliver(child, f"{pointer}/{_escape(str(key))}")

    deliver(runtime, "")


__all__ = ["WidgetDataProjection", "project_widget_data", "refresh_widget_data"]
