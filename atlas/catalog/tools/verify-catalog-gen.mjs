#!/usr/bin/env node
/**
 * Minimal Atlas export checks. ADR 0004 requires an explicit, acyclic source of truth for the
 * catalog. Validate existing artifacts without rerunning export; a nonzero exit means failure.
 * Run: node atlas/catalog/tools/verify-catalog-gen.mjs.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOLS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TOOLS_DIR, '..', '..', '..');
const OUT_DIR = path.join(REPO_ROOT, 'atlas', 'catalog', 'generated');
const FOUNDATION_OUT_DIR = path.join(REPO_ROOT, 'ui-foundation', 'surface', 'contracts', 'catalog', 'generated');

const REQUIRED_PACKS = ['neutral', 'editorial', 'minimal', 'system', 'm3'];
const REQUIRED_MODES = ['light', 'dark'];
/** Family.variant: two identifiers separated by exactly one dot. */
const ID_RE = /^[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*$/;
/** A2UI v1.0 catalog entity name: ASCII subset of UAX #31. */
const A2UI_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

const failures = [];
const checks = [];

function check(label, ok, detail = '') {
  checks.push({ label, ok, detail });
  if (!ok) failures.push(`${label}${detail ? ` — ${detail}` : ''}`);
  return ok;
}

function readJson(file, root = OUT_DIR) {
  const full = path.join(root, file);
  if (!fs.existsSync(full)) {
    check(`Artifact exists: ${file}`, false, `missing ${path.relative(REPO_ROOT, full)}; run ./atlas/scripts/export-catalog.sh first`);
    return null;
  }
  check(`Artifact exists: ${file}`, true);
  try {
    return JSON.parse(fs.readFileSync(full, 'utf8'));
  } catch (err) {
    check(`Artifact is valid JSON: ${file}`, false, err.message);
    return null;
  }
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
  }
  return value;
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

// ------------------------------------------------------ catalog-extension-v0

const cat = readJson('catalog-extension.json');
if (cat) {
  const comps = Array.isArray(cat.components) ? cat.components : [];

  check('Component count > 0', comps.length > 0, `actual ${comps.length}`);
  check('Top-level source is atlas/catalog', cat.source === 'atlas/catalog', `actual ${JSON.stringify(cat.source)}`);
  check('Top-level generatedAt is a valid timestamp', typeof cat.generatedAt === 'string' && !Number.isNaN(Date.parse(cat.generatedAt)), String(cat.generatedAt));
  check('Top-level schemaVersion matches', cat.schemaVersion === 'catalog-extension-v0', String(cat.schemaVersion));
  check('Family count > 0', Array.isArray(cat.families) && cat.families.length > 0, `actual ${cat.families?.length}`);
  check('Cluster metadata is populated', Array.isArray(cat.clusters) && cat.clusters.length > 0, `actual ${cat.clusters?.length}`);

  const badId = comps.filter((c) => !ID_RE.test(String(c.id ?? '')));
  check(
    'All ids match Family.variant notation',
    badId.length === 0,
    badId.length ? `${badId.length} invalid: ${badId.slice(0, 5).map((c) => c.id).join(', ')}` : '',
  );

  const seen = new Map();
  const dupes = [];
  for (const c of comps) {
    if (seen.has(c.id)) dupes.push(`${c.id} (${seen.get(c.id)} / ${c.atlasId})`);
    else seen.set(c.id, c.atlasId);
  }
  check('All ids are unique', dupes.length === 0, dupes.slice(0, 5).join('; '));

  const atlasSeen = new Set();
  const atlasDupes = comps.filter((c) => (atlasSeen.has(c.atlasId) ? true : (atlasSeen.add(c.atlasId), false)));
  check('All atlasIds are unique', atlasDupes.length === 0, atlasDupes.map((c) => c.atlasId).join(', '));

  const badA2ui = comps.filter((c) => !A2UI_NAME_RE.test(String(c.a2uiComponent ?? '')));
  check(
    'All a2uiComponent names match A2UI v1.0 UAX #31 naming',
    badA2ui.length === 0,
    badA2ui.slice(0, 5).map((c) => c.a2uiComponent).join(', '),
  );

  const a2uiSeen = new Set();
  const a2uiDupes = comps.filter((c) => (a2uiSeen.has(c.a2uiComponent) ? true : (a2uiSeen.add(c.a2uiComponent), false)));
  check('All a2uiComponent names are unique', a2uiDupes.length === 0, a2uiDupes.map((c) => c.a2uiComponent).join(', '));

  const roles = new Set(['Foundation', 'Core', 'Variant', 'Recipe', 'Explore']);
  const badRole = comps.filter((c) => !roles.has(c.role));
  check('All roles belong to the 5-tier vocabulary', badRole.length === 0, badRole.slice(0, 5).map((c) => `${c.id}=${c.role}`).join(', '));

  // Print sizing (widget model, 2026-08-02): semantic components need printSize.
  // During rollout, report progress by default; STRICT_PRINT_SIZE=1 enforces complete coverage for acceptance.
  const strictPrint = process.env.STRICT_PRINT_SIZE === '1';
  const semantic = comps.filter((c) => c.layer === 'semantic');
  const missingPrint = semantic.filter((c) => !c.printSize);
  const printProgress = `${semantic.length - missingPrint.length}/${semantic.length} covered`;
  if (strictPrint) {
    check(
      'All semantic components declare printSize (strict mode)',
      missingPrint.length === 0,
      missingPrint.length ? `missing ${missingPrint.slice(0, 10).map((c) => c.id).join(', ')}` : printProgress,
    );
  } else {
    check('printSize coverage progress (advisory; set STRICT_PRINT_SIZE=1 to enforce)', true, printProgress);
  }
  const PRINT_MODES = new Set(['fixed', 'fill', 'rows', 'prose']);
  const badPrint = semantic.filter((c) => {
    const p = c.printSize;
    if (!p) return false;
    if (!PRINT_MODES.has(p.mode)) return true;
    if (p.mode === 'fixed') {
      if (!Array.isArray(p.footprints) || p.footprints.length === 0) return true;
      if (p.modules !== undefined || p.footprints.length < 2) return true;
      const ids = new Set();
      if (!p.footprints.every((footprint) => {
        if (!footprint || typeof footprint !== 'object') return false;
        if (typeof footprint.id !== 'string' || !footprint.id || ids.has(footprint.id)) return false;
        ids.add(footprint.id);
        if (!(Number.isInteger(footprint.colSpan) && [3, 4, 6, 8, 12].includes(footprint.colSpan))) return false;
        if (!(Number.isInteger(footprint.rowSpan) && footprint.rowSpan >= 1 && footprint.rowSpan <= 6)) return false;
        return footprint.textBudget && Object.values(footprint.textBudget).every((value) => Number.isInteger(value) && value >= 0);
      })) return true;
    }
    if (p.mode === 'rows' && !(Number.isInteger(p.rowsPerItem) && p.rowsPerItem >= 1)) return true;
    if (p.mode === 'rows' && !(typeof p.itemCountPath === 'string' && p.itemCountPath.startsWith('/'))) return true;
    if (p.itemCountPath !== undefined && !(typeof p.itemCountPath === 'string' && p.itemCountPath.startsWith('/'))) return true;
    if (p.clamp !== undefined && !Object.values(p.clamp).every((v) => Number.isInteger(v) && v >= 1 && v <= 8)) return true;
    if (p.protectedParts !== undefined && !(
      Array.isArray(p.protectedParts)
      && p.protectedParts.length > 0
      && p.protectedParts.every((part) => typeof part === 'string' && part.length > 0)
    )) return true;
    if (p.crop !== undefined && p.crop !== 'cover') return true;
    if (typeof p.note !== 'string' || p.note.length < 8) return true;
    return false;
  });
  check(
    'printSize shape is valid (mode/footprints/itemCountPath/rowsPerItem/clamp/protectedParts/crop/note)',
    badPrint.length === 0,
    badPrint.slice(0, 8).map((c) => c.id).join(', '),
  );

  const clusterKeys = new Set((cat.clusters ?? []).map((c) => c.key));
  const badCluster = comps.filter((c) => !clusterKeys.has(c.cluster));
  check('Every component belongs to a declared cluster', badCluster.length === 0, badCluster.slice(0, 5).map((c) => c.id).join(', '));

  const familyIds = new Set((cat.families ?? []).map((f) => f.id));
  const orphan = comps.filter((c) => !familyIds.has(c.family));
  check('Every component appears in the families index', orphan.length === 0, orphan.slice(0, 5).map((c) => c.id).join(', '));
}

// ----------------------------------------------------------- icon manifests

const iconRuntime = readJson('icon-runtime-manifest.json', FOUNDATION_OUT_DIR);
const iconAuthoring = readJson('icon-authoring-index.json');
const iconSemantic = readJson('icon-semantic-index.json');
if (iconRuntime && iconAuthoring && iconSemantic) {
  const icons = Array.isArray(iconRuntime.icons) ? iconRuntime.icons : [];
  const authoringEntries = Array.isArray(iconAuthoring.entries) ? iconAuthoring.entries : [];
  const core = icons.filter((icon) => icon.core);
  const names = icons.map((icon) => icon.name);
  const authoringNames = authoringEntries.map((entry) => entry.name);
  const catalogNames = cat?.icons?.names ?? [];

  check('Icon runtime manifest schemaVersion matches', iconRuntime.schemaVersion === 'icon-runtime-manifest-v0');
  check('Icon authoring index schemaVersion matches', iconAuthoring.schemaVersion === 'icon-authoring-index-v0');
  check('Core icon count is exactly 60', core.length === 60, `actual ${core.length}`);
  check('Full Atlas icon catalog has 1778 names', icons.length === 1778, `actual ${icons.length}`);
  check(
    'Full Lucide canonical catalog has 1776 names',
    new Set(authoringEntries.map((entry) => entry.canonicalName)).size === 1776,
  );
  check('Icon names are unique', new Set(names).size === names.length, `actual ${names.length}`);
  check('Runtime and authoring icon name order match', JSON.stringify(names) === JSON.stringify(authoringNames));
  check('Runtime and catalog-extension icon names match', JSON.stringify(names) === JSON.stringify(catalogNames));
  check(
    'Runtime and authoring share catalog version and manifestHash',
    iconRuntime.iconCatalogVersion === iconAuthoring.iconCatalogVersion
      && iconRuntime.manifestHash === iconAuthoring.manifestHash
      && iconRuntime.manifestHash === cat?.icons?.manifestHash,
  );
  const identity = {
    iconCatalogVersion: iconRuntime.iconCatalogVersion,
    lucide: iconRuntime.lucide,
    icons: iconRuntime.icons,
  };
  check(
    'Icon manifest hash is reproducible',
    iconRuntime.manifestHash === sha256(JSON.stringify(stableValue(identity))),
  );
  check(
    'All Web icons have fixed asset checksums',
    icons.every((icon) => icon.rendererSupport?.web === true && /^[a-f0-9]{64}$/.test(icon.assetSha256)),
  );
  check(
    'Renderer coverage counts are explicitly declared',
    iconRuntime.rendererCoverage?.web === icons.length
      && iconRuntime.rendererCoverage?.compose === 0
      && iconRuntime.rendererCoverage?.swiftui === 0,
  );
  check(
    'Offline vector config pins MiniLM, mean pooling, and 384 dimensions',
    iconAuthoring.vector?.status === 'available'
      && iconAuthoring.vector?.provider === 'fastembed-local'
      && iconAuthoring.vector?.model === 'sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2'
      && iconAuthoring.vector?.pooling === 'mean'
      && iconAuthoring.vector?.dimensions === 384
      && iconAuthoring.vector?.rowCount === icons.length,
  );
  check(
    'All icons have complete search documents and governance metadata',
    authoringEntries.every((entry) => (
      entry.meaning?.en
      && entry.keywords?.en?.length
      && entry.categories?.length
      && entry.usageRoles?.length
      && entry.description
      && entry.searchText
      && ['authoring', 'component'].includes(entry.selectionOwner)
      && entry.candidateEligible === (entry.selectionOwner === 'authoring')
      && entry.deprecated === false
    )),
  );
  const vectorsPath = path.join(OUT_DIR, iconAuthoring.vector?.vectorsFile ?? '');
  check('Offline icon vector matrix exists', fs.existsSync(vectorsPath));
  if (fs.existsSync(vectorsPath)) {
    const vectors = fs.readFileSync(vectorsPath);
    check(
      'Semantic manifest matches catalog and vector assets',
      iconSemantic.schemaVersion === 'icon-semantic-index-v0'
        && iconSemantic.iconCatalogVersion === iconRuntime.iconCatalogVersion
        && iconSemantic.manifestHash === iconRuntime.manifestHash
        && iconSemantic.documentsSha256 === iconAuthoring.vector?.documentsSha256
        && iconSemantic.rowCount === icons.length
        && iconSemantic.dimensions === 384
        && iconSemantic.vectors?.file === iconAuthoring.vector?.vectorsFile
        && iconSemantic.vectors?.bytes === vectors.byteLength
        && iconSemantic.vectors?.sha256 === sha256(vectors),
    );
  }
}

// ---------------------------------------------------------- style-tokens-v0

const tok = readJson('style-tokens.json', FOUNDATION_OUT_DIR);
if (tok) {
  check('Top-level source is ui-foundation/surface/contracts/catalog', tok.source === 'ui-foundation/surface/contracts/catalog', String(tok.source));
  check('Top-level generatedAt is a valid timestamp', typeof tok.generatedAt === 'string' && !Number.isNaN(Date.parse(tok.generatedAt)), String(tok.generatedAt));
  check('Top-level schemaVersion matches', tok.schemaVersion === 'style-tokens-v0', String(tok.schemaVersion));

  const packs = tok.packs ?? {};
  const names = Object.keys(packs);
  const missing = REQUIRED_PACKS.filter((p) => !names.includes(p));
  check('All 5 canonical packs present (neutral/editorial/minimal/system/m3)', missing.length === 0, missing.length ? `missing ${missing.join(', ')}` : `actual ${names.join(', ')}`);
  check('No extra canonical packs', names.length === REQUIRED_PACKS.length, `actual ${names.length}`);

  for (const name of REQUIRED_PACKS) {
    const p = packs[name];
    if (!p) continue;
    const modes = p.modes ?? {};
    const missingMode = REQUIRED_MODES.filter((m) => !modes[m] || !Object.keys(modes[m]).length);
    check(`Pack ${name} has both light and dark modes`, missingMode.length === 0, missingMode.join(', '));
    for (const m of REQUIRED_MODES) {
      const t = modes[m];
      if (!t) continue;
      const empty = Object.entries(t).filter(([, v]) => typeof v !== 'string' || !v.trim());
      check(`Pack ${name}/${m} has no empty token values`, empty.length === 0, empty.slice(0, 3).map(([k]) => k).join(', '));
    }
  }

  // Light and dark must differ; otherwise the dark override block was not parsed.
  for (const name of REQUIRED_PACKS) {
    const p = packs[name];
    if (!p?.modes?.light || !p?.modes?.dark) continue;
    const diff = Object.keys(p.modes.light).filter((k) => p.modes.light[k] !== p.modes.dark[k]);
    check(`Pack ${name} dark mode overrides light mode`, diff.length > 0, `${diff.length} differing tokens`);
  }

  // Every pack must supply the core semantic slots required by the renderer contract.
  const CORE = ['bg', 'surface', 'ink', 'accent', 'hairline', 'radius-card'];
  for (const name of REQUIRED_PACKS) {
    const light = packs[name]?.modes?.light ?? {};
    const lack = CORE.filter((k) => !(k in light));
    check(`Pack ${name} covers core semantic tokens`, lack.length === 0, lack.join(', '));
  }

  const roleSpacing = tok.semanticRoles?.spacing;
  check('semanticRoles structure exists', Array.isArray(roleSpacing), 'semanticRoles.spacing must be an array (may be empty)');
}

// ------------------------------------------------------------------- report

const passed = checks.filter((c) => c.ok).length;
for (const c of checks) {
  console.log(`  ${c.ok ? 'PASS' : 'FAIL'}  ${c.label}${c.detail ? `  [${c.detail}]` : ''}`);
}
console.log('='.repeat(60));
console.log(`verify-catalog-gen: ${passed}/${checks.length} checks passed, ${failures.length} failed`);

if (failures.length) {
  console.error('\nFAILURES:');
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
