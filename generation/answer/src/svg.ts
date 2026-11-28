// Turn an `<svg>` written in an LP-MDX answer into a script-block program that draws it.
// Ported from generation/src/littlepress_generation/answer/svg.py.
//
// The markup is parsed as XML, never run, and becomes a data tree that a fixed program hands to
// `React.createElement`; nothing from the markup is written into program text except as a JSON
// literal. `use` and `symbol` are expanded here; event attributes, `class`, `href` and attributes
// from other namespaces are dropped; a `style` string becomes a style object.

import { decodeHTML, decodeHTMLStrict } from 'entities';

export const SVG_NS = 'http://www.w3.org/2000/svg';
export const XLINK_NS = 'http://www.w3.org/1999/xlink';
const XML_NS = 'http://www.w3.org/XML/1998/namespace';
/** The fallback text of an svg with neither `aria-label` nor `title`. */
export const DEFAULT_FALLBACK = 'Image';
/** Elements of one drawing after every `use` is expanded: the display's own limit. */
export const MAX_NODES = 4000;
export const MAX_DEPTH = 64;
/** How deep one `use` may reach through others. */
export const MAX_USE_DEPTH = 8;

const DECLARATION = /<!|<\?(?!xml\s)/i;
const COMMENT = /<!--.*?-->/gs;
const CDATA = /<!\[CDATA\[(.*?)\]\]>/gs;
const TEXT_TAGS = new Set(['text', 'tspan', 'title']);

function program(tree: string): string {
  return `const SVG = ${tree};
function draw(node) {
  return typeof node === "string" ? node : React.createElement(node[0], node[1], ...node[2].map(draw));
}
function App() {
  return draw(SVG);
}
`;
}

/** The markup cannot become a drawing; `code` is `script_invalid` or `script_limit`. */
export class SvgError extends Error {
  readonly code: string;
  readonly detail: string;

  constructor(code: string, detail: string) {
    super(detail);
    this.name = 'SvgError';
    this.code = code;
    this.detail = detail;
  }
}

/** `[tag, attributes, children]`; a child is a node or a string. */
export type SvgNode = [string, Record<string, unknown>, Array<SvgNode | string>];

// --- Python string helpers ------------------------------------------------------------

// Python's str.split() / str.strip() whitespace, which differs from JavaScript's.
const PY_SPACE = '\\t\\n\\u000b\\f\\r\\u001c-\\u001f \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const PY_STRIP = new RegExp(`^[${PY_SPACE}]+|[${PY_SPACE}]+$`, 'g');
const PY_RUNS = new RegExp(`[${PY_SPACE}]+`);

function pyStrip(text: string): string {
  return text.replace(PY_STRIP, '');
}

function pyNormalizeSpace(text: string): string {
  return pyStrip(text).split(PY_RUNS).filter((part) => part !== '').join(' ');
}

function firstCodePoints(text: string, count: number): string {
  return Array.from(text).slice(0, count).join('');
}

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#x27;');
}

const CP1252: Record<number, number> = {
  0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e, 0x85: 0x2026, 0x86: 0x2020, 0x87: 0x2021,
  0x88: 0x02c6, 0x89: 0x2030, 0x8a: 0x0160, 0x8b: 0x2039, 0x8c: 0x0152, 0x8e: 0x017d, 0x91: 0x2018,
  0x92: 0x2019, 0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014, 0x98: 0x02dc,
  0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a, 0x9c: 0x0153, 0x9e: 0x017e, 0x9f: 0x0178,
};

/** The HTML5 entity `name` (with its `;` when it has one) as text, or undefined if it is not one. */
function namedEntity(name: string): string | undefined {
  const text = `&${name}`;
  const decoded = name.endsWith(';') ? decodeHTMLStrict(text) : decodeHTML(text);
  return decoded === text ? undefined : decoded;
}

/** Python `html.unescape`: numeric references, and named ones by the longest known prefix. */
function unescapeHtml(text: string): string {
  return text.replace(/&(#[0-9]+;?|#[xX][0-9a-fA-F]+;?|[^\t\n\f <&#;]{1,32};?)/g, (whole, body: string) => {
    if (body.startsWith('#')) {
      const hex = body[1] === 'x' || body[1] === 'X';
      const code = parseInt(body.slice(hex ? 2 : 1).replace(';', ''), hex ? 16 : 10);
      if (code in CP1252) return String.fromCodePoint(CP1252[code]);
      if (code === 0x81 || code === 0x8d || code === 0x8f || code === 0x90 || code === 0x9d) return String.fromCodePoint(code);
      if ((code >= 0xd800 && code <= 0xdfff) || code > 0x10ffff) return '\ufffd';
      if ((code >= 1 && code <= 8) || (code >= 0xe && code <= 0x1f) || (code >= 0x7f && code <= 0x9f)
        || (code >= 0xfdd0 && code <= 0xfdef) || code === 0xb || (code & 0xfffe) === 0xfffe) return '';
      return code === 0 ? '\ufffd' : String.fromCodePoint(code);
    }
    const whole_ = namedEntity(body);
    if (whole_ !== undefined) return whole_;
    for (let end = body.length - 1; end > 1; end--) {
      const prefix = namedEntity(body.slice(0, end));
      if (prefix !== undefined) return prefix + body.slice(end);
    }
    return whole;
  });
}

// --- A small strict XML parser ----------------------------------------------------------

interface XmlElement {
  tag: string; // `{namespace}name`, or `name` with no namespace
  attrib: Map<string, string>;
  text: string | null;
  tail: string | null;
  children: XmlElement[];
}

const NAME_START = ':A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C-\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD\\u{10000}-\\u{EFFFF}';
const NAME_REST = `${NAME_START}\\-.0-9\\u00B7\\u0300-\\u036F\\u203F-\\u2040`;
const NAME = new RegExp(`[${NAME_START}][${NAME_REST}]*`, 'uy');
const INVALID_CHAR = /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u;
const WHITESPACE = /[ \t\r\n]/;

class XmlError extends Error {}

function resolveReferences(raw: string): string {
  return raw.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[^;&<\s]*);/g, (_whole, body: string) => {
    if (body.startsWith('#')) {
      const code = body[1] === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      const char = code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
      if (char === '' || INVALID_CHAR.test(char)) throw new XmlError('char reference');
      return char;
    }
    const known: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    if (!Object.hasOwn(known, body)) throw new XmlError('undefined entity');
    return known[body];
  });
}

function assertNoBareAmpersand(raw: string): void {
  // After valid references are resolved, a remaining `&` was never part of one.
  if (/&(?!(?:#x[0-9a-fA-F]+|#[0-9]+|[^;&<\s]*);)/.test(raw)) throw new XmlError('bare ampersand');
}

/** Parse `source` as one namespace-aware XML document. Comments are dropped; CDATA becomes text. */
function parseXml(input: string): XmlElement {
  const source = input.replace(/\r\n?/g, '\n');
  if (INVALID_CHAR.test(source)) throw new XmlError('character');
  let position = 0;
  const stack: XmlElement[] = [];
  const scopes: Array<Map<string, string>> = [new Map([['xml', XML_NS]])];
  let root: XmlElement | undefined;
  let buffer = '';

  const flushText = (): void => {
    if (buffer === '') return;
    const parent = stack[stack.length - 1];
    if (parent === undefined) {
      if (buffer.trim() !== '' || root === undefined) throw new XmlError('text outside the root');
    } else if (parent.children.length === 0) {
      parent.text = (parent.text ?? '') + buffer;
    } else {
      const last = parent.children[parent.children.length - 1];
      last.tail = (last.tail ?? '') + buffer;
    }
    buffer = '';
  };
  const readName = (): string => {
    NAME.lastIndex = position;
    const match = NAME.exec(source);
    if (match === null) throw new XmlError('name');
    position += match[0].length;
    return match[0];
  };
  const skipSpace = (): boolean => {
    const start = position;
    while (position < source.length && WHITESPACE.test(source[position])) position += 1;
    return position > start;
  };
  const lookup = (prefix: string): string => {
    for (let index = scopes.length - 1; index >= 0; index -= 1) {
      const found = scopes[index].get(prefix);
      if (found !== undefined) return found;
    }
    return '';
  };
  const NCNAME = /^[^:]+$/;

  while (position < source.length) {
    if (source[position] !== '<') {
      const end = source.indexOf('<', position);
      const chunk = source.slice(position, end < 0 ? source.length : end);
      if (chunk.includes(']]>')) throw new XmlError(']]>');
      if (stack.length === 0 && root !== undefined && chunk.trim() !== '') throw new XmlError('junk after root');
      assertNoBareAmpersand(chunk);
      buffer += stack.length === 0 ? chunk : resolveReferences(chunk);
      position = end < 0 ? source.length : end;
      continue;
    }
    if (source.startsWith('<!--', position)) {
      const end = source.indexOf('-->', position + 4);
      if (end < 0) throw new XmlError('comment');
      if (source.slice(position + 4, end).includes('--') || source[end - 1] === '-') throw new XmlError('comment');
      position = end + 3;
      continue;
    }
    if (source.startsWith('<![CDATA[', position)) {
      if (stack.length === 0) throw new XmlError('CDATA outside the root');
      const end = source.indexOf(']]>', position);
      if (end < 0) throw new XmlError('CDATA');
      buffer += source.slice(position + 9, end);
      position = end + 3;
      continue;
    }
    if (source[position + 1] === '!' || source[position + 1] === '?') throw new XmlError('declaration');
    if (source[position + 1] === '/') {
      flushText();
      position += 2;
      const name = readName();
      skipSpace();
      if (source[position] !== '>') throw new XmlError('end tag');
      position += 1;
      const open = stack.pop();
      if (open === undefined || (open as XmlElement & { raw?: string }).raw !== name) throw new XmlError('mismatched tag');
      scopes.pop();
      continue;
    }
    // A start tag.
    flushText();
    if (stack.length === 0 && root !== undefined) throw new XmlError('second root');
    position += 1;
    const rawName = readName();
    const rawAttributes: Array<[string, string]> = [];
    let selfClosing = false;
    for (;;) {
      const spaced = skipSpace();
      if (source[position] === '>') { position += 1; break; }
      if (source.startsWith('/>', position)) { position += 2; selfClosing = true; break; }
      if (!spaced) throw new XmlError('attribute separator');
      const name = readName();
      skipSpace();
      if (source[position] !== '=') throw new XmlError('attribute');
      position += 1;
      skipSpace();
      const quote = source[position];
      if (quote !== '"' && quote !== "'") throw new XmlError('attribute quote');
      const end = source.indexOf(quote, position + 1);
      if (end < 0) throw new XmlError('attribute value');
      const rawValue = source.slice(position + 1, end);
      if (rawValue.includes('<')) throw new XmlError('< in attribute');
      assertNoBareAmpersand(rawValue);
      rawAttributes.push([name, resolveReferences(rawValue.replace(/[\t\n]/g, ' '))]);
      position = end + 1;
      if (rawAttributes.some(([other], index) => index < rawAttributes.length - 1 && other === name)) {
        throw new XmlError('duplicate attribute');
      }
    }
    const scope = new Map<string, string>();
    for (const [name, value] of rawAttributes) {
      if (name === 'xmlns') scope.set('', value);
      else if (name.startsWith('xmlns:')) {
        const prefix = name.slice(6);
        if (!NCNAME.test(prefix) || prefix === 'xmlns' || value === '' || (prefix === 'xml' && value !== XML_NS)) {
          throw new XmlError('namespace declaration');
        }
        scope.set(prefix, value);
      }
    }
    scopes.push(scope);
    const expand = (name: string, isAttribute: boolean): string => {
      const parts = name.split(':');
      if (parts.length > 2 || parts.some((part) => part === '')) throw new XmlError('qualified name');
      if (parts.length === 1) {
        if (isAttribute) return name;
        const space = lookup('');
        return space ? `{${space}}${name}` : name;
      }
      const space = lookup(parts[0]);
      if (!space) throw new XmlError('unbound prefix');
      return `{${space}}${parts[1]}`;
    };
    const element: XmlElement & { raw?: string } = {
      tag: expand(rawName, false), attrib: new Map(), text: null, tail: null, children: [], raw: rawName,
    };
    for (const [name, value] of rawAttributes) {
      if (name === 'xmlns' || name.startsWith('xmlns:')) continue;
      const expanded = expand(name, true);
      if (element.attrib.has(expanded)) throw new XmlError('duplicate attribute');
      element.attrib.set(expanded, value);
    }
    const parent = stack[stack.length - 1];
    if (parent === undefined) root = element;
    else parent.children.push(element);
    if (selfClosing) scopes.pop();
    else stack.push(element);
  }
  flushText();
  if (stack.length > 0 || root === undefined) throw new XmlError('unclosed');
  return root;
}

/** Every element of the tree in document order (`Element.iter`). */
function iterate(root: XmlElement): XmlElement[] {
  const out: XmlElement[] = [];
  const pending = [root];
  for (let element = pending.pop(); element !== undefined; element = pending.pop()) {
    out.push(element);
    for (let index = element.children.length - 1; index >= 0; index -= 1) pending.push(element.children[index]);
  }
  return out;
}

/** All text inside an element (`Element.itertext`). */
function itertext(root: XmlElement): string {
  let out = '';
  const walk = (element: XmlElement, isRoot: boolean): void => {
    out += element.text ?? '';
    for (const child of element.children) {
      walk(child, false);
      out += child.tail ?? '';
    }
    void isRoot;
  };
  walk(root, true);
  return out;
}

// --- The svg program ----------------------------------------------------------------------

/** The program that draws `markup` (one `<svg>` element) and the drawing's fallback text.
 * Throws `SvgError` when the markup is not well-formed XML with one `svg` at its root, holds a
 * DTD or processing instruction, or expands to more than the display draws. */
export function svgProgram(markup: string): [string, string] {
  const root = parse(markup);
  const ids = new Map<string, XmlElement>();
  for (const element of iterate(root)) {
    const id = element.attrib.get('id');
    if (id) ids.set(id, element);
  }
  const budget = [MAX_NODES];
  const tree = convert(root, ids, budget, 0, []);
  if (tree === null) throw new SvgError('script_invalid', 'root');
  const fallback = fallbackOf(root);
  const attributes = tree[1];
  if (!Object.hasOwn(attributes, 'aria-label') && attributes['aria-hidden'] !== 'true') {
    if (!Object.hasOwn(attributes, 'role')) attributes.role = 'img';
    attributes['aria-label'] = fallback;
  }
  if (!Object.hasOwn(attributes, 'style')) attributes.style = {};
  const style = attributes.style as Record<string, string>;
  if (!Object.hasOwn(style, 'max-width')) style['max-width'] = '100%';
  if (Object.hasOwn(attributes, 'viewBox') && !Object.hasOwn(style, 'height')) style.height = 'auto';
  // Python's `json.dumps(..., ensure_ascii=True)`: everything outside printable ASCII is escaped.
  const json = JSON.stringify(tree).replace(/[^ -~]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return [program(json), fallback];
}

function parse(markup: string): XmlElement {
  if (DECLARATION.test(markup.replace(COMMENT, '').replace(CDATA, ''))) throw new SvgError('script_invalid', 'declaration');
  let wrapper: XmlElement;
  try {
    // The wrapper binds `xlink:` for markup that uses it without declaring it.
    wrapper = parseXml(`<lp-svg xmlns:xlink="${XLINK_NS}">${markup}</lp-svg>`);
  } catch (error) {
    if (error instanceof XmlError) throw new SvgError('script_invalid', 'xml');
    throw error;
  }
  const roots = wrapper.children;
  if (roots.length !== 1 || local(roots[0].tag) !== 'svg' || pyStrip(wrapper.text ?? '') !== '' || pyStrip(roots[0].tail ?? '') !== '') {
    throw new SvgError('script_invalid', 'root');
  }
  return roots[0];
}

function fallbackOf(root: XmlElement): string {
  let words = root.attrib.get('aria-label') || '';
  if (pyStrip(words) === '') {
    const title = iterate(root).find((element) => local(element.tag) === 'title');
    words = title !== undefined ? itertext(title) : '';
  }
  return firstCodePoints(pyNormalizeSpace(words), 4096) || DEFAULT_FALLBACK;
}

/** An element's name in the SVG namespace (or none), or `null` for any other namespace. */
function local(tag: string): string | null {
  if (tag.startsWith('{')) {
    const close = tag.indexOf('}');
    return tag.slice(1, close) === SVG_NS ? tag.slice(close + 1) : null;
  }
  return tag;
}

function href(element: XmlElement): string | undefined {
  return element.attrib.get('href') || element.attrib.get(`{${XLINK_NS}}href`);
}

function attributesOf(element: XmlElement): Record<string, unknown> {
  const out: Array<[string, unknown]> = [];
  for (const [name, value] of element.attrib) {
    if (name.startsWith('{') || name.toLowerCase().startsWith('on') || name === 'class' || name === 'href') continue;
    out.push([name, name === 'style' ? style(value) : value]);
  }
  return Object.fromEntries(out);
}

function style(value: string): Record<string, string> {
  const declarations: Array<[string, string]> = [];
  for (const part of value.split(';')) {
    const colon = part.indexOf(':');
    if (colon < 0) continue;
    const name = pyStrip(part.slice(0, colon));
    const setting = pyStrip(part.slice(colon + 1));
    if (name && setting) declarations.push([name.toLowerCase(), setting]);
  }
  return Object.fromEntries(declarations);
}

function convert(element: XmlElement, ids: Map<string, XmlElement>, budget: number[], depth: number, uses: string[]): SvgNode | null {
  const name = local(element.tag);
  if (name === null || name === 'symbol' || name === 'desc' || name === 'metadata') return null;
  if (name === 'use') return expandUse(element, ids, budget, depth, uses);
  budget[0] -= 1;
  if (budget[0] < 0 || depth >= MAX_DEPTH) throw new SvgError('script_limit', 'elements');
  const children: Array<SvgNode | string> = [];
  addText(children, element.text, name);
  for (const child of element.children) {
    const converted = convert(child, ids, budget, depth + 1, uses);
    if (converted !== null) children.push(converted);
    addText(children, child.tail, name);
  }
  return [name, attributesOf(element), children];
}

function addText(children: Array<SvgNode | string>, text: string | null, parent: string): void {
  if (text && (pyStrip(text) !== '' || (TEXT_TAGS.has(parent) && children.length > 0))) children.push(text);
}

/** What a `use` draws: a copy of the element it names, placed where the `use` says. */
function expandUse(element: XmlElement, ids: Map<string, XmlElement>, budget: number[], depth: number, uses: string[]): SvgNode | null {
  const reference = href(element) ?? '';
  const target = reference.startsWith('#') ? ids.get(reference.slice(1)) : undefined;
  if (target === undefined || uses.includes(reference) || uses.length >= MAX_USE_DEPTH) return null;
  const placement: Record<string, unknown> = Object.fromEntries(
    Object.entries(attributesOf(element)).filter(([key]) => !['x', 'y', 'width', 'height', 'id'].includes(key)),
  );
  const x = element.attrib.get('x') ?? '0';
  const y = element.attrib.get('y') ?? '0';
  if (local(target.tag) === 'symbol') {
    // A symbol is drawn as its own viewport, sized by the use.
    const viewport: Record<string, unknown> = {
      x, y, width: element.attrib.get('width') ?? '100%', height: element.attrib.get('height') ?? '100%',
    };
    for (const key of ['viewBox', 'preserveAspectRatio']) {
      const value = target.attrib.get(key);
      if (value !== undefined) viewport[key] = value;
    }
    const body: XmlElement = { tag: 'g', attrib: new Map(), text: target.text, tail: null, children: [...target.children] };
    const converted = convert(body, ids, budget, depth + 1, [...uses, reference]);
    return ['svg', { ...placement, ...viewport }, converted ? converted[2] : []];
  }
  const clone: XmlElement = { ...target, attrib: new Map([...target.attrib].filter(([key]) => key !== 'id')) };
  const converted = convert(clone, ids, budget, depth + 1, [...uses, reference]);
  if (converted === null) return null;
  budget[0] -= 1;
  const move = x !== '0' || y !== '0' ? `translate(${x} ${y})` : '';
  const existing = Object.hasOwn(placement, 'transform') ? String(placement.transform) : '';
  delete placement.transform;
  const transform = [existing, move].filter((part) => part).join(' ');
  if (transform) placement.transform = transform;
  return ['g', placement, [converted]];
}

/** The words an svg shows in place of itself, drawn or not: the root's `aria-label`, else the
 * first `title`, else `Image`. Markup that does not parse is read loosely, so it has them too:
 * comments left out, CDATA sections as their text. */
export function svgFallback(markup: string): string {
  try {
    return fallbackOf(parse(markup));
  } catch (error) {
    if (!(error instanceof SvgError)) throw error;
  }
  // CDATA holds literal text: escaped here so that unescaping below gives it back as written.
  const loose = markup.replace(COMMENT, '').replace(CDATA, (_whole, text: string) => escapeHtml(text));
  const opening = /^<svg(?:[^>"']|"[^"]*"|'[^']*')*>?/.exec(loose);
  const label = /\baria-label\s*=\s*(["'])(.*?)\1/s.exec(opening ? opening[0] : '');
  let words = label ? label[2] : '';
  if (pyStrip(words) === '') {
    const title = /<title(?:\s[^>]*)?>(.*?)<\/title\s*>/s.exec(loose);
    words = title ? title[1].replace(/<[^>]*>/g, ' ') : '';
  }
  words = pyNormalizeSpace(unescapeHtml(words));
  return firstCodePoints(words, 4096) || DEFAULT_FALLBACK;
}
