/**
 * Turn a component record into the reference-page sections: usage, props and limits.
 *
 * Authored text comes from the record's `docs`; everything a schema already says (type,
 * allowed values, required-ness, numeric bounds) comes from the schema that owns the
 * component, so the page never keeps a second copy. Output stays language-neutral where it
 * can: text the author wrote is returned in both languages, derived limits as message keys.
 */
import { dataShapeRows, isNumericLimit, propertyRows, type ShapeDescriptor } from './data-shapes.ts';
import type { BilingualText, ComponentRecord, Schema } from './types.ts';

const COMMON_TYPES = 'https://a2ui.org/specification/v1_0/common_types.json#/$defs/';
/** How each A2UI common type reads in the props table. */
const COMMON_TYPE_CHIPS: Record<string, string[]> = {
  DynamicString: ['string', 'binding'],
  DynamicNumber: ['number', 'binding'],
  DynamicBoolean: ['boolean', 'binding'],
  DynamicStringList: ['string[]', 'binding'],
  DynamicValue: ['any', 'binding'],
  DataBinding: ['binding'],
  Action: ['action'],
  AccessibilityAttributes: ['accessibility'],
  ChildList: ['child ids'],
  ComponentId: ['component id'],
};
/** Longer enum lists collapse behind a count instead of filling the table. */
export const ENUM_INLINE_LIMIT = 16;

type PropsSchema = { properties: Record<string, Schema>; required: string[] };

/**
 * The schema that owns this component's properties: the Atlas contract, or the Foundation
 * `props_schema` the Lab server attaches to a foundation record. `component` is protocol,
 * not a property, so it never appears.
 */
export function propsSchemaOf(record: ComponentRecord | null | undefined): PropsSchema | null {
  if (record?.contract) {
    return {
      properties: record.contract.properties || {},
      required: (record.contract.required || []).filter(name => name !== 'component'),
    };
  }
  if (record?.foundationSchema) {
    return {
      properties: record.foundationSchema.properties || {},
      required: record.foundationSchema.required || [],
    };
  }
  return null;
}

function isBindingSchema(schema: Schema): boolean {
  const required = Array.isArray(schema?.required) ? schema.required : [];
  return schema?.type === 'object' && Boolean(schema.properties?.path) && required.includes('path');
}

function typeName(schema: Schema): string[] {
  const type = schema?.type;
  if (Array.isArray(type)) return type;
  if (type === 'array') {
    const item = schema.items || {};
    return [typeof item.type === 'string' && item.type !== 'object' && item.type !== 'array' ? `${item.type}[]` : 'array'];
  }
  return typeof type === 'string' ? [type] : [];
}

/**
 * What one property accepts, as two chip lists: `types` (string, binding, action…) and the
 * literal `values` an enum or const allows. The page decides how many values to show.
 */
export function schemaChips(schema: Schema | undefined): { types: string[]; values: unknown[] } {
  const types: string[] = [];
  const values: unknown[] = [];
  const add = <T>(list: T[], value: T) => { if (!list.includes(value)) list.push(value); };
  const visit = (node: Schema | undefined) => {
    if (!node || typeof node !== 'object') return;
    if (node.$littlepressAtlasRef === 'iconNameOrBinding') { add(types, 'icon name'); add(types, 'binding'); return; }
    if (typeof node.$ref === 'string') {
      const name = node.$ref.startsWith(COMMON_TYPES) ? node.$ref.slice(COMMON_TYPES.length) : node.$ref.split('/').pop() ?? '';
      for (const chip of COMMON_TYPE_CHIPS[name] || [name]) add(types, chip);
      return;
    }
    if (isBindingSchema(node)) { add(types, 'binding'); return; }
    if (Array.isArray(node.enum)) { for (const value of node.enum) add(values, value); return; }
    if ('const' in node) { add(values, node.const); return; }
    for (const branch of [...(node.anyOf || []), ...(node.oneOf || [])]) visit(branch);
    for (const name of typeName(node)) add(types, name);
  };
  visit(schema);
  return { types, values };
}

export type PropRow = {
  name: string;
  required: boolean;
  description: BilingualText | null;
  hasDefault: boolean;
  default: unknown;
  types: string[];
  values: unknown[];
};

/**
 * One row per property, in the author's order when there are docs, otherwise the schema's.
 * `description` is `{ zh, en }` or null; `hasDefault` separates "no default" from a default
 * that happens to be `false` or `0`.
 */
export function propRows(record: ComponentRecord | null | undefined): PropRow[] {
  const schema = propsSchemaOf(record);
  if (!schema || !record) return [];
  const authored = record.docs?.props || {};
  const required = new Set(schema.required);
  const names = [...Object.keys(authored).filter(name => name in schema.properties)];
  for (const name of Object.keys(schema.properties)) if (!names.includes(name)) names.push(name);
  return names.map((name) => {
    const entry = authored[name];
    return {
      name,
      required: required.has(name),
      description: entry ? { zh: entry.zh, en: entry.en } : null,
      hasDefault: Boolean(entry && 'default' in entry),
      default: entry?.default,
      ...schemaChips(schema.properties[name]),
    };
  });
}

function inlineJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(inlineJson).join(', ')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}: ${inlineJson(item)}`);
    return entries.length ? `{ ${entries.join(', ')} }` : '{}';
  }
  return JSON.stringify(value);
}

/**
 * Pretty JSON that keeps a short object or array on one line, so a binding reads as
 * `{ "path": "/items" }` instead of three lines. Still valid JSON, still copy-pasteable.
 * `used` is how much of the line the key in front of the value already takes.
 */
export function formatJson(value: unknown, indent = '', used = 0, width = 72): string {
  const inline = inlineJson(value);
  if (value === null || typeof value !== 'object' || indent.length + used + inline.length <= width) return inline;
  const inner = `${indent}  `;
  const items = Array.isArray(value)
    ? value.map(item => inner + formatJson(item, inner, 0, width))
    : Object.entries(value).map(([key, item]) => {
      const prefix = `${JSON.stringify(key)}: `;
      return inner + prefix + formatJson(item, inner, prefix.length, width);
    });
  const [open, close] = Array.isArray(value) ? ['[', ']'] : ['{', '}'];
  return `${open}\n${items.join(',\n')}\n${indent}${close}`;
}

/** The usage example as authored, ready for a code block; '' without docs. */
export function usageSource(record: ComponentRecord | null | undefined): string {
  const usage = record?.docs?.usage;
  return usage ? formatJson({ components: usage.components, data: usage.data }) : '';
}

/**
 * Numeric bounds the schemas already carry, per field path (`items`, `items[].cells`), from
 * the property schema and the contract's dataShapes. Each limit is a data-shapes message key.
 */
export function numericLimits(record: ComponentRecord | null | undefined): { path: string; limits: ShapeDescriptor[] }[] {
  const schema = propsSchemaOf(record);
  const rows = [
    ...(schema ? propertyRows(schema.properties, schema.required) : []),
    ...dataShapeRows(record?.contract),
  ];
  return rows
    .map(row => ({ path: row.path, limits: row.limits.filter(isNumericLimit) }))
    .filter(row => row.limits.length);
}

/** Authored limits in both languages; null when the record has no docs yet. */
export function authoredLimits(record: ComponentRecord | null | undefined): BilingualText[] | null {
  const limits = record?.docs?.limits;
  return Array.isArray(limits) ? limits.map(item => ({ zh: item.zh, en: item.en })) : null;
}
