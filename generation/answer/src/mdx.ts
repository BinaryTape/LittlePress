// Compile an LP-MDX answer: Markdown plus LittlePress component tags.
// Backed by the shared Rust WASM core.
import {
  compileWithLazyScripts,
  highlightCallback,
  mayHaveScript,
  sanitizeJson,
  stringifySanitizedJson,
  validatePayloadCallback,
  wasmCore,
} from './_core.js';
import { Compiled, IMAGE, compiledFromCoreJson, type Json } from './markdown.js';
import { CheckSession, type ScriptChecker } from './scripts.js';
import { defaultTypesetter, mathDiagnostic, typesetFormulas, type Typesetter } from './typeset.js';

export const CARD = 'LPCard_Default';
export const GRID = 'LPGrid_Default';
export const FLOW = 'LPFlow_Default';
export const MAX_GRID_COLUMNS = 4;
export const MAX_ROW_SPAN = 16;
export const MAX_SEGMENTS = 12;
export const MAX_POPOVER_LABEL = 120;
export const MAX_POPOVER_CLOSE_LABEL = 80;
export const CHIP = 'LPChip_Default';
export const ICON = 'LPIcon_Default';
export { IMAGE };
export const MEDIA_FRAME = 'LPMediaFrame_Default';
export const BUTTON = 'LPButton_Default';
export const INPUT = 'LPInputField_Default';
export const SELECT = 'LPSelect_Default';
export const CHECKBOX = 'LPCheckbox_Default';
export const CHOICE_GROUP = 'LPChoiceGroup_Default';
export const SLIDER = 'LPSlider_Default';
export const FORM = 'LPForm_Default';
export const BAR_CHART = 'InsightChart_BarChart';
export const LINE_CHART = 'InsightChart_LineChart';
export const AREA_CHART = 'InsightChart_AreaChart';
export const PIE_CHART = 'InsightChart_PieChart';
export const SCATTER_CHART = 'InsightChart_ScatterChart';
export const AEGIS = 'LPAegisBlock_Default';
export const TABS = 'LPTabs_Default';
export const PAGER = 'LPPager_Default';
export const POPOVER = 'LPPopover_Default';
export const LIST_ROW = 'LPListRow_Default';
export const MAP = 'LPMap_Default';
export const DOWNLOAD = 'LPDownload_Default';
export const SOURCES_PANEL = 'SourcesPanel_Default';

export const CHART_COMPONENTS: Readonly<Record<string, string>> = {
  bar: BAR_CHART, line: LINE_CHART, area: AREA_CHART, scatter: SCATTER_CHART, pie: PIE_CHART,
};
export const CONTROL_COMPONENTS: ReadonlySet<string> = new Set([INPUT, SELECT, CHECKBOX, CHOICE_GROUP, SLIDER]);
export const LPMDX_COMPONENTS: ReadonlySet<string> = new Set([
  CARD, GRID, FLOW, CHIP, ICON, IMAGE, MEDIA_FRAME, PAGER, BUTTON, FORM, TABS, POPOVER, MAP, LIST_ROW,
  AEGIS, DOWNLOAD, SOURCES_PANEL, ...CONTROL_COMPONENTS, ...Object.values(CHART_COMPONENTS),
]);

export const CHART_DATA_SHAPES: Readonly<Record<string, { items: { minItems: number; maxItems: number }; seriesFields: { maxItems: number } }>> = {
  [BAR_CHART]: { items: { minItems: 1, maxItems: 20 }, seriesFields: { maxItems: 4 } },
  [LINE_CHART]: { items: { minItems: 2, maxItems: 31 }, seriesFields: { maxItems: 4 } },
  [AREA_CHART]: { items: { minItems: 3, maxItems: 31 }, seriesFields: { maxItems: 3 } },
  [SCATTER_CHART]: { items: { minItems: 2, maxItems: 50 }, seriesFields: { maxItems: 4 } },
  [PIE_CHART]: { items: { minItems: 2, maxItems: 6 }, seriesFields: { maxItems: 1 } },
};

export const IMAGE_DATA_KEY = 'answer';
export const DATA_KEY = 'data';
export const DATA_PREFIX = '/data/';
export const MAX_DIAGNOSTICS = 32;
export const MAX_TAG_LENGTH = 4000;
export const MAX_HEADER_ROWS = 4;
export const MAX_FOOTER_ROWS = 4;
export const MAX_LIST_ITEMS = 200;
export const MAX_OPTIONS = 50;
export const MAX_MAP_PLACES = 50;
export const MAX_FILE_LIST_ITEMS = 50;
export const FILE_LIST_KIND_ICONS: Readonly<Record<string, string>> = {
  code: 'file-code', doc: 'file-text', pdf: 'file-text', image: 'image',
  spreadsheet: 'file-spreadsheet', archive: 'file-archive', folder: 'folder', file: 'file',
};
export const MAX_PATH_LENGTH = 512;
export const MAX_COPY_LENGTH = 4096;
export const MAX_SCATTER_MAGNITUDE = 1e300;
export const MAX_CAROUSEL_ITEMS = 12;
export const MAX_CAROUSEL_LABEL = 200;
export const MAX_SLIDER_MARKS = 20;
export const MAX_MARK_LABEL = 80;
export const MAX_DOWNLOAD_COLUMNS = 50;
export const MAX_COLUMN_NAME = 120;
export const MAX_DOWNLOAD_LABEL = 80;
export const DOWNLOAD_FORMATS = ['csv', 'json'] as const;
export const MAX_FOLLOW_UPS = 4;

export const MARK_TAGS: Readonly<Record<string, string>> = {
  bold: 'bold', italic: 'italic', underline: 'underline', strikethrough: 'strikethrough', code: 'code',
};
export const LINK_TAG = 'Link';
export const CITE_TAG = 'cite';
export const ENTITY_TAG = 'entity';
export const INLINE_TAGS: ReadonlySet<string> = new Set([...Object.keys(MARK_TAGS), LINK_TAG, CITE_TAG, ENTITY_TAG]);
export const TEXT_TAGS: ReadonlySet<string> = new Set(['text', 'title', 'caption', 'label']);
export const CONTROL_TAGS: ReadonlySet<string> = new Set([
  'input', 'textarea', 'date-picker', 'select', 'checkbox', 'radio-group', 'slider', 'segmented-control',
]);
export const OPTION_TAGS: Readonly<Record<string, string>> = {
  select: 'option', 'radio-group': 'radio', 'segmented-control': 'option',
};
export const CAROUSEL_ITEMS: ReadonlySet<string> = new Set(['carousel-item', 'carousel-media-item']);
export const ITEM_TAGS: Readonly<Record<string, string>> = { grid: 'grid-item', flow: 'flow-item' };
export const RAW_TAGS: ReadonlySet<string> = new Set(['script-block', 'svg']);
export const WRITING_BLOCK = 'writing-block';
export const BLOCK_TAGS: ReadonlySet<string> = new Set([
  ...TEXT_TAGS, 'blockquote', 'badge', 'icon', 'box', 'row', 'col', 'divider', 'spacer', 'card',
  ...Object.keys(ITEM_TAGS), ...Object.values(ITEM_TAGS), WRITING_BLOCK,
  'popover', 'popover-trigger', 'popover-content', 'segment',
  'list', 'list-item', 'file-list', 'table', 'table-section', 'table-row', 'table-cell',
  'image', 'image-group', 'video', 'carousel', ...CAROUSEL_ITEMS,
  'button', 'follow-up', ...CONTROL_TAGS, ...Object.values(OPTION_TAGS), 'form',
  'chart', 'pie-chart', 'download', 'map', ...RAW_TAGS,
]);
export const KNOWN_TAGS: ReadonlySet<string> = new Set([...INLINE_TAGS, ...BLOCK_TAGS]);
export const TONES = ['info', 'positive', 'success', 'warning', 'danger'] as const;

export interface AnswerAction {
  name: string;
  risk?: string;
  loading_behavior?: string;
  invokes_model?: boolean;
  payload_schema?: Record<string, unknown>;
}

export interface AnswerSource {
  id: string;
  kind?: string;
  title: string;
  url?: string | null;
  site?: string | null;
  favicon_url?: string | null;
  excerpt?: string | null;
  path?: string | null;
  line_start?: number | null;
  line_end?: number | null;
  preview?: string | null;
  preview_start_line?: number | null;
  file_name?: string | null;
}

export interface AnswerEntity {
  id: string;
  name: string;
  category?: string;
  image_url?: string | null;
  subtitle?: string | null;
  fields?: Array<{ label: string; value: string }> | null;
  url?: string | null;
}

export class Attr {
  readonly kind: string;
  readonly values: readonly string[];
  readonly low: number;
  readonly high: number;
  readonly drawn: boolean;
  readonly ignored: ReadonlySet<string>;
  readonly alias: string;

  constructor(
    kind: string,
    values: readonly string[] = [],
    options: { low?: number; high?: number; drawn?: boolean; ignored?: Iterable<string>; alias?: string } = {},
  ) {
    this.kind = kind;
    this.values = values;
    this.low = options.low ?? 0;
    this.high = options.high ?? 0;
    this.drawn = options.drawn ?? true;
    this.ignored = new Set(options.ignored ?? []);
    this.alias = options.alias ?? '';
  }
}

function loadTagAttrs(): Record<string, Record<string, Attr>> {
  const raw = JSON.parse(wasmCore().tagAttrsJson()) as Record<
    string,
    Record<string, { kind: string; values: string[]; low: number; high: number; drawn: boolean; ignored: string[]; alias: string }>
  >;
  const out: Record<string, Record<string, Attr>> = {};
  for (const [tag, attrs] of Object.entries(raw)) {
    const map: Record<string, Attr> = {};
    for (const [name, spec] of Object.entries(attrs)) {
      map[name] = new Attr(spec.kind, spec.values, {
        low: spec.low, high: spec.high, drawn: spec.drawn, ignored: spec.ignored, alias: spec.alias,
      });
    }
    out[tag] = map;
  }
  return out;
}

export const TAG_ATTRS: Record<string, Record<string, Attr>> = loadTagAttrs();

export class Text {
  constructor(readonly start: number, readonly end: number) {}
}

export class Tag {
  readonly kind: string;
  readonly name: string;
  readonly start: number;
  readonly end: number;
  readonly attrs: Record<string, string | boolean>;
  readonly problems: [string, string][];
  readonly lineStart: boolean;

  constructor(
    kind: string,
    name: string,
    start: number,
    end: number,
    attrs: Record<string, string | boolean> = {},
    problems: [string, string][] = [],
    lineStart = false,
  ) {
    this.kind = kind;
    this.name = name;
    this.start = start;
    this.end = end;
    this.attrs = attrs;
    this.problems = problems;
    this.lineStart = lineStart;
  }
}

export interface Scan {
  items: (Text | Tag)[];
  partial: number | null;
  rawUnclosed: Tag | null;
  esm: number[];
}

function tagFromRaw(raw: any): Tag {
  return new Tag(
    String(raw.kind),
    String(raw.name),
    Number(raw.start),
    Number(raw.end),
    raw.attrs ?? {},
    Array.isArray(raw.problems) ? raw.problems : [],
    Boolean(raw.line_start),
  );
}

export function parseTag(text: string, start = 0): [string, Tag | null] {
  const [status, raw] = JSON.parse(wasmCore().parseTag(text, start)) as [string, any];
  return [status, raw !== null ? tagFromRaw(raw) : null];
}

export function scan(text: string, options: { final?: boolean } = {}): Scan {
  const raw = JSON.parse(wasmCore().scanTags(text, options.final ?? true)) as any;
  const items: (Text | Tag)[] = (raw.items ?? []).map((entry: any) =>
    entry.type === 'text' ? new Text(entry.start, entry.end) : tagFromRaw(entry),
  );
  return {
    items,
    partial: raw.partial ?? null,
    rawUnclosed: raw.raw_unclosed ? tagFromRaw(raw.raw_unclosed) : null,
    esm: Array.isArray(raw.esm) ? raw.esm : [],
  };
}

let cachedIcons: ReadonlySet<string> | null = null;
export function iconNames(): ReadonlySet<string> {
  if (cachedIcons === null) cachedIcons = new Set(wasmCore().iconNames());
  return cachedIcons;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function dataWrites(data: Json): [string, unknown][] {
  const writes: [string, unknown][] = [];
  if (isPlainObject(data?.answer)) {
    for (const [group, entries] of Object.entries(data.answer)) {
      if (isPlainObject(entries)) {
        for (const [key, value] of Object.entries(entries)) {
          writes.push([`/answer/${group}/${key}`, value]);
        }
      } else {
        writes.push([`/answer/${group}`, entries]);
      }
    }
  }
  if (isPlainObject(data?.data)) {
    for (const [key, value] of Object.entries(data.data)) {
      const escaped = key.replaceAll('~', '~0').replaceAll('/', '~1');
      writes.push([`/data/${escaped}`, value]);
    }
  }
  return writes;
}

export function declaredPaths(itemsOrText: readonly (Text | Tag)[] | string, data: Json = {}): [Map<string, unknown>, Set<number>] {
  let source: string;
  if (typeof itemsOrText === 'string') {
    source = itemsOrText;
  } else {
    // Reconstruct minimal tags at their original offsets so conflict offsets match.
    const parts: string[] = [];
    let cursor = 0;
    for (const item of itemsOrText) {
      if (item instanceof Tag) {
        if (item.start > cursor) parts.push(' '.repeat(item.start - cursor));
        const attrs = Object.entries(item.attrs)
          .map(([k, v]) => (typeof v === 'boolean' ? (v ? k : `${k}="false"`) : `${k}=${JSON.stringify(v)}`))
          .join(' ');
        const tagStr = item.kind === 'close'
          ? `</${item.name}>`
          : `<${item.name}${attrs ? ` ${attrs}` : ''}${item.kind === 'self' ? '/>' : '>'}`;
        parts.push(tagStr);
        cursor = item.start + tagStr.length;
      }
    }
    source = parts.join('');
  }
  const [declared, conflicts] = JSON.parse(
    wasmCore().declaredPaths(source, JSON.stringify(sanitizeJson(data))),
  ) as [Record<string, unknown>, number[]];
  return [new Map(Object.entries(declared)), new Set(conflicts)];
}

export interface CompileLpmdxOptions {
  final: boolean;
  actions?: readonly AnswerAction[] | null;
  data?: Json | null;
  sources?: readonly AnswerSource[] | null;
  entities?: readonly AnswerEntity[] | null;
  openTail?: (source: string) => string;
  scripts?: ScriptChecker;
  typesetter?: Typesetter;
  exports?: readonly string[] | null;
}

function canonicalDiagnosticKey(diag: Record<string, string>): string {
  const sorted: Record<string, string> = {};
  for (const k of Object.keys(diag).sort()) sorted[k] = diag[k];
  return JSON.stringify(sorted);
}

export async function appendMathTypeset(compiled: Compiled, typesetter?: Typesetter): Promise<Compiled> {
  const mathNotes = await typesetFormulas(compiled, typesetter ?? defaultTypesetter());
  if (!mathNotes.length) return compiled;
  const seen = new Set(compiled.diagnostics.map(canonicalDiagnosticKey));
  for (const diagnostic of mathNotes.map(mathDiagnostic)) {
    const key = canonicalDiagnosticKey(diagnostic);
    if (!seen.has(key) && compiled.diagnostics.length < MAX_DIAGNOSTICS) {
      seen.add(key);
      compiled.diagnostics.push(diagnostic);
    }
  }
  return compiled;
}

export function serializeLpmdxOptions(options: {
  final: boolean;
  actions?: readonly AnswerAction[] | null;
  data?: Json | null;
  sources?: readonly AnswerSource[] | null;
  entities?: readonly AnswerEntity[] | null;
  exports?: readonly string[] | null;
  deferTypeset?: boolean;
}): string {
  return stringifySanitizedJson({
    final_frame: options.final,
    actions: options.actions ?? [],
    data: options.data ?? {},
    sources: (options.sources ?? []).map((s) => ({ kind: 'web', ...s })),
    entities: (options.entities ?? []).map((e) => ({ category: 'other', ...e })),
    exports: options.exports ?? [],
    defer_typeset: options.deferTypeset ?? true,
  });
}

export async function compileLpmdx(text: string, options: CompileLpmdxOptions): Promise<Compiled> {
  const session = mayHaveScript(text) ? new CheckSession(options.scripts) : undefined;
  const optsJson = serializeLpmdxOptions({ ...options, deferTypeset: true });
  const raw = await compileWithLazyScripts(text, options.final, session, (scriptCb) =>
    wasmCore().compileLpmdx(
      text,
      optsJson,
      highlightCallback,
      null,
      scriptCb,
      validatePayloadCallback,
    ),
  );
  const compiled = compiledFromCoreJson(raw);
  if (!text.includes('$')) return compiled;
  return appendMathTypeset(compiled, options.typesetter);
}
