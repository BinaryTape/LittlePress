#!/usr/bin/env node
/**
 * Validate the style token JSON and generate the style exports: the browser CSS and
 * style-tokens.json, which renderers and generation read instead of these sources.
 *
 *   node ui-foundation/surface/scripts/catalog-styles.mjs            Write contracts/catalog/generated.
 *   node ui-foundation/surface/scripts/catalog-styles.mjs --check    Fail when an output is stale.
 *
 * The module also exposes resolved data. Callers should import loadStyleSourceModel() or
 * buildStyleTokensExport() instead of parsing generated CSS.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const FOUNDATION_ROOT = path.resolve(SCRIPT_DIR, '..');
const REPO_ROOT = path.resolve(FOUNDATION_ROOT, '../..');
const STYLE_DIR = path.join(FOUNDATION_ROOT, 'contracts', 'catalog', 'styles');
const MANIFEST_PATH = path.join(STYLE_DIR, 'manifest.json');
const STYLE_TOKENS_PATH = path.join(FOUNDATION_ROOT, 'contracts', 'catalog', 'generated', 'style-tokens.json');

const ALLOWED_TYPES = new Set([
  'color',
  'colorMix',
  'cssProperty',
  'dimension',
  'fontFamily',
  'gradient',
  'keyword',
  'reference',
  'shadow',
  'tracking',
  'typography',
]);

const TYPOGRAPHY_NAMES = new Set([
  'display', 'title', 'title-lg', 'title-md', 'heading', 'dek',
  'body', 'caption', 'overline', 'meta', 'stat', 'btn',
]);

const SEMANTIC_ROLES = Object.freeze({
  background: ['bg', 'bg-gradient'],
  surface: ['surface', 'surface-2', 'surface-solid'],
  text: ['ink', 'ink-2', 'muted', 'on-surface', 'accent-ink'],
  accent: ['accent', 'accent-soft', 'brand', 'brand-2', 'brand-deep'],
  signal: ['ok', 'warn', 'live', 'team-a', 'team-b', 'punch', 'pop', 'gold'],
  series: ['series-1', 'series-2', 'series-3', 'series-4'],
  border: ['hairline'],
  radius: ['radius-card', 'radius-media', 'radius-pill', 'radius-btn'],
  elevation: ['shadow-card'],
  spacing: [],
});

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`Failed to read style source ${path.relative(REPO_ROOT, filePath)}: ${error.message}`);
  }
}

function sourcePaths(manifest) {
  const common = path.join(STYLE_DIR, manifest.sources.common);
  const packs = manifest.canonicalOrder.map((id) =>
    path.join(STYLE_DIR, manifest.sources.packs.replace('{id}', id)));
  return { common, packs };
}

function referencesIn(css) {
  return [...css.matchAll(/var\(--([A-Za-z0-9-]+)/g)].map((match) => match[1]);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function validateSize(size, context) {
  assert(size && typeof size === 'object', `${context}: typography.size must be an object`);
  if (size.type === 'dimension') {
    assert(Number.isFinite(size.value), `${context}: typography.size.value must be a number`);
    assert(typeof size.unit === 'string' && size.unit.length > 0, `${context}: typography.size.unit is missing`);
    return;
  }
  assert(size.type === 'clamp', `${context}: typography.size.type must be dimension or clamp`);
  for (const key of ['min', 'preferred', 'max']) {
    assert(Number.isFinite(size[key]?.value), `${context}: typography.size.${key}.value must be a number`);
    assert(typeof size[key]?.unit === 'string' && size[key].unit.length > 0,
      `${context}: typography.size.${key}.unit is missing`);
  }
}

function validateDeclaration(declaration, context) {
  assert(declaration && typeof declaration === 'object', `${context}: declaration must be an object`);
  assert(/^--[A-Za-z0-9-]+$/.test(declaration.property) || /^[a-z-]+$/.test(declaration.property),
    `${context}: invalid CSS property ${declaration.property}`);
  assert(declaration.name === declaration.property.replace(/^--/, ''), `${context}: name does not match property`);
  assert(typeof declaration.css === 'string' && declaration.css.length > 0, `${context}: css value is empty`);
  assert(ALLOWED_TYPES.has(declaration.type), `${context}: unknown type ${declaration.type}`);
  assert(typeof declaration.unit === 'string' && declaration.unit.length > 0, `${context}: unit is missing`);
  assert(Array.isArray(declaration.references), `${context}: references must be an array`);
  assert(JSON.stringify(declaration.references) === JSON.stringify(referencesIn(declaration.css)),
    `${context}: references do not match var() entries in css`);

  if (declaration.type === 'typography') {
    const value = declaration.value;
    assert(Number.isInteger(value?.weight) && value.weight >= 1 && value.weight <= 1000,
      `${context}: typography.weight must be in 1..1000`);
    validateSize(value?.size, context);
    assert(Number.isFinite(value?.lineHeight?.value) && value.lineHeight.unit === 'number',
      `${context}: typography.lineHeight must be a unitless number`);
    assert(value?.family?.type === 'reference' && typeof value.family.token === 'string',
      `${context}: typography.family must reference a font token`);
    assert(declaration.references.includes(value.family.token), `${context}: typography.family reference is missing from references`);
  } else if (declaration.type === 'fontFamily') {
    assert(Array.isArray(declaration.value?.families) && declaration.value.families.length > 0,
      `${context}: fontFamily.families must not be empty`);
  } else if (declaration.type === 'reference') {
    assert(typeof declaration.value?.token === 'string', `${context}: reference.token is missing`);
    assert(declaration.references[0] === declaration.value.token, `${context}: reference.token does not match css`);
  } else if (declaration.type === 'dimension' || declaration.type === 'tracking') {
    assert(Number.isFinite(declaration.value), `${context}: dimension value must be a number`);
    assert(declaration.unit !== 'none', `${context}: dimension must declare a unit`);
  }
}

function validateDocument(document, expectedId) {
  assert(document.schemaVersion === 'atlas-style-source-v1', `${expectedId}: invalid schemaVersion`);
  assert(document.id === expectedId, `${expectedId}: id mismatch`);
  assert(Array.isArray(document.businessScope) && document.businessScope.length > 0,
    `${expectedId}: businessScope must not be empty`);
  if (document.status === 'canonical' || document.status === 'canonical-common') {
    assert(document.businessScope.includes('widget') && document.businessScope.includes('long-form'),
      `${expectedId}: cross-surface style source must declare both widget and long-form`);
  }
  assert(typeof document.description === 'string' && document.description.length > 0,
    `${expectedId}: description must not be empty`);
  assert(Array.isArray(document.provenance) && document.provenance.length > 0,
    `${expectedId}: provenance must not be empty`);
  assert(Array.isArray(document.notes), `${expectedId}: notes must be an array`);
  assert(Array.isArray(document.blocks) && document.blocks.length > 0, `${expectedId}: blocks must not be empty`);

  const allowedDuplicates = document.allowedDuplicateTokens ?? {};
  for (const [blockIndex, block] of document.blocks.entries()) {
    const context = `${expectedId} block ${blockIndex} (${block.selector})`;
    assert(typeof block.selector === 'string' && block.selector.length > 0, `${context}: selector must not be empty`);
    assert(Array.isArray(block.declarations) && block.declarations.length > 0,
      `${context}: declarations must not be empty`);
    const seen = new Set();
    const allowed = new Set(allowedDuplicates[block.selector] ?? []);
    for (const declaration of block.declarations) {
      validateDeclaration(declaration, `${context} ${declaration?.property ?? '?'}`);
      if (seen.has(declaration.name)) {
        assert(allowed.has(declaration.name), `${context}: duplicate token ${declaration.name}`);
      }
      seen.add(declaration.name);
    }
    for (const name of allowed) {
      const count = block.declarations.filter((declaration) => declaration.name === name).length;
      assert(count > 1, `${context}: allowedDuplicateTokens ${name} is not duplicated`);
    }
  }
}

function declarationsToObject(declarations, customPropertiesOnly = true) {
  const result = {};
  for (const declaration of declarations) {
    if (customPropertiesOnly && !declaration.property.startsWith('--')) continue;
    result[declaration.name] = declaration.css;
  }
  return result;
}

function blockBySelector(document, selector) {
  const block = document.blocks.find((candidate) => candidate.selector === selector);
  assert(block, `${document.id}: missing selector ${selector}`);
  return block;
}

/** Load, validate, and resolve the style source documents. */
export function loadStyleSourceModel() {
  const manifest = readJson(MANIFEST_PATH);
  assert(manifest.schemaVersion === 'atlas-style-manifest-v1', 'style manifest has invalid schemaVersion');
  assert(Array.isArray(manifest.canonicalOrder) && manifest.canonicalOrder.length === 5,
    'style manifest must list 5 canonical packs');
  assert(new Set(manifest.canonicalOrder).size === manifest.canonicalOrder.length,
    'style manifest canonicalOrder contains duplicate ids');
  const paths = sourcePaths(manifest);
  const commonDocument = readJson(paths.common);
  const packDocuments = paths.packs.map(readJson);

  validateDocument(commonDocument, 'common');
  for (const [index, document] of packDocuments.entries()) {
    validateDocument(document, manifest.canonicalOrder[index]);
  }

  assert(JSON.stringify(commonDocument.blocks.map((block) => block.selector)) === JSON.stringify([':root', '[data-pack]']),
    'common: selectors must be :root followed by [data-pack]');

  const commonRoot = declarationsToObject(blockBySelector(commonDocument, ':root').declarations);
  const commonTokens = declarationsToObject(blockBySelector(commonDocument, '[data-pack]').declarations);
  const packs = {};
  for (const document of packDocuments) {
    const lightSelector = `[data-pack="${document.id}"]`;
    const darkSelector = `${lightSelector}[data-mode="dark"]`;
    assert(JSON.stringify(document.blocks.map((block) => block.selector)) === JSON.stringify([lightSelector, darkSelector]),
      `${document.id}: only one light block and one dark override block are allowed`);
    const light = declarationsToObject(blockBySelector(document, lightSelector).declarations);
    const darkOverrides = declarationsToObject(blockBySelector(document, darkSelector).declarations);
    const dark = { ...light, ...darkOverrides };
    packs[document.id] = {
      id: document.id,
      status: 'canonical',
      note: document.id === 'neutral'
        ? 'Default unstyled wireframe'
        : 'Canonical style pack',
      modes: { light, dark },
      darkOverrides,
      darkOverrideKeys: Object.keys(darkOverrides).sort(),
      tokenCount: Object.keys(light).length,
      provenance: [...document.provenance],
      sourceDocument: `ui-foundation/surface/contracts/catalog/styles/packs/${document.id}.json`,
    };
  }

  const allTokenNames = new Set([...Object.keys(commonTokens)]);
  for (const pack of Object.values(packs)) {
    for (const name of Object.keys(pack.modes.light)) allTokenNames.add(name);
  }
  const availableReferences = new Set([
    ...Object.keys(commonRoot),
    ...allTokenNames,
  ]);
  for (const document of [commonDocument, ...packDocuments]) {
    for (const block of document.blocks) {
      for (const declaration of block.declarations) {
        if (declaration.property.startsWith('--')) availableReferences.add(declaration.name);
      }
    }
  }
  for (const document of [commonDocument, ...packDocuments]) {
    for (const block of document.blocks) {
      for (const declaration of block.declarations) {
        for (const reference of declaration.references) {
          assert(availableReferences.has(reference),
            `${document.id} ${block.selector} --${declaration.name}: unknown reference --${reference}`);
        }
      }
    }
  }

  return {
    manifest,
    documents: { common: commonDocument, packs: packDocuments },
    sourceFiles: [
      'ui-foundation/surface/contracts/catalog/styles/common.json',
      ...manifest.canonicalOrder.map((id) => `ui-foundation/surface/contracts/catalog/styles/packs/${id}.json`),
    ],
    fontStacks: commonRoot,
    commonTokens,
    packs,
  };
}

function classifyToken(name, value) {
  if (name.startsWith('radius-')) return 'radius';
  if (name.startsWith('shadow-')) return 'shadow';
  if (name.startsWith('sys-') || name.startsWith('font-')) return 'fontFamily';
  if (TYPOGRAPHY_NAMES.has(name) || name.endsWith('-tracking') || name.endsWith('-style')) return 'typography';
  if (/^(#|rgba?\(|hsla?\(|linear-gradient\()/.test(value)) return 'color';
  return 'other';
}

/** Build the current style-tokens-v0 export shape without reading generated CSS. */
export function buildStyleTokensExport(generatedAt = new Date().toISOString()) {
  const model = loadStyleSourceModel();
  const allNames = new Set(Object.keys(model.commonTokens));
  const sampleValue = { ...model.commonTokens };
  for (const pack of Object.values(model.packs)) {
    for (const [name, value] of Object.entries(pack.modes.light)) {
      allNames.add(name);
      sampleValue[name] ??= value;
    }
  }
  const tokenGroups = {};
  for (const name of [...allNames].sort()) {
    const group = classifyToken(name, sampleValue[name]);
    (tokenGroups[group] ??= []).push(name);
  }
  const semanticRoles = {};
  for (const [role, names] of Object.entries(SEMANTIC_ROLES)) {
    semanticRoles[role] = names.filter((name) => allNames.has(name));
  }
  const packs = Object.fromEntries(Object.entries(model.packs).map(([id, pack]) => [id, {
    id: pack.id,
    status: pack.status,
    note: pack.note,
    modes: pack.modes,
    darkOverrideKeys: pack.darkOverrideKeys,
    tokenCount: pack.tokenCount,
  }]));
  return {
    schemaVersion: 'style-tokens-v0',
    stability: 'draft — shape may evolve before freezing',
    source: 'ui-foundation/surface/contracts/catalog',
    sourceFiles: model.sourceFiles,
    generator: 'ui-foundation/surface/scripts/catalog-styles.mjs#buildStyleTokensExport',
    generatedAt,
    keyNotation: 'CSS custom property names without the leading "--"; values are kept as browser-ready CSS literals',
    modes: ['light', 'dark'],
    stats: {
      packCount: Object.keys(packs).length,
      modeCount: 2,
      tokenNameCount: allNames.size,
      totalTokenValues: Object.values(packs)
        .reduce((count, pack) => count + Object.keys(pack.modes.light).length + Object.keys(pack.modes.dark).length, 0),
    },
    fontStacks: model.fontStacks,
    commonTokens: model.commonTokens,
    tokenGroups,
    semanticRoles,
    packs,
    gaps: [
      'space-* tokens exist; semanticRoles.spacing remains empty for style-tokens-v0 backwards compatibility.',
      'Cross-platform consumers can read typography.value (weight/size/lineHeight/family) directly without parsing CSS font shorthand.',
    ],
  };
}

function renderComment(text) {
  const lines = String(text).split('\n');
  if (lines.length === 1) return `/* ${lines[0]} */`;
  return ['/*', ...lines.map((line) => ` * ${line}`), ' */'].join('\n');
}

function renderDocument(document) {
  const introduction = document.notes.map(renderComment).join('\n');
  const blocks = document.blocks.map((block) => {
    const declarations = block.declarations
      .map((declaration) => `  ${declaration.property}: ${declaration.css};`)
      .join('\n');
    return `${block.selector} {\n${declarations}\n}`;
  }).join('\n\n');
  return `${introduction}\n${blocks}`;
}

/** Render the generated CSS artifact from validated JSON source. */
export function renderStyleCss(model = loadStyleSourceModel()) {
  const banner = renderComment('Generated by ui-foundation/surface/scripts/catalog-styles.mjs. Edit ui-foundation/surface/contracts/catalog/styles/*.json instead.');
  return {
    canonical: `${banner}\n\n${[model.documents.common, ...model.documents.packs].map(renderDocument).join('\n\n')}\n`,
  };
}

function parseCssSemantics(cssText) {
  const clean = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const result = [];
  const blockPattern = /([^{}]+)\{([^{}]*)\}/g;
  let blockMatch;
  while ((blockMatch = blockPattern.exec(clean))) {
    const declarations = [];
    let depth = 0;
    let buffer = '';
    const flush = () => {
      const raw = buffer.trim();
      buffer = '';
      if (!raw) return;
      let innerDepth = 0;
      let colon = -1;
      for (let index = 0; index < raw.length; index += 1) {
        if (raw[index] === '(') innerDepth += 1;
        else if (raw[index] === ')') innerDepth -= 1;
        else if (raw[index] === ':' && innerDepth === 0) { colon = index; break; }
      }
      assert(colon >= 0, `CSS declaration is missing a colon: ${raw}`);
      declarations.push([raw.slice(0, colon).trim(), raw.slice(colon + 1).trim()]);
    };
    for (const character of blockMatch[2]) {
      if (character === '(') depth += 1;
      else if (character === ')') depth -= 1;
      if (character === ';' && depth === 0) flush();
      else buffer += character;
    }
    flush();
    result.push([blockMatch[1].trim(), declarations]);
  }
  return result;
}

/** Compare selectors, declaration order, duplicate declarations, and CSS values while ignoring comments/formatting. */
export function assertCssSemanticEquality(beforeCss, afterCss, label = 'CSS') {
  const before = JSON.stringify(parseCssSemantics(beforeCss));
  const after = JSON.stringify(parseCssSemantics(afterCss));
  assert(before === after, `${label}: generated CSS semantics differ from snapshot`);
}

function outputPaths(model) {
  return {
    canonical: path.resolve(STYLE_DIR, model.manifest.outputs.canonical),
  };
}

function runCli() {
  const check = process.argv.includes('--check');
  const compareIndex = process.argv.indexOf('--compare-before');
  const compareDir = compareIndex >= 0 ? process.argv[compareIndex + 1] : null;
  if (compareIndex >= 0) assert(compareDir, '--compare-before requires a directory argument');
  const model = loadStyleSourceModel();
  const rendered = renderStyleCss(model);
  const outputs = outputPaths(model);

  if (compareDir) {
    assertCssSemanticEquality(
      fs.readFileSync(path.join(compareDir, 'packs.before-style-source.css'), 'utf8'),
      rendered.canonical,
      'packs.css',
    );
  }

  const previous = fs.existsSync(STYLE_TOKENS_PATH) ? JSON.parse(fs.readFileSync(STYLE_TOKENS_PATH, 'utf8')) : null;
  const tokens = buildStyleTokensExport(new Date().toISOString());
  const unchanged = previous !== null
    && JSON.stringify({ ...previous, generatedAt: null }) === JSON.stringify({ ...tokens, generatedAt: null });
  // An export whose content did not change keeps its timestamp, so re-running is byte-stable.
  if (unchanged) tokens.generatedAt = previous.generatedAt;

  if (check) {
    for (const key of ['canonical']) {
      assert(fs.existsSync(outputs[key]), `Missing generated file ${path.relative(REPO_ROOT, outputs[key])}`);
      assert(fs.readFileSync(outputs[key], 'utf8') === rendered[key],
        `${path.relative(REPO_ROOT, outputs[key])} is stale; run node ui-foundation/surface/scripts/catalog-styles.mjs`);
    }
    assert(unchanged, `${path.relative(REPO_ROOT, STYLE_TOKENS_PATH)} is stale; run node ui-foundation/surface/scripts/catalog-styles.mjs`);
  } else {
    fs.mkdirSync(path.dirname(outputs.canonical), { recursive: true });
    fs.writeFileSync(outputs.canonical, rendered.canonical);
    fs.writeFileSync(STYLE_TOKENS_PATH, `${JSON.stringify(tokens, null, 2)}\n`, 'utf8');
  }
  const action = check ? 'checked' : 'generated';
  process.stdout.write(`style sources ${action}: 5 canonical packs\n`);
  if (compareDir) process.stdout.write('CSS semantics match the migration snapshots\n');
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null;
if (invokedPath === import.meta.url) runCli();
