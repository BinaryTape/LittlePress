/**
 * Where an item-relative binding path is legal, and what it must resolve to.
 *
 * A binding path that starts with `/` is an absolute JSON Pointer into the data model
 * and can be checked on its own. A path that does not is *item-relative*: it names a
 * field below the row a list template is currently drawing, so it can only be checked
 * once the compiler knows which array that is. This module answers both questions for
 * one SurfaceIR:
 *
 * - which components are drawn inside a list template -- an `lp.stack`, `lp.grid` or
 *   `lp.pager` whose `children` is `{componentId, path}` -- and over which rows;
 * - for every item-relative path in such a component, whether the field is present in
 *   every one of those rows and whether its value is a type the property accepts.
 *
 * Nesting follows the three renderers exactly: a static child inherits the row it is
 * drawn in and an inner template replaces it, so a relative path always belongs to the
 * nearest enclosing template. Only a component's own properties are walked; the paths
 * inside an action's `context` keep the checks the authoring compiler already runs over
 * the same rows.
 *
 * The Python twin is `lpml/catalog_bindings.py` in the generation engine; both run
 * `contracts/catalog/template-binding-cases.json` and must report the same code, path
 * and message. See ui-foundation/surface/README.md.
 */
import type { Ajv2020, ValidateFunction } from "ajv/dist/2020.js";

import type { CatalogManifest, JsonObject, SurfaceIR } from "./contracts.js";

/** Component keys that are never component properties, so never binding carriers. */
const commonComponentProperties = new Set(["id", "component", "catalogId", "accessibility", "metadata"]);
/**
 * The one property that writes back. It keeps an absolute pointer this round: an
 * item-relative write path means per-row form state, which is a separate feature.
 */
const writeProperty = "valuePath";
/** How deep the component graph is walked. Matches the renderers' own depth cap. */
const maxDepth = 32;
/**
 * How many repeated components the walk will materialize before it stops checking.
 * Nested templates multiply, and the rows come from model-supplied data.
 */
const maxExpansions = 20000;

const missingValue = Symbol("missingDataValue");
/**
 * Drawn inside a list template whose rows could not be listed here -- an empty array,
 * or a template nested under one. The component is not "outside a template", but there
 * is no row to resolve its paths against.
 */
const noRows = "no-rows";

export type BindingIssue = { code: string; path: string; message: string };

type Item = string | null;

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A concrete row pointer, as opposed to "outside" or "inside but no rows". */
function isRow(item: Item): item is string {
  return typeof item === "string" && item.startsWith("/");
}

/**
 * Resolve an absolute pointer inside the data model, or return the missing marker.
 * A local copy rather than the renderer's: this package cannot import a renderer.
 */
export function readDataPointer(document: unknown, pointer: string): unknown {
  if (pointer === "") return document;
  if (!pointer.startsWith("/")) return missingValue;
  let current: unknown = document;
  for (const raw of pointer.slice(1).split("/")) {
    if (/~(?![01])/u.test(raw)) return missingValue;
    const token = raw.replace(/~1/gu, "/").replace(/~0/gu, "~");
    if (Array.isArray(current)) {
      if (!/^(?:0|[1-9][0-9]*)$/u.test(token)) return missingValue;
      const position = Number(token);
      if (position >= current.length) return missingValue;
      current = current[position];
    } else if (isRecord(current) && Object.prototype.hasOwnProperty.call(current, token)) {
      current = current[token];
    } else {
      return missingValue;
    }
  }
  return current;
}

/** The exact shape all three renderers treat as a data binding. */
function isBinding(value: unknown): value is { path: string } {
  return isRecord(value) && Object.keys(value).length === 1 && typeof value.path === "string";
}

function isTemplate(children: unknown): children is { componentId: string; path: string } {
  return isRecord(children) && typeof children.componentId === "string" && typeof children.path === "string";
}

/** Why this item-relative path cannot name a field, or undefined when it can. */
function relativePathError(path: string): string | undefined {
  if (!path) return "it cannot be empty";
  const segments = path.split("/");
  if (segments.some((segment) => !segment)) return "it cannot contain an empty segment";
  if (segments.some((segment) => segment === "." || segment === "..")) return "it cannot walk up with '.' or '..'";
  return undefined;
}

/**
 * The branches of a property schema that describe a plain value, not a binding.
 *
 * A binding branch is an object schema whose only property is `path`; everything else
 * declares what this property accepts as a literal, which is exactly what the value
 * behind a binding has to be. A property that accepts nothing but a binding (an image
 * source, a chart's values, a control's options) declares no value type, so the field
 * is only checked for presence.
 */
function literalBranches(schema: unknown): JsonObject[] {
  if (!isRecord(schema)) return [];
  const branches = schema.anyOf ?? schema.oneOf;
  const candidates = Array.isArray(branches) ? branches : [schema];
  const literals: JsonObject[] = [];
  for (const branch of candidates) {
    if (!isRecord(branch)) continue;
    const properties = branch.properties;
    if (isRecord(properties) && Object.keys(properties).length === 1 && "path" in properties) continue;
    if (branch.$ref === "#/$defs/functionCall") continue;
    literals.push(branch);
  }
  return literals;
}

function declaredTypes(branch: JsonObject): string[] {
  const declared = branch.type;
  if (typeof declared === "string") return [declared];
  if (Array.isArray(declared)) return declared.filter((name): name is string => typeof name === "string");
  return [];
}

function acceptsText(branches: JsonObject[]): boolean {
  return branches.some((branch) => declaredTypes(branch).includes("string"));
}

/** A JSON number. `true` is not a value to print. */
function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** The accepted types, worded identically in both language implementations. */
export function acceptedTypeNames(branches: JsonObject[]): string {
  const names: string[] = [];
  for (const branch of branches) {
    for (const name of declaredTypes(branch)) {
      if (!names.includes(name)) names.push(name);
    }
    if (branch.type === undefined && Array.isArray(branch.enum) && !names.includes("one of the listed values")) {
      names.push("one of the listed values");
    }
  }
  return names.length ? names.join(", ") : "no declared type";
}

/** One short rendering of a row value, identical in both implementations. */
export function describeValue(value: unknown): string {
  if (value === true) return "true";
  if (value === false) return "false";
  if (typeof value === "string") return `"${value.length <= 40 ? value : `${value.slice(0, 40)}...`}"`;
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return "an array";
  if (isRecord(value)) return "an object";
  return "null";
}

/** Python repr for the short scalars these messages quote, so the twins read alike. */
function quoted(value: string): string {
  return `'${value.replace(/\\/gu, "\\\\").replace(/'/gu, "\\'")}'`;
}

class Walker {
  private readonly byId = new Map<string, JsonObject>();
  private readonly index = new Map<string, number>();
  private readonly definitions: Map<string, CatalogManifest["components"][number]>;
  /** component id -> the row pointers it is drawn over; `null` means outside every template. */
  private readonly rows = new Map<string, Item[]>();
  private readonly seenRows = new Map<string, Set<Item>>();
  private expansions = 0;
  private exhausted = false;

  constructor(private readonly ir: SurfaceIR, catalog: CatalogManifest) {
    for (const [position, component] of ir.components.entries()) {
      const id = component.id;
      if (typeof id === "string" && !this.byId.has(id)) {
        this.byId.set(id, component);
        this.index.set(id, position);
      }
    }
    this.definitions = new Map(catalog.components.map((component) => [component.name, component]));
  }

  run(ajv: Ajv2020): BindingIssue[] {
    if (this.byId.has("root")) this.collect("root", null, 0, new Set());
    const issues: BindingIssue[] = [];
    for (const component of this.ir.components) issues.push(...this.componentIssues(component, ajv));
    if (this.exhausted && !issues.length) {
      issues.push({
        code: "template_expansion_limit",
        path: "/components",
        message:
          `This surface repeats more than ${maxExpansions} components, which is more than `
          + "the compiler checks row by row. Bind fewer rows, or nest fewer list templates.",
      });
    }
    return issues;
  }

  private collect(componentId: string, item: Item, depth: number, ancestors: ReadonlySet<string>): void {
    if (depth > maxDepth || ancestors.has(componentId)) return;
    const component = this.byId.get(componentId);
    if (!component) return;
    let drawn = this.seenRows.get(componentId);
    if (!drawn) {
      drawn = new Set();
      this.seenRows.set(componentId, drawn);
    }
    // Already known to be drawn over this row; its subtree cannot produce a context it
    // has not produced already.
    if (drawn.has(item)) return;
    this.expansions += 1;
    if (this.expansions > maxExpansions) {
      this.exhausted = true;
      return;
    }
    drawn.add(item);
    const seen = this.rows.get(componentId) ?? [];
    seen.push(item);
    this.rows.set(componentId, seen);
    const children = component.children;
    const deeper = new Set(ancestors).add(componentId);
    if (Array.isArray(children)) {
      for (const child of children) {
        if (typeof child === "string") this.collect(child, item, depth + 1, deeper);
      }
      return;
    }
    if (!isTemplate(children)) return;
    const rows = this.templateRows(children.path, item);
    for (const row of rows) this.collect(children.componentId, row, depth + 1, deeper);
    // The array is empty, or this template is itself nested under one whose rows are
    // unknown here. Its item is still inside a template.
    if (!rows.length) this.collect(children.componentId, noRows, depth + 1, deeper);
  }

  /** The row pointers one template repeats over, as seen from this item. */
  private templateRows(path: string, item: Item): string[] {
    const base = Walker.absolute(path, item);
    if (base === undefined) return [];
    const resolved = readDataPointer(this.ir.data_model, base);
    if (!Array.isArray(resolved)) return [];
    return resolved.map((_entry, position) => `${base}/${position}`);
  }

  private static absolute(path: string, item: Item): string | undefined {
    if (path.startsWith("/")) return path;
    if (!isRow(item) || relativePathError(path) !== undefined) return undefined;
    return `${item}/${path}`;
  }

  private *componentIssues(component: JsonObject, ajv: Ajv2020): Generator<BindingIssue> {
    const id = component.id;
    const name = component.component;
    if (typeof id !== "string" || typeof name !== "string") return;
    const position = this.index.get(id) ?? 0;
    const rows = this.rows.get(id) ?? [null];
    const definition = this.definitions.get(name);
    const properties = isRecord(definition?.props_schema.properties) ? definition.props_schema.properties : undefined;
    const declaredRequired = definition?.props_schema.required;
    const required = new Set(Array.isArray(declaredRequired) ? declaredRequired : []);
    for (const [key, value] of Object.entries(component)) {
      if (commonComponentProperties.has(key) || key === writeProperty) continue;
      const childTemplate = key === "children" && isTemplate(value);
      const binding = childTemplate ? { path: (value as { path: string }).path } : value;
      if (!isBinding(binding)) continue;
      const path = binding.path;
      if (path.startsWith("/")) continue;
      const where = childTemplate ? `/components/${position}/children/path` : `/components/${position}/${key}`;
      const reason = relativePathError(path);
      if (reason !== undefined) {
        yield {
          code: "invalid_binding_path",
          path: where,
          message:
            `Component ${quoted(name)} property ${quoted(key)} has the item-relative path `
            + `${quoted(path)}. An item-relative path names fields below the row: ${reason}.`,
        };
        continue;
      }
      if (rows.includes(null)) {
        yield {
          code: "relative_binding_outside_template",
          path: where,
          message:
            `Component ${quoted(name)} property ${quoted(key)} uses the item-relative path `
            + `${quoted(path)}, but this component is not drawn inside a list template. Write an `
            + `absolute pointer such as '/data/${path}', or move it into the item of an lp.stack, `
            + "lp.grid or lp.pager whose children is {componentId, path}.",
        };
        continue;
      }
      const issue = this.rowIssue(name, key, path, rows, where, properties?.[key], childTemplate, required.has(key), ajv);
      if (issue) yield issue;
    }
  }

  /**
   * Resolve one item-relative path in every row the component is drawn over.
   *
   * A property the component contract marks required has to be there in every row:
   * without it the component cannot be drawn for that row. An optional property is
   * allowed to be missing from some rows -- that is what optional means, and all three
   * renderers simply draw nothing -- but a path no row carries at all is a dead
   * binding, which is a typo, not a choice.
   */
  private rowIssue(
    name: string,
    key: string,
    path: string,
    rows: Item[],
    where: string,
    schema: unknown,
    childTemplate: boolean,
    required: boolean,
    ajv: Ajv2020,
  ): BindingIssue | undefined {
    const branches = childTemplate ? [] : literalBranches(schema);
    let validators: ValidateFunction[];
    try {
      validators = branches.map((branch) => ajv.compile(branch));
    } catch {
      validators = [];
    }
    let drawn = 0;
    let resolvedRows = 0;
    for (const item of rows) {
      if (!isRow(item)) continue;
      drawn += 1;
      const cut = item.lastIndexOf("/");
      const base = item.slice(0, cut);
      const ordinal = item.slice(cut + 1);
      const row = /^[0-9]+$/u.test(ordinal) ? Number(ordinal) + 1 : 1;
      const pointer = `${item}/${path}`;
      const value = readDataPointer(this.ir.data_model, pointer);
      if ((value === missingValue || value === null) && !required) continue;
      if (value === missingValue || value === null) {
        return {
          code: "missing_binding",
          path: where,
          message:
            `Component ${quoted(name)} property ${quoted(key)} reads the item-relative path `
            + `${quoted(path)}, but row ${row} of ${quoted(base || "<root>")} has no value at `
            + `${quoted(pointer)}. Every row of the bound array must carry it.`,
        };
      }
      resolvedRows += 1;
      if (childTemplate && !Array.isArray(value)) {
        return {
          code: "invalid_binding_value",
          path: where,
          message:
            `Component ${quoted(name)} property ${quoted(key)} reads the item-relative path `
            + `${quoted(path)}, but row ${row} of ${quoted(base || "<root>")} holds `
            + `${describeValue(value)} at ${quoted(pointer)}; a list template repeats over an array.`,
        };
      }
      if (!validators.length || validators.some((validate) => validate(value))) continue;
      // One coercion, and only one: all three renderers print a bound number in a text
      // slot, so rejecting it here would refuse a row that draws correctly.
      if (acceptsText(branches) && isFiniteNumber(value)) continue;
      return {
        code: "invalid_binding_value",
        path: where,
        message:
          `Component ${quoted(name)} property ${quoted(key)} reads the item-relative path `
          + `${quoted(path)}, but row ${row} of ${quoted(base || "<root>")} holds `
          + `${describeValue(value)}, which the property does not accept (it accepts `
          + `${acceptedTypeNames(branches)}).`,
      };
    }
    if (drawn && !resolvedRows) {
      const first = rows.find(isRow) as string;
      const base = first.slice(0, first.lastIndexOf("/"));
      return {
        code: "missing_binding",
        path: where,
        message:
          `Component ${quoted(name)} property ${quoted(key)} reads the item-relative path `
          + `${quoted(path)}, but no row of ${quoted(base || "<root>")} has a value there. `
          + "Bind a field the rows carry, or leave the property out.",
      };
    }
    return undefined;
  }
}

/** Every item-relative binding problem in this SurfaceIR, in component order. */
export function bindingIssues(ir: SurfaceIR, catalog: CatalogManifest, ajv: Ajv2020): BindingIssue[] {
  return new Walker(ir, catalog).run(ajv);
}
