// Typesets one TeX formula with RaTeX (ratex-wasm, KaTeX-compatible layout and fonts) and turns
// its display list into filled outlines.
//
// A formula comes back as one string of `|`-separated elements, in em, origin at the top left of
// its box, y down, baseline at y = height:
//   f M x y L x y C x1 y1 x2 y2 x y Z ...   a filled path (absolute coordinates, nonzero fill)
//   g <glyph id> x y [scale]                a glyph: its outline placed with its origin (the
//                                           left end of its baseline) at (x, y), times scale
// and the outline of every glyph it names, by id, as one `f` element in the glyph's own em
// coordinates (origin on the baseline, y down). An id is `<RaTeX font id>.<hex code point>`, so
// it always names the same outline for the same engine and fonts.
//
// Everything here is limited before outlines are expanded: the TeX length, then the number of
// display items RaTeX laid out (cheap to count), then the box. A formula over a limit, one RaTeX
// refuses (parse errors, too many macro expansions, too deep), and one using a construct RaTeX
// lays out differently from KaTeX (`\sqrt[n]`) are refused with a code, never with the TeX.
// Fractions are braced before layout (fractions.mjs) so RaTeX spaces them as KaTeX does.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import opentype from 'opentype.js';
import { braceFractions } from './fractions.mjs';

const require = createRequire(import.meta.url);

/** The longest TeX typeset; generation's answer compiler uses the same number. */
export const MAX_TEX_LENGTH = 1000;
/** The most display items one formula may lay out; counted before any outline is expanded. */
export const MAX_ITEMS = 1000;
/** The largest box, in em. */
export const MAX_WIDTH_EM = 200;
export const MAX_HEIGHT_EM = 50;
/** The longest `paths` string one formula may produce. */
export const MAX_PATHS_LENGTH = 128 * 1024;

/** Coordinates are rounded to 0.01 em, box metrics to 0.001 em, scales to 0.001. */
const QUANTUM = 100;
const FONT_ID = /^[A-Za-z0-9]+-[A-Za-z]+$/;
// RaTeX 0.1.16 places an indexed root's surd about 0.33 em to the right of KaTeX's.
const INDEXED_ROOT = /\\sqrt\s*\[/;

// The package exports no subpath for its wasm build or fonts; `fonts.css` sits at its root.
const RATEX_DIR = path.dirname(require.resolve('ratex-wasm/fonts.css'));
export const RATEX_VERSION = JSON.parse(fs.readFileSync(path.join(RATEX_DIR, 'package.json'), 'utf8')).version;

function round(value, quantum = QUANTUM) {
  const rounded = Math.round(value * quantum) / quantum;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function number(value) {
  return String(round(value));
}

/** One `f` element from absolute commands; drops segments that rounding made degenerate. */
function element(commands) {
  const parts = ['f'];
  let last = null;
  let drawn = false;
  const close = () => { if (parts.length > 1 && parts.at(-1) !== 'Z') parts.push('Z'); };
  for (const command of commands) {
    if (command[0] === 'Z') {
      close();
      continue;
    }
    // Every subpath ends with Z, also where the font left it open (CFF outlines do).
    if (command[0] === 'M') close();
    const values = command.slice(1).map(number);
    const end = `${values.at(-2)} ${values.at(-1)}`;
    if (command[0] === 'L' && end === last) continue;
    if (command[0] === 'C' && end === last && `${values[0]} ${values[1]}` === last && `${values[2]} ${values[3]}` === last) continue;
    parts.push(command[0], ...values);
    if (command[0] !== 'M') drawn = true;
    last = end;
  }
  close();
  return drawn ? parts.join(' ') : null;
}

function rectangle(x, y, width, height) {
  return [['M', x, y], ['L', x + width, y], ['L', x + width, y + height], ['L', x, y + height], ['Z']];
}

/** Path commands with quadratics raised to cubics, each point mapped by `point`. */
function commandsOf(source, point) {
  const out = [];
  let cx = 0;
  let cy = 0;
  for (const command of source) {
    const type = command.type;
    if (type === 'M' || type === 'MoveTo' || type === 'L' || type === 'LineTo') {
      const [x, y] = point(command.x, command.y);
      out.push([type === 'M' || type === 'MoveTo' ? 'M' : 'L', x, y]);
      cx = x; cy = y;
    } else if (type === 'C' || type === 'CubicTo') {
      const [x1, y1] = point(command.x1, command.y1);
      const [x2, y2] = point(command.x2, command.y2);
      const [x, y] = point(command.x, command.y);
      out.push(['C', x1, y1, x2, y2, x, y]);
      cx = x; cy = y;
    } else if (type === 'Q' || type === 'QuadTo') {
      const [qx, qy] = point(command.x1, command.y1);
      const [x, y] = point(command.x, command.y);
      out.push(['C', cx + (2 / 3) * (qx - cx), cy + (2 / 3) * (qy - cy), x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), x, y]);
      cx = x; cy = y;
    } else if (type === 'Z' || type === 'Close') {
      out.push(['Z']);
    } else {
      return null;
    }
  }
  return out.every((command) => command.slice(1).every(Number.isFinite)) ? out : null;
}

function errorCode(error) {
  const message = String(error?.message ?? error);
  if (/too many expansions/i.test(message)) return 'EXPANSION_LIMIT';
  if (/recursion limit/i.test(message)) return 'RECURSION_LIMIT';
  if (/parse ?error|unexpected|undefined control sequence|expected|unknown|unsupported|invalid/i.test(message)) return 'PARSE_ERROR';
  return 'ENGINE_ERROR';
}

/**
 * Starts RaTeX once. `cjkFont` is the font `\text{}` CJK characters are drawn with (Noto Sans
 * CJK in the API image); without it such a formula is refused with `NO_CJK_FONT`.
 */
export async function createTypesetter({ cjkFont } = {}) {
  const engine = await import(pathToFileURL(path.join(RATEX_DIR, 'pkg/ratex_wasm.js')).href);
  const wasm = fs.readFileSync(path.join(RATEX_DIR, 'pkg/ratex_wasm_bg.wasm'));
  engine.initSync({ module: wasm });
  const cjkAvailable = Boolean(cjkFont) && fs.existsSync(cjkFont);
  const fonts = new Map();
  const outlines = new Map();

  function font(id) {
    if (fonts.has(id)) return fonts.get(id);
    let file = null;
    if (id.startsWith('CJK-')) file = cjkAvailable ? cjkFont : null;
    else if (FONT_ID.test(id)) file = path.join(RATEX_DIR, 'fonts', `KaTeX_${id}.ttf`);
    let parsed = null;
    if (file && fs.existsSync(file)) {
      const bytes = fs.readFileSync(file);
      // lowMemory reads each glyph when it is first asked for, so a CJK font costs little up front.
      parsed = opentype.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), { lowMemory: true });
    }
    fonts.set(id, parsed);
    return parsed;
  }

  /** The glyph's outline as one `f` element, `''` for a glyph that draws nothing, or a refusal code. */
  function outline(fontId, code) {
    const key = `${fontId}.${code.toString(16)}`;
    if (outlines.has(key)) return outlines.get(key);
    let result;
    const face = FONT_ID.test(fontId) ? font(fontId) : null;
    if (!face) {
      result = { code: fontId.startsWith('CJK-') ? 'NO_CJK_FONT' : 'MISSING_FONT' };
    } else {
      const glyph = face.charToGlyph(String.fromCodePoint(code));
      if (!glyph || glyph.index === 0) {
        result = { code: 'MISSING_GLYPH' };
      } else {
        // At font size 1 opentype.js gives em units with y already pointing down.
        const commands = commandsOf(glyph.getPath(0, 0, 1).commands, (x, y) => [x, y]);
        result = commands ? { outline: commands.length ? (element(commands) ?? '') : '' } : { code: 'BAD_OUTLINE' };
      }
    }
    outlines.set(key, result);
    return result;
  }

  function typeset(tex, display) {
    if (typeof tex !== 'string' || !tex.trim()) return { status: 'invalid', code: 'EMPTY' };
    if (tex.length > MAX_TEX_LENGTH) return { status: 'limit', code: 'TEX_LENGTH' };
    if (INDEXED_ROOT.test(tex)) return { status: 'unsupported', code: 'INDEXED_ROOT' };
    let list;
    try {
      list = JSON.parse(engine.renderLatexWithOptions(braceFractions(tex), { displayMode: display === true }));
    } catch (error) {
      // A trap leaves the wasm instance unusable: the caller starts a new process.
      if (error instanceof WebAssembly.RuntimeError) return { status: 'invalid', code: 'ENGINE_FAILED', fatal: true };
      return { status: 'invalid', code: errorCode(error) };
    }
    const items = Array.isArray(list?.items) ? list.items : null;
    if (!items) return { status: 'invalid', code: 'ENGINE_ERROR' };
    if (items.length > MAX_ITEMS) return { status: 'limit', code: 'ITEMS' };
    const { width, height, depth } = list;
    if (![width, height, depth].every(Number.isFinite)) return { status: 'invalid', code: 'ENGINE_ERROR' };
    if (width < 0 || width > MAX_WIDTH_EM || Math.abs(height) > MAX_HEIGHT_EM || Math.abs(depth) > MAX_HEIGHT_EM) {
      return { status: 'limit', code: 'BOX' };
    }
    const elements = [];
    const glyphs = {};
    for (const item of items) {
      if (item.type === 'GlyphPath') {
        if (!Number.isInteger(item.char_code) || typeof item.font !== 'string'
          || ![item.x, item.y, item.scale].every(Number.isFinite)) return { status: 'invalid', code: 'ENGINE_ERROR' };
        const found = outline(item.font, item.char_code);
        if (found.code) return { status: found.code === 'NO_CJK_FONT' ? 'unavailable' : 'unsupported', code: found.code };
        if (!found.outline) continue;
        const id = `${item.font}.${item.char_code.toString(16)}`;
        glyphs[id] = found.outline;
        const scale = round(item.scale, 1000);
        elements.push(`g ${id} ${number(item.x)} ${number(item.y)}${scale === 1 ? '' : ` ${scale}`}`);
      } else if (item.type === 'Line' || item.type === 'Rect') {
        const box = item.type === 'Line'
          ? [item.x, item.y - item.thickness / 2, item.width, item.thickness]
          : [item.x, item.y, item.width, item.height];
        if (!box.every(Number.isFinite)) return { status: 'invalid', code: 'ENGINE_ERROR' };
        const drawn = element(rectangle(...box));
        if (drawn) elements.push(drawn);
      } else if (item.type === 'Path') {
        // Only filled paths: every element is drawn with a nonzero fill and no stroke.
        if (!item.fill) return { status: 'unsupported', code: 'STROKED_PATH' };
        if (!Array.isArray(item.commands) || ![item.x, item.y].every(Number.isFinite)) return { status: 'invalid', code: 'ENGINE_ERROR' };
        const commands = commandsOf(item.commands, (x, y) => [item.x + x, item.y + y]);
        if (!commands) return { status: 'invalid', code: 'ENGINE_ERROR' };
        const drawn = element(commands);
        if (drawn) elements.push(drawn);
      } else {
        return { status: 'unsupported', code: 'UNKNOWN_ITEM' };
      }
    }
    const paths = elements.join('|');
    if (!paths) return { status: 'invalid', code: 'EMPTY' };
    if (paths.length > MAX_PATHS_LENGTH) return { status: 'limit', code: 'PATHS_LENGTH' };
    return { status: 'ok', width: round(width, 1000), height: round(height, 1000), depth: round(depth, 1000), paths, glyphs, items: items.length };
  }

  return { typeset, cjkAvailable, engine: `ratex-wasm ${RATEX_VERSION}` };
}
