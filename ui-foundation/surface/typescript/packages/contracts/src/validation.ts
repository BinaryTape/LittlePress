import { Ajv2020, type ErrorObject, type ValidateFunction } from "ajv/dist/2020.js";

import {
  CalculationContractError,
  CalculationRuntimeError,
  LOCAL_CALCULATION_CAPABILITY,
  calculationFunctionDefinition,
  calculationFunctionsV1,
  checkCalculationFunctionCall,
  evaluateCalculationFunctionCall,
  type CalculationFunctionCall,
} from "./calculations.js";
import type {
  CatalogManifest,
  ActionEvent,
  HostAction,
  AnswerCompileRequest,
  GenerateRequest,
  GenerationEvent,
  JsonObject,
  SurfaceArtifact,
  SurfaceIR,
  SurfaceUpdate,
} from "./contracts.js";
import { bindingIssues } from "./bindings.js";
import { validDisplayText, validImageReference, validLinkReference } from "./hostValues.js";
import { a2uiEnvelopeSchemas } from "./generated/a2uiEnvelopeSchemas.js";
import { foundationContractSchema } from "./generated/foundationContractSchema.js";

export type ContractName =
  | "GenerateRequest"
  | "AnswerCompileRequest"
  | "SurfaceUpdate"
  | "SurfaceArtifact"
  | "GenerationEvent"
  | "GenerationError"
  | "ActionEvent"
  | "ActionOutcome"
  | "CatalogManifest"
  | "AuthoringDocument"
  | "SurfaceIR";

/** `code` is present on the checks that name their own failure; schema issues omit it. */
export type ContractIssue = { path: string; message: string; code?: string };

// JSON Schema formats remain annotations at this contract layer. Product-specific
// validation profiles and Host business validation enforce email/phone/etc.
const AJV_OPTIONS = {
  allErrors: true,
  strict: true,
  strictSchema: false,
  validateFormats: false,
  allowUnionTypes: true,
} as const;
const ajv = new Ajv2020(AJV_OPTIONS);
const payloadSchemaAjv = new Ajv2020(AJV_OPTIONS);
payloadSchemaAjv.removeKeyword("id");
const validators = new Map<ContractName, ValidateFunction>();

const A2UI_MESSAGE_LIST_URI = "https://a2ui.org/specification/v1_0/json/agent_to_renderer_list.json";
const A2UI_CATALOG_ALIAS_URI = "https://a2ui.org/specification/v1_0/catalog.json";
const permissiveA2uiCatalog = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: A2UI_CATALOG_ALIAS_URI,
  protocolVersion: "1.0",
  catalogId: "littlepress.ai:foundation-envelope",
  $defs: {
    anyComponent: {
      type: "object",
      required: ["component"],
      properties: { component: { type: "string" } },
      additionalProperties: true,
    },
    anyFunction: {
      type: "object",
      required: ["call"],
      properties: { call: { type: "string", not: { const: "@index" } } },
      additionalProperties: true,
    },
  },
} as const;
const a2uiAjv = new Ajv2020({ allErrors: true, strict: false, validateFormats: false });
for (const schema of a2uiEnvelopeSchemas) a2uiAjv.addSchema(schema);
a2uiAjv.addSchema(permissiveA2uiCatalog);
const a2uiMessageListSchema = a2uiAjv.getSchema(A2UI_MESSAGE_LIST_URI);
if (!a2uiMessageListSchema) throw new Error("Pinned A2UI message-list schema is unavailable.");
const validateA2uiMessages: ValidateFunction = a2uiMessageListSchema;

function validatorFor(name: ContractName): ValidateFunction {
  const existing = validators.get(name);
  if (existing) return existing;
  const validate = ajv.compile({
    $schema: foundationContractSchema.$schema,
    $ref: `#/$defs/${name}`,
    $defs: foundationContractSchema.$defs,
  });
  validators.set(name, validate);
  return validate;
}

function schemaIssues(errors: ErrorObject[] | null | undefined): ContractIssue[] {
  return (errors ?? []).map((error) => ({
    path: error.instancePath || "<root>",
    message: error.message ?? error.keyword,
  }));
}

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function surfaceIrIssues(ir: SurfaceIR): ContractIssue[] {
  const ids: string[] = [];
  for (const [index, component] of ir.components.entries()) {
    if (typeof component.id !== "string" || !component.id) {
      return [{ path: `/components/${index}/id`, message: "must be a non-empty string" }];
    }
    if (typeof component.component !== "string" || !component.component) {
      return [{ path: `/components/${index}/component`, message: "must be a non-empty string" }];
    }
    ids.push(component.id);
  }
  if (new Set(ids).size !== ids.length) return [{ path: "/components", message: "component ids must be unique" }];
  if (ids.filter((id) => id === "root").length !== 1) {
    return [{ path: "/components", message: "exactly one root component is required" }];
  }
  const known = new Set(ids);
  for (const [index, component] of ir.components.entries()) {
    const children = component.children;
    const references = Array.isArray(children)
      ? children.filter((child): child is string => typeof child === "string")
      : isRecord(children) && typeof children.componentId === "string"
        ? [children.componentId]
        : [];
    const missing = references.find((child) => !known.has(child));
    if (missing) return [{ path: `/components/${index}/children`, message: `missing component ${missing}` }];
  }
  return [];
}

function semanticIssues(name: ContractName, payload: unknown): ContractIssue[] {
  if (name === "AnswerCompileRequest") {
    // Same budgets as the Python model, in UTF-8 bytes.
    const request = payload as AnswerCompileRequest;
    const encoder = new TextEncoder();
    if (encoder.encode(request.answer).length > 200 * 1024) {
      return [{ path: "/answer", code: "answer_size", message: "answer exceeds 200 KiB of UTF-8" }];
    }
    if (encoder.encode(JSON.stringify(request)).length > 1024 * 1024) {
      return [{ path: "<root>", code: "input_size", message: "request JSON exceeds 1 MiB" }];
    }
    const actions = request.actions ?? [];
    const names = actions.map((action) => action.name);
    if (new Set(names).size !== names.length) return [{ path: "/actions", message: "action names must be unique" }];
    const exports = request.exports ?? [];
    if (new Set(exports).size !== exports.length) return [{ path: "/exports", message: "export paths must be unique" }];
    for (const [index, action] of actions.entries()) {
      const validatePayload = payloadValidator(action.payload_schema);
      if (typeof validatePayload === "string") {
        return [{ path: `/actions/${index}/payload_schema`, message: validatePayload }];
      }
      if (action.payload_schema.type !== "object" || action.payload_schema.additionalProperties !== false ||
          !isRecord(action.payload_schema.properties)) {
        return [{ path: `/actions/${index}/payload_schema`, message: "must be a closed object schema" }];
      }
    }
    const sources = request.sources ?? [];
    const sourceIds = sources.map((source) => source.id);
    if (new Set(sourceIds).size !== sourceIds.length) {
      return [{ path: "/sources", message: "source ids must be unique" }];
    }
    for (const [index, source] of sources.entries()) {
      const kind = source.kind ?? "web";
      if (validDisplayText(source.title, 200) === null) {
        return [{ path: `/sources/${index}/title`, message: "source title must contain visible text" }];
      }
      if (typeof source.site === "string" && validDisplayText(source.site, 120) === null) {
        return [{ path: `/sources/${index}/site`, message: "source site must contain visible text" }];
      }
      if (typeof source.excerpt === "string" && validDisplayText(source.excerpt, 500) === null) {
        return [{ path: `/sources/${index}/excerpt`, message: "source excerpt must contain visible text" }];
      }
      if (typeof source.url === "string" && !validLinkReference(source.url)) {
        return [{ path: `/sources/${index}/url`, message: "source url must be a valid absolute link target" }];
      }
      if (typeof source.favicon_url === "string" && !validImageReference(source.favicon_url)) {
        return [{ path: `/sources/${index}/favicon_url`, message: "source favicon_url must be an HTTP, HTTPS, or image data URL" }];
      }
      if (typeof source.path === "string" && validDisplayText(source.path, 400) === null) {
        return [{ path: `/sources/${index}/path`, message: "source path must contain visible text" }];
      }
      if (typeof source.file_name === "string" && validDisplayText(source.file_name, 200) === null) {
        return [{ path: `/sources/${index}/file_name`, message: "source file_name must contain visible text" }];
      }
      if (typeof source.preview === "string") {
        if (validDisplayText(source.preview, 4000) === null) {
          return [{ path: `/sources/${index}/preview`, message: "source preview must contain visible text" }];
        }
        const normalizedPreview = source.preview.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
        const trimmedPreview = normalizedPreview.endsWith("\n") ? normalizedPreview.slice(0, -1) : normalizedPreview;
        if (trimmedPreview.split("\n").length > 40) {
          return [{ path: `/sources/${index}/preview`, message: "source preview must contain at most 40 lines" }];
        }
      }
      const hasUrl = typeof source.url === "string";
      const hasSite = typeof source.site === "string";
      const hasPath = typeof source.path === "string";
      const hasLineStart = typeof source.line_start === "number";
      const hasLineEnd = typeof source.line_end === "number";
      const hasPreview = typeof source.preview === "string";
      const hasPreviewStart = typeof source.preview_start_line === "number";
      const hasFileName = typeof source.file_name === "string";
      if (kind === "web") {
        if (!hasUrl) {
          return [{ path: `/sources/${index}/url`, message: "web source requires url" }];
        }
        if (!hasSite) {
          return [{ path: `/sources/${index}/site`, message: "web source requires site" }];
        }
        if (hasPath || hasLineStart || hasLineEnd || hasPreview || hasPreviewStart || hasFileName) {
          return [{ path: `/sources/${index}`, message: "web source may not set code or file fields" }];
        }
      } else if (kind === "code") {
        if (!hasPath) {
          return [{ path: `/sources/${index}/path`, message: "code source requires path" }];
        }
        if (!hasLineStart) {
          return [{ path: `/sources/${index}/line_start`, message: "code source requires line_start" }];
        }
        if (hasLineEnd && source.line_end! < source.line_start!) {
          return [{ path: `/sources/${index}/line_end`, message: "code source line_end must be >= line_start" }];
        }
        if (hasPreview !== hasPreviewStart) {
          return [{ path: `/sources/${index}/preview_start_line`, message: "code source preview and preview_start_line must be provided together" }];
        }
        if (hasFileName) {
          return [{ path: `/sources/${index}/file_name`, message: "code source may not set file_name" }];
        }
      } else if (kind === "file") {
        if (!hasFileName) {
          return [{ path: `/sources/${index}/file_name`, message: "file source requires file_name" }];
        }
        if (hasLineStart || hasLineEnd || hasPreview || hasPreviewStart) {
          return [{ path: `/sources/${index}`, message: "file source may not set code line or preview fields" }];
        }
      }
    }
    const entities = request.entities ?? [];
    const entityIds = entities.map((entity) => entity.id);
    if (new Set(entityIds).size !== entityIds.length) {
      return [{ path: "/entities", message: "entity ids must be unique" }];
    }
    for (const [index, entity] of entities.entries()) {
      if (validDisplayText(entity.name, 120) === null) {
        return [{ path: `/entities/${index}/name`, message: "entity name must contain visible text" }];
      }
      if (validDisplayText(entity.category, 60) === null) {
        return [{ path: `/entities/${index}/category`, message: "entity category must contain visible text" }];
      }
      if (typeof entity.subtitle === "string" && validDisplayText(entity.subtitle, 200) === null) {
        return [{ path: `/entities/${index}/subtitle`, message: "entity subtitle must contain visible text" }];
      }
      for (const [fieldIndex, field] of (entity.fields ?? []).entries()) {
        if (validDisplayText(field.label, 80) === null) {
          return [{ path: `/entities/${index}/fields/${fieldIndex}/label`, message: "entity field label must contain visible text" }];
        }
        if (validDisplayText(field.value, 240) === null) {
          return [{ path: `/entities/${index}/fields/${fieldIndex}/value`, message: "entity field value must contain visible text" }];
        }
      }
      if (typeof entity.image_url === "string" && !validImageReference(entity.image_url)) {
        return [{ path: `/entities/${index}/image_url`, message: "entity image_url must be an HTTP, HTTPS, or image data URL" }];
      }
      if (typeof entity.url === "string" && !validLinkReference(entity.url)) {
        return [{ path: `/entities/${index}/url`, message: "entity url must be a valid absolute link target" }];
      }
    }
    return [];
  }
  if (name === "SurfaceUpdate") {
    // Same rules as the Python model: a later revision, and only updates of this surface.
    const update = payload as SurfaceUpdate;
    if (!validateA2uiMessages(update.messages)) {
      return schemaIssues(validateA2uiMessages.errors).map((issue) => ({
        path: `/messages${issue.path === "<root>" ? "" : issue.path}`,
        message: issue.message,
      }));
    }
    if (update.revision <= update.base_revision) {
      return [{ path: "/revision", message: "revision must be greater than base_revision" }];
    }
    for (const [index, message] of update.messages.entries()) {
      const operations = Object.keys(message).filter((key) => key !== "version");
      if (operations.length !== 1 || !["updateComponents", "updateDataModel"].includes(operations[0])) {
        return [{ path: `/messages/${index}`, message: "an update holds only updateComponents or updateDataModel" }];
      }
      const body = message[operations[0]];
      if (!isRecord(body) || body.surfaceId !== update.surface_id) {
        return [{ path: `/messages/${index}`, message: "update message targets a different surface_id" }];
      }
    }
    return [];
  }
  if (name === "GenerateRequest") {
    const request = payload as GenerateRequest;
    const material = request.data;
    if (!(typeof request.answer === "string" && request.answer.trim()) &&
        (material === undefined || material === null ||
         (typeof material === "string" && !material.trim()) ||
         (Array.isArray(material) && !material.length) ||
         (isRecord(material) && !Object.keys(material).length))) {
      return [{ path: "/data", code: "missing_material", message: "answer or data must contain material" }];
    }
    if (!request.question.trim()) return [{path:"/question",code:"missing_question",message:"question must contain text"}];
    try {
      if (new TextEncoder().encode(JSON.stringify(request)).length > 1024 * 1024) return [{path:"<root>",code:"input_size",message:"request JSON exceeds 1 MiB"}];
    } catch (error) {
      return [{path:"/data",code:error instanceof RangeError ? "input_depth" : "invalid_json",message:"data must contain finite JSON within 200 layers"}];
    }
    const stack: [unknown, number][] = [[request, 0]];
    while (stack.length) {
      const [value, depth] = stack.pop()!;
      if (Array.isArray(value) || isRecord(value)) {
        if (depth >= 200) return [{path: "/data", code: "input_depth", message: "JSON container depth exceeds 200"}];
        if (isRecord(value) && ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return [{path:"/data",code:"invalid_json",message:"data must contain JSON objects"}];
        for (const [key,child] of Object.entries(value)) {
          if (!(depth === 0 && ["answer","data","instructions"].includes(key) && child === undefined)) stack.push([child,depth+1]);
        }
      } else if ((typeof value === "number" && !Number.isFinite(value)) ||
                 (value !== null && !["string", "number", "boolean"].includes(typeof value))) {
        return [{path: "/data", code: "invalid_json", message: "data must contain finite JSON values"}];
      }
    }
    if (new Set(request.render_target.capabilities).size !== request.render_target.capabilities.length) {
      return [{ path: "/render_target/capabilities", message: "capabilities must be unique" }];
    }
    const names = request.actions.allowed.map((action) => action.name);
    if (new Set(names).size !== names.length) return [{ path: "/actions/allowed", message: "action names must be unique" }];
    const hostComponents = request.render_target.host_components ?? [];
    if (new Set(hostComponents.map((component) => component.name)).size !== hostComponents.length) {
      return [{ path: "/render_target/host_components", message: "host component names must be unique" }];
    }
    for (const [index, component] of hostComponents.entries()) {
      if (validDisplayText(component.summary, 160) === null) {
        return [{ path: `/render_target/host_components/${index}/summary`, message: "host component summary must contain visible text" }];
      }
      if (validDisplayText(component.fallback_text, 200) === null) {
        return [{ path: `/render_target/host_components/${index}/fallback_text`, message: "host component fallback_text must contain visible text" }];
      }
      const undeclaredAction = component.actions.find((action) => !names.includes(action));
      if (undeclaredAction) return [{ path: `/render_target/host_components/${index}/actions`, message: `${undeclaredAction} is not allowed` }];
      // A Host component never sits in a list row, so it has no item to read.
      const itemBound = component.actions.find((name) => Object.values(
        request.actions.allowed.find((action) => action.name === name)?.payload_bindings ?? {},
      ).some((binding) => binding.source === "item"));
      if (itemBound) return [{ path: `/render_target/host_components/${index}/actions`, message: `${itemBound} reads a list item, which a Host component cannot` }];
    }
    if (new Set(request.actions.required).size !== request.actions.required.length) {
      return [{ path: "/actions/required", message: "required action names must be unique" }];
    }
    const undeclared = request.actions.required.find((action) => !names.includes(action));
    if (undeclared) return [{ path: "/actions/required", message: `${undeclared} is not allowed` }];
    for (const [index, action] of request.actions.allowed.entries()) {
      const validatePayload = payloadValidator(action.payload_schema);
      if (typeof validatePayload === "string") {
        return [{ path: `/actions/allowed/${index}/payload_schema`, message: validatePayload }];
      }
      if (action.payload_schema.type !== "object" || action.payload_schema.additionalProperties !== false) {
        return [{ path: `/actions/allowed/${index}/payload_schema`, message: "must be a closed object schema" }];
      }
      const properties = isRecord(action.payload_schema.properties) ? action.payload_schema.properties : {};
      const required = Array.isArray(action.payload_schema.required)
        ? action.payload_schema.required.filter((entry): entry is string => typeof entry === "string")
        : [];
      const unknownBindings = Object.keys(action.payload_bindings)
        .filter((field) => !Object.hasOwn(properties, field)).sort(codePointOrder);
      if (unknownBindings.length) return [{
        path: `/actions/allowed/${index}/payload_bindings`,
        message: `action bindings are absent from payload_schema: ${unknownBindings.join(", ")}`,
      }];
      const missingBindings = required
        .filter((field) => !Object.hasOwn(action.payload_bindings, field)).sort(codePointOrder);
      if (missingBindings.length) return [{
        path: `/actions/allowed/${index}/payload_bindings`,
        message: `required action payload fields need bindings: ${missingBindings.join(", ")}`,
      }];
      for (const [field, binding] of Object.entries(action.payload_bindings)) {
        if (binding.path && (!binding.path.startsWith("/") || /~(?![01])/u.test(binding.path))) {
          return [{ path: `/actions/allowed/${index}/payload_bindings/${field}/path`, message: "must be an RFC 6901 pointer" }];
        }
        if (binding.source === "item" && !binding.path) {
          return [{ path: `/actions/allowed/${index}/payload_bindings/${field}/path`, message: "item binding must target a field" }];
        }
      }
    }
  }
  if (name === "SurfaceIR") return surfaceIrIssues(payload as SurfaceIR);
  if (name === "CatalogManifest") {
    const catalog = payload as CatalogManifest;
    const names = catalog.components.map((component) => component.name);
    if (new Set(names).size !== names.length) return [{ path: "/components", message: "component names must be unique" }];
    for (const [index, component] of catalog.components.entries()) {
      try {
        ajv.compile(component.props_schema);
      } catch {
        return [{ path: `/components/${index}/props_schema`, message: "must be valid JSON Schema" }];
      }
    }
  }
  if (name === "SurfaceArtifact") {
    const artifact = payload as SurfaceArtifact;
    if (!validateA2uiMessages(artifact.messages)) {
      return schemaIssues(validateA2uiMessages.errors).map((issue) => ({
        path: `/messages${issue.path === "<root>" ? "" : issue.path}`,
        message: issue.message,
      }));
    }
    if (
      artifact.protocol.version !== "v1.0"
      || artifact.protocol.schema !== "agent_to_renderer"
      || artifact.protocol.schema_commit !== "05437cb7283a5f6e09eec4c4cd627d3f88072e48"
      || artifact.protocol.media_type !== "application/a2ui+json"
    ) {
      return [{ path: "/protocol", message: "must match the pinned A2UI protocol" }];
    }
    const create = artifact.messages[0]?.createSurface;
    if (!isRecord(create) || create.surfaceId !== artifact.surface_id) {
      return [{ path: "/messages/0", message: "must create the declared surface_id" }];
    }
    if (create.catalogId !== artifact.catalog.id) {
      return [{ path: "/messages/0/createSurface/catalogId", message: "must match the declared catalog" }];
    }
    for (const [index, message] of artifact.messages.entries()) {
      for (const [operation, body] of Object.entries(message)) {
        if (operation === "version" || !isRecord(body)) continue;
        if (body.surfaceId !== undefined && body.surfaceId !== artifact.surface_id) {
          return [{ path: `/messages/${index}/${operation}/surfaceId`, message: "must match the declared surface_id" }];
        }
      }
    }
  }
  if (name === "GenerationEvent") {
    const event = payload as GenerationEvent;
    if ((event.event === "surface" || event.event === "completed") && !event.artifact) {
      return [{ path: "/artifact", message: `${event.event} requires an artifact` }];
    }
    if (event.event === "failed" && !event.error) return [{ path: "/error", message: "failed requires an error" }];
    if (event.event !== "failed" && event.error) return [{ path: "/error", message: "only failed may carry an error" }];
    if (event.artifact && (event.artifact.request_id !== event.request_id || event.artifact.run_id !== event.run_id)) {
      return [{ path: "/artifact", message: "correlation ids must match the event" }];
    }
    if (event.artifact) {
      const artifactIssues = semanticIssues("SurfaceArtifact", event.artifact);
      if (artifactIssues.length) {
        return artifactIssues.map((issue) => ({
          path: `/artifact${issue.path === "<root>" ? "" : issue.path}`,
          message: issue.message,
        }));
      }
    }
  }
  return [];
}

export function validateContract(name: ContractName, payload: unknown): ContractIssue[] {
  const validate = validatorFor(name);
  if (!validate(payload)) return schemaIssues(validate.errors);
  return semanticIssues(name, payload);
}

export function validateActionEvent(action: HostAction, event: ActionEvent): ContractIssue[] {
  const eventIssues = validateContract("ActionEvent", event);
  if (eventIssues.length) return eventIssues;
  if (event.action_name !== action.name) {
    return [{ path: "/action_name", message: `must match ${action.name}` }];
  }
  return validateHostActionPayload(action, event.payload);
}

export function validateHostActionPayload(
  action: HostAction,
  payload: JsonObject,
): ContractIssue[] {
  const validatePayload = payloadValidator(action.payload_schema);
  if (typeof validatePayload === "string") {
    return [{ path: "/payload", code: "invalid_payload_schema", message: "registered action payload_schema is invalid" }];
  }
  try {
    return validatePayload(payload) ? [] : schemaIssues(validatePayload.errors);
  } catch (error) {
    // A backstop: request validation refuses loops that recurse forever, but a loop that slipped
    // past it, or a payload nested deeper than the stack, still must not throw.
    if (error instanceof RangeError) return [{ path: "/payload", code: "invalid_payload_schema", message: "evaluating the registered action payload_schema recursed too deeply" }];
    throw error;
  }
}

// Subschema keywords of JSON Schema 2020-12, as Python's `referencing` reads them.
const ONE_SUBSCHEMA = new Set([
  "additionalProperties", "contains", "contentSchema", "else", "if", "items", "not",
  "propertyNames", "then", "unevaluatedItems", "unevaluatedProperties",
]);
const SUBSCHEMA_LISTS = new Set(["allOf", "anyOf", "oneOf", "prefixItems"]);
const SUBSCHEMA_MAPS = new Set(["dependentSchemas", "patternProperties", "properties", "$defs", "definitions"]);
const UNEVALUATED_MAPS = new Set(["$defs", "definitions"]);
// Keywords that apply their subschema to the same value. A loop made only of these and `$ref`
// never reaches a smaller value, so evaluating it recurses forever. Every other subschema keyword
// applies to a property, an item or a property name.
const IN_PLACE = new Set(["allOf", "anyOf", "oneOf", "not", "if", "then", "else", "dependentSchemas"]);

/** Code point order, as Python sorts strings (JavaScript's own key order puts integer-like keys first). */
function codePointOrder(left: string, right: string): number {
  const a = [...left], b = [...right];
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const difference = a[index]!.codePointAt(0)! - b[index]!.codePointAt(0)!;
    if (difference) return difference;
  }
  return a.length - b.length;
}

const sortedEntries = (value: JsonObject): [string, unknown][] => Object.entries(value).sort(([left], [right]) => codePointOrder(left, right));

/**
 * Each subschema below `schema` in code point key order, and whether it applies in place;
 * `unevaluated` adds `$defs` entries. Python visits the same order, so both report the same first problem.
 */
function subschemas(schema: unknown, unevaluated: boolean): [unknown, boolean][] {
  if (!isRecord(schema)) return [];
  const found: [unknown, boolean][] = [];
  for (const [key, value] of sortedEntries(schema)) {
    const inPlace = IN_PLACE.has(key);
    if (ONE_SUBSCHEMA.has(key)) found.push([value, inPlace]);
    else if (SUBSCHEMA_LISTS.has(key) && Array.isArray(value)) {
      for (const item of value) found.push([item, inPlace]);
    }
    else if (SUBSCHEMA_MAPS.has(key) && (unevaluated || !UNEVALUATED_MAPS.has(key)) && isRecord(value)) {
      for (const [, item] of sortedEntries(value)) found.push([item, inPlace]);
    }
  }
  return found;
}

// Explicit limits, the same in Python, well inside what either evaluator can follow.
const MAX_SCHEMA_DEPTH = 32;
const MAX_IN_PLACE_STEPS = 32;
const MAX_SCHEMA_NODES = 2_000;
const JSON_SCHEMA_2020_12 = new Set([
  "https://json-schema.org/draft/2020-12/schema",
  "https://json-schema.org/draft/2020-12/schema#",
]);
const UNSUPPORTED_DIALECT = "payload_schema only supports JSON Schema 2020-12. Convert the schema to 2020-12; omit $schema only if it already follows 2020-12.";
const TOO_MANY_SCHEMA_NODES = "payload_schema must contain at most 2000 schema nodes.";

/** Keyword nesting in every schema tree, including reference targets. */
function depthProblem(locations: [unknown, string[]][]): string | undefined {
  const depths = new Map<string, number>();
  for (const [current, path] of [...locations].sort((left, right) => left[1].length - right[1].length)) {
    const depth = depths.get(pointer(path)) ?? 0;
    if (depth > MAX_SCHEMA_DEPTH) return `nests subschemas more than ${MAX_SCHEMA_DEPTH} levels deep`;
    for (const [, childPath] of childrenAt(current, path, true)) depths.set(pointer(childPath), depth + 1);
  }
  return undefined;
}

// Keywords that name or look up a schema by URI. A payload schema refers to its parts only by a
// JSON Pointer from its own root, so none of them is accepted.
const URI_KEYWORDS = ["$id", "$anchor", "$dynamicRef", "$dynamicAnchor"];
const ONLY_LOCAL_REFERENCES = "may only use local references such as #/$defs/Name; $id and $anchor are not supported";
const isLocalReference = (reference: unknown) => typeof reference === "string" && (reference === "#" || reference.startsWith("#/"));
const missing = Symbol("missing");

/** The value a local `#/...` reference points to: percent-decoded, then a JSON Pointer with `~1` and `~0` escapes. */
function resolvePointer(schema: JsonObject, reference: string): unknown {
  const resolved = resolvePointerLocation(schema, reference);
  return resolved === missing ? missing : resolved.value;
}

/** A local reference's value and canonical JSON Pointer tokens. */
function resolvePointerLocation(schema: JsonObject, reference: string): { value: unknown; path: string[] } | typeof missing {
  let node: unknown = schema, pointer: string;
  try {
    pointer = decodeURIComponent(reference.slice(1));
  } catch {
    return missing;
  }
  const path: string[] = [];
  for (const raw of pointer ? pointer.slice(1).split("/") : []) {
    const token = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    if (Array.isArray(node) && /^(0|[1-9][0-9]*)$/u.test(token) && Number(token) < node.length) node = node[Number(token)];
    else if (isRecord(node) && Object.hasOwn(node, token)) node = node[token];
    else return missing;
    path.push(token);
  }
  return { value: node, path };
}

const escapePointerToken = (token: string): string => token.replaceAll("~", "~0").replaceAll("/", "~1");
const pointer = (path: string[]): string => `#${path.map((token) => `/${escapePointerToken(token)}`).join("")}`;

/** Direct subschemas with their JSON locations. */
function childrenAt(schema: unknown, path: string[], unevaluated: boolean): [unknown, string[]][] {
  if (!isRecord(schema)) return [];
  const found: [unknown, string[]][] = [];
  for (const [key, value] of sortedEntries(schema)) {
    if (ONE_SUBSCHEMA.has(key)) found.push([value, [...path, key]]);
    else if (SUBSCHEMA_LISTS.has(key) && Array.isArray(value)) {
      for (const [index, item] of value.entries()) found.push([item, [...path, key, String(index)]]);
    } else if (SUBSCHEMA_MAPS.has(key) && (unevaluated || !UNEVALUATED_MAPS.has(key)) && isRecord(value)) {
      for (const [name, item] of sortedEntries(value)) found.push([item, [...path, key, name]]);
    }
  }
  return found;
}

/** Schema nodes by JSON location, including targets reached through a local reference. */
function schemaLocations(schema: JsonObject): [unknown, string[]][] {
  const pending: [unknown, string[]][] = [[schema, []]];
  const found: [unknown, string[]][] = [];
  const seen = new Set<string>();
  for (const [current, path] of pending) {
    const location = pointer(path);
    if (seen.has(location)) continue;
    seen.add(location);
    found.push([current, path]);
    if (found.length > MAX_SCHEMA_NODES) break;
    if (isRecord(current) && isLocalReference(current.$ref)) {
      const target = resolvePointerLocation(schema, current.$ref as string);
      if (target !== missing) pending.push([target.value, target.path]);
    }
    for (const child of childrenAt(current, path, true)) pending.push(child);
  }
  return found;
}

/** Size and dialect checks that run before Ajv parses or compiles the schema. */
function payloadSchemaPreflightProblem(schema: JsonObject): string | undefined {
  const locations = schemaLocations(schema);
  if (locations.length > MAX_SCHEMA_NODES) return TOO_MANY_SCHEMA_NODES;
  const depth = depthProblem(locations);
  if (depth) return depth;
  for (const [current, path] of locations) {
    if (isRecord(current)) {
      for (const key of ["$recursiveAnchor", "$recursiveRef", "dependencies"]) {
        if (Object.hasOwn(current, key)) return `${UNSUPPORTED_DIALECT} Found at ${pointer([...path, key])}.`;
      }
    }
    if (isRecord(current) && Object.hasOwn(current, "$schema") && !JSON_SCHEMA_2020_12.has(current.$schema as string)) {
      return `${UNSUPPORTED_DIALECT} Found at ${pointer([...path, "$schema"])}.`;
    }
  }
  return undefined;
}

function invalidPayloadSchemaProblem(schema: JsonObject): string | undefined {
  const locations = schemaLocations(schema);
  // Meta-check each disconnected schema tree once, including referenced extensions.
  const children = new Set<string>();
  for (const [current, path] of locations) {
    for (const [, childPath] of childrenAt(current, path, true)) children.add(pointer(childPath));
  }
  const problems: [string, string][] = [];
  for (const [current, path] of locations) {
    if (children.has(pointer(path)) || (!isRecord(current) && typeof current !== "boolean")) continue;
    if (!payloadSchemaAjv.validateSchema(current)) {
      for (const error of payloadSchemaAjv.errors ?? []) {
        problems.push([pointer(path) + error.instancePath, error.keyword]);
      }
    }
  }
  // validateFormats is off for instance formats. Patterns still need to compile before use.
  for (const [current, path] of locations) {
    if (!isRecord(current)) continue;
    const patterns: [unknown, string[]][] = [[current.pattern, [...path, "pattern"]]];
    if (isRecord(current.patternProperties)) {
      patterns.push(...sortedEntries(current.patternProperties).map(([key]): [unknown, string[]] => [key, [...path, "patternProperties"]]));
    }
    for (const [pattern, patternPath] of patterns) {
      if (typeof pattern !== "string") continue;
      try { new RegExp(pattern, "u"); }
      catch { problems.push([pointer(patternPath), "format"]); }
    }
  }
  problems.sort(([leftPath, leftRule], [rightPath, rightRule]) => codePointOrder(leftPath, rightPath) || codePointOrder(leftRule, rightRule));
  const first = problems[0];
  return first ? `is not valid JSON Schema at ${first[0]}: failed the '${first[1]}' rule` : undefined;
}

/**
 * Why a payload schema cannot be evaluated on its own, or undefined. A `$ref` is either `#` or a JSON
 * Pointer from the schema's own root, and `$id`, `$anchor`, `$dynamicRef` and `$dynamicAnchor` are
 * refused anywhere. Every `$ref` that evaluation reaches must point to a schema, and a `$ref` loop must
 * pass through a property or an item. This mirrors Python's check word for word.
 */
function referenceProblem(schema: JsonObject): string | undefined {
  for (const [current] of schemaLocations(schema)) {
    if (isRecord(current) && (URI_KEYWORDS.some((key) => Object.hasOwn(current, key)) || (Object.hasOwn(current, "$ref") && !isLocalReference(current.$ref)))) {
      return ONLY_LOCAL_REFERENCES;
    }
  }
  // Walk what evaluation reaches, in Python's order, recording in-place successors.
  const reached: unknown[] = [schema], inPlace = new Map<unknown, unknown[]>();
  for (const node of reached) {
    if (inPlace.has(node)) continue;
    const successors: unknown[] = [];
    inPlace.set(node, successors);
    if (!isRecord(node)) continue;
    if (typeof node.$ref === "string") {
      const target = resolvePointer(schema, node.$ref);
      if (target === missing) return `reference ${JSON.stringify(node.$ref)} cannot be resolved inside the schema; use a local #/$defs reference`;
      if (!isRecord(target) && typeof target !== "boolean") return `reference ${JSON.stringify(node.$ref)} does not point to a schema`;
      successors.push(target);
      reached.push(target);
    }
    for (const [child, appliesInPlace] of subschemas(node, false)) {
      if (appliesInPlace) successors.push(child);
      reached.push(child);
    }
  }
  if (hasCycle(inPlace)) return "has a $ref cycle that never reaches a property or array item, so it cannot be evaluated";
  return longestPath(inPlace) > MAX_IN_PLACE_STEPS ? `chains more than ${MAX_IN_PLACE_STEPS} $ref and in-place keyword steps` : undefined;
}

/** The most edges on one path of an acyclic graph (an iterative depth-first search). */
function longestPath(successors: Map<unknown, unknown[]>): number {
  const longest = new Map<unknown, number>();
  for (const start of successors.keys()) {
    if (longest.has(start)) continue;
    const stack: [unknown, number][] = [[start, 0]];
    while (stack.length) {
      const top = stack[stack.length - 1]!, children = successors.get(top[0]) ?? [];
      if (top[1] >= children.length) {
        longest.set(top[0], Math.max(0, ...children.map((child) => 1 + longest.get(child)!)));
        stack.pop();
        continue;
      }
      const child = children[top[1]++];
      if (!longest.has(child)) stack.push([child, 0]);
    }
  }
  return Math.max(0, ...longest.values());
}

/** Whether the directed graph has a cycle (an iterative depth-first search). */
function hasCycle(successors: Map<unknown, unknown[]>): boolean {
  const finished = new Map<unknown, boolean>(); // false while on the current path
  for (const start of successors.keys()) {
    if (finished.has(start)) continue;
    finished.set(start, false);
    const stack: [unknown, number][] = [[start, 0]];
    while (stack.length) {
      const top = stack[stack.length - 1]!, children = successors.get(top[0]) ?? [];
      if (top[1] >= children.length) {
        finished.set(top[0], true);
        stack.pop();
        continue;
      }
      const child = children[top[1]++];
      if (!finished.has(child)) {
        finished.set(child, false);
        stack.push([child, 0]);
      } else if (finished.get(child) === false) return true;
    }
  }
  return false;
}

const payloadValidators = new WeakMap<object, ValidateFunction | string>();

/**
 * A registered payload schema, compiled on its own: nothing is preloaded or fetched, so every
 * `$ref` it evaluates must resolve inside the schema itself. A string says why the schema cannot be used.
 */
function payloadValidator(schema: JsonObject): ValidateFunction | string {
  if (!isRecord(schema)) return "must be valid JSON Schema";
  const cached = payloadValidators.get(schema);
  if (cached) return cached;
  let result: ValidateFunction | string;
  try {
    const problem = payloadSchemaPreflightProblem(schema);
    if (problem) result = problem;
    else {
      const invalidSchema = invalidPayloadSchemaProblem(schema);
      if (invalidSchema) result = invalidSchema;
      else {
        let referenceIssue: string | undefined;
        try {
          referenceIssue = referenceProblem(schema);
        } catch {
          referenceIssue = "could not be checked";
        }
        // A Host's own schema is compiled without Ajv's strict mode: strict mode flags style (an
        // untyped nested subschema, a tuple without minItems), not validity, and Python accepts them.
        if (referenceIssue) result = referenceIssue;
        else {
          const compiler = new Ajv2020({ ...AJV_OPTIONS, strict: false, meta: false, validateSchema: false });
          compiler.removeKeyword("id");
          // Empty enum is legal in 2020-12 and rejects every value. Ajv's code generator
          // rejects it instead, so use the public keyword extension API for this case.
          const enumDefinition = compiler.getKeyword("enum");
          if (enumDefinition && typeof enumDefinition === "object" && "code" in enumDefinition) {
            const originalCode = enumDefinition.code;
            compiler.removeKeyword("enum");
            compiler.addKeyword({ ...enumDefinition, code(context) {
              if (Array.isArray(context.schema) && context.schema.length === 0) context.fail();
              else originalCode(context);
            } });
          }
          result = compiler.compile(schema);
        }
      }
    }
  } catch (error) {
    const reference = isRecord(error) && typeof error.missingRef === "string" ? error.missingRef : undefined;
    result = reference === undefined
      ? "must be valid JSON Schema"
      : `reference ${JSON.stringify(reference)} cannot be resolved inside the schema; use a local #/$defs reference`;
  }
  payloadValidators.set(schema, result);
  return result;
}

const commonComponentProperties = new Set([
  "id",
  "component",
  "catalogId",
  "accessibility",
  "metadata",
]);

const missingDataValue = Symbol("missingDataValue");
const formInputComponents = new Set([
  "lp.input-field", "lp.select", "lp.checkbox", "lp.choice-group", "lp.slider",
]);
const dateInputBound = /^([0-9]{4})-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/u;
const timeInputBound = /^((?:[01][0-9]|2[0-3])):([0-5][0-9])(?::([0-5][0-9])(?:\.([0-9]{1,3}))?)?$/u;

function validDateInputBound(value: string): boolean {
  const match = dateInputBound.exec(value);
  if (!match || match[1] === "0000") return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= days[month - 1];
}

function normalizeTimeInputBound(value: string): string | undefined {
  const match = timeInputBound.exec(value);
  if (!match) return undefined;
  return `${match[1]}:${match[2]}:${match[3] ?? "00"}.${(match[4] ?? "").padEnd(3, "0")}`;
}

function normalizeInputBound(value: string, inputType: unknown): string | undefined {
  if (inputType === "date") return validDateInputBound(value) ? value : undefined;
  if (inputType === "time") return normalizeTimeInputBound(value);
  if (inputType === "datetime-local") {
    const separator = value.indexOf("T");
    const date = value.slice(0, separator);
    const time = normalizeTimeInputBound(value.slice(separator + 1));
    return separator > 0 && validDateInputBound(date) && time ? `${date}T${time}` : undefined;
  }
  return undefined;
}

function resolveDataModelPath(dataModel: JsonObject, path: unknown): unknown | typeof missingDataValue {
  if (typeof path !== "string" || !path.startsWith("/") || /~(?![01])/u.test(path)) return missingDataValue;
  let value: unknown = dataModel;
  for (const raw of path.slice(1).split("/")) {
    const token = raw.replace(/~1/gu, "/").replace(/~0/gu, "~");
    if (Array.isArray(value)) {
      if (!/^(?:0|[1-9][0-9]*)$/u.test(token)) return missingDataValue;
      const index = Number(token);
      if (index >= value.length) return missingDataValue;
      value = value[index];
    } else if (isRecord(value) && Object.prototype.hasOwnProperty.call(value, token)) {
      value = value[token];
    } else {
      return missingDataValue;
    }
  }
  return value;
}

function resolvedBinding(ir: SurfaceIR, binding: unknown): unknown | typeof missingDataValue {
  return isRecord(binding) ? resolveDataModelPath(ir.data_model, binding.path) : missingDataValue;
}

function controlOptionsIssue(
  ir: SurfaceIR,
  component: JsonObject,
  index: number,
  bounded: boolean,
): ContractIssue | undefined {
  const value = resolvedBinding(ir, component.options);
  const path = `/components/${index}/options`;
  if (!Array.isArray(value)) return { path, message: "options binding must resolve to an array" };
  if (bounded && (value.length < 1 || value.length > 50)) {
    return { path, message: "choice options must contain 1 to 50 items" };
  }
  const values: string[] = [];
  for (const [optionIndex, option] of value.entries()) {
    if (!isRecord(option)) return { path: `${path}/${optionIndex}`, message: "option must be an object" };
    if (typeof option.value !== "string" || !option.value.trim()) {
      return { path: `${path}/${optionIndex}/value`, message: "option value must be a non-empty string" };
    }
    if (typeof option.label !== "string" || !option.label.trim()) {
      return { path: `${path}/${optionIndex}/label`, message: "option label must be a non-empty string" };
    }
    if (option.disabled !== undefined && typeof option.disabled !== "boolean") {
      return { path: `${path}/${optionIndex}/disabled`, message: "option disabled must be a boolean" };
    }
    const unknown = Object.keys(option).find((key) => key !== "value" && key !== "label" && key !== "disabled");
    if (unknown) return { path: `${path}/${optionIndex}/${unknown}`, message: "option field is unsupported" };
    values.push(option.value);
  }
  if (bounded && new Set(values).size !== values.length) {
    return { path, message: "choice option values must be unique" };
  }
  return undefined;
}

function calculationIssue(ir: SurfaceIR): ContractIssue | undefined {
  const required = ir.renderer_hints.requiredCapabilities;
  const capabilities = Array.isArray(required)
    ? required.filter((item): item is string => typeof item === "string")
    : [];
  let totalCalls = 0;
  let found = false;
  const editablePaths = new Set(ir.components.flatMap((component) =>
    typeof component.valuePath === "string" ? [component.valuePath] : []));
  const visit = (value: unknown, path: string, allowedRoot: boolean): ContractIssue | undefined => {
    if (Array.isArray(value)) {
      for (const [index, child] of value.entries()) {
        const issue = visit(child, `${path}/${index}`, false);
        if (issue) return issue;
      }
      return undefined;
    }
    if (!isRecord(value)) return undefined;
    if (Object.hasOwn(value, "call")) {
      // Placement and type rules below describe local calculations only. A catalog function
      // such as `formatDuration` keeps the catalog schema's own rules, but its argument
      // slots may still carry a calculation.
      const isCalculation = typeof value.call === "string" && calculationFunctionDefinition(value.call) !== undefined;
      if (!isCalculation) {
        if (isRecord(value.args)) {
          for (const [name, child] of Object.entries(value.args)) {
            const issue = visit(child, `${path}/args/${name.replaceAll("~", "~0").replaceAll("/", "~1")}`, true);
            if (issue) return issue;
          }
        }
        return undefined;
      }
      if (!allowedRoot) {
        return { path, code: "invalid_calculation_placement", message: "FunctionCall is only allowed in text or stat values and inside another function's args" };
      }
      found = true;
      try {
        const checked = checkCalculationFunctionCall(
          value,
          path,
          (pointer) => resolveDataModelPath(ir.data_model, pointer),
          editablePaths,
        );
        totalCalls += checked.calls;
        try {
          evaluateCalculationFunctionCall(
            value as CalculationFunctionCall,
            (pointer) => resolveDataModelPath(ir.data_model, pointer),
          );
        } catch (error) {
          if (error instanceof CalculationRuntimeError
            && error.dependencies.size > 0
            && [...error.dependencies].every((dependency) => editablePaths.has(dependency))) return undefined;
          if (error instanceof CalculationRuntimeError) {
            return { path, code: error.code, message: error.message };
          }
          throw error;
        }
      } catch (error) {
        if (error instanceof CalculationContractError) {
          return { path: error.path, code: error.code, message: error.message };
        }
        throw error;
      }
      return undefined;
    }
    for (const [key, child] of Object.entries(value)) {
      const issue = visit(child, `${path}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`, false);
      if (issue) return issue;
    }
    return undefined;
  };
  for (const [index, component] of ir.components.entries()) {
    for (const [key, value] of Object.entries(component)) {
      const allowed = (component.component === "lp.text" && key === "text")
        || (component.component === "lp.stat" && key === "value");
      const issue = visit(value, `/components/${index}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`, allowed);
      if (issue) return issue;
    }
  }
  const usesIntegerProfile = ir.components.some((component) =>
    component.component === "lp.input-field" && component.validation === "integer");
  if (!found && !usesIntegerProfile) return undefined;
  if (!capabilities.includes(LOCAL_CALCULATION_CAPABILITY)) {
    return {
      path: "/renderer_hints/requiredCapabilities",
      code: "missing_calculation_capability",
      message: `FunctionCall values and integer validation require ${LOCAL_CALCULATION_CAPABILITY}.`,
    };
  }
  if (new Set(capabilities).size !== capabilities.length) {
    return { path: "/renderer_hints/requiredCapabilities", code: "duplicate_capability", message: "requiredCapabilities must be unique" };
  }
  if (totalCalls > calculationFunctionsV1.limits.max_calls_per_evaluation) {
    return {
      path: "/components",
      code: "calculation_budget",
      message: `Surface calculations may call at most ${calculationFunctionsV1.limits.max_calls_per_evaluation} functions per evaluation.`,
    };
  }
  return undefined;
}

function controlComponentIssue(ir: SurfaceIR, component: JsonObject, index: number): ContractIssue | undefined {
  const name = component.component;
  const path = `/components/${index}`;
  if (typeof name === "string" && formInputComponents.has(name)
    && (typeof component.valuePath !== "string" || !component.valuePath.startsWith("/data/"))) {
    return { path: `${path}/valuePath`, message: "input fields must bind below /data/" };
  }
  if (name === "lp.input-field") {
    const value = resolveDataModelPath(ir.data_model, component.valuePath);
    if (typeof value !== "string" && !(typeof value === "number" && Number.isFinite(value))) return { path: `${path}/valuePath`, message: "input value must resolve to a string or finite number" };
    if (!isRecord(component.value) || component.value.path !== component.valuePath) {
      return { path: `${path}/value`, message: "input value binding must match valuePath" };
    }
    if (component.rows !== undefined && component.inputType !== "textarea") {
      return { path: `${path}/rows`, message: "rows is only valid for textarea inputs" };
    }
    if (component.validation === "integer" && component.inputType !== "text") {
      return { path: `${path}/validation`, message: "The integer validation profile uses input=\"text\" so incomplete edits remain visible" };
    }
    const integerProfile = component.inputType === "text" && component.validation === "integer";
    const dateTimeBounds = component.inputType === "date" || component.inputType === "time" || component.inputType === "datetime-local";
    if ((component.min !== undefined || component.max !== undefined || component.step !== undefined)
      && !dateTimeBounds && !integerProfile) {
      return { path, message: "min, max, and step are only valid for date/time inputs or the integer validation profile" };
    }
    if (integerProfile) {
      const parsed: Record<string, number> = {};
      for (const key of ["min", "max", "step"] as const) {
        const bound = component[key];
        if (bound === undefined) continue;
        if (typeof bound !== "string" || bound.length > 512 || !/^[+-]?[0-9]+$/u.test(bound)) {
          return { path: `${path}/${key}`, message: `integer input ${key} must be a complete decimal integer string` };
        }
        const number = Number(bound);
        if (!Number.isSafeInteger(number)) return { path: `${path}/${key}`, message: `integer input ${key} must be a safe integer` };
        parsed[key] = number;
      }
      if (parsed.step !== undefined && !(parsed.step > 0)) return { path: `${path}/step`, message: "integer input step must be greater than zero" };
      if (parsed.min !== undefined && parsed.max !== undefined && parsed.min > parsed.max) {
        return { path, message: "integer input minimum must not exceed maximum" };
      }
    } else {
      if (component.step !== undefined) return { path: `${path}/step`, message: "step is only valid for the integer validation profile" };
      for (const key of ["min", "max"] as const) {
        const bound = component[key];
        if (typeof bound === "string" && normalizeInputBound(bound, component.inputType) === undefined) {
          return { path: `${path}/${key}`, message: `input ${key} must use the canonical ${String(component.inputType)} input format` };
        }
      }
      if (typeof component.min === "string" && typeof component.max === "string"
        && normalizeInputBound(component.min, component.inputType)! > normalizeInputBound(component.max, component.inputType)!) {
        return { path, message: "date/time minimum must not exceed maximum" };
      }
    }
  }
  if (name === "lp.select") {
    const value = resolveDataModelPath(ir.data_model, component.valuePath);
    if (typeof value !== "string") return { path: `${path}/valuePath`, message: "select value must resolve to a string" };
    const optionsIssue = controlOptionsIssue(ir, component, index, true);
    if (optionsIssue) return optionsIssue;
    const options = resolvedBinding(ir, component.options) as JsonObject[];
    if (value && !options.some((option) => option.value === value)) {
      return { path: `${path}/valuePath`, message: "select value must be empty or refer to an available option" };
    }
  }
  if (name === "lp.checkbox") {
    if (typeof resolveDataModelPath(ir.data_model, component.valuePath) !== "boolean") {
      return { path: `${path}/valuePath`, message: "checkbox value must resolve to a boolean" };
    }
  }
  if (name === "lp.choice-group") {
    const optionsIssue = controlOptionsIssue(ir, component, index, true);
    if (optionsIssue) return optionsIssue;
    const options = resolvedBinding(ir, component.options) as JsonObject[];
    const available = new Set(options.map((option) => option.value));
    const value = resolveDataModelPath(ir.data_model, component.valuePath);
    if (component.multiple === true) {
      if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
        return { path: `${path}/valuePath`, message: "multiple choice value must resolve to a string array" };
      }
      if (new Set(value).size !== value.length || value.some((item) => !available.has(item))) {
        return { path: `${path}/valuePath`, message: "choice values must refer to available options" };
      }
    } else {
      if (typeof value !== "string") return { path: `${path}/valuePath`, message: "single choice value must resolve to a string" };
      if (value && !available.has(value)) {
        return { path: `${path}/valuePath`, message: "choice value must refer to an available option" };
      }
    }
  }
  if (name === "lp.slider") {
    const value = resolveDataModelPath(ir.data_model, component.valuePath);
    const min = component.min;
    const max = component.max;
    const step = component.step;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return { path: `${path}/valuePath`, message: "slider value must resolve to a finite number" };
    }
    if (typeof min !== "number" || typeof max !== "number" || !(min < max)) {
      return { path, message: "slider min must be less than max" };
    }
    if (typeof step !== "number" || !(step > 0)) return { path: `${path}/step`, message: "slider step must be greater than zero" };
    const quotient = (value - min) / step;
    const aligned = Math.abs(quotient - Math.round(quotient)) <= 1e-9;
    if (value < min || value > max || !aligned) {
      return { path: `${path}/valuePath`, message: "slider value must be in range and aligned to step from min" };
    }
  }
  if (name === "lp.tabs") {
    const children = component.children as unknown[];
    const labels = component.labels as unknown[];
    if (children.length !== labels.length) return { path, message: "tabs children and labels must have the same length" };
    if (typeof component.initialIndex !== "number" || component.initialIndex >= children.length) {
      return { path: `${path}/initialIndex`, message: "tabs initialIndex must refer to an available tab" };
    }
  }
  return undefined;
}

function formGraphIssue(ir: SurfaceIR): ContractIssue | undefined {
  const indexed = new Map(ir.components.map((component, index) => [component.id, { component, index }]));
  for (const [formIndex, form] of ir.components.entries()) {
    if (form.component !== "lp.form") continue;
    const fieldIds = new Set<string>();
    const valuePaths = new Set<string>();
    const pending = Array.isArray(form.children) ? [...form.children] : [];
    const visited = new Set<unknown>();
    while (pending.length) {
      const id = pending.shift();
      if (visited.has(id)) continue;
      visited.add(id);
      const entry = indexed.get(id);
      if (!entry) continue;
      const component = entry.component;
      if (component.component === "lp.form") {
        return { path: `/components/${entry.index}`, message: "forms cannot be nested" };
      }
      if (formInputComponents.has(String(component.component))) {
        const fieldId = String(component.fieldId);
        const valuePath = String(component.valuePath);
        if (fieldIds.has(fieldId)) return { path: `/components/${formIndex}`, message: `form fieldId ${JSON.stringify(fieldId)} is duplicated` };
        if (valuePaths.has(valuePath)) return { path: `/components/${formIndex}`, message: `form valuePath ${JSON.stringify(valuePath)} is duplicated` };
        fieldIds.add(fieldId);
        valuePaths.add(valuePath);
      }
      if (Array.isArray(component.children)) pending.push(...component.children);
    }
  }
  return undefined;
}

function containerTapActionIssue(ir: SurfaceIR): ContractIssue | undefined {
  const staticChildIds = new Set<unknown>();
  const repeatedRowRoots = new Set<unknown>();
  for (const component of ir.components) {
    const children = component.children;
    if (Array.isArray(children)) {
      for (const child of children) if (typeof child === "string") staticChildIds.add(child);
    } else if (isRecord(children) && typeof children.componentId === "string") {
      repeatedRowRoots.add(children.componentId);
    }
    if (typeof component.child === "string") staticChildIds.add(component.child);
  }
  const containerNames = new Set(["lp.card", "LPCard_Default", "lp.stack", "LPStack_Default"]);
  for (const [index, component] of ir.components.entries()) {
    const name = typeof component.component === "string" ? component.component : "";
    if (!containerNames.has(name) || component.tapAction === undefined) continue;
    if (component.id === "root" || !repeatedRowRoots.has(component.id) || staticChildIds.has(component.id)) {
      return {
        path: `/components/${index}/tapAction`,
        message: `${name} tapAction is only allowed on a repeated list row root`,
      };
    }
  }
  return undefined;
}

export function validateSurfaceIrCatalog(
  ir: SurfaceIR,
  catalog: CatalogManifest,
): ContractIssue[] {
  if (ir.catalog.id !== catalog.catalog.id || ir.catalog.version !== catalog.catalog.version) {
    return [{
      path: "/catalog",
      message: "SurfaceIR catalog id and version must match the selected catalog manifest",
    }];
  }
  // Item-relative paths first: they carry the repairable message, and a path the schema
  // now accepts still has to name a field the rows really have.
  const relative = bindingIssues(ir, catalog, ajv);
  if (relative.length) return [relative[0]];
  const calculation = calculationIssue(ir);
  if (calculation) return [calculation];
  const definitions = new Map(catalog.components.map((component) => [component.name, component]));
  for (const [index, component] of ir.components.entries()) {
    const name = typeof component.component === "string" ? component.component : "";
    const definition = definitions.get(name);
    if (!definition) {
      return [{
        path: `/components/${index}/component`,
        message: `component ${JSON.stringify(name)} is not present in catalog ${JSON.stringify(catalog.catalog.id)}`,
      }];
    }
    const props = Object.fromEntries(
      Object.entries(component).filter(([key]) => !commonComponentProperties.has(key)),
    );
    let validateProps: ValidateFunction;
    try {
      validateProps = ajv.compile(definition.props_schema);
    } catch {
      return [{
        path: `/components/${index}`,
        message: `catalog props schema for ${JSON.stringify(name)} is invalid`,
      }];
    }
    if (!validateProps(props)) {
      return schemaIssues(validateProps.errors).map((issue) => ({
        path: `/components/${index}${issue.path === "<root>" ? "" : issue.path}`,
        message: `component ${JSON.stringify(name)} has invalid props: ${issue.message}`,
      }));
    }
    const semanticIssue = controlComponentIssue(ir, component, index);
    if (semanticIssue) return [semanticIssue];
  }
  const graphIssue = formGraphIssue(ir);
  if (graphIssue) return [graphIssue];
  const tapIssue = containerTapActionIssue(ir);
  if (tapIssue) return [tapIssue];
  return [];
}
