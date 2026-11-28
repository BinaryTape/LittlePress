import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  LOCAL_CALCULATION_CAPABILITY,
  baseCatalogManifest,
  evaluateCalculationFunctionCall,
  validateSurfaceIrCatalog,
} from "../dist/index.js";

// The cases every renderer runs (Web: renderer-web/test/local-calculation-fixture.test.mjs;
// Compose and SwiftUI from synced copies). This package's validation and its exact evaluator
// are a fourth implementation of the same seven functions; the Python twin runs the same file
// in generation/tests/test_calculation_shared_cases.py with the same two lists below.
const fixture = JSON.parse(await readFile(
  new URL("../../../../contracts/fixtures/renderer/local-calculation.json", import.meta.url), "utf8"));

// A renderer shows a value; validation refuses the surface before it is delivered. Validation
// is stricter on purpose: it accepts only what the authoring compiler can produce.
const VALIDATION_IS_STRICTER = {
  // A FunctionCall may not carry `catalogId`: the compiler never writes one.
  "catalog-base": "invalid_function_arguments",
  "catalog-base-nested": "invalid_function_arguments",
  "catalog-atlas": "invalid_function_arguments",
  "catalog-atlas-nested": "invalid_function_arguments",
  "catalog-calculation": "invalid_function_arguments",
  "catalog-calculation-nested": "invalid_function_arguments",
  // Types are checked before values: a quotient is rational even when this one is whole.
  "integer-of-a-whole-quotient": "calculation_type",
};

// What only a renderer has: the repeated item a relative path reads, and a field it refused.
const rendererOnly = entry => "item" in entry || "invalid" in entry;

function surface(expression, model) {
  return {
    contract_version: "1.0",
    surface_id: "surface.calculation",
    catalog: { id: "https://littlepress.ai/catalogs/base", version: "0.1" },
    renderer_hints: { requiredCapabilities: [LOCAL_CALCULATION_CAPABILITY] },
    components: [
      { id: "root", component: "lp.stack", axis: "vertical", gap: "md", align: "stretch", justify: "start", wrap: false, children: ["total"] },
      { id: "total", component: "lp.stat", label: "Total", value: expression },
    ],
    data_model: { ...model, runtimeState: { widgetState: "success" } },
    authoring: { id: "littlepress.widget-lpml", version: "0.1" },
  };
}

function read(model, pointer) {
  return pointer.split("/").slice(1).reduce(
    (value, token) => (value === undefined || value === null ? undefined : value[token.replace(/~1/g, "/").replace(/~0/g, "~")]),
    model,
  );
}

/** A shown value as an exact fraction: 3, "0.3", "-2/3". Money and other text stay text. */
function shownFraction(value) {
  if (typeof value === "number") return [BigInt(value), 1n];
  const fraction = /^(-?\d+)\/(\d+)$/.exec(value);
  if (fraction) return [BigInt(fraction[1]), BigInt(fraction[2])];
  const decimal = /^(-?)(\d+)\.(\d+)$/.exec(value);
  if (decimal) return [BigInt(`${decimal[1]}${decimal[2]}${decimal[3]}`), 10n ** BigInt(decimal[3].length)];
  return null;
}

test("validation and the exact evaluator agree with the renderers on the shared calculation cases", () => {
  const catalog = baseCatalogManifest();
  const counts = { same: 0, refused: 0, stricter: 0, rendererOnly: 0 };
  for (const entry of fixture.cases) {
    if (rendererOnly(entry)) { counts.rendererOnly += 1; continue; }
    const model = entry.model ?? { ...fixture.model, data: { ...fixture.model.data, ...entry.data } };
    const issues = validateSurfaceIrCatalog(surface(entry.expression, model), catalog);
    if (entry.id in VALIDATION_IS_STRICTER) {
      assert.equal(issues[0]?.code, VALIDATION_IS_STRICTER[entry.id], entry.id);
      assert.ok("value" in entry.expected, `${entry.id}: listed as stricter, but the renderers refuse it too`);
      counts.stricter += 1;
    } else if ("error" in entry.expected) {
      // The codes differ by design (a renderer shows a reason, validation names the rule); what
      // must hold is that nothing a renderer cannot show is delivered.
      assert.notDeepEqual(issues, [], `${entry.id}: the renderers refuse this, validation accepts it`);
      counts.refused += 1;
    } else {
      assert.deepEqual(issues, [], entry.id);
      const result = evaluateCalculationFunctionCall(entry.expression, pointer => read(model, pointer));
      const expected = shownFraction(entry.expected.value);
      if (typeof result === "string") {
        assert.equal(result, entry.expected.value, entry.id);
      } else {
        assert.ok(expected, `${entry.id}: a number where the renderers show text`);
        const [numerator, denominator] = typeof result === "number" ? [BigInt(result), 1n] : [result.numerator, result.denominator];
        assert.equal(numerator * expected[1], expected[0] * denominator, entry.id);
      }
      counts.same += 1;
    }
  }
  // Every case is accounted for, and no listed exception has gone stale.
  assert.equal(counts.stricter, Object.keys(VALIDATION_IS_STRICTER).length);
  assert.equal(counts.same + counts.refused + counts.stricter + counts.rendererOnly, fixture.cases.length);
  assert.ok(counts.same >= 40 && counts.refused >= 50, JSON.stringify(counts));
});
