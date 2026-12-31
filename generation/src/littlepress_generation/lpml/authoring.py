"""Deterministic Widget LPML authoring-document to base SurfaceIR mapping."""

from __future__ import annotations

from collections.abc import Collection, Iterable
import json
import re
from math import isfinite
from typing import Any
from .parser import WIDGET_LPML_FORMAT
from littlepress_contracts.contracts import (
    AuthoringDocument,
    AuthoringNode,
    HostAction,
    HostActions,
    HostComponentDeclaration,
    UnusablePayloadSchema,
    has_text,
    validate_payload_instance,
)
from littlepress_contracts.contracts.host_values import image_reference
from .calculation import (
    MAX_CALCULATION_CALLS,
    CalculationRuntimeError,
    CompiledCalculations,
    calculation_reference,
    compile_calculations,
    count_calculation_calls,
    parse_integer_source,
)
from .pointers import MISSING, PRIVATE_PREFIX, read_source, resolve_json_pointer
from .catalog_controls import normalize_input_bound, valid_input_bound
from .slips import read_bare_pointers
from .surface import FoundationCompileError


_GAPS = frozenset({"xs", "sm", "md", "lg"})
_ALIGNS = frozenset({"start", "center", "end", "stretch"})
_JUSTIFY = frozenset({"start", "center", "end", "between"})
_TEXT_ROLES = frozenset({"display", "title", "heading"})
_INPUT_TYPES = frozenset(
    {"text", "email", "tel", "url", "number", "date", "textarea", "time", "datetime-local"}
)
_VALIDATION_PROFILES = frozenset(
    {
        "none",
        "email",
        "url",
        "phone-e164",
        "phone-sg",
        "phone-cn",
        "phone-us",
        "phone-gb",
        "iso-date",
        "number",
        "integer",
        "host",
    }
)
_FIELD_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_.-]*")
_TIMELINE_MIN_STEPS = 2
_TIMELINE_MAX_STEPS = 10
_TIMELINE_STATES = frozenset({"done", "current", "pending", "error"})
_CHART_KINDS = frozenset(
    {"bar", "diverging", "line", "area", "pie", "donut", "radar", "radial", "scatter"}
)
_CHART_VARIANTS = frozenset({"grouped", "stacked", "overlay", "quadrant"})
_CHART_ORIENTATIONS = frozenset({"horizontal", "vertical"})
# bar, line and diverging predate the mapping attributes. Their rows are whatever the
# renderer could already read, so they are only field-checked once the author opts in.
_LEGACY_CHART_KINDS = frozenset({"bar", "diverging", "line"})
_CHART_MAPPING_ATTRIBUTES = ("label-path", "series-paths", "series-labels")
_CHART_MAX_SERIES = 4
_SCATTER_MIN_SERIES = 2
_FIELD_ID = re.compile(r"[A-Za-z][A-Za-z0-9_.-]{0,79}")
# What one row of a ui-list may hold (decided 2026-10-27: the model composes each
# row). Only what a repeated row cannot draw is refused: an input control (its value would
# need one draft per row, a feature of its own), and a list, chart, table, form or tabs
# (their data checks and the runtime data projection read absolute paths only). How deep a
# row nests and how many buttons it holds are the prompt's advice, not rules.
_ROW_CONTAINERS = frozenset({"ui-row", "ui-column", "ui-card"})
# A renderer that draws a whole composed row as one tappable control declares this
# (docs/architecture/renderer-visual-contract.md R7); only then may a ui-list carry an action.
LIST_ROW_TAP_CAPABILITY = "list-row-tap"
_ROW_LEAVES = frozenset(
    {
        "ui-title",
        "ui-text",
        "ui-caption",
        "ui-kicker",
        "ui-meta",
        "ui-chip",
        "ui-icon",
        "ui-image",
        "ui-stat",
        "ui-progress",
        "ui-divider",
        "ui-button",
    }
)


class AuthoringCompileError(ValueError):
    def __init__(self, code: str, path: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.path = path


def compile_widget_components(
    document: AuthoringDocument,
    *,
    data: Any,
    actions: HostActions,
    icon_names: frozenset[str],
    component_origins: dict[str, AuthoringNode] | None = None,
    nodes_before: int = 0,
    capabilities: Collection[str] = (),
    action_data: Any = MISSING,
    host_components: Iterable[HostComponentDeclaration] | None = None,
) -> list[dict[str, Any]]:
    """Lower a parsed Widget tree with checked bindings and Host actions.

    This step does not normalize layout or validate a destination catalog. The
    caller owns those steps. It does read a bare ``$/path`` as a binding when the path
    exists (``read_bare_pointers``); an adapter that reads attributes before this step
    should apply that function first, so both see the same tree. Optional
    ``component_origins`` receives the source node for each generated component ID, so an
    adapter can preserve properties of semantic leaves without relying on the compiler's
    ID naming convention. The source nodes are not included in the returned components or
    the runtime artifact.

    Every node under the root takes the next number in reading order, and its ID carries
    it. ``nodes_before`` continues a document compiled in parts: the root's children here
    are numbered as if that many nodes came before them, so each part gets the IDs it
    gets when the whole document is compiled at once.

    ``action_data`` optionally supplies the original Host JSON when ``data`` also contains
    private display material. Action parameters never read that added material.
    """
    if document.format != WIDGET_LPML_FORMAT or document.root.tag != "ui-surface":
        raise AuthoringCompileError("invalid_root", "/root", "Expected a Widget LPML surface.")
    if nodes_before < 0:
        raise ValueError("nodes_before cannot be negative.")
    root = read_bare_pointers(document.root, data)
    calculations = compile_calculations(root, data, capabilities)
    compiler = _AuthoringCompiler(data, actions, icon_names, calculations)
    compiler.capabilities = frozenset(capabilities)
    compiler.host_components = {
        declaration.name: declaration for declaration in host_components or ()
    }
    if action_data is not MISSING:
        compiler.action_data = action_data
    compiler.counter = nodes_before
    components = compiler.compile(root)
    call_count = count_calculation_calls(components)
    if call_count > MAX_CALCULATION_CALLS:
        raise AuthoringCompileError(
            "calculation_budget",
            "/root",
            f"Widget calculations require {call_count} calls per evaluation; the limit is {MAX_CALCULATION_CALLS}.",
        )
    if component_origins is not None:
        component_origins.clear()
        component_origins.update(compiler.component_origins)
    return components


class _AuthoringCompiler:
    def __init__(
        self,
        data: Any,
        actions: HostActions,
        icon_names: frozenset[str],
        calculations: CompiledCalculations,
    ) -> None:
        self.data = data
        self.action_data = data
        self.actions = {action.name: action for action in actions.allowed}
        self.required_actions = actions.required
        self.components: list[dict[str, Any]] = []
        self.component_origins: dict[str, AuthoringNode] = {}
        self.rendered_actions: set[str] = set()
        self.counter = 0
        self.card_depth = 0
        self.form_fields: set[str] | None = None
        self.form_paths: set[str] | None = None
        self.icon_names = icon_names
        self.calculations = calculations
        # Set while the row of a ui-list compiles: the source pointer and its items.
        self.row_scope: tuple[str, list[Any]] | None = None
        self.row_reads = 0
        # The field naming the item, read from the row's first bound title or text.
        self.row_name: dict[str, str] | None = None
        # Whether the row being compiled is tappable as a whole (ui-list action=...).
        self.row_tappable = False
        self.capabilities: frozenset[str] = frozenset()
        self.host_components: dict[str, HostComponentDeclaration] = {}

    def compile(self, root: AuthoringNode) -> list[dict[str, Any]]:
        visible_children = [child for child in root.children if child.tag != "ui-compute"]
        if not visible_children:
            raise self.error(root, "empty_surface", "A Widget surface needs visible content.")
        self.component_origins["root"] = root
        root_component: dict[str, Any] = {
            "id": "root",
            "component": "lp.stack",
            "axis": "vertical",
            "gap": "md",
            "align": "stretch",
            "justify": "start",
            "wrap": False,
            "children": [],
        }
        self.components.append(root_component)
        root_component["children"] = [self.compile_node(child) for child in visible_children]
        missing_actions = sorted(set(self.required_actions) - self.rendered_actions)
        if missing_actions:
            raise AuthoringCompileError(
                "missing_required_action",
                "/root",
                "Widget authoring omits required actions: " + ", ".join(missing_actions),
            )
        return self.components

    def compile_node(self, node: AuthoringNode, parent_tag: str | None = None) -> str:
        self.counter += 1
        component_id = f"{node.tag.removeprefix('ui-').replace('-', '_')}_{self.counter:02d}"
        self.component_origins[component_id] = node
        if self.row_scope is not None:
            self.check_row_node(node)
        if node.tag == "ui-list":
            return self.list_template(node, component_id)
        if node.tag == "ui-form":
            if self.form_fields is not None:
                raise self.error(node, "nested_form", "A form cannot contain another form.")
            if not node.children:
                raise self.error(node, "empty_form", "A form needs at least one child.")
            component = {
                "id": component_id,
                "component": "lp.form",
                "children": [],
                "submitLabel": self.value(node, "submit-label", required=True),
                "submitAction": self.action(node, node.attributes.get("action"), item_rows=None),
                "disabled": self.boolean(node, "disabled"),
            }
            title = self.value(node, "title")
            if title is not None:
                component["title"] = title
            self.components.append(component)
            self.form_fields, self.form_paths = set(), set()
            component["children"] = [self.compile_node(child, node.tag) for child in node.children]
            self.form_fields, self.form_paths = None, None
            return component_id
        if node.tag == "ui-tabs":
            if not 1 <= len(node.children) <= 12 or any(
                child.tag != "ui-tab" for child in node.children
            ):
                raise self.error(node, "invalid_prop", "Tabs need 1 to 12 ui-tab children.")
            labels = [child.attributes.get("label", "").strip() for child in node.children]
            if any(not label or "{$" in label for label in labels):
                raise self.error(node, "invalid_prop", "Each tab needs a nonempty literal label.")
            parsed_initial = _parse_number(node.attributes.get("initial-index", "0").strip())
            if parsed_initial is None or not parsed_initial.is_integer():
                raise self.error(node, "invalid_prop", "Tab initial-index must be an integer.")
            initial = int(parsed_initial)
            if not 0 <= initial < len(labels):
                raise self.error(node, "invalid_prop", "Tab initial-index is out of range.")
            component = {
                "id": component_id,
                "component": "lp.tabs",
                "labels": labels,
                "initialIndex": initial,
                "children": [],
            }
            self.components.append(component)
            component["children"] = [self.compile_node(child, node.tag) for child in node.children]
            return component_id
        if node.tag == "ui-tab":
            if parent_tag != "ui-tabs":
                raise self.error(node, "invalid_prop", "ui-tab must be a direct child of ui-tabs.")
            component = {
                "id": component_id,
                "component": "lp.stack",
                "axis": "vertical",
                "gap": "md",
                "align": "stretch",
                "justify": "start",
                "wrap": False,
                "children": [],
            }
            self.components.append(component)
            component["children"] = [self.compile_node(child, node.tag) for child in node.children]
            return component_id
        if node.tag in {"ui-column", "ui-row"}:
            component = {
                "id": component_id,
                "component": "lp.stack",
                "axis": "horizontal" if node.tag == "ui-row" else "vertical",
                "gap": self.enum(node, "gap", _GAPS, "md"),
                "align": self.enum(
                    node,
                    "align",
                    _ALIGNS,
                    "center" if node.tag == "ui-row" else "stretch",
                ),
                "justify": self.enum(node, "justify", _JUSTIFY, "start"),
                "wrap": self.boolean(node, "wrap"),
                "children": [],
            }
            self.components.append(component)
            component["children"] = [self.compile_node(child) for child in node.children]
            return component_id
        if node.tag == "ui-card":
            if self.card_depth:
                raise self.error(node, "nested_card", "A base card cannot contain another card.")
            component = {
                "id": component_id,
                "component": "lp.card",
                "tone": self.enum(
                    node,
                    "tone",
                    frozenset({"default", "tonal", "accent"}),
                    "default",
                ),
                "padding": self.enum(
                    node,
                    "padding",
                    frozenset({"compact", "standard", "spacious"}),
                    "standard",
                ),
                "children": [],
            }
            self.components.append(component)
            self.card_depth += 1
            component["children"] = [self.compile_node(child) for child in node.children]
            self.card_depth -= 1
            return component_id
        if node.tag == "ui-grid":
            try:
                columns = int(node.attributes.get("columns", "2"))
            except ValueError as exc:
                raise self.error(node, "invalid_prop", "Grid columns must be an integer.") from exc
            if columns not in {1, 2, 3}:
                raise self.error(node, "invalid_prop", "Grid columns must be 1, 2, or 3.")
            component = {
                "id": component_id,
                "component": "lp.grid",
                "columns": columns,
                "gap": self.enum(node, "gap", _GAPS, "sm"),
                "minItemWidth": self.enum(
                    node,
                    "min-item-width",
                    frozenset({"compact", "medium", "wide"}),
                    "medium",
                ),
                "children": [],
            }
            self.components.append(component)
            component["children"] = [self.compile_node(child) for child in node.children]
            return component_id
        if node.children:
            raise self.error(node, "leaf_with_children", f"<{node.tag}> cannot contain children.")
        component = self.compile_leaf(node, component_id)
        self.components.append(
            {key: value for key, value in component.items() if value is not None}
        )
        return component_id

    def compile_leaf(self, node: AuthoringNode, component_id: str) -> dict[str, Any]:
        tag = node.tag
        if tag in {"ui-title", "ui-text", "ui-caption"}:
            role = (
                self.enum(node, "role", _TEXT_ROLES, "title")
                if tag == "ui-title"
                else "caption"
                if tag == "ui-caption"
                else "body"
            )
            return {
                "id": component_id,
                "component": "lp.text",
                "role": role,
                "text": self.value(node, "value", required=True),
            }
        if tag == "ui-kicker":
            return {
                "id": component_id,
                "component": "lp.kicker",
                "text": self.value(node, "value", required=True),
                "tone": self.enum(node, "tone", frozenset({"default", "accent"}), "accent"),
            }
        if tag == "ui-icon":
            name = self.icon(node, "name", required=True)
            label = self.value(node, "label")
            decorative = self.boolean(node, "decorative", default=label is None)
            if not decorative and label is None:
                raise self.error(
                    node,
                    "missing_accessible_label",
                    "A non-decorative icon needs a label.",
                )
            component = {
                "id": component_id,
                "component": "lp.icon",
                "name": name,
                "size": self.enum(node, "size", frozenset({"sm", "md", "lg"}), "md"),
                "tone": self.tone(
                    node,
                    frozenset(
                        {"default", "muted", "accent", "info", "positive", "warning", "danger"}
                    ),
                    "default",
                ),
                "label": label,
                "decorative": decorative,
            }
            if label is not None:
                component["accessibility"] = {"label": label}
            return component
        if tag == "ui-meta":
            return {
                "id": component_id,
                "component": "lp.meta-row",
                "text": self.value(node, "value", required=True),
                "leadingIcon": self.icon(node, "icon"),
            }
        if tag == "ui-chip":
            # No default icon here: the renderer draws the one that matches the tone it
            # resolves, so a bound tone's icon follows a data refresh as its colour does.
            return {
                "id": component_id,
                "component": "lp.chip",
                "label": self.value(node, "label", required=True),
                "tone": self.tone(
                    node,
                    frozenset({"default", "accent", "info", "positive", "warning", "danger"}),
                    "default",
                ),
                "leadingIcon": self.icon(node, "icon"),
            }
        if tag == "ui-image":
            source: dict[str, str] | str
            if node.attributes.get("source", "").strip().startswith("{$"):
                source, resolved_source = self.binding(node, "source", required=True)
                for value in self.bound_values(source, resolved_source):
                    if image_reference(value) is None:
                        raise AuthoringCompileError(
                            "unsafe_resource",
                            self.bound_pointer(source),
                            "Image source bindings must resolve to an image reference"
                            + (" in every item." if _is_row_path(source) else "."),
                        )
            else:
                literal_source = image_reference(self.value(node, "source", required=True))
                if literal_source is None:
                    raise self.error(
                        node,
                        "unsafe_resource",
                        "Image source must be an HTTP, HTTPS, or image data URL.",
                    )
                source = literal_source
            alt = self.value(node, "alt", required=True)
            return {
                "id": component_id,
                "component": "lp.image",
                "source": source,
                "alt": alt,
                "caption": self.value(node, "caption"),
                "ratio": self.enum(
                    node,
                    "ratio",
                    frozenset({"square", "portrait", "wide", "feature"}),
                    "feature",
                ),
                "accessibility": {"label": alt},
            }
        if tag == "ui-stat":
            return {
                "id": component_id,
                "component": "lp.stat",
                "value": self.value(node, "value", required=True, numeric=True),
                "label": self.value(node, "label", required=True),
                "unit": self.value(node, "unit"),
            }
        if tag == "ui-progress":
            return {
                "id": component_id,
                "component": "lp.progress",
                "value": self.number_or_binding(node, "value", required=True),
                "total": self.number_or_binding(node, "total", default=100.0),
                "label": self.value(node, "label"),
                "variant": self.enum(
                    node,
                    "variant",
                    frozenset({"bar", "compact"}),
                    "bar",
                ),
            }
        if tag == "ui-metric-group":
            items, resolved = self.binding(node, "source", required=True)
            self.require_array(node, "source", items, resolved)
            return {
                "id": component_id,
                "component": "lp.chart-elements",
                "values": items,
                "summary": self.value(node, "heading") or self.value(node, "caption"),
            }
        if tag == "ui-result-list":
            return self.result_list(node, component_id)
        if tag == "ui-timeline":
            items, resolved = self.binding(node, "source", required=True)
            self.require_array(node, "source", items, resolved)
            self.timeline_steps(node, _source_of(items), resolved)
            return {
                "id": component_id,
                "component": "lp.chart-elements",
                "values": items,
                "summary": "Timeline",
            }
        if tag == "ui-chart":
            items, resolved = self.binding(node, "source", required=True)
            self.require_array(node, "source", items, resolved)
            self.chart(node, _source_of(items), resolved)
            title = self.value(node, "title") or "Data chart"
            return {
                "id": component_id,
                "component": "lp.chart-elements",
                "values": items,
                "summary": self.value(node, "summary") or title,
                "accessibility": {"label": title},
            }
        if tag == "ui-comparison":
            rows, resolved_rows = self.binding(node, "rows", required=True)
            columns, resolved_columns = self.binding(node, "columns", required=True)
            self.require_array(node, "rows", rows, resolved_rows)
            self.require_array(node, "columns", columns, resolved_columns)
            return {
                "id": component_id,
                "component": "lp.chart-elements",
                "values": rows,
                "summary": self.value(node, "caption") or "Comparison",
            }
        if tag == "ui-divider":
            return {
                "id": component_id,
                "component": "lp.divider",
                "emphasis": self.enum(
                    node,
                    "emphasis",
                    frozenset({"normal", "strong"}),
                    "normal",
                ),
            }
        if tag in {"ui-input", "ui-textarea"}:
            return self.input_component(node, component_id)
        if tag in {"ui-select", "ui-checkbox", "ui-radio-group", "ui-checkbox-group", "ui-slider"}:
            return self.control_component(node, component_id)
        if tag == "ui-button":
            # A button in a ui-list row acts on its own item, once per row.
            item_rows = self.row_scope[1] if self.row_scope is not None else None
            action = self.action(node, node.attributes.get("action"), item_rows=item_rows)
            # The colour is the author's choice and risk never changes it. `danger` is meant
            # for a destructive action (delete, cancel, revoke); the compiler does not check
            # it against the capability's risk.
            intent = self.enum(
                node,
                "intent",
                frozenset({"ink", "accent", "ghost", "danger"}),
                "ink",
            )
            button = {
                "id": component_id,
                "component": "lp.button",
                "label": self.value(node, "label", required=True),
                "intent": intent,
                "leadingIcon": self.icon(node, "leading-icon"),
                "trailingIcon": self.icon(node, "trailing-icon"),
                "tapAction": action,
            }
            if self.row_scope is not None and self.row_name is not None:
                # Every row's button has the same label; a screen reader also hears the item's
                # name, so "View, Hanami Machiya Inn" tells the rows apart.
                button["accessibility"] = {"description": dict(self.row_name)}
            return button
        if tag == "ui-host":
            return self.host_component(node, component_id)
        raise self.error(node, "unsupported_tag", f"Unsupported Widget LPML tag <{tag}>.")

    def host_component(self, node: AuthoringNode, component_id: str) -> dict[str, Any]:
        """One declared Host component: its props, actions and accessibility label.

        Every attribute other than ``name``, ``action`` and ``a11y-label`` is a top-level prop.
        A literal is read as the prop's declared type; an array or object prop must be bound
        whole. ``compile_surface_ir`` then checks the props against the declared schema.
        """
        name = (node.attributes.get("name") or "").strip()
        declaration = self.host_components.get(name)
        if declaration is None:
            declared = ", ".join(sorted(self.host_components)) or "none"
            raise self.error(
                node,
                "unknown_component",
                f"<ui-host name={name!r}> is not a Host component this request declares "
                f"(declared: {declared}).",
            )
        for attribute, raw in node.attributes.items():
            token = raw.strip()
            whole = (
                token.startswith("{$")
                and token.endswith("}")
                and token.count("{$") == 1
                and "}" not in token[:-1]
            )
            if "{@" in token:
                raise self.error(
                    node,
                    "invalid_calculation_reference",
                    f"<ui-host name={name!r}> {attribute} cannot read a {{@name}} calculation; "
                    "{@name} is allowed only in ui-stat.value, ui-text.value, and ui-caption.value.",
                )
            if "{$" in token and not whole:
                raise self.error(
                    node,
                    "mixed_binding",
                    f"<ui-host name={name!r}> {attribute} mixes text with a binding; write plain "
                    f"text or one whole {{$/path}} binding. Got {raw!r}.",
                )
        schema = declaration.props_schema
        properties: dict[str, Any] = schema.get("properties", {})
        props: dict[str, Any] = {}
        for attribute, raw in node.attributes.items():
            if attribute in {"name", "action", "a11y-label"}:
                continue
            prop_schema = properties.get(attribute)
            if prop_schema is None:
                raise self.error(
                    node,
                    "unknown_attribute",
                    f"<ui-host name={name!r}> has no prop {attribute!r}; its props are "
                    + ", ".join(sorted(properties))
                    + ".",
                )
            token = raw.strip()
            if token.startswith("{$"):
                props[attribute] = self.host_binding(node, name, attribute)[0]
            else:
                props[attribute] = self.host_literal(node, attribute, token, prop_schema)
        missing = [prop for prop in schema.get("required", []) if prop not in props]
        if missing:
            raise self.error(
                node,
                "missing_prop",
                f"<ui-host name={name!r}> requires " + ", ".join(missing) + ". Bind each one "
                "from the data, or remove the <ui-host> if the data has no value for it.",
            )
        component: dict[str, Any] = {
            "id": component_id,
            "component": name,
            "props": props,
            "fallback": {"strategy": "replace_with_text", "text": declaration.fallback_text},
        }
        action_names = (node.attributes.get("action") or "").split()
        if action_names:
            actions: dict[str, Any] = {}
            for action_name in action_names:
                if action_name not in declaration.actions:
                    raise self.error(
                        node,
                        "unknown_action",
                        f"<ui-host name={name!r}> does not declare action {action_name!r}; "
                        "its actions are " + (", ".join(declaration.actions) or "none") + ".",
                    )
                actions[action_name] = self.action(
                    node, action_name, item_rows=None, counts_as_rendered=False
                )
            component["actions"] = actions
        raw_label = (node.attributes.get("a11y-label") or "").strip()
        if raw_label.startswith("{$"):
            binding, resolved = self.host_binding(node, name, "a11y-label")
            if not isinstance(resolved, (str, int, float)) or isinstance(resolved, bool):
                raise AuthoringCompileError(
                    "invalid_prop",
                    _source_of(binding),
                    f"<ui-host name={name!r}> a11y-label must read text or a number; "
                    f"{raw_label} reads {type(resolved).__name__ if resolved is not None else 'null'}.",
                )
            component["accessibility"] = {"label": binding}
        elif raw_label:
            component["accessibility"] = {"label": raw_label}
        return component

    def host_binding(
        self, node: AuthoringNode, name: str, attribute: str
    ) -> tuple[dict[str, str], Any]:
        """One whole binding on a <ui-host>; a missing path says how to fix or drop the node."""
        token = node.attributes[attribute].strip()
        try:
            return self.binding(node, attribute, required=True)
        except AuthoringCompileError as exc:
            if exc.code != "missing_binding":
                raise
            # Keep the pointer as the path: a refresh maps it back to the Host's data.
            raise AuthoringCompileError(
                exc.code,
                exc.path,
                f"<ui-host name={name!r}> {attribute}={token} reads {exc.path or '/'!r}, which "
                "is not in the data. In a path, a key holding / is written ~1 and ~ is "
                "written ~0. If the data has no value for it, remove the <ui-host>.",
            ) from exc

    def host_literal(
        self, node: AuthoringNode, attribute: str, token: str, prop_schema: dict[str, Any]
    ) -> Any:
        kind = prop_schema.get("type")
        if kind == "string":
            return token
        if kind == "boolean" and token in {"true", "false"}:
            return token == "true"
        if kind in {"number", "integer"} and isinstance(prop_schema.get("enum"), list):
            # The Host fixed the choices, so a literal one of them is not a made-up number.
            number = _parse_number(token)
            if number is not None and any(
                number == choice and not isinstance(choice, bool)
                for choice in prop_schema["enum"]
            ):
                return int(number) if kind == "integer" and float(number).is_integer() else number
        if kind in {"number", "integer"}:
            # A business number comes from the Host's data, as it does for a catalog KPI: a
            # number written into the markup would be one the model made up.
            raise self.error(
                node,
                "unbound_numeric_value",
                f"<ui-host> {attribute} is a number, so it must bind to the data with one "
                f"{{$/path}}; got {token!r}. If the data holds no such number, remove the <ui-host>.",
            )
        expected = "true or false" if kind == "boolean" else "a {$/path} binding to the data"
        raise self.error(
            node,
            "invalid_prop_value",
            f"<ui-host> {attribute} must be {expected}; got {token!r}.",
        )

    def input_component(self, node: AuthoringNode, component_id: str) -> dict[str, Any]:
        field_id = node.attributes.get("field-id", "").strip()
        if not _FIELD_ID.fullmatch(field_id):
            raise self.error(
                node,
                "invalid_prop",
                "Input field-id is not a stable field identifier.",
            )
        value, resolved = self.binding(node, "value", required=True)
        if (
            not isinstance(resolved, (str, int, float))
            or isinstance(resolved, bool)
            or isinstance(resolved, (int, float))
            and not _is_finite_number(resolved)
        ):
            raise AuthoringCompileError(
                "invalid_prop",
                _source_of(value),
                f"<{node.tag}> value must be a string or number.",
            )
        self.register_field(node, field_id, value["path"])
        input_type = (
            "textarea"
            if node.tag == "ui-textarea"
            else self.enum(node, "input", _INPUT_TYPES, "text")
        )
        default_validation = {
            "email": "email",
            "url": "url",
            "tel": "phone-e164",
            "number": "number",
            "date": "iso-date",
        }.get(input_type, "none")
        validation = self.enum(
            node,
            "validation",
            _VALIDATION_PROFILES,
            default_validation,
        )
        if validation == "integer" and input_type != "text":
            raise self.error(
                node,
                "invalid_prop",
                "The integer validation profile uses input=\"text\" so incomplete edits remain visible.",
            )
        component = {
            "id": component_id,
            "component": "lp.input-field",
            "fieldId": field_id,
            "value": value,
            "valuePath": value["path"],
            "inputType": input_type,
            "validation": validation,
            "required": self.boolean(node, "required"),
            "label": self.value(node, "label", required=True),
            "placeholder": self.value(node, "placeholder"),
            "hint": self.value(node, "hint"),
            "error": self.value(node, "error"),
            "leadingIcon": self.icon(node, "icon"),
        }
        if "disabled" in node.attributes or node.tag == "ui-textarea":
            component["disabled"] = self.boolean(node, "disabled")
        if input_type == "textarea":
            parsed_rows = _parse_number(node.attributes.get("rows", "4").strip())
            if parsed_rows is None or not parsed_rows.is_integer():
                raise self.error(node, "invalid_prop", "Textarea rows must be an integer.")
            rows = int(parsed_rows)
            if not 2 <= rows <= 12:
                raise self.error(node, "invalid_prop", "Textarea rows must be between 2 and 12.")
            component["rows"] = rows
        if validation == "integer":
            for key in ("min", "max", "step"):
                if key not in node.attributes:
                    continue
                parsed = _parse_integer_bound(node.attributes[key])
                if parsed is None:
                    raise self.error(
                        node,
                        "invalid_prop",
                        f"Integer {key} must be a decimal safe integer written as text.",
                    )
                if key == "step" and parsed <= 0:
                    raise self.error(node, "invalid_prop", "Integer step must be greater than zero.")
                component[key] = node.attributes[key]
            if "min" in component and "max" in component:
                integer_minimum = _parse_integer_bound(component["min"])
                integer_maximum = _parse_integer_bound(component["max"])
                assert integer_minimum is not None and integer_maximum is not None
                if integer_minimum > integer_maximum:
                    raise self.error(node, "invalid_prop", "Input min must not exceed max.")
        else:
            if "step" in node.attributes:
                raise self.error(
                    node, "invalid_prop", "Input step only applies to the integer validation profile."
                )
            for key in ("min", "max"):
                if key in node.attributes:
                    if input_type not in {"date", "time", "datetime-local"}:
                        raise self.error(
                            node,
                            "invalid_prop",
                            "Bounds apply only to date/time inputs or the integer validation profile.",
                        )
                    if not valid_input_bound(node.attributes[key], input_type):
                        raise self.error(
                            node,
                            "invalid_prop",
                            f"{key} must use the canonical {input_type} input format.",
                        )
                    component[key] = node.attributes[key]
            if "min" in component and "max" in component:
                date_minimum = normalize_input_bound(component["min"], input_type)
                date_maximum = normalize_input_bound(component["max"], input_type)
                if (
                    date_minimum is not None
                    and date_maximum is not None
                    and date_minimum > date_maximum
                ):
                    raise self.error(node, "invalid_prop", "Input min must not exceed max.")
        return component

    def register_field(self, node: AuthoringNode, field_id: str, path: str) -> None:
        if not path.startswith("/data/"):
            raise self.error(node, "invalid_prop", "A field must bind a value below /data/.")
        if self.form_fields is not None and self.form_paths is not None:
            if field_id in self.form_fields or path in self.form_paths:
                raise self.error(
                    node, "duplicate_field", "Form field IDs and value paths must be unique."
                )
            self.form_fields.add(field_id)
            self.form_paths.add(path)

    def control_component(self, node: AuthoringNode, component_id: str) -> dict[str, Any]:
        field_id = node.attributes.get("field-id", "").strip()
        if not _FIELD_ID.fullmatch(field_id):
            raise self.error(node, "invalid_prop", "A control requires a stable field-id.")
        value_binding, value = self.binding(node, "value", required=True)
        self.register_field(node, field_id, value_binding["path"])
        component: dict[str, Any] = {
            "id": component_id,
            "fieldId": field_id,
            "valuePath": value_binding["path"],
            "label": self.value(node, "label", required=True),
            "disabled": self.boolean(node, "disabled"),
        }
        if node.tag == "ui-slider":
            component["component"] = "lp.slider"
            for key, default in (("min", "0"), ("max", "100"), ("step", "1")):
                parsed = _parse_number(node.attributes.get(key, default))
                if parsed is None:
                    raise self.error(
                        node, "invalid_prop", "Slider bounds and step must be finite numbers."
                    )
                component[key] = int(parsed) if parsed.is_integer() else parsed
            minimum, maximum, step = component["min"], component["max"], component["step"]
            if minimum >= maximum or step <= 0:
                raise self.error(node, "invalid_prop", "Slider needs min < max and step > 0.")
            if not _is_finite_number(value):
                raise AuthoringCompileError(
                    "invalid_prop",
                    _source_of(value_binding),
                    "Slider value must be a finite number.",
                )
            tick = (value - minimum) / step
            if not minimum <= value <= maximum or abs(tick - round(tick)) > 1e-9:
                raise AuthoringCompileError(
                    "invalid_prop",
                    _source_of(value_binding),
                    "Slider value must be between min and max and on a step from min.",
                )
            return component
        component["required"] = self.boolean(node, "required")
        value_source = _source_of(value_binding)
        # The control by its markup (the field-id was checked above), never by a data value.
        name = f'<{node.tag} field-id="{field_id}">'
        if node.tag == "ui-checkbox":
            if not isinstance(value, bool):
                raise AuthoringCompileError(
                    "invalid_prop", value_source, f"{name} value must be true or false."
                )
            component["component"] = "lp.checkbox"
            return component
        options_binding, options = self.binding(node, "options", required=True)
        options_source = _source_of(options_binding)
        if not isinstance(options, list) or not 1 <= len(options) <= 50:
            raise AuthoringCompileError(
                "invalid_prop", options_source, f"{name} options must be a list of 1 to 50 entries."
            )
        allowed: set[str] = set()
        for index, option in enumerate(options):
            problem = _option_problem(option, allowed)
            if problem is not None:
                field, rule = problem
                raise AuthoringCompileError(
                    "invalid_prop",
                    _child_pointer(options_source, index, *field),
                    f"{name} option {index} {rule}.",
                )
            allowed.add(option["value"])
        multiple = node.tag == "ui-checkbox-group"
        if multiple:
            if not isinstance(value, list):
                raise AuthoringCompileError(
                    "invalid_prop",
                    value_source,
                    f"{name} value must be a list of option values.",
                )
            chosen: set[str] = set()
            for index, item in enumerate(value):
                if not isinstance(item, str) or item not in allowed or item in chosen:
                    raise AuthoringCompileError(
                        "invalid_prop",
                        _child_pointer(value_source, index),
                        f"{name} selected entry {index} must be one of the option values, "
                        "and each may be selected once.",
                    )
                chosen.add(item)
        elif not isinstance(value, str) or (value != "" and value not in allowed):
            raise AuthoringCompileError(
                "invalid_prop",
                value_source,
                f"{name} selected value must be empty or one of the option values.",
            )
        component["options"] = options_binding
        if node.tag == "ui-select":
            component["component"] = "lp.select"
            component["placeholder"] = self.value(node, "placeholder")
        else:
            component["component"] = "lp.choice-group"
            component["multiple"] = multiple
        return component

    def timeline_steps(self, node: AuthoringNode, source: str, steps: list[Any]) -> None:
        """A timeline stays short; longer or unordered records belong in a result list.

        A refused step names its row, or the field in that row, below ``source``.
        """
        if not _TIMELINE_MIN_STEPS <= len(steps) <= _TIMELINE_MAX_STEPS:
            raise AuthoringCompileError(
                "item_limit",
                source,
                f"A timeline needs {_TIMELINE_MIN_STEPS} to {_TIMELINE_MAX_STEPS} steps; "
                "use ui-result-list for more records.",
            )
        title_path = self.relative_field(node, "title-path", "title")
        detail_path = self.relative_field(node, "detail-path", "detail")
        state_path = self.relative_field(node, "state-path", "state")
        for index, step in enumerate(steps):
            if not isinstance(step, dict):
                raise AuthoringCompileError(
                    "invalid_items",
                    _child_pointer(source, index),
                    f"Timeline step {index} must be an object.",
                )
            title = step.get(title_path)
            if not isinstance(title, str) or not title.strip():
                raise AuthoringCompileError(
                    "invalid_items",
                    _child_pointer(source, index, title_path),
                    f"Timeline step {index} needs a non-empty text {json.dumps(title_path)} field.",
                )
            detail = step.get(detail_path)
            if detail is not None and not isinstance(detail, str):
                raise AuthoringCompileError(
                    "invalid_items",
                    _child_pointer(source, index, detail_path),
                    f"Timeline step {index} {json.dumps(detail_path)} must be text.",
                )
            state = step.get(state_path)
            if state is not None and state not in _TIMELINE_STATES:
                raise AuthoringCompileError(
                    "invalid_items",
                    _child_pointer(source, index, state_path),
                    f"Timeline step {index} {json.dumps(state_path)} must be one of "
                    f"{', '.join(sorted(_TIMELINE_STATES))}.",
                )

    def chart(self, node: AuthoringNode, source: str, rows: Any) -> None:
        """Validate one ``ui-chart``.

        Every problem the chart has is collected and reported in one message, so a single
        repair round can fix all of them instead of spending itself on the first one. The
        error is located at the first problem: a row or field below ``source``, or the node
        for a problem in the markup.
        """
        locations: list[str] = []
        _, problems = chart_problems(node, rows, self.data, source=source, locations=locations)
        if problems:
            raise AuthoringCompileError(
                problems[0][0],
                locations[0],
                chart_problem_message(node, [message for _, message in problems]),
            )

    def list_template(self, node: AuthoringNode, component_id: str) -> str:
        """A ui-list: the one row its child lays out, repeated for every item of ``source``.

        The row reads its item's fields as ``{$./field}``, and each such binding is checked
        against every item here (``row_binding``).
        """
        if len(node.children) != 1:
            raise self.error(
                node,
                "invalid_list_row",
                "A ui-list takes exactly one child: the layout of one row, repeated for every "
                "item of source. Wrap the parts of a row in one ui-row, ui-column or ui-card."
                if node.children
                else "A ui-list needs one child: the layout of one row, repeated for every "
                "item of source.",
            )
        items_binding, rows = self.binding(node, "source", required=True)
        self.require_array(node, "source", items_binding, rows)
        assert isinstance(rows, list)
        source = _source_of(items_binding)
        for index, row in enumerate(rows):
            if not isinstance(row, dict):
                raise AuthoringCompileError(
                    "invalid_items",
                    _child_pointer(source, index),
                    f"ui-list item {index} must be an object.",
                )
        component: dict[str, Any] = {
            "id": component_id,
            "component": "lp.stack",
            "axis": "vertical",
            "gap": self.enum(node, "gap", _GAPS, "sm"),
            "align": "stretch",
            "justify": "start",
            "wrap": False,
            "children": [],
        }
        self.components.append(component)
        row = node.children[0]
        action_name = (node.attributes.get("action") or "").strip()
        if action_name:
            if LIST_ROW_TAP_CAPABILITY not in self.capabilities:
                raise self.error(
                    node,
                    "unsupported_capability",
                    "This client cannot make a whole ui-list row tappable. Remove action from the "
                    "ui-list and put one ui-button for the item's action in the row instead.",
                )
            if row.tag not in _ROW_CONTAINERS:
                raise self.error(
                    node,
                    "invalid_list_row",
                    "A tappable ui-list row is one ui-row, ui-column or ui-card holding the row's "
                    f"parts; wrap the <{row.tag}> in one of them.",
                )
        self.row_scope = (source, rows)
        self.row_reads = 0
        self.row_name = _row_name(row)
        self.row_tappable = bool(action_name)
        try:
            row_id = self.compile_node(row)
            if action_name:
                # The whole row is one control: its outermost component carries the action, read
                # against every item like a row button's.
                root = next(component for component in self.components if component["id"] == row_id)
                root["tapAction"] = self.action(node, action_name, item_rows=rows)
        finally:
            self.row_scope = None
            self.row_name = None
            self.row_tappable = False
        if not self.row_reads:
            raise self.error(
                node,
                "static_list_row",
                "Every row of this ui-list would look the same: bind at least one value to the "
                'row\'s own fields with {$./field}, such as value="{$./name}".',
            )
        component["children"] = {"componentId": row_id, "path": items_binding["path"]}
        return component_id

    def check_row_node(self, node: AuthoringNode) -> None:
        """Refuse a component a repeated ui-list row cannot draw."""
        if self.row_tappable and node.tag == "ui-button":
            raise self.error(
                node,
                "invalid_list_row",
                "This ui-list row is tappable as a whole (the ui-list has an action), so it cannot "
                "also hold a ui-button: a screen reader would meet a button inside a button. Keep "
                "one of the two.",
            )
        if node.tag not in _ROW_CONTAINERS | _ROW_LEAVES:
            raise self.error(
                node,
                "invalid_list_row",
                f"<{node.tag}> cannot sit in a ui-list row. A row holds ui-row, ui-column or "
                "ui-card groups of ui-title, ui-text, ui-caption, ui-kicker, ui-meta, ui-chip, "
                "ui-icon, ui-image, ui-stat, ui-progress, ui-divider and ui-button; put anything "
                "else outside the list.",
            )

    def row_binding(
        self, node: AuthoringNode, name: str, pointer: str, *, every_item: bool
    ) -> tuple[dict[str, str], Any]:
        """``{$./field}``: one field of the current ui-list item.

        The field must be in every item when ``every_item``, else in at least one, the rule
        Foundation's catalog check applies to a template (``item-relative-bindings.md`` §4);
        a null counts as missing. Returns the binding and the values the items hold there
        (items without it left out), so a caller can check each against its own rule.
        """
        if not pointer.startswith("./"):
            raise self.error(
                node,
                "invalid_binding",
                f"<{node.tag}> {name} is written {{${pointer}}}. A field of a ui-list row is "
                "written {$./field}, such as {$./name}; every other binding starts with a slash.",
            )
        field = pointer[2:]
        if self.row_scope is None:
            raise self.error(
                node,
                "relative_binding_outside_list",
                f"<{node.tag}> {name} reads {{$./{field}}}, a field of a list row, but it is not "
                f"inside a ui-list row. Write a binding from the top of the data, such as "
                f"{{$/{field}}}, or move it into the row of a ui-list.",
            )
        source, rows = self.row_scope
        if not field or any(segment in {"", ".", ".."} for segment in field.split("/")):
            raise self.error(
                node,
                "invalid_binding_path",
                f"<{node.tag}> {name} reads {{$./{field}}}. A row binding names fields below the "
                "row: it cannot be empty, cannot contain an empty segment, and cannot walk up "
                "with '.' or '..'.",
            )
        try:
            found = [resolve_json_pointer(row, "/" + field) for row in rows]
        except ValueError as exc:
            raise self.error(node, "invalid_binding", str(exc)) from exc
        values = [value for value in found if value is not MISSING and value is not None]
        absent = next(
            (index for index, value in enumerate(found) if value is MISSING or value is None),
            None,
        )
        if every_item and values and absent is not None:
            raise AuthoringCompileError(
                "missing_binding",
                _child_pointer(source, absent) + "/" + field,
                f"<{node.tag}> {name} reads {{$./{field}}}, but item {absent + 1} of "
                f"{{${source or '/'}}} has no value there. This component cannot be drawn "
                "without it, so every item must carry it: bind a field every item has, or "
                "leave this component out of the row.",
            )
        if rows and not values:
            carried = sorted(
                {
                    key
                    for row in rows
                    if isinstance(row, dict)
                    for key in row
                    if not key.startswith(PRIVATE_PREFIX)
                }
            )
            raise AuthoringCompileError(
                "missing_binding",
                _child_pointer(source, 0) + "/" + field,
                f"<{node.tag}> {name} reads {{$./{field}}}, but no item of {{${source or '/'}}} "
                f"has it. The items carry: {', '.join(carried[:20]) or 'no fields'}.",
            )
        self.row_reads += 1
        return {"path": field}, values

    def bound_values(self, binding: dict[str, str], resolved: Any) -> list[Any]:
        """What a binding reads: one value, or each item's value for a row binding."""
        return list(resolved) if _is_row_path(binding) else [resolved]

    def bound_pointer(self, binding: dict[str, str]) -> str:
        """Where in request data a binding reads; a row binding points at the first item."""
        if _is_row_path(binding) and self.row_scope is not None:
            return _child_pointer(self.row_scope[0], 0) + "/" + binding["path"]
        return _source_of(binding)

    def result_list(self, node: AuthoringNode, component_id: str) -> dict[str, Any]:
        items_binding, rows = self.binding(node, "source", required=True)
        self.require_array(node, "source", items_binding, rows)
        assert isinstance(rows, list)
        id_path = self.relative_field(node, "id-path", "id")
        title_path = self.relative_field(node, "title-path", "title")
        meta_path = self.relative_field(node, "meta-path", "meta")
        icon_path = self.relative_field(node, "icon-path", "", optional=True)
        source = _source_of(items_binding)
        item_ids: set[str] = set()
        for index, row in enumerate(rows):
            if not isinstance(row, dict):
                raise AuthoringCompileError(
                    "invalid_items",
                    _child_pointer(source, index),
                    f"Result-list item {index} must be an object.",
                )
            item_id = row.get(id_path, MISSING)
            id_problem = (
                "it has none"
                if item_id is MISSING
                else "it is not text"
                if not isinstance(item_id, str)
                else "it is blank"
                if not has_text(item_id)
                else None
            )
            if id_problem is not None:
                raise AuthoringCompileError(
                    "invalid_item_id",
                    _child_pointer(source, index, id_path),
                    f"Result-list item {index} needs a stable non-empty '{id_path}' field; "
                    f"{id_problem}.",
                )
            if item_id in item_ids:
                raise AuthoringCompileError(
                    "invalid_item_id",
                    _child_pointer(source, index, id_path),
                    f"Result-list item {index} repeats the '{id_path}' of an earlier item; "
                    "item ids must be unique.",
                )
            item_ids.add(item_id)
            if (
                icon_path
                and icon_path in row
                and (not isinstance(row[icon_path], str) or row[icon_path] not in self.icon_names)
            ):
                raise AuthoringCompileError(
                    "component_value_invalid",
                    _child_pointer(source, index, icon_path),
                    f"Result-list item {index} icon must name an icon in the catalog.",
                )
        template_id = f"{component_id}_item"
        self.component_origins[template_id] = node
        template: dict[str, Any] = {
            "id": template_id,
            "component": "lp.list-row",
            "itemId": {"path": id_path},
            "title": {"path": title_path},
        }
        # An optional slot bound to a field no row carries draws nothing and would be a
        # dead binding; leave it out instead.
        if any(meta_path in row for row in rows):
            template["subtitle"] = {"path": meta_path}
        if icon_path:
            template["leadingIcon"] = {"path": icon_path}
        action_name = node.attributes.get("action")
        if action_name:
            template["tapAction"] = self.action(node, action_name, item_rows=rows)
        self.components.append(template)
        return {
            "id": component_id,
            "component": "lp.stack",
            "axis": "vertical",
            "gap": "xs",
            "align": "stretch",
            "justify": "start",
            "wrap": False,
            "children": {"componentId": template_id, "path": items_binding["path"]},
        }

    def action(
        self,
        node: AuthoringNode,
        action_name: str | None,
        *,
        item_rows: list[Any] | None,
        counts_as_rendered: bool = True,
    ) -> dict[str, Any]:
        name = (action_name or "").strip()
        action = self.actions.get(name)
        if action is None:
            raise self.error(
                node,
                "unknown_action",
                f"Action {name!r} is not allowed by the Host.",
            )
        if (
            item_rows is not None
            and node.tag in {"ui-button", "ui-list"}
            and not any(binding.source == "item" for binding in action.payload_bindings.values())
        ):
            where = "A button in a ui-list row" if node.tag == "ui-button" else "A tappable ui-list row"
            fix = "Put this button outside the list." if node.tag == "ui-button" else (
                "Remove action from the ui-list and put a ui-button for it outside the list."
            )
            raise self.error(
                node,
                "invalid_action_binding",
                f"{where} acts on its own item, but action {name!r} takes nothing from the "
                f"item, so every row would send the same thing. {fix}",
            )
        self.validate_action_payloads(node, action, item_rows)
        context: dict[str, Any] = {}
        for field, binding in action.payload_bindings.items():
            if binding.source == "data":
                context[field] = {"path": "/data" + binding.path}
            else:
                context[field] = {"path": binding.path.lstrip("/")}
        if counts_as_rendered:
            self.rendered_actions.add(name)
        return {"event": {"name": name, "context": context}}

    def validate_action_payloads(
        self,
        node: AuthoringNode,
        action: HostAction,
        item_rows: list[Any] | None,
    ) -> None:
        has_item_binding = any(
            binding.source == "item" for binding in action.payload_bindings.values()
        )
        if has_item_binding and item_rows is None:
            raise self.error(
                node,
                "invalid_action_binding",
                "An item-bound action cannot be rendered by a standalone button; use a repeated row.",
            )
        candidates = item_rows if has_item_binding else [None]
        assert candidates is not None
        for index, item in enumerate(candidates):
            payload: dict[str, Any] = {}
            for field, binding in action.payload_bindings.items():
                if binding.source == "data":
                    try:
                        value = read_source(self.action_data, binding.path)
                    except FoundationCompileError as exc:
                        raise self.error(node, exc.code, str(exc)) from exc
                else:
                    value = resolve_json_pointer(item, binding.path)
                if value is MISSING:
                    raise self.error(
                        node,
                        "missing_action_binding",
                        f"Action field {field!r} points to missing data.",
                    )
                payload[field] = value
            # A form starts with an editable draft. The Host validates the final
            # business payload after field validation at submit time.
            if node.tag == "ui-form":
                continue
            location = f" for item {index}" if has_item_binding else ""
            try:
                issue = validate_payload_instance(action.payload_schema, payload)
            except UnusablePayloadSchema as exc:
                detail = (
                    str(exc)
                    if exc.reason == "recursion"
                    else "registered action payload_schema is invalid"
                )
                raise self.error(
                    node,
                    "invalid_action_payload",
                    f"Action payload{location} is invalid: {detail}",
                ) from exc
            if issue is not None:
                raise self.error(
                    node,
                    "invalid_action_payload",
                    f"Action payload{location} violates its {issue.rule} rule.",
                )

    def value(
        self,
        node: AuthoringNode,
        name: str,
        *,
        required: bool = False,
        numeric: bool = False,
    ) -> Any:
        raw = node.attributes.get(name)
        if raw is None or not raw.strip():
            if required:
                raise self.error(node, "missing_prop", f"<{node.tag}> requires {name}.")
            return None
        token = raw.strip()
        calculation_name = calculation_reference(token)
        if calculation_name is not None:
            if self.row_scope is not None:
                raise self.error(
                    node,
                    "invalid_calculation_reference",
                    "{@name} is one value for the whole card and cannot sit in a ui-list row; "
                    "show it outside the list.",
                )
            if name != "value" or node.tag not in {"ui-stat", "ui-text", "ui-caption"}:
                raise self.error(
                    node,
                    "invalid_calculation_reference",
                    "{@name} is allowed only in ui-stat.value, ui-text.value, and ui-caption.value.",
                )
            return self.calculations.resolve(calculation_name, node)
        if "{@" in token:
            raise self.error(
                node,
                "invalid_calculation_reference",
                "A {@name} reference must occupy the complete supported value attribute.",
            )
        if token.startswith("{$"):
            binding, _ = self.binding(node, name, required=True, row_required=required)
            return binding
        if "{$" in token:
            raise self.error(
                node,
                "mixed_binding",
                "Bindings must occupy the entire attribute value.",
            )
        if numeric:
            number = _parse_number(token)
            if number is None:
                return token
            raise self.error(
                node, "unbound_numeric_value", "A numeric KPI value must be bound to JSON data."
            )
        return token

    def binding(
        self,
        node: AuthoringNode,
        name: str,
        *,
        required: bool,
        row_required: bool = True,
    ) -> tuple[dict[str, str], Any]:
        """One whole-value binding and what it reads.

        In a ui-list row, ``{$./field}`` reads the field of each item: every item must carry
        it when ``row_required`` (the component cannot draw without it), and at least one
        item otherwise.
        """
        raw = node.attributes.get(name)
        if raw is None or not raw.strip():
            qualifier = "requires" if required else "has no"
            raise self.error(
                node,
                "missing_binding",
                f"<{node.tag}> {qualifier} a {name} binding.",
            )
        token = raw.strip()
        if not token.startswith("{$") or not token.endswith("}"):
            raise self.error(
                node,
                "invalid_binding",
                f"<{node.tag}> {name} must use one complete {{$...}} binding.",
            )
        pointer = token[2:-1]
        if pointer.startswith("."):
            return self.row_binding(node, name, pointer, every_item=row_required)
        if pointer == "/":
            pointer = ""
        try:
            resolved = read_source(self.data, pointer)
        except FoundationCompileError as exc:
            raise AuthoringCompileError(exc.code, exc.path, str(exc)) from exc
        except ValueError as exc:
            raise self.error(node, "invalid_binding", str(exc)) from exc
        if resolved is MISSING:
            raise AuthoringCompileError(
                "missing_binding",
                pointer,
                "The selected binding path does not exist in request.data.",
            )
        return {"path": "/data" + pointer}, resolved

    def number_or_binding(
        self,
        node: AuthoringNode,
        name: str,
        *,
        required: bool = False,
        default: float | None = None,
    ) -> Any:
        raw = node.attributes.get(name)
        if raw is None:
            if default is not None:
                return int(default) if default.is_integer() else default
            if required:
                raise self.error(node, "missing_prop", f"<{node.tag}> requires {name}.")
        if raw is not None and raw.strip().startswith("{$"):
            binding, resolved = self.binding(node, name, required=True, row_required=required)
            if any(
                not isinstance(value, (int, float)) or isinstance(value, bool)
                for value in self.bound_values(binding, resolved)
            ):
                raise self.error(
                    node,
                    "invalid_prop",
                    f"<{node.tag}> {name} binding must resolve to a number"
                    + (" in every item." if _is_row_path(binding) else "."),
                )
            return binding
        number = _parse_number((raw or "").strip())
        if number is None:
            raise self.error(
                node,
                "invalid_prop",
                f"<{node.tag}> {name} must be a number or binding.",
            )
        if name == "value":
            raise self.error(
                node,
                "unbound_numeric_value",
                "A numeric progress value must be bound to JSON data.",
            )
        return int(number) if number.is_integer() else number

    def enum(
        self,
        node: AuthoringNode,
        name: str,
        choices: frozenset[str],
        default: str,
    ) -> str:
        return _enum(node, name, choices, default)

    def tone(
        self,
        node: AuthoringNode,
        choices: frozenset[str],
        default: str,
    ) -> str | dict[str, str]:
        """A chip's or an icon's colour: one of ``choices``, or one binding to the data.

        A bound field must exist, like any binding, but its value is not checked against
        ``choices``: every renderer draws a value it does not know in the plain colour, so a
        misspelt colour never fails a card or a data refresh.
        """
        token = (node.attributes.get("tone") or "").strip()
        if token.startswith("{$"):
            # An item without the field draws the plain colour, as an unknown value does.
            binding, _ = self.binding(node, "tone", required=True, row_required=False)
            return binding
        if "{$" in token:
            raise self.error(
                node,
                "mixed_binding",
                "Bindings must occupy the entire attribute value.",
            )
        return self.enum(node, "tone", choices, default)

    def boolean(self, node: AuthoringNode, name: str, default: bool = False) -> bool:
        value = node.attributes.get(name, "true" if default else "false").strip().lower()
        if value not in {"true", "false"}:
            raise self.error(
                node,
                "invalid_prop",
                f"<{node.tag}> {name} must be true or false.",
            )
        return value == "true"

    def icon(self, node: AuthoringNode, name: str, required: bool = False) -> str | None:
        value = node.attributes.get(name, "").strip()
        if not value:
            if required:
                raise self.error(node, "missing_prop", f"<{node.tag}> requires {name}.")
            return None
        if value not in self.icon_names:
            raise self.error(
                node,
                "unknown_icon",
                f"Icon {value!r} is not in the base catalog.",
            )
        return value

    def relative_field(
        self,
        node: AuthoringNode,
        name: str,
        default: str,
        *,
        optional: bool = False,
    ) -> str:
        return _relative_field(node, name, default, optional=optional)

    def require_array(
        self, node: AuthoringNode, name: str, binding: dict[str, str], value: Any
    ) -> None:
        if not isinstance(value, list):
            raise AuthoringCompileError(
                "invalid_binding",
                _source_of(binding),
                f"<{node.tag}> {name} must resolve to an array.",
            )

    @staticmethod
    def error(node: AuthoringNode, code: str, message: str) -> AuthoringCompileError:
        return _error(node, code, message)


# JSON number grammar. `float()` alone would also accept `nan`, `Infinity`,
# `1_000`, and non-ASCII digits; the first two are not JSON-serializable and
# none of them are accepted by the TypeScript implementation.
_JSON_NUMBER = re.compile(r"-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?")


def _error(node: AuthoringNode, code: str, message: str) -> AuthoringCompileError:
    """A rule about the markup itself, located at the node that breaks it."""
    return AuthoringCompileError(code, f"/root/{node.tag}", message)


# A bound value that breaks a component rule is reported at the place in request data that
# holds it: the source pointer as the author wrote it (a tool array by tool name), then the
# row and the field. The message names the rule, never the value.


_ROW_NAME_TAGS = ("ui-title", "ui-text", "ui-meta", "ui-caption")


def _row_name(row: AuthoringNode) -> dict[str, str] | None:
    """The row binding that names the item: the first ``{$./field}`` of a title, else of text."""
    found: dict[str, str] = {}

    def visit(node: AuthoringNode) -> None:
        value = (node.attributes.get("value") or "").strip()
        if node.tag in _ROW_NAME_TAGS and node.tag not in found and value.startswith("{$./") and value.endswith("}"):
            found[node.tag] = value[4:-1]
        for child in node.children:
            visit(child)

    visit(row)
    field = next((found[tag] for tag in _ROW_NAME_TAGS if tag in found), None)
    return {"path": field} if field else None


def _is_row_path(binding: dict[str, str]) -> bool:
    """Whether a compiled binding reads a field of the current ui-list item."""
    return not binding["path"].startswith("/")


def _source_of(binding: dict[str, str]) -> str:
    """The request-data pointer behind a compiled ``{"path": "/data..."}`` binding."""
    return binding["path"][len("/data") :]


def _child_pointer(pointer: str, *tokens: str | int) -> str:
    """A JSON Pointer below ``pointer``: a row index, then a field name, each escaped."""
    return pointer + "".join(
        "/" + str(token).replace("~", "~0").replace("/", "~1") for token in tokens
    )


def _option_problem(option: Any, earlier: set[str]) -> tuple[tuple[str, ...], str] | None:
    """Where one choice option breaks the option rule (the row or one field), and how."""
    if not isinstance(option, dict):
        return (), "must be an object with a value and a label"
    value = option.get("value")
    if not isinstance(value, str) or not value.strip():
        return ("value",), "needs a nonempty text value"
    if value in earlier:
        return ("value",), "repeats an earlier option value; option values must be unique"
    label = option.get("label")
    if not isinstance(label, str) or not label.strip():
        return ("label",), "needs a nonempty text label"
    if set(option) - {"value", "label", "disabled"}:
        return (), "may only carry value, label and disabled"
    if "disabled" in option and not isinstance(option["disabled"], bool):
        return ("disabled",), "disabled must be true or false"
    return None


def _enum(node: AuthoringNode, name: str, choices: frozenset[str], default: str) -> str:
    value = node.attributes.get(name, default).strip().lower()
    if value not in choices:
        if "{$" in value:
            # A literal-only attribute silently accepting a binding is how a legend once
            # rendered the pointer text itself; say so instead of listing the same value back.
            raise _error(
                node,
                "invalid_prop",
                f"<{node.tag}> {name} must be written out as one of "
                f"{'|'.join(sorted(choices))}; it takes no binding.",
            )
        raise _error(node, "invalid_prop", f"<{node.tag}> {name}={value!r} is unsupported.")
    return value


def _relative_field(
    node: AuthoringNode,
    name: str,
    default: str,
    *,
    optional: bool = False,
) -> str:
    value = node.attributes.get(name, default).strip()
    if optional and not value:
        return ""
    if not _FIELD_NAME.fullmatch(value):
        if "{$" in value:
            raise _error(
                node,
                "invalid_prop",
                f"<{node.tag}> {name} names one field of every row and takes no binding; "
                f'write {name}="{default or "label"}".',
            )
        raise _error(node, "invalid_prop", f"<{node.tag}> {name} must name one item field.")
    return value


def _field_name_example(written: str, rows: Any, *, limit: int) -> str:
    """A copyable field list built from what the author wrote, falling back to the rows.

    The names the author tried are kept when the data really has them, so the repair
    message shows the same fields back in the grammar the compiler accepts.
    """
    records = [row for row in rows if isinstance(row, dict)] if isinstance(rows, list) else []
    numeric = _numeric_field_names(records)
    tried = [name for name in _FIELD_NAME.findall(written) if name in numeric]
    chosen = tried or numeric or ["value"]
    return ",".join(chosen[:limit])


def _chart_series_paths(node: AuthoringNode, rows: Any) -> list[str]:
    """Read ``series-paths``: bare field names separated by commas, nothing else."""
    written = node.attributes.get("series-paths", "value")
    entries = [item.strip() for item in written.split(",")]
    if any(_FIELD_NAME.fullmatch(entry) is None for entry in entries):
        example = _field_name_example(written, rows, limit=_CHART_MAX_SERIES)
        raise _error(
            node,
            "invalid_prop",
            f"<{node.tag}> series-paths must be a comma-separated list of item field names, "
            f'with no quotes, brackets or bindings: write series-paths="{example}".',
        )
    return entries


def _recovered_series_paths(node: AuthoringNode, rows: Any) -> list[str] | None:
    """The fields a malformed ``series-paths`` still names, or None when they are a guess.

    Only accepted when every name really carries a number in the bound rows: guessing a
    business field is exactly what this grammar exists to prevent.
    """
    records = [row for row in rows if isinstance(row, dict)] if isinstance(rows, list) else []
    numeric = _numeric_field_names(records)
    written = _FIELD_NAME.findall(node.attributes.get("series-paths", ""))
    if not written or not numeric or any(name not in numeric for name in written):
        return None
    return written


def _chart_series_labels(node: AuthoringNode, data: Any) -> list[str] | None:
    """Read ``series-labels``: a comma-separated literal list, or one binding to an array.

    Neighbouring attributes such as ``title`` and ``unit`` take a binding, so models write
    one here too. A whole-attribute binding is honoured and stays a binding downstream; a
    binding mixed into text, or one that does not resolve to real names, is a repairable error.
    """
    raw = node.attributes.get("series-labels")
    if raw is None:
        return None
    token = raw.strip()
    if token.startswith("{$") and token.endswith("}"):
        pointer = token[2:-1]
        if pointer == "/":
            pointer = ""
        try:
            resolved = read_source(data, pointer)
        except FoundationCompileError as exc:
            raise AuthoringCompileError(exc.code, exc.path, str(exc)) from exc
        except ValueError as exc:
            raise _error(node, "invalid_binding", str(exc)) from exc
        if resolved is MISSING:
            label = pointer or "<root>"
            raise _error(
                node,
                "missing_binding",
                f"Binding {label!r} does not exist in request.data.",
            )
        if (
            not isinstance(resolved, list)
            or not resolved
            or not all(isinstance(entry, str) and entry.strip() for entry in resolved)
        ):
            raise _error(
                node,
                "invalid_prop",
                f"<{node.tag}> series-labels binding must resolve to an array of non-empty "
                "names, one per series-paths entry; otherwise write them out as "
                'series-labels="Web,App".',
            )
        return [entry.strip() for entry in resolved]
    if "{$" in token:
        raise _error(node, "mixed_binding", "Bindings must occupy the entire attribute value.")
    entries = [item.strip() for item in raw.split(",")]
    if any(not entry for entry in entries):
        raise _error(
            node,
            "invalid_prop",
            f"<{node.tag}> series-labels entries must each be non-empty text.",
        )
    return entries


#: One thing wrong with a chart: the stable error code, and the text the model repairs from.
ChartProblem = tuple[str, str]


def chart_problems(
    node: AuthoringNode,
    rows: Any,
    data: Any,
    *,
    named_fields: bool | None = None,
    source: str | None = None,
    locations: list[str] | None = None,
) -> tuple[str, list[ChartProblem]]:
    """Every problem one ``<ui-chart>`` has, plus the kind it declared.

    Collecting instead of raising is what lets a single repair round fix a chart that is
    wrong in two ways at once. Pass ``named_fields=True`` from a compiler whose bar and
    line always read named fields; the default follows the public rule, where naming a
    field is what opts a legacy kind into the field checks. Pass the chart's ``source``
    pointer and a ``locations`` list to receive, for each problem in order, where it is:
    the row or field below ``source`` that breaks a rule, or the node for the markup.
    """

    found: list[tuple[str, str, str]] = []
    node_path = f"/root/{node.tag}"

    def collect(read: Any) -> Any:
        try:
            return read()
        except AuthoringCompileError as failure:
            found.append((failure.code, str(failure), failure.path))
            return None

    kind = collect(lambda: _enum(node, "kind", _CHART_KINDS, "bar")) or "bar"
    collect(lambda: _enum(node, "variant", _CHART_VARIANTS, "grouped"))
    collect(lambda: _enum(node, "orientation", _CHART_ORIENTATIONS, "vertical"))
    collect(lambda: chart_window(node))
    # A window draws only the latest rows, so only those are checked; rows keep their
    # number in the source so a repair finds the row the message names.
    rows, offset = windowed_chart_rows(node, rows)
    reads = _reads_named_fields(node, kind) if named_fields is None else named_fields
    if reads:
        for code, message, tokens in _chart_series_problems(
            node, kind, rows, data, collect, offset=offset
        ):
            located = node_path if tokens is None or source is None else _child_pointer(source, *tokens)
            found.append((code, message, located))
    if locations is not None:
        locations.extend(location for _, _, location in found)
    return kind, [(code, message) for code, message, _ in found]


def chart_problem_message(node: AuthoringNode, messages: list[str]) -> str:
    """One message carrying every problem, each line still repairable on its own."""
    if len(messages) == 1:
        return messages[0]
    lines = [f"<{node.tag}> has {len(messages)} problems; fix all of them in one replacement:"]
    lines.extend(f"{index}. {message}" for index, message in enumerate(messages, start=1))
    return "\n".join(lines)


#: The chart kinds that may draw only their latest rows. Their rows are a time series in
#: source order, so the tail of the list is the most recent period.
WINDOWED_CHART_KINDS = ("line", "area")
_CHART_WINDOW = re.compile(r"last:([1-9][0-9]*)")


def chart_window(node: AuthoringNode) -> int | None:
    """N from ``window="last:N"``: the chart draws the last N rows of its source, in order.

    None when the chart has no window. A value of another shape, or a window on a kind whose
    rows are not a time series, raises a repairable ``invalid_prop``. How large N may be is
    the routed component's row limit, which the caller that knows the component checks.
    """
    raw = node.attributes.get("window")
    if raw is None:
        return None
    match = _CHART_WINDOW.fullmatch(raw.strip().lower())
    if match is None:
        raise _error(
            node,
            "invalid_prop",
            f'<{node.tag}> window must be written as window="last:N", N a whole number above 0, '
            'such as window="last:30" to draw the latest 30 rows; it takes no binding.',
        )
    kind = (node.attributes.get("kind") or "bar").strip().lower()
    if kind not in WINDOWED_CHART_KINDS:
        raise _error(
            node,
            "invalid_prop",
            f'<{node.tag}> kind="{kind}" cannot take window: only kind="line" and kind="area" '
            "draw rows in time order, so only they can show the latest rows. Remove window and "
            'bind a list that holds just the rows to draw, or use kind="line" for a time series.',
        )
    return int(match.group(1))


def windowed_chart_rows(node: AuthoringNode, rows: Any) -> tuple[Any, int]:
    """The rows a chart draws, and the source index of the first of them.

    With ``window="last:N"`` these are the last N rows in source order (all of them when
    there are N or fewer); nothing is reordered or combined. Without a usable window (none,
    malformed, or on a kind that takes none) they are all rows: ``chart_problems`` reports a
    bad window.
    """
    try:
        size = chart_window(node)
    except AuthoringCompileError:
        size = None
    if size is None or not isinstance(rows, list) or len(rows) <= size:
        return rows, 0
    return rows[-size:], len(rows) - size


def _chart_series_problems(
    node: AuthoringNode,
    kind: str,
    rows: Any,
    data: Any,
    collect: Any,
    *,
    offset: int = 0,
) -> list[tuple[str, str, tuple[str | int, ...] | None]]:
    """The named-field checks; row counts and per-kind ranges belong to the adapter.

    Rows are numbered from 1 because the message is read by the model repairing the
    document against the author's own records; ``offset`` is the source index of the first
    row when a window draws only the latest rows. Each problem carries the row and field it
    names below the chart's source (empty for the whole list), or None for the markup.
    """
    problems: list[tuple[str, str, tuple[str | int, ...] | None]] = []
    label_path = collect(lambda: _relative_field(node, "label-path", "label"))
    series_paths = collect(lambda: _chart_series_paths(node, rows))
    series_labels = collect(lambda: _chart_series_labels(node, data))
    if series_paths is None:
        # The list did not parse, but a JSON array or a bracketed list still names real
        # fields. Recovering them lets the checks that only need the count be reported in
        # the same round instead of waiting for a repair budget that is already spent.
        series_paths = _recovered_series_paths(node, rows)
    if series_paths is not None:
        if len(series_paths) > _CHART_MAX_SERIES:
            problems.append(
                (
                    "item_limit",
                    f"<{node.tag}> has {len(series_paths)} series; the limit is "
                    f"{_CHART_MAX_SERIES}. Keep the largest four or split into two charts.",
                    None,
                )
            )
        if kind == "scatter" and len(series_paths) < _SCATTER_MIN_SERIES:
            problems.append(
                (
                    "invalid_prop",
                    f'<{node.tag}> kind="scatter" needs series-paths with x and y '
                    "(an optional third field is bubble size).",
                    None,
                )
            )
        if series_labels is not None and len(series_labels) != len(series_paths):
            problems.append(
                (
                    "invalid_prop",
                    f"<{node.tag}> series-labels has {len(series_labels)} entries for "
                    f"{len(series_paths)} series-paths; they must match one for one.",
                    None,
                )
            )
    rows = rows if isinstance(rows, list) else []
    stray = next(
        (index for index, row in enumerate(rows, start=offset + 1) if not isinstance(row, dict)), None
    )
    if stray is not None:
        # The whole binding is the wrong shape; per-field messages would only repeat that.
        problems.append(
            ("invalid_items", f"<{node.tag}> row {stray} must be an object.", (stray - 1,))
        )
        return problems
    if not rows or series_paths is None:
        # An empty chart carries no fields to check; the adapter owns the row count.
        return problems
    for path in series_paths:
        if not any(path in row for row in rows):
            available = ", ".join(_numeric_field_names(rows)) or "none"
            problems.append(
                (
                    "invalid_items",
                    f'<{node.tag}> series-paths="{path}": no row has a field named "{path}". '
                    f"Available numeric fields: {available}.",
                    (),
                )
            )
            continue
        offender = next(
            (
                index
                for index, row in enumerate(rows, start=offset + 1)
                if not _is_finite_number(row.get(path))
            ),
            None,
        )
        if offender is not None:
            problems.append(
                (
                    "invalid_items",
                    f'<{node.tag}> series-paths="{path}": row {offender} has no numeric '
                    f'"{path}". Every named field must be a number in every row; '
                    "do not drop or pad rows.",
                    (offender - 1, path),
                )
            )
    if label_path is None:
        return problems
    seen: dict[str, int] = {}
    for index, row in enumerate(rows, start=offset + 1):
        label = _label_key(row.get(label_path))
        if label is None:
            continue
        first = seen.setdefault(label, index)
        if first != index:
            problems.append(
                (
                    "invalid_items",
                    f'<{node.tag}> label-path="{label_path}": rows {first} and {index} carry '
                    "the same label. Row labels must be unique.",
                    (index - 1, label_path),
                )
            )
            break
    return problems


def _reads_named_fields(node: AuthoringNode, kind: str) -> bool:
    """Whether a chart opts into the named-field checks.

    A legacy bar, line or diverging chart keeps compiling exactly as it did before the
    mapping attributes existed: naming a field is what asks for the field checks. Every
    kind added with those attributes is always read this way.
    """
    if kind not in _LEGACY_CHART_KINDS:
        return True
    return any(name in node.attributes for name in _CHART_MAPPING_ATTRIBUTES)


def _is_finite_number(value: Any) -> bool:
    """True for a JSON number; `True` is an `int` in Python but is not a chart value."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    # An integer too large for a float (``10**401`` parses from JSON) is not a number here,
    # and isfinite would raise on it.
    try:
        return isfinite(value)
    except OverflowError:
        return False


def _numeric_field_names(rows: list[Any]) -> list[str]:
    """Field names that hold a number somewhere, in the order the rows first show them."""
    names: list[str] = []
    for row in rows:
        for name, value in row.items():
            if _is_finite_number(value) and name not in names:
                names.append(name)
    return names


def _label_key(value: Any) -> str | None:
    """The comparable text of a row label, or None for a label a chart cannot show."""
    if isinstance(value, str):
        return value
    if _is_finite_number(value):
        # Match the TypeScript twin, which prints an integral float without a fraction.
        return str(int(value) if float(value).is_integer() else value)
    return None


def _parse_integer_bound(token: str) -> int | None:
    try:
        return parse_integer_source(token, ())
    except CalculationRuntimeError:
        return None


def _parse_number(token: str) -> float | None:
    """Return a finite number for a JSON-style decimal token, else None."""
    if _JSON_NUMBER.fullmatch(token) is None:
        return None
    number = float(token)
    return number if isfinite(number) else None


__all__ = [
    "AuthoringCompileError",
    "LIST_ROW_TAP_CAPABILITY",
    "ChartProblem",
    "chart_problem_message",
    "WINDOWED_CHART_KINDS",
    "chart_problems",
    "chart_window",
    "compile_widget_components",
    "windowed_chart_rows",
]
