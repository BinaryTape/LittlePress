"""Where an item-relative binding path is legal, and what it must resolve to.

A binding path that starts with ``/`` is an absolute JSON Pointer into the data model
and can be checked on its own. A path that does not is *item-relative*: it names a
field below the row a list template is currently drawing, so it can only be checked
once the compiler knows which array that is. This module answers both questions for
one SurfaceIR:

* which components are drawn inside a list template -- an ``lp.stack``, ``lp.grid`` or
  ``lp.pager`` whose ``children`` is ``{componentId, path}`` -- and over which rows;
* for every item-relative path in such a component, whether the field is present in
  every one of those rows and whether its value is a type the property accepts.

Nesting follows the three renderers exactly: a static child inherits the row it is
drawn in and an inner template replaces it, so a relative path always belongs to the
nearest enclosing template. Only a component's own properties are walked; the paths
inside an action's ``context`` keep the checks the authoring compiler already runs
over the same rows. See ui-foundation/surface/README.md.
"""

from __future__ import annotations

from typing import Any, Iterator, TypeGuard

from jsonschema import Draft202012Validator

from littlepress_contracts.contracts import CatalogManifest, SurfaceIR


#: Component keys that are never component properties, so never binding carriers.
_COMMON_COMPONENT_PROPERTIES = frozenset(
    {"id", "component", "catalogId", "accessibility", "metadata"}
)
#: The one property that writes back. It keeps an absolute pointer this round: an
#: item-relative write path means per-row form state, which is a separate feature.
_WRITE_PROPERTY = "valuePath"
#: How deep the component graph is walked. Matches the renderers' own depth cap.
_MAX_DEPTH = 32
#: How many repeated components the walk will materialize before it stops checking.
#: Nested templates multiply, and the rows come from model-supplied data.
_MAX_EXPANSIONS = 20000

_MISSING = object()
#: Drawn inside a list template whose rows could not be listed here -- an empty array,
#: or a template nested under one. The component is not "outside a template", but there
#: is no row to resolve its paths against.
_NO_ROWS = "no-rows"


class BindingIssue:
    """One problem with one binding, in the structured shape the callers already use."""

    __slots__ = ("code", "path", "message")

    def __init__(self, code: str, path: str, message: str) -> None:
        self.code = code
        self.path = path
        self.message = message


def binding_issues(ir: SurfaceIR, catalog: CatalogManifest) -> list[BindingIssue]:
    """Every item-relative binding problem in this SurfaceIR, in component order."""
    return _Walker(ir, catalog).run()


def read_data_pointer(document: Any, pointer: str) -> Any:
    """Resolve an absolute pointer inside the data model, or return the missing marker.

    A local copy rather than the compiler's resolver: the catalog package is imported
    *by* the compiler, so it cannot import back.
    """
    if pointer == "":
        return document
    if not pointer.startswith("/"):
        return _MISSING
    current = document
    for raw in pointer[1:].split("/"):
        if "~" in raw:
            index = 0
            while index < len(raw):
                if raw[index] == "~" and (index + 1 >= len(raw) or raw[index + 1] not in "01"):
                    return _MISSING
                index += 2 if raw[index] == "~" else 1
        token = raw.replace("~1", "/").replace("~0", "~")
        if isinstance(current, dict):
            if token not in current:
                return _MISSING
            current = current[token]
        elif isinstance(current, list):
            if not token.isascii() or not token.isdigit():
                return _MISSING
            if token != "0" and token.startswith("0"):
                return _MISSING
            position = int(token)
            if position >= len(current):
                return _MISSING
            current = current[position]
        else:
            return _MISSING
    return current


def _quoted(value: str) -> str:
    """Single-quoted text, escaped the same way the TypeScript twin escapes it."""
    return "'" + value.replace("\\", "\\\\").replace("'", "\\'") + "'"


def _is_row(item: str | None) -> TypeGuard[str]:
    """A concrete row pointer, as opposed to "outside" or "inside but no rows"."""
    return isinstance(item, str) and item.startswith("/")


def _is_binding(value: Any) -> TypeGuard[dict[str, Any]]:
    """The exact shape all three renderers treat as a data binding."""
    return isinstance(value, dict) and set(value) == {"path"} and isinstance(value["path"], str)


def _is_template(children: Any) -> TypeGuard[dict[str, Any]]:
    return (
        isinstance(children, dict)
        and isinstance(children.get("componentId"), str)
        and isinstance(children.get("path"), str)
    )


def _relative_path_error(path: str) -> str | None:
    """Why this item-relative path cannot name a field, or None when it can."""
    if not path:
        return "it cannot be empty"
    segments = path.split("/")
    if any(not segment for segment in segments):
        return "it cannot contain an empty segment"
    if any(segment in {".", ".."} for segment in segments):
        return "it cannot walk up with '.' or '..'"
    return None


def _literal_branches(schema: Any) -> list[dict[str, Any]]:
    """The branches of a property schema that describe a plain value, not a binding.

    A binding branch is an object schema whose only property is ``path``; everything
    else declares what this property accepts as a literal, which is exactly what the
    value behind a binding has to be. A property that accepts nothing but a binding
    (an image source, a chart's values, a control's options) declares no value type,
    so the field is only checked for presence.
    """
    if not isinstance(schema, dict):
        return []
    branches = schema.get("anyOf") or schema.get("oneOf")
    candidates = branches if isinstance(branches, list) else [schema]
    literals: list[dict[str, Any]] = []
    for branch in candidates:
        if not isinstance(branch, dict) or "$ref" in branch:
            # A referenced FunctionCall is another dynamic carrier, not the literal
            # value behind an item-relative data binding.
            continue
        properties = branch.get("properties")
        if isinstance(properties, dict) and set(properties) == {"path"}:
            continue
        literals.append(branch)
    return literals


def _accepts_text(branches: list[dict[str, Any]]) -> bool:
    for branch in branches:
        declared = branch.get("type")
        names = [declared] if isinstance(declared, str) else declared or []
        if "string" in names:
            return True
    return False


def _is_finite_number(value: Any) -> bool:
    """A JSON number. ``True`` is an ``int`` in Python but is not a value to print."""
    return isinstance(value, (int, float)) and not isinstance(value, bool) and value == value and abs(value) != float("inf")


def accepted_type_names(branches: list[dict[str, Any]]) -> str:
    """The accepted types, worded identically in both language implementations."""
    names: list[str] = []
    for branch in branches:
        declared = branch.get("type")
        for name in [declared] if isinstance(declared, str) else declared or []:
            if isinstance(name, str) and name not in names:
                names.append(name)
        if declared is None and isinstance(branch.get("enum"), list) and "one of the listed values" not in names:
            names.append("one of the listed values")
    return ", ".join(names) if names else "no declared type"


def describe_value(value: Any) -> str:
    """One short rendering of a row value, identical in both implementations."""
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, str):
        shown = value if len(value) <= 40 else value[:40] + "..."
        return '"' + shown + '"'
    if isinstance(value, (int, float)):
        number = float(value)
        return str(int(number)) if number.is_integer() else str(value)
    if isinstance(value, list):
        return "an array"
    if isinstance(value, dict):
        return "an object"
    return "null"


class _Walker:
    def __init__(self, ir: SurfaceIR, catalog: CatalogManifest) -> None:
        self.ir = ir
        self.data_model = ir.data_model
        self.by_id: dict[str, dict[str, Any]] = {}
        self.index: dict[str, int] = {}
        for position, component in enumerate(ir.components):
            identifier = component.get("id")
            if isinstance(identifier, str) and identifier not in self.by_id:
                self.by_id[identifier] = component
                self.index[identifier] = position
        self.definitions = {component.name: component for component in catalog.components}
        #: component id -> the row pointers it is drawn over. ``None`` in the list means
        #: the component is also reachable outside every template.
        self.rows: dict[str, list[str | None]] = {}
        self.seen_rows: dict[str, set[str | None]] = {}
        self.expansions = 0
        self.exhausted = False

    # -- reachability ----------------------------------------------------------

    def collect(self, component_id: str, item: str | None, depth: int, ancestors: frozenset[str]) -> None:
        if depth > _MAX_DEPTH or component_id in ancestors:
            return
        component = self.by_id.get(component_id)
        if component is None:
            return
        drawn = self.seen_rows.setdefault(component_id, set())
        if item in drawn:
            # Already known to be drawn over this row; its subtree cannot produce a
            # context it has not produced already.
            return
        self.expansions += 1
        if self.expansions > _MAX_EXPANSIONS:
            self.exhausted = True
            return
        drawn.add(item)
        self.rows.setdefault(component_id, []).append(item)
        children = component.get("children")
        deeper = ancestors | {component_id}
        if isinstance(children, list):
            for child in children:
                if isinstance(child, str):
                    self.collect(child, item, depth + 1, deeper)
            return
        if not _is_template(children):
            return
        rows = self.template_rows(children["path"], item)
        for row in rows:
            self.collect(children["componentId"], row, depth + 1, deeper)
        if not rows:
            # The array is empty, or this template is itself nested under one whose rows
            # are unknown here. Its item is still inside a template.
            self.collect(children["componentId"], _NO_ROWS, depth + 1, deeper)

    def template_rows(self, path: str, item: str | None) -> list[str]:
        """The row pointers one template repeats over, as seen from this item."""
        base = self.absolute(path, item)
        if base is None:
            return []
        resolved = read_data_pointer(self.data_model, base)
        if not isinstance(resolved, list):
            return []
        return [f"{base}/{position}" for position in range(len(resolved))]

    @staticmethod
    def absolute(path: str, item: str | None) -> str | None:
        if path.startswith("/"):
            return path
        if not _is_row(item) or _relative_path_error(path) is not None:
            return None
        return f"{item}/{path}"

    # -- checks ----------------------------------------------------------------

    def run(self) -> list[BindingIssue]:
        if "root" in self.by_id:
            self.collect("root", None, 0, frozenset())
        issues: list[BindingIssue] = []
        for component in self.ir.components:
            issues.extend(self.component_issues(component))
        if self.exhausted and not issues:
            issues.append(
                BindingIssue(
                    "template_expansion_limit",
                    "/components",
                    f"This surface repeats more than {_MAX_EXPANSIONS} components, which is "
                    "more than the compiler checks row by row. Bind fewer rows, or nest "
                    "fewer list templates.",
                )
            )
        return issues

    def component_issues(self, component: dict[str, Any]) -> Iterator[BindingIssue]:
        identifier = component.get("id")
        name = component.get("component")
        if not isinstance(identifier, str) or not isinstance(name, str):
            return
        position = self.index.get(identifier, 0)
        rows = self.rows.get(identifier, [None])
        definition = self.definitions.get(name)
        properties = definition.props_schema.get("properties") if definition else None
        declared_required = definition.props_schema.get("required") if definition else None
        required = set(declared_required) if isinstance(declared_required, list) else set()
        for key, value in component.items():
            if key in _COMMON_COMPONENT_PROPERTIES or key == _WRITE_PROPERTY:
                continue
            is_child_template = key == "children" and _is_template(value)
            binding = {"path": value["path"]} if is_child_template else value
            if not _is_binding(binding):
                continue
            path = binding["path"]
            if path.startswith("/"):
                continue
            where = f"/components/{position}/children/path" if is_child_template else f"/components/{position}/{key}"
            reason = _relative_path_error(path)
            if reason is not None:
                yield BindingIssue(
                    "invalid_binding_path",
                    where,
                    f"Component {_quoted(name)} property {_quoted(key)} has the item-relative "
                    f"path {_quoted(path)}. An item-relative path names fields below the row: "
                    f"{reason}.",
                )
                continue
            if None in rows:
                yield BindingIssue(
                    "relative_binding_outside_template",
                    where,
                    f"Component {_quoted(name)} property {_quoted(key)} uses the item-relative "
                    f"path {_quoted(path)}, but this component is not drawn inside a list "
                    f"template. Write an absolute pointer such as '/data/{path}', or move it "
                    "into the item of an lp.stack, lp.grid or lp.pager whose children is "
                    "{componentId, path}.",
                )
                continue
            schema = properties.get(key) if isinstance(properties, dict) else None
            issue = self.row_issue(
                name, key, path, rows, where, schema, is_child_template, key in required
            )
            if issue is not None:
                yield issue

    def row_issue(
        self,
        name: str,
        key: str,
        path: str,
        rows: list[str | None],
        where: str,
        schema: Any,
        is_child_template: bool,
        required: bool,
    ) -> BindingIssue | None:
        """Resolve one item-relative path in every row the component is drawn over.

        A property the component contract marks required has to be there in every row:
        without it the component cannot be drawn for that row. An optional property is
        allowed to be missing from some rows -- that is what optional means, and all
        three renderers simply draw nothing -- but a path no row carries at all is a
        dead binding, which is a typo, not a choice.
        """
        branches = [] if is_child_template else _literal_branches(schema)
        validators = [Draft202012Validator(branch) for branch in branches]
        drawn = 0
        resolved = 0
        for item in rows:
            if not _is_row(item):
                continue
            drawn += 1
            base, _, ordinal = item.rpartition("/")
            row = int(ordinal) + 1 if ordinal.isdigit() else 1
            pointer = f"{item}/{path}"
            value = read_data_pointer(self.data_model, pointer)
            if (value is _MISSING or value is None) and not required:
                continue
            if value is _MISSING or value is None:
                return BindingIssue(
                    "missing_binding",
                    where,
                    f"Component {_quoted(name)} property {_quoted(key)} reads the item-relative "
                    f"path {_quoted(path)}, but row {row} of {_quoted(base or '<root>')} has no "
                    f"value at {_quoted(pointer)}. Every row of the bound array must carry it.",
                )
            resolved += 1
            if is_child_template and not isinstance(value, list):
                return BindingIssue(
                    "invalid_binding_value",
                    where,
                    f"Component {_quoted(name)} property {_quoted(key)} reads the item-relative "
                    f"path {_quoted(path)}, but row {row} of {_quoted(base or '<root>')} holds "
                    f"{describe_value(value)} at {_quoted(pointer)}; a list template repeats "
                    "over an array.",
                )
            if not validators or any(validator.is_valid(value) for validator in validators):
                continue
            # One coercion, and only one: all three renderers print a bound number in a
            # text slot, so rejecting it here would refuse a row that draws correctly.
            if _accepts_text(branches) and _is_finite_number(value):
                continue
            return BindingIssue(
                "invalid_binding_value",
                where,
                f"Component {_quoted(name)} property {_quoted(key)} reads the item-relative "
                f"path {_quoted(path)}, but row {row} of {_quoted(base or '<root>')} holds "
                f"{describe_value(value)}, which the property does not accept (it accepts "
                f"{accepted_type_names(branches)}).",
            )
        if drawn and not resolved:
            base = next(item for item in rows if _is_row(item)).rpartition("/")[0]
            return BindingIssue(
                "missing_binding",
                where,
                f"Component {_quoted(name)} property {_quoted(key)} reads the item-relative "
                f"path {_quoted(path)}, but no row of {_quoted(base or '<root>')} has a value "
                "there. Bind a field the rows carry, or leave the property out.",
            )
        return None


__all__ = ["BindingIssue", "binding_issues", "read_data_pointer"]
