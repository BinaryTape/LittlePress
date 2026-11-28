"""Data-dependent rules for the base input controls and their containers."""

from __future__ import annotations

from math import isfinite
import re
from typing import Any


def _finite(value: float) -> bool:
    """Whether a JSON number is finite; an integer too large for a float (``10**401``) is not,
    and isfinite would raise on it."""
    try:
        return isfinite(value)
    except OverflowError:
        return False


_DATE_INPUT_BOUND = re.compile(r"([0-9]{4})-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])")
_TIME_INPUT_BOUND = re.compile(
    r"((?:[01][0-9]|2[0-3])):([0-5][0-9])(?::([0-5][0-9])(?:\.([0-9]{1,3}))?)?"
)
_INTEGER_BOUND = re.compile(r"[+-]?[0-9]+")
_MAX_INTEGER_SOURCE_LENGTH = 512
_MAX_SAFE_INTEGER = 9007199254740991


def valid_integer_bound(value: Any) -> int | None:
    if (
        not isinstance(value, str)
        or len(value) > _MAX_INTEGER_SOURCE_LENGTH
        or _INTEGER_BOUND.fullmatch(value) is None
    ):
        return None
    parsed = int(value)
    return parsed if abs(parsed) <= _MAX_SAFE_INTEGER else None


def normalize_input_bound(value: str, input_type: str) -> str | None:
    """Return a fixed-width date/time value suitable for ordering, else None."""
    if input_type == "time":
        match = _TIME_INPUT_BOUND.fullmatch(value)
        if match is None:
            return None
        hour, minute, second, fraction = match.groups()
        return f"{hour}:{minute}:{second or '00'}.{(fraction or '').ljust(3, '0')}"
    if input_type == "datetime-local":
        parts = value.split("T")
        if len(parts) != 2:
            return None
        date = normalize_input_bound(parts[0], "date")
        time = normalize_input_bound(parts[1], "time")
        return f"{date}T{time}" if date is not None and time is not None else None
    if input_type != "date":
        return None
    match = _DATE_INPUT_BOUND.fullmatch(value)
    if match is None or match[1] == "0000":
        return None
    year, month, day = (int(part) for part in match.groups())
    leap = year % 4 == 0 and (year % 100 != 0 or year % 400 == 0)
    days = (31, 29 if leap else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)
    return value if day <= days[month - 1] else None


def valid_input_bound(value: str, input_type: str) -> bool:
    return normalize_input_bound(value, input_type) is not None


def control_errors(components: list[dict[str, Any]], data: dict[str, Any]) -> list[tuple[str, str]]:
    """Validate values that JSON Schema cannot compare across bound properties."""
    errors: list[tuple[str, str]] = []
    by_id = {component["id"]: component for component in components}
    fields = {"lp.input-field", "lp.select", "lp.checkbox", "lp.choice-group", "lp.slider"}

    def resolve(pointer: Any) -> Any:
        if not isinstance(pointer, str) or not pointer.startswith("/data/") or re.search(r"~(?![01])", pointer):
            return None
        value: Any = data
        try:
            for part in pointer[1:].split("/"):
                key = part.replace("~1", "/").replace("~0", "~")
                if isinstance(value, list):
                    if not re.fullmatch(r"0|[1-9][0-9]*", key):
                        return None
                    value = value[int(key)]
                else:
                    value = value[key]
            return value
        except (KeyError, IndexError, ValueError, TypeError):
            return None

    for index, component in enumerate(components):
        kind = component["component"]
        path = f"/components/{index}"

        def fail(message: str) -> None:
            errors.append((path, message))

        value = resolve(component.get("valuePath")) if kind in fields else None
        if kind == "lp.input-field":
            if not isinstance(value, (str, int, float)) or isinstance(value, bool):
                fail("Input value must bind a string or number below /data/.")
            elif isinstance(value, (int, float)) and not _finite(value):
                fail("Input numbers must be finite.")
            if component.get("value") != {"path": component.get("valuePath")}:
                fail("Input value binding must match valuePath.")
            input_type = component.get("inputType", "text")
            if "rows" in component and input_type != "textarea":
                fail("Only a textarea can declare rows.")
            validation = component.get("validation", "none")
            has_bounds = any(key in component for key in ("min", "max", "step"))
            if validation == "integer":
                if input_type != "text":
                    fail("The integer validation profile requires text input.")
                parsed = {
                    key: valid_integer_bound(component[key])
                    for key in ("min", "max", "step")
                    if key in component
                }
                for key, bound in parsed.items():
                    if bound is None:
                        fail(f"Integer {key} must be a decimal safe integer written as text.")
                integer_step = parsed.get("step")
                if integer_step is not None and integer_step <= 0:
                    fail("Integer step must be greater than zero.")
                integer_minimum = parsed.get("min")
                integer_maximum = parsed.get("max")
                if (
                    integer_minimum is not None
                    and integer_maximum is not None
                    and integer_minimum > integer_maximum
                ):
                    fail("Integer minimum must not exceed maximum.")
            else:
                if "step" in component:
                    fail("Input step only applies to the integer validation profile.")
                if has_bounds and input_type not in {"date", "time", "datetime-local"}:
                    fail("Bounds apply only to date/time inputs or integer validation.")
                for key in ("min", "max"):
                    if key in component and not valid_input_bound(component[key], input_type):
                        fail(f"Input {key} must use the canonical {input_type} input format.")
                if "min" in component and "max" in component:
                    minimum = normalize_input_bound(component["min"], input_type)
                    maximum = normalize_input_bound(component["max"], input_type)
                    if minimum is not None and maximum is not None and minimum > maximum:
                        fail("Date/time minimum must not exceed maximum.")
        elif kind == "lp.checkbox":
            if not isinstance(value, bool):
                fail("Checkbox value must bind a boolean below /data/.")
        elif kind in {"lp.select", "lp.choice-group"}:
            binding = component.get("options", {})
            options = resolve(binding.get("path")) if isinstance(binding, dict) else None
            if not isinstance(options, list) or not 1 <= len(options) <= 50:
                fail("Options must bind an array of 1 to 50 entries.")
                continue
            allowed: set[str] = set()
            for option in options:
                if (not isinstance(option, dict) or not isinstance(option.get("value"), str)
                        or not option["value"].strip() or option["value"] in allowed
                        or not isinstance(option.get("label"), str) or not option["label"].strip()
                        or set(option) - {"value", "label", "disabled"}
                        or ("disabled" in option and not isinstance(option["disabled"], bool))):
                    fail("Options need unique nonempty string values and labels.")
                    break
                allowed.add(option["value"])
            if kind == "lp.choice-group" and component.get("multiple", False):
                if (not isinstance(value, list)
                        or not all(isinstance(item, str) and item in allowed for item in value)
                        or len(set(value)) != len(value)):
                    fail("Multiple choice requires a unique string array of available values.")
            elif not isinstance(value, str) or (value != "" and value not in allowed):
                fail("Selection must be empty or an available option value.")
        elif kind == "lp.slider":
            minimum, maximum, step = (component.get("min", 0), component.get("max", 100), component.get("step", 1))
            if (not isinstance(minimum, (int, float)) or isinstance(minimum, bool)
                    or not isinstance(maximum, (int, float)) or isinstance(maximum, bool)
                    or not isinstance(step, (int, float)) or isinstance(step, bool)
                    or not all(_finite(item) for item in (minimum, maximum, step))):
                fail("Slider min, max, and step must be finite numbers.")
            elif minimum >= maximum or step <= 0:
                fail("Slider requires min < max and step > 0.")
            elif not isinstance(value, (int, float)) or isinstance(value, bool) or not _finite(value):
                fail("Slider value must bind a finite number.")
            else:
                tick = (value - minimum) / step
                if not minimum <= value <= maximum or abs(tick - round(tick)) > 1e-9:
                    fail("Slider value must be in range and on a step.")
        elif kind == "lp.tabs":
            children, labels = component.get("children", []), component.get("labels", [])
            if len(children) != len(labels) or not 1 <= len(children) <= 12:
                fail("Tabs require matching children and labels, between 1 and 12.")
            if not 0 <= component.get("initialIndex", 0) < len(children):
                fail("Tab initialIndex is out of range.")
            if any(child not in by_id for child in children):
                fail("Every tab must reference an existing child.")
        elif kind == "lp.form":
            ids: set[str] = set()
            paths: set[str] = set()
            visited: set[str] = set()

            def visit(child_id: str) -> None:
                if child_id in visited:
                    return
                visited.add(child_id)
                child = by_id.get(child_id)
                if child is None:
                    fail("Form references a missing child.")
                    return
                if child["component"] == "lp.form":
                    fail("Forms cannot be nested.")
                if child["component"] in fields:
                    field_id, field_path = child.get("fieldId"), child.get("valuePath")
                    if field_id in ids or field_path in paths:
                        fail("Field IDs and value paths must be unique in a form.")
                    if isinstance(field_id, str):
                        ids.add(field_id)
                    if isinstance(field_path, str):
                        paths.add(field_path)
                children = child.get("children", [])
                if isinstance(children, list):
                    for nested_id in children:
                        visit(nested_id)

            for child_id in component.get("children", []):
                visit(child_id)
    return errors
