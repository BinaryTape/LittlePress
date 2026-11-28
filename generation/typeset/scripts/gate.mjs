// The typesetting regression gate. Run it before merging any change to formula typesetting
// (this package, RaTeX, the fonts, or how the Web renderer draws `geometry`):
//   LITTLEPRESS_MATH_CJK_FONT=<NotoSansCJKsc-Regular.otf> node scripts/gate.mjs [--out <dir>] [--update]
// It needs a headless Chromium (CHROME_EXE, default: the newest Playwright headless shell in the
// user's cache) and the Noto Sans CJK font (`node scripts/fetch-cjk-font.mjs <file>`). It is not
// in CI, which has neither.
//
// Each formula in gate/formulas.json (the 15 the first prototype used and 25 fresh ones) is drawn
// with the outlines this package produces, the way the Web renderer draws them (inline SVG,
// nonzero fill), next to KaTeX 0.19.1's HTML in headless Chromium, at 40 px, DPR 2, antialiased,
// both copies at the same left edge and baseline (no offset search). Measured:
//   - both directions: the share of one side's ink pixels within 1 CSS px of the other's;
//   - the farthest any ink pixel is from the other side's ink (CSS px);
//   - the baseline: the vertical shift that best overlays the two inks (CSS px);
//   - box width against KaTeX's.
// A formula passes when both shares are at least 99.9%, the baseline is within 0.5 px and the
// width within 0.01 em. gate/baseline.json pins every formula's status and numbers:
//   - pass stays pass;
//   - known-diff (a pinned difference from KaTeX, with its reason) may not get worse than pinned
//     by more than the noise allowance in the baseline (`tolerance`);
//   - degraded (the typesetter refuses it on purpose) and refused (bad TeX) keep that status;
//     a degraded formula that starts to typeset fails until the baseline is updated.
// Whatever the baseline says, a drawn formula fails when it could be misread:
//   - a missing glyph: a character KaTeX draws as text that our outlines do not include (the
//     typesetter also refuses a formula when a font has no glyph for a character);
//   - clipping: ink outside the declared box by more than the renderer leaves free around it
//     (MATH_INK_ALLOWANCE_EM above and below) or 0.15 em left and right;
//   - a misplaced script: a glyph drawn at script size whose position is more than 0.15 em from
//     the same character at the same size in KaTeX (a sub- or superscript on the wrong base
//     lands at least a glyph width away).
// --update writes the measured numbers into the baseline, keeping each reason; a new known-diff
// needs a reason added by hand. `--self-test` checks that these three checks catch a doctored
// formula of each kind. Payload and warm-worker timing are reported too.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import katex from 'katex';
import { chromium } from 'playwright-core';
import { PNG } from 'pngjs';
import { createTypesetter } from '../src/typeset.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PX = 40;
const DPR = 2;
const OFFSET = 600; // CSS px between the KaTeX copy and ours
const INK_SHARE = 0.999;
const BOX_TOLERANCE = 0.01;
const BASELINE_TOLERANCE_PX = 0.5;

export const FORMULAS = JSON.parse(fs.readFileSync(path.join(ROOT, 'gate/formulas.json'), 'utf8'));
/** The 25 formulas that played no part in setting the gate; payload and timing use them. */
const FRESH = FORMULAS.filter((formula) => formula.set === 'fresh');
const BASELINE = path.join(ROOT, 'gate/baseline.json');
/** How far ink may reach outside the box: the renderer keeps this much free above and below. */
const VERTICAL_ALLOWANCE_EM = 0.12;
const HORIZONTAL_ALLOWANCE_EM = 0.15;
const SCRIPT_TOLERANCE_EM = 0.15;

function option(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

function chromeExecutable() {
  if (process.env.CHROME_EXE) return process.env.CHROME_EXE;
  const cache = path.join(os.homedir(), process.platform === 'darwin' ? 'Library/Caches/ms-playwright' : '.cache/ms-playwright');
  const shells = fs.existsSync(cache) ? fs.readdirSync(cache).filter((name) => name.startsWith('chromium_headless_shell-')).sort() : [];
  for (const shell of shells.reverse()) {
    for (const sub of ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell-mac-x64', 'chrome-headless-shell-linux64', 'chrome-linux']) {
      for (const binary of ['chrome-headless-shell', 'headless_shell']) {
        const candidate = path.join(cache, shell, sub, binary);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  throw new Error('No headless Chromium found; set CHROME_EXE.');
}

/** The formula as inline SVG, built the way the Web renderer builds it. */
export function svgFor(result, px) {
  const total = result.height + result.depth;
  const paths = result.paths.split('|').map((element) => {
    if (element.startsWith('f ')) return `<path d="${element.slice(2)}"/>`;
    const [, id, x, y, scale = '1'] = element.split(' ');
    return `<path transform="translate(${x} ${y}) scale(${scale})" d="${result.glyphs[id].slice(2)}"/>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${result.width * px}" height="${total * px}" viewBox="0 0 ${result.width} ${total}" style="display:block;overflow:visible" fill="currentColor">${paths}</svg>`;
}

function page(formula, result, cjkFont) {
  const html = katex.renderToString(formula.tex, { displayMode: formula.display, throwOnError: true, output: 'html', strict: 'error' });
  const cjk = cjkFont ? '@font-face{font-family:LPCJK;src:url(/cjk.otf)} .katex{font-family:KaTeX_Main,LPCJK !important}' : '';
  return `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/katex/katex.min.css">
<style>html,body{margin:0;background:#fff;color:#000}
.katex{font-size:${PX}px !important}
.katex,.katex-html{-webkit-font-smoothing:antialiased}
.katex-display{display:inline-block;margin:0;text-align:left}
.katex-display>.katex{display:inline-block;text-align:left}
.katex-display>.katex>.katex-html{display:inline-block}
#k{position:absolute;left:60px;top:60px;white-space:nowrap;line-height:normal}
#s{position:absolute}
${cjk}</style></head><body>
<div id="k">${html}<span id="m" style="display:inline-block;width:0;height:0"></span></div>
<div id="s">${svgFor(result, PX)}</div></body></html>`;
}

function ink(png, x, y) {
  if (x < 0 || y < 0 || x >= png.width || y >= png.height) return false;
  const i = (y * png.width + x) * 4;
  return 0.2126 * png.data[i] + 0.7152 * png.data[i + 1] + 0.0722 * png.data[i + 2] < 128;
}

/** Share of `from`'s ink pixels with some `to` ink pixel within `radius` (Euclidean, device px). */
function within(from, to, width, height, radius) {
  const offsets = [];
  for (let j = -radius; j <= radius; j++) for (let i = -radius; i <= radius; i++) if (i * i + j * j <= radius * radius) offsets.push([i, j]);
  let total = 0;
  let near = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!from[y * width + x]) continue;
      total++;
      if (offsets.some(([i, j]) => {
        const X = x + i; const Y = y + j;
        return X >= 0 && Y >= 0 && X < width && Y < height && to[Y * width + X];
      })) near++;
    }
  }
  return { total, share: total ? near / total : 1 };
}

/** The farthest any ink pixel of either side is from the other's ink (Chebyshev, CSS px). */
function farthest(a, b, width, height) {
  const distances = (source) => {
    const d = new Int32Array(width * height).fill(-1);
    const queue = [];
    for (let p = 0; p < source.length; p++) if (source[p]) { d[p] = 0; queue.push(p); }
    for (let k = 0; k < queue.length; k++) {
      const p = queue[k]; const x = p % width; const y = (p / width) | 0;
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
        const X = x + i; const Y = y + j;
        if (X >= 0 && Y >= 0 && X < width && Y < height && d[Y * width + X] < 0) { d[Y * width + X] = d[p] + 1; queue.push(Y * width + X); }
      }
    }
    return d;
  };
  const toA = distances(a); const toB = distances(b);
  let max = 0;
  for (let p = 0; p < a.length; p++) {
    if (a[p]) max = Math.max(max, toB[p]);
    if (b[p]) max = Math.max(max, toA[p]);
  }
  return max / DPR;
}

/** The vertical shift of `b` (CSS px, within ±4) that overlays `a` best, the columns held fixed. */
function baselineShift(a, b, width, height) {
  let best = { score: -1, dy: 0 };
  for (let dy = -4 * DPR; dy <= 4 * DPR; dy++) {
    let both = 0; let either = 0;
    for (let y = 0; y < height; y++) {
      const Y = y + dy;
      for (let x = 0; x < width; x++) {
        const k = a[y * width + x];
        const o = Y >= 0 && Y < height ? b[Y * width + x] : 0;
        if (k && o) both++;
        if (k || o) either++;
      }
    }
    const score = either ? both / either : 1;
    if (score > best.score || (score === best.score && Math.abs(dy) < Math.abs(best.dy))) best = { score, dy };
  }
  return best.dy / DPR;
}

const round3 = (value) => Math.round(value * 1000) / 1000;

function percentile(values, p) {
  const sorted = [...values].sort((x, y) => x - y);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

function geometryJson(result) {
  return { width: result.width, height: result.height, depth: result.depth, paths: result.paths };
}

export async function compare(typesetter, outDir, cjkFont, formulas = FORMULAS) {
  const katexDir = path.join(path.dirname(fileURLToPath(import.meta.resolve('katex'))), '');
  const browser = await chromium.launch({ headless: true, executablePath: chromeExecutable() });
  const context = await browser.newContext({ viewport: { width: 1600, height: 1400 }, deviceScaleFactor: DPR });
  const tab = await context.newPage();
  let body = '';
  await tab.route('http://lp.test/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/index.html') return route.fulfill({ status: 200, contentType: 'text/html', body });
    let file = null;
    if (url.pathname.startsWith('/katex/')) file = path.join(katexDir, url.pathname.slice(7));
    else if (url.pathname === '/cjk.otf' && cjkFont) file = cjkFont;
    if (!file || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    const type = file.endsWith('.css') ? 'text/css' : file.endsWith('.woff2') ? 'font/woff2' : 'font/otf';
    return route.fulfill({ status: 200, body: fs.readFileSync(file), headers: { 'content-type': type } });
  });
  const rows = [];
  for (const formula of formulas) {
    const result = typesetter.typeset(formula.tex, formula.display);
    const row = { id: formula.id, display: formula.display, status: result.status, code: result.code ?? '' };
    rows.push(row);
    if (result.status !== 'ok') continue;
    const glyphs = Object.fromEntries(Object.entries(result.glyphs));
    const alone = JSON.stringify({ geometry: geometryJson(result), glyphs });
    row.raw = Buffer.byteLength(alone);
    row.gzip = zlib.gzipSync(alone).length;
    body = page(formula, result, cjkFont);
    await tab.goto('http://lp.test/index.html');
    await tab.evaluate(async () => { await Promise.all([...document.fonts].map((face) => face.load().catch(() => null))); await document.fonts.ready; });
    const m = await tab.evaluate(({ offset, height }) => {
      const base = document.getElementById('m').getBoundingClientRect().top;
      const html = document.querySelector('#k .katex-html');
      const box = html.getBoundingClientRect();
      const s = document.getElementById('s');
      s.style.left = `${box.left}px`;
      s.style.top = `${base + offset - height}px`;
      let strutHeight = 0; let strutDepth = 0;
      for (const strut of html.querySelectorAll('.katex-strut, .strut')) {
        const depth = -parseFloat(strut.style.verticalAlign || '0');
        strutDepth = Math.max(strutDepth, depth);
        strutHeight = Math.max(strutHeight, parseFloat(strut.style.height || '0') - depth);
      }
      const failed = [...document.fonts].filter((face) => face.status === 'error').map((face) => face.family);
      return { base, left: box.left, width: box.width, top: box.top, bottom: box.bottom, strutHeight, strutDepth, failed };
    }, { offset: OFFSET, height: result.height * PX });
    const png = PNG.sync.read(await tab.screenshot());
    const up = Math.ceil(Math.max(m.base - m.top, result.height * PX) * DPR) + 24;
    const down = Math.ceil(Math.max(m.bottom - m.base, result.depth * PX) * DPR) + 24;
    const width = Math.ceil(Math.max(m.width, result.width * PX) * DPR) + 48;
    const height = up + down;
    const x0 = Math.floor(m.left * DPR) - 24;
    const yk = Math.round(m.base * DPR);
    const ys = yk + OFFSET * DPR;
    const a = new Uint8Array(width * height);
    const b = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      a[y * width + x] = ink(png, x0 + x, yk - up + y) ? 1 : 0;
      b[y * width + x] = ink(png, x0 + x, ys - up + y) ? 1 : 0;
    }
    const katexNear = within(a, b, width, height, DPR);
    const oursNear = within(b, a, width, height, DPR);
    Object.assign(row, {
      katexInk: katexNear.total, oursInk: oursNear.total,
      katexWithin1px: katexNear.share, oursWithin1px: oursNear.share,
      farthestPx: farthest(a, b, width, height),
      baselinePx: baselineShift(a, b, width, height),
      widthDelta: result.width - m.width / PX,
      depthDelta: result.depth - m.strutDepth,
      heightDelta: result.height - m.strutHeight,
      fontErrors: m.failed,
    });
    // Clipping: our ink against our declared box, in device px (row `up` is the baseline).
    const boxLeft = m.left * DPR - x0;
    const box = { left: boxLeft, right: boxLeft + result.width * PX * DPR, top: up - result.height * PX * DPR, bottom: up + result.depth * PX * DPR };
    let ink0 = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (b[y * width + x]) {
      ink0 = { left: Math.min(ink0.left, x), right: Math.max(ink0.right, x + 1), top: Math.min(ink0.top, y), bottom: Math.max(ink0.bottom, y + 1) };
    }
    const em = PX * DPR;
    row.overshootEm = {
      top: round3((box.top - ink0.top) / em), bottom: round3((ink0.bottom - box.bottom) / em),
      left: round3((box.left - ink0.left) / em), right: round3((ink0.right - box.right) / em),
    };
    const slack = 1 / em; // one device pixel of antialiasing
    row.clipped = row.overshootEm.top > VERTICAL_ALLOWANCE_EM + slack || row.overshootEm.bottom > VERTICAL_ALLOWANCE_EM + slack
      || row.overshootEm.left > HORIZONTAL_ALLOWANCE_EM + slack || row.overshootEm.right > HORIZONTAL_ALLOWANCE_EM + slack;
    // Glyphs: every character KaTeX draws as text, with where it sits (left edge, baseline, size).
    const characters = await tab.evaluate((px) => {
      const html = document.querySelector('#k .katex-html');
      const walker = document.createTreeWalker(html, NodeFilter.SHOW_TEXT);
      const nodes = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node);
      const out = [];
      for (const node of nodes) {
        const marker = document.createElement('span');
        marker.style.cssText = 'display:inline-block;width:0;height:0';
        node.parentNode.insertBefore(marker, node);
        const baseline = marker.getBoundingClientRect().top;
        const size = parseFloat(getComputedStyle(node.parentElement).fontSize) / px;
        let offset = 0;
        for (const character of node.data) {
          const code = character.codePointAt(0);
          const range = document.createRange();
          range.setStart(node, offset); range.setEnd(node, offset + character.length);
          offset += character.length;
          if (/\s/.test(character) || code === 0x200b) continue;
          out.push({ code, left: range.getBoundingClientRect().left, baseline, size });
        }
      }
      return out;
    }, PX);
    const placed = result.paths.split('|').filter((element) => element.startsWith('g ')).map((element) => {
      const [, id, x, y, scale = '1'] = element.split(' ');
      return { code: parseInt(id.split('.')[1], 16), left: m.left + Number(x) * PX, baseline: m.base + (Number(y) - result.height) * PX, size: Number(scale) };
    });
    const ours = new Set(placed.map((glyph) => glyph.code));
    row.missing = [...new Set(characters.map((c) => c.code).filter((code) => !ours.has(code)))].map((code) => `U+${code.toString(16).toUpperCase()}`);
    row.misplacedScripts = placed.filter((glyph) => glyph.size < 0.95).filter((glyph) => {
      const twins = characters.filter((c) => c.code === glyph.code && Math.abs(c.size - glyph.size) < 0.05);
      const nearest = Math.min(...twins.map((c) => Math.max(Math.abs(c.left - glyph.left), Math.abs(c.baseline - glyph.baseline)) / PX));
      return !(nearest <= SCRIPT_TOLERANCE_EM);
    }).map((glyph) => `U+${glyph.code.toString(16).toUpperCase()}`);
    row.pass = row.katexWithin1px >= INK_SHARE && row.oursWithin1px >= INK_SHARE
      && Math.abs(row.widthDelta) <= BOX_TOLERANCE && Math.abs(row.baselinePx) <= BASELINE_TOLERANCE_PX && !m.failed.length;
    if (outDir) {
      const image = new PNG({ width: width * 3 + 20, height });
      image.data.fill(255);
      const put = (x, y, r, g, bl) => { const i = (y * image.width + x) * 4; image.data[i] = r; image.data[i + 1] = g; image.data[i + 2] = bl; };
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const k = a[y * width + x]; const o = b[y * width + x];
        if (k) put(x, y, 0, 0, 0);
        if (o) put(width + 10 + x, y, 0, 0, 0);
        if (k && o) put(2 * width + 20 + x, y, 0, 0, 0);
        else if (k) put(2 * width + 20 + x, y, 230, 0, 0);
        else if (o) put(2 * width + 20 + x, y, 0, 90, 255);
      }
      fs.writeFileSync(path.join(outDir, `${formula.id}.png`), PNG.sync.write(image));
    }
  }
  await browser.close();
  return rows;
}

/** Round trips through a running worker, after warming it up. */
async function timing(cjkFont) {
  const child = spawn(process.execPath, [path.join(ROOT, 'scripts/worker.mjs')], {
    env: { PATH: process.env.PATH ?? '', ...(cjkFont ? { LITTLEPRESS_MATH_CJK_FONT: cjkFont } : {}) },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const lines = [];
  let waiting = null;
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      lines.push(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      if (waiting) { const resolve = waiting; waiting = null; resolve(); }
    }
  });
  const next = async () => { while (!lines.length) await new Promise((resolve) => { waiting = resolve; }); return JSON.parse(lines.shift()); };
  const started = performance.now();
  await next();
  const startMs = performance.now() - started;
  let id = 0;
  const ask = async (formula) => {
    const begin = performance.now();
    child.stdin.write(`${JSON.stringify({ id: ++id, tex: formula.tex, display: formula.display })}\n`);
    await next();
    return performance.now() - begin;
  };
  const cold = [];
  for (const formula of FRESH) cold.push(await ask(formula));
  for (let round = 0; round < 5; round++) for (const formula of FRESH) await ask(formula);
  const all = [];
  for (let round = 0; round < 50; round++) for (const formula of FRESH) all.push(await ask(formula));
  child.stdin.end();
  return { startMs, coldFirstMs: Math.max(...cold), p50: percentile(all, 50), p95: percentile(all, 95), max: Math.max(...all), samples: all.length };
}

function dense(typesetter) {
  // A math-heavy answer: the first 15 formulas the typesetter draws, with one glyph dictionary.
  const glyphs = {};
  const components = [];
  for (const formula of FRESH) {
    if (components.length === 15) break;
    const result = typesetter.typeset(formula.tex, formula.display);
    if (result.status !== 'ok') continue;
    Object.assign(glyphs, result.glyphs);
    components.push({ tex: formula.tex, geometry: { ...geometryJson(result), ...(result.paths.includes('g ') ? { glyphs: { path: '/answer/glyphs' } } : {}) } });
  }
  const payload = JSON.stringify({ components, dataModel: { answer: { glyphs } } });
  return { formulas: components.length, glyphs: Object.keys(glyphs).length, raw: Buffer.byteLength(payload), gzip: zlib.gzipSync(payload).length };
}

const fmt = (value, digits = 4) => (typeof value === 'number' ? value.toFixed(digits) : '');

/** The pinned numbers of a measured row. */
function pinned(row) {
  if (row.status !== 'ok') return { status: row.code === 'INDEXED_ROOT' ? 'degraded' : 'refused', code: row.code };
  return {
    status: row.pass ? 'pass' : 'known-diff',
    katexWithin1px: round4(row.katexWithin1px), oursWithin1px: round4(row.oursWithin1px),
    farthestPx: row.farthestPx, baselinePx: row.baselinePx, widthDeltaEm: round3(row.widthDelta),
  };
}
const round4 = (value) => Math.round(value * 10000) / 10000;

/** Why `row` breaks the baseline entry `entry`, or [] when it does not. */
export function regressions(row, entry, tolerance) {
  const problems = [];
  if (row.status === 'ok') {
    if (row.missing.length) problems.push(`missing glyphs ${row.missing.join(' ')}`);
    if (row.clipped) problems.push(`ink outside the box ${JSON.stringify(row.overshootEm)}`);
    if (row.misplacedScripts.length) problems.push(`scripts away from KaTeX's ${row.misplacedScripts.join(' ')}`);
  }
  if (!entry) return [...problems, 'not in the baseline'];
  const now = pinned(row);
  if (entry.status === 'degraded' || entry.status === 'refused') {
    if (now.status !== entry.status || now.code !== entry.code) problems.push(`${entry.status} (${entry.code}) became ${now.status}${now.code ? ` (${now.code})` : ''}; update the baseline if that is a fix`);
    return problems;
  }
  if (now.status === 'degraded' || now.status === 'refused') return [...problems, `${entry.status} became ${now.status} (${now.code})`];
  if (entry.status === 'pass') {
    if (now.status !== 'pass') problems.push('pass became a difference');
    return problems;
  }
  if (now.katexWithin1px < entry.katexWithin1px - tolerance.share) problems.push(`KaTeX ink within 1px ${now.katexWithin1px} < ${entry.katexWithin1px}`);
  if (now.oursWithin1px < entry.oursWithin1px - tolerance.share) problems.push(`our ink within 1px ${now.oursWithin1px} < ${entry.oursWithin1px}`);
  if (now.farthestPx > entry.farthestPx + tolerance.px) problems.push(`farthest ${now.farthestPx} px > ${entry.farthestPx}`);
  if (Math.abs(now.baselinePx) > Math.abs(entry.baselinePx) + tolerance.px) problems.push(`baseline ${now.baselinePx} px vs ${entry.baselinePx}`);
  if (Math.abs(now.widthDeltaEm) > Math.abs(entry.widthDeltaEm) + tolerance.em) problems.push(`Δwidth ${now.widthDeltaEm} em vs ${entry.widthDeltaEm}`);
  return problems;
}

/** Doctored outlines the misreading checks must catch; `--self-test` runs them. */
async function selfTest() {
  const typesetter = await createTypesetter({});
  const doctor = {
    // The superscript 2 moved down to where a subscript would be.
    x2: (r) => ({ ...r, paths: r.paths.replace(/g Main-Regular\.32 ([\d.]+) ([\d.]+) 0\.7/, (_, x, y) => `g Main-Regular.32 ${x} ${(Number(y) + 0.35).toFixed(2)} 0.7`) }),
    // The summation index i left out.
    sum: (r) => ({ ...r, paths: r.paths.split('|').filter((element) => !element.startsWith('g Math-Italic.69 ')).join('|') }),
    // A box 0.3 em too short: ink above it.
    euler: (r) => ({ ...r, height: r.height - 0.3 }),
  };
  const formulas = FORMULAS.filter((formula) => formula.id in doctor);
  const doctored = { typeset: (tex, display) => doctor[formulas.find((formula) => formula.tex === tex).id](typesetter.typeset(tex, display)) };
  const rows = await compare(doctored, null, null, formulas);
  const caught = { x2: (row) => row.misplacedScripts.includes('U+32'), sum: (row) => row.missing.includes('U+69'), euler: (row) => row.clipped };
  let ok = true;
  for (const row of rows) {
    const found = caught[row.id](row);
    ok &&= found;
    console.log(`${row.id}: ${found ? 'caught' : 'NOT caught'} (missing ${row.missing.join(' ') || 'none'}, clipped ${row.clipped}, misplaced ${row.misplacedScripts.join(' ') || 'none'})`);
  }
  process.exitCode = ok ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--self-test')) {
    await selfTest();
    process.exit();
  }
  const outDir = option('--out', path.join(ROOT, '../../build/math-gate'));
  const update = process.argv.includes('--update');
  fs.mkdirSync(outDir, { recursive: true });
  const cjkFont = process.env.LITTLEPRESS_MATH_CJK_FONT && fs.existsSync(process.env.LITTLEPRESS_MATH_CJK_FONT) ? process.env.LITTLEPRESS_MATH_CJK_FONT : null;
  if (!cjkFont) {
    console.error('Set LITTLEPRESS_MATH_CJK_FONT to Noto Sans CJK SC (node scripts/fetch-cjk-font.mjs <file>).');
    process.exit(2);
  }
  const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
  const typesetter = await createTypesetter({ cjkFont });
  const rows = await compare(typesetter, outDir, cjkFont);
  const payload = dense(typesetter);
  const times = await timing(cjkFont);
  console.log('| formula | set | mode | status | KaTeX ink ≤1px | ours ≤1px | farthest px | baseline px | Δwidth em | raw / gzip B | gate |');
  console.log('|---|---|---|---|---|---|---|---|---|---|---|');
  const failures = {};
  const pins = {};
  for (const row of rows) {
    const formula = FORMULAS.find((entry) => entry.id === row.id);
    const entry = baseline.formulas[row.id];
    const problems = regressions(row, entry, baseline.tolerance);
    if (problems.length) failures[row.id] = problems;
    const now = pinned(row);
    pins[row.id] = { ...now, ...(entry?.reason ? { reason: entry.reason } : {}) };
    const status = now.status + (now.code ? ` ${now.code}` : '');
    console.log(`| ${row.id} | ${formula.set} | ${row.display ? 'block' : 'inline'} | ${status} | ${fmt(row.katexWithin1px)} | ${fmt(row.oursWithin1px)} | ${row.farthestPx ?? ''} | ${row.baselinePx ?? ''} | ${fmt(row.widthDelta, 3)} | ${row.raw ?? ''} / ${row.gzip ?? ''} | ${problems.length ? 'FAIL' : 'ok'} |`);
  }
  const drawn = rows.filter((row) => row.status === 'ok');
  const count = (status) => Object.values(pins).filter((pin) => pin.status === status).length;
  const summary = {
    formulas: rows.length, pass: count('pass'), knownDiff: count('known-diff'), degraded: count('degraded'), refused: count('refused'),
    failures,
    perFormula: { rawP50: percentile(drawn.map((row) => row.raw), 50), rawP95: percentile(drawn.map((row) => row.raw), 95), gzipP50: percentile(drawn.map((row) => row.gzip), 50), gzipP95: percentile(drawn.map((row) => row.gzip), 95) },
    dense: payload,
    timingMs: times,
  };
  console.log(JSON.stringify(summary, null, 2));
  fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify({ rows, summary }, null, 2));
  if (update) {
    const unexplained = Object.entries(pins).filter(([, pin]) => pin.status === 'known-diff' && !pin.reason).map(([id]) => id);
    fs.writeFileSync(BASELINE, `${JSON.stringify({ ...baseline, formulas: pins }, null, 2)}\n`);
    console.log(`wrote ${BASELINE}`);
    if (unexplained.length) {
      console.error(`add a reason to each new known-diff: ${unexplained.join(', ')}`);
      process.exitCode = 1;
    }
  } else {
    process.exitCode = Object.keys(failures).length ? 1 : 0;
  }
}
