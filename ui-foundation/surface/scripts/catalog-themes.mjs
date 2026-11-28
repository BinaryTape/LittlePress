#!/usr/bin/env node
/**
 * Generate the preset themes from the style sources.
 *
 *   node ui-foundation/surface/scripts/catalog-themes.mjs            Write contracts/catalog/generated/theme-presets.json.
 *   node ui-foundation/surface/scripts/catalog-themes.mjs --check    Fail when the output is stale or a preset fails the checks.
 *
 * A preset is a theme in the `littlepress.theme/1` shape (contracts/schema/appearance.json). The five
 * style packs are converted from their CSS tokens; themes written directly in that shape live in
 * contracts/catalog/styles/themes/. CSS values (`var()`, `rgba()`, `color-mix()`) are resolved the way the
 * Web renderer paints them. The page background is composited onto white and written `#RRGGBB`; every
 * other colour keeps its alpha (`#RRGGBBAA`), so translucent text and tints look exactly as before.
 * The contrast rule is applied by the renderer-web tests (test/appearance.test.mjs), the same check Hosts get.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadStyleSourceModel } from './catalog-styles.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const FOUNDATION_ROOT = path.resolve(SCRIPT_DIR, '..');
const REPO_ROOT = path.resolve(FOUNDATION_ROOT, '../..');
const THEME_SOURCE_DIR = path.join(FOUNDATION_ROOT, 'contracts', 'catalog', 'styles', 'themes');
const OUTPUT_PATH = path.join(FOUNDATION_ROOT, 'contracts', 'catalog', 'generated', 'theme-presets.json');

export const THEME_SCHEMA = 'littlepress.theme/1';

const REQUIRED_COLOURS = [
  ['background', 'background'],
  ['surface', 'surface'],
  ['surfaceVariant', 'surface-variant'],
  ['text', 'text'],
  ['textVariant', 'text-variant'],
  ['accent', 'accent'],
  ['onAccent', 'text-reverse'],
  ['outline', 'outline'],
  ['positive', 'pass'],
  ['warning', 'caution'],
  ['danger', 'error'],
  ['info', 'extend-blue'],
  ['series1', 'series-1'],
  ['series2', 'series-2'],
  ['series3', 'series-3'],
  ['series4', 'series-4'],
];

const OPTIONAL_COLOURS = [
  ['highlight', 'extend-red'],
  ['surfaceDisabled', 'surface-disabled'],
  ['textDisabled', 'text-disabled'],
  ['onAccentVariant', 'text-reverse-variant'],
  ['hover', 'hover'],
  ['accentContainer', 'accent-container'],
];

const CONTROL_COLOURS = [
  ['fill', 'control-fill'],
  ['stroke', 'control-stroke'],
  ['active', 'control-active'],
  ['onActive', 'control-on-active'],
  ['tabSurface', 'control-tab-surface'],
  ['tabActiveSurface', 'control-tab-active-surface'],
  ['tabText', 'control-tab-text'],
  ['tabActiveText', 'control-tab-active-text'],
  ['tabIndicator', 'control-tab-indicator'],
  ['thumbFill', 'control-thumb-fill'],
];

const TYPE_ROLES = [
  ['display', 'display'],
  ['headline', 'headline'],
  ['titleLarge', 'title-large'],
  ['titleSmall', 'title-small'],
  ['bodyLarge', 'body-large'],
  ['bodyMedium', 'body-medium'],
  ['bodySmall', 'body-small'],
  ['labelLarge', 'label-large'],
  ['labelSmall', 'label-small'],
];

const SPACE = [['2xs', 'space-2xs'], ['xs', 'space-xs'], ['sm', 'space-sm'], ['md', 'space-md'],
  ['lg', 'space-lg'], ['xl', 'space-xl'], ['2xl', 'space-2xl'], ['blockGap', 'block-gap']];
const SIZE = [['control', 'size-control'], ['row', 'size-row'], ['avatar', 'size-avatar'], ['icon', 'size-icon']];
const RADIUS = [['control', 'radius-control'], ['surface', 'radius-surface'],
  ['surfaceLarge', 'radius-surface-lg'], ['pill', 'radius-pill']];
const CONTROL_DIMENSIONS = [
  ['markRadius', 'control-mark-radius'],
  ['trackHeight', 'control-track-height'],
  ['thumbWidth', 'control-thumb-width'],
  ['thumbHeight', 'control-thumb-height'],
  ['thumbRadius', 'control-thumb-radius'],
  ['tabRadius', 'control-tab-radius'],
  ['tabTrackPadding', 'control-tab-track-padding'],
  ['tabSegmentRadius', 'control-tab-segment-radius'],
  ['tabPaddingX', 'control-tab-padding-x'],
  ['tabGap', 'control-tab-gap'],
];

// Segmented tabs per style reference (input component styling); m3 and neutral draw an underline.
const SEGMENTED_TAB_PACKS = new Set(['editorial', 'minimal', 'system']);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function splitTopLevel(value) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const char of value) {
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (char === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function parseColour(value, lookup, depth = 0) {
  assert(depth <= 12, `token cycle at ${value}`);
  const v = String(value).trim();
  let m;
  if ((m = v.match(/^var\(--([a-z0-9-]+)\)$/i))) return parseColour(lookup(m[1]), lookup, depth + 1);
  if ((m = v.match(/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i))) {
    let h = m[1];
    if (h.length === 3) h = [...h].map((c) => c + c).join('');
    const n = parseInt(h.slice(0, 6), 16);
    return [n >> 16 & 255, n >> 8 & 255, n & 255, h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1];
  }
  if ((m = v.match(/^rgba?\(([^)]+)\)$/i))) {
    const parts = m[1].split(',').map((s) => s.trim());
    return [+parts[0], +parts[1], +parts[2], parts[3] === undefined ? 1 : +parts[3]];
  }
  if (v === 'transparent') return [0, 0, 0, 0];
  if ((m = v.match(/^color-mix\(in srgb,\s*(.+)\s+(\d+(?:\.\d+)?)%,\s*(.+)\)$/i))) {
    const a = parseColour(m[1], lookup, depth + 1);
    const b = parseColour(m[3], lookup, depth + 1);
    const p = +m[2] / 100;
    return [0, 1, 2, 3].map((i) => a[i] * p + b[i] * (1 - p));
  }
  throw new Error(`unsupported colour value: ${v}`);
}

const over = (top, base) => [0, 1, 2].map((i) => top[i] * top[3] + base[i] * (1 - top[3])).concat(1);
const channel = (x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, '0').toUpperCase();
const opaqueHex = (c) => `#${c.slice(0, 3).map(channel).join('')}`;
const alphaHex = (c) => (c[3] >= 0.9995 ? opaqueHex(c) : `${opaqueHex(c)}${channel(c[3] * 255)}`);

function px(value, context) {
  const m = String(value).trim().match(/^(-?\d+(?:\.\d+)?)px$/);
  assert(m, `${context}: expected a px dimension, got ${value}`);
  return Number(m[1]);
}

function parseShadow(value, lookup, context) {
  const v = String(value).trim();
  if (v === 'none') return [];
  return splitTopLevel(v).map((layer) => {
    const m = layer.match(/^(-?\d*\.?\d+)(?:px)?\s+(-?\d*\.?\d+)(?:px)?\s+(-?\d*\.?\d+)(?:px)?(?:\s+(-?\d*\.?\d+)(?:px)?)?\s+(.+)$/);
    assert(m, `${context}: unsupported shadow layer ${layer}`);
    return {
      x: Number(m[1]), y: Number(m[2]), blur: Number(m[3]), spread: Number(m[4] ?? 0),
      color: alphaHex(parseColour(m[5], lookup)),
    };
  });
}

function parseTypography(value, context) {
  const m = String(value).trim().match(/^(\d{3})\s+(\d+(?:\.\d+)?)px\/(\d+(?:\.\d+)?)\s+var\(--font-(display|text)\)$/);
  assert(m, `${context}: unsupported typography ${value}`);
  return { size: Number(m[2]), lineHeight: Number(m[3]), weight: Number(m[1]), font: m[4] };
}

function parseFont(value) {
  const families = splitTopLevel(String(value));
  const named = families.filter((family) => /^['"]/.test(family)).map((family) => family.slice(1, -1));
  const generic = families.some((family) => family.includes('--sys-serif')) ? 'serif' : 'sans-serif';
  return named.length ? { name: named[0], generic } : { generic };
}

function packModeValues(model, id, mode) {
  const values = model.packs[id].modes[mode];
  const lookup = (name) => values[name] ?? model.commonTokens[name] ?? model.fontStacks[name]
    ?? (() => { throw new Error(`${id}/${mode}: --${name} is not defined`); })();
  const background = over(parseColour(values.background, lookup), [255, 255, 255, 1]);
  const resolve = (token) => parseColour(values[token] ?? lookup(token), lookup);
  const color = {};
  for (const [name, token] of REQUIRED_COLOURS) {
    color[name] = name === 'background' ? opaqueHex(background) : alphaHex(resolve(token));
  }
  for (const [name, token] of OPTIONAL_COLOURS) color[name] = alphaHex(resolve(token));
  const result = { color, shadow: { card: parseShadow(lookup('shadow-card'), lookup, `${id}/${mode} shadow-card`) } };
  if (values['control-active'] !== undefined) {
    result.shadow.controlTab = parseShadow(lookup('control-tab-shadow'), lookup, `${id}/${mode} control-tab-shadow`);
    result.controlColor = Object.fromEntries(CONTROL_COLOURS.map(([name, token]) => [name, alphaHex(resolve(token))]));
  }
  return result;
}

function packTheme(model, id) {
  const light = model.packs[id].modes.light;
  const context = `pack ${id}`;
  const theme = {
    schema: THEME_SCHEMA,
    id,
    light: packModeValues(model, id, 'light'),
    dark: packModeValues(model, id, 'dark'),
    font: { display: parseFont(light['font-display']), text: parseFont(light['font-text']) },
    type: Object.fromEntries(TYPE_ROLES.map(([name, token]) => [name, parseTypography(light[token], `${context} ${token}`)])),
    tracking: {
      overline: Number.parseFloat(light['overline-tracking']),
      meta: Number.parseFloat(light['meta-tracking']),
    },
    space: Object.fromEntries(SPACE.map(([name, token]) => [name, px(light[token], `${context} ${token}`)])),
    size: Object.fromEntries(SIZE.map(([name, token]) => [name, px(light[token], `${context} ${token}`)])),
    radius: Object.fromEntries(RADIUS.map(([name, token]) => [name, px(light[token], `${context} ${token}`)])),
  };
  const styled = light['control-active'] !== undefined;
  theme.controls = {
    tabs: SEGMENTED_TAB_PACKS.has(id) ? 'segmented' : 'underline',
    tabsFullWidth: styled ? light['control-tab-grow'] === '1' : false,
    fields: styled ? 'filled' : 'standard',
  };
  if (styled) {
    for (const [name, token] of CONTROL_DIMENSIONS) theme.controls[name] = px(light[token], `${context} ${token}`);
    theme.controls.tabWeight = Number(light['control-tab-weight']);
    theme.controls.tabActiveWeight = Number(light['control-tab-active-weight']);
  }
  return theme;
}

function sourceThemes() {
  if (!fs.existsSync(THEME_SOURCE_DIR)) return [];
  return fs.readdirSync(THEME_SOURCE_DIR).filter((name) => name.endsWith('.json')).sort().map((name) => {
    const theme = JSON.parse(fs.readFileSync(path.join(THEME_SOURCE_DIR, name), 'utf8'));
    assert(theme.schema === THEME_SCHEMA && theme.id === name.replace(/\.json$/, ''),
      `styles/themes/${name}: schema must be ${THEME_SCHEMA} and id must match the file name`);
    return theme;
  });
}

export function buildThemePresets() {
  const model = loadStyleSourceModel();
  const presets = [...model.manifest.canonicalOrder.map((id) => packTheme(model, id)), ...sourceThemes()];
  for (const preset of presets) {
    for (const mode of ['light', 'dark']) {
      for (const [name] of REQUIRED_COLOURS) {
        const pattern = name === 'background' ? /^#[0-9A-F]{6}$/ : /^#[0-9A-F]{6}([0-9A-F]{2})?$/;
        assert(pattern.test(preset[mode].color[name] ?? ''), `${preset.id}/${mode}: ${name} is not a valid colour`);
      }
    }
  }
  return {
    schemaVersion: 'theme-presets-v1',
    source: 'ui-foundation/surface/scripts/catalog-themes.mjs',
    themeSchema: THEME_SCHEMA,
    presets: Object.fromEntries(presets.map((preset) => [preset.id, preset])),
  };
}

function runCli() {
  const check = process.argv.includes('--check');
  const rendered = `${JSON.stringify(buildThemePresets(), null, 2)}\n`;
  const relative = path.relative(REPO_ROOT, OUTPUT_PATH);
  if (check) {
    assert(fs.existsSync(OUTPUT_PATH) && fs.readFileSync(OUTPUT_PATH, 'utf8') === rendered,
      `${relative} is stale; run node ui-foundation/surface/scripts/catalog-themes.mjs`);
    process.stdout.write(`theme presets checked: ${relative}\n`);
  } else {
    fs.writeFileSync(OUTPUT_PATH, rendered);
    process.stdout.write(`theme presets generated: ${relative}\n`);
  }
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null;
if (invokedPath === import.meta.url) runCli();
