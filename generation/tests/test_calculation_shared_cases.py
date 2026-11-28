"""The shared local-calculation cases, run through the server's validation and evaluator.

Every renderer runs ``ui-foundation/surface/contracts/fixtures/renderer/local-calculation.json`` (Web,
Compose and SwiftUI). ``lpml/calculation.py`` holds another implementation of the same seven
functions: it decides whether an imported surface may be delivered, and evaluates exactly. The
TypeScript twin runs the same file with the same two lists in
``ui-foundation/surface/typescript/packages/contracts/test/calculation-shared-cases.test.mjs``.
"""

from __future__ import annotations

from fractions import Fraction
import json
from pathlib import Path
import re
from typing import Any

from littlepress_generation.lpml.calculation import calculation_issue, evaluate_calculation_call

FIXTURE = json.loads(
    (
        Path(__file__).resolve().parents[2]
        / "ui-foundation/surface/contracts/fixtures/renderer/local-calculation.json"
    ).read_text(encoding="utf-8")
)
HINTS = {"requiredCapabilities": ["local-calculation-v1"]}

#: A renderer shows a value; validation refuses the surface before it is delivered. Validation
#: is stricter on purpose: it accepts only what the authoring compiler can produce.
VALIDATION_IS_STRICTER = {
    # A FunctionCall may not carry ``catalogId``: the compiler never writes one.
    "catalog-base": "invalid_function_arguments",
    "catalog-base-nested": "invalid_function_arguments",
    "catalog-atlas": "invalid_function_arguments",
    "catalog-atlas-nested": "invalid_function_arguments",
    "catalog-calculation": "invalid_function_arguments",
    "catalog-calculation-nested": "invalid_function_arguments",
    # Types are checked before values: a quotient is rational even when this one is whole.
    "integer-of-a-whole-quotient": "calculation_type",
}


def _renderer_only(entry: dict[str, Any]) -> bool:
    """What only a renderer has: the repeated item a relative path reads, a field it refused."""
    return "item" in entry or "invalid" in entry


def _shown_fraction(value: Any) -> Fraction | None:
    """A shown value as an exact fraction: 3, "0.3", "-2/3". Money and other text stay text."""
    if isinstance(value, int):
        return Fraction(value)
    if re.fullmatch(r"-?\d+/\d+", value):
        numerator, denominator = value.split("/")
        return Fraction(int(numerator), int(denominator))
    if re.fullmatch(r"-?\d+\.\d+", value):
        return Fraction(value)
    return None


def test_validation_and_the_evaluator_agree_with_the_renderers_on_the_shared_cases() -> None:
    counts = {"same": 0, "refused": 0, "stricter": 0, "renderer_only": 0}
    for entry in FIXTURE["cases"]:
        case = entry["id"]
        if _renderer_only(entry):
            counts["renderer_only"] += 1
            continue
        model = entry.get("model") or {
            **FIXTURE["model"],
            "data": {**FIXTURE["model"]["data"], **entry.get("data", {})},
        }
        components = [{"id": "total", "component": "lp.stat", "value": entry["expression"]}]
        issue = calculation_issue(components, model, HINTS)
        expected = entry["expected"]
        if case in VALIDATION_IS_STRICTER:
            assert issue is not None and issue.code == VALIDATION_IS_STRICTER[case], case
            assert "value" in expected, f"{case}: listed as stricter, but the renderers refuse it too"
            counts["stricter"] += 1
        elif "error" in expected:
            # The codes differ by design (a renderer shows a reason, validation names the rule);
            # what must hold is that nothing a renderer cannot show is delivered.
            assert issue is not None, f"{case}: the renderers refuse this, validation accepts it"
            counts["refused"] += 1
        else:
            assert issue is None, f"{case}: {issue}"
            result = evaluate_calculation_call(entry["expression"], model.get("data"))
            if isinstance(result, str):
                assert result == expected["value"], case
            else:
                shown = _shown_fraction(expected["value"])
                assert shown is not None, f"{case}: a number where the renderers show text"
                assert Fraction(result) == shown, case
            counts["same"] += 1
    # Every case is accounted for, and no listed exception has gone stale.
    assert counts["stricter"] == len(VALIDATION_IS_STRICTER)
    assert sum(counts.values()) == len(FIXTURE["cases"])
    assert counts["same"] >= 40 and counts["refused"] >= 50, counts
