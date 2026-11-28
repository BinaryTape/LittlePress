// The LP-MDX authoring guide: what a model reads before it writes an LP-MDX answer.
// Ported from generation/src/littlepress_generation/answer/guide.py.
//
// The tag reference is rendered from `TAG_ATTRS`, the list the compiler checks every tag against, so the
// guide and the compiler cannot disagree: a tag or attribute added there appears here. Attributes the
// compiler accepts but does not draw (`Attr.drawn` false, or an `enum` value in `Attr.ignored`) are left
// out, since writing them only adds an `ignored_attribute` note. `visible` is described once in the rules
// instead of on every tag.
//
// The guide is static: it names no Host action and no data key. The Host appends its own section below it
// (its instructions, the actions an answer may name and the keys of `data`); the Host SDKs render that
// section.

import { createHash } from 'node:crypto';

import {
  Attr, BLOCK_TAGS, KNOWN_TAGS, MAX_CAROUSEL_ITEMS, MAX_FILE_LIST_ITEMS, MAX_FOLLOW_UPS, MAX_MAP_PLACES, MAX_OPTIONS, MAX_SEGMENTS,
  MAX_SLIDER_MARKS, TAG_ATTRS, TONES,
} from './mdx.js';
import { MAX_SCRIPT_BLOCKS } from './scripts.js';

interface Section {
  title: string;
  tags: readonly string[];
  /** With `shared`, the attributes every tag in the section takes are listed once on the group's own line. */
  shared?: boolean;
}

/** The tag reference's groups, in order. Every tag the compiler knows is in exactly one. */
const SECTIONS: readonly Section[] = [
  { title: 'Text blocks', tags: ['text', 'title', 'caption', 'label'], shared: true },
  { title: 'Text', tags: ['blockquote', 'badge', 'icon'] },
  { title: 'Inline', tags: ['bold', 'italic', 'underline', 'strikethrough', 'code', 'Link', 'cite', 'entity'] },
  { title: 'Stacks (`row` horizontal, `col` vertical, `box` either)', tags: ['row', 'col', 'box'], shared: true },
  {
    title: 'Layout',
    tags: ['card', 'grid', 'grid-item', 'flow', 'flow-item', 'spacer', 'divider', 'writing-block', 'popover',
      'popover-trigger', 'popover-content'],
  },
  { title: 'Lists and tables', tags: ['list', 'list-item', 'file-list', 'table', 'table-section', 'table-row', 'table-cell'] },
  { title: 'Media', tags: ['image', 'image-group', 'video', 'carousel', 'carousel-item', 'carousel-media-item', 'download'] },
  { title: 'Buttons and forms', tags: ['button', 'form', 'follow-up'] },
  {
    title: 'Controls',
    tags: ['input', 'textarea', 'date-picker', 'select', 'checkbox', 'radio-group', 'segmented-control', 'slider'],
    shared: true,
  },
  { title: 'Choices', tags: ['option', 'radio', 'segment'] },
  { title: 'Charts', tags: ['chart', 'pie-chart'], shared: true },
  { title: 'Maps', tags: ['map'] },
  { title: 'Programs', tags: ['script-block', 'svg'] },
];

/** What a tag is for, where the attributes alone do not say it. */
const TAG_NOTES: Record<string, string> = {
  badge: 'a short chip',
  'image-group': `up to ${MAX_CAROUSEL_ITEMS} direct \`image\` children; grid by default; carousel images preview by default`,
  video: 'Host data with id, title, optional image poster and absolute url; plays through the Host, or opens url',
  carousel: `up to ${MAX_CAROUSEL_ITEMS} items`,
  'carousel-item': 'inside `carousel`; any blocks',
  'carousel-media-item': 'inside `carousel`; enlarges on tap',
  popover: 'anchored panel with trigger and content',
  'popover-trigger': 'inside `popover`',
  'popover-content': 'inside `popover`',
  'grid-item': 'inside `grid`',
  'flow-item': 'in `flow`, a masonry; span>1: full width',
  spacer: 'in a row: pushes apart',
  cite: 'Host source IDs, comma-separated; self-closing',
  entity: 'Host entity id; displays Host name, body text only as fallback',
  'writing-block': 'a draft with Markdown and Copy; component tags inside are text; email adds a subject divider',
  'list-item': 'inside `list`',
  'file-list': `up to ${MAX_FILE_LIST_ITEMS} items of {id, name, subtitle?, kind?, url?}; kind is code|doc|pdf|image|spreadsheet|archive|folder|file`,
  'table-section': 'inside `table`; `label` heads its rows; `header`/`footer` make them header or total rows',
  'table-row': 'inside `table` or `table-section`',
  'table-cell': 'inside `table-row`; text only; spans stay in their section, never overlapping',
  option: `inside \`select\` or \`segmented-control\`; up to ${MAX_OPTIONS}`,
  radio: 'inside `radio-group`',
  'segmented-control': 'bound choices or `<segment>` panels without `bind`',
  segment: `inside \`segmented-control\`; up to ${MAX_SEGMENTS}`,
  slider: `\`marks\` is a JSON list or a \`/data/\` path, up to ${MAX_SLIDER_MARKS}`,
  form: 'wraps controls; add `<button submit>Label</button>` or `submitLabel`; `progress` counts required fields done',
  'follow-up': `\`<follow-up query="…">Label</follow-up>\` with nonempty \`query\`; omitting the body uses \`query\` as the label; `
    + `up to ${MAX_FOLLOW_UPS}, each on its own line at the answer end; `
    + 'sends `followUp {query}` to a supporting Host on click',
  chart: 'scatter: `xAxis` is numeric; a row may lack a series',
  'pie-chart': 'one series',
  download: 'objects need `columns`',
  map: `1 to ${MAX_MAP_PLACES} places from \`/data/\` with id, name, lat, lng and optional address, day, order and an absolute url`,
  svg: 'its own SVG attributes',
};

/** How to write a text (or raw) attribute's value, by attribute name, or by `tag.attribute`. */
const VALUE_HINTS: Record<string, string> = {
  bind: '"/data/…"',
  data: '"/data/rows"',
  options: '"/data/list of {value, label}"',
  toggle: '"/data/flag"',
  set: '"/data/…"',
  value: '"…"',
  copy: '"text or /data/…"',
  href: '"https://…"',
  url: '"https://…"',
  src: '"URL or /data/…"',
  action: '"declared_action"',
  payload: "'{…}'",
  marks: '\'[{"value": 0, "label": "…"}]\'',
  xAxis: '"field"',
  columns: '"field,field"',
  series: '"field,field"',
  seriesLabels: '"Label,Label"',
  fallback: '"one sentence"',
  'date-picker.min': '"YYYY-MM-DD"',
  'date-picker.max': '"YYYY-MM-DD"',
  'file-list.data': '"/data/files"',
  'button.disabled': 'true|false|/data/flag',
  'icon.name': '"lucide-name"',
  'cite.source': '"s1,s2"',
  'entity.id': '"e1"',
  'map.data': '"/data/places"',
};

const ANY_TEXT = '"…"';
/** Written in place of the five tones wherever a value list holds all of them. */
const TONE = '<tone>';

function drawnAttributes(tag: string): [string, Attr][] {
  return Object.entries(TAG_ATTRS[tag]).filter(([name, rule]) => rule.drawn && !rule.alias && name !== 'visible');
}

function drawnValues(rule: Attr): string[] {
  return rule.values.filter((value) => !rule.ignored.has(value));
}

function values(rule: Attr): string {
  let list = drawnValues(rule);
  for (let at = 0; at < list.length - TONES.length + 1; at += 1) {
    if (TONES.every((tone, offset) => list[at + offset] === tone)) {
      list = [...list.slice(0, at), TONE, ...list.slice(at + TONES.length)];
      break;
    }
  }
  return list.join('|');
}

function attribute(tag: string, name: string, rule: Attr): string {
  const hint = VALUE_HINTS[`${tag}.${name}`] || VALUE_HINTS[name];
  if (rule.kind === 'enum') return `${name}=${values(rule)}`;
  if (rule.kind === 'bool') return name;
  if (rule.kind === 'int') return rule.high < 10_000 ? `${name}=${rule.low}-${rule.high}` : `${name}=N`;
  if (rule.kind === 'number') return `${name}=N`;
  return `${name}=${hint || ANY_TEXT}`;
}

function parts(tag: string): string[] {
  return drawnAttributes(tag).map(([name, rule]) => attribute(tag, name, rule));
}

function line(label: string, items: string[], note: string | undefined): string {
  let text = `- ${label}`;
  if (items.length) text += `: ${items.join(' ')}`;
  if (note) text += ` (${note})`;
  return text;
}

/** The tag list: one line per tag, tags with the same attributes sharing a line. */
function tagReference(): string {
  const lines = [`${TONE} is ${TONES.join('|')}. A bare name is a flag; N is a number.`];
  for (const section of SECTIONS) {
    let common: string[] = [];
    if (section.shared) {
      const others = section.tags.slice(1).map((tag) => new Set(parts(tag)));
      common = parts(section.tags[0]).filter((part) => others.every((other) => other.has(part)));
      lines.push(`${section.title}. ${section.tags.join(', ')} all take: ${common.join(' ')}`);
    } else {
      lines.push(`${section.title}:`);
    }
    const groups: { tags: string[]; parts: string[]; note: string | undefined }[] = [];
    for (const tag of section.tags) {
      const own = parts(tag).filter((part) => !common.includes(part));
      const note = TAG_NOTES[tag];
      if (section.shared && !own.length && !note) continue;
      const lastGroup = groups[groups.length - 1];
      if (lastGroup && lastGroup.parts.length === own.length && lastGroup.parts.every((part, i) => part === own[i])
        && lastGroup.note === note) {
        lastGroup.tags.push(tag);
      } else {
        groups.push({ tags: [tag], parts: own, note });
      }
    }
    lines.push(...groups.map((group) => line(group.tags.join(', '), group.parts, group.note)));
  }
  return lines.join('\n');
}

function visibleTags(): string[] {
  return [...KNOWN_TAGS].filter((tag) => 'visible' in TAG_ATTRS[tag]);
}

interface GuideExample {
  context: string;
  text: string;
}

const EXAMPLES: readonly GuideExample[] = [
  {
    context: 'Host actions: `choose_plan {plan: string}`. Host data: `/data/sales`: rows of {month, revenue}.',
    text: `Revenue grew **42%** this quarter.

<chart type="bar" data="/data/sales" xAxis="month" series="revenue" title="Revenue by month" unit="k$"/>

<grid columns="2" gap="md">
<card padding="md">
<title size="sm">Plan A</title>
<text color="muted">From $5 a month.</text>
<button action="choose_plan" payload='{"plan": "A"}'>Choose A</button>
</card>
<card padding="md" background="muted">
<title size="sm">Plan B</title>
<text color="muted">From $9 a month, with support.</text>
<button action="choose_plan" payload='{"plan": "B"}' variant="outline">Choose B</button>
</card>
</grid>`,
  },
  {
    context: 'Host actions: `book_table {date: string, guests: integer}`. No Host data.',
    text: `<form action="book_table" submitLabel="Book">
<date-picker bind="/data/date" name="date" label="Date"/>
<slider bind="/data/guests" name="guests" label="Guests" min="1" max="8"/>
</form>

<checkbox bind="/data/showTips">Show tips</checkbox>

<box visible="/data/showTips" padding="sm" background="muted" radius="md">
<text size="sm">Book a week ahead in summer.</text>
</box>`,
  },
  {
    context: 'No Host actions or data: a program for a calculation tags cannot do.',
    text: `<script-block fallback="A loan calculator: the monthly payment for an amount and a term at 4%.">
function App() {
  const [amount, setAmount] = useState(200000);
  const [years, setYears] = useState(20);
  const rate = 0.04 / 12;
  const monthly = (amount * rate) / (1 - Math.pow(1 + rate, -years * 12));
  return (
    <Column>
      <Slider label="Amount" min={50000} max={500000} step={10000} value={amount} onChange={setAmount} />
      <Slider label="Years" min={5} max={30} value={years} onChange={setYears} />
      <Stat label="Monthly payment" value={monthly.toFixed(0)} />
    </Column>
  );
}
</script-block>`,
  },
];

/** Components a program may use; each is in the Aegis UI authoring guide's table. */
const PROGRAM_COMPONENTS = ['Column', 'Row', 'Grid', 'Card', 'Text', 'Badge', 'Stat', 'Button', 'Slider', 'Switch',
  'Checkbox', 'Select', 'TextInput', 'NumberInput', 'Tabs', 'Progress', 'LineChart', 'BarChart', 'PieChart', 'Canvas'];

const code = (names: readonly string[]): string => names.map((name) => `\`${name}\``).join(', ');

let cached: string | undefined;

/** The guide as Markdown, the same text on every call. */
export function authoringGuide(): string {
  if (cached !== undefined) return cached;
  const visible = new Set(visibleTags());
  const hidden = [...BLOCK_TAGS].filter((tag) => !visible.has(tag)).sort();
  const examples = EXAMPLES
    .map((example, index) => `Example ${index + 1}. ${example.context}\n\n\`\`\`lp-mdx\n${example.text}\n\`\`\``)
    .join('\n\n');
  cached = `# Writing the answer in LP-MDX

Write Markdown (CommonMark and GFM). Where a component helps the reader, add the tags below; plain Markdown is always fine.

## Rules

- Put each block tag on its own line, with a blank line around the outermost one, and close every tag: \`<tag>…</tag>\` or \`<tag/>\`. Inline tags go inside a line of text.
- Attribute values are quoted strings (\`gap="md"\`) or bare flags (\`ordered\`). Never \`{…}\` expressions, \`import\`, \`export\`, other HTML, \`style\`, pixels or colours: only the tokens listed.
- Data paths are JSON Pointers below \`/data/\` (\`/data/sales\` is the Host's \`data.sales\`). Use only paths the Host lists or a control in your answer binds with \`bind\` (a checkbox holds a boolean, a slider a number, other controls a string).
- \`action\` (on \`button\`, \`form\` or \`image\`) is one of the Host's actions; \`payload\` is a JSON object in single quotes with that action's fields. A form also sends each control whose \`name\` is one of its fields.
- A \`button\` does one thing: \`action\`, \`toggle="/data/flag"\`, \`set="/data/path" value="…"\`, \`copy\` or \`href\` (an absolute link such as HTTPS, \`tel:\` or a Host deep link). Containers are never tappable.
- \`visible="/data/flag"\` (or \`false\`) shows a block only while the flag is true. Every block tag takes it except ${code(hidden)}.
- Charts and maps read rows or places only from a \`/data/\` path, never numbers or coordinates you write. An image \`src\` is an HTTP, HTTPS, or image data URL, or a JSON Pointer into Host data such as \`/data/chart\`. A standalone Markdown image also draws as a block. Inline images keep their alt text as a link. \`preview\` enlarges an image on tap. \`download\` saves only a path the Host lists for download.
- \`<cite source="s1,s2"/>\` cites Host source IDs (listed below the answer body and above any follow-ups); \`<entity id="e1"/>\` (or \`<entity id="e1">fallback</entity>\`) tags a Host entity ID and always displays the Host's name. Never invent IDs.
- Formulas are TeX (KaTeX syntax): \`$…$\` inside a line, \`$$\` on lines of their own around a block formula. No space just inside the dollars; \`$5 and $10\` stays text.
- Tags in code fences or inline code stay text. A tag written wrong shows as plain text; an invalid follow-up shows its label as ordinary text.

## Tags

${tagReference()}

## Programs

- \`<script-block fallback="…">\` holds a small React program, read verbatim up to \`</script-block>\` (no Markdown, no fence). Define \`function App()\` with JSX, hooks (\`useState\`, \`useEffect\`, \`useMemo\`, …) and the components ${code(PROGRAM_COMPONENTS)}; their \`onChange\` gets the value, not an event. No imports, network, storage, Host data or actions. \`fallback\` is one sentence that stands in for it. Use \`title\` for a plain-text heading and \`chrome="none"\` for an open block.
- Common program props: \`Button\` (\`onClick\`, \`variant\`), \`Switch\`/\`Checkbox\` (\`label\`, \`checked\`, \`onChange(boolean)\`), \`Select\` (\`label\`, \`options\`, \`value\`, \`onChange(value)\`), \`Tabs\` (\`tabs\`, \`value\`, \`onChange(value)\`), \`Progress\` (\`value\`, \`max\`, \`label\`), \`Row\`/\`Column\` (numeric \`gap\`).
- \`<svg viewBox="…">…</svg>\` is a drawing; give it a \`<title>\`.
- At most ${MAX_SCRIPT_BLOCKS} programs and drawings per answer, for what tags cannot do, such as a live calculation or an interactive tool, mini app, or small game the user asks for.

## Examples (fenced only here)

${examples}

## The Host's section

Below, the Host gives its instructions, the actions you may name and the data you may read. With no actions listed, write no \`action\`; with no data, use only paths your controls bind.
`;
  return cached;
}

export function authoringGuideSha256(): string {
  return createHash('sha256').update(authoringGuide(), 'utf8').digest('hex');
}
