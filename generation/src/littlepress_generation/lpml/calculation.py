"""Typed compilation and exact evaluation for the fixed local-calculation-v1 catalog."""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
from fractions import Fraction
import math
import re
from typing import Any, Collection, NamedTuple

from littlepress_foundation.catalog import (
    LOCAL_CALCULATION_CAPABILITY,
    calculation_functions_spec,
)
from littlepress_foundation.contracts import AuthoringNode

from .pointers import MISSING, read_source
from .surface import FoundationCompileError


_COMPUTE_NAME = re.compile(r"[A-Za-z][A-Za-z0-9_.-]{0,79}")
_INTEGER = re.compile(r"[+-]?[0-9]+")
MAX_INTEGER_SOURCE_LENGTH = 512
_REFERENCE = re.compile(r"\{@([A-Za-z][A-Za-z0-9_.-]{0,79})\}")
_BARE_BINDING = re.compile(r"\$(/[^ \t\r\n]*)")
_INPUT_TAGS = frozenset(
    {
        "ui-input",
        "ui-textarea",
        "ui-select",
        "ui-checkbox",
        "ui-radio-group",
        "ui-checkbox-group",
        "ui-slider",
    }
)


class CalculationRuntimeError(ValueError):
    """A typed calculation failed without returning a stale or substitute value."""

    def __init__(self, code: str, message: str, dependencies: Collection[str] = ()) -> None:
        super().__init__(message)
        self.code = code
        self.dependencies = frozenset(dependencies)


@dataclass(frozen=True, slots=True)
class CompiledCalculations:
    calls: dict[str, dict[str, Any]]
    result_types: dict[str, str]
    editable_paths: frozenset[str]

    def resolve(self, name: str, node: AuthoringNode) -> dict[str, Any]:
        call = self.calls.get(name)
        if call is None:
            raise _authoring_error(
                node,
                "unknown_calculation",
                f"Calculation reference {name!r} is not declared by a top-level ui-compute.",
            )
        return deepcopy(call)


@dataclass(frozen=True, slots=True)
class _Evaluated:
    value: Fraction | str
    dependencies: frozenset[str]


_SPEC = calculation_functions_spec()
_LITERAL_ARGUMENTS = _SPEC["literal_arguments"]
_LIMITS = _SPEC["limits"]
MAX_CALCULATION_NODES = int(_LIMITS["max_nodes"])
MAX_CALCULATION_DEPTH = int(_LIMITS["max_depth"])
MAX_CALCULATION_CALLS = int(_LIMITS["max_calls_per_evaluation"])
MAX_SAFE_INTEGER = int(_LIMITS["max_safe_integer"])
_FUNCTIONS = {entry["name"]: entry for entry in _SPEC["functions"]}
_CURRENCIES = frozenset(_SPEC["currencies"])


def compile_calculations(
    root: AuthoringNode,
    data: Any,
    capabilities: Collection[str],
) -> CompiledCalculations:
    """Compile top-level declarations to nested A2UI FunctionCall values.

    Declarations never become components. Every name is checked even when it is not used,
    which prevents an invalid hidden declaration from surviving a successful compile.
    """

    declarations: dict[str, AuthoringNode] = {}
    for node in root.children:
        if node.tag != "ui-compute":
            continue
        name = node.attributes.get("name", "").strip()
        if _COMPUTE_NAME.fullmatch(name) is None:
            raise _authoring_error(
                node, "invalid_calculation", "ui-compute name must be a stable identifier."
            )
        if name in declarations:
            raise _authoring_error(
                node, "duplicate_calculation", f"Calculation {name!r} is declared more than once."
            )
        declarations[name] = node
    requires_capability = requires_local_calculation_capability(root)
    if requires_capability and LOCAL_CALCULATION_CAPABILITY not in capabilities:
        raise FoundationCompileError(
            "unsupported_capability",
            "/render_target/capabilities",
            "Calculations and integer-profile inputs require render capability "
            f"{LOCAL_CALCULATION_CAPABILITY!r}.",
        )
    if not declarations:
        return CompiledCalculations({}, {}, _editable_paths(root))
    if len(declarations) > MAX_CALCULATION_NODES:
        raise FoundationCompileError(
            "calculation_budget",
            "/root",
            f"Widget calculations exceed the {MAX_CALCULATION_NODES}-node limit.",
        )

    compiled: dict[str, dict[str, Any]] = {}
    result_types: dict[str, str] = {}
    depths: dict[str, int] = {}
    visiting: list[str] = []
    editable = _editable_paths(root)

    def compile_named(name: str) -> tuple[dict[str, Any], str, int]:
        if name in compiled:
            return compiled[name], result_types[name], depths[name]
        if name in visiting:
            cycle = " -> ".join([*visiting[visiting.index(name) :], name])
            raise _authoring_error(
                declarations[name],
                "calculation_cycle",
                f"Calculation references contain a cycle: {cycle}.",
            )
        node = declarations.get(name)
        if node is None:
            owner = declarations[visiting[-1]] if visiting else root
            raise _authoring_error(
                owner,
                "unknown_calculation",
                f"Calculation reference {name!r} is not declared.",
            )
        function_name = node.attributes.get("function", "").strip()
        function = _FUNCTIONS.get(function_name)
        if function is None:
            raise _authoring_error(
                node,
                "unknown_function",
                f"Calculation function {function_name!r} is not supported.",
            )
        arguments: dict[str, str] = function["arguments"]
        expected_attributes = {"name", "function", *arguments}
        unexpected = sorted(set(node.attributes) - expected_attributes)
        missing = sorted(argument for argument in arguments if argument not in node.attributes)
        if unexpected or missing:
            details = []
            if missing:
                details.append("missing " + ", ".join(missing))
            if unexpected:
                details.append("unexpected " + ", ".join(unexpected))
            raise _authoring_error(
                node,
                "invalid_function_arguments",
                f"{function_name} arguments are invalid: {'; '.join(details)}.",
            )
        visiting.append(name)
        call_args: dict[str, Any] = {}
        child_depths: list[int] = []
        for argument, expected_type in arguments.items():
            value, actual_type, depth = _compile_operand(
                node,
                argument,
                node.attributes[argument],
                expected_type,
                data,
                editable,
                compile_named,
            )
            if not _compatible(actual_type, expected_type):
                raise _authoring_error(
                    node,
                    "calculation_type",
                    f"{function_name}.{argument} expects {expected_type}, not {actual_type}.",
                )
            call_args[argument] = value
            child_depths.append(depth)
        visiting.pop()
        depth = 1 + max(child_depths, default=0)
        if depth > MAX_CALCULATION_DEPTH:
            raise _authoring_error(
                node,
                "calculation_budget",
                f"Calculation {name!r} exceeds the nesting depth limit of {MAX_CALCULATION_DEPTH}.",
            )
        call = {"call": function_name, "args": call_args}
        compiled[name] = call
        result_types[name] = function["return_type"]
        depths[name] = depth
        if function_name == "divide":
            try:
                divisor = _evaluate(call_args["right"], data)
            except CalculationRuntimeError as exc:
                if not exc.dependencies or not exc.dependencies.issubset(editable):
                    raise _authoring_error(node, exc.code, str(exc)) from exc
            else:
                if divisor.value == 0 and (
                    not divisor.dependencies or not divisor.dependencies.issubset(editable)
                ):
                    raise _authoring_error(
                        node,
                        "division_by_zero",
                        "Calculation division by zero is not allowed.",
                    )
        try:
            evaluate_calculation_call(call, data)
        except CalculationRuntimeError as exc:
            # An editable field may intentionally start empty or otherwise invalid. The
            # renderer keeps that draft and reports its typed failure. Authoritative values
            # and technical constants must already form a valid calculation.
            if not exc.dependencies or not exc.dependencies.issubset(editable):
                raise _authoring_error(node, exc.code, str(exc)) from exc
        return call, result_types[name], depth

    for calculation_name in declarations:
        compile_named(calculation_name)
    return CompiledCalculations(compiled, result_types, editable)


def _compile_operand(
    node: AuthoringNode,
    argument: str,
    raw: str,
    expected_type: str,
    data: Any,
    editable: frozenset[str],
    compile_named: Any,
) -> tuple[Any, str, int]:
    token = raw.strip()
    bare_binding = _BARE_BINDING.fullmatch(token)
    if bare_binding is not None:
        token = "{$" + bare_binding.group(1) + "}"
    reference = _REFERENCE.fullmatch(token)
    if reference is not None:
        call, result_type, depth = compile_named(reference.group(1))
        return deepcopy(call), result_type, depth
    if "{@" in token:
        raise _authoring_error(
            node, "invalid_calculation_reference", "A {@name} reference must fill the attribute."
        )
    if token.startswith("{$"):
        if not token.endswith("}") or token.count("{$") != 1:
            raise _authoring_error(
                node, "invalid_binding", "A calculation binding must fill the attribute."
            )
        pointer = token[2:-1]
        if pointer == "/":
            pointer = ""
        try:
            value = read_source(data, pointer)
        except (FoundationCompileError, ValueError) as exc:
            raise _authoring_error(node, "invalid_binding", str(exc)) from exc
        if value is MISSING:
            raise FoundationCompileError(
                "missing_binding", pointer, "A calculation binding path is missing."
            )
        runtime_pointer = "/data" + pointer
        try:
            _validate_bound_value(
                value, expected_type, runtime_pointer, runtime_pointer in editable
            )
        except CalculationRuntimeError as exc:
            raise FoundationCompileError(exc.code, pointer, str(exc)) from exc
        return {"path": runtime_pointer}, _bound_type(expected_type), 0
    if expected_type in {"rational", "integer-source"}:
        try:
            value = parse_integer_source(token, ())
        except CalculationRuntimeError as exc:
            raise _authoring_error(
                node,
                exc.code,
                f"{node.attributes.get('function', 'function')}.{argument}: {exc}",
            ) from exc
        if not _literal_allowed(node.attributes["function"], argument, value):
            raise _authoring_error(
                node,
                "invalid_function_arguments",
                "Calculation operands must bind Host data or reference a calculation; "
                "only divide.right accepts the technical literals 100 and 10000.",
            )
        return value, "integer", 0
    if expected_type == "currency":
        if token not in _CURRENCIES:
            raise _authoring_error(
                node, "unsupported_currency", "formatMoney currently accepts only CNY."
            )
        raise _authoring_error(
            node, "invalid_function_arguments", "Calculation currency must bind Host data."
        )
    raise _authoring_error(node, "calculation_type", f"Unsupported operand type {expected_type!r}.")


def _literal_allowed(function: str, argument: str, value: Any) -> bool:
    return _is_safe_integer(value) and value in _LITERAL_ARGUMENTS.get(function, {}).get(
        argument, []
    )


def _compatible(actual: str, expected: str) -> bool:
    if expected == "rational":
        return actual in {"integer", "rational"}
    if expected == "integer-source":
        return actual in {"integer", "integer-source"}
    return actual == expected


def _bound_type(expected: str) -> str:
    return "integer-source" if expected == "integer-source" else expected


def _validate_bound_value(value: Any, expected: str, path: str, editable: bool) -> None:
    if expected == "rational":
        if not _is_safe_integer(value):
            raise FoundationCompileError(
                "calculation_type", path, "A rational calculation source must be a safe integer."
            )
        return
    if expected == "integer-source":
        if isinstance(value, str):
            if editable:
                return
            parse_integer_source(value, frozenset({path}))
            return
        if _is_safe_integer(value):
            return
        raise FoundationCompileError(
            "calculation_type",
            path,
            "parseInteger source must be an integer string or safe integer.",
        )
    if expected == "currency":
        if not isinstance(value, str):
            raise FoundationCompileError(
                "calculation_type", path, "formatMoney currency must be text."
            )
        if value not in _CURRENCIES:
            raise FoundationCompileError(
                "unsupported_currency", path, "formatMoney currently accepts only CNY."
            )
        return
    raise FoundationCompileError(
        "calculation_type", path, f"Unknown calculation type {expected!r}."
    )


def evaluate_calculation_call(call: dict[str, Any], data: Any) -> int | Fraction | str:
    """Evaluate one compiled call with exact rational arithmetic.

    This is a deterministic conformance helper for server validation and language twins;
    renderer failures remain typed runtime results rather than substitute values.
    """

    value = _evaluate(call, data).value
    if isinstance(value, Fraction) and value.denominator == 1:
        return value.numerator
    return value


def _evaluate(value: Any, data: Any) -> _Evaluated:
    if isinstance(value, bool):
        raise CalculationRuntimeError("calculation_type", "Booleans are not calculation numbers.")
    if isinstance(value, (int, float)):
        _require_safe_integer(value, dependencies=())
        return _Evaluated(Fraction(int(value)), frozenset())
    if isinstance(value, str):
        return _Evaluated(value, frozenset())
    if not isinstance(value, dict):
        raise CalculationRuntimeError(
            "calculation_type", "Calculation operands have invalid types."
        )
    if isinstance(value.get("path"), str) and set(value) == {"path"}:
        pointer = value["path"]
        if pointer != "/data" and not pointer.startswith("/data/"):
            raise CalculationRuntimeError("invalid_binding", "Calculation paths must read /data.")
        source = pointer[5:]
        resolved = read_source(data, source)
        if resolved is MISSING:
            raise CalculationRuntimeError(
                "missing_binding", "A calculation binding path is missing.", {pointer}
            )
        if isinstance(resolved, bool) or not isinstance(resolved, (str, int, float)):
            raise CalculationRuntimeError(
                "calculation_type", "A calculation binding has the wrong type.", {pointer}
            )
        if isinstance(resolved, (int, float)):
            _require_safe_integer(resolved, dependencies={pointer})
            return _Evaluated(Fraction(int(resolved)), frozenset({pointer}))
        return _Evaluated(resolved, frozenset({pointer}))
    name = value.get("call")
    args = value.get("args")
    function = _FUNCTIONS.get(name) if isinstance(name, str) else None
    if function is None or not isinstance(args, dict) or set(args) != set(function["arguments"]):
        raise CalculationRuntimeError(
            "unknown_function", "Calculation call is not in the fixed catalog."
        )
    evaluated: dict[str, _Evaluated] = {
        str(key): _evaluate(args[key], data) for key in function["arguments"]
    }
    dependencies = frozenset(
        dependency for result in evaluated.values() for dependency in result.dependencies
    )
    if name == "parseInteger":
        parsed_source: _Evaluated = evaluated["value"]
        parsed_value = parsed_source.value
        if isinstance(parsed_value, Fraction):
            if parsed_value.denominator != 1:
                raise CalculationRuntimeError(
                    "calculation_type",
                    "parseInteger requires an integer.",
                    parsed_source.dependencies,
                )
            _require_safe_integer(parsed_value.numerator, dependencies=parsed_source.dependencies)
            return _Evaluated(parsed_value, parsed_source.dependencies)
        assert isinstance(parsed_value, str)
        return _Evaluated(
            Fraction(parse_integer_source(parsed_value, parsed_source.dependencies)),
            parsed_source.dependencies,
        )
    if name == "formatMoney":
        minor = evaluated["minor"]
        minor_value = _rational(minor, "formatMoney.minor")
        currency = evaluated["currency"]
        if currency.value != "CNY":
            raise CalculationRuntimeError(
                "unsupported_currency",
                "formatMoney currently accepts only CNY.",
                currency.dependencies,
            )
        rounded = _round_half_away(minor_value)
        _require_safe_integer(rounded, dependencies=minor.dependencies)
        sign = "-" if rounded < 0 else ""
        absolute = abs(rounded)
        return _Evaluated(f"CNY {sign}{absolute // 100}.{absolute % 100:02d}", dependencies)
    if name == "roundMinor":
        operand = evaluated["value"]
        operand_value = _rational(operand, "roundMinor.value")
        rounded = _round_half_away(operand_value)
        _require_safe_integer(rounded, dependencies=operand.dependencies)
        return _Evaluated(Fraction(rounded), operand.dependencies)
    left = evaluated["left"]
    right = evaluated["right"]
    left_value = _rational(left, f"{name}.left")
    right_value = _rational(right, f"{name}.right")
    if name == "add":
        result = left_value + right_value
    elif name == "subtract":
        result = left_value - right_value
    elif name == "multiply":
        result = left_value * right_value
    else:
        if right_value == 0:
            raise CalculationRuntimeError(
                "division_by_zero",
                "Calculation division by zero is not allowed.",
                right.dependencies,
            )
        result = left_value / right_value
    _require_fraction_bounds(result, dependencies)
    return _Evaluated(result, dependencies)


def _rational(value: _Evaluated, label: str) -> Fraction:
    if not isinstance(value.value, Fraction):
        raise CalculationRuntimeError(
            "calculation_type", f"{label} must be a rational number.", value.dependencies
        )
    return value.value


def parse_integer_source(value: str, dependencies: Collection[str]) -> int:
    """Parse the shared integer-source grammar without normalizing an editable draft."""

    if len(value) > MAX_INTEGER_SOURCE_LENGTH or _INTEGER.fullmatch(value) is None:
        raise CalculationRuntimeError(
            "invalid_integer",
            "parseInteger requires 1-512 ASCII characters matching [+-]?[0-9]+, with no whitespace, fraction, or exponent.",
            dependencies,
        )
    parsed = int(value)
    _require_safe_integer(parsed, dependencies=dependencies)
    return parsed


def _round_half_away(value: Fraction) -> int:
    magnitude = abs(value)
    quotient, remainder = divmod(magnitude.numerator, magnitude.denominator)
    if remainder * 2 >= magnitude.denominator:
        quotient += 1
    return -quotient if value < 0 else quotient


def _require_safe_integer(value: Any, dependencies: Collection[str]) -> None:
    if not _is_safe_integer(value):
        raise CalculationRuntimeError(
            "calculation_overflow", "Calculation integer exceeds the safe range.", dependencies
        )


def _require_fraction_bounds(value: Fraction, dependencies: Collection[str]) -> None:
    if abs(value.numerator) > MAX_SAFE_INTEGER or value.denominator > MAX_SAFE_INTEGER:
        raise CalculationRuntimeError(
            "calculation_overflow", "Calculation rational exceeds the safe range.", dependencies
        )


def _is_safe_integer(value: Any) -> bool:
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and abs(value) <= MAX_SAFE_INTEGER
        and math.isfinite(value)
        and float(value).is_integer()
    )


def _editable_paths(root: AuthoringNode) -> frozenset[str]:
    found: set[str] = set()
    pending = list(root.children)
    while pending:
        node = pending.pop()
        if node.tag in _INPUT_TAGS:
            token = node.attributes.get("value", "").strip()
            if token.startswith("{$") and token.endswith("}"):
                pointer = token[2:-1]
                found.add("/data" + ("" if pointer == "/" else pointer))
        pending.extend(node.children)
    return frozenset(found)


def requires_local_calculation_capability(root: AuthoringNode) -> bool:
    """Whether this authoring tree uses calculation or integer-profile runtime behavior."""

    pending = [root]
    while pending:
        node = pending.pop()
        if node.tag == "ui-compute" or (
            node.tag in _INPUT_TAGS and node.attributes.get("validation") == "integer"
        ):
            return True
        pending.extend(node.children)
    return False


def calculation_binding_rules(components: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    """Projection refresh rules for every binding read by a compiled function call."""

    editable = {
        component["valuePath"]
        for component in components
        if isinstance(component.get("valuePath"), str)
    }
    rules: dict[str, list[dict[str, Any]]] = {}

    def visit(value: Any) -> None:
        if isinstance(value, list):
            for item in value:
                visit(item)
            return
        if not isinstance(value, dict):
            return
        name = value.get("call")
        args = value.get("args")
        function = _FUNCTIONS.get(name) if isinstance(name, str) else None
        if function is not None and isinstance(args, dict):
            for argument, expected in function["arguments"].items():
                operand = args.get(argument)
                if isinstance(operand, dict) and isinstance(operand.get("path"), str):
                    path = operand["path"]
                    rule: dict[str, Any]
                    if expected == "rational":
                        rule = {"types": ["number"], "safe_integer": True}
                    elif expected == "integer-source":
                        rule = {
                            "types": ["string", "number"],
                            "safe_integer": True,
                            "integer_string": path not in editable,
                        }
                    else:
                        rule = {"types": ["string"], "allowed": sorted(_CURRENCIES)}
                    if rule not in rules.setdefault(path, []):
                        rules[path].append(rule)
                visit(operand)
            return
        for child in value.values():
            visit(child)

    for component in components:
        visit(component)
    return rules


def count_calculation_calls(value: Any) -> int:
    if isinstance(value, dict):
        return (1 if isinstance(value.get("call"), str) else 0) + sum(
            count_calculation_calls(child) for child in value.values()
        )
    if isinstance(value, list):
        return sum(count_calculation_calls(child) for child in value)
    return 0


def calculation_reference(raw: str) -> str | None:
    match = _REFERENCE.fullmatch(raw.strip())
    return match.group(1) if match is not None else None


class CalculationIssue(NamedTuple):
    """The first calculation problem an imported SurfaceIR has, in report order."""

    code: str
    path: str
    message: str


# Component properties that may hold a calculation. A catalog function keeps its own
# schema rules elsewhere; only these two slots are calculation value slots.
_CALCULATION_VALUE_SLOTS = frozenset({("lp.text", "text"), ("lp.stat", "value")})


def _escape_token(token: str) -> str:
    return token.replace("~", "~0").replace("/", "~1")


def _check_imported_calculation(
    value: dict[str, Any],
    data: Any,
    editable: frozenset[str],
    path: str,
    depth: int = 1,
) -> tuple[str, int]:
    """Check the whole typed program before permitting unfinished editable values."""
    if depth > MAX_CALCULATION_DEPTH:
        raise FoundationCompileError(
            "calculation_budget",
            path,
            f"Calculation nesting may be at most {MAX_CALCULATION_DEPTH} calls deep.",
        )
    name = value.get("call")
    function = _FUNCTIONS.get(name) if isinstance(name, str) else None
    if not isinstance(name, str) or function is None:
        raise FoundationCompileError(
            "unknown_function", path, "Calculation call is not in the fixed catalog."
        )
    args = value.get("args")
    if (
        set(value) != {"call", "args"}
        or not isinstance(args, dict)
        or set(args) != set(function["arguments"])
    ):
        raise FoundationCompileError(
            "invalid_function_arguments",
            path,
            "Calculation arguments must match the fixed catalog.",
        )
    calls = 1
    for key, expected in function["arguments"].items():
        argument = args[key]
        argument_path = f"{path}/args/{_escape_token(key)}"
        if isinstance(argument, dict) and "call" in argument:
            actual, nested_calls = _check_imported_calculation(
                argument, data, editable, argument_path, depth + 1
            )
            calls += nested_calls
            if not _compatible(actual, expected):
                raise FoundationCompileError(
                    "calculation_type",
                    argument_path,
                    f"Expected {expected}, but the nested calculation returns {actual}.",
                )
        elif (
            isinstance(argument, dict)
            and set(argument) == {"path"}
            and isinstance(argument["path"], str)
        ):
            pointer = argument["path"]
            if pointer != "/data" and not pointer.startswith("/data/"):
                raise FoundationCompileError(
                    "invalid_binding", argument_path, "Calculation paths must read /data."
                )
            resolved = read_source(data, pointer[5:])
            if resolved is MISSING:
                raise FoundationCompileError(
                    "missing_binding", argument_path, "A calculation binding path is missing."
                )
            _validate_bound_value(resolved, expected, argument_path, pointer in editable)
        else:
            if not _literal_allowed(name, key, argument):
                raise FoundationCompileError(
                    "invalid_function_arguments",
                    argument_path,
                    "Calculation operands must bind Host data; only divide.right accepts "
                    "the technical literals 100 and 10000.",
                )
            _validate_bound_value(argument, expected, argument_path, False)
    if calls > MAX_CALCULATION_CALLS:
        raise FoundationCompileError(
            "calculation_budget", path, "Calculation call budget exceeded."
        )
    if name == "divide":
        try:
            evaluate_calculation_call(
                {"call": "divide", "args": {"left": 1, "right": args["right"]}}, data
            )
        except CalculationRuntimeError as exc:
            if not exc.dependencies or not exc.dependencies.issubset(editable):
                raise FoundationCompileError(exc.code, path, str(exc)) from exc
    return str(function["return_type"]), calls


def calculation_issue(
    components: list[dict[str, Any]],
    data_model: dict[str, Any],
    renderer_hints: dict[str, Any],
) -> CalculationIssue | None:
    """Check imported SurfaceIR calculations the same way TypeScript does.

    The authoring compiler already validates what it builds. This covers an IR that
    arrived some other way: placed calculations, nested argument types, ``/data``
    paths, the capability declaration and the per-evaluation budget. A catalog
    function such as ``formatDuration`` is not a calculation and keeps the catalog
    schema's own rules, but its argument slots may still carry one.
    """

    required = renderer_hints.get("requiredCapabilities")
    capabilities = (
        [item for item in required if isinstance(item, str)] if isinstance(required, list) else []
    )
    editable = frozenset(
        component["valuePath"]
        for component in components
        if isinstance(component.get("valuePath"), str)
    )
    # The evaluator reads pointers against the request data, so hand it the delivered
    # `/data` value rather than the whole data model.
    data = data_model.get("data")
    state = {"found": False, "calls": 0}

    def visit(value: Any, path: str, allowed_root: bool) -> CalculationIssue | None:
        if isinstance(value, list):
            for index, child in enumerate(value):
                issue = visit(child, f"{path}/{index}", False)
                if issue is not None:
                    return issue
            return None
        if not isinstance(value, dict):
            return None
        if "call" in value:
            name = value.get("call")
            if not isinstance(name, str) or name not in _FUNCTIONS:
                args = value.get("args")
                if isinstance(args, dict):
                    for key, child in args.items():
                        issue = visit(child, f"{path}/args/{_escape_token(str(key))}", True)
                        if issue is not None:
                            return issue
                return None
            if not allowed_root:
                return CalculationIssue(
                    "invalid_calculation_placement",
                    path,
                    "FunctionCall is only allowed in text or stat values and inside another function's args",
                )
            state["found"] = True
            try:
                _, calls = _check_imported_calculation(value, data, editable, path)
                state["calls"] += calls
            except (FoundationCompileError, CalculationRuntimeError) as exc:
                return CalculationIssue(exc.code, getattr(exc, "path", path), str(exc))
            try:
                evaluate_calculation_call(value, data)
            except CalculationRuntimeError as exc:
                # An editable draft may be empty or otherwise unfinished; the renderer
                # keeps it and reports the typed failure. Anything else must be valid.
                if exc.dependencies and exc.dependencies.issubset(editable):
                    return None
                # The evaluator reports the code, not which argument failed, so the path
                # names the call. TypeScript may point one level deeper into its args.
                return CalculationIssue(exc.code, path, str(exc))
            return None
        for key, child in value.items():
            issue = visit(child, f"{path}/{_escape_token(str(key))}", False)
            if issue is not None:
                return issue
        return None

    for index, component in enumerate(components):
        component_name = component.get("component")
        for key, value in component.items():
            allowed = (component_name, key) in _CALCULATION_VALUE_SLOTS
            issue = visit(value, f"/components/{index}/{_escape_token(str(key))}", allowed)
            if issue is not None:
                return issue

    uses_integer_profile = any(
        component.get("component") == "lp.input-field" and component.get("validation") == "integer"
        for component in components
    )
    if not state["found"] and not uses_integer_profile:
        return None
    if LOCAL_CALCULATION_CAPABILITY not in capabilities:
        return CalculationIssue(
            "missing_calculation_capability",
            "/renderer_hints/requiredCapabilities",
            "FunctionCall values and integer validation require "
            f"{LOCAL_CALCULATION_CAPABILITY}.",
        )
    if len(set(capabilities)) != len(capabilities):
        return CalculationIssue(
            "duplicate_capability",
            "/renderer_hints/requiredCapabilities",
            "requiredCapabilities must be unique",
        )
    if state["calls"] > MAX_CALCULATION_CALLS:
        return CalculationIssue(
            "calculation_budget",
            "/components",
            "Surface calculations may call at most "
            f"{MAX_CALCULATION_CALLS} functions per evaluation.",
        )
    return None


def _authoring_error(node: AuthoringNode, code: str, message: str) -> FoundationCompileError:
    return FoundationCompileError(code, f"/root/{node.tag}", message)


__all__ = [
    "CalculationIssue",
    "CalculationRuntimeError",
    "CompiledCalculations",
    "LOCAL_CALCULATION_CAPABILITY",
    "MAX_CALCULATION_CALLS",
    "MAX_INTEGER_SOURCE_LENGTH",
    "MAX_SAFE_INTEGER",
    "calculation_binding_rules",
    "calculation_issue",
    "calculation_reference",
    "compile_calculations",
    "count_calculation_calls",
    "evaluate_calculation_call",
    "parse_integer_source",
    "requires_local_calculation_capability",
]
