import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  A2UI_PROTOCOL_DESCRIPTOR,
  CONTRACT_VERSION,
  baseCatalogManifest,
  validateActionEvent,
  validateContract,
  validateHostActionPayload,
  validateSurfaceIrCatalog,
} from "../dist/index.js";

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const foundationRoot = resolve(packageRoot, "../../..");
const fixtureRoot = resolve(foundationRoot, "contracts/fixtures");
const requiredContracts = new Set([
  "GenerateRequest",
  "SurfaceArtifact",
  "GenerationEvent",
  "GenerationError",
  "ActionEvent",
  "CatalogManifest",
  "AuthoringDocument",
  "SurfaceIR",
]);

async function json(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

test("CONTRACT_VERSION matches every contract_version the shared schema accepts", async () => {
  assert.equal(CONTRACT_VERSION, "1.0");
  const schema = await json(resolve(foundationRoot, "contracts/schema/foundation-contracts.json"));
  const consts = Object.values(schema.$defs ?? {})
    .map((definition) => definition?.properties?.contract_version)
    .filter(Boolean)
    .map((property) => property.const);
  assert.ok(consts.length >= 6);
  assert.deepEqual(new Set(consts), new Set([CONTRACT_VERSION]));
});

test("TypeScript validates the shared contract fixtures", async () => {
  const manifest = await json(resolve(fixtureRoot, "manifest.json"));
  assert.deepEqual(new Set(manifest.cases.filter((entry) => entry.valid).map((entry) => entry.contract)), requiredContracts);
  assert.deepEqual(new Set(manifest.cases.filter((entry) => !entry.valid).map((entry) => entry.contract)), requiredContracts);
  for (const entry of manifest.cases) {
    const payload = await json(resolve(fixtureRoot, entry.file));
    assert.equal(validateContract(entry.contract, payload).length === 0, entry.valid, entry.id);
  }
});

test("GenerateRequest accepts a model id whose model name contains slashes", async () => {
  const request = await json(resolve(fixtureRoot, "valid/generate-request-prepared-data.json"));
  request.model = "gemini/publishers/acme/models/gemini-3.8-flash";
  assert.deepEqual(validateContract("GenerateRequest", request), []);
});

test("Host action payloads are revalidated before execution", async () => {
  const request = await json(resolve(fixtureRoot, "valid/generate-request-tool-result.json"));
  const event = await json(resolve(fixtureRoot, "valid/action-event.json"));

  assert.deepEqual(validateActionEvent(request.actions.allowed[0], event), []);
  assert.ok(validateActionEvent(request.actions.allowed[0], {
    ...event,
    payload: { item_id: 1945 },
  }).length > 0);
});

test("the public protocol descriptor keeps the pinned A2UI contract", () => {
  assert.deepEqual(A2UI_PROTOCOL_DESCRIPTOR, {
    version: "v1.0",
    schema: "agent_to_renderer",
    schema_commit: "05437cb7283a5f6e09eec4c4cd627d3f88072e48",
    media_type: "application/a2ui+json",
  });
});

function controlIr(components, data) {
  return {
    contract_version: "1.0",
    surface_id: "surface.controls",
    catalog: { id: "https://littlepress.ai/catalogs/base", version: "0.1" },
    renderer_hints: {},
    components,
    data_model: { data, runtimeState: { widgetState: "success" } },
    authoring: { id: "littlepress.widget-lpml", version: "0.1" },
  };
}

test("base catalog exposes 43 components and validates control semantics", () => {
  const catalog = baseCatalogManifest();
  assert.equal(catalog.components.length, 43);
  assert.ok(catalog.components.some((entry) => entry.name === "lp.aegis-block" && entry.wire_name === "LPAegisBlock_Default"));
  assert.deepEqual(
    validateSurfaceIrCatalog(
      controlIr([{
        id: "root",
        component: "lp.button",
        label: "Toggle",
        intent: "ink",
        visible: { path: "/data/open" },
        tapAction: { functionCall: { call: "toggleLocalFlag", args: { path: "/data/open" } } },
      }], { open: true }),
      catalog,
    ),
    [],
  );
  assert.ok(
    validateSurfaceIrCatalog(
      controlIr([{
        id: "root",
        component: "lp.text",
        role: "body",
        text: "Bad visible path",
        visible: { path: "/runtimeState/answerState" },
      }], {}),
      catalog,
    ).length > 0,
  );
  for (const tapAction of [
    { functionCall: { call: "toggleLocalFlag", args: { path: "/runtimeState/flag" } } },
    { functionCall: { call: "setValue", args: { path: "/runtimeState/tab", value: "a" } } },
    { functionCall: { call: "copyText", args: { text: { path: "/runtimeState/secret" } } } },
  ]) {
    assert.ok(
      validateSurfaceIrCatalog(
        controlIr([{ id: "root", component: "lp.button", label: "Bad", intent: "ink", tapAction }], {}),
        catalog,
      ).length > 0,
      JSON.stringify(tapAction),
    );
  }

  const toggleTap = { functionCall: { call: "toggleLocalFlag", args: { path: "/data/open" } } };
  // Standalone lp.card and lp.stack with tapAction must be refused; repeated row root is accepted.
  for (const standalone of [
    { id: "c1", component: "lp.card", tone: "default", padding: "standard", children: [], tapAction: toggleTap },
    { id: "c1", component: "lp.stack", axis: "vertical", gap: "sm", align: "stretch", justify: "start", wrap: false, children: [], tapAction: toggleTap },
  ]) {
    assert.match(
      validateSurfaceIrCatalog(
        controlIr([
          { id: "root", component: "lp.stack", axis: "vertical", gap: "sm", align: "stretch", justify: "start", wrap: false, children: ["c1"] },
          standalone,
        ], { open: false }),
        catalog,
      )[0].message,
      /repeated list row root/u,
    );
  }
  assert.deepEqual(
    validateSurfaceIrCatalog(
      controlIr([
        { id: "root", component: "lp.stack", axis: "vertical", gap: "sm", align: "stretch", justify: "start", wrap: false, children: { componentId: "row", path: "/data/rows" } },
        { id: "row", component: "lp.card", tone: "default", padding: "standard", children: [], tapAction: toggleTap },
      ], { open: false, rows: [{ id: "r1" }] }),
      catalog,
    ),
    [],
  );

  const invalidChoice = controlIr([{
    id: "root",
    component: "lp.choice-group",
    fieldId: "choice",
    valuePath: "/data/choice",
    label: "Choice",
    options: { path: "/data/options" },
    multiple: false,
    required: false,
    disabled: false,
  }], { choice: "a", options: [{ value: "a", label: "A" }, { value: "a", label: "Again" }] });
  assert.match(validateSurfaceIrCatalog(invalidChoice, catalog)[0].message, /unique/u);

  const invalidSlider = controlIr([{
    id: "root",
    component: "lp.slider",
    fieldId: "volume",
    valuePath: "/data/volume",
    label: "Volume",
    min: 0,
    max: 10,
    step: 3,
    disabled: false,
  }], { volume: 5 });
  assert.match(validateSurfaceIrCatalog(invalidSlider, catalog)[0].message, /aligned/u);

  const invalidDateBound = controlIr([{
    id: "root",
    component: "lp.input-field",
    fieldId: "date",
    value: { path: "/data/date" },
    valuePath: "/data/date",
    inputType: "date",
    validation: "iso-date",
    required: false,
    label: "Date",
    min: "2026-02-30",
  }], { date: "2026-02-28" });
  assert.match(validateSurfaceIrCatalog(invalidDateBound, catalog)[0].message, /canonical date/u);

  const invalidTabs = controlIr([{
    id: "root",
    component: "lp.tabs",
    children: ["panel"],
    labels: ["One", "Two"],
    initialIndex: 0,
  }, {
    id: "panel",
    component: "lp.stack",
    axis: "vertical",
    gap: "md",
    align: "stretch",
    justify: "start",
    wrap: false,
    children: [],
  }], {});
  assert.match(validateSurfaceIrCatalog(invalidTabs, catalog)[0].message, /same length/u);
});

test("base catalog rejects duplicate fields and nested forms", () => {
  const catalog = baseCatalogManifest();
  const action = { event: { name: "save", context: {} } };
  const input = (id, fieldId, valuePath) => ({
    id,
    component: "lp.checkbox",
    fieldId,
    valuePath,
    label: fieldId,
    required: false,
    disabled: false,
  });
  const duplicate = controlIr([{
    id: "root", component: "lp.form", children: ["a", "b"], submitAction: action, submitLabel: "Save", disabled: false,
  }, input("a", "same", "/data/a"), input("b", "same", "/data/b")], { a: false, b: false });
  assert.match(validateSurfaceIrCatalog(duplicate, catalog)[0].message, /duplicated/u);

  const nested = controlIr([{
    id: "root", component: "lp.form", children: ["inner"], submitAction: action, submitLabel: "Save", disabled: false,
  }, {
    id: "inner", component: "lp.form", children: ["field"], submitAction: action, submitLabel: "Save", disabled: false,
  }, input("field", "accepted", "/data/accepted")], { accepted: false });
  assert.match(validateSurfaceIrCatalog(nested, catalog)[0].message, /nested/u);
});

test("control rules accept and refuse the same surfaces in both languages", async () => {
  // The Python twin runs the same file: generation/tests/test_lpml_catalog_validation.py.
  const catalog = baseCatalogManifest();
  const corpus = await json(resolve(foundationRoot, "contracts/catalog/control-rule-cases.json"));
  assert.ok(corpus.cases.length >= 45);
  for (const entry of corpus.cases) {
    assert.deepEqual(validateContract("SurfaceIR", entry.surface_ir), [], `${entry.id} is a valid SurfaceIR`);
    const issues = validateSurfaceIrCatalog(entry.surface_ir, catalog);
    if (entry.valid) {
      assert.deepEqual(issues, [], entry.id);
      continue;
    }
    assert.ok(issues.length > 0, `${entry.id} must be rejected`);
    const [issue] = issues;
    // This package reports a control rule as a path and a message, without a code; the Python
    // twin raises `invalid_component_props`. The file records both, and each side checks its own.
    assert.equal(issue.code ?? null, entry.error.reports.typescript.code, entry.id);
    if (entry.error.component !== undefined) {
      const component = `/components/${entry.error.component}`;
      assert.ok(issue.path === component || issue.path.startsWith(`${component}/`), `${entry.id}: ${issue.path}`);
    }
  }
});

test("item-relative binding paths are checked row by row, the same way in both languages", async () => {
  const catalog = baseCatalogManifest();
  const corpus = await json(resolve(foundationRoot, "contracts/catalog/template-binding-cases.json"));
  assert.ok(corpus.cases.length >= 15);
  for (const entry of corpus.cases) {
    assert.deepEqual(validateContract("SurfaceIR", entry.surface_ir), [], `${entry.id} is a valid SurfaceIR`);
    const issues = validateSurfaceIrCatalog(entry.surface_ir, catalog);
    if (entry.valid) {
      assert.deepEqual(issues, [], entry.id);
      continue;
    }
    assert.ok(issues.length > 0, `${entry.id} must be rejected`);
    const [issue] = issues;
    assert.equal(issue.code ?? "invalid_component_props", entry.error.code, entry.id);
    assert.equal(issue.path, entry.error.path, entry.id);
    if (entry.error.message) assert.equal(issue.message, entry.error.message, entry.id);
  }
});

test("nested templates stop at the expansion budget", () => {
  const stack = (id, children) => ({
    id, component: "lp.stack", axis: "vertical", gap: "sm",
    align: "stretch", justify: "start", wrap: false, children,
  });
  const groups = Array.from({ length: 160 }, (_entry, outer) => ({
    entries: Array.from({ length: 160 }, (_item, inner) => ({ title: `${outer}-${inner}` })),
  }));
  const ir = {
    contract_version: "1.0",
    surface_id: "surface.budget",
    catalog: { id: "https://littlepress.ai/catalogs/base", version: "0.1" },
    renderer_hints: {},
    components: [
      stack("root", ["outer"]),
      stack("outer", { componentId: "group", path: "/data/groups" }),
      stack("group", ["inner"]),
      stack("inner", { componentId: "entry", path: "entries" }),
      { id: "entry", component: "lp.text", role: "body", text: { path: "title" } },
    ],
    data_model: { data: { groups }, runtimeState: { widgetState: "success" } },
    authoring: { id: "littlepress.widget-lpml", version: "0.1" },
  };

  const [issue] = validateSurfaceIrCatalog(ir, baseCatalogManifest());
  assert.equal(issue.code, "template_expansion_limit");
  assert.equal(issue.path, "/components");
});


test("wide valid request data and whitespace material preserve typed contract outcomes", async () => {
  const base = JSON.parse(await readFile(resolve(fixtureRoot,"valid/generate-request-prepared-data.json"),"utf8"));
  assert.deepEqual(validateContract("GenerateRequest",{...base,data:{title:"x",unused:Array(200000).fill(0)}}),[]);
  assert.equal(validateContract("GenerateRequest",{...base,data:"\ufeff"})[0].code,"missing_material");
  assert.deepEqual(validateContract("GenerateRequest",{...base,data:"\u001c"}),[]);
  assert.equal(validateContract("GenerateRequest",{...base,question:"\ufeff"})[0].code,"missing_question");
});

const ONLY_LOCAL = "may only use local references such as #/$defs/Name; $id and $anchor are not supported";
const UNRESOLVABLE_REFS = {
  "missing-ref": [{ $ref: "#/$defs/missing" }, 'reference "#/$defs/missing" cannot be resolved'],
  "missing-ref-in-any-of": [{ anyOf: [{ type: "string" }, { $ref: "#/$defs/missing" }] }, 'reference "#/$defs/missing" cannot be resolved'],
  "remote-ref": [{ $ref: "https://schemas.example.invalid/slot.json" }, ONLY_LOCAL],
  "metaschema-ref": [{ $ref: "https://json-schema.org/draft/2020-12/schema" }, ONLY_LOCAL],
  "dynamic-ref": [{ $dynamicRef: "#slot" }, ONLY_LOCAL],
};

test("payload schema references resolve inside the schema or the request is refused, matching Python", async () => {
  const request = await json(resolve(fixtureRoot, "valid/generate-request-tool-result.json"));
  const event = await json(resolve(fixtureRoot, "valid/action-event.json"));
  for (const [name, [itemId, wording]] of Object.entries(UNRESOLVABLE_REFS)) {
    const changed = structuredClone(request);
    changed.actions.allowed[0].payload_schema.properties.item_id = itemId;
    const issues = validateContract("GenerateRequest", changed);
    assert.equal(issues[0]?.path, "/actions/allowed/0/payload_schema", name);
    assert.ok(issues[0].message.includes(wording), `${name}: ${issues[0].message}`);
    // A schema that skipped request validation is refused when an event is checked, never thrown.
    assert.deepEqual(validateActionEvent(changed.actions.allowed[0], event).map((issue) => issue.code), ["invalid_payload_schema"], name);
  }
  const local = (await json(resolve(fixtureRoot, "valid/generate-request-local-schema-refs.json"))).actions.allowed[0];
  assert.deepEqual(validateActionEvent(local, { ...event, payload: { item_id: "slot_1945" } }), []);
  assert.ok(validateActionEvent(local, { ...event, payload: { item_id: "x" } }).length > 0);
});

test("payload schema reference rules match the shared cases, word for word with Python", async () => {
  const { cases } = await json(resolve(fixtureRoot, "payload-schema-references.json"));
  const request = await json(resolve(fixtureRoot, "valid/generate-request-tool-result.json"));
  for (const { label, payload_schema: schema, problem, payloads = [] } of cases) {
    const changed = structuredClone(request);
    changed.actions.allowed[0].payload_schema = schema;
    const issues = validateContract("GenerateRequest", changed);
    if (problem === null) {
      assert.deepEqual(issues, [], label);
      for (const { payload, valid } of payloads) {
        const found = validateHostActionPayload(changed.actions.allowed[0], payload);
        assert.ok(!found.some((issue) => issue.code === "invalid_payload_schema"), `${label}: ${JSON.stringify(found)}`);
        assert.equal(found.length === 0, valid, `${label} ${JSON.stringify(payload)}`);
      }
      let tree = "leaf";
      for (let depth = 0; depth < 6; depth++) tree = label.endsWith("properties") ? { next: tree, x1: tree, child: tree } : [tree];
      for (const payload of [{ item_id: "slot" }, { item_id: "slot", tree }]) {
        const found = validateHostActionPayload(changed.actions.allowed[0], payload);
        assert.ok(!found.some((issue) => issue.code === "invalid_payload_schema"), `${label}: ${JSON.stringify(found)}`);
      }
    } else {
      assert.deepEqual(issues, [{ path: "/actions/allowed/0/payload_schema", message: problem }], label);
    }
  }
});

function generatedSchema(shape, entries) {
  const names = Array.from({ length: entries }, (_, index) => `field_${index}`);
  if (shape === "boolean_properties") return {
    type: "object", properties: Object.fromEntries(names.map((name) => [name, true])),
    required: [], additionalProperties: false,
  };
  if (shape === "boolean_definitions") return {
    type: "object", properties: {}, required: [], additionalProperties: false,
    $defs: Object.fromEntries(names.map((name) => [name, true])),
  };
  if (shape === "repeated_reference") return {
    type: "object", properties: Object.fromEntries(names.map((name) => [name, { $ref: "#/extra" }])),
    required: [], additionalProperties: false, extra: { type: "string" },
  };
  if (shape === "referenced_extension_properties") return {
    type: "object", properties: { item_id: { $ref: "#/extra" } }, required: [],
    additionalProperties: false,
    extra: { type: "object", properties: Object.fromEntries(names.map((name) => [name, true])) },
  };
  throw new Error(`unknown generated schema shape: ${shape}`);
}

test("payload schema node limit matches the shared generated cases", async () => {
  const { generated_limits: limits } = await json(resolve(fixtureRoot, "payload-schema-references.json"));
  const request = await json(resolve(fixtureRoot, "valid/generate-request-tool-result.json"));
  for (const entry of limits.cases) {
    for (const [key, accepted] of [["accepted_entries", true], ["refused_entries", false]]) {
      const changed = structuredClone(request);
      changed.actions.allowed[0].payload_schema = generatedSchema(entry.shape, entry[key]);
      changed.actions.allowed[0].payload_bindings = {};
      const issues = validateContract("GenerateRequest", changed);
      assert.equal(issues.length === 0, accepted, `${entry.label}: ${key}`);
      if (!accepted) assert.equal(issues[0].message, limits.problem);
    }
  }
});

test("a huge schema array reaches the node limit without spreading function arguments", async () => {
  const { generated_limits: limits } = await json(resolve(fixtureRoot, "payload-schema-references.json"));
  const request = await json(resolve(fixtureRoot, "valid/generate-request-tool-result.json"));
  request.actions.allowed[0].payload_schema = {
    type: "object", properties: {}, required: [], additionalProperties: false,
    allOf: Array.from({ length: limits.typescript_wide_array_entries }, () => true),
  };
  request.actions.allowed[0].payload_bindings = {};
  assert.deepEqual(validateContract("GenerateRequest", request), [
    { path: "/actions/allowed/0/payload_schema", message: limits.problem },
  ]);
});

test("the schema node limit does not count ordinary business data", async () => {
  const { generated_limits: limits } = await json(resolve(fixtureRoot, "payload-schema-references.json"));
  const request = await json(resolve(fixtureRoot, "valid/generate-request-tool-result.json"));
  request.actions.allowed[0].payload_schema = {
    type: "object",
    properties: {
      item_id: {
        type: "object",
        default: Object.fromEntries(Array.from(
          { length: limits.ordinary_business_object_entries },
          (_, index) => [`field_${index}`, { $schema: "http://json-schema.org/draft-07/schema#" }],
        )),
      },
    },
    required: ["item_id"], additionalProperties: false,
  };
  assert.deepEqual(validateContract("GenerateRequest", request), []);
});

test("payload schema validation also protects a hand-built action", async () => {
  const event = await json(resolve(fixtureRoot, "valid/action-event.json"));
  const { cases } = await json(resolve(fixtureRoot, "payload-schema-references.json"));
  const schemas = [
    ...cases.filter(({ problem }) => problem?.startsWith("is not valid JSON Schema"))
      .map(({ payload_schema }) => payload_schema),
    generatedSchema("boolean_properties", 2_000),
    {
      $schema: "http://json-schema.org/draft-07/schema#", type: "object",
      properties: { item_id: { type: "string" } }, required: ["item_id"], additionalProperties: false,
    },
  ];
  for (const payload_schema of schemas) {
    const action = { name: event.action_name, payload_schema };
    assert.deepEqual(validateActionEvent(action, event), [
      { path: "/payload", code: "invalid_payload_schema", message: "registered action payload_schema is invalid" },
    ]);
  }
});

test("action binding problems match the shared sorted cases", async () => {
  const { binding_cases: entries } = await json(resolve(fixtureRoot, "payload-schema-references.json"));
  const request = await json(resolve(fixtureRoot, "valid/generate-request-tool-result.json"));
  for (const entry of entries) {
    const changed = structuredClone(request);
    changed.actions.allowed[0].payload_schema = entry.payload_schema;
    changed.actions.allowed[0].payload_bindings = entry.payload_bindings;
    assert.deepEqual(validateContract("GenerateRequest", changed), [
      { path: "/actions/allowed/0/payload_bindings", message: entry.problem },
    ], entry.label);
  }
});

test("a payload nested deeper than evaluation can follow is a typed refusal, not a thrown RangeError", async () => {
  const { cases } = await json(resolve(fixtureRoot, "payload-schema-references.json"));
  const action = { name: "open", label: "Open", risk: "low", loading_behavior: "component", invokes_model: false,
    payload_schema: cases.find((entry) => entry.label === "recursion through items").payload_schema,
    payload_bindings: { item_id: { source: "data", path: "/id" } } };
  let tree = [];
  for (let depth = 0; depth < 200000; depth++) tree = [tree];
  assert.deepEqual(validateHostActionPayload(action, { item_id: "slot", tree }), [
    { path: "/payload", code: "invalid_payload_schema", message: "evaluating the registered action payload_schema recursed too deeply" },
  ]);
});

test("a surface update moves one surface forward with only update messages", async () => {
  const { validateContract } = await import("../dist/index.js");
  const update = (changes = {}) => ({
    contract_version: "1.0", surface_id: "ans_1", base_revision: 3, revision: 4,
    messages: [{ version: "v1.0", updateDataModel: { surfaceId: "ans_1", path: "/runtimeState/answerState", value: "done" } }],
    ...changes,
  });
  assert.deepEqual(validateContract("SurfaceUpdate", update()), []);
  assert.ok(validateContract("SurfaceUpdate", update({ revision: 3 })).length);
  assert.ok(validateContract("SurfaceUpdate", update({ messages: [{ version: "v1.0", updateDataModel: { surfaceId: "other", path: "/a", value: 1 } }] })).length);
  assert.ok(validateContract("SurfaceUpdate", update({ messages: [{ version: "v1.0", deleteSurface: { surfaceId: "ans_1" } }] })).length);
  // Past 2^53 - 1 two revisions can read as one number; the contract refuses them.
  assert.ok(validateContract("SurfaceUpdate", update({ base_revision: 1, revision: Number.MAX_SAFE_INTEGER + 1 })).length);
  const request = { contract_version: "1.0", request_id: "req_1", surface_id: "ans_1", revision: 0, answer: "", done: false, locale: "zh-Hans" };
  assert.deepEqual(validateContract("AnswerCompileRequest", request), []);
  assert.equal(validateContract("AnswerCompileRequest", { ...request, answer: "字".repeat(70_000) })[0].code, "answer_size");
  const action = {
    name: "confirm_order", risk: "low", loading_behavior: "component", invokes_model: false,
    payload_schema: { type: "object", additionalProperties: false, required: ["id"], properties: { id: { type: "string" } } },
  };
  assert.deepEqual(validateContract("AnswerCompileRequest", { ...request, format: "lp-mdx", actions: [action], data: { a: 1 } }), []);
  assert.ok(validateContract("AnswerCompileRequest", { ...request, format: "mdx" }).length);
  assert.ok(validateContract("AnswerCompileRequest", { ...request, format: "lp-mdx", actions: [action, action] }).length);
  // `exports`: unique JSON Pointers below /data/, at most 16.
  assert.deepEqual(validateContract("AnswerCompileRequest", { ...request, exports: ["/data/points", "/data/a~1b/0"] }), []);
  for (const exports of [["/data/"], ["/data"], ["/rows"], ["/data//a"], ["/data/a~2"], ["/data/a", "/data/a"],
    Array.from({ length: 17 }, (_, index) => `/data/k${index}`)]) {
    assert.ok(validateContract("AnswerCompileRequest", { ...request, exports }).length, JSON.stringify(exports));
  }
  assert.ok(validateContract("AnswerCompileRequest", {
    ...request, format: "lp-mdx", actions: [{ ...action, payload_schema: { type: "object", properties: {} } }],
  }).length);
});

test("a surface artifact may carry its script blocks' programs beside its messages", async () => {
  const artifact = await json(resolve(fixtureRoot, "valid/surface-artifact.json"));
  const script = {
    asset_key: "answer-script-0123.js", media_type: "text/javascript", size_bytes: 3,
    sha256: "a".repeat(64), content_base64: "YWJj",
  };
  assert.deepEqual(validateContract("SurfaceArtifact", { ...artifact, scripts: [script] }), []);
  assert.ok(validateContract("SurfaceArtifact", { ...artifact, scripts: [{ ...script, media_type: "text/html" }] }).length);
  assert.ok(validateContract("SurfaceArtifact", { ...artifact, scripts: [script, script, script, script] }).length);
});

test("AnswerCompileRequest validates sources and entities against shared fixture", async () => {
  const { validateContract } = await import("../dist/index.js");
  const fixture = await json(resolve(fixtureRoot, "answer-sources-entities.json"));
  for (const entry of fixture.cases) {
    const payload = { ...fixture.base_request, ...entry.patch };
    const issues = validateContract("AnswerCompileRequest", payload);
    assert.equal(issues.length === 0, entry.valid, `${entry.name}: ${JSON.stringify(issues)}`);
  }
  const tooManySources = Array.from({ length: 65 }, (_, i) => ({
    id: `s${i}`, title: `Title ${i}`, url: `https://example.com/${i}`, site: "Example",
  }));
  assert.ok(validateContract("AnswerCompileRequest", { ...fixture.base_request, sources: tooManySources }).length);
  const tooManyEntities = Array.from({ length: 65 }, (_, i) => ({
    id: `e${i}`, name: `Entity ${i}`, category: "Place",
  }));
  assert.ok(validateContract("AnswerCompileRequest", { ...fixture.base_request, entities: tooManyEntities }).length);
});
