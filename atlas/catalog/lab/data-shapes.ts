/**
 * Turn a component's `contract.dataShapes` into flat rows the detail page can print.
 *
 * The rows stay language-neutral: every label is a message key plus its values, so the page
 * renders the same structure in both interface languages. Nothing is inferred — a row only
 * states what the contract wrote down.
 */
import type { Contract, Schema } from './types.ts';

/** A message key with the values its placeholders take; a value can itself be a descriptor or a list. */
export type ShapeDescriptor = {
  key: string;
  values?: Record<string, ShapeValue>;
};
export type ShapeValue = string | number | boolean | null | ShapeDescriptor | Array<ShapeDescriptor | string | number | boolean | null>;

export type ShapeRow = {
  level: number;
  name: string;
  path: string;
  required: boolean;
  type: ShapeDescriptor;
  limits: ShapeDescriptor[];
};

const SCALAR_TYPES: Record<string, string> = {
  string: 'dataTypeText',
  number: 'dataTypeNumber',
  integer: 'dataTypeNumber',
  boolean: 'dataTypeFlag',
  null: 'dataTypeNull',
};

function typeNames(shape: Schema | undefined): string[] {
  if (Array.isArray(shape?.type)) return shape.type;
  return typeof shape?.type === 'string' ? [shape.type] : [];
}

/** The type cell: a list says what one item is, a record says so, a scalar names itself. */
function describeType(shape: Schema): ShapeDescriptor {
  if (shape?.$littlepressAtlasRef === 'iconNameOrBinding') return { key: 'dataTypeIcon' };
  const names = typeNames(shape);
  if (names.includes('array')) return { key: 'dataTypeListOf', values: { item: describeType(shape.items || {}) } };
  if (names.includes('object')) return { key: 'dataTypeRecord' };
  const scalars = names.map(name => SCALAR_TYPES[name]).filter(Boolean);
  if (!scalars.length) return { key: 'dataTypeAny' };
  if (scalars.length === 1) return { key: scalars[0] };
  return { key: 'dataTypeOneOf', values: { types: scalars.map(key => ({ key })) } };
}

function countLimit(shape: Schema): ShapeDescriptor | null {
  const { minItems: min, maxItems: max } = shape;
  if (min != null && max != null) return { key: min === max ? 'dataCountExact' : 'dataCountRange', values: { min, max } };
  if (min != null) return { key: 'dataCountMin', values: { min } };
  if (max != null) return { key: 'dataCountMax', values: { max } };
  return null;
}

function rangeLimit(shape: Schema): ShapeDescriptor | null {
  const { minimum: min, maximum: max } = shape;
  if (min != null && max != null) return { key: 'dataRange', values: { min, max } };
  if (min != null) return { key: 'dataRangeMin', values: { min } };
  if (max != null) return { key: 'dataRangeMax', values: { max } };
  return null;
}

/** Limits written on one node; a list also carries the limits of a single item. */
function describeLimits(shape: Schema): ShapeDescriptor[] {
  const limits: ShapeDescriptor[] = [];
  const names = typeNames(shape);
  const push = (value: ShapeDescriptor | null) => { if (value) limits.push(value); };
  push(countLimit(shape));
  push(rangeLimit(shape));
  if ((shape.minLength ?? 0) >= 1) push({ key: 'dataNotEmpty' });
  if (Array.isArray(shape.enum) && shape.enum.length) push({ key: 'dataOneOfValues', values: { values: shape.enum as Array<string | number | boolean | null> } });
  if (shape.$littlepressAtlasRef === 'iconNameOrBinding') push({ key: 'dataIconBinding' });
  if (names.includes('object')) {
    push(shape.properties
      ? { key: shape.additionalProperties === false ? 'dataNoMoreFields' : 'dataMoreFields' }
      : { key: 'dataFieldsNotNamed' });
  }
  if (names.includes('array')) for (const limit of describeLimits(shape.items || {})) push(limit);
  return limits;
}

/** The record a row's children come from: a list describes its item, a record itself. */
function recordOf(shape: Schema): Schema {
  return typeNames(shape).includes('array') ? shape.items || {} : shape;
}

function rows(properties: Record<string, Schema> | undefined, required: readonly string[] | undefined, level: number, out: ShapeRow[], parent = ''): ShapeRow[] {
  const names = new Set(Array.isArray(required) ? required : []);
  for (const [name, shape] of Object.entries(properties || {})) {
    const path = parent ? `${parent}.${name}` : name;
    out.push({
      level,
      name,
      path,
      required: names.has(name),
      type: describeType(shape),
      limits: describeLimits(shape),
    });
    const record = recordOf(shape);
    const childParent = typeNames(shape).includes('array') ? `${path}[]` : path;
    if (record.properties) rows(record.properties, record.required, level + 1, out, childParent);
  }
  return out;
}

/**
 * Flatten `contract.dataShapes` into rows. `required` is the contract's own required list,
 * which also names `component`; that is a protocol field, not data, so it is ignored here.
 */
export function dataShapeRows(contract: Contract | null | undefined): ShapeRow[] {
  const shapes = contract?.dataShapes;
  if (!shapes || !Object.keys(shapes).length) return [];
  return rows(shapes, contract.required, 0, []);
}

/**
 * The same rows for any JSON Schema property map, such as a Foundation `props_schema`,
 * so the page can read numeric bounds from whichever schema owns the component.
 */
export function propertyRows(properties: Record<string, Schema> | undefined, required: readonly string[] | undefined): ShapeRow[] {
  return rows(properties, required, 0, []);
}

/** Count and range bounds: the limits the page lists under Limits rather than Data format. */
const NUMERIC_LIMIT_KEYS = new Set([
  'dataCountRange', 'dataCountExact', 'dataCountMin', 'dataCountMax', 'dataRange', 'dataRangeMin', 'dataRangeMax',
]);
export function isNumericLimit(limit: ShapeDescriptor | null | undefined): boolean {
  return NUMERIC_LIMIT_KEYS.has(limit?.key ?? '');
}
