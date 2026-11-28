// Compile an LP-MDX answer: Markdown plus LittlePress component tags.
// Ported from generation/src/littlepress_generation/answer/mdx.py; see its module docstring for the language.
//
// Offsets are UTF-16 indices into the text; every place Python measures a length in code points
// (tag and value limits, columns in diagnostics, truncated labels) measures code points here too.
import type Token from 'markdown-it/lib/token.mjs';
import { isDeepStrictEqual } from 'node:util';
import { baseCatalogManifest, validateHostActionPayload, type HostAction } from '@littlepress/ui-foundation-contracts';

import {
  BLOCKQUOTE, Builder, CODE_BLOCK, Compiled, DIVIDER, IMAGE, LIST, LIST_ITEM, MAX_CELL_SPANS, MAX_SPANS, MAX_TABLE_COLUMNS, MAX_TABLE_ROWS,
  MATH, MDX, RICH_TEXT, SENTINEL_CLOSE, SENTINEL_OPEN, STACK, TABLE, cpLength, cpSlice, linkTarget, plainText, pyStrip,
  type InlineTag, type Json,
} from './markdown.js';
import { MISSING, resolvePointer } from './json-pointer.js';
import { normalizeInputBound } from './catalog-controls.js';
import {
  AegisArtifactError, CheckSession, MAX_COMPILED_BYTES, MAX_PROGRAM_BYTES, MAX_SCRIPT_BLOCKS, artifactManifest, unfenced,
  type ScriptChecker,
} from './scripts.js';
import { displayText, imageReference, linkReference, nfcKey, stableId } from './host_values.js';
import { exported, leadingBom, safeFilename, tableShape, unicodeClash } from './download.js';
import { SvgError, svgFallback, svgProgram } from './svg.js';
import { defaultTypesetter, mathDiagnostic, typesetFormulas, type Typesetter } from './typeset.js';

export const CARD = 'LPCard_Default';
export const GRID = 'LPGrid_Default';
export const FLOW = 'LPFlow_Default';
/** The most columns a grid takes, and the most columns or rows one of its cells spans. */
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
export const CHART_COMPONENTS: Readonly<Record<string, string>> = { bar: BAR_CHART, line: LINE_CHART, area: AREA_CHART, scatter: SCATTER_CHART, pie: PIE_CHART };
export const CONTROL_COMPONENTS: ReadonlySet<string> = new Set([INPUT, SELECT, CHECKBOX, CHOICE_GROUP, SLIDER]);

/** Components an LP-MDX answer may emit besides the Markdown ones. */
export const LPMDX_COMPONENTS: ReadonlySet<string> = new Set([
  CARD, GRID, FLOW, CHIP, ICON, IMAGE, MEDIA_FRAME, PAGER, BUTTON, FORM, TABS, POPOVER, MAP, LIST_ROW, AEGIS, DOWNLOAD, ...CONTROL_COMPONENTS, ...Object.values(CHART_COMPONENTS),
]);
/** Where an image tag's address and a select's written-out options go in the data model. */
export const IMAGE_DATA_KEY = 'answer';
/** Where the Host's `data` and the answer's local state live in the data model. */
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
  code: 'file-code', doc: 'file-text', pdf: 'file-text', image: 'image', spreadsheet: 'file-spreadsheet',
  archive: 'file-archive', folder: 'folder', file: 'file',
};
export const MAX_PATH_LENGTH = 512;
export const MAX_COPY_LENGTH = 4096;
/** A carousel's items, as `LPPager_Default` takes them (as many as `LPTabs_Default` has tabs). */
export const MAX_CAROUSEL_ITEMS = 12;
export const MAX_CAROUSEL_LABEL = 200;
/** A slider's marks, as `LPSlider_Default` takes them. */
export const MAX_DOWNLOAD_COLUMNS = 50;
export const MAX_COLUMN_NAME = 120;
export const MAX_DOWNLOAD_LABEL = 80;
export const DOWNLOAD_FORMATS = ['csv', 'json'] as const;
/**
 * The largest magnitude a scatter value may have. Below it every span, tick and bound the renderers build
 * a scatter's axes from is a finite number: -1e308 and 1e308 are each finite, but the span between them is not.
 */
export const MAX_SCATTER_MAGNITUDE = 1e300;
export const MAX_SLIDER_MARKS = 20;
export const MAX_MARK_LABEL = 80;

/** What a lenient compile reads at a path it cannot see the value of, for a chart's rows. */
export const ASSUMED: unique symbol = Symbol('ASSUMED');

// Python `str.isspace()` characters, for `\s`, `split()` and `isspace()`.
const PY_SPACE = '\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const PY_SPACE_RUN = new RegExp(`[${PY_SPACE}]+`);
const PY_SPACE_CHAR = new RegExp(`^[${PY_SPACE}]$`);

const NAME = /[A-Za-z][A-Za-z0-9-]*/y;
const ATTR_NAME = /[A-Za-z_:][A-Za-z0-9_:.-]*/y;
const UNQUOTED = new RegExp(`[^${PY_SPACE}"'=<>\`/{}]+`, 'y');
const FENCE = /[ \t]*(`{3,}|~{3,})/y;
const BLANK_LINE_AT = /\n[ \t]*\n/y;
const ESM = /(?:import|export)[ \t]/y;
const SPACE = ' \t\r\n';
const FIELD_ID = /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/;
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const NUMBER = /^-?(?:0|[1-9][0-9]{0,14})(?:\.[0-9]{1,6})?$/;

/** Inline tags and the mark each one applies; `Link` makes its words a link. */
export const MARK_TAGS: Readonly<Record<string, string>> = {
  bold: 'bold', italic: 'italic', underline: 'underline', strikethrough: 'strikethrough', code: 'code',
};
export const LINK_TAG = 'Link';
export const CITE_TAG = 'cite';
export const ENTITY_TAG = 'entity';
export const INLINE_TAGS: ReadonlySet<string> = new Set([...Object.keys(MARK_TAGS), LINK_TAG, CITE_TAG, ENTITY_TAG]);
/** Tags whose content is one run of text; any other block tag inside them falls back to text. */
export const TEXT_TAGS: ReadonlySet<string> = new Set(['text', 'title', 'caption', 'label']);
/** Controls that bind a value below `/data/`; binding one declares its path. */
export const CONTROL_TAGS: ReadonlySet<string> = new Set(['input', 'textarea', 'date-picker', 'select', 'checkbox', 'radio-group', 'slider',
  'segmented-control']);
/** Tags read only by their parent: `option` in `select` / `segmented-control`, `radio` in `radio-group`. */
export const OPTION_TAGS: Readonly<Record<string, string>> = { select: 'option', 'radio-group': 'radio', 'segmented-control': 'option' };
/** Layout tags whose direct children may be one cell tag: `grid-item` in `grid`, `flow-item` in `flow`. */
export const ITEM_TAGS: Readonly<Record<string, string>> = { grid: 'grid-item', flow: 'flow-item' };
/** Tags read only by a `carousel`, each one of its items. */
export const CAROUSEL_ITEMS: ReadonlySet<string> = new Set(['carousel-item', 'carousel-media-item']);
/** Tags whose content is raw text up to their closing tag: a program, or SVG markup. */
export const RAW_TAGS: ReadonlySet<string> = new Set(['script-block', 'svg']);
const WRITING_BLOCK = 'writing-block';
export const BLOCK_TAGS: ReadonlySet<string> = new Set([
  ...TEXT_TAGS, 'blockquote', 'badge', 'icon', 'box', 'row', 'col', 'divider', 'spacer', 'card', ...Object.keys(ITEM_TAGS), ...Object.values(ITEM_TAGS),
  WRITING_BLOCK,
  'popover', 'popover-trigger', 'popover-content', 'segment',
  'list', 'list-item', 'file-list', 'map', 'table', 'table-section', 'table-row', 'table-cell', 'image', 'image-group', 'video', 'carousel', ...CAROUSEL_ITEMS, 'button',
  'follow-up', ...CONTROL_TAGS, ...Object.values(OPTION_TAGS), 'form', 'chart', 'pie-chart', 'download', ...RAW_TAGS,
]);
export const MAX_FOLLOW_UPS = 4;
export const KNOWN_TAGS: ReadonlySet<string> = new Set([...INLINE_TAGS, ...BLOCK_TAGS]);
/** Block tags that read as part of a sentence when their parent falls back to text. */
export const PHRASE_TAGS: ReadonlySet<string> = new Set(['badge', 'icon', 'button', 'download', 'image', 'table-cell', 'popover-trigger', ...Object.values(OPTION_TAGS)]);
/** Tags drawn as their own component, so `visible` may hide them. */
const NOT_COMPONENTS: ReadonlySet<string> = new Set([
  'table-section', 'table-row', 'table-cell', 'popover-trigger', 'popover-content', 'segment', ...Object.values(OPTION_TAGS),
]);
/** Attributes that would make a container tappable: only a repeated list row may be. */
export const TAP_ATTRIBUTES = ['action', 'toggle', 'set', 'copy', 'href'] as const;
const TAPPABLE_LOOKING: ReadonlySet<string> = new Set(['card', 'box', 'row', 'col', WRITING_BLOCK]);

// Tuples, in the order the authoring guide lists them.
const SIZES = ['sm', 'md', 'lg'] as const;
const GAPS = ['xs', 'sm', 'md', 'lg'] as const;
export const TONES = ['info', 'positive', 'success', 'warning', 'danger'] as const;
const TEXT_COLORS = ['default', 'muted', 'accent', 'secondary', ...TONES] as const;

/**
 * One accepted attribute: `enum` (one of `values`), `bool`, `text`, `int`, `number` or `raw` (a bare
 * name or any string, read by the tag itself).
 *
 * An attribute that is not `drawn` is accepted and ignored with a note: the renderers have no property
 * for it yet. So is an `enum` value in `ignored`: it is one of `values`, and the tag is drawn as if the
 * attribute were not written.
 */
export class Attr {
  readonly kind: string;
  readonly values: readonly string[];
  readonly low: number;
  readonly high: number;
  readonly drawn: boolean;
  readonly ignored: ReadonlySet<string>;
  /** The attribute of the same tag that says the same (`textAlign` is `align`); the guide teaches only that one. */
  readonly alias: string;

  constructor(kind: string, values: readonly string[] = [],
    options: { low?: number; high?: number; drawn?: boolean; ignored?: Iterable<string>; alias?: string } = {}) {
    this.kind = kind;
    this.values = values;
    this.low = options.low ?? 0;
    this.high = options.high ?? 0;
    this.drawn = options.drawn ?? true;
    this.ignored = new Set(options.ignored ?? []);
    this.alias = options.alias ?? '';
  }
}

function enumAttr(values: readonly string[], options: { drawn?: boolean; ignored?: readonly string[] } = {}): Attr {
  const ignored = options.ignored ?? [];
  return new Attr('enum', [...values, ...ignored], { drawn: options.drawn, ignored });
}

const TEXT_ATTR = new Attr('text');
const BOOL = new Attr('bool');
const RAW = new Attr('raw');
const NUM = new Attr('number');
const IGNORED_TEXT = new Attr('text', [], { drawn: false });
const ALIGN = enumAttr(['start', 'center', 'end']);
const IMAGE_RATIO = enumAttr(['square', 'portrait', 'wide', 'feature']);
const TEXT_LOOK = { color: new Attr('enum', TEXT_COLORS), align: ALIGN, textAlign: new Attr('enum', ALIGN.values, { alias: 'align' }) };
const STACK_ATTRS = {
  gap: new Attr('enum', GAPS), align: enumAttr(['start', 'center', 'end', 'stretch']),
  justify: enumAttr(['start', 'center', 'end', 'between']), wrap: BOOL,
  padding: enumAttr(['none', 'sm', 'md', 'lg']),
  background: enumAttr(['none', 'surface', 'muted', 'accent', ...TONES]),
  radius: enumAttr(['none', 'sm', 'md', 'lg', 'full']),
  border: enumAttr(['none', 'subtle', 'strong']),
};
const CONTROL_ATTRS = { bind: TEXT_ATTR, label: TEXT_ATTR, name: TEXT_ATTR, required: BOOL, disabled: BOOL };
const OPTION_ATTRS = { options: TEXT_ATTR, placeholder: TEXT_ATTR };
const CHART_TEXT = {
  title: TEXT_ATTR, caption: TEXT_ATTR, unit: TEXT_ATTR, summary: TEXT_ATTR, data: TEXT_ATTR,
  xAxis: TEXT_ATTR, series: TEXT_ATTR, seriesLabels: TEXT_ATTR, height: IGNORED_TEXT,
};
const { required: _sliderRequired, ...SLIDER_CONTROL_ATTRS } = CONTROL_ATTRS;
/** Every tag and the attributes it takes. The authoring guide is rendered from it. */
export const TAG_ATTRS: Record<string, Record<string, Attr>> = {
  text: { size: enumAttr(['xs', 'sm', 'md', 'lg']), ...TEXT_LOOK },
  title: { size: enumAttr(['sm', 'md', 'lg', 'xl']), ...TEXT_LOOK },
  caption: { ...TEXT_LOOK },
  label: { ...TEXT_LOOK, htmlFor: IGNORED_TEXT },
  ...Object.fromEntries(Object.keys(MARK_TAGS).map((name) => [name, {}])),
  [LINK_TAG]: { url: TEXT_ATTR, href: new Attr('text', [], { alias: 'url' }), title: IGNORED_TEXT },
  [CITE_TAG]: { source: TEXT_ATTR },
  [ENTITY_TAG]: { id: TEXT_ATTR },
  blockquote: {},
  badge: {
    label: TEXT_ATTR, color: enumAttr(['default', 'secondary', 'accent', ...TONES]),
    variant: enumAttr(['soft', 'solid', 'outline']), size: enumAttr(['sm', 'md']),
    pill: new Attr('bool', [], { drawn: false }),
  },
  icon: {
    name: TEXT_ATTR, size: new Attr('enum', SIZES), label: TEXT_ATTR,
    color: enumAttr(['default', 'muted', 'accent', 'secondary', ...TONES]),
  },
  box: { direction: enumAttr(['row', 'column']), ...STACK_ATTRS },
  row: { ...STACK_ATTRS },
  col: { ...STACK_ATTRS },
  divider: { emphasis: enumAttr(['normal', 'strong']), spacing: new Attr('enum', SIZES) },
  // In a row a spacer pushes what is before it and what is after it apart; elsewhere it draws nothing.
  spacer: { minSize: new Attr('enum', GAPS) },
  // A tone-coloured surface has no card tone: accepted, and drawn on the default surface.
  card: {
    padding: new Attr('enum', SIZES), background: enumAttr(['surface', 'muted', 'accent', ...TONES]),
    radius: enumAttr(['none', 'sm', 'md', 'lg', 'full']), variant: enumAttr(['flat', 'outline', 'elevated']),
  },
  grid: { columns: new Attr('int', [], { low: 1, high: MAX_GRID_COLUMNS }), gap: new Attr('enum', GAPS) },
  'grid-item': {
    span: new Attr('int', [], { low: 1, high: MAX_GRID_COLUMNS }), rowSpan: new Attr('int', [], { low: 1, high: MAX_ROW_SPAN }),
  },
  flow: { columns: new Attr('int', [], { low: 1, high: MAX_GRID_COLUMNS }), gap: new Attr('enum', GAPS) },
  // A flow item spans one column or all of them: any span over 1 is the whole width.
  'flow-item': {
    span: new Attr('int', [], { low: 1, high: MAX_GRID_COLUMNS }),
    aspectRatio: enumAttr(['square', 'portrait', 'wide', 'feature']),
  },
  [WRITING_BLOCK]: { subject: TEXT_ATTR, variant: enumAttr(['default', 'email']) },
  list: { ordered: BOOL, marker: new Attr('enum', ['bullet', 'number'], { alias: 'ordered' }), start: new Attr('int', [], { low: 0, high: 1_000_000 }) },
  'list-item': { checked: BOOL, label: TEXT_ATTR, description: TEXT_ATTR },
  'file-list': { data: TEXT_ATTR },
  map: { data: TEXT_ATTR, title: TEXT_ATTR, caption: TEXT_ATTR },
  table: {},
  // A `label` heads the section's rows; `header` and `footer` make all its rows header or footer rows.
  'table-section': { label: TEXT_ATTR, header: BOOL, footer: BOOL, rowDivider: new Attr('bool', [], { drawn: false }) },
  'table-row': { header: BOOL, footer: BOOL },
  'table-cell': {
    colSpan: new Attr('int', [], { low: 1, high: MAX_TABLE_COLUMNS }),
    rowSpan: new Attr('int', [], { low: 1, high: MAX_ROW_SPAN }), header: new Attr('bool', [], { drawn: false }),
    align: ALIGN,
  },
  // `preview` opens the renderer's own full-screen viewer; `action` sends a Host event instead.
  image: {
    src: TEXT_ATTR, alt: TEXT_ATTR, caption: TEXT_ATTR, ratio: IMAGE_RATIO,
    preview: BOOL, action: TEXT_ATTR, payload: TEXT_ATTR,
  },
  'image-group': { layout: enumAttr(['carousel', 'grid']), ratio: IMAGE_RATIO },
  video: { data: TEXT_ATTR },
  carousel: { label: TEXT_ATTR, gap: new Attr('enum', GAPS), showArrows: BOOL, visibleItems: new Attr('int', [], { low: 1, high: 3 }) },
  'carousel-item': {},
  'carousel-media-item': { src: TEXT_ATTR, alt: TEXT_ATTR, caption: TEXT_ATTR },
  'follow-up': { query: TEXT_ATTR },
  button: {
    action: TEXT_ATTR, payload: TEXT_ATTR, label: TEXT_ATTR, intent: enumAttr(['ink', 'accent', 'ghost', 'danger']),
    variant: enumAttr(['solid', 'soft', 'outline', 'ghost']), disabled: RAW,
    block: BOOL, fullWidth: new Attr('bool', [], { alias: 'block' }), size: new Attr('enum', SIZES),
    toggle: TEXT_ATTR, set: TEXT_ATTR, value: RAW, copy: TEXT_ATTR, href: TEXT_ATTR,
    submit: BOOL, type: new Attr('enum', ['button', 'submit'], { alias: 'submit' }),
  },
  input: { ...CONTROL_ATTRS, placeholder: TEXT_ATTR, inputType: enumAttr(['text', 'email', 'tel', 'url', 'number', 'password']) },
  textarea: { ...CONTROL_ATTRS, placeholder: TEXT_ATTR, rows: new Attr('int', [], { low: 2, high: 12 }) },
  'date-picker': { ...CONTROL_ATTRS, placeholder: TEXT_ATTR, min: TEXT_ATTR, max: TEXT_ATTR },
  select: { ...CONTROL_ATTRS, ...OPTION_ATTRS },
  option: { value: TEXT_ATTR, label: TEXT_ATTR, disabled: BOOL },
  checkbox: { ...CONTROL_ATTRS, lineThrough: BOOL },
  'radio-group': { ...CONTROL_ATTRS, options: TEXT_ATTR, direction: enumAttr(['column', 'row'], { drawn: false }) },
  radio: { value: TEXT_ATTR, label: TEXT_ATTR, disabled: BOOL },
  popover: { placement: enumAttr(['top', 'bottom', 'start', 'end']), label: TEXT_ATTR, closeLabel: TEXT_ATTR },
  'popover-trigger': {},
  'popover-content': {},
  'segmented-control': { ...CONTROL_ATTRS, options: TEXT_ATTR, default: new Attr('int', [], { low: 0, high: MAX_SEGMENTS - 1 }) },
  segment: { label: TEXT_ATTR, selected: BOOL },
  // LPSlider has no `required`: a slider always holds a value.
  slider: { ...SLIDER_CONTROL_ATTRS, min: NUM, max: NUM, step: NUM, marks: TEXT_ATTR },
  form: { action: TEXT_ATTR, payload: TEXT_ATTR, submitLabel: TEXT_ATTR, title: TEXT_ATTR, disabled: BOOL, progress: BOOL },
  chart: { ...CHART_TEXT, type: enumAttr(['bar', 'line', 'area', 'scatter']), layout: enumAttr(['horizontal', 'vertical']), stacked: BOOL, xAxisLabel: TEXT_ATTR },
  'pie-chart': { ...CHART_TEXT, donut: BOOL },
  download: { data: TEXT_ATTR, format: enumAttr([...DOWNLOAD_FORMATS]), filename: TEXT_ATTR, label: TEXT_ATTR, columns: TEXT_ATTR },
  'script-block': {
    fallback: TEXT_ATTR, maxHeight: new Attr('int', [], { low: 120, high: 4000 }), title: TEXT_ATTR,
    chrome: enumAttr(['default', 'none']),
  },
  // Every attribute of an svg is the drawing's own: it is read with the markup, not here.
  svg: {},
};
for (const name of BLOCK_TAGS) {
  if (!NOT_COMPONENTS.has(name) && name !== 'svg' && name !== 'follow-up') TAG_ATTRS[name].visible = RAW;
}
const CARD_TONES: Record<string, string> = {
  surface: 'default', muted: 'tonal', accent: 'accent', info: 'info', positive: 'positive', success: 'positive',
  warning: 'warning', danger: 'danger',
};
const CARD_PADDING: Record<string, string> = { sm: 'compact', md: 'standard', lg: 'spacious' };
const CHIP_TONES: Record<string, string> = {
  default: 'default', secondary: 'default', accent: 'accent', info: 'info',
  positive: 'positive', success: 'positive', warning: 'warning', danger: 'danger',
};
const ICON_TONES: Record<string, string> = { ...CHIP_TONES, muted: 'muted', secondary: 'muted' };
const TEXT_TONES: Record<string, string> = { ...ICON_TONES };
const STACK_BACKGROUNDS: Record<string, string> = { success: 'positive' };
const BUTTON_VARIANTS: Record<string, string> = { solid: 'accent', soft: 'ink', outline: 'ink', ghost: 'ghost' };
const INPUT_VALIDATION: Record<string, string> = {
  text: 'none', email: 'email', tel: 'phone-e164', url: 'url', number: 'number', password: 'none',
};

const REASONS: Record<string, string> = {
  unknown_tag: 'is not an LP-MDX tag; its text is shown instead',
  invalid_attribute: 'has an attribute that is not supported here or a value outside its tokens; its text is shown instead',
  expression_attribute: 'uses a {…} expression, which LP-MDX never runs; its text is shown instead',
  ignored_attribute: 'has an attribute the renderers do not draw yet; it was ignored',
  unclosed_tag: 'is never closed; the tag is dropped and its content kept',
  misnested_tag: 'is still open when its parent closes; the tag is dropped and its content kept',
  stray_close_tag: 'closes a tag that is not open; it was dropped',
  truncated_tag: 'is cut off before it ends; it was dropped',
  misplaced_tag: 'is not allowed in this place; its text is shown instead',
  undeclared_action: 'names an action the request does not declare; its text is shown instead',
  invalid_payload: "has a payload its action's payload_schema refuses; its text is shown instead",
  unsafe_image: 'needs an HTTP, HTTPS, or image data URL; its alt text is shown instead',
  image_source_not_allowed: 'refers to an image data path that did not resolve to a string; its alt text is shown instead',
  too_large: 'holds more than its component can; its text is shown instead',
  invalid_table_span: 'has a cell whose rowSpan or colSpan overlaps another cell or runs past its header, section or footer; its text is shown instead',
  export_not_allowed: "offers a data path for download that the request's exports do not list; its text is shown instead",
  invalid_download_data: 'points at data that cannot be saved as a CSV or JSON file; its text is shown instead',
  invalid_map_data: 'points at map place data its component cannot draw; its text is shown instead',
  invalid_file_list_data: 'points at file-list data its component cannot draw; its text is shown instead',
  invalid_follow_up: 'needs a nonempty query and plain text; its text is shown without an action',
  follow_up_limit: `is past the limit of ${MAX_FOLLOW_UPS} suggestions; its label is shown without an action`,
  invalid_video_data: 'points at missing or invalid video metadata',
  unknown_source: 'names a source id the request does not provide; that id is dropped',
  unknown_entity: 'names an entity id the request does not provide; its fallback text is shown instead',
  unsupported_syntax: 'is an import or export, which LP-MDX does not run; it is shown as text',
  invalid_path: 'names a data path that is not a JSON Pointer below /data/; its text is shown instead',
  undeclared_path: "names a data path that neither the request's data nor a control in the answer declares; its text is shown instead",
  unsafe_link: 'needs a valid absolute link target; its text is shown instead',
  tap_not_allowed: 'can be tapped only as a repeated list row, which an answer does not have; its text is shown instead',
  invalid_chart_data: 'points at chart data its component cannot draw; its text is shown instead',
  conflicting_path: 'binds a data path that overlaps a path bound earlier in the answer or runs through a value in data that is not an object; its text is shown instead',
  script_invalid: 'holds a program or drawing the Aegis checker refuses; its fallback text is shown instead',
  script_timeout: 'was not checked in time; its fallback text is shown instead',
  script_unavailable: 'could not be checked because the Aegis checker is not available; its fallback text is shown instead',
  script_limit: 'is over a script-block limit; its fallback text is shown instead',
};

/**
 * The chart data shapes of the InsightChart components, as `catalog_data_shapes` reads them from the
 * Atlas catalog (`metadata.extensions.littlepress.dataShapes`); only the bounds the compiler reads.
 * `test/mdx.test.mjs` checks them against `ui-foundation/surface/contracts/catalog/generated/littlepress-atlas-catalog.json`.
 */
export const CHART_DATA_SHAPES: Readonly<Record<string, { items: { minItems: number; maxItems: number }; seriesFields: { maxItems: number } }>> = {
  [BAR_CHART]: { items: { minItems: 1, maxItems: 20 }, seriesFields: { maxItems: 4 } },
  [LINE_CHART]: { items: { minItems: 2, maxItems: 31 }, seriesFields: { maxItems: 4 } },
  [AREA_CHART]: { items: { minItems: 3, maxItems: 31 }, seriesFields: { maxItems: 3 } },
  [SCATTER_CHART]: { items: { minItems: 2, maxItems: 50 }, seriesFields: { maxItems: 4 } },
  [PIE_CHART]: { items: { minItems: 2, maxItems: 6 }, seriesFields: { maxItems: 1 } },
};

let iconNameCache: ReadonlySet<string> | undefined;

/** The icon names `LPIcon_Default` accepts, from the packaged base catalog. */
export function iconNames(): ReadonlySet<string> {
  if (iconNameCache === undefined) {
    const icon = baseCatalogManifest().components.find((component) => component.wire_name === ICON) as Json | undefined;
    const names = icon?.props_schema?.properties?.name?.enum;
    iconNameCache = new Set(Array.isArray(names) ? names : []);
  }
  return iconNameCache;
}

// ---------------------------------------------------------------------------------------------
// Python string helpers.

function has(object: unknown, key: string): boolean {
  return isRecord(object) && Object.hasOwn(object, key);
}

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Set an own property, even `__proto__`, as a Python dict item. */
function setOwn(object: Json, key: string, value: unknown): void {
  Object.defineProperty(object, key, { value, writable: true, enumerable: true, configurable: true });
}

/** `str.split()` with no argument. */
function pyWords(text: string): string[] {
  return text.split(PY_SPACE_RUN).filter(Boolean);
}

function matchAt(pattern: RegExp, text: string, position: number): RegExpExecArray | null {
  pattern.lastIndex = position;
  return pattern.exec(text);
}

/** `_BLANK_LINE.search(text, start, end)`: where the first blank line starts, or -1. */
function blankLine(text: string, start = 0, end = text.length): number {
  const pattern = /\n[ \t]*\n/g;
  pattern.lastIndex = start;
  const found = pattern.exec(text);
  return found === null || found.index + found[0].length > end ? -1 : found.index;
}

/** `text.rfind("\n", 0, end)`. */
function lineStart(text: string, end: number): number {
  return end <= 0 ? -1 : text.lastIndexOf('\n', end - 1);
}

/** Whether `text[start:end]` holds more than `limit` code points. */
function overLimit(text: string, start: number, end: number, limit: number): boolean {
  return end - start > limit && cpLength(text.slice(start, end)) > limit;
}

/** The index `count` code points after `start`, at most `text.length`. */
function cpAdvance(text: string, start: number, count: number): number {
  let index = start;
  for (let step = 0; step < count && index < text.length; step += 1) {
    const unit = text.charCodeAt(index);
    index += unit >= 0xd800 && unit <= 0xdbff && index + 1 < text.length
      && (text.charCodeAt(index + 1) & 0xfc00) === 0xdc00 ? 2 : 1;
  }
  return Math.min(index, text.length);
}

function isDigits(text: string): boolean {
  return /^[0-9]+$/.test(text);
}

// ---------------------------------------------------------------------------------------------
// Scanning: where the tags are.

export class Text {
  constructor(public start: number, public end: number) {}
}

export type AttrValue = string | boolean;

export class Tag {
  kind: string; // "open", "close" or "self" (self-closing)
  name: string;
  start: number;
  end: number;
  attrs: Record<string, AttrValue> = Object.create(null);
  /** (code, attribute) for what the scanner already knows is wrong: an expression, a duplicate or an unquoted value. */
  problems: [string, string][] = [];
  lineStart = false;

  constructor(kind: string, name: string, start: number, end: number) {
    this.kind = kind;
    this.name = name;
    this.start = start;
    this.end = end;
  }
}

const OK = 'ok';
const PARTIAL = 'partial';
const INVALID = 'invalid';

function skipSpace(text: string, index: number): number {
  while (index < text.length && SPACE.includes(text[index])) index += 1;
  return index;
}

/** Past a `{…}` expression starting at `index`, counting nested braces and quotes. */
function skipExpression(text: string, index: number): [string, number] {
  let depth = 0;
  let quote = '';
  let position = index;
  let points = 0; // code points from `index` to `position`, as Python counts `position - index`
  const step = (): void => {
    const unit = text.charCodeAt(position);
    if (!((unit & 0xfc00) === 0xdc00 && position > index && (text.charCodeAt(position - 1) & 0xfc00) === 0xd800)) points += 1;
    position += 1;
  };
  while (position < text.length) {
    const char = text[position];
    if (points > MAX_TAG_LENGTH) return [INVALID, position];
    if (quote) {
      if (char === '\\') step();
      else if (char === quote) quote = '';
    } else if ('"\'`'.includes(char)) {
      quote = char;
    } else if (char === '{') {
      depth += 1;
    } else if (char === '}') {
      depth -= 1;
      if (depth === 0) return [OK, position + 1];
    } else if (char === '\n' && matchAt(BLANK_LINE_AT, text, position) !== null) {
      return [INVALID, position];
    }
    if (position < text.length) step();
  }
  return [PARTIAL, position];
}

/**
 * Read the tag at `text[start] == "<"`.
 *
 * `partial` means the text ends before the tag could end, so more text may still make it a tag;
 * `invalid` means the `<` is ordinary text (`a < b`, `<https://…>`).
 */
export function parseTag(text: string, start: number): [string, Tag | null] {
  const length = text.length;
  let position = start + 1;
  const closing = position < length && text[position] === '/';
  if (closing) position += 1;
  if (position >= length) return [PARTIAL, null];
  const nameMatch = matchAt(NAME, text, position);
  if (nameMatch === null) return [INVALID, null];
  const name = nameMatch[0];
  position = NAME.lastIndex;
  if (position >= length) return [PARTIAL, null];
  if (closing) {
    position = skipSpace(text, position);
    if (position >= length) return [PARTIAL, null];
    if (text[position] !== '>') return [INVALID, null];
    return [OK, new Tag('close', name, start, position + 1)];
  }
  const tag = new Tag('open', name, start, start);
  for (;;) {
    const spaced = position;
    position = skipSpace(text, position);
    if (overLimit(text, start, position, MAX_TAG_LENGTH) || blankLine(text, spaced, position) !== -1) return [INVALID, null];
    if (position >= length) return [PARTIAL, null];
    const char = text[position];
    if (char === '>') {
      tag.end = position + 1;
      return [OK, tag];
    }
    if (char === '/') {
      if (position + 1 >= length) return [PARTIAL, null];
      if (text[position + 1] !== '>') return [INVALID, null];
      tag.kind = 'self';
      tag.end = position + 2;
      return [OK, tag];
    }
    // `<a@b.com>`, `<https://…>`: a name runs straight into something a tag cannot hold.
    if (position === spaced) return [INVALID, null];
    if (char === '{') {
      const [status, next] = skipExpression(text, position);
      if (status !== OK) return [status, null];
      position = next;
      tag.problems.push(['expression_attribute', '{…}']);
      continue;
    }
    const attrMatch = matchAt(ATTR_NAME, text, position);
    if (attrMatch === null) return [INVALID, null];
    const attr = attrMatch[0];
    position = ATTR_NAME.lastIndex;
    const after = position;
    position = skipSpace(text, position);
    if (position >= length) return [PARTIAL, null];
    let value: AttrValue = true;
    if (text[position] !== '=') {
      position = after;
    } else {
      position = skipSpace(text, position + 1);
      if (position >= length) return [PARTIAL, null];
      const quote = text[position];
      if (quote === '"' || quote === "'") {
        // A value runs at most to the tag's length limit, so a stray quote costs little.
        const limit = cpAdvance(text, start, MAX_TAG_LENGTH);
        let close = text.indexOf(quote, position + 1);
        if (close >= limit) close = -1;
        if (close === -1) {
          if (limit >= length && blankLine(text, position) === -1) return [PARTIAL, null];
          return [INVALID, null];
        }
        value = text.slice(position + 1, close);
        if (blankLine(value) !== -1 || overLimit(text, start, close, MAX_TAG_LENGTH)) return [INVALID, null];
        position = close + 1;
      } else if (quote === '{') {
        const [status, next] = skipExpression(text, position);
        if (status !== OK) return [status, null];
        position = next;
        tag.problems.push(['expression_attribute', attr]);
        value = '';
      } else {
        const unquoted = matchAt(UNQUOTED, text, position);
        if (unquoted === null) return [INVALID, null];
        tag.problems.push(['invalid_attribute', attr]);
        value = unquoted[0];
        position = UNQUOTED.lastIndex;
      }
    }
    if (Object.hasOwn(tag.attrs, attr)) tag.problems.push(['invalid_attribute', attr]);
    tag.attrs[attr] = value;
  }
}

export type Item = Text | Tag;

export interface Scan {
  items: Item[];
  /** Where an unfinished tag starts at the very end of the text, if one does. */
  partial: number | null;
  /** Offsets of top-of-line `import` / `export` statements outside code. */
  esm: number[];
  /** A raw tag (`script-block`, `svg`) whose closing tag has not arrived, starting at `partial`. */
  rawUnclosed: Tag | null;
}

/**
 * Split `text` into plain text and tags, skipping code fences, inline code and escapes.
 *
 * `final` says no more text will come: an svg whose quotes never balance is then read in recovery mode
 * (see `rawEnd`) instead of waiting for more.
 */
export function scan(text: string, options: { final?: boolean } = {}): Scan {
  const final = options.final ?? false;
  const items: Item[] = [];
  const esm: number[] = [];
  const length = text.length;
  let index = 0;
  let textStart = 0;
  let partial: number | null = null;
  let rawUnclosed: Tag | null = null;
  let writing: Tag | null = null;
  const spans = new CodeSpans(text);
  while (index < length) {
    if (index === 0 || text[index - 1] === '\n') {
      const fence = matchAt(FENCE, text, index);
      if (fence !== null) {
        const marker = fence[1];
        const fenceEnd = FENCE.lastIndex;
        const lineEnd = text.indexOf('\n', fenceEnd);
        const info = text.slice(fenceEnd, lineEnd === -1 ? length : lineEnd);
        if (!(marker[0] === '`' && info.includes('`'))) {
          index = fenceEnd_(text, lineEnd, marker);
          continue;
        }
      }
      if (writing === null && matchAt(ESM, text, index) !== null) esm.push(index);
    }
    const char = text[index];
    if (char === '\\') {
      index += 2;
    } else if (char === '`') {
      index = spans.end(index);
    } else if (char === '<' && (index + 1 >= length || text[index + 1] === '/' || /[A-Za-z]/.test(text[index + 1]))) {
      // A writing block is Markdown. Only its own end tag has meaning here.
      if (writing !== null && !text.startsWith('</writing-block', index)) {
        index += 1;
        continue;
      }
      const [status, tag] = parseTag(text, index);
      if (writing !== null && (tag === null || tag.name !== WRITING_BLOCK || tag.kind !== 'close')) {
        index += 1;
        continue;
      }
      if (status === OK && tag !== null) {
        let raw: Tag | string | null = tag.kind === 'open' && RAW_TAGS.has(tag.name) ? rawEnd(text, tag) : null;
        if (raw === PARTIAL && final && tag.name === 'svg') {
          raw = rawEnd(text, tag, true);
          if (!(raw instanceof Tag)) raw = PARTIAL;
        }
        if (raw === PARTIAL) {
          // A program or drawing is read only once it is whole: until its closing tag arrives, it and
          // everything after it are its source.
          partial = index;
          rawUnclosed = tag;
          break;
        }
        if (textStart < index) items.push(new Text(textStart, index));
        const lineBegin = lineStart(text, index) + 1;
        tag.lineStart = !pyStrip(text.slice(lineBegin, index));
        items.push(tag);
        index = textStart = tag.end;
        if (tag.name === WRITING_BLOCK) writing = tag.kind === 'open' ? tag : null;
        if (raw instanceof Tag) {
          if (tag.end < raw.start) items.push(new Text(tag.end, raw.start));
          items.push(raw);
          index = textStart = raw.end;
        }
      } else if (status === PARTIAL) {
        partial = index;
        break;
      } else {
        index += 1;
      }
    } else {
      index += 1;
    }
  }
  if (writing !== null && !final) {
    // The opening tag is the last item. Keep the preceding answer while the draft arrives.
    items.pop();
    partial = writing.start;
  }
  const end = partial === null ? length : partial;
  if (textStart < end) items.push(new Text(textStart, end));
  return { items, partial, esm, rawUnclosed };
}

const SCRIPT_CLOSE = /<\/script-block[ \t\r\n]*>/g;
const XML_NAME = /[A-Za-z_:][A-Za-z0-9_:.-]*/y;
const CLOSE_END = /[ \t\r\n]*>/y;

/**
 * The closing tag of the raw element `tag` opens, or `partial` while it has not arrived. A program is
 * read verbatim up to the first `</script-block>`; an svg is read as XML up to the `</svg>` that closes
 * it (see the Python docstring for the recovery mode).
 */
function rawEnd(text: string, tag: Tag, recover = false): Tag | string {
  if (tag.name === 'script-block') {
    SCRIPT_CLOSE.lastIndex = tag.end;
    const found = SCRIPT_CLOSE.exec(text);
    return found === null ? PARTIAL : new Tag('close', tag.name, found.index, found.index + found[0].length);
  }
  let depth = 1;
  let position = tag.end;
  for (;;) {
    const start = text.indexOf('<', position);
    if (start === -1) return PARTIAL;
    if (text.startsWith('<!--', start)) {
      const end = text.indexOf('-->', start + 4);
      if (end === -1) return PARTIAL;
      position = end + 3;
    } else if (text.startsWith('<![CDATA[', start)) {
      const end = text.indexOf(']]>', start + 9);
      if (end === -1) return PARTIAL;
      position = end + 3;
    } else if (text.startsWith('<!', start) || text.startsWith('<?', start)) {
      // A declaration or processing instruction (refused when the svg is read).
      const end = markupEnd(text, start + 2, recover);
      if (end === -1) return PARTIAL;
      position = end;
    } else if (text.startsWith('</', start)) {
      const name = matchAt(XML_NAME, text, start + 2);
      if (name === null) {
        position = start + 2;
        continue;
      }
      const nameEnd = start + 2 + name[0].length;
      const close = matchAt(CLOSE_END, text, nameEnd);
      if (close === null) {
        if (!pyStrip(text.slice(nameEnd))) return PARTIAL;
        position = nameEnd;
        continue;
      }
      const closeEnd = nameEnd + close[0].length;
      if (name[0] === 'svg') {
        depth -= 1;
        if (depth === 0) return new Tag('close', tag.name, start, closeEnd);
      }
      position = closeEnd;
    } else {
      const name = matchAt(XML_NAME, text, start + 1);
      if (name === null) {
        position = start + 1; // a lone `<` in text
        continue;
      }
      const end = markupEnd(text, start + 1 + name[0].length, recover);
      if (end === -1) return PARTIAL;
      // A tag cut short by a broken quote (it ends at a `<`) opens nothing it could close.
      if (name[0] === 'svg' && text[end - 1] === '>' && text[end - 2] !== '/') depth += 1;
      position = end;
    }
  }
}

/** Just past the `>` that ends a tag or declaration, outside quoted values; -1 if not yet. */
function markupEnd(text: string, position: number, recover = false): number {
  let quote = '';
  while (position < text.length) {
    const char = text[position];
    if (quote) {
      if (char === quote) quote = '';
      else if (recover && char === '<') return position;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '>') {
      return position + 1;
    }
    position += 1;
  }
  return -1;
}

/** Where a fenced code block that opens on the line ending at `lineEnd` ends. */
function fenceEnd_(text: string, lineEnd: number, marker: string): number {
  if (lineEnd === -1) return text.length;
  const closing = new RegExp(`[ \\t]*${marker[0] === '`' ? '`' : '~'}{${marker.length},}[ \\t]*(?:\\n|$)`, 'y');
  let position = lineEnd + 1;
  while (position < text.length) {
    if (matchAt(closing, text, position) !== null) return closing.lastIndex;
    const nextLine = text.indexOf('\n', position);
    position = nextLine === -1 ? text.length : nextLine + 1;
  }
  return text.length;
}

/** Finds where inline code spans end, in linear time over a whole answer. */
class CodeSpans {
  private readonly blanks: number[];
  private readonly failed = new Map<number, number>();

  constructor(private readonly text: string) {
    this.blanks = [...text.matchAll(/\n[ \t]*\n/g)].map((found) => found.index);
  }

  /** Past the code span opening at `start`, or past its backticks when it never closes. */
  end(start: number): number {
    const text = this.text;
    let runEnd = start;
    while (runEnd < text.length && text[runEnd] === '`') runEnd += 1;
    const size = runEnd - start;
    let low = 0;
    let high = this.blanks.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.blanks[middle] < runEnd) low = middle + 1;
      else high = middle;
    }
    const limit = low < this.blanks.length ? this.blanks[low] : text.length;
    if (this.failed.get(size) === limit) return runEnd;
    let position = runEnd;
    for (;;) {
      const found = text.indexOf('`', position);
      if (found === -1 || found >= limit) {
        this.failed.set(size, limit);
        return runEnd;
      }
      let end = found;
      while (end < text.length && text[end] === '`') end += 1;
      if (end - found === size) return end;
      position = end;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// The tag tree.

export class Element {
  tag: Tag;
  children: Node[] = [];
  close: Tag | null;
  /** `unclosed_tag` or `misnested_tag` when the element never closed in order. */
  broken: string | null = null;
  /** A form only: a submit button inside it never closed in order and was dropped. */
  lostSubmit = false;

  constructor(tag: Tag, close: Tag | null = null) {
    this.tag = tag;
    this.close = close;
  }

  get name(): string {
    return this.tag.name;
  }

  /** Starts its own line and is not an inline tag: it is a block, not part of a paragraph. */
  get isBlock(): boolean {
    return this.tag.lineStart && !INLINE_TAGS.has(this.name);
  }

  /** Ends at a blank line if still open: an inline tag, or an unknown tag inside a line. */
  get phrasing(): boolean {
    return INLINE_TAGS.has(this.name) || (!this.tag.lineStart && !BLOCK_TAGS.has(this.name));
  }

  /** Its words form their own paragraph when its parent falls back to text. */
  get separate(): boolean {
    return this.isBlock || (BLOCK_TAGS.has(this.name) && !PHRASE_TAGS.has(this.name));
  }
}

export type Node = Text | Element;

export interface Tree {
  nodes: Node[];
  /** Elements still open where the text ends, outermost first. */
  openAtEnd: Element[];
  stray: Tag[];
}

/** Nest the scanned tags; an inline tag never spans a blank line. */
export function buildTree(text: string, items: readonly Item[]): Tree {
  const root: Node[] = [];
  const stack: Element[] = [];
  const stray: Tag[] = [];
  const siblings = (): Node[] => (stack.length ? stack[stack.length - 1].children : root);
  for (const item of items) {
    if (item instanceof Text) {
      let start = item.start;
      while (stack.length && stack[stack.length - 1].phrasing) {
        const blank = blankLine(text, start, item.end);
        if (blank === -1) break;
        if (start < blank) siblings().push(new Text(start, blank));
        while (stack.length && stack[stack.length - 1].phrasing) stack.pop()!.broken = 'unclosed_tag';
        start = blank;
      }
      if (start < item.end) siblings().push(new Text(start, item.end));
    } else if (item.kind === 'open') {
      const element = new Element(item);
      siblings().push(element);
      stack.push(element);
    } else if (item.kind === 'self') {
      siblings().push(new Element(item, item));
    } else {
      let match = -1;
      for (let index = stack.length - 1; index >= 0; index -= 1) {
        if (stack[index].name === item.name) {
          match = index;
          break;
        }
      }
      if (match === -1) {
        stray.push(item);
        continue;
      }
      while (stack.length - 1 > match) stack.pop()!.broken = 'misnested_tag';
      stack.pop()!.close = item;
    }
  }
  for (const element of stack) element.broken = 'unclosed_tag';
  return { nodes: root, openAtEnd: [...stack], stray };
}

/** Replace every element that never closed in order with its own content. */
function splice(nodes: Node[], broken: Element[], followUps: ReadonlySet<number>, form: Element | null = null): Node[] {
  const out: Node[] = [];
  for (const node of nodes) {
    if (node instanceof Element) {
      if (node.name === 'follow-up') {
        if (node.broken !== null || !followUps.has(node.tag.start)) {
          node.broken = node.broken ?? 'misplaced_tag';
          broken.push(node);
        }
        out.push(node);
        continue;
      }
      node.children = splice(node.children, broken, followUps, node.name === 'form' ? node : form);
      if (node.broken !== null) {
        if (form !== null && isSubmit(node)) form.lostSubmit = true;
        broken.push(node);
        out.push(...node.children);
        continue;
      }
    }
    out.push(node);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Compiling the tree.

/** This element is drawn as plain text; `code` and `attr` say why. */
class Degrade extends Error {
  readonly code: string;
  readonly attr: string;
  readonly detail: string;

  constructor(code: string, attr = '', detail = '') {
    super(code);
    this.code = code;
    this.attr = attr;
    this.detail = detail;
  }
}

interface Note {
  code: string;
  offset: number;
  name: string;
  detail: string;
}

interface Snapshot {
  components: number;
  top: number;
  uses: number;
  journal: number;
  form: [FormScope, number, string | null, boolean] | null;
}

/** The form whose content is being compiled: its fields and submit button so far. */
class FormScope {
  fields: [string, string][] = [];
  submitLabel: string | null = null;
  submitDisabled = false;
  /** A submit button in the form fell back; the form cannot be drawn without it. */
  submitFailed = false;
}

/** An action the request declares, in its JSON form (`AnswerAction`). */
export interface AnswerAction {
  name: string;
  risk: string;
  loading_behavior: string;
  invokes_model: boolean;
  payload_schema: Json;
}

/** A Host-supplied grounding source a `<cite>` tag may name by `id` (`AnswerSource`). */
export interface AnswerSource {
  id: string;
  kind?: 'web' | 'code' | 'file';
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

/** One key-value attribute of an entity card (`AnswerEntityField`). */
export interface AnswerEntityField {
  label: string;
  value: string;
}

/** A Host-supplied entity an `<entity>` tag may name by `id` (`AnswerEntity`). */
export interface AnswerEntity {
  id: string;
  name: string;
  category: string;
  image_url?: string | null;
  subtitle?: string | null;
  fields?: AnswerEntityField[] | null;
  url?: string | null;
}

interface BuilderOptions {
  final: boolean;
  actions: Map<string, AnswerAction>;
  data: Json | null | undefined;
  openTail: (source: string) => string;
  declared: Map<string, unknown>;
  conflicts?: ReadonlySet<number>;
  own?: Map<number, unknown>;
  reserving?: ReadonlySet<number> | null;
  lenient?: boolean;
  scripts?: CheckSession;
  exports?: readonly string[];
  sources?: Map<string, AnswerSource>;
  entities?: Map<string, AnswerEntity>;
}

type JournalEntry =
  | ['count', string, number | undefined]
  | ['drawn', number, string | undefined]
  | ['stored', string, string]
  | ['group', string]
  | ['aegis']
  | ['cell', string]
  | ['normalized_path', string, unknown]
  | ['answer'];

export class MdxBuilder extends Builder {
  tagList: InlineTag[];
  text: string;
  final: boolean;
  actions: Map<string, AnswerAction>;
  data: Json;
  openTail: (source: string) => string;
  notes: Note[] = [];
  declared: Map<string, unknown>;
  conflicts: ReadonlySet<number>;
  own: Map<number, unknown>;
  reserving: ReadonlySet<number> | null;
  lenient: boolean;
  removed: Map<number, [string, string]> = new Map();
  failures: Map<number, [string, string]> = new Map();
  drawnControls: Map<number, string> = new Map();
  journal: JournalEntry[] = [];
  /** The cell tag (`grid-item`) the block content being compiled may hold, if any. */
  itemTag: string | null = null;
  inPopover = false;
  /** The carousel whose items are being compiled: its items belong only there. */
  carousel: string | null = null;
  /** How many carousels the tag being compiled is inside; no carousel goes inside another. */
  carouselDepth = 0;
  /** How each cell drawn from a `grid-item` or `flow-item` is laid out, by component id. */
  cellLayouts: Map<string, Json> = new Map();
  followUpCount = 0;
  firstFollowUp: string | null = null;
  uses: string[] = [];
  /** Normalized values to apply onto copied `/data/` paths (e.g. punycode URLs). */
  normalizedPaths: Map<string, unknown> = new Map();
  /** The `/data/` paths the Host lets a `<download>` save, apart from what it may read. */
  exports: readonly string[];
  sourcesById: Map<string, AnswerSource>;
  entitiesById: Map<string, AnswerEntity>;
  form: FormScope | null = null;
  scripts: CheckSession;
  aegisCount = 0;
  assets: Map<string, Uint8Array> = new Map();

  constructor(out: Compiled, text: string, options: BuilderOptions) {
    const tagList: InlineTag[] = [];
    super(out, tagList, { math: true });
    this.tagList = tagList;
    this.text = text;
    this.final = options.final;
    this.actions = options.actions;
    this.data = options.data ?? {};
    this.openTail = options.openTail;
    this.declared = options.declared;
    this.conflicts = options.conflicts ?? new Set();
    this.own = options.own ?? new Map();
    this.reserving = options.reserving ?? null;
    this.lenient = options.lenient ?? false;
    this.scripts = options.scripts ?? new CheckSession();
    this.exports = [...(options.exports ?? [])];
    this.sourcesById = options.sources ?? new Map();
    this.entitiesById = options.entities ?? new Map();
  }

  // -- notes -----------------------------------------------------------------------------------

  note(code: string, offset: number, name: string, detail = ''): void {
    this.notes.push({ code, offset, name, detail });
  }

  // -- block content ---------------------------------------------------------------------------

  /** Blocks for `nodes`: block tags become components, everything else Markdown. */
  async blockContent(nodes: readonly Node[], parent: string | null, tail = false): Promise<string[]> {
    const ids: string[] = [];
    let run: Node[] = [];
    let lastFromRun = false;
    for (const node of nodes) {
      // At the top a block tag starts its own line; inside a container every non-inline tag is a block.
      if (node instanceof Element && !INLINE_TAGS.has(node.name) && (node.tag.lineStart || parent !== null)) {
        ids.push(...this.run(run, parent));
        run = [];
        ids.push(...await this.element(node, parent));
        lastFromRun = false;
      } else {
        run.push(node);
      }
    }
    if (run.length) {
      const produced = this.run(run, parent, tail);
      ids.push(...produced);
      lastFromRun = produced.length > 0;
    }
    if (parent === null) this.out.openLast = lastFromRun;
    return ids;
  }

  /** One stretch of Markdown, with its inline tags. */
  run(nodes: readonly Node[], parent: string | null, tail = false): string[] {
    return this.markdown(this.inlineSource(nodes), parent, tail);
  }

  markdown(source: string, parent: string | null, tail = false): string[] {
    if (!pyStrip(source)) return [];
    if (tail) source = this.openTail(source);
    const tokens = MDX.parse(source, {});
    return this.blocks(tokens, 0, tokens.length, parent);
  }

  /** Markdown source for `nodes`: inline tags as sentinels, every other tag left out. */
  inlineSource(nodes: readonly Node[], strip = false): string {
    const parts: string[] = [];
    for (const node of nodes) {
      if (node instanceof Text) {
        parts.push(this.text.slice(node.start, node.end));
        continue;
      }
      if (node.name === 'follow-up') {
        parts.push(plainTextOf(this.plain(node.children)));
        continue;
      }
      if (RAW_TAGS.has(node.name)) {
        // A program or drawing reads as its fallback text, never as its source.
        if (!strip && node.close !== null) this.note('misplaced_tag', node.tag.start, node.name);
        const words = plainTextOf(this.rawFallback(node));
        parts.push((strip ? node.separate : node.isBlock) ? `\n\n${words}\n\n` : words);
        continue;
      }
      let inner = this.inlineSource(node.children, strip);
      if ((node.name === 'table-cell' || Object.values(OPTION_TAGS).includes(node.name)) && inner
        && !PY_SPACE_CHAR.test(inner[inner.length - 1])) {
        inner += ' ';
      }
      if (strip) {
        if (node.name === ENTITY_TAG) {
          const rawId = node.tag.attrs.id;
          const entity = typeof rawId === 'string' ? this.entitiesById.get(rawId) : undefined;
          if (entity !== undefined) {
            parts.push(entity.name);
            continue;
          }
        }
        if (node.name === CITE_TAG) {
          parts.push(inner);
          continue;
        }
        inner = pyStrip(inner) ? inner : attributeText(node);
        parts.push(node.separate ? `\n\n${inner}\n\n` : inner);
        continue;
      }
      if (node.name === CITE_TAG) {
        parts.push(this.inlineCite(node) + inner);
        continue;
      }
      if (node.name === ENTITY_TAG) {
        parts.push(this.inlineEntity(node, inner));
        continue;
      }
      const marks = this.inlineMarks(node);
      if (marks === null) {
        inner = pyStrip(inner) ? inner : attributeText(node);
        parts.push(node.isBlock ? `\n\n${inner}\n\n` : inner);
      } else {
        parts.push(this.sentinel(marks[0]) + inner + this.sentinel(marks[1]));
      }
    }
    return parts.join('');
  }

  /** `_inline_cite`: one sentinel per known, distinct source id the tag names; unknown ids are noted. */
  inlineCite(node: Element): string {
    const openSource = this.text.slice(node.tag.start, node.tag.end);
    let values: Json;
    try {
      values = this.attributes(node);
    } catch (error) {
      if (!(error instanceof Degrade)) throw error;
      this.note(error.code, node.tag.start, node.name, error.attr);
      return '';
    }
    const raw = values.source;
    const ids = typeof raw === 'string' ? raw.split(',').map(pyStrip).filter(Boolean) : [];
    if (!ids.length) {
      this.note('invalid_attribute', node.tag.start, node.name, 'source');
      return '';
    }
    const emitted: string[] = [];
    for (const sid of new Set(ids)) {
      if (!this.sourcesById.has(sid)) {
        this.note('unknown_source', node.tag.start, node.name, sid);
        continue;
      }
      emitted.push(this.sentinel({ action: 'cite', value: JSON.stringify({ sourceId: sid, index: 1 }), source: openSource }));
    }
    return emitted.join('');
  }

  /** `_inline_entity`: the Host entity the tag names, or its own words when it names none. */
  inlineEntity(node: Element, inner: string): string {
    const openSource = this.text.slice(node.tag.start, node.tag.end);
    let values: Json;
    try {
      values = this.attributes(node);
    } catch (error) {
      if (!(error instanceof Degrade)) throw error;
      this.note(error.code, node.tag.start, node.name, error.attr);
      return inner;
    }
    const raw = values.id;
    if (typeof raw !== 'string' || !pyStrip(raw)) {
      this.note('invalid_attribute', node.tag.start, node.name, 'id');
      return inner;
    }
    const eid = pyStrip(raw);
    const entity = this.entitiesById.get(eid);
    if (entity === undefined) {
      this.note('unknown_entity', node.tag.start, node.name, eid);
      return inner;
    }
    return this.sentinel({ action: 'entity', value: JSON.stringify({ entityId: eid, name: entity.name }), source: openSource });
  }

  sentinel(tag: InlineTag): string {
    this.tagList.push(tag);
    return `${SENTINEL_OPEN}${this.tagList.length - 1}${SENTINEL_CLOSE}`;
  }

  /** The opening and closing effect of an inline tag, or `null` when it is dropped. */
  inlineMarks(node: Element): [InlineTag, InlineTag] | null {
    const closeSource = node.close !== null ? this.text.slice(node.close.start, node.close.end) : '';
    const openSource = this.text.slice(node.tag.start, node.tag.end);
    if (!INLINE_TAGS.has(node.name)) {
      this.note(BLOCK_TAGS.has(node.name) ? 'misplaced_tag' : 'unknown_tag', node.tag.start, node.name);
      return null;
    }
    let values: Json;
    try {
      values = this.attributes(node);
    } catch (reason) {
      if (!(reason instanceof Degrade)) throw reason;
      this.note(reason.code, node.tag.start, node.name, reason.attr);
      return null;
    }
    if (node.name === LINK_TAG) {
      const href = has(values, 'url') ? values.url : values.href;
      if (typeof href !== 'string' || !href) {
        this.note('invalid_attribute', node.tag.start, node.name, 'url');
        return null;
      }
      return [{ action: 'link+', value: linkTarget(href), source: openSource }, { action: 'link-', value: null, source: closeSource }];
    }
    const mark = MARK_TAGS[node.name];
    return [{ action: 'mark+', value: mark, source: openSource }, { action: 'mark-', value: mark, source: closeSource }];
  }

  /** Spans for the content of a text tag. */
  inlineContent(nodes: readonly Node[]): Json[] {
    const source = pyStrip(this.inlineSource(nodes));
    if (!source) return [];
    const tokens: Token[] = MDX.parseInline(source, {});
    return tokens.length ? this.spans(tokens[0].children ?? []) : [];
  }

  /** The words of `nodes` with no tags and no marks, on one line. */
  plain(nodes: readonly Node[]): string {
    return pyWords(this.inlineContent(nodes).map((span) => String(span.text)).join('')).join(' ');
  }

  // -- data paths ------------------------------------------------------------------------------

  /** The value at a `/data/` path the answer names, which must be declared. */
  readPath(attr: string, raw: unknown, options: { own?: number; assume?: unknown } = {}): unknown {
    if (typeof raw !== 'string' || dataSegments(raw) === null) throw new Degrade('invalid_path', attr);
    const assume = Object.hasOwn(options, 'assume') ? options.assume : MISSING;
    const own = options.own;
    let value = resolvePointer(this.data, raw.slice(DATA_PREFIX.length - 1));
    if (value === MISSING && this.lenient) {
      value = own !== undefined && this.own.has(own) ? this.own.get(own) : (assume === MISSING ? ASSUMED : assume);
    } else if (value === MISSING) {
      if (this.declared.has(raw)) value = this.declared.get(raw);
      else if (own !== undefined && this.own.has(own)) value = this.own.get(own);
      else throw new Degrade(overlaps(raw, this.declared.keys()) ? 'conflicting_path' : 'undeclared_path', attr);
    }
    this.uses.push(raw);
    return value;
  }

  /** A boolean written literally (`true`, `false`, a bare name) or as a `/data/` path. */
  flag(attr: string, raw: unknown): boolean | Json {
    if (raw === true || raw === 'true') return true;
    if (raw === 'false') return false;
    if (typeof raw === 'string' && raw.startsWith('/')) {
      if (typeof this.readPath(attr, raw, { assume: false }) !== 'boolean') throw new Degrade('invalid_attribute', attr);
      return { path: raw };
    }
    throw new Degrade('invalid_attribute', attr);
  }

  /** What of `data` the drawn components use, plus the values controls declare. */
  dataSlice(): Json {
    const out: Json = {};
    for (const path of this.uses) {
      const key = (dataSegments(path) ?? [''])[0];
      if (has(this.data, key) && !Object.hasOwn(out, key)) setOwn(out, key, structuredClone(this.data[key]));
    }
    for (const path of this.uses) {
      if (this.declared.has(path) && resolvePointer(this.data, path.slice(DATA_PREFIX.length - 1)) === MISSING) {
        putMissing(out, dataSegments(path) ?? [], this.declared.get(path));
      }
    }
    for (const [path, value] of this.normalizedPaths) {
      const segments = dataSegments(path);
      if (segments !== null && segments.length) setExistingPointer(out, segments, structuredClone(value));
    }
    return out;
  }

  // -- elements --------------------------------------------------------------------------------

  /** The element's attributes, checked against its tag; throws `Degrade` on a bad one. */
  attributes(node: Element): Json {
    for (const [code, attr] of node.tag.problems) throw new Degrade(code, attr);
    const spec = Object.hasOwn(TAG_ATTRS, node.name) ? TAG_ATTRS[node.name] : {};
    const values: Json = {};
    for (const [attr, raw] of Object.entries(node.tag.attrs)) {
      const rule = Object.hasOwn(spec, attr) ? spec[attr] : undefined;
      if (rule === undefined) throw new Degrade('invalid_attribute', attr);
      const value = attributeValue(rule, raw);
      if (value === null) throw new Degrade('invalid_attribute', attr);
      if (!rule.drawn) {
        this.note('ignored_attribute', node.tag.start, node.name, attr);
        continue;
      }
      values[attr] = value;
    }
    return values;
  }

  /** Components for one block tag, or its text when it cannot be drawn as written. */
  async element(node: Element, parent: string | null): Promise<string[]> {
    if (node.name === 'follow-up') return this.followUp(node, parent);
    if (RAW_TAGS.has(node.name) && node.close === null) {
      // Never closed (noted where the answer ended): its fallback text, and nothing of it run.
      return this.fallback(node, parent);
    }
    const snapshot = this.checkpoint();
    const uses = snapshot.uses;
    // A cell tag belongs directly in its layout tag; nothing inside this element inherits that.
    const allowed = this.itemTag;
    this.itemTag = null;
    try {
      if (this.removed.has(node.tag.start) && isBindingControl(node.tag)) {
        const [code, attr] = this.removed.get(node.tag.start)!;
        throw new Degrade(code, attr);
      }
      if (!KNOWN_TAGS.has(node.name)) throw new Degrade('unknown_tag');
      if (TAPPABLE_LOOKING.has(node.name)) {
        const tap = TAP_ATTRIBUTES.find((attr) => Object.hasOwn(node.tag.attrs, attr));
        if (tap !== undefined) throw new Degrade('tap_not_allowed', tap);
      }
      if (node.name === 'svg') {
        // The drawing's attributes are read with its markup; only a `{…}` or an unquoted value is wrong here.
        for (const [code, attr] of node.tag.problems) throw new Degrade(code, attr);
      }
      const values = node.name === 'svg' ? {} : this.attributes(node);
      if (node.name === 'list-item' || NOT_COMPONENTS.has(node.name)
        || (Object.values(ITEM_TAGS).includes(node.name) && node.name !== allowed)) {
        // These belong in a list, table, row, select, radio group or grid, which read them.
        throw new Degrade('misplaced_tag');
      }
      let visible: boolean | Json | null = null;
      if (Object.hasOwn(values, 'visible')) {
        const raw = values.visible;
        delete values.visible;
        visible = this.flag('visible', raw);
      }
      if (CAROUSEL_ITEMS.has(node.name) && (this.carousel === null || parent !== this.carousel)) throw new Degrade('misplaced_tag');
      const ids = await this.draw(node, values, parent);
      if (!ids.length) {
        // A tag that draws nothing (an empty box, a submit button) reads nothing either.
        this.uses.length = uses;
      } else if (visible !== null) {
        for (const blockId of ids) this.out.components.get(blockId)!.visible = visible;
      }
      return ids;
    } catch (reason) {
      if (!(reason instanceof Degrade)) throw reason;
      // Nothing the tag did stays: the answer goes on as if it had been its text, ids included.
      this.rollBack(snapshot);
      if (this.form !== null && isSubmit(node)) this.form.submitFailed = true;
      this.note(reason.code, node.tag.start, node.name, reason.attr || reason.detail);
      for (const start of controlStarts(node)) {
        if (!this.failures.has(start)) this.failures.set(start, [reason.code, reason.attr || reason.detail]);
      }
      return this.fallback(node, parent);
    } finally {
      this.itemTag = allowed;
    }
  }

  /** Where the control tags start whose component is still in the answer. */
  drawn(): Set<number> {
    const found = new Set<number>();
    for (const [start, blockId] of this.drawnControls) if (this.out.components.has(blockId)) found.add(start);
    return found;
  }

  override _id(parent: string | null, kind: string): string {
    const key = parent === null ? '/' : `${parent}/${kind}`;
    this.journal.push(['count', key, this.counts.get(key)]);
    return super._id(parent, kind);
  }

  /** Keep an image address or written-out choices at `/answer/<group>/<key>`. */
  store(group: string, key: string, value: unknown): void {
    if (!Object.hasOwn(this.out.data, IMAGE_DATA_KEY)) {
      this.journal.push(['answer']);
      this.out.data[IMAGE_DATA_KEY] = {};
    }
    const groups = this.out.data[IMAGE_DATA_KEY];
    if (!Object.hasOwn(groups, group)) {
      this.journal.push(['group', group]);
      groups[group] = {};
    }
    this.journal.push(['stored', group, key]);
    groups[group][key] = value;
  }

  checkpoint(): Snapshot {
    const form = this.form;
    return {
      components: this.out.components.size, top: this.out.top.length, uses: this.uses.length,
      journal: this.journal.length,
      form: form === null ? null : [form, form.fields.length, form.submitLabel, form.submitDisabled],
    };
  }

  /** Put the compiler back as it was before the tag. Notes stay: they say why the tag fell back. */
  rollBack(snapshot: Snapshot): void {
    const extra = this.out.components.size - snapshot.components;
    if (extra > 0) {
      for (const key of [...this.out.components.keys()].slice(-extra)) this.out.components.delete(key);
    }
    this.out.top.length = Math.min(this.out.top.length, snapshot.top);
    this.uses.length = Math.min(this.uses.length, snapshot.uses);
    while (this.journal.length > snapshot.journal) {
      const entry = this.journal.pop()!;
      if (entry[0] === 'count') {
        if (entry[2] === undefined) this.counts.delete(entry[1]);
        else this.counts.set(entry[1], entry[2]);
      } else if (entry[0] === 'drawn') {
        if (entry[2] === undefined) this.drawnControls.delete(entry[1]);
        else this.drawnControls.set(entry[1], entry[2]);
      } else if (entry[0] === 'stored') {
        delete this.out.data[IMAGE_DATA_KEY][entry[1]][entry[2]];
      } else if (entry[0] === 'group') {
        delete this.out.data[IMAGE_DATA_KEY][entry[1]];
      } else if (entry[0] === 'aegis') {
        this.aegisCount -= 1;
      } else if (entry[0] === 'cell') {
        this.cellLayouts.delete(entry[1]);
      } else if (entry[0] === 'normalized_path') {
        if (entry[2] === MISSING) this.normalizedPaths.delete(entry[1]);
        else this.normalizedPaths.set(entry[1], entry[2]);
      } else {
        delete this.out.data[IMAGE_DATA_KEY];
      }
    }
    if (snapshot.form !== null) {
      const [form, fields, label, disabled] = snapshot.form;
      form.fields.length = Math.min(form.fields.length, fields);
      form.submitLabel = label;
      form.submitDisabled = disabled;
    }
  }

  fallback(node: Element, parent: string | null): string[] {
    if (RAW_TAGS.has(node.name)) return this.markdown(plainTextOf(this.rawFallback(node)), parent);
    let source = this.inlineSource(node.children, true);
    if (!pyStrip(source)) source = attributeText(node);
    return this.markdown(source, parent);
  }

  async draw(node: Element, values: Json, parent: string | null): Promise<string[]> {
    const name = node.name;
    if (TEXT_TAGS.has(name)) return this.textBlock(node, values, parent);
    if (name === 'blockquote') return this.container(node, parent, 'q', { component: BLOCKQUOTE });
    if (name === 'badge') return this.badge(node, values, parent);
    if (name === 'icon') return this.icon(node, values, parent);
    if (name === 'box' || name === 'row' || name === 'col') return this.stack(node, values, parent);
    if (name === 'divider') {
      const divider: Json = { id: this._id(parent, 'd'), component: DIVIDER, emphasis: values.emphasis ?? 'normal' };
      if (Object.hasOwn(values, 'spacing')) divider.spacing = values.spacing;
      return [this._add(parent, divider)];
    }
    if (name === 'card') return this.container(node, parent, 'k', this.cardProps(node, values), node.children);
    if (name === WRITING_BLOCK) return this.writingBlock(node, values, parent);
    if (name === 'spacer') return []; // Only a row reads its spacers (see `spacedRow`).
    if (name === 'grid') return this.grid(node, values, parent);
    if (name === 'flow') return this.flow(node, values, parent);
    if (Object.values(ITEM_TAGS).includes(name)) return this.cell(node, values, parent);
    if (name === 'list') return this.bulletList(node, values, parent);
    if (name === 'file-list') return this.fileListBlock(values, parent);
    if (name === 'map') return this.mapBlock(values, parent);
    if (name === 'table') return this.table(node, parent);
    if (name === 'image') return this.image(values, parent);
    if (name === 'image-group') return this.imageGroup(node, values, parent);
    if (name === 'video') return this.video(node, values, parent);
    if (name === 'carousel') return this.carouselBlock(node, values, parent);
    if (name === 'carousel-item') return this.carouselItem(node, parent);
    // Every photo of a media carousel opens in the preview, as ChatGPT's media items do.
    if (name === 'carousel-media-item') return this.image({ ...values, ratio: 'feature', preview: true }, parent);
    if (name === 'button') return this.button(node, values, parent);
    if (name === 'popover') return this.popoverBlock(node, values, parent);
    if (name === 'segmented-control') return this.segmentedControl(node, values, parent);
    if (CONTROL_TAGS.has(name)) return this.control(node, values, parent);
    if (name === 'form') return this.formBlock(node, values, parent);
    if (name === 'chart' || name === 'pie-chart') return this.chart(node, values, parent);
    if (name === 'download') return this.download(node, values, parent);
    if (name === 'script-block') return this.scriptBlock(node, values, parent);
    if (name === 'svg') return this.svgBlock(node, parent);
    throw new Degrade('misplaced_tag');
  }

  textBlock(node: Element, values: Json, parent: string | null): string[] {
    let role = 'body';
    let level: number | null = null;
    let kind = 'p';
    if (node.name === 'text') {
      role = ({ xs: 'caption', sm: 'caption', md: 'body', lg: 'heading' } as Json)[values.size ?? 'md'];
    } else if (node.name === 'title') {
      role = ({ sm: 'heading', md: 'heading', lg: 'title', xl: 'display' } as Json)[values.size ?? 'md'];
      level = role === 'heading' ? 2 : 1;
      kind = 'h';
    } else {
      role = 'caption';
    }
    const look: Json = {};
    if (Object.hasOwn(values, 'color')) look.tone = TEXT_TONES[values.color];
    const align = Object.hasOwn(values, 'align') ? values.align : values.textAlign;
    if (align !== undefined && align !== null) look.align = align;
    const spans = this.inlineContent(node.children);
    const ids: string[] = [];
    for (let start = 0; start < spans.length; start += MAX_SPANS) {
      const component: Json = { id: this._id(parent, kind), component: RICH_TEXT, role, ...look, content: spans.slice(start, start + MAX_SPANS) };
      if (level !== null) component.headingLevel = level;
      ids.push(this._add(parent, component));
    }
    return ids;
  }

  /** A component whose children are the tag's block content; dropped when it has none. */
  async container(
    node: Element, parent: string | null, kind: string, props: Json, children?: readonly Node[], itemTag: string | null = null,
  ): Promise<string[]> {
    const blockId = this._id(parent, kind);
    const component: Json = { id: blockId, ...props, children: [] };
    this._add(parent, component);
    const outer = this.itemTag;
    this.itemTag = itemTag;
    try {
      component.children = await this.blockContent(children ?? node.children, blockId);
    } finally {
      this.itemTag = outer;
    }
    if (!component.children.length) {
      this._drop(parent, blockId);
      return [];
    }
    return [blockId];
  }

  stack(node: Element, values: Json, parent: string | null): Promise<string[]> {
    const horizontal = node.name === 'row' || (node.name === 'box' && values.direction === 'row');
    const props: Json = {
      component: STACK, axis: horizontal ? 'horizontal' : 'vertical',
      gap: values.gap ?? (horizontal ? 'sm' : 'md'),
      align: values.align ?? (horizontal ? 'center' : 'stretch'),
      justify: values.justify ?? 'start', wrap: values.wrap ?? false,
    };
    for (const key of ['padding', 'border', 'radius']) if (Object.hasOwn(values, key)) props[key] = values[key];
    if (Object.hasOwn(values, 'background')) props.background = STACK_BACKGROUNDS[values.background] ?? values.background;
    if (horizontal && node.children.some((child) => child instanceof Element && child.name === 'spacer')) {
      return this.spacedRow(node, props, parent);
    }
    return this.container(node, parent, 's', props);
  }

  /**
   * A row with spacers: the blocks between spacers are groups, pushed apart by the free space.
   * Spacers that split the row lay its groups out with `justify="between"`; a group of more than one
   * block becomes a row of its own with the row's look. A spacer's `minSize` is the least space
   * between groups. Spacers only before or after everything push it to the end or the centre.
   */
  async spacedRow(node: Element, props: Json, parent: string | null): Promise<string[]> {
    const groups: Node[][] = [[]];
    let least: string | null = null;
    for (const child of node.children) {
      if (!(child instanceof Element && child.name === 'spacer')) {
        groups[groups.length - 1].push(child);
        continue;
      }
      let size: string | null = null;
      try {
        size = this.attributes(child).minSize ?? null;
      } catch (reason) {
        if (!(reason instanceof Degrade)) throw reason;
        this.note(reason.code, child.tag.start, child.name, reason.attr);
      }
      if (size !== null && (least === null || GAPS.indexOf(size as never) > GAPS.indexOf(least as never))) least = size;
      groups.push([]);
    }

    const blockId = this._id(parent, 's');
    const component: Json = { id: blockId, ...props, children: [] };
    this._add(parent, component);
    const drawn: [number, string[]][] = [];
    for (const [index, group] of groups.entries()) {
      const ids = await this.blockContent(group, blockId);
      if (ids.length) drawn.push([index, ids]);
    }

    if (!drawn.length) {
      this._drop(parent, blockId);
      return [];
    }
    if (drawn.length > 1) {
      component.justify = 'between';
      if (least !== null) component.gap = least;
    } else {
      const index = drawn[0][0];
      const before = index > 0;
      const after = index < groups.length - 1;
      component.justify = before && after ? 'center' : before ? 'end' : 'start';
    }

    for (const [order, [, found]] of drawn.entries()) {
      let ids = found;
      if (ids.length > 1 && drawn.length > 1) {
        // Keep the group together: its blocks share one slot of the outer row, and lean to the side
        // the slot sits on, for a renderer that gives each slot an equal share.
        const groupId = this._id(blockId, 's');
        const inner: Json = {};
        for (const [key, value] of Object.entries(props)) {
          if (!['padding', 'background', 'border', 'radius'].includes(key)) inner[key] = value;
        }
        const side = order === 0 ? 'start' : order === drawn.length - 1 ? 'end' : 'center';
        this.out.components.set(groupId, { id: groupId, ...inner, justify: side, children: ids });
        ids = [groupId];
      }
      component.children.push(...ids);
    }
    return [blockId];
  }

  async grid(node: Element, values: Json, parent: string | null, minItemWidth = 'medium'): Promise<string[]> {
    const columns: number = values.columns ?? 2;
    const ids = await this.container(node, parent, 'g', {
      component: GRID, columns, gap: values.gap ?? 'md', minItemWidth,
    }, undefined, 'grid-item');
    if (ids.length) {
      const grid = this.out.components.get(ids[0])!;
      // A cell never spans more columns than the grid has; the renderers also cut a span
      // to the columns a narrow screen leaves.
      const spans: Json[] = grid.children.map((child: string) => this.cellLayouts.get(child) ?? {});
      if (spans.some((span) => Object.keys(span).length)) {
        grid.itemSpans = spans.map((span) => ({
          ...(Math.min(span.columns ?? 1, columns) > 1 ? { columns: Math.min(span.columns, columns) } : {}),
          ...((span.rows ?? 1) > 1 ? { rows: span.rows } : {}),
        }));
      }
    }
    return ids;
  }

  async flow(node: Element, values: Json, parent: string | null): Promise<string[]> {
    const ids = await this.container(node, parent, 'f', {
      component: FLOW, columns: values.columns ?? 2, gap: values.gap ?? 'md', minItemWidth: 'medium',
    }, undefined, 'flow-item');
    if (ids.length) {
      const flow = this.out.components.get(ids[0])!;
      const layouts: Json[] = flow.children.map((child: string) => this.cellLayouts.get(child) ?? {});
      if (layouts.some((layout) => Object.keys(layout).length)) flow.itemLayouts = layouts;
    }
    return ids;
  }

  /** One grid cell or flow item: its only block as it is, or its blocks stacked in a column. */
  async cell(node: Element, values: Json, parent: string | null): Promise<string[]> {
    let ids = await this.container(node, parent, 's', {
      component: STACK, axis: 'vertical', gap: 'md', align: 'stretch', justify: 'start', wrap: false,
    });
    if (!ids.length) return [];
    const cell = this.out.components.get(ids[0])!;
    if (cell.children.length === 1) {
      const child = this.out.components.get(cell.children[0])!;
      // Keep both conditions when the cell and its only block control visibility.
      if (!Object.hasOwn(node.tag.attrs, 'visible') || !Object.hasOwn(child, 'visible')) {
        this._drop(parent, cell.id);
        ids = [...cell.children];
      }
    }
    const layout: Json = {};
    if (node.name === 'grid-item') {
      if ((values.span ?? 1) > 1) layout.columns = values.span;
      if ((values.rowSpan ?? 1) > 1) layout.rows = values.rowSpan;
    } else {
      if ((values.span ?? 1) > 1) layout.fullWidth = true;
      if (Object.hasOwn(values, 'aspectRatio')) layout.aspectRatio = values.aspectRatio;
    }
    if (Object.keys(layout).length) {
      this.journal.push(['cell', ids[0]]);
      this.cellLayouts.set(ids[0], layout);
    }
    return ids;
  }

  cardProps(node: Element, values: Json): Json {
    // A tone is a tinted card: the theme's colour for it mixed into the surface, in light and dark.
    const background = values.background ?? 'surface';
    const props: Json = { component: CARD, tone: CARD_TONES[background], padding: CARD_PADDING[values.padding ?? 'md'] };
    for (const key of ['variant', 'radius']) if (Object.hasOwn(values, key)) props[key] = values[key];
    return props;
  }

  badge(node: Element, values: Json, parent: string | null): string[] {
    const label = values.label || this.plain(node.children);
    if (!label) return [];
    const chip: Json = { id: this._id(parent, 'x'), component: CHIP, label, tone: CHIP_TONES[values.color ?? 'default'] };
    for (const key of ['variant', 'size']) if (Object.hasOwn(values, key)) chip[key] = values[key];
    return [this._add(parent, chip)];
  }

  icon(node: Element, values: Json, parent: string | null): string[] {
    const name = values.name;
    if (typeof name !== 'string' || !iconNames().has(name)) throw new Degrade('invalid_attribute', 'name');
    const component: Json = {
      id: this._id(parent, 'n'), component: ICON, name, size: values.size ?? 'md',
      tone: ICON_TONES[values.color ?? 'default'], decorative: !Object.hasOwn(values, 'label'),
    };
    if (Object.hasOwn(values, 'label')) component.label = values.label;
    return [this._add(parent, component)];
  }

  async bulletList(node: Element, values: Json, parent: string | null): Promise<string[]> {
    const items = this.only(node, 'list-item');
    if (items.length > MAX_LIST_ITEMS) throw new Degrade('too_large');
    if (!items.length) return [];
    const ordered = Boolean(values.ordered) || values.marker === 'number';
    const blockId = this._id(parent, 'l');
    const component: Json = { id: blockId, component: LIST, ordered, children: [] };
    if (ordered) component.start = values.start ?? 1;
    this._add(parent, component);
    for (const item of items) component.children.push(await this.listItem(item, blockId));
    return [blockId];
  }

  async listItem(item: Element, parent: string): Promise<string> {
    const itemId = this._id(parent, 'i');
    const component: Json = { id: itemId, component: LIST_ITEM, children: [] };
    this._add(parent, component);
    const uses = this.uses.length;
    let values: Json | null = null;
    try {
      values = this.attributes(item);
      if (Object.hasOwn(values, 'visible')) {
        const raw = values.visible;
        delete values.visible;
        component.visible = this.flag('visible', raw);
      }
    } catch (reason) {
      if (!(reason instanceof Degrade)) throw reason;
      values = null;
      this.uses.length = Math.min(this.uses.length, uses);
      delete component.visible;
      this.note(reason.code, item.tag.start, item.name, reason.attr);
      component.children = this.fallback(item, itemId);
    }
    if (values !== null) {
      if (Object.hasOwn(values, 'checked')) component.checked = values.checked;
      const children: string[] = [];
      for (const [key, role] of [['label', 'body'], ['description', 'caption']] as const) {
        if (values[key]) {
          children.push(this._add(itemId, {
            id: this._id(itemId, 'p'), component: RICH_TEXT, role, content: [{ text: cpSlice(values[key], 0, 4000) }],
          }));
        }
      }
      children.push(...await this.blockContent(item.children, itemId));
      component.children = children;
    }
    if (!component.children.length) {
      // An empty item still shows its marker, as an empty Markdown item does.
      const textId = this._id(itemId, 'p');
      this._add(itemId, { id: textId, component: RICH_TEXT, role: 'body', content: [{ text: ' ' }] });
      component.children = [textId];
    }
    return itemId;
  }

  /** The element's `children` tags; anything else in it besides spacing is misplaced. */
  only(node: Element, ...children: string[]): Element[] {
    const found: Element[] = [];
    for (const entry of node.children) {
      if (entry instanceof Text) {
        if (pyStrip(this.text.slice(entry.start, entry.end))) throw new Degrade('misplaced_tag', '', 'text');
      } else if (!children.includes(entry.name)) {
        throw new Degrade('misplaced_tag', '', entry.name);
      } else {
        found.push(entry);
      }
    }
    return found;
  }

  /** A `table-row`'s attributes and cells. */
  tableRow(row: Element): [Json, Json[]] {
    const values = this.attributes(row);
    if (values.header && values.footer) throw new Degrade('invalid_attribute', 'footer');
    const cells: Json[] = [];
    for (const cell of this.only(row, 'table-cell')) {
      const cellValues = this.attributes(cell);
      const content = this.inlineContent(cell.children);
      if (content.length > MAX_CELL_SPANS) throw new Degrade('too_large');
      const entry: Json = { content };
      for (const span of ['colSpan', 'rowSpan']) {
        if ((cellValues[span] ?? 1) > 1) entry[span] = cellValues[span];
      }
      if (Object.hasOwn(cellValues, 'align')) entry.align = cellValues.align;
      cells.push(entry);
    }
    return [values, cells];
  }

  /**
   * An `LPTable_Default`. Header rows (`table-row header` or `table-section header`) go first and
   * footer rows (`footer`) last, wherever they are written. A labelled `table-section` becomes a
   * row of one cell across every column that heads its rows (`sectionRows`); once one is written,
   * every body row belongs to a labelled section. A `rowSpan` stays inside its header, section
   * (or run of rows) or footer and never overlaps another cell.
   */
  table(node: Element, parent: string | null): string[] {
    const header: Json[][] = [];
    const footer: Json[][] = [];
    // The body in groups, each with its section label (`null` for none).
    const groups: [string | null, Json[][]][] = [];
    let labelled = false;
    // Whether the last group is a run of rows written outside any section, which goes on.
    let run = false;
    for (const child of this.only(node, 'table-row', 'table-section')) {
      if (child.name === 'table-row') {
        const [values, cells] = this.tableRow(child);
        // An empty row is kept where a span from above may cover it (see `reached`); one that
        // would start a group of its own covers nothing. Header and footer rows move to the top
        // and the bottom wherever they are written, so only an ordinary body row is held to the sections.
        const edge = values.header || values.footer;
        if (!cells.length && !edge && (labelled || !run)) continue;
        if (values.header) {
          header.push(cells);
        } else if (values.footer) {
          footer.push(cells);
        } else if (labelled) {
          throw new Degrade('misplaced_tag', '', 'table-row');
        } else if (run) {
          groups[groups.length - 1][1].push(cells);
        } else {
          groups.push([null, [cells]]);
          run = true;
        }
        continue;
      }
      const section = this.attributes(child);
      const label: string | null = Object.hasOwn(section, 'label') ? section.label : null;
      if (section.header && section.footer) throw new Degrade('invalid_attribute', 'footer');
      const kind = section.header ? 'header' : section.footer ? 'footer' : null;
      if (label !== null && (kind || !pyStrip(label))) throw new Degrade('invalid_attribute', 'label');
      const rows: Json[][] = [];
      for (const row of this.only(child, 'table-row')) {
        const [values, cells] = this.tableRow(row);
        // A row's place comes from its section.
        if (values.header || values.footer) throw new Degrade('misplaced_tag', '', 'table-row');
        rows.push(cells);
      }
      if (kind === 'header') {
        header.push(...rows);
      } else if (kind === 'footer') {
        footer.push(...rows);
      } else if (label === null && labelled && rows.some((row) => row.length)) {
        throw new Degrade('misplaced_tag', '', 'table-section');
      } else {
        labelled = labelled || label !== null;
        groups.push([label, rows]);
        run = false;
      }
    }
    // An empty row stays only where a span from above covers some of its columns: it gives that
    // span its rows, and its free columns are filled below like a short row's.
    const sets = (): Json[][][] => [header, ...groups.map(([, rows]) => rows), footer];
    for (const rows of sets()) rows.splice(0, rows.length, ...reached(rows));
    const plain = groups.reduce((sum, [, rows]) => sum + rows.length, 0);
    const sections = groups.filter(([label]) => label !== null).length;
    if (!plain) throw new Degrade('misplaced_tag', '', 'table-row');
    if (header.length > MAX_HEADER_ROWS || footer.length > MAX_FOOTER_ROWS || plain + sections + footer.length > MAX_TABLE_ROWS) {
      throw new Degrade('too_large');
    }
    const placed = sets().map((rows) => placeCells(rows));
    const columns = Math.max(0, ...placed.flatMap((widths) => widths.map(([width]) => width)));
    if (columns > MAX_TABLE_COLUMNS) throw new Degrade('too_large');
    sets().forEach((rows, index) => {
      rows.forEach((line, at) => {
        // A short row is filled with empty cells, as a GFM table is.
        for (let missing = columns - placed[index][at][1]; missing > 0; missing -= 1) line.push({ content: [] });
      });
    });
    const lines: Json[][] = [];
    const sectionRows: number[] = [];
    for (const [label, rows] of groups) {
      if (label !== null) {
        sectionRows.push(lines.length);
        const cell: Json = { content: [{ text: pyStrip(label) }] };
        if (columns > 1) cell.colSpan = columns;
        lines.push([cell]);
      }
      lines.push(...rows);
    }
    lines.push(...footer);
    const component: Json = {
      id: this._id(parent, 't'), component: TABLE,
      columns: Array.from({ length: columns }, () => ({ align: 'start' })), rows: lines,
    };
    if (header.length) component.header = header;
    if (sectionRows.length) component.sectionRows = sectionRows;
    if (footer.length) component.footerRows = footer.length;
    return [this._add(parent, component)];
  }

  image(values: Json, parent: string | null): string[] {
    // A leading slash stays a JSON Pointer. The Host decides whether to load the resolved image reference.
    let source: unknown = values.src;
    if (typeof source === 'string' && source.startsWith('/')) {
      let pointer = source;
      if (source.startsWith(DATA_PREFIX) && !has(this.data, DATA_KEY)) pointer = source.slice(DATA_PREFIX.length - 1);
      source = resolvePointer(this.data, pointer);
      if (source === MISSING || typeof source !== 'string') throw new Degrade('image_source_not_allowed', 'src');
    }
    const resolved = imageReference(source);
    if (resolved === null) throw new Degrade('unsafe_image', 'src');
    source = resolved;
    // A tap does one thing: open the renderer's own preview, or send a declared Host event
    // (the Host opens its own viewer or page). Nothing else can be tapped on an image.
    let tap: Json | null = null;
    if (Object.hasOwn(values, 'action')) {
      if (values.preview) throw new Degrade('invalid_attribute', 'preview');
      if (!(pyStrip(values.alt ?? '') || pyStrip(values.caption ?? ''))) {
        // A button needs a name: the image's alt text, or else its caption.
        throw new Degrade('invalid_attribute', 'alt');
      }
      tap = this.hostEvent(values);
    } else if (Object.hasOwn(values, 'payload')) {
      throw new Degrade('invalid_attribute', 'payload');
    }
    const blockId = this._id(parent, 'v');
    this.store('images', blockId, source);
    const component: Json = {
      id: blockId, component: IMAGE, source: { path: `/${IMAGE_DATA_KEY}/images/${blockId}` },
      alt: values.alt ?? '', ratio: values.ratio ?? 'wide',
    };
    if (values.caption) component.caption = values.caption;
    if (values.preview) component.preview = true;
    // While the answer streams, the renderers ignore every tap, so it is sent as is.
    if (tap !== null) component.tapAction = tap;
    return [this._add(parent, component)];
  }

  video(node: Element, values: Json, parent: string | null): string[] {
    const dataPath = values.data;
    if (dataPath === undefined) throw new Degrade('invalid_attribute', 'data');
    const video = this.readPath('data', dataPath);
    if (video !== ASSUMED) {
      if (!isRecord(video) || stableId(video.id) === null || displayText(video.title, 200) === null) {
        throw new Degrade('invalid_video_data', 'data');
      }
      const normalized: Json = { ...video };
      for (const [key, validate] of [['poster', imageReference], ['url', linkReference]] as const) {
        const address = video[key];
        if (address === undefined || address === null) continue;
        const url = validate(address);
        if (url === null) {
          this.note('invalid_video_data', node.tag.start, node.name, key);
          delete normalized[key];
        } else {
          normalized[key] = url;
        }
      }
      if (!isDeepStrictEqual(normalized, video)) this.normalizePath(dataPath, normalized);
    }
    return [this._add(parent, {
      id: this._id(parent, 'v'), component: MEDIA_FRAME,
      media: { path: `${dataPath}/poster` },
      title: { path: `${dataPath}/title` },
      fallbackUrl: { path: `${dataPath}/url` },
      tapAction: { event: { name: 'playVideo', context: {
        id: { path: `${dataPath}/id` },
        _littlepress: { handler: 'host', risk: 'low', loadingBehavior: 'component', invokesModel: false },
      } } },
    })];
  }

  // -- carousels -------------------------------------------------------------------------------

  mediaItems(node: Element, names: ReadonlySet<string>): Element[] {
    const items: Element[] = [];
    for (const entry of node.children) {
      if (entry instanceof Text) {
        if (pyStrip(this.text.slice(entry.start, entry.end))) throw new Degrade('misplaced_tag', '', 'text');
      } else if (!names.has(entry.name)) {
        throw new Degrade('misplaced_tag', '', entry.name);
      } else {
        items.push(entry);
      }
    }
    if (items.length > MAX_CAROUSEL_ITEMS) throw new Degrade('too_large');
    return items;
  }

  /** Lay out ordinary images with the existing carousel or grid. */
  async imageGroup(node: Element, values: Json, parent: string | null): Promise<string[]> {
    const carousel = values.layout === 'carousel';
    const ratio: string = values.ratio ?? (carousel ? 'feature' : 'wide');
    const images = this.mediaItems(node, new Set(['image'])).map((item) => {
      const attrs: Record<string, AttrValue> = Object.assign(Object.create(null), { ratio }, item.tag.attrs);
      if (carousel && !Object.hasOwn(attrs, 'action') && !Object.hasOwn(attrs, 'preview')) attrs.preview = true;
      const tag = Object.assign(Object.create(Object.getPrototypeOf(item.tag)), item.tag, { attrs });
      return Object.assign(Object.create(Object.getPrototypeOf(item)), item, { tag }) as Element;
    });
    if (carousel) return this.carouselBlock(node, {}, parent, images);
    const copy: Element = Object.assign(Object.create(Object.getPrototypeOf(node)), node, { children: images });
    return this.grid(copy, {}, parent, 'compact');
  }

  /** A row of items that swipes sideways: `LPPager_Default`, one child per item. */
  async carouselBlock(node: Element, values: Json, parent: string | null, given?: Element[]): Promise<string[]> {
    // A carousel inside a carousel's item would swipe inside a swipe.
    if (this.carouselDepth) throw new Degrade('misplaced_tag', '', 'carousel');
    const items = given ?? this.mediaItems(node, CAROUSEL_ITEMS);
    const label: string = values.label ?? '';
    if (cpLength(label) > MAX_CAROUSEL_LABEL) throw new Degrade('invalid_attribute', 'label');
    const blockId = this._id(parent, 'w');
    const component: Json = { id: blockId, component: PAGER, children: [] };
    if (pyStrip(label)) component.label = pyWords(label).join(' ');
    for (const key of ['gap', 'visibleItems', 'showArrows']) if (Object.hasOwn(values, key)) component[key] = values[key];
    this._add(parent, component);
    this.carousel = blockId;
    this.carouselDepth += 1;
    try {
      // An item that cannot be drawn shows its words in its place, as an item of its own.
      for (const item of items) component.children.push(...(await this.element(item, blockId)));
    } finally {
      this.carousel = null;
      this.carouselDepth -= 1;
    }
    if (!component.children.length) {
      this._drop(parent, blockId);
      return [];
    }
    return [blockId];
  }

  /** One item of blocks (cards, text, images, buttons), stacked in one column. */
  async carouselItem(node: Element, parent: string | null): Promise<string[]> {
    const carousel = this.carousel;
    this.carousel = null;
    try {
      return await this.container(node, parent, 's', {
        component: STACK, axis: 'vertical', gap: 'sm', align: 'stretch', justify: 'start', wrap: false,
      });
    } finally {
      this.carousel = carousel;
    }
  }

  // -- buttons ---------------------------------------------------------------------------------

  followUp(node: Element, parent: string | null): string[] {
    const body = this.plain(node.children);
    if (node.broken !== null) return this.markdown(plainTextOf(body), parent);
    let label = body;
    try {
      const raw = this.attributes(node).query;
      const query = typeof raw === 'string' ? pyStrip(raw) : '';
      if (!query || node.children.some((child) => child instanceof Element)) throw new Degrade('invalid_follow_up');
      label = body || query;
      if (this.followUpCount === MAX_FOLLOW_UPS) throw new Degrade('follow_up_limit');
      this.followUpCount += 1;
      const blockId = this._id(parent, 'u');
      if (this.firstFollowUp === null) this.firstFollowUp = blockId;
      return [this._add(parent, {
        id: blockId, component: BUTTON, intent: 'ghost', label, fullWidth: true,
        fallback: { strategy: 'hide' },
        tapAction: { event: { name: 'followUp', context: { query, _littlepress: {
          handler: 'host', risk: 'low', loadingBehavior: 'component', invokesModel: false,
        } } } },
      })];
    } catch (reason) {
      if (!(reason instanceof Degrade)) throw reason;
      this.note(reason.code, node.tag.start, node.name, reason.attr);
      return this.markdown(plainTextOf(label), parent);
    }
  }

  button(node: Element, values: Json, parent: string | null): string[] {
    const kinds: string[] = TAP_ATTRIBUTES.filter((attr) => Object.hasOwn(values, attr));
    if (values.submit || values.type === 'submit') return this.submitButton(node, values, kinds);
    if (kinds.length > 1) throw new Degrade('invalid_attribute', kinds[1]);
    if (Object.hasOwn(values, 'value') && !(kinds.length === 1 && kinds[0] === 'set')) throw new Degrade('invalid_attribute', 'value');
    if (Object.hasOwn(values, 'payload') && !(kinds.length === 1 && kinds[0] === 'action')) throw new Degrade('invalid_attribute', 'payload');
    const kind = kinds.length ? kinds[0] : 'action';
    const tap = kind === 'action' ? this.hostEvent(values) : this.localAction(kind, values);
    const label = values.label || this.plain(node.children);
    if (!label) throw new Degrade('invalid_attribute', 'label');
    const intent = values.intent || (BUTTON_VARIANTS[values.variant ?? ''] ?? 'accent');
    const component: Json = { id: this._id(parent, 'u'), component: BUTTON, label, intent, tapAction: tap };
    if (Object.hasOwn(values, 'disabled')) component.disabled = this.flag('disabled', values.disabled);
    if (Object.hasOwn(values, 'size')) component.size = values.size;
    if (values.block || values.fullWidth) component.fullWidth = true;
    // While the answer streams, the renderers ignore every tap, so the button is sent as is.
    return [this._add(parent, component)];
  }

  /** A Host event for a declared action, its payload checked against the action's schema. */
  hostEvent(values: Json): Json {
    const name = values.action;
    const action = typeof name === 'string' ? this.actions.get(name) : undefined;
    if (action === undefined) throw new Degrade('undeclared_action', 'action');
    const payload = parsePayload(Object.hasOwn(values, 'payload') ? values.payload : '{}');
    if (payload === null) throw new Degrade('invalid_payload', 'payload');
    checkPayload(action.payload_schema, payload);
    return { event: { name: action.name, context: { ...eventMetadata(action), ...payload } } };
  }

  /** A renderer-local `functionCall`: toggle, set, copy or open an address. */
  localAction(kind: string, values: Json): Json {
    const raw: string = values[kind];
    if (kind === 'href') {
      const target = linkTarget(raw);
      if (target === null) throw new Degrade('unsafe_link', 'href');
      return call('openUrl', { url: target });
    }
    if (kind === 'copy') {
      if (raw.startsWith(DATA_PREFIX)) {
        const text = this.readPath('copy', raw, { assume: '' });
        if (typeof text !== 'string') throw new Degrade('invalid_attribute', 'copy');
        return call('copyText', { text: { path: raw } });
      }
      const size = cpLength(raw);
      if (!(size >= 1 && size <= MAX_COPY_LENGTH)) throw new Degrade('invalid_attribute', 'copy');
      return call('copyText', { text: raw });
    }
    const current = this.readPath(kind, raw, { assume: kind === 'toggle' ? false : '' });
    if (kind === 'toggle') {
      if (typeof current !== 'boolean') throw new Degrade('invalid_attribute', 'toggle');
      return call('toggleLocalFlag', { path: raw });
    }
    if (!Object.hasOwn(values, 'value')) throw new Degrade('invalid_attribute', 'value');
    const value = coerce(values.value, current);
    if (value === MISSING) throw new Degrade('invalid_attribute', 'value');
    return call('setValue', { path: raw, value });
  }

  /** A form's submit button: its words become the form's `submitLabel`. */
  submitButton(node: Element, values: Json, kinds: string[]): string[] {
    if (this.form === null || this.form.submitLabel !== null) throw new Degrade('misplaced_tag');
    if (kinds.length || Object.hasOwn(values, 'payload') || Object.hasOwn(values, 'value')) {
      throw new Degrade('invalid_attribute', kinds.length ? kinds[0] : (Object.hasOwn(values, 'payload') ? 'payload' : 'value'));
    }
    const label = values.label || this.plain(node.children);
    if (!label) throw new Degrade('invalid_attribute', 'label');
    const disabled = Object.hasOwn(values, 'disabled') ? values.disabled : false;
    // The submit button is the form's own; LPForm disables it only as a whole, by a literal.
    if (typeof disabled !== 'boolean' && disabled !== 'true' && disabled !== 'false') throw new Degrade('invalid_attribute', 'disabled');
    const visible = Object.hasOwn(node.tag.attrs, 'visible') ? node.tag.attrs.visible : true;
    // The form draws its submit button and cannot hide it alone.
    if (visible !== true && visible !== 'true') throw new Degrade('invalid_attribute', 'visible');
    for (const attr of ['intent', 'variant', 'size', 'block', 'fullWidth']) {
      // The form draws its submit button; it has no property for these.
      if (Object.hasOwn(node.tag.attrs, attr)) this.note('ignored_attribute', node.tag.start, node.name, attr);
    }
    this.form.submitLabel = label;
    this.form.submitDisabled = disabled === true || disabled === 'true';
    return [];
  }

  // -- controls --------------------------------------------------------------------------------

  subtreeComponents(rootIds: readonly string[]): Json[] {
    const found: Json[] = [];
    const pending = [...rootIds];
    const seen = new Set<string>();
    while (pending.length) {
      const id = pending.pop()!;
      if (seen.has(id) || !this.out.components.has(id)) continue;
      seen.add(id);
      const comp = this.out.components.get(id)!;
      found.push(comp);
      if (Array.isArray(comp.children)) pending.push(...comp.children.filter((child: unknown) => typeof child === 'string'));
    }
    return found;
  }

  /** Whether any component in a popover trigger subtree is itself interactive. */
  hasInteractiveTriggerContent(rootIds: readonly string[]): boolean {
    const interactive = new Set([BUTTON, POPOVER, FORM, TABS, AEGIS, 'LPCodeBlock_Default', ...CONTROL_COMPONENTS]);
    const actionKeys = ['tapAction', 'action', 'itemAction', 'submitAction'];
    const hasAction = (spans: unknown): boolean =>
      Array.isArray(spans) && spans.some((span) => isDictLike(span) && Object.hasOwn(span, 'action'));
    for (const comp of this.subtreeComponents(rootIds)) {
      if (interactive.has(comp.component)) return true;
      if (actionKeys.some((key) => Object.hasOwn(comp, key))) return true;
      if (comp.component === RICH_TEXT) {
        if (hasAction(comp.content)) return true;
      } else if (comp.component === TABLE) {
        for (const group of [comp.header ?? [], comp.rows ?? []]) {
          for (const row of group) {
            if (!Array.isArray(row)) continue;
            for (const cell of row) if (isDictLike(cell) && hasAction(cell.content)) return true;
          }
        }
      }
    }
    return false;
  }

  /** An anchored, dismissible popover: one `popover-trigger` and one `popover-content`. */
  async popoverBlock(node: Element, values: Json, parent: string | null): Promise<string[]> {
    if (this.inPopover) throw new Degrade('misplaced_tag', '', 'popover');
    let triggerNode: Element | null = null;
    let contentNode: Element | null = null;
    for (const entry of node.children) {
      if (entry instanceof Text) {
        if (pyStrip(this.text.slice(entry.start, entry.end))) throw new Degrade('misplaced_tag', '', 'text');
      } else if (entry.name === 'popover-trigger') {
        if (triggerNode !== null) throw new Degrade('misplaced_tag', '', 'popover-trigger');
        triggerNode = entry;
      } else if (entry.name === 'popover-content') {
        if (contentNode !== null) throw new Degrade('misplaced_tag', '', 'popover-content');
        contentNode = entry;
      } else {
        throw new Degrade('misplaced_tag', '', entry.name);
      }
    }
    if (triggerNode === null) throw new Degrade('misplaced_tag', '', 'popover-trigger');
    if (contentNode === null) throw new Degrade('misplaced_tag', '', 'popover-content');
    this.attributes(triggerNode);
    this.attributes(contentNode);
    let label: string | undefined = values.label;
    if (label !== undefined) {
      label = pyStrip(label);
      if (!label || cpLength(label) > MAX_POPOVER_LABEL) throw new Degrade('invalid_attribute', 'label');
    }
    let closeLabel: string | undefined = values.closeLabel;
    if (closeLabel !== undefined) {
      closeLabel = pyStrip(closeLabel);
      if (!closeLabel || cpLength(closeLabel) > MAX_POPOVER_CLOSE_LABEL) throw new Degrade('invalid_attribute', 'closeLabel');
    }

    const blockId = this._id(parent, 'c');
    const component: Json = { id: blockId, component: POPOVER, children: [] };
    if (Object.hasOwn(values, 'placement')) component.placement = values.placement;
    if (label !== undefined) component.label = label;
    if (closeLabel !== undefined) component.closeLabel = closeLabel;
    this._add(parent, component);

    let triggerId: string;
    let contentId: string;
    this.inPopover = true;
    try {
      // Unwrap a plain action-less `<button>` inside `<popover-trigger>` so Web never nests `<button>`.
      const nonWs = triggerNode.children.filter(
        (child) => !(child instanceof Text && !pyStrip(this.text.slice(child.start, child.end))));
      if (nonWs.length === 1 && nonWs[0] instanceof Element && nonWs[0].name === 'button') {
        const btnNode = nonWs[0];
        const btnValues = this.attributes(btnNode);
        const forbidden = [...TAP_ATTRIBUTES, 'submit', 'type', 'payload', 'value', 'disabled', 'visible', 'block', 'fullWidth']
          .find((attr) => Object.hasOwn(btnValues, attr));
        if (forbidden !== undefined) throw new Degrade('invalid_attribute', forbidden);
        const btnLabel = btnValues.label || this.plain(btnNode.children);
        if (!btnLabel) throw new Degrade('invalid_attribute', 'label');
        if (Object.hasOwn(btnValues, 'variant')) component.triggerVariant = btnValues.variant;
        if (Object.hasOwn(btnValues, 'intent')) component.triggerIntent = btnValues.intent;
        if (Object.hasOwn(btnValues, 'size')) component.triggerSize = btnValues.size;
        triggerId = this._id(blockId, 'p');
        this._add(blockId, { id: triggerId, component: RICH_TEXT, role: 'body', content: [{ text: cpSlice(btnLabel, 0, 4000) }] });
      } else {
        const triggerIds = await this.blockContent(triggerNode.children, blockId);
        if (!triggerIds.length) throw new Degrade('misplaced_tag', '', 'popover-trigger');
        if (this.hasInteractiveTriggerContent(triggerIds)) throw new Degrade('misplaced_tag', '', 'popover-trigger');
        if (triggerIds.length === 1) {
          triggerId = triggerIds[0];
        } else {
          triggerId = this._id(blockId, 's');
          this._add(blockId, {
            id: triggerId, component: STACK, axis: 'horizontal', gap: 'xs', align: 'center', justify: 'start', wrap: true,
            children: triggerIds,
          });
        }
      }

      const fieldsBefore = this.form !== null ? this.form.fields.length : 0;
      const submitBefore = this.form !== null ? this.form.submitLabel : null;
      const contentIds = await this.blockContent(contentNode.children, blockId);
      if (!contentIds.length) throw new Degrade('misplaced_tag', '', 'popover-content');
      if (this.form !== null && (
        this.form.fields.length > fieldsBefore || this.form.submitLabel !== submitBefore || this.form.submitFailed)) {
        throw new Degrade('misplaced_tag', '', 'popover');
      }
      if (contentIds.length === 1) {
        contentId = contentIds[0];
      } else {
        contentId = this._id(blockId, 's');
        this._add(blockId, {
          id: contentId, component: STACK, axis: 'vertical', gap: 'sm', align: 'stretch', justify: 'start', wrap: false,
          children: contentIds,
        });
      }
    } finally {
      this.inPopover = false;
    }
    component.children = [triggerId, contentId];
    return [blockId];
  }

  /** A segmented pill-track control: bound choice group (`bind`) or `<segment>` content switcher. */
  async segmentedControl(node: Element, values: Json, parent: string | null): Promise<string[]> {
    if (Object.hasOwn(values, 'bind')) {
      if (Object.hasOwn(values, 'default')) throw new Degrade('invalid_attribute', 'default');
      return this.control(node, values, parent);
    }
    for (const attr of ['label', 'name', 'required', 'disabled', 'options']) {
      if (Object.hasOwn(values, attr)) throw new Degrade('invalid_attribute', attr);
    }
    const segments = this.only(node, 'segment');
    if (!segments.length) throw new Degrade('misplaced_tag', '', 'segment');
    if (segments.length > MAX_SEGMENTS) throw new Degrade('too_large');
    const blockId = this._id(parent, 'w');
    const component: Json = { id: blockId, component: TABS, labels: [], children: [], initialIndex: 0, variant: 'segmented' };
    this._add(parent, component);
    const labels: string[] = [];
    const children: string[] = [];
    let selectedIndex: number | null = null;
    for (const [index, seg] of segments.entries()) {
      const segValues = this.attributes(seg);
      const segLabel = pyStrip(segValues.label || '');
      if (!segLabel) throw new Degrade('invalid_attribute', 'label');
      if (segValues.selected) {
        if (selectedIndex !== null) throw new Degrade('invalid_attribute', 'selected');
        if (Object.hasOwn(values, 'default')) throw new Degrade('invalid_attribute', 'default');
        selectedIndex = index;
      }
      const panelIds = await this.blockContent(seg.children, blockId);
      if (!panelIds.length) throw new Degrade('misplaced_tag', '', 'segment');
      let childId: string;
      if (panelIds.length === 1) {
        childId = panelIds[0];
      } else {
        childId = this._id(blockId, 's');
        this._add(blockId, {
          id: childId, component: STACK, axis: 'vertical', gap: 'md', align: 'stretch', justify: 'start', wrap: false,
          children: panelIds,
        });
      }
      labels.push(segLabel);
      children.push(childId);
    }
    const initialIndex = selectedIndex !== null ? selectedIndex : (values.default ?? 0);
    if (initialIndex >= children.length) throw new Degrade('invalid_attribute', 'default');
    component.labels = labels;
    component.children = children;
    component.initialIndex = initialIndex;
    return [blockId];
  }

  control(node: Element, values: Json, parent: string | null): string[] {
    const name = node.name;
    const path = values.bind;
    if (path === undefined || path === null) throw new Degrade('invalid_attribute', 'bind');
    if (this.conflicts.has(node.tag.start)) throw new Degrade('conflicting_path', 'bind');
    const current = this.readPath('bind', path, { own: node.tag.start });
    const fieldId = this.fieldId(values, path);
    const label = Object.hasOwn(OPTION_TAGS, name)
      ? values.label || values.placeholder || ''
      : values.label || values.placeholder || this.plain(node.children);
    if (!label) throw new Degrade('invalid_attribute', 'label');
    // While the answer streams the renderers hold every control, so it is sent as written.
    const base: Json = { fieldId, valuePath: path, label, disabled: Boolean(values.disabled) };
    let blockId: string;
    let component: Json;
    if (name === 'input' || name === 'textarea' || name === 'date-picker') {
      blockId = this._id(parent, 'e');
      component = { id: blockId, component: INPUT, ...base, ...this.inputProps(name, values, current) };
    } else if (name === 'checkbox') {
      if (typeof current !== 'boolean') throw new Degrade('invalid_attribute', 'bind');
      blockId = this._id(parent, 'y');
      component = { id: blockId, component: CHECKBOX, ...base, required: Boolean(values.required) };
      if (Object.hasOwn(values, 'lineThrough')) component.lineThrough = values.lineThrough;
    } else if (name === 'slider') {
      blockId = this._id(parent, 'j');
      component = { id: blockId, component: SLIDER, ...base, ...this.sliderProps(values, current) };
    } else {
      blockId = this._id(parent, name === 'select' ? 'o' : 'r');
      const [binding, literal] = this.options(node, values, blockId, current);
      component = {
        id: blockId, component: name === 'select' ? SELECT : CHOICE_GROUP, ...base,
        options: binding, required: Boolean(values.required),
      };
      if (name === 'select') {
        if (values.placeholder && values.label) component.placeholder = values.placeholder;
      } else {
        component.multiple = false;
        if (name === 'segmented-control') component.variant = 'segmented';
      }
      if (literal !== null) this.store('options', blockId, literal);
    }
    if (this.form !== null) this.form.fields.push([fieldId, path]);
    this.journal.push(['drawn', node.tag.start, this.drawnControls.get(node.tag.start)]);
    this.drawnControls.set(node.tag.start, component.id);
    return [this._add(parent, component)];
  }

  /** The control's `fieldId`: its `name`, or one made from the last segment of its path. */
  fieldId(values: Json, path: string): string {
    const name = values.name;
    let fieldId: string;
    if (name !== undefined && name !== null) {
      if (typeof name !== 'string' || !FIELD_ID.test(name)) throw new Degrade('invalid_attribute', 'name');
      fieldId = name;
    } else {
      const segments = dataSegments(path) ?? ['field'];
      fieldId = segments[segments.length - 1].replace(/[^A-Za-z0-9_.-]/gu, '_');
      if (!/^[A-Za-z]/.test(fieldId)) fieldId = `f${fieldId}`;
      fieldId = cpSlice(fieldId, 0, 80);
    }
    if (this.form !== null) {
      if (this.form.fields.some(([existing]) => existing === fieldId)) throw new Degrade('invalid_attribute', 'name');
      if (this.form.fields.some(([, existing]) => existing === path)) throw new Degrade('invalid_attribute', 'bind');
    }
    return fieldId;
  }

  inputProps(name: string, values: Json, current: unknown): Json {
    const inputType: string = ({ textarea: 'textarea', 'date-picker': 'date' } as Json)[name] || (values.inputType ?? 'text');
    const numeric = isNumber(current);
    if (typeof current !== 'string' && !(numeric && (inputType === 'text' || inputType === 'number'))) {
      throw new Degrade('invalid_attribute', 'bind');
    }
    const props: Json = {
      value: { path: values.bind }, inputType,
      validation: inputType === 'date' ? 'iso-date' : (INPUT_VALIDATION[inputType] ?? 'none'),
      required: Boolean(values.required),
    };
    if (values.placeholder && values.label) props.placeholder = values.placeholder;
    if (inputType === 'textarea') props.rows = values.rows ?? 4;
    if (inputType === 'date') {
      if (current !== '' && normalizeInputBound(pyStr(current), 'date') === null) throw new Degrade('invalid_attribute', 'bind');
      for (const key of ['min', 'max']) {
        if (Object.hasOwn(values, key)) {
          if (normalizeInputBound(values[key], 'date') === null) throw new Degrade('invalid_attribute', key);
          props[key] = values[key];
        }
      }
      if (Object.hasOwn(props, 'min') && Object.hasOwn(props, 'max') && props.min > props.max) throw new Degrade('invalid_attribute', 'max');
    }
    return props;
  }

  sliderProps(values: Json, current: unknown): Json {
    const low: number = values.min ?? 0;
    const high: number = values.max ?? 100;
    const step: number = values.step ?? 1;
    if (!(low < high)) throw new Degrade('invalid_attribute', 'max');
    if (!(step > 0)) throw new Degrade('invalid_attribute', 'step');
    if (!isNumber(current)) throw new Degrade('invalid_attribute', 'bind');
    const ticks = (current - low) / step;
    if (!(low <= current && current <= high) || Math.abs(ticks - Math.round(ticks)) > 1e-9) throw new Degrade('invalid_attribute', 'bind');
    const props: Json = { min: low, max: high, step };
    if (Object.hasOwn(values, 'marks')) props.marks = this.sliderMarks(values.marks, low, high);
    return props;
  }

  /** A slider's labelled stops: a JSON array written in the tag, or a `/data/` path to one. */
  sliderMarks(raw: string, low: number, high: number): Json[] {
    let marks: unknown;
    if (raw.startsWith('/')) {
      marks = this.readPath('marks', raw, { assume: [] });
    } else {
      try {
        marks = JSON.parse(raw);
      } catch {
        throw new Degrade('invalid_attribute', 'marks');
      }
    }
    if (!Array.isArray(marks) || marks.length > MAX_SLIDER_MARKS) throw new Degrade('invalid_attribute', 'marks');
    const out: Json[] = [];
    const seen = new Set<number>();
    for (const mark of marks) {
      if (!isRecord(mark) || Object.keys(mark).some((key) => key !== 'value' && key !== 'label') || !isNumber(mark.value)) {
        throw new Degrade('invalid_attribute', 'marks');
      }
      const value = mark.value;
      const label = mark.label;
      const labelled = Object.hasOwn(mark, 'label');
      if (!(low <= value && value <= high) || seen.has(value) || (labelled
        && (typeof label !== 'string' || !pyStrip(label) || cpLength(label) > MAX_MARK_LABEL))) {
        throw new Degrade('invalid_attribute', 'marks');
      }
      seen.add(value);
      out.push(labelled ? { value, label } : { value });
    }
    return out;
  }

  /** The choices of a select or radio group: a `/data/` path, or `option` / `radio` tags. */
  options(node: Element, values: Json, blockId: string, current: unknown): [Json, Json[] | null] {
    const written = this.only(node, OPTION_TAGS[node.name]);
    let literal: Json[] | null = null;
    let entries: unknown;
    let binding: Json;
    if (Object.hasOwn(values, 'options')) {
      if (written.length) throw new Degrade('invalid_attribute', 'options');
      entries = this.readPath('options', values.options, { assume: [{ value: 'assumed', label: 'Assumed' }] });
      binding = { path: values.options };
    } else {
      entries = literal = written.map((child) => this.option(child));
      binding = { path: `/${IMAGE_DATA_KEY}/options/${blockId}` };
    }
    if (!Array.isArray(entries) || !(entries.length >= 1 && entries.length <= MAX_OPTIONS)) throw new Degrade('invalid_attribute', 'options');
    const seen = new Set<string>();
    for (const entry of entries) {
      if (!isRecord(entry) || typeof entry.value !== 'string' || !entry.value
        || typeof entry.label !== 'string' || !entry.label
        || typeof (Object.hasOwn(entry, 'disabled') ? entry.disabled : false) !== 'boolean' || seen.has(entry.value)) {
        throw new Degrade('invalid_attribute', 'options');
      }
      seen.add(entry.value);
    }
    if (typeof current !== 'string' || (current && !seen.has(current))) throw new Degrade('invalid_attribute', 'bind');
    return [binding, literal];
  }

  option(child: Element): Json {
    const values = this.attributes(child);
    const label = values.label || this.plain(child.children);
    if (!values.value || !label) throw new Degrade('invalid_attribute', !values.value ? 'value' : 'label');
    const entry: Json = { value: values.value, label };
    if (values.disabled) entry.disabled = true;
    return entry;
  }

  /** A form posting its fields, named by their `name`, to a declared Host action. */
  async formBlock(node: Element, values: Json, parent: string | null): Promise<string[]> {
    if (this.form !== null) throw new Degrade('misplaced_tag', '', 'form');
    const name = values.action;
    const action = typeof name === 'string' ? this.actions.get(name) : undefined;
    if (action === undefined) throw new Degrade('undeclared_action', 'action');
    const literal = parsePayload(Object.hasOwn(values, 'payload') ? values.payload : '{}');
    if (literal === null) throw new Degrade('invalid_payload', 'payload');
    // The fields start as drafts, so only the literal part is checked here.
    const partial: Json = {};
    for (const [key, rule] of Object.entries(action.payload_schema)) if (key !== 'required') partial[key] = rule;
    checkPayload(partial, literal);
    const blockId = this._id(parent, 'f');
    const component: Json = {
      id: blockId, component: FORM, children: [], submitLabel: '', submitAction: {}, disabled: Boolean(values.disabled),
    };
    if (values.title) component.title = values.title;
    // The renderers count the required fields done above the controls.
    if (values.progress) component.progress = true;
    this._add(parent, component);
    const scope = new FormScope();
    this.form = scope;
    try {
      component.children = await this.blockContent(node.children, blockId);
    } finally {
      this.form = null;
    }
    if (!component.children.length) throw new Degrade('misplaced_tag', '', 'form');
    // A submit button that falls back cannot leave a working form behind it.
    if (scope.submitFailed || node.lostSubmit) throw new Degrade('invalid_attribute', 'submit');
    const label = values.submitLabel || scope.submitLabel;
    if (!label) throw new Degrade('invalid_attribute', 'submitLabel');
    const properties = isRecord(action.payload_schema.properties) ? action.payload_schema.properties : {};
    const fields: Json = {};
    for (const [fieldId, path] of scope.fields) if (Object.hasOwn(properties, fieldId)) fields[fieldId] = { path };
    const context: Json = { ...literal, ...fields };
    const required = action.payload_schema.required ?? [];
    if (required.some((key: string) => !Object.hasOwn(context, key))) throw new Degrade('invalid_payload', 'payload: required');
    component.submitLabel = label;
    if (scope.submitDisabled) component.disabled = true;
    component.submitAction = { event: { name: action.name, context: { ...eventMetadata(action), ...context } } };
    return [blockId];
  }

  // -- writing blocks --------------------------------------------------------------------------

  /** Lay out Markdown and a local copy button using existing Answer components. */
  writingBlock(node: Element, values: Json, parent: string | null): string[] {
    const source = dedent(this.rawSource(node));
    const tokens = MDX.parse(source, {});
    for (const token of tokens) {
      for (const span of token.children ?? []) if (span.type === 'softbreak') span.type = 'hardbreak';
    }
    const blockId = this._id(parent, 'w');
    const card: Json = { id: blockId, component: CARD, tone: 'default', padding: 'standard', children: [] };
    this._add(parent, card);
    const children = this.blocks(tokens, 0, tokens.length, blockId);
    const bodyText = this.writingText(children);
    if (!pyStrip(bodyText)) {
      this._drop(parent, blockId);
      return [];
    }
    const subject = pyWords(values.subject ?? '').join(' ');
    if (subject) {
      card.children.push(this._add(blockId, {
        id: this._id(blockId, 'h'), component: RICH_TEXT, role: 'heading', content: [{ text: subject }],
      }));
    }
    if (subject && values.variant === 'email') {
      card.children.push(this._add(blockId, { id: this._id(blockId, 'd'), component: DIVIDER, emphasis: 'normal' }));
    }
    card.children.push(...children);
    const copyText = subject ? `${subject}\n\n${bodyText}` : bodyText;
    const buttonId = this._id(blockId, 'u');
    this.store('writing', buttonId, copyText);
    card.children.push(this._add(blockId, { id: buttonId, component: BUTTON, intent: 'ghost', label: 'Copy' }));
    return [blockId];
  }

  /** Read the text from the same blocks the renderers display. */
  writingText(ids: readonly string[]): string {
    const parts: string[] = [];
    for (const blockId of ids) {
      const component = this.out.components.get(blockId)!;
      const kind = component.component;
      if (kind === RICH_TEXT) {
        parts.push(plainText(component));
      } else if (kind === CODE_BLOCK) {
        parts.push((component.code as string).replace(/\n+$/, ''));
      } else if (kind === MATH) {
        parts.push(component.tex);
      } else if (kind === TABLE) {
        const rows: Json[][] = [...(component.header ?? []), ...component.rows];
        parts.push(rows.map((row) => row.map((cell) => plainText(cell)).join('\t')).join('\n'));
      } else if (kind === LIST) {
        const lines: string[] = [];
        (component.children as string[]).forEach((itemId, index) => {
          const item = this.out.components.get(itemId)!;
          let marker = component.ordered ? `${(component.start ?? 1) + index}.` : '-';
          if (Object.hasOwn(item, 'checked')) marker += item.checked ? ' [x]' : ' [ ]';
          const content = this.writingText(item.children).replaceAll('\n', '\n' + ' '.repeat(marker.length + 1));
          lines.push(`${marker} ${content}`);
        });
        parts.push(lines.join('\n'));
      } else if (kind === DIVIDER) {
        parts.push('\u2014');
      } else {
        parts.push(this.writingText(component.children ?? []));
      }
    }
    return parts.join('\n\n').replace(/\s+$/, '');
  }

  // -- script blocks ---------------------------------------------------------------------------

  /** What a raw tag holds, verbatim: everything between its tags. */
  rawSource(node: Element): string {
    if (node.close === null || node.close === node.tag) return '';
    return this.text.slice(node.tag.end, node.close.start);
  }

  /** The words a script block or svg shows in place of itself, on one line. */
  rawFallback(node: Element): string {
    if (node.name === 'svg') {
      const end = node.close !== null ? node.close.end : this.text.length;
      return svgFallback(this.text.slice(node.tag.start, end));
    }
    const value = node.tag.attrs.fallback;
    return typeof value === 'string' ? pyWords(value).join(' ') : '';
  }

  scriptBlock(node: Element, values: Json, parent: string | null): Promise<string[]> {
    const fallback = this.rawFallback(node);
    if (!fallback || cpLength(fallback) > 4096) throw new Degrade('invalid_attribute', 'fallback');
    const program = unfenced(this.rawSource(node));
    if (!pyStrip(program)) throw new Degrade('script_invalid', '', 'empty');
    const title = displayText(values.title, 120);
    if (Object.hasOwn(values, 'title') && title === null) throw new Degrade('invalid_attribute', 'title');
    return this.aegis(program, fallback, values.maxHeight ?? null, parent, title, values.chrome ?? null);
  }

  svgBlock(node: Element, parent: string | null): Promise<string[]> {
    if (!pyStrip(this.rawSource(node))) throw new Degrade('script_invalid', '', 'empty');
    let program: string;
    let fallback: string;
    try {
      [program, fallback] = svgProgram(this.text.slice(node.tag.start, node.close !== null ? node.close.end : this.text.length));
    } catch (problem) {
      if (problem instanceof SvgError) throw new Degrade(problem.code, '', problem.detail);
      throw problem;
    }
    return this.aegis(program, fallback, null, parent);
  }

  /** An `LPAegisBlock_Default` running `program` once the checker has passed it. */
  async aegis(
    program: string, fallback: string, maxHeight: number | null, parent: string | null,
    title: string | null = null, chrome: string | null = null,
  ): Promise<string[]> {
    if (this.aegisCount >= MAX_SCRIPT_BLOCKS) throw new Degrade('script_limit', '', `more than ${MAX_SCRIPT_BLOCKS} script blocks`);
    if (Buffer.byteLength(program, 'utf8') > MAX_PROGRAM_BYTES) throw new Degrade('script_limit', '', `program over ${MAX_PROGRAM_BYTES} bytes`);
    const result = await this.scripts.check(program);
    if (result.status === 'invalid') throw new Degrade('script_invalid', '', result.code);
    if (result.status === 'timeout') throw new Degrade('script_timeout');
    if (result.status !== 'ok' || result.compiled === undefined || result.runtime === undefined) {
      throw new Degrade('script_unavailable', '', result.code);
    }
    if (result.compiled.length > MAX_COMPILED_BYTES) throw new Degrade('script_limit', '', `compiled program over ${MAX_COMPILED_BYTES} bytes`);
    let manifest: Json;
    try {
      manifest = await artifactManifest(result.compiled, result.runtime, fallback);
    } catch (error) {
      if (error instanceof AegisArtifactError) throw new Degrade('invalid_attribute', 'fallback');
      throw error;
    }
    const component: Json = {
      id: this._id(parent, 'z'), component: AEGIS, artifact: manifest,
      fallback: { strategy: 'replace_with_text', text: fallback },
    };
    if (maxHeight !== null) component.maxHeight = maxHeight;
    if (title !== null) component.title = title;
    if (chrome !== null) component.chrome = chrome;
    this.journal.push(['aegis']);
    this.aegisCount += 1;
    this.assets.set(manifest.source.asset_key, result.compiled);
    return [this._add(parent, component)];
  }

  // -- maps and file lists ---------------------------------------------------------------------

  /** `map` drawn by `LPMap_Default`, reading validated places from `data`. */
  mapBlock(values: Json, parent: string | null): string[] {
    if (!Object.hasOwn(values, 'data')) throw new Degrade('invalid_attribute', 'data');
    const title = values.title;
    if (title !== undefined && displayText(title, 200) === null) throw new Degrade('invalid_attribute', 'title');
    const caption = values.caption;
    if (caption !== undefined && displayText(caption, 500) === null) throw new Degrade('invalid_attribute', 'caption');
    const places = this.readPath('data', values.data);
    if (places === ASSUMED) {
      return [this._add(parent, { id: this._id(parent, 'm'), component: MAP, places: { path: values.data } })];
    }
    const [hasOrder, normalized] = validateMapPlaces(places);
    if (normalized !== null) this.normalizePath(values.data, normalized);
    const component: Json = { id: this._id(parent, 'm'), component: MAP, places: { path: values.data } };
    if (title) component.title = title;
    if (caption) component.caption = caption;
    if (hasOrder) component.connectRoute = true;
    return [this._add(parent, component)];
  }

  normalizePath(path: string, value: unknown): void {
    this.journal.push(['normalized_path', path, this.normalizedPaths.has(path) ? this.normalizedPaths.get(path) : MISSING]);
    this.normalizedPaths.set(path, value);
  }

  /** `file-list` drawn as a stack of `LPListRow_Default` rows from `data`. */
  fileListBlock(values: Json, parent: string | null): string[] {
    if (!Object.hasOwn(values, 'data')) throw new Degrade('invalid_attribute', 'data');
    const dataPath: string = values.data;
    const files = this.readPath('data', dataPath);
    const stackId = this._id(parent, 'fl');
    if (files === ASSUMED) {
      return [this._add(parent, {
        id: stackId, component: STACK, axis: 'vertical', gap: 'xs', align: 'stretch', justify: 'start', wrap: false, children: [],
      })];
    }
    const [validated, normalized] = validateFileList(files);
    if (normalized !== null) this.normalizePath(dataPath, normalized);
    const rowIds: string[] = [];
    (normalized ?? validated).forEach((entry, index) => {
      const rowId = this._id(stackId, 'r');
      const kind = entry.kind;
      const iconName = typeof kind === 'string' && Object.hasOwn(FILE_LIST_KIND_ICONS, kind) ? FILE_LIST_KIND_ICONS[kind] : 'file';
      const row: Json = {
        id: rowId, component: LIST_ROW,
        itemId: { path: `${dataPath}/${index}/id` },
        title: { path: `${dataPath}/${index}/name` },
        leadingIcon: iconName,
      };
      if (Object.hasOwn(entry, 'subtitle')) row.subtitle = { path: `${dataPath}/${index}/subtitle` };
      if (Object.hasOwn(entry, 'url')) {
        row.tapAction = call('openUrl', { url: { path: `${dataPath}/${index}/url` } });
      } else if (!Object.hasOwn(validated[index], 'url')) {
        row.tapAction = {
          event: {
            name: 'openFile',
            context: {
              id: { path: `${dataPath}/${index}/id` },
              _littlepress: { handler: 'host', risk: 'low', loadingBehavior: 'component', invokesModel: false },
            },
          },
        };
      }
      rowIds.push(this._add(stackId, row));
    });
    return [this._add(parent, {
      id: stackId, component: STACK, axis: 'vertical', gap: 'xs', align: 'stretch', justify: 'start', wrap: false, children: rowIds,
    })];
  }

  // -- charts ----------------------------------------------------------------------------------

  /** `chart` and `pie-chart` drawn by the InsightChart components, rows from `data`. */
  chart(node: Element, values: Json, parent: string | null): string[] {
    const kind: string = node.name === 'pie-chart' ? 'pie' : (values.type ?? 'bar');
    const componentName = CHART_COMPONENTS[kind];
    const shapes = CHART_DATA_SHAPES[componentName];
    if (!Object.hasOwn(values, 'data')) throw new Degrade('invalid_attribute', 'data');
    const rows = this.readPath('data', values.data);
    if (rows === ASSUMED) {
      // Rows another tag would have to supply: in a lenient compile the chart is drawn.
      return [this._add(parent, { id: this._id(parent, 'a'), component: componentName })];
    }
    if (!Array.isArray(rows) || !(shapes.items.minItems <= rows.length && rows.length <= shapes.items.maxItems)
      || !rows.every(isRecord)) {
      throw new Degrade('invalid_chart_data', 'data');
    }
    const labelField: string = values.xAxis ?? 'label';
    if (!FIELD_NAME.test(labelField)) throw new Degrade('invalid_attribute', 'xAxis');
    const fieldOf = (row: Json, key: string): unknown => (Object.hasOwn(row, key) ? row[key] : undefined);
    // A scatter's x is a value on an axis; every other chart's is a category name.
    if (!rows.every((row) => isNumber(fieldOf(row, labelField))
      || (kind !== 'scatter' && typeof fieldOf(row, labelField) === 'string' && fieldOf(row, labelField)))) {
      throw new Degrade('invalid_chart_data', 'xAxis');
    }
    let series: string[];
    if (Object.hasOwn(values, 'series')) {
      series = (values.series as string).split(',').map(pyStrip);
      if (series.some((entry) => !FIELD_NAME.test(entry)) || new Set(series).size !== series.length) throw new Degrade('invalid_attribute', 'series');
    } else if (kind === 'scatter') {
      // Rows may hold a number for some series only, so every row says which fields are numbers.
      series = [...new Set(rows.flatMap((row) => Object.entries(row).filter(([key, value]) => key !== labelField && isNumber(value)).map(([key]) => key)))];
    } else {
      series = Object.entries(rows[0] as Json).filter(([key, value]) => key !== labelField && isNumber(value)).map(([key]) => key);
    }
    if (!(series.length >= 1 && series.length <= shapes.seriesFields.maxItems)) throw new Degrade('invalid_chart_data', 'series');
    let numbers: unknown[];
    if (kind === 'scatter') {
      // A row is a point per series it has a number for: a missing (or null) value is no point, a value of
      // any other kind is bad data, and every series needs a point.
      numbers = rows.flatMap((row) => series.map((entry) => fieldOf(row, entry))).filter((value) => value !== undefined && value !== null);
      if (!series.every((entry) => rows.some((row) => isNumber(fieldOf(row, entry))))) throw new Degrade('invalid_chart_data', 'series');
      // Values too large for the axes to span: the renderers would draw the fallback.
      if (rows.some((row) => Math.abs(row[labelField] as number) >= MAX_SCATTER_MAGNITUDE)) throw new Degrade('invalid_chart_data', 'xAxis');
      if (numbers.some((number) => isNumber(number) && Math.abs(number) >= MAX_SCATTER_MAGNITUDE)) throw new Degrade('invalid_chart_data', 'series');
    } else {
      numbers = rows.flatMap((row) => series.map((entry) => fieldOf(row, entry)));
    }
    if (!numbers.every(isNumber)) throw new Degrade('invalid_chart_data', 'series');
    const component: Json = {
      id: this._id(parent, 'a'), component: componentName, items: { path: values.data }, labelField, seriesFields: series,
    };
    if (Object.hasOwn(values, 'seriesLabels')) {
      const labels = (values.seriesLabels as string).split(',').map(pyStrip);
      if (labels.length !== series.length || !labels.every(Boolean)) throw new Degrade('invalid_attribute', 'seriesLabels');
      component.seriesLabels = labels;
    }
    if (Object.hasOwn(values, 'layout') && kind !== 'bar') throw new Degrade('invalid_attribute', 'layout');
    if (Object.hasOwn(values, 'stacked') && kind !== 'bar' && kind !== 'area') throw new Degrade('invalid_attribute', 'stacked');
    if (Object.hasOwn(values, 'xAxisLabel') && kind !== 'scatter') throw new Degrade('invalid_attribute', 'xAxisLabel');
    const stacked = Boolean(values.stacked);
    if (kind === 'bar') {
      // As in Recharts, `layout="vertical"` lays the bars out horizontally.
      component.orientation = values.layout === 'vertical' ? 'horizontal' : 'vertical';
      component.variant = stacked ? 'stacked' : 'grouped';
    } else if (kind === 'area') {
      component.variant = stacked ? 'stacked' : 'overlay';
    } else if (kind === 'pie') {
      component.variant = values.donut ? 'donut' : 'pie';
    }
    const values_ = numbers as number[];
    if ((kind === 'pie' || kind === 'area' || stacked) && values_.some((number) => number < 0)) throw new Degrade('invalid_chart_data', 'series');
    if (kind === 'pie' && !values_.some((number) => number > 0)) throw new Degrade('invalid_chart_data', 'series');
    for (const key of ['title', 'caption', 'unit', 'summary', 'xAxisLabel']) if (values[key]) component[key] = values[key];
    return [this._add(parent, component)];
  }

  // -- downloads -------------------------------------------------------------------------------

  /**
   * `download`: a button that saves the value at a `/data/` path as a CSV or JSON file. Only a path the
   * request's `exports` lists, or one below it, may be saved; the value must be a list of flat objects
   * (then `columns` gives the header order) or a 2-D list whose first row is the header.
   */
  download(node: Element, values: Json, parent: string | null): string[] {
    const path = Object.hasOwn(values, 'data') ? values.data : undefined;
    if (path === undefined) throw new Degrade('invalid_attribute', 'data');
    if (typeof path !== 'string' || dataSegments(path) === null) throw new Degrade('invalid_path', 'data');
    if (!exported(path, this.exports)) throw new Degrade('export_not_allowed', 'data');
    const format: string = values.format ?? 'csv';
    let columns: string[] | null = null;
    if (Object.hasOwn(values, 'columns')) {
      columns = (values.columns as string).split(',').map(pyStrip);
      if (!(columns.length >= 1 && columns.length <= MAX_DOWNLOAD_COLUMNS) || new Set(columns).size !== columns.length
        || columns.some((entry) => !entry || [...entry].length > MAX_COLUMN_NAME)) {
        throw new Degrade('invalid_attribute', 'columns');
      }
      // Two columns that are one name in two Unicode forms: platforms tell them apart differently.
      if (unicodeClash([], columns) !== null) throw new Degrade('invalid_attribute', 'columns');
    }
    const label: string = values.label || this.plain(node.children) || `Download ${format.toUpperCase()}`;
    if ([...label].length > MAX_DOWNLOAD_LABEL) throw new Degrade('too_large', 'label');
    const rows = this.readPath('data', path);
    if (rows !== ASSUMED) {
      const shape = tableShape(rows);
      if (shape === null) throw new Degrade('invalid_download_data', 'data');
      const list = rows as Json[];
      if (shape === 'objects' && list.length && columns === null) throw new Degrade('invalid_download_data', 'columns');
      if (shape === 'objects' && list.length && columns !== null) {
        const clash = unicodeClash(list, columns);
        // Keys that are one name in two Unicode forms: Swift would keep one value of the two, or fill
        // another column than Web and Kotlin, so no file is offered.
        if (clash !== null) throw new Degrade('invalid_download_data', `unicode-${clash}`);
      }
      // Swift drops a leading U+FEFF when it decodes a string; Web and Kotlin keep it.
      if (leadingBom(list, columns ?? [])) throw new Degrade('invalid_download_data', 'leading-bom');
      // A 2-D list's first row is its header; `columns` would be a second one.
      if (shape === 'rows' && list.length && columns !== null) throw new Degrade('invalid_attribute', 'columns');
    }
    const component: Json = {
      id: this._id(parent, 'o'), component: DOWNLOAD, data: { path }, format,
      filename: safeFilename(values.filename ?? '', format), label,
    };
    if (columns !== null) component.columns = columns;
    // While the answer streams, the renderers keep the button disabled, so it is sent as is.
    return [this._add(parent, component)];
  }
}

/** Attributes that hold a tag's own words, in the order a fallback looks for them. */
export const TEXT_ATTRIBUTES = ['label', 'alt', 'title', 'text'] as const;
const MARKDOWN_PUNCTUATION = /([!-/:-@[-`{-~])/g;

/** The tag's own words from its first text attribute, escaped to read as plain Markdown text. */
function attributeText(node: Element): string {
  for (const name of TEXT_ATTRIBUTES) {
    const value = Object.hasOwn(node.tag.attrs, name) ? node.tag.attrs[name] : undefined;
    if (typeof value === 'string' && pyStrip(value)) return plainTextOf(value);
  }
  return '';
}

/** `value` on one line, escaped so Markdown reads it as the words it is. */
function plainTextOf(value: string): string {
  return pyWords(value).join(' ').replace(MARKDOWN_PUNCTUATION, '\\$1');
}

/** Python `str()` of a JSON scalar. */
function pyStr(value: unknown): string {
  if (value === true) return 'True';
  if (value === false) return 'False';
  if (value === null || value === undefined) return 'None';
  return String(value);
}

function parseNumber(raw: string): number {
  return Number(raw) + 0; // `-0` reads as 0, as Python's `int(-0.0)`
}

/** `rows` without the empty rows no `rowSpan` above reaches. */
function reached(rows: Json[][]): Json[][] {
  const kept: Json[][] = [];
  // How many kept rows the spans so far reach down to.
  let reach = 0;
  for (const row of rows) {
    if (!row.length && kept.length >= reach) continue;
    kept.push(row);
    for (const cell of row) reach = Math.max(reach, kept.length - 1 + (cell.rowSpan ?? 1));
  }
  return kept;
}

/**
 * Each row's width and the columns it takes once its cells are placed, as HTML places them: each
 * cell in the next column a `rowSpan` above has not taken. Throws `invalid_table_span` when a cell
 * would cover a taken column or span past the last row.
 */
function placeCells(rows: Json[][]): [number, number][] {
  const taken = new Set<string>();
  const key = (row: number, column: number): string => `${row},${column}`;
  rows.forEach((row, at) => {
    let column = 0;
    for (const cell of row) {
      while (taken.has(key(at, column))) column += 1;
      const wide = cell.colSpan ?? 1;
      const tall = cell.rowSpan ?? 1;
      if (at + tall > rows.length) throw new Degrade('invalid_table_span', 'rowSpan');
      for (let step = 0; step < wide; step += 1) {
        if (taken.has(key(at, column + step))) throw new Degrade('invalid_table_span', 'colSpan');
      }
      for (let down = 0; down < tall; down += 1) for (let across = 0; across < wide; across += 1) taken.add(key(at + down, column + across));
      column += wide;
    }
  });
  return rows.map((_, at) => {
    let width = 0;
    let count = 0;
    for (const entry of taken) {
      const [row, column] = entry.split(',').map(Number);
      if (row === at) { width = Math.max(width, column + 1); count += 1; }
    }
    return [width, count];
  });
}

/** `raw` read as `rule` says, or `null` when it does not fit. */
function attributeValue(rule: Attr, raw: AttrValue): unknown {
  if (rule.kind === 'raw') return raw;
  if (rule.kind === 'bool') {
    if (typeof raw === 'boolean') return raw;
    return raw === 'true' ? true : raw === 'false' ? false : null;
  }
  if (typeof raw === 'boolean') return null;
  if (rule.kind === 'text') return raw;
  if (rule.kind === 'enum') return rule.values.includes(raw) ? raw : null;
  if (rule.kind === 'int') {
    if (!/^[0-9]{1,7}$/.test(raw)) return null;
    const number = Number(raw);
    return rule.low <= number && number <= rule.high ? number : null;
  }
  if (rule.kind === 'number') return NUMBER.test(raw) ? parseNumber(raw) : null;
  return null;
}

/** A button payload: a JSON object of strings, numbers, booleans and nulls. */
function parsePayload(raw: unknown): Json | null {
  if (typeof raw !== 'string') return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value) || Object.hasOwn(value, '_littlepress')) return null;
  if (!Object.values(value).every((item) => item === null || ['string', 'boolean', 'number'].includes(typeof item))) return null;
  return value;
}

const C0_OR_SPACE = /^[\x00-\x20]+/;
const URL_UNSAFE = /[\t\r\n]/g;
const SCHEME_CHARS = /^[A-Za-z][A-Za-z0-9+.-]*$/;
const IPV_FUTURE = /^v[0-9a-f]+\.[a-z0-9._~!$&'()*+,;=:-]+$/i;

/** Where the control tags in `node`, itself included, start. */
function controlStarts(node: Element): number[] {
  const starts: number[] = [];
  const pending: Element[] = [node];
  while (pending.length) {
    const element = pending.pop()!;
    if (isBindingControl(element.tag)) starts.push(element.tag.start);
    for (const child of element.children) if (child instanceof Element) pending.push(child);
  }
  return starts;
}

function tagAttributesOk(tag: Tag): boolean {
  const spec = Object.hasOwn(TAG_ATTRS, tag.name) ? TAG_ATTRS[tag.name] : {};
  return !tag.problems.length && Object.entries(tag.attrs).every(
    ([attr, raw]) => Object.hasOwn(spec, attr) && attributeValue(spec[attr], raw) !== null);
}

function isSubmit(node: Element): boolean {
  const attrs = node.tag.attrs;
  const submit = Object.hasOwn(attrs, 'submit') ? attrs.submit : undefined;
  return node.name === 'button' && ((submit !== undefined && submit !== 'false') || attrs.type === 'submit');
}

/** Python's `textwrap.dedent`: strip the leading whitespace every non-blank line shares. */
function dedent(text: string): string {
  text = text.replace(/^[ \t]+$/gm, '');
  let margin: string | null = null;
  for (const match of text.matchAll(/^([ \t]*)(?=\S)/gm)) {
    const indent = match[1];
    if (margin === null) margin = indent;
    else if (indent.startsWith(margin)) continue;
    else if (margin.startsWith(indent)) margin = indent;
    else {
      let n = 0;
      while (n < margin.length && n < indent.length && margin[n] === indent[n]) n += 1;
      margin = margin.slice(0, n);
    }
  }
  return margin ? text.replace(new RegExp(`^${margin}`, 'gm'), '') : text;
}

function bindWritingCopies(compiled: Compiled, local: Json): void {
  const generated = compiled.data[IMAGE_DATA_KEY] ?? {};
  const drafts: Json = generated.writing ?? {};
  delete generated.writing;
  if (!Object.keys(drafts).length) return;
  if (!Object.keys(generated).length) delete compiled.data[IMAGE_DATA_KEY];
  // Copy accepts a /data/ binding. Allocating it after resolving Host and control paths lets
  // a long draft use the normal answer budget while leaving every user path intact.
  let key = '__lp_writing';
  while (Object.hasOwn(local, key)) key += '_';
  local[key] = drafts;
  for (const buttonId of Object.keys(drafts)) {
    compiled.components.get(buttonId)!.tapAction = call('copyText', { text: { path: `/data/${key}/${buttonId}` } });
  }
}

function call(name: string, args: Json): Json {
  return { functionCall: { call: name, args } };
}

function eventMetadata(action: AnswerAction): Json {
  return {
    _littlepress: {
      handler: 'host', risk: action.risk, loadingBehavior: action.loading_behavior, invokesModel: action.invokes_model,
    },
  };
}

// The JSON Schema keyword behind each of Ajv's messages: `validateHostActionPayload` reports Ajv's message,
// while the diagnostic names the rule (`jsonschema`'s `validator`).
const AJV_RULES: [RegExp, string][] = [
  [/^must have required property/, 'required'],
  [/^must NOT have additional properties/, 'additionalProperties'],
  [/^must NOT have unevaluated properties/, 'unevaluatedProperties'],
  [/^must NOT have unevaluated items/, 'unevaluatedItems'],
  [/^must be equal to one of the allowed values/, 'enum'],
  [/^must be equal to constant/, 'const'],
  [/^must be >= /, 'minimum'],
  [/^must be > /, 'exclusiveMinimum'],
  [/^must be <= /, 'maximum'],
  [/^must be < /, 'exclusiveMaximum'],
  [/^must be multiple of/, 'multipleOf'],
  [/^must NOT have more than \d+ characters/, 'maxLength'],
  [/^must NOT have fewer than \d+ characters/, 'minLength'],
  [/^must NOT have more than \d+ items/, 'maxItems'],
  [/^must NOT have fewer than \d+ items/, 'minItems'],
  [/^must NOT have more than \d+ properties/, 'maxProperties'],
  [/^must NOT have fewer than \d+ properties/, 'minProperties'],
  [/^must NOT have duplicate items/, 'uniqueItems'],
  [/^must match pattern/, 'pattern'],
  [/^must match format/, 'format'],
  [/^must match exactly one schema in oneOf/, 'oneOf'],
  [/^must match a schema in anyOf/, 'anyOf'],
  [/^must NOT be valid/, 'not'],
  [/^must match "(then|else)" schema/, 'if'],
  [/^must contain/, 'contains'],
  [/^property name must be valid/, 'propertyNames'],
  [/^must have propert(y|ies) .* when property/, 'dependentRequired'],
  [/^must be (string|number|integer|boolean|null|object|array)(,|$)/, 'type'],
];

function ajvRule(message: string): string {
  return AJV_RULES.find(([pattern]) => pattern.test(message))?.[1] ?? message;
}

function pointerParts(path: string): (string | number)[] {
  if (path === '<root>' || path === '') return [];
  return path.slice(1).split('/').map((part) => {
    const token = part.replaceAll('~1', '/').replaceAll('~0', '~');
    return /^(0|[1-9][0-9]*)$/.test(token) ? Number(token) : token;
  });
}

function comparePaths(left: (string | number)[], right: (string | number)[]): number {
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const a = left[index];
    const b = right[index];
    if (a === b) continue;
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    return String(a) < String(b) ? -1 : 1;
  }
  return left.length - right.length;
}

/** Where `rule` stands among the keywords of the subschema at `parts`, as `jsonschema` visits them. */
function ruleOrder(schema: Json, parts: (string | number)[], rule: string): number {
  let current: unknown = schema;
  for (const part of parts) {
    if (!isRecord(current)) break;
    if (typeof part === 'string' && isRecord(current.properties) && Object.hasOwn(current.properties, part)) current = current.properties[part];
    else if (typeof part === 'number' && isRecord(current.items)) current = current.items;
    else if (isRecord(current.additionalProperties)) current = current.additionalProperties;
    else break;
  }
  const keys = isRecord(current) ? Object.keys(current) : [];
  const index = keys.indexOf(rule);
  return index === -1 ? keys.length : index;
}

/** Throw `invalid_payload` naming only the rule the payload broke, never its values. */
function checkPayload(schema: Json, payload: Json): void {
  const issues = validateHostActionPayload({ payload_schema: schema } as unknown as HostAction, payload);
  if (!issues.length) return;
  if (issues.some((issue) => issue.code === 'invalid_payload_schema')) throw new Degrade('invalid_payload', 'payload');
  // `jsonschema` sorts by the failing value's path; at one path it reports keywords in the schema's order.
  const ranked = issues.map((issue) => {
    const parts = pointerParts(issue.path);
    const rule = ajvRule(issue.message);
    return { parts, rule, order: ruleOrder(schema, parts, rule) };
  });
  ranked.sort((left, right) => comparePaths(left.parts, right.parts) || left.order - right.order);
  throw new Degrade('invalid_payload', `payload: ${ranked[0].rule}`);
}

const MAP_PLACE_KEYS: ReadonlySet<string> = new Set(['id', 'name', 'lat', 'lng', 'address', 'day', 'order', 'url']);
const FILE_LIST_KEYS: ReadonlySet<string> = new Set(['id', 'name', 'subtitle', 'kind', 'url']);

/** Replace the value at `segments` inside a deep-copied `/data/` slice. */
function setExistingPointer(root: Json, segments: readonly string[], value: unknown): void {
  let cursor: any = root;
  for (const segment of segments.slice(0, -1)) {
    if (Array.isArray(cursor) ? /^[0-9]+$/.test(segment) && Number(segment) < cursor.length : isRecord(cursor) && Object.hasOwn(cursor, segment)) {
      cursor = cursor[segment];
    } else return;
  }
  const leaf = segments[segments.length - 1];
  if (Array.isArray(cursor)) {
    if (/^[0-9]+$/.test(leaf) && Number(leaf) < cursor.length) cursor[Number(leaf)] = value;
  } else if (isRecord(cursor) && Object.hasOwn(cursor, leaf)) cursor[leaf] = value;
}

/** Validate map places; returns whether any has an `order`, and copies with normalized URLs when one changed. */
function validateMapPlaces(places: unknown): [boolean, Json[] | null] {
  const fail = () => new Degrade('invalid_map_data', 'data');
  if (!Array.isArray(places) || !(places.length >= 1 && places.length <= MAX_MAP_PLACES)) throw fail();
  const seen = new Set<string>();
  let hasOrder = false;
  let urlChanged = false;
  const entries: Json[] = [];
  for (const entry of places) {
    if (!isRecord(entry) || !Object.keys(entry).every((key) => MAP_PLACE_KEYS.has(key))) throw fail();
    const id = stableId(entry.id, 120);
    if (id === null) throw fail();
    const key = nfcKey(id);
    if (seen.has(key)) throw fail();
    seen.add(key);
    if (displayText(entry.name, 200) === null) throw fail();
    if (!isNumber(entry.lat) || !(entry.lat >= -90 && entry.lat <= 90)) throw fail();
    if (!isNumber(entry.lng) || !(entry.lng >= -180 && entry.lng <= 180)) throw fail();
    if (Object.hasOwn(entry, 'address') && displayText(entry.address, 300) === null) throw fail();
    if (Object.hasOwn(entry, 'day')) {
      const day = entry.day;
      const validInt = typeof day === 'number' && Number.isInteger(day) && day >= 1 && day <= 365;
      if (!(validInt || displayText(day, 80) !== null)) throw fail();
    }
    if (Object.hasOwn(entry, 'order')) {
      const order = entry.order;
      if (typeof order !== 'number' || !Number.isInteger(order) || !(order >= 1 && order <= 1000)) throw fail();
      hasOrder = true;
    }
    if (Object.hasOwn(entry, 'url')) {
      const url = linkReference(entry.url);
      if (url === null || url !== entry.url) {
        urlChanged = true;
        const updated = { ...entry };
        if (url === null) delete updated.url;
        else updated.url = url;
        entries.push(updated);
      } else entries.push(entry);
    } else entries.push(entry);
  }
  return [hasOrder, urlChanged ? entries : null];
}

/** Validate `<file-list>` data; returns the entries and copies with normalized URLs when one changed. */
function validateFileList(files: unknown): [Json[], Json[] | null] {
  const fail = () => new Degrade('invalid_file_list_data', 'data');
  if (!Array.isArray(files) || !(files.length >= 1 && files.length <= MAX_FILE_LIST_ITEMS)) throw fail();
  const seen = new Set<string>();
  const validated: Json[] = [];
  const entries: Json[] = [];
  let urlChanged = false;
  for (const entry of files) {
    if (!isRecord(entry) || !Object.keys(entry).every((key) => FILE_LIST_KEYS.has(key))) throw fail();
    const id = stableId(entry.id, 120);
    if (id === null) throw fail();
    const key = nfcKey(id);
    if (seen.has(key)) throw fail();
    seen.add(key);
    if (displayText(entry.name, 200) === null) throw fail();
    if (Object.hasOwn(entry, 'subtitle') && displayText(entry.subtitle, 300) === null) throw fail();
    if (Object.hasOwn(entry, 'url')) {
      const url = linkReference(entry.url);
      if (url === null || url !== entry.url) {
        urlChanged = true;
        const updated = { ...entry };
        if (url === null) delete updated.url;
        else updated.url = url;
        entries.push(updated);
      } else entries.push(entry);
    } else entries.push(entry);
    validated.push(entry);
  }
  return [validated, urlChanged ? entries : null];
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** A `set` button's `value`, read as the type the target path holds now. */
function coerce(raw: unknown, current: unknown): unknown {
  if (typeof current === 'boolean') {
    if (typeof raw === 'boolean') return raw;
    return raw === 'true' ? true : raw === 'false' ? false : MISSING;
  }
  if (typeof raw === 'boolean') return MISSING;
  if (isNumber(current)) return typeof raw === 'string' && NUMBER.test(raw) ? parseNumber(raw) : MISSING;
  if (current === null || current === undefined || typeof current === 'string') return raw;
  return MISSING;
}

/** The segments below `/data/` of a JSON Pointer, or `null` when it is not one. */
function dataSegments(path: string): string[] | null {
  if (!path.startsWith(DATA_PREFIX) || cpLength(path) > MAX_PATH_LENGTH) return null;
  const segments: string[] = [];
  for (const part of path.slice(DATA_PREFIX.length).split('/')) {
    if (!part || /~(?![01])/.test(part)) return null;
    segments.push(part.replaceAll('~1', '/').replaceAll('~0', '~'));
  }
  return segments;
}

function escapeSegment(segment: string): string {
  return segment.replaceAll('~', '~0').replaceAll('/', '~1');
}

/** Whether a control may start a value at `segments`. */
function canDeclare(data: unknown, segments: readonly string[]): boolean {
  let current: unknown = data;
  for (const [index, segment] of segments.entries()) {
    if (isRecord(current)) {
      if (!Object.hasOwn(current, segment)) return true;
      current = current[segment];
    } else if (Array.isArray(current) && isDigits(segment) && Number(segment) < current.length && index < segments.length - 1) {
      current = current[Number(segment)];
    } else {
      return false;
    }
  }
  return false;
}

/** Write `value` at `segments` unless something is there; missing objects are created. */
function putMissing(document: Json, segments: readonly string[], value: unknown): void {
  let current: unknown = document;
  for (const segment of segments.slice(0, -1)) {
    if (isRecord(current)) {
      if (!Object.hasOwn(current, segment)) setOwn(current, segment, {});
      current = current[segment];
    } else if (Array.isArray(current) && isDigits(segment) && Number(segment) < current.length) {
      current = current[Number(segment)];
    } else {
      return;
    }
  }
  if (isRecord(current) && segments.length) {
    const last = segments[segments.length - 1];
    if (!Object.hasOwn(current, last)) setOwn(current, last, structuredClone(value));
  }
}

/** The value a path only a control declares starts at. */
/** Whether `tag` is a control that binds a `/data/` path (a panel-switching segmented-control does not). */
function isBindingControl(tag: Tag): boolean {
  return CONTROL_TAGS.has(tag.name) && (tag.name !== 'segmented-control' || Object.hasOwn(tag.attrs, 'bind'));
}

function controlDefault(tag: Tag): unknown {
  if (tag.name === 'checkbox') return false;
  if (tag.name === 'slider') {
    const low = Object.hasOwn(tag.attrs, 'min') ? tag.attrs.min : '0';
    if (typeof low === 'string' && NUMBER.test(low)) return parseNumber(low);
    return 0;
  }
  return '';
}

/**
 * Paths the answer's controls bind that `data` does not hold, with their start values, and where the
 * control tags whose bind conflicts start.
 */
export function declaredPaths(items: readonly Item[], data: Json): [Map<string, unknown>, Set<number>] {
  const declared = new Map<string, unknown>();
  const conflicts = new Set<number>();
  for (const item of items) {
    if (!(item instanceof Tag) || item.kind === 'close' || !isBindingControl(item)) continue;
    const path = Object.hasOwn(item.attrs, 'bind') ? item.attrs.bind : undefined;
    if (typeof path !== 'string') continue;
    const segments = dataSegments(path);
    if (segments === null) continue;
    // Already in data, so one shape; each control checks the value's type itself.
    if (resolvePointer(data, path.slice(DATA_PREFIX.length - 1)) !== MISSING) continue;
    if (declared.has(path)) {
      if (kindOf(declared.get(path)) !== kindOf(controlDefault(item))) conflicts.add(item.start);
    } else if (!canDeclare(data, segments) || overlaps(path, declared.keys())) {
      conflicts.add(item.start);
    } else {
      declared.set(path, controlDefault(item));
    }
  }
  return [declared, conflicts];
}

function kindOf(value: unknown): string {
  return typeof value === 'boolean' ? 'boolean' : isNumber(value) ? 'number' : 'string';
}

/** Whether another of `paths` lies above or below `path`. */
function overlaps(path: string, paths: Iterable<string>): boolean {
  for (const other of paths) if (path.startsWith(`${other}/`) || other.startsWith(`${path}/`)) return true;
  return false;
}

/** The data model an LP-MDX answer writes, as `[path, value]` pairs a stream sends. */
export function dataWrites(data: Json): [string, unknown][] {
  const writes: [string, unknown][] = [];
  for (const [group, entries] of Object.entries((has(data, IMAGE_DATA_KEY) ? data[IMAGE_DATA_KEY] : {}) as Json)) {
    for (const [key, value] of Object.entries(entries as Json)) writes.push([`/${IMAGE_DATA_KEY}/${group}/${key}`, value]);
  }
  for (const [key, value] of Object.entries((has(data, DATA_KEY) ? data[DATA_KEY] : {}) as Json)) {
    writes.push([`/${DATA_KEY}/${escapeSegment(key)}`, value]);
  }
  return writes;
}

function diagnostic(text: string, note: Note): Record<string, string> {
  const line = (text.slice(0, note.offset).match(/\n/g)?.length ?? 0) + 1;
  const column = cpLength(text.slice(lineStart(text, note.offset) + 1, note.offset)) + 1;
  const name = cpSlice(note.name, 0, 40);
  let subject = note.code !== 'stray_close_tag' ? `<${name}>` : `</${name}>`;
  if (note.code === 'unsupported_syntax') subject = 'statement';
  let reason = REASONS[note.code];
  if (note.code === 'unclosed_tag' && RAW_TAGS.has(note.name)) {
    reason = 'is never closed, so nothing of it is run; its fallback text is shown instead';
  }
  if (note.name === 'follow-up' && ['invalid_attribute', 'expression_attribute', 'unclosed_tag', 'misnested_tag', 'misplaced_tag'].includes(note.code)) {
    reason = `${reason.split(';')[0]}; its label is shown without an action`;
  }
  const detail = note.detail ? ` (${cpSlice(note.detail, 0, 80)})` : '';
  return { code: note.code, path: '/answer', message: `line ${line}, column ${column}: ${subject} ${reason}${detail}` };
}

export interface CompileLpmdxOptions {
  final: boolean;
  actions?: readonly AnswerAction[];
  data?: Json | null;
  openTail?: (source: string) => string;
  scripts?: ScriptChecker;
  typesetter?: Typesetter;
  sources?: readonly AnswerSource[];
  entities?: readonly AnswerEntity[];
  exports?: readonly string[];
}

/**
 * Compile an LP-MDX answer so far; `final` once the model has finished. While not `final`, the text is
 * cut where an unfinished block tag begins (or a tag is still being written), so a component is shown
 * only once complete. See the Python `compile_lpmdx` for how controls reserve their paths.
 */
export async function compileLpmdx(text: string, options: CompileLpmdxOptions): Promise<Compiled> {
  const final = options.final;
  const actions = options.actions ?? [];
  const data = options.data ?? null;
  const openTail = options.openTail ?? ((source: string) => source);
  text = text.replaceAll(SENTINEL_OPEN, '�').replaceAll(SENTINEL_CLOSE, '�');
  let scanned = scan(text, { final });
  // Every complete control tag received so far, past the cut below too.
  const controls = scanned.items.filter(
    (item): item is Tag => item instanceof Tag && item.kind !== 'close' && isBindingControl(item));
  const own = new Map<number, unknown>(controls.map((tag) => [tag.start, controlDefault(tag)]));
  let tree = buildTree(text, scanned.items);
  while (!final) {
    // Hide a tag still being written and a block tag not closed yet; each cut is shorter.
    const openBlock = tree.openAtEnd.find((element) => element.isBlock);
    const cuts = [scanned.partial, openBlock ? openBlock.tag.start : null].filter((cut): cut is number => cut !== null);
    if (!cuts.length) break;
    text = text.slice(0, Math.min(...cuts));
    scanned = scan(text);
    tree = buildTree(text, scanned.items);
  }
  // The first blocks are checked side by side; any later one only if it is still needed.
  const session = new CheckSession(options.scripts);
  await session.prefetch(programs(text, scanned).slice(0, MAX_SCRIPT_BLOCKS));
  const common = {
    final, actions, data, openTail, own, scripts: session, exports: options.exports ?? [],
    sources: new Map((options.sources ?? []).map((source) => [source.id, source])),
    entities: new Map((options.entities ?? []).map((entity) => [entity.id, entity])),
  };
  let excluded = new Set<number>();
  if (controls.some((tag) => tag.start < text.length)) {
    const [, alone] = await compileText(text, scanned, {
      ...common, declared: new Map(), conflicts: new Set(), reserving: new Set(), removed: new Map(), lenient: true,
    });
    const drawn = alone.drawn();
    excluded = new Set(controls.filter((tag) => tag.start < text.length && !drawn.has(tag.start)).map((tag) => tag.start));
  }
  const beyondOk = new Set(controls.filter((tag) => tag.start >= text.length && tagAttributesOk(tag)).map((tag) => tag.start));
  let reserving = controls.filter((tag) => beyondOk.has(tag.start) || (tag.start < text.length && !excluded.has(tag.start)));
  const removed = new Map<number, [string, string]>();
  let compiled!: Compiled;
  let builder!: MdxBuilder;
  for (let round = 0; round < controls.length + 1; round += 1) {
    const [declared, conflicts] = declaredPaths(reserving, data ?? {});
    [compiled, builder] = await compileText(text, scanned, {
      ...common, declared, conflicts, reserving: new Set(reserving.map((tag) => tag.start)), removed: new Map(removed),
    });
    const drawn = builder.drawn();
    const failed = reserving.filter((tag) => tag.start < text.length && !conflicts.has(tag.start) && !drawn.has(tag.start)).map((tag) => tag.start);
    if (!failed.length) break;
    for (const start of failed) removed.set(start, builder.failures.get(start) ?? ['undeclared_path', 'bind']);
    reserving = reserving.filter((tag) => !removed.has(tag.start));
  }
  finalizeSourcesAndEntities(compiled, common.sources, common.entities, builder.firstFollowUp);
  const assetKeys = [...compiled.components.values()].filter((component) => component.component === AEGIS)
    .map((component) => component.artifact.source.asset_key as string);
  compiled.scripts = new Map([...new Set(assetKeys)].map((key) => [key, builder.assets.get(key)!]));
  // Formulas are typeset once the answer's components are settled, in document order.
  const mathNotes = await typesetFormulas(compiled, options.typesetter ?? defaultTypesetter());
  const notes = [...builder.notes].sort((left, right) => left.offset - right.offset);
  const seen = new Set<string>();
  for (const entry of [...notes.map((note) => diagnostic(text, note)), ...mathNotes.map(mathDiagnostic)]) {
    const key = JSON.stringify([entry.code, entry.path, entry.message]);
    if (!seen.has(key) && compiled.diagnostics.length < MAX_DIAGNOSTICS) {
      seen.add(key);
      compiled.diagnostics.push(entry);
    }
  }
  return compiled;
}

/** The program of each complete script block and svg in `text`, in order, as they will be checked. */
function programs(text: string, scanned: Scan): string[] {
  const found: string[] = [];
  const items = scanned.items;
  for (const [index, item] of items.entries()) {
    if (!(item instanceof Tag) || item.kind !== 'open' || !RAW_TAGS.has(item.name)) continue;
    const close = items.slice(index + 1, index + 3).find(
      (later): later is Tag => later instanceof Tag && later.kind === 'close' && later.name === item.name);
    if (close === undefined) continue;
    let program: string;
    if (item.name === 'svg') {
      if (item.problems.length) continue;
      try {
        program = svgProgram(text.slice(item.start, close.end))[0];
      } catch (error) {
        if (error instanceof SvgError) continue;
        throw error;
      }
    } else {
      program = unfenced(text.slice(item.end, close.start));
      const fallback = Object.hasOwn(item.attrs, 'fallback') ? item.attrs.fallback : undefined;
      if (!tagAttributesOk(item) || typeof fallback !== 'string' || !pyStrip(fallback) || !pyStrip(program)) continue;
    }
    if (Buffer.byteLength(program, 'utf8') <= MAX_PROGRAM_BYTES) found.push(program);
  }
  return found;
}

interface CompileTextOptions {
  final: boolean;
  exports: readonly string[];
  sources: Map<string, AnswerSource>;
  entities: Map<string, AnswerEntity>;
  actions: readonly AnswerAction[];
  data: Json | null;
  openTail: (source: string) => string;
  declared: Map<string, unknown>;
  conflicts: ReadonlySet<number>;
  own: Map<number, unknown>;
  reserving: ReadonlySet<number>;
  removed: Map<number, [string, string]>;
  lenient?: boolean;
  scripts: CheckSession;
}

/** One compile of the (cut) text with these path reservations. */
/**
 * `_finalize_sources_and_entities`: number the cited sources in first-cited order over the settled
 * components, write `/answer/sources` and `/answer/entities`, and end the answer with a sources panel
 * when a known source was cited.
 */
function finalizeSourcesAndEntities(
  compiled: Compiled, sourcesById: Map<string, AnswerSource>, entitiesById: Map<string, AnswerEntity>, firstFollowUp: string | null,
): void {
  const citedOrder = new Map<string, number>();
  const usedEntities: string[] = [];
  const visited = new Set<string>();
  const scanSpans = (spans: unknown): void => {
    if (!Array.isArray(spans)) return;
    for (const span of spans) {
      if (!isRecord(span)) continue;
      const cite = span.cite;
      if (isRecord(cite)) {
        const sid = cite.sourceId;
        if (typeof sid === 'string' && sourcesById.has(sid)) {
          if (!citedOrder.has(sid)) citedOrder.set(sid, citedOrder.size + 1);
          const index = citedOrder.get(sid)!;
          cite.index = index;
          span.text = `[${index}]`;
        }
      }
      const entity = span.entity;
      if (isRecord(entity)) {
        const eid = entity.entityId;
        if (typeof eid === 'string' && entitiesById.has(eid) && !usedEntities.includes(eid)) usedEntities.push(eid);
      }
    }
  };
  const walk = (componentId: string): void => {
    if (visited.has(componentId)) return;
    visited.add(componentId);
    const component = compiled.components.get(componentId);
    if (!component) return;
    if (component.component === RICH_TEXT) scanSpans(component.content);
    else if (component.component === TABLE) {
      for (const section of ['header', 'rows']) {
        for (const row of (component[section] as unknown[] | undefined) ?? []) {
          if (Array.isArray(row)) for (const cell of row) if (isRecord(cell)) scanSpans(cell.content);
        }
      }
    }
    if (Array.isArray(component.children)) {
      for (const child of component.children) if (typeof child === 'string') walk(child);
    }
  };
  for (const topId of [...compiled.top]) walk(topId);
  const answer = (): Json => {
    if (!isRecord(compiled.data[IMAGE_DATA_KEY])) compiled.data[IMAGE_DATA_KEY] = {};
    return compiled.data[IMAGE_DATA_KEY] as Json;
  };
  if (citedOrder.size) {
    answer().sources = [...citedOrder].map(([sid, index]) => {
      const source = sourcesById.get(sid)!;
      const entry: Json = { id: source.id, kind: source.kind ?? 'web', index, title: source.title };
      if (source.url) entry.url = linkReference(source.url);
      if (source.site) entry.site = source.site;
      if (source.favicon_url) entry.faviconUrl = imageReference(source.favicon_url);
      if (source.excerpt) entry.excerpt = source.excerpt;
      if (source.path) entry.path = source.path;
      if (source.line_start !== undefined && source.line_start !== null) entry.lineStart = source.line_start;
      if (source.line_end !== undefined && source.line_end !== null) entry.lineEnd = source.line_end;
      if (source.preview !== undefined && source.preview !== null) {
        entry.preview = source.preview;
        entry.previewStartLine = source.preview_start_line ?? null;
      }
      if (source.file_name) entry.fileName = source.file_name;
      return entry;
    });
    compiled.components.set('sources', {
      id: 'sources', component: SOURCES_PANEL, items: { path: '/answer/sources' },
      itemAction: { functionCall: { call: 'openUrl', args: { url: { path: 'url' } } } },
    });
    const insertAt = firstFollowUp !== null ? compiled.top.indexOf(firstFollowUp) : compiled.top.length;
    compiled.top.splice(insertAt >= 0 ? insertAt : compiled.top.length, 0, 'sources');
  }
  if (usedEntities.length) {
    answer().entities = Object.fromEntries(usedEntities.map((eid) => {
      const entity = entitiesById.get(eid)!;
      const entry: Json = { id: entity.id, name: entity.name, category: entity.category };
      if (entity.image_url) entry.imageUrl = imageReference(entity.image_url);
      if (entity.subtitle) entry.subtitle = entity.subtitle;
      if (entity.fields?.length) entry.fields = entity.fields.map((field) => ({ label: field.label, value: field.value }));
      if (entity.url) entry.url = linkReference(entity.url);
      return [eid, entry];
    }));
  }
}

async function compileText(text: string, scanned: Scan, options: CompileTextOptions): Promise<[Compiled, MdxBuilder]> {
  const final = options.final;
  const tree = buildTree(text, scanned.items);
  const compiled = new Compiled();
  const builder = new MdxBuilder(compiled, text, {
    final, actions: new Map(options.actions.map((action) => [action.name, action])), data: options.data,
    openTail: options.openTail, declared: options.declared, conflicts: options.conflicts, own: options.own,
    reserving: options.reserving, lenient: options.lenient, scripts: options.scripts,
    exports: options.exports, sources: options.sources, entities: options.entities,
  });
  builder.removed = options.removed;
  const broken: Element[] = [];
  if (final && scanned.rawUnclosed !== null) {
    // A program or drawing whose closing tag never came: its fallback text, and none of the rest.
    const tag = scanned.rawUnclosed;
    builder.note('unclosed_tag', tag.start, tag.name);
    tree.nodes.push(new Element(tag));
  } else if (final && scanned.partial !== null) {
    const rest = text.slice(scanned.partial);
    const name = matchAt(NAME, rest, rest.startsWith('</') ? 2 : 1);
    if (name !== null && [...KNOWN_TAGS].some((known) => known.startsWith(name[0]))) {
      builder.note('truncated_tag', scanned.partial, name[0]);
    } else {
      tree.nodes.push(new Text(scanned.partial, text.length));
    }
  }
  const followUps = new Set<number>();
  for (const node of [...tree.nodes].reverse()) {
    if (node instanceof Text && !pyStrip(text.slice(node.start, node.end))) continue;
    if (!(node instanceof Element) || node.name !== 'follow-up') break;
    if (node.tag.lineStart) followUps.add(node.tag.start);
  }
  const nodes = splice(tree.nodes, broken, followUps);
  await builder.blockContent(nodes, null, !final);
  const local = builder.dataSlice();
  bindWritingCopies(compiled, local);
  if (Object.keys(local).length) compiled.data[DATA_KEY] = local;
  for (const element of broken) {
    if (final || element.broken !== 'unclosed_tag' || tree.openAtEnd.every((other) => element !== other)) {
      builder.note(element.broken ?? 'unclosed_tag', element.tag.start, element.name);
    }
  }
  for (const tag of tree.stray) builder.note('stray_close_tag', tag.start, tag.name);
  for (const offset of scanned.esm) builder.note('unsupported_syntax', offset, '');
  return [compiled, builder];
}

const isDictLike = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
