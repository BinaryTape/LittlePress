from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any, Literal

from littlepress_contracts.catalog import scrollable_component_names
from littlepress_contracts.contracts import HostComponentDeclaration

from littlepress_generation.a2ui.messages import (
    components_of,
    data_model_of,
    data_shape_errors,
    structural_errors,
)
from littlepress_generation.a2ui.contract import (
    A2UI_MEDIA_TYPE,
    A2UI_PROTOCOL_VERSION,
    A2UI_SCHEMA_COMMIT,
    RELEASE_MANIFEST_SCHEMA,
    protocol_of,
    release_manifest_of,
    renderer_hints_of,
)
from littlepress_generation.a2ui.schema import (
    named_functions_are_valid,
    validate_catalog_messages,
    validate_envelope_messages,
)
from littlepress_generation.json_pointer import MISSING, resolve_pointer
from littlepress_generation.surface.models import ValidationIssue, ValidationReport
from littlepress_generation.lpml import AuthoringLimits
from littlepress_generation.lpml.host_components import (
    declared_host_components,
    host_component_problem,
)

# A2UI has no place for presentation budgets: `presentation.constraints` had no
# home in the v1.0 envelope, so the governance layer keeps them here instead of
# shipping them to the renderer (ADR 0004: governance sits on top of A2UI).
SURFACE_BUDGETS: dict[str, dict[str, int | None]] = {
    "media_article": {"maxComponents": 24, "maxTextChars": 16_000},
    "kids_story": {"maxComponents": 32, "maxTextChars": 12_000},
    "chat_widget": {"maxComponents": AuthoringLimits().max_nodes, "maxTextChars": 8_000},
}
DEFAULT_BUDGET: dict[str, int | None] = {"maxComponents": 32, "maxTextChars": 16_000}


LAYOUT_PATH = "/a2ui/layout"

# Foundation's own container components. A renderer that cannot draw a grid still
# renders their children in order, so they carry geometry rather than content and
# never spend the semantic component budget.
_LAYOUT_CONTAINER_NAMES = frozenset(
    {"LayoutPage_Default", "LayoutGrid_Default", "LayoutSlot_Default"}
)


def layout_container_names() -> frozenset[str]:
    return _LAYOUT_CONTAINER_NAMES


def is_layout_container(component: str | None) -> bool:
    return bool(component) and component in _LAYOUT_CONTAINER_NAMES
COMPONENTS_PATH = "/a2ui/messages/0/createSurface/components"


def _note_code(entry: Any) -> str:
    """The note's own code. A bundle compiled before codes existed only ever held the
    dropped-property note, so a bare string keeps that meaning."""
    if isinstance(entry, dict):
        code = entry.get("code")
        if isinstance(code, str) and code:
            return code
    return "authoring_property_dropped"


def _note_message(entry: Any) -> str:
    return str(entry.get("message", "")) if isinstance(entry, dict) else str(entry)


def _text_char_count(node: Any) -> int:
    if isinstance(node, str):
        return len(node)
    if isinstance(node, dict):
        return sum(_text_char_count(value) for value in node.values())
    if isinstance(node, list):
        return sum(_text_char_count(value) for value in node)
    return 0


# A component's properties that are not drawn: an action's context goes back to the Host
# with the event, ``children`` names other components (a template's rows are counted
# through the template itself), and a list row's ``itemId`` identifies it.
_UNDRAWN_PROPERTIES = frozenset({"tapAction", "submitAction", "children", "itemId"})


def _bindings_in(node: Any, found: list[str]) -> None:
    if isinstance(node, dict):
        if isinstance(node.get("path"), str):
            found.append(node["path"])
            return
        for value in node.values():
            _bindings_in(value, found)
    elif isinstance(node, list):
        for value in node:
            _bindings_in(value, found)


def _template_lists(components: list[dict[str, Any]]) -> dict[str, str]:
    """Each component drawn once per row of a list, mapped to that list's pointer."""
    by_id = {component.get("id"): component for component in components}
    lists: dict[str, str] = {}
    pending: list[tuple[Any, str]] = []
    for component in components:
        children = component.get("children")
        if isinstance(children, dict) and isinstance(children.get("path"), str):
            pending.append((children.get("componentId"), children["path"]))
    while pending:
        component_id, pointer = pending.pop()
        if not isinstance(component_id, str) or component_id in lists:
            continue
        lists[component_id] = pointer
        children = (by_id.get(component_id) or {}).get("children")
        if isinstance(children, list):
            pending.extend((child, pointer) for child in children)
    return lists


def _shown_text_char_count(messages: Any) -> int:
    """Characters of data the card draws, never the rest of the Host's data.

    The compiler puts the Host's whole tool result into the data model, so counting the
    data model failed a card for fields it never showed (decided 2026-10-10).
    Each value a component binds counts once. A block a chart, table, metric group or
    timeline binds counts whole, since its rows are what it draws; a list built from a
    template counts, for each row, only the fields the row's components read. Text the
    markup writes itself was never in this budget: the source byte limit bounds it.
    """
    data_model = data_model_of(messages)
    components = components_of(messages)
    lists = _template_lists(components)
    pointers: set[str] = set()
    literal_chars = 0
    for component in components:
        # Answer-owned comparison snapshots are frozen arrays, not author-written prose.
        # They keep the same displayed-data budget as a bound table.
        if component.get("component") == "ComparisonTable_Default":
            literal_chars += sum(_text_char_count(component.get(name))
                                 for name in ("items", "columns")
                                 if isinstance(component.get(name), list))
        found: list[str] = []
        for name, value in component.items():
            if name not in _UNDRAWN_PROPERTIES:
                _bindings_in(value, found)
        list_pointer = lists.get(str(component.get("id")))
        rows = resolve_pointer(data_model, list_pointer) if list_pointer is not None else None
        for pointer in found:
            if pointer.startswith("/"):
                pointers.add(pointer)
            elif isinstance(rows, list):
                pointers.update(f"{list_pointer}/{index}/{pointer}" for index in range(len(rows)))

    def covered(pointer: str) -> bool:
        # A block bound whole and again through one of its parts counts once.
        parts = pointer.split("/")
        return any("/".join(parts[:end]) in pointers for end in range(2, len(parts)))

    total = literal_chars
    for pointer in pointers:
        if covered(pointer):
            continue
        value = resolve_pointer(data_model, pointer)
        if value is not MISSING:
            total += _text_char_count(value)
    return total


def _messages_of(bundle: Any) -> Any:
    if isinstance(bundle, dict):
        return bundle.get("messages")
    return None


def _layout_issues(bundle: Any) -> list[ValidationIssue]:
    """Reject a bundle that claims a fixed-page layout.

    The fixed-page layout engine was archived on 2026-09-18 with its grid and
    component-sizing algorithms unfinished, so nothing supported produces a layout
    block any more. A bundle that carries one was either hand-assembled or built by
    something outside this repository, and its plan cannot be re-verified here --
    which is exactly what the old gate existed to prevent. Rejecting is therefore
    the same decision the gate always made, with the engine gone.
    """

    payload = bundle.get("layout") if isinstance(bundle, dict) else None
    if payload is None:
        return []
    return [
        ValidationIssue(
            level="error",
            code="layout_engine_absent",
            message=(
                "A2UI bundle carries a layout block, but the fixed-page layout engine "
                "is archived and its plan cannot be verified."
            ),
            path=LAYOUT_PATH,
        )
    ]


def _scrollable_component_issues(
    bundle: Any, messages: Any, properties: dict[str, Any]
) -> list[ValidationIssue]:
    """The ``scrollable_component`` gate.

    A page whose format says ``allowsScrollableComponents = false`` may not carry
    a component that scrolls inside itself: on a fixed frame the hidden items are
    simply lost. Foundation catalog metadata declares which components scroll;
    everything without that capability is allowed.

    The flag is read from ``bundle.page_format`` - the same object the renderer
    reads - so the gate and the renderer cannot disagree about which world the
    page is in.

    ``paged_deck`` surfaces are out of scope, and deliberately so. A deck's pager
    *is* the surface's page-turning mechanism, the same act as turning a leaf of
    a printed book - it is not a carousel hiding items inside one fixed page.
    Decision D-10 already keeps ``kids_story`` out of the layout engine for the
    same reason; the gate follows that boundary instead of drawing a second one.
    """

    if properties.get("flowModel") == "paged_deck":
        return []
    page_format = bundle.get("page_format") if isinstance(bundle, dict) else None
    if not isinstance(page_format, dict) or page_format.get("allowsScrollableComponents") is not False:
        return []
    offenders = sorted(
        {
            str(component.get("component"))
            for component in components_of(messages)
            if component.get("component") in scrollable_component_names()
        }
    )
    if not offenders:
        return []
    return [
        ValidationIssue(
            level="error",
            code="scrollable_component",
            message=(
                f"Page format {page_format.get('preset')} does not allow scrollable components, "
                f"but the surface uses {', '.join(offenders)} "
                "(determined from Atlas catalog scrollability metadata)."
            ),
            path=COMPONENTS_PATH,
        )
    ]


def _surface_limits(
    messages: list[Any], budget: Mapping[str, int | None] | None
) -> tuple[str, Mapping[str, int | None]]:
    """The surface type and its presentation budget; an entry of None means no limit."""
    surface_type = str(renderer_hints_of(messages).get("surfaceType") or "")
    return surface_type, budget if budget is not None else SURFACE_BUDGETS.get(surface_type, DEFAULT_BUDGET)


def text_budget_issue(
    messages: list[Any], budget: Mapping[str, int | None] | None = None
) -> ValidationIssue | None:
    """The text-budget error ``validate_a2ui`` reports for these messages, or None.

    A data refresh checks only this budget, so it does not run the whole validation.
    """
    max_text_chars = _surface_limits(messages, budget)[1].get("maxTextChars")
    if max_text_chars is None:
        return None
    text_chars = _shown_text_char_count(messages)
    if text_chars <= max_text_chars:
        return None
    return ValidationIssue(
        level="error",
        code="text_budget_exceeded",
        message=f"The card shows {text_chars} characters of data, over the {max_text_chars} budget.",
        path="/a2ui/messages/0/createSurface/dataModel",
    )


def validate_a2ui(
    bundle: dict[str, Any],
    *,
    budget: Mapping[str, int | None] | None = None,
    host_components: Iterable[HostComponentDeclaration] | None = None,
) -> ValidationReport:
    """Validate one compiled A2UI bundle, with the request's declared Host components.

    The catalog cannot describe a ``host:`` node, so each declared one is swapped for a
    stand-in text component carrying its ``fallback_text`` before the checks below run. The
    graph, data shape and text budget then see a node in its place, the way a client without
    the renderer draws it. A ``host:`` name the request does not declare is left as it is, so
    the catalog pass still refuses it. The Host node's own ``accessibility`` and action
    ``context`` are checked here, because the catalog pass never sees them.
    """

    declared = declared_host_components(host_components)
    if not declared:
        return _validate_catalog_a2ui(bundle, budget=budget)
    stand_in, host_nodes = _with_host_stand_ins(bundle, declared)
    report = _validate_catalog_a2ui(stand_in, budget=budget)
    host_errors = _host_node_issues(host_nodes, declared, _data_model_of(bundle))
    if not host_errors:
        return report
    return report.model_copy(
        update={"status": "fail", "errors": [*report.errors, *host_errors]}
    )


_HOST_STAND_IN_COMPONENT = "LPText_Default"


def _components_path(index: int) -> str:
    return f"/a2ui/messages/0/createSurface/components/{index}"


def _with_host_stand_ins(
    bundle: dict[str, Any], declared: Mapping[str, HostComponentDeclaration]
) -> tuple[dict[str, Any], list[tuple[int, dict[str, Any]]]]:
    messages = _messages_of(bundle)
    if not isinstance(messages, list) or not messages or not isinstance(messages[0], dict):
        return bundle, []
    create = messages[0].get("createSurface")
    if not isinstance(create, dict):
        return bundle, []
    components = create.get("components")
    if not isinstance(components, list):
        return bundle, []
    host_nodes: list[tuple[int, dict[str, Any]]] = []
    replaced: list[Any] = []
    for index, component in enumerate(components):
        name = component.get("component") if isinstance(component, dict) else None
        declaration = declared.get(name) if isinstance(name, str) else None
        if declaration is None:
            replaced.append(component)
            continue
        host_nodes.append((index, component))
        stand_in = {
            "id": component.get("id"),
            "component": _HOST_STAND_IN_COMPONENT,
            "role": "body",
            "text": declaration.fallback_text,
        }
        # The catalog checks the Host node's accessibility object as it checks any component's.
        if "accessibility" in component:
            stand_in["accessibility"] = component["accessibility"]
        replaced.append(stand_in)
    if not host_nodes:
        return bundle, []
    first = {**messages[0], "createSurface": {**create, "components": replaced}}
    return {**bundle, "messages": [first, *messages[1:]]}, host_nodes


def _data_model_of(bundle: dict[str, Any]) -> Any:
    messages = _messages_of(bundle)
    if isinstance(messages, list) and messages and isinstance(messages[0], dict):
        create = messages[0].get("createSurface")
        if isinstance(create, dict):
            return create.get("dataModel")
    return None


def _host_node_issues(
    host_nodes: list[tuple[int, dict[str, Any]]],
    declared: Mapping[str, HostComponentDeclaration],
    data_model: Any,
) -> list[ValidationIssue]:
    """The checks ``compile_surface_ir`` runs on a Host node, run again on the bundle itself."""
    issues: list[ValidationIssue] = []
    for index, component in host_nodes:
        problem = host_component_problem(
            component,
            declared[component["component"]],
            data_model if isinstance(data_model, dict) else {},
        )
        if problem is not None:
            issues.append(
                ValidationIssue(
                    level="error",
                    code="invalid_component_props",
                    message=problem[1],
                    path=_components_path(index) + problem[0],
                )
            )
            continue
        checked: list[tuple[str, Any]] = []
        if "accessibility" in component:
            checked.append(("/accessibility", component["accessibility"]))
        actions = component.get("actions")
        if isinstance(actions, dict):
            for key, action in actions.items():
                event = action.get("event") if isinstance(action, dict) else None
                if isinstance(event, dict) and "context" in event:
                    checked.append((f"/actions/{key}/event/context", event["context"]))
        for suffix, value in checked:
            path = _components_path(index) + suffix
            if not named_functions_are_valid(value):
                issues.append(
                    ValidationIssue(
                        level="error",
                        code="host_component_function_error",
                        message="A Host component may only call catalog functions, with their declared arguments.",
                        path=path,
                    )
                )
            for pointer in _binding_paths(value):
                if not pointer.startswith("/") or resolve_pointer(data_model, pointer) is MISSING:
                    issues.append(
                        ValidationIssue(
                            level="error",
                            code="host_component_binding_error",
                            message=f"Host component binding {pointer!r} must be an absolute path present in the data model.",
                            path=path,
                        )
                    )
    return issues


def _binding_paths(value: Any) -> list[str]:
    if isinstance(value, list):
        return [path for item in value for path in _binding_paths(item)]
    if not isinstance(value, dict):
        return []
    found: list[str] = []
    # The Web renderer's rule (`messages.ts`): any object with a string `path` and no `call`.
    if isinstance(value.get("path"), str) and "call" not in value:
        found.append(value["path"])
    for key, item in value.items():
        if key != "path":
            found.extend(_binding_paths(item))
    return found


def _validate_catalog_a2ui(
    bundle: dict[str, Any], *, budget: Mapping[str, int | None] | None = None
) -> ValidationReport:
    """Double check plus governance gate for one compiled A2UI bundle.

    Pass 1 is the vendored A2UI v1.0 envelope schema with a permissive catalog,
    pass 2 is the same envelope with the generated LittlePress Atlas catalog
    installed in the ``catalog.json`` slot. Anything the JSON Schema layer cannot
    express (component graph, whole-block data shapes, presentation budgets)
    runs afterwards. ``budget`` (the ``SURFACE_BUDGETS`` shape) replaces the surface
    type's presentation budget: a Flow Report body is a ``chat_widget`` surface, because the
    web renderer's styles key on that type, but it is longer than a card.
    """

    errors: list[ValidationIssue] = []
    notes: list[ValidationIssue] = []

    catalog_id = bundle.get("catalog_id") if isinstance(bundle, dict) else None
    if not isinstance(catalog_id, str) or not catalog_id:
        errors.append(
            ValidationIssue(
                level="error",
                code="catalog_id_missing",
                message="A2UI bundle must declare the catalog id it was compiled against.",
                path="/a2ui/catalog_id",
            )
        )

    protocol = protocol_of(bundle)
    expected_protocol = {
        "version": A2UI_PROTOCOL_VERSION,
        "schema": "agent_to_renderer",
        "schema_commit": A2UI_SCHEMA_COMMIT,
        "media_type": A2UI_MEDIA_TYPE,
    }
    if protocol != expected_protocol:
        errors.append(
            ValidationIssue(
                level="error",
                code="protocol_pin_mismatch",
                message="A2UI bundle must declare the exact current schema pin; legacy releases require explicit migration.",
                path="/a2ui/protocol",
            )
        )

    manifest = release_manifest_of(bundle)
    if manifest.get("schema_version") != RELEASE_MANIFEST_SCHEMA:
        errors.append(
            ValidationIssue(
                level="error",
                code="release_manifest_missing",
                message="A2UI messages must travel with a versioned LittlePress release manifest.",
                path="/a2ui/release_manifest",
            )
        )

    messages = _messages_of(bundle)
    if not isinstance(messages, list) or not messages:
        errors.append(
            ValidationIssue(
                level="error",
                code="a2ui_messages_missing",
                message="A2UI bundle must carry a non-empty message list.",
                path="/a2ui/messages",
            )
        )
        return ValidationReport(status="fail", errors=errors, notes=notes)

    first = messages[0]
    if not isinstance(first, dict) or "createSurface" not in first:
        errors.append(
            ValidationIssue(
                level="error",
                code="create_surface_missing",
                message="The first A2UI message must be a createSurface.",
                path="/a2ui/messages/0",
            )
        )

    envelope_errors = [
        ValidationIssue(level="error", code="a2ui_envelope_error", message=error.message, path=error.path)
        for error in validate_envelope_messages(messages)
    ]
    errors.extend(envelope_errors)

    # A broken envelope makes the catalog pass useless noise: every component
    # would fail the 60-way oneOf for the same upstream reason.
    if not envelope_errors:
        errors.extend(
            ValidationIssue(level="error", code="catalog_schema_error", message=error.message, path=error.path)
            for error in validate_catalog_messages(messages)
        )

    for error in structural_errors(messages):
        errors.append(
            ValidationIssue(
                level="error",
                code="component_graph_error",
                message=error.message,
                path=error.path,
            )
        )

    for error in data_shape_errors(messages):
        errors.append(
            ValidationIssue(
                level="error",
                code="catalog_shape_error",
                message=error.message,
                path=error.path,
            )
        )

    surface_type, limits = _surface_limits(messages, budget)
    # Foundation layout containers carry engine geometry rather than editorial
    # content, so they do not spend the semantic component budget.
    component_count = sum(
        1 for component in components_of(messages) if not is_layout_container(component.get("component"))
    )
    max_components = limits.get("maxComponents")
    if max_components is not None and component_count > max_components:
        errors.append(
            ValidationIssue(
                level="error",
                code="component_budget_exceeded",
                message=(
                    f"Surface uses {component_count} components, over the {max_components} "
                    f"budget for {surface_type or 'this surface type'}."
                ),
                path="/a2ui/messages/0/createSurface/components",
            )
        )
    over_text_budget = text_budget_issue(messages, budget)
    if over_text_budget is not None:
        errors.append(over_text_budget)

    authoring = bundle.get("authoring") if isinstance(bundle, dict) else None
    authoring_notes = authoring.get("notes") if isinstance(authoring, dict) else None
    if isinstance(authoring_notes, list):
        # By-design records live here, never problems. A presentation-only attribute the
        # routed component cannot draw is dropped, and the chart still shows every bound
        # value; a whole-data component whose block arrived empty is not drawn at all; a
        # button whose action a later button already shows is removed. None may degrade anything: 9 of 27
        # acceptance runs became needs_human_review purely because of a dropped
        # `orientation`, and a feed that did not arrive today is ordinary in a daily
        # report. So all of them land in `notes`, which the status below and the publish
        # policy both ignore.
        notes.extend(
            ValidationIssue(
                level="info",
                code=_note_code(entry),
                message=_note_message(entry),
                path=COMPONENTS_PATH,
            )
            for entry in authoring_notes
        )

    errors.extend(_layout_issues(bundle))
    errors.extend(_scrollable_component_issues(bundle, messages, renderer_hints_of(messages)))

    # Nothing here warns any more (decided 2026-10-10): the flow-model and
    # sendDataModel warnings could only fire on a bundle the compiler did not write, and
    # a warning held a whole Widget or Report back. Notes record something correct, so a
    # report that carries only notes still passes.
    status: Literal["pass", "warning", "fail"] = "fail" if errors else "pass"
    return ValidationReport(status=status, errors=errors, notes=notes)


__all__ = [
    "COMPONENTS_PATH",
    "LAYOUT_PATH",
    "SURFACE_BUDGETS",
    "validate_a2ui",
]
