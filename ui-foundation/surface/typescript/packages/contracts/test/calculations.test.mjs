import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  LOCAL_CALCULATION_CAPABILITY,
  baseCatalogManifest,
  calculationFunctionCatalog,
  evaluateCalculationFunctionCall,
  validateSurfaceIrCatalog,
} from "../dist/index.js";

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const foundationRoot = resolve(packageRoot, "../../..");


function calculationIr({ quantity = "10", price = 2900, currency = "CNY", capability = true, call } = {}) {
  return {
    contract_version: "1.0",
    surface_id: "surface.calculation",
    catalog: { id: "https://littlepress.ai/catalogs/base", version: "0.1" },
    renderer_hints: capability ? { requiredCapabilities: [LOCAL_CALCULATION_CAPABILITY] } : {},
    components: [
      {
        id: "root", component: "lp.stack", axis: "vertical", gap: "md", align: "stretch",
        justify: "start", wrap: false, children: ["quantity", "total"],
      },
      {
        id: "quantity", component: "lp.input-field", fieldId: "quantity",
        value: { path: "/data/quantity" }, valuePath: "/data/quantity", inputType: "text",
        validation: "integer", required: false, label: "Quantity", min: "1", max: "9999", step: "1",
      },
      {
        id: "total", component: "lp.stat", label: "Total",
        value: call ?? {
          call: "formatMoney",
          args: {
            minor: {
              call: "multiply",
              args: {
                left: { path: "/data/price" },
                right: { call: "parseInteger", args: { value: { path: "/data/quantity" } } },
              },
            },
            currency: { path: "/data/currency" },
          },
        },
      },
    ],
    data_model: { data: { quantity, price, currency, zero: 0 }, runtimeState: { widgetState: "success" } },
    authoring: { id: "littlepress.widget-lpml", version: "0.1" },
  };
}

test("the TypeScript calculation catalog copy is generated from the canonical JSON", async () => {
  const canonical = JSON.parse(await readFile(resolve(foundationRoot, "contracts/catalog/calculation-functions.json"), "utf8"));
  assert.deepEqual(calculationFunctionCatalog(), canonical);
  assert.equal(canonical.capability, LOCAL_CALCULATION_CAPABILITY);
  assert.deepEqual(canonical.functions.map((entry) => entry.name), [
    "parseInteger", "add", "subtract", "multiply", "divide", "roundMinor", "formatMoney",
  ]);
});

test("exact calculation evaluation rounds half away from zero and refuses divide-by-zero or overflow", () => {
  const total = {
    call: "formatMoney",
    args: {
      minor: {
        call: "roundMinor",
        args: {
          value: {
            call: "divide",
            args: {
              left: { call: "multiply", args: { left: 58000, right: 9000 } },
              right: 10000,
            },
          },
        },
      },
      currency: "CNY",
    },
  };
  assert.equal(evaluateCalculationFunctionCall(total, () => undefined), "CNY 522.00");
  const rounded = (numerator) => evaluateCalculationFunctionCall({
    call: "roundMinor",
    args: { value: { call: "divide", args: { left: numerator, right: 2 } } },
  }, () => undefined);
  assert.equal(rounded(201), 101);
  assert.equal(rounded(-201), -101);
  const parsed = (value) => evaluateCalculationFunctionCall({ call: "parseInteger", args: { value } }, () => undefined);
  assert.equal(parsed("+20"), 20);
  assert.equal(parsed("020"), 20);
  assert.equal(parsed("-00"), 0);
  assert.equal(evaluateCalculationFunctionCall(
    { call: "parseInteger", args: { value: { path: "/data/value" } } },
    () => 2900.0,
  ), 2900);
  for (const invalid of [" 20", "20 ", "2.0", "2e1", ""]) {
    assert.throws(() => parsed(invalid), (error) => error.code === "invalid_integer");
  }
  assert.throws(
    () => evaluateCalculationFunctionCall({ call: "divide", args: { left: 1, right: 0 } }, () => undefined),
    (error) => error.code === "division_by_zero",
  );
  assert.throws(
    () => evaluateCalculationFunctionCall({ call: "multiply", args: { left: Number.MAX_SAFE_INTEGER, right: 2 } }, () => undefined),
    (error) => error.code === "calculation_overflow",
  );
});

test("catalog validation checks nested calls, capability, binding types, and integer bounds", () => {
  const catalog = baseCatalogManifest();
  assert.deepEqual(validateSurfaceIrCatalog(calculationIr(), catalog), []);
  assert.deepEqual(validateSurfaceIrCatalog(calculationIr({ quantity: "" }), catalog), [], "an editable draft may start invalid");
  assert.equal(validateSurfaceIrCatalog(calculationIr({ capability: false }), catalog)[0].code, "missing_calculation_capability");
  assert.equal(validateSurfaceIrCatalog(calculationIr({ price: 2.5 }), catalog)[0].code, "calculation_type");
  const unknown = calculationIr({ call: { call: "multiply", args: { left: 1 } } });
  assert.equal(validateSurfaceIrCatalog(unknown, catalog)[0].code, "invalid_function_arguments");
  const outsideData = calculationIr({
    call: { call: "add", args: { left: { path: "/runtimeState/amount" }, right: 1 } },
  });
  outsideData.data_model.runtimeState.amount = 2;
  assert.equal(validateSurfaceIrCatalog(outsideData, catalog)[0].code, "invalid_binding");
  const permanentZero = calculationIr({
    quantity: "",
    call: {
      call: "roundMinor",
      args: {
        value: {
          call: "divide",
          args: {
            left: { call: "parseInteger", args: { value: { path: "/data/quantity" } } },
            right: { path: "/data/zero" },
          },
        },
      },
    },
  });
  const zeroIssue = validateSurfaceIrCatalog(permanentZero, catalog)[0];
  assert.equal(zeroIssue.code, "division_by_zero");
  assert.equal(zeroIssue.path, "/components/2/value/args/value/args/right");
  const draftDivisor = calculationIr({
    quantity: "",
    call: {
      call: "divide",
      args: {
        left: { path: "/data/price" },
        right: { call: "parseInteger", args: { value: { path: "/data/quantity" } } },
      },
    },
  });
  assert.deepEqual(validateSurfaceIrCatalog(draftDivisor, catalog), []);

  const integerOnly = calculationIr();
  integerOnly.components = integerOnly.components.slice(0, 2);
  integerOnly.components[0].children = ["quantity"];
  assert.deepEqual(validateSurfaceIrCatalog(integerOnly, catalog), []);
  integerOnly.renderer_hints = {};
  assert.equal(validateSurfaceIrCatalog(integerOnly, catalog)[0].code, "missing_calculation_capability");

  const signedBounds = calculationIr();
  Object.assign(signedBounds.components[1], { min: "+001", max: "09999", step: "+01" });
  assert.deepEqual(validateSurfaceIrCatalog(signedBounds, catalog), []);

  const invalidStep = calculationIr();
  invalidStep.components[1].step = "0";
  assert.match(validateSurfaceIrCatalog(invalidStep, catalog)[0].message, /greater than zero/u);
  const wrongProfile = calculationIr();
  wrongProfile.components[1].validation = "none";
  assert.match(validateSurfaceIrCatalog(wrongProfile, catalog)[0].message, /only valid/u);

  // The integer profile keeps raw text, so it is rejected on other input types. Python
  // raises the same refusal; see generation-core tests/test_calculations.py.
  for (const inputType of ["number", "textarea", "email"]) {
    const wrongInputType = calculationIr();
    wrongInputType.components[1].inputType = inputType;
    const [issue] = validateSurfaceIrCatalog(wrongInputType, catalog);
    assert.equal(issue.code, undefined, JSON.stringify(issue));
    assert.match(issue.message, /integer validation profile uses input="text"/u);
  }
  const textareaInteger = calculationIr();
  textareaInteger.components[1].inputType = "textarea";
  textareaInteger.components[1].rows = 4;
  assert.match(validateSurfaceIrCatalog(textareaInteger, catalog)[0].message, /integer validation profile uses input="text"/u);
});

test("catalog functions keep their own rules while their arguments may hold a calculation", () => {
  // A catalog whose text-like slots accept the generic A2UI FunctionCall, as the Atlas
  // catalog's DynamicString slots do.
  const functionSlot = { type: "object", properties: { call: { type: "string" }, args: { type: "object" } }, required: ["call"] };
  const catalog = {
    contract_version: "1.0",
    catalog: { id: "https://littlepress.ai/catalogs/test", version: "1.0" },
    protocol: { name: "a2ui", version: "v1.0" },
    protocol_version: "1.0",
    components: [
      { name: "lp.stack", wire_name: "LPStack_Default", version: "0.1", props_schema: {
        type: "object", properties: { children: { type: "array", items: { type: "string" } } },
        required: ["children"], additionalProperties: false } },
      { name: "lp.text", wire_name: "LPText_Default", version: "0.1", props_schema: {
        type: "object",
        properties: {
          role: { enum: ["display", "title", "heading", "body", "caption"] },
          text: { anyOf: [
            { type: "string" },
            { type: "object", properties: { path: { type: "string", minLength: 1 } }, required: ["path"], additionalProperties: false },
            functionSlot,
          ] },
          audioLabel: functionSlot,
        },
        required: ["role", "text"],
        additionalProperties: false } },
    ],
  };
  const withSlot = (hints, body) => ({
    contract_version: "1.0",
    surface_id: "surface.function-slot",
    catalog: catalog.catalog,
    renderer_hints: hints,
    components: [
      { id: "root", component: "lp.stack", children: ["body"] },
      { id: "body", component: "lp.text", role: "body", ...body },
    ],
    data_model: { data: { ms: 60000, factor: 2 }, runtimeState: { widgetState: "success" } },
    authoring: { id: "littlepress.widget-lpml", version: "0.1" },
  });
  const capable = { requiredCapabilities: [LOCAL_CALCULATION_CAPABILITY] };
  const duration = { call: "formatDuration", args: { ms: { path: "/data/ms" } } };

  // A catalog function is not a calculation: it keeps the catalog schema's own rules.
  assert.deepEqual(validateSurfaceIrCatalog(withSlot(capable, { text: duration }), catalog), []);
  assert.deepEqual(validateSurfaceIrCatalog(withSlot(capable, { text: "hi", audioLabel: duration }), catalog), []);
  // Its argument slots may still carry a calculation.
  assert.deepEqual(validateSurfaceIrCatalog(withSlot(capable, {
    text: "hi",
    audioLabel: { call: "formatDuration", args: { ms: { call: "multiply", args: { left: { path: "/data/ms" }, right: { path: "/data/factor" } } } } },
  }), catalog), []);

  // Placement, capability and budget rules still apply to calculations themselves.
  const calculation = { call: "multiply", args: { left: {path:"/data/ms"}, right: {path:"/data/factor"} } };
  assert.deepEqual(validateSurfaceIrCatalog(withSlot(capable, { text: calculation }), catalog), []);
  assert.equal(
    validateSurfaceIrCatalog(withSlot(capable, { text: "hi", audioLabel: calculation }), catalog)[0].code,
    "invalid_calculation_placement",
  );
  assert.equal(
    validateSurfaceIrCatalog(withSlot({}, { text: calculation }), catalog)[0].code,
    "missing_calculation_capability",
  );
});

test("literal arguments are closed except for the two declared divide denominators", () => {
  const path = {path:"/data/price"};
  const forbidden = [
    {call:"multiply",args:{left:2900,right:path}},
    {call:"divide",args:{left:path,right:10}},
    {call:"divide",args:{left:100,right:10000}},
    {call:"divide",args:{left:path,right:"100"}},
    {call:"parseInteger",args:{value:"20"}},
    {call:"roundMinor",args:{value:150}},
    {call:"formatMoney",args:{minor:path,currency:"CNY"}},
    {call:"formatMoney",args:{minor:4200,currency:"CNY"}},
    {call:"add",args:{left:{call:"parseInteger",args:{value:{path:"/data/quantity"}}},right:150}},
  ];
  for (const call of forbidden) {
    const [issue] = validateSurfaceIrCatalog(calculationIr({quantity:"",call}),baseCatalogManifest());
    assert.equal(issue.code,"invalid_function_arguments",JSON.stringify({call,issue}));
  }
  for (const right of [100,10000]) {
    assert.deepEqual(validateSurfaceIrCatalog(calculationIr({call:{call:"divide",args:{left:path,right}}}),baseCatalogManifest()),[]);
  }
});
