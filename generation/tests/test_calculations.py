from __future__ import annotations

from fractions import Fraction
import json
from pathlib import Path
from typing import Any

import pytest

from littlepress_foundation.catalog import (
    LOCAL_CALCULATION_CAPABILITY,
    base_catalog_manifest,
    calculation_functions_spec,
)
from littlepress_foundation.contracts import (
    ArtifactSource,
    AuthoringDocument,
    GenerateRequest,
    HostActions,
)
from littlepress_generation.lpml import (
    AuthoringCompileError,
    CalculationRuntimeError,
    FoundationCompileError,
    WidgetLpmlFrontend,
    compile_surface_ir,
    compile_widget_components,
    evaluate_calculation_call,
    project_widget_data,
    refresh_widget_data,
)
from lpml_test_helpers import compile_authoring_document


FOUNDATION_ROOT = Path(__file__).resolve().parents[2] / "ui-foundation/surface"
QUOTE_ROOT = Path(__file__).resolve().parent / "fixtures/lpml"


def _quote_request() -> GenerateRequest:
    return GenerateRequest.model_validate_json(
        (QUOTE_ROOT / "requests/interactive-quote.json").read_text(encoding="utf-8")
    )


def _quote_document() -> AuthoringDocument:
    return WidgetLpmlFrontend().parse(
        (QUOTE_ROOT / "model-output/interactive-quote.lpml").read_text(encoding="utf-8")
    )


def _compile(
    source: str,
    data: object,
    capabilities: tuple[str, ...] = (LOCAL_CALCULATION_CAPABILITY,),
) -> list[dict[str, Any]]:
    return compile_widget_components(
        WidgetLpmlFrontend().parse(source),
        data=data,
        actions=HostActions(allowed=[], required=[]),
        icon_names=frozenset(),
        capabilities=capabilities,
    )


def test_canonical_calculation_catalog_matches_the_packaged_public_copy() -> None:
    canonical = json.loads(
        (FOUNDATION_ROOT / "contracts/catalog/calculation-functions.json").read_text(
            encoding="utf-8"
        )
    )
    assert calculation_functions_spec() == canonical
    assert canonical["capability"] == LOCAL_CALCULATION_CAPABILITY
    assert [function["name"] for function in canonical["functions"]] == [
        "parseInteger",
        "add",
        "subtract",
        "multiply",
        "divide",
        "roundMinor",
        "formatMoney",
    ]
    assert canonical["limits"] == {
        "max_nodes": 64,
        "max_depth": 8,
        "max_calls_per_evaluation": 1024,
        "max_safe_integer": 9007199254740991,
    }


def test_exact_function_semantics_cover_money_rounding_and_formatting() -> None:
    def call(name: str, **args: object) -> dict[str, object]:
        return {"call": name, "args": args}

    assert evaluate_calculation_call(
        call("multiply", left={"path": "/data/value"}, right=2), {"value": 2.0}
    ) == Fraction(4)
    parsed = evaluate_calculation_call(
        call("parseInteger", value={"path": "/data/value"}), {"value": "+00020"}
    )
    assert parsed == 20 and isinstance(parsed, int)
    assert evaluate_calculation_call(call("parseInteger", value="-000"), {}) == 0
    assert evaluate_calculation_call(call("add", left=2, right=3), {}) == 5
    assert evaluate_calculation_call(call("subtract", left=2, right=3), {}) == -1
    assert evaluate_calculation_call(call("multiply", left=29, right=20), {}) == 580
    assert evaluate_calculation_call(call("divide", left=1, right=2), {}) == Fraction(1, 2)
    assert (
        evaluate_calculation_call(call("roundMinor", value=call("divide", left=1, right=2)), {})
        == 1
    )
    assert (
        evaluate_calculation_call(call("roundMinor", value=call("divide", left=-1, right=2)), {})
        == -1
    )
    assert (
        evaluate_calculation_call(call("formatMoney", minor=52200, currency="CNY"), {})
        == "CNY 522.00"
    )

    with pytest.raises(CalculationRuntimeError) as caught:
        evaluate_calculation_call(
            call(
                "divide",
                left={"path": "/data/numerator"},
                right={"path": "/data/denominator"},
            ),
            {"numerator": 1, "denominator": 0},
        )
    assert caught.value.code == "division_by_zero"
    assert caught.value.dependencies == frozenset({"/data/denominator"})
    for invalid in ["", "+", "-", " 20 ", "1.0", "1e2", "１２", "0" * 513]:
        with pytest.raises(CalculationRuntimeError) as caught:
            evaluate_calculation_call(call("parseInteger", value=invalid), {})
        assert caught.value.code == "invalid_integer"
    with pytest.raises(CalculationRuntimeError) as caught:
        evaluate_calculation_call(call("parseInteger", value="9007199254740992"), {})
    assert caught.value.code == "calculation_overflow"
    with pytest.raises(CalculationRuntimeError) as caught:
        evaluate_calculation_call(call("multiply", left=9007199254740991, right=2), {})
    assert caught.value.code == "calculation_overflow"


def test_lpml_integer_literals_use_the_runtime_integer_source_grammar() -> None:
    components = _compile(
        '<ui-surface><ui-compute name="x" function="divide" '
        'left="{$/amount}" right="+00100"/><ui-stat value="{@x}" label="Value"/></ui-surface>',
        {"amount": 200},
    )
    call = components[-1]["value"]
    assert call["args"] == {"left": {"path": "/data/amount"}, "right": 100}

    with pytest.raises(FoundationCompileError) as caught:
        _compile(
            '<ui-surface><ui-compute name="x" function="add" '
            'left="1e2" right="1"/><ui-stat value="{@x}" label="Value"/></ui-surface>',
            {},
        )
    assert caught.value.code == "invalid_integer"


def test_shared_quote_fixture_compiles_named_calls_without_visible_compute_components() -> None:
    request = _quote_request()
    document = _quote_document()
    ir = compile_authoring_document(document, request)
    assert ir.model_dump(mode="json") == json.loads(
        (QUOTE_ROOT / "expected/interactive-quote.surface-ir.json").read_text(encoding="utf-8")
    )
    artifact = compile_surface_ir(
        ir,
        request_id=request.request_id,
        run_id=f"run.{request.request_id}",
        artifact_id=f"artifact.{request.request_id}.0",
        source=ArtifactSource(id="littlepress.generation-lite", version="0.1"),
        catalog=base_catalog_manifest(),
    )
    assert artifact.model_dump(mode="json") == json.loads(
        (FOUNDATION_ROOT / "contracts/fixtures/renderer/interactive-quote.json").read_text(
            encoding="utf-8"
        )
    )

    assert ir.renderer_hints["requiredCapabilities"] == [LOCAL_CALCULATION_CAPABILITY]
    assert len(ir.components) == 11
    assert all("compute" not in component["id"] for component in ir.components)
    assert ir.components[1]["id"] == "title_01"
    unit_price = next(component for component in ir.components if component.get("id") == "text_04")
    assert unit_price["text"] == {
        "call": "formatMoney",
        "args": {
            "minor": {"path": "/data/v0"},
            "currency": {"path": "/data/v1"},
        },
    }
    quantity = next(
        component for component in ir.components if component.get("fieldId") == "quantity"
    )
    assert {
        key: quantity[key] for key in ("inputType", "validation", "min", "max", "step", "required")
    } == {
        "inputType": "text",
        "validation": "integer",
        "min": "1",
        "max": "9999",
        "step": "1",
        "required": True,
    }
    discount = next(
        component for component in ir.components if component.get("fieldId") == "discount"
    )
    assert discount["required"] is True
    total = [component for component in ir.components if component["component"] == "lp.stat"][-1]
    assert total["value"]["call"] == "formatMoney"
    assert total["value"]["args"]["minor"]["call"] == "roundMinor"


def test_projection_rewrites_and_refresh_validates_every_calculation_read() -> None:
    request = _quote_request()
    components = compile_widget_components(
        _quote_document(),
        data=request.data,
        actions=request.actions,
        icon_names=frozenset(),
        capabilities=request.render_target.capabilities,
    )
    projection = project_widget_data(request.data, components, request.actions)
    plan = json.loads(json.dumps(projection.plan))
    refreshed = refresh_widget_data(
        {
            **request.data,
            "quote": {"unit_price_minor": 3000, "currency": "CNY"},
            "form": {"quantity": "", "discount_bps": "9000"},
        },
        plan,
    )
    assert 3000 in refreshed.values()
    assert "CNY" in refreshed.values()
    assert "" in refreshed.values()  # Editable invalid text remains a renderer concern.

    with pytest.raises(FoundationCompileError) as caught:
        refresh_widget_data(
            {**request.data, "quote": {"unit_price_minor": "3000", "currency": "CNY"}},
            plan,
        )
    assert (caught.value.code, caught.value.path) == (
        "invalid_binding_type",
        "/quote/unit_price_minor",
    )
    with pytest.raises(FoundationCompileError) as caught:
        refresh_widget_data(
            {**request.data, "quote": {"unit_price_minor": 3000, "currency": "USD"}},
            plan,
        )
    assert (caught.value.code, caught.value.path) == ("unsupported_currency", "/quote/currency")
    for invalid in [1.5, True, {}, []]:
        with pytest.raises(FoundationCompileError) as caught:
            refresh_widget_data(
                {**request.data, "form": {"quantity": invalid, "discount_bps": "9000"}},
                plan,
            )
        assert caught.value.path == "/form/quantity"


def test_projection_uses_the_runtime_integer_source_grammar_for_authoritative_text() -> None:
    source = (
        '<ui-surface><ui-compute name="q" function="parseInteger" value="{$/q}"/>'
        '<ui-stat value="{@q}" label="Quantity"/></ui-surface>'
    )
    document = WidgetLpmlFrontend().parse(source)
    components = compile_widget_components(
        document,
        data={"q": "+00020"},
        actions=HostActions(allowed=[], required=[]),
        icon_names=frozenset(),
        capabilities=[LOCAL_CALCULATION_CAPABILITY],
    )
    projection = project_widget_data(
        {"q": "+00020"}, components, HostActions(allowed=[], required=[])
    )
    assert refresh_widget_data({"q": "-000"}, projection.plan)
    for value, code in [
        (" 20", "invalid_integer"),
        ("1.0", "invalid_integer"),
        ("1e2", "invalid_integer"),
        ("0" * 513, "invalid_integer"),
        ("9007199254740992", "calculation_overflow"),
        ("-9007199254740992", "calculation_overflow"),
        ({}, "invalid_binding_type"),
    ]:
        with pytest.raises(FoundationCompileError) as caught:
            refresh_widget_data({"q": value}, projection.plan)
        assert (caught.value.code, caught.value.path) == (code, "/q")


def test_invalid_editable_initial_integer_is_allowed_but_non_input_source_is_not() -> None:
    editable = (
        '<ui-surface><ui-compute name="q" function="parseInteger" value="{$/q}"/>'
        '<ui-input field-id="q" value="{$/q}" label="Quantity" input="text" '
        'validation="integer" min="1" max="9" step="1"/>'
        '<ui-stat value="{@q}" label="Quantity"/></ui-surface>'
    )
    assert _compile(editable, {"q": ""})

    authoritative = (
        '<ui-surface><ui-compute name="q" function="parseInteger" value="{$/q}"/>'
        '<ui-stat value="{@q}" label="Quantity"/></ui-surface>'
    )
    with pytest.raises(FoundationCompileError) as caught:
        _compile(authoritative, {"q": ""})
    assert caught.value.code == "invalid_integer"


@pytest.mark.parametrize("draft", ["10", "", "1.5"])
def test_bare_calculation_bindings_match_braced_bindings_for_editable_drafts(
    draft: str,
) -> None:
    braced = (
        "<ui-surface>"
        '<ui-compute name="quantity" function="parseInteger" value="{$/form/quantity}"/>'
        '<ui-compute name="subtotal" function="multiply" '
        'left="{$/quote/unit_price_minor}" right="{@quantity}"/>'
        '<ui-compute name="total" function="roundMinor" value="{@subtotal}"/>'
        '<ui-input field-id="quantity" value="{$/form/quantity}" label="Quantity" '
        'input="text" validation="integer"/>'
        '<ui-stat value="{@total}" label="Total"/>'
        "</ui-surface>"
    )
    bare = braced.replace("{$/form/quantity}", "$/form/quantity").replace(
        "{$/quote/unit_price_minor}", "$/quote/unit_price_minor"
    )
    data = {
        "form": {"quantity": draft},
        "quote": {"unit_price_minor": 2900},
    }

    assert _compile(bare, data) == _compile(braced, data)


@pytest.mark.parametrize(
    ("body", "code"),
    [
        (
            '<ui-compute name="x" function="add" left="1" right="2"/><ui-text value="{@x}"/>',
            "unsupported_capability",
        ),
        (
            '<ui-compute name="x" function="mystery" value="1"/><ui-text value="{@x}"/>',
            "unknown_function",
        ),
        (
            '<ui-compute name="x" function="add" left="1"/><ui-text value="{@x}"/>',
            "invalid_function_arguments",
        ),
        (
            '<ui-compute name="x" function="add" left="{@missing}" right="1"/><ui-text value="{@x}"/>',
            "unknown_calculation",
        ),
        (
            '<ui-compute name="a" function="add" left="{@b}" right="1"/>'
            '<ui-compute name="b" function="add" left="{@a}" right="1"/>'
            '<ui-text value="{@a}"/>',
            "calculation_cycle",
        ),
    ],
)
def test_calculation_program_rejects_capability_function_argument_and_reference_errors(
    body: str, code: str
) -> None:
    capabilities = () if code == "unsupported_capability" else (LOCAL_CALCULATION_CAPABILITY,)
    with pytest.raises(FoundationCompileError) as caught:
        _compile(f"<ui-surface>{body}</ui-surface>", {}, capabilities)
    expected_path = (
        "/render_target/capabilities" if code == "unsupported_capability" else "/root/ui-compute"
    )
    assert (caught.value.code, caught.value.path) == (code, expected_path)


@pytest.mark.parametrize("name", ["_subtotal", "1subtotal", "a" * 81])
def test_calculation_names_start_with_ascii_letter_and_stop_at_80_characters(
    name: str,
) -> None:
    with pytest.raises(FoundationCompileError) as caught:
        _compile(
            f'<ui-surface><ui-compute name="{name}" function="add" left="1" right="2"/>'
            '<ui-text value="ok"/></ui-surface>',
            {},
        )
    assert (caught.value.code, caught.value.path) == (
        "invalid_calculation",
        "/root/ui-compute",
    )


def test_calculation_budgets_reject_nodes_depth_and_expanded_calls() -> None:
    too_many_nodes = "".join(
        f'<ui-compute name="n{index}" function="add" left="{{$/one}}" right="{{$/one}}"/>'
        for index in range(65)
    )
    with pytest.raises(FoundationCompileError) as caught:
        _compile(f'<ui-surface>{too_many_nodes}<ui-text value="{{@n0}}"/></ui-surface>', {"one": 1})
    assert caught.value.code == "calculation_budget"

    chain = '<ui-compute name="n0" function="add" left="{$/one}" right="{$/one}"/>'
    for index in range(1, 9):
        chain += (
            f'<ui-compute name="n{index}" function="add" '
            f'left="{{@n{index - 1}}}" right="{{$/one}}"/>'
        )
    with pytest.raises(FoundationCompileError) as caught:
        _compile(f'<ui-surface>{chain}<ui-text value="{{@n8}}"/></ui-surface>', {"one": 1})
    assert caught.value.code == "calculation_budget"

    tree = '<ui-compute name="n0" function="add" left="{$/one}" right="{$/one}"/>'
    for index in range(1, 8):
        tree += (
            f'<ui-compute name="n{index}" function="add" '
            f'left="{{@n{index - 1}}}" right="{{@n{index - 1}}}"/>'
        )
    uses = '<ui-text value="{@n7}"/>' * 5
    with pytest.raises(AuthoringCompileError) as authoring_error:
        _compile(f"<ui-surface>{tree}{uses}</ui-surface>", {"one": 1})
    assert authoring_error.value.code == "calculation_budget"


def test_non_input_sources_and_static_arithmetic_are_checked_before_delivery() -> None:
    with pytest.raises(FoundationCompileError) as caught:
        _compile(
            '<ui-surface><ui-compute name="x" function="multiply" left="{$/price}" right="2"/>'
            '<ui-stat value="{@x}" label="Price"/></ui-surface>',
            {"price": 2.5},
        )
    assert caught.value.code == "calculation_type"
    with pytest.raises(FoundationCompileError) as caught:
        _compile(
            '<ui-surface><ui-compute name="x" function="divide" left="{$/one}" right="{$/zero}"/>'
            '<ui-stat value="{@x}" label="Price"/></ui-surface>',
            {"one": 1, "zero": 0},
        )
    assert caught.value.code == "division_by_zero"
    with pytest.raises(FoundationCompileError) as caught:
        _compile(
            '<ui-surface><ui-input label="Quantity" value="{$/quantity}" '
            'validation="integer"/><ui-compute name="parsed" function="parseInteger" '
            'value="{$/quantity}"/><ui-compute name="x" function="divide" '
            'left="{@parsed}" right="{$/divisor}"/>'
            '<ui-stat value="{@x}" label="Price"/></ui-surface>',
            {"quantity": "", "divisor": 0},
        )
    assert caught.value.code == "division_by_zero"


def test_calculation_references_are_restricted_to_supported_value_slots() -> None:
    source = (
        '<ui-surface><ui-compute name="x" function="add" left="{$/one}" right="{$/two}"/>'
        '<ui-title value="{@x}"/></ui-surface>'
    )
    with pytest.raises(AuthoringCompileError) as caught:
        _compile(source, {"one": 1, "two": 2})
    assert getattr(caught.value, "code", None) == "invalid_calculation_reference"


def test_integer_profile_without_compute_still_requires_and_declares_capability() -> None:
    source = (
        '<ui-surface><ui-input field-id="q" value="{$/form/quantity}" label="Quantity" '
        'input="text" validation="integer" min="1" max="9999" step="1"/>'
        "</ui-surface>"
    )
    request = _quote_request()
    without_capability = request.model_copy(
        update={"render_target": request.render_target.model_copy(update={"capabilities": []})}
    )
    document = WidgetLpmlFrontend().parse(source)

    with pytest.raises(FoundationCompileError) as caught:
        compile_authoring_document(document, without_capability)
    assert (caught.value.code, caught.value.path) == (
        "unsupported_capability",
        "/render_target/capabilities",
    )

    ir = compile_authoring_document(document, request)
    assert ir.renderer_hints["requiredCapabilities"] == [LOCAL_CALCULATION_CAPABILITY]
    assert all(component["component"] != "lp.stat" for component in ir.components)

    for legacy in [
        '<ui-surface><ui-input field-id="text" value="{$/value}" label="Text"/></ui-surface>',
        '<ui-surface><ui-input field-id="number" value="{$/value}" label="Number" '
        'input="number"/></ui-surface>',
        '<ui-surface><ui-input field-id="date" value="{$/value}" label="Date" '
        'input="date" min="2026-01-01" max="2026-12-31"/></ui-surface>',
    ]:
        assert _compile(legacy, {"value": "2026-04-01"}, capabilities=())


def test_integer_profile_owns_string_bounds_without_changing_date_or_number_inputs() -> None:
    component = _compile(
        '<ui-surface><ui-input field-id="q" value="{$/q}" label="Quantity" input="text" '
        'validation="integer" min="1" max="9999" step="1"/></ui-surface>',
        {"q": "partial"},
    )[1]
    assert (component["min"], component["max"], component["step"]) == ("1", "9999", "1")

    with pytest.raises(AuthoringCompileError):
        _compile(
            '<ui-surface><ui-input field-id="q" value="{$/q}" label="Quantity" '
            'input="number" validation="integer" min="1"/></ui-surface>',
            {"q": "1"},
        )
    date = _compile(
        '<ui-surface><ui-input field-id="d" value="{$/d}" label="Date" '
        'input="date" min="2026-01-01" max="2026-12-31"/></ui-surface>',
        {"d": "2026-04-01"},
    )[1]
    assert date["validation"] == "iso-date"
    with pytest.raises(AuthoringCompileError):
        _compile(
            '<ui-surface><ui-input field-id="n" value="{$/n}" label="Number" '
            'input="number" min="1"/></ui-surface>',
            {"n": 2},
        )


def _imported_ir(
    text: Any,
    *,
    hints: dict[str, Any] | None = None,
    extra_components: list[dict[str, Any]] | None = None,
) -> Any:
    """A SurfaceIR that did not come from this compiler's authoring path."""

    from littlepress_foundation.contracts import SurfaceIR as SurfaceIrModel

    return SurfaceIrModel.model_validate(
        {
            "contract_version": "1.0",
            "surface_id": "surface.imported",
            "catalog": base_catalog_manifest().catalog.model_dump(mode="json"),
            "renderer_hints": hints or {},
            "components": [
                {
                    "id": "root",
                    "component": "lp.stack",
                    "axis": "vertical",
                    "gap": "md",
                    "align": "stretch",
                    "justify": "start",
                    "wrap": False,
                    "children": ["body", *(item["id"] for item in extra_components or [])],
                },
                {"id": "body", "component": "lp.text", "role": "body", "text": text},
                *(extra_components or []),
            ],
            "data_model": {
                "data": {"price": 2900, "one": 1, "two": 2, "zero": 0},
                "runtimeState": {"widgetState": "success"},
            },
            "authoring": {"id": "littlepress.widget-lpml", "version": "0.1"},
        }
    )


def _imported_ir_issue(surface: Any) -> tuple[str, str] | None:
    from littlepress_generation.lpml.catalog_validation import (
        CatalogValidationError,
        validate_surface_ir_catalog,
    )

    try:
        validate_surface_ir_catalog(surface, base_catalog_manifest())
    except CatalogValidationError as error:
        return error.code, error.path
    return None


def test_imported_ir_calculation_checks_match_the_typescript_validator() -> None:
    """A SurfaceIR built elsewhere gets the same accept/reject decisions as TypeScript."""

    capability = {"requiredCapabilities": [LOCAL_CALCULATION_CAPABILITY]}
    calculation = {
        "call": "multiply",
        "args": {"left": {"path": "/data/price"}, "right": {"path": "/data/two"}},
    }

    assert _imported_ir_issue(_imported_ir(calculation, hints=capability)) is None
    assert _imported_ir_issue(_imported_ir(calculation)) == (
        "missing_calculation_capability",
        "/renderer_hints/requiredCapabilities",
    )
    assert _imported_ir_issue(
        _imported_ir(
            calculation,
            hints={
                "requiredCapabilities": [
                    LOCAL_CALCULATION_CAPABILITY,
                    LOCAL_CALCULATION_CAPABILITY,
                ]
            },
        )
    ) == ("duplicate_capability", "/renderer_hints/requiredCapabilities")

    # The base catalog does not offer formatDuration in this slot, so the component
    # schema refuses it; the calculation check must not claim it as an unknown function.
    duration = _imported_ir_issue(
        _imported_ir({"call": "formatDuration", "args": {"ms": 1}}, hints=capability)
    )
    assert duration is not None and duration[0] == "invalid_component_props"

    zero = _imported_ir(
        {
            "call": "divide",
            "args": {"left": {"path": "/data/one"}, "right": {"path": "/data/zero"}},
        },
        hints=capability,
    )
    assert _imported_ir_issue(zero) == ("division_by_zero", "/components/1/text")

    # A calculation in a slot that cannot hold one is a placement error, not a schema
    # error, because the renderer would otherwise drop the value silently.
    stat = {
        "id": "total",
        "component": "lp.stat",
        "label": "Total",
        "value": calculation,
    }
    assert _imported_ir_issue(_imported_ir("hi", hints=capability, extra_components=[stat])) is None
    stat["value"] = {"path": "/data/price"}
    stat["unit"] = calculation
    assert _imported_ir_issue(_imported_ir("hi", hints=capability, extra_components=[stat])) == (
        "invalid_calculation_placement",
        "/components/2/unit",
    )


def test_imported_ir_calculation_budget_counts_expanded_calls() -> None:
    from littlepress_generation.lpml.calculation import MAX_CALCULATION_CALLS

    capability = {"requiredCapabilities": [LOCAL_CALCULATION_CAPABILITY]}
    leaf = {"call": "add", "args": {"left": {"path": "/data/one"}, "right": {"path": "/data/one"}}}
    expression = leaf
    for _ in range(6):
        expression = {"call": "add", "args": {"left": expression, "right": {"path": "/data/one"}}}
    # Each stat repeats the same seven-call expression. The repetitions together exceed
    # the per-evaluation budget even though no single expression is over it.
    repeats = MAX_CALCULATION_CALLS // 7 + 1
    stats = [
        {"id": f"stat_{index}", "component": "lp.stat", "label": f"S{index}", "value": expression}
        for index in range(repeats)
    ]
    assert _imported_ir_issue(_imported_ir("hi", hints=capability, extra_components=stats)) == (
        "calculation_budget",
        "/components",
    )
    # One fewer repetition stays inside the budget.
    assert (
        _imported_ir_issue(_imported_ir("hi", hints=capability, extra_components=stats[:-1]))
        is None
    )


@pytest.mark.parametrize("case", ["depth", "return_type", "masked_zero"])
def test_imported_calculations_validate_the_program_before_editable_values(case: str) -> None:
    expression: dict[str, Any] = {
        "call": "add",
        "args": {"left": {"path": "/data/one"}, "right": {"path": "/data/one"}},
    }
    expected = "calculation_budget"
    if case == "depth":
        for _ in range(8):
            expression = {
                "call": "add",
                "args": {"left": expression, "right": {"path": "/data/one"}},
            }
    elif case == "return_type":
        expression = {
            "call": "parseInteger",
            "args": {
                "value": {
                    "call": "divide",
                    "args": {"left": {"path": "/data/two"}, "right": {"path": "/data/one"}},
                },
            },
        }
        expected = "calculation_type"
    else:
        expression = {
            "call": "divide",
            "args": {
                "left": {"call": "parseInteger", "args": {"value": {"path": "/data/price"}}},
                "right": {"path": "/data/zero"},
            },
        }
        expected = "division_by_zero"
    editable = {
        "id": "quantity",
        "component": "lp.input-field",
        "fieldId": "quantity",
        "inputType": "text",
        "validation": "integer",
        "valuePath": "/data/price",
        "value": {"path": "/data/price"},
        "required": True,
        "label": "Quantity",
    }
    ir = _imported_ir(
        expression,
        hints={"requiredCapabilities": [LOCAL_CALCULATION_CAPABILITY]},
        extra_components=[editable],
    )
    ir.data_model["data"]["price"] = ""
    issue = _imported_ir_issue(ir)
    assert issue is not None and issue[0] == expected


@pytest.mark.parametrize("price", [10**400, -(10**400), 9007199254740992, 2.5])
def test_quote_refresh_rejects_oversized_numbers_with_the_original_field_path(
    price: int | float,
) -> None:
    from copy import deepcopy

    from littlepress_foundation.catalog import LITTLEPRESS_CATALOG_ID, LITTLEPRESS_CATALOG_VERSION
    from littlepress_generation import compile_data_update
    from littlepress_generation.widget.data_updates import DataUpdateRejected
    from littlepress_generation.widget.compiler import compile_widget
    from littlepress_generation.widget.foundation_adapter import (
        widget_request_from_generate_request,
    )

    raw = _quote_request().model_dump(mode="json")
    raw["render_target"]["catalog"] = {
        "id": LITTLEPRESS_CATALOG_ID,
        "version": LITTLEPRESS_CATALOG_VERSION,
    }
    request = GenerateRequest.model_validate(raw)
    bundle = compile_widget(
        widget_request_from_generate_request(request),
        (QUOTE_ROOT / "model-output/interactive-quote.lpml").read_text(),
        "test",
        include_surface_artifact=True,
    )
    artifact = bundle["_surface_artifact"]
    original = deepcopy(bundle)
    data = deepcopy(request.data)
    data["quote"]["unit_price_minor"] = price
    with pytest.raises(DataUpdateRejected) as caught:
        compile_data_update(
            request,
            data,
            projection_plan=bundle["_projection_plan"],
            surface_messages=artifact["messages"],
            surface_id=artifact["surface_id"],
            run_id=artifact["run_id"],
            update_id="update.quote",
            revision=1,
            source=ArtifactSource.model_validate(artifact["source"]),
            catalog_id=artifact["catalog"]["id"],
            catalog_version=artifact["catalog"]["version"],
        )
    assert (caught.value.code, caught.value.path) == ("calculation_type", "/quote/unit_price_minor")
    assert bundle == original


@pytest.mark.parametrize(
    "function,operands",
    [
        ("multiply", 'left="100" right="{$/one}"'),
        ("divide", 'left="{$/one}" right="10"'),
        ("divide", 'left="100" right="10000"'),
        ("parseInteger", 'value="20"'),
        ("roundMinor", 'value="150"'),
        ("formatMoney", 'minor="{$/one}" currency="CNY"'),
        ("formatMoney", 'minor="4200" currency="CNY"'),
    ],
)
def test_authoring_cannot_invent_calculation_operands(function: str, operands: str) -> None:
    with pytest.raises(FoundationCompileError) as caught:
        _compile(
            f'<ui-surface><ui-compute name="x" function="{function}" {operands}/>'
            '<ui-stat value="{@x}" label="Total"/></ui-surface>',
            {"one": 1},
        )
    assert caught.value.code == "invalid_function_arguments"


@pytest.mark.parametrize("right", [100, 10000])
def test_declared_conversion_literals_remain_supported(right: int) -> None:
    components = _compile(
        '<ui-surface><ui-compute name="x" function="divide" '
        f'left="{{$/amount}}" right="{right}"/><ui-stat value="{{@x}}" label="Value"/></ui-surface>',
        {"amount": 10000},
    )
    assert components[-1]["value"]["args"]["right"] == right


@pytest.mark.parametrize(
    "call",
    [
        {"call": "multiply", "args": {"left": 2900, "right": {"path": "/data/price"}}},
        {"call": "divide", "args": {"left": {"path": "/data/price"}, "right": 10}},
        {"call": "divide", "args": {"left": {"path": "/data/price"}, "right": "100"}},
        {"call": "parseInteger", "args": {"value": "20"}},
        {"call": "roundMinor", "args": {"value": 150}},
        {"call": "formatMoney", "args": {"minor": {"path": "/data/price"}, "currency": "CNY"}},
        {"call": "formatMoney", "args": {"minor": 4200, "currency": "CNY"}},
    ],
)
def test_imported_ir_cannot_bypass_calculation_source_rules(call: dict[str, Any]) -> None:
    issue = _imported_ir_issue(
        _imported_ir(
            call,
            hints={"requiredCapabilities": [LOCAL_CALCULATION_CAPABILITY]},
        )
    )
    assert issue is not None and issue[0] == "invalid_function_arguments"


def test_unfinished_draft_cannot_mask_an_invented_operand_in_another_branch() -> None:
    expression = {
        "call": "add",
        "args": {
            "left": {"call": "parseInteger", "args": {"value": {"path": "/data/price"}}},
            "right": {"call": "roundMinor", "args": {"value": 150}},
        },
    }
    editable = {
        "id": "quantity",
        "component": "lp.input-field",
        "fieldId": "quantity",
        "inputType": "text",
        "validation": "integer",
        "valuePath": "/data/price",
        "value": {"path": "/data/price"},
        "required": True,
        "label": "Quantity",
    }
    ir = _imported_ir(
        expression,
        hints={"requiredCapabilities": [LOCAL_CALCULATION_CAPABILITY]},
        extra_components=[editable],
    )
    ir.data_model["data"]["price"] = ""
    assert _imported_ir_issue(ir) == (
        "invalid_function_arguments",
        "/components/1/text/args/right/args/value",
    )
