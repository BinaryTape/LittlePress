#!/usr/bin/env node
/**
 * Export business-owned Atlas knowledge and controlled icon-search metadata.
 * Source records and examples are separate; Lab serves its own data through HTTP.
 * Runtime contracts never depend on browser-global source scripts or CSS parsing.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ICON_CATALOG_ENTRIES,
  ICON_SOURCE_PROVENANCE,
} from '../icons/policy.mjs';
import { loadBusinessSources } from './source-catalog.mjs';

const TOOLS_DIR = path.dirname(fileURLToPath(import.meta.url));
const CATALOG_DIR = path.resolve(TOOLS_DIR, '..');
const REPO_ROOT = path.resolve(CATALOG_DIR, '..', '..');
const OUT_DIR = path.join(CATALOG_DIR, 'generated');
const FOUNDATION_GENERATED_DIR = path.join(REPO_ROOT, 'ui-foundation/surface/contracts/catalog/generated');
const DEFINITIONS_FILE = path.join(FOUNDATION_GENERATED_DIR, 'component-definitions.json');
const ICON_MANIFEST_FILE = path.join(FOUNDATION_GENERATED_DIR, 'icon-runtime-manifest.json');
const ICON_ASSETS_FILE = path.join(FOUNDATION_GENERATED_DIR, 'icon-assets.json');

const ICON_VECTOR_IDENTITY = Object.freeze({
  status: 'available',
  provider: 'fastembed-local',
  model: 'sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2',
  artifactRepo: 'Qdrant/paraphrase-multilingual-MiniLM-L12-v2-onnx-Q',
  revision: 'faf4aa4225822f3bc6376869cb1164e8e3feedd0',
  artifactTreeSha256: 'ada910bfaa9d4fb3456c466b6a29b998fc7124473e3a999138a52243df2f7d6a',
  license: 'Apache-2.0',
  dimensions: 384,
  dtype: 'float32',
  pooling: 'mean',
  requiredFiles: Object.freeze([
    Object.freeze({ path: 'config.json', bytes: 673, sha256: 'c8ec081fdad2df991bf5abbf18418fec7a5cdaa421f60ffb060a30040b8c376f' }),
    Object.freeze({ path: 'model_optimized.onnx', bytes: 235052644, sha256: '634d0f66c29dc934c8fa72b8a4fe91dd4d420a22f1d82a241058d4316e659a99' }),
    Object.freeze({ path: 'ort_config.json', bytes: 1272, sha256: '99881c45e073696289224931dd48694398bc6bcd1fe7cb7018bca1e0cc00e1fc' }),
    Object.freeze({ path: 'special_tokens_map.json', bytes: 964, sha256: '8c785abebea9ae3257b61681b4e6fd8365ceafde980c21970d001e834cf10835' }),
    Object.freeze({ path: 'tokenizer.json', bytes: 17083009, sha256: 'fa685fc160bbdbab64058d4fc91b60e62d207e8dc60b9af5c002c5ab946ded00' }),
    Object.freeze({ path: 'tokenizer_config.json', bytes: 1416, sha256: '0666eebf692422757e1dddf3c9fb1ded73ba3dc726c5828671fc89e45bf3609f' }),
    Object.freeze({ path: 'unigram.json', bytes: 14763260, sha256: 'da145b5e7700ae40f16691ec32a0b1fdc1ee3298db22a31ea55f57a966c4a65d' }),
  ]),
  manifestFile: 'icon-semantic-index.json',
  vectorsFile: 'icon-semantic-vectors.npy',
});

// ---------- Load data ----------

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** Load Atlas knowledge plus the Foundation-owned public definitions and icon assets. */
function loadAtlasData() {
  const definitions = readJson(DEFINITIONS_FILE);
  const iconManifest = readJson(ICON_MANIFEST_FILE);
  const iconAssets = readJson(ICON_ASSETS_FILE);
  const markup = new Map(iconAssets.icons.map((entry) => [entry.name, entry.markup]));
  const lpIcon = (name, options = {}) => {
    const source = markup.get(name);
    if (!source) return '';
    const size = Number(options.size || 16);
    return source.replace('width="16" height="16"', `width="${size}" height="${size}"`);
  };
  const w = { ...loadBusinessSources(CATALOG_DIR, lpIcon), LP_PUBLIC_DEFINITIONS: definitions };
  for (const key of ['LP_DATA', 'LP_CLUSTERS']) {
    if (!w[key]) throw new Error(`Atlas business sources did not define ${key}; source data shape changed`);
  }
  if (!Array.isArray(definitions.components) || !Array.isArray(iconManifest.icons)) {
    throw new Error('Foundation public catalog exports are missing or malformed');
  }
  if (definitions.icons?.manifestHash !== iconManifest.manifestHash
    || iconAssets.manifestHash !== iconManifest.manifestHash) {
    throw new Error('Foundation icon exports do not share one manifest hash');
  }
  return { w, iconManifest };
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value).sort().map((key) => [key, stableValue(value[key])]),
    );
  }
  return value;
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function buildIconAuthoringIndex(generatedAt, runtimeManifest) {
  const entries = ICON_CATALOG_ENTRIES.map((entry) => ({
    name: entry.name,
    canonicalName: entry.canonicalName,
    core: entry.core,
    aliases: [...entry.aliases],
    keywords: { en: [...entry.keywords.en], 'zh-CN': [...entry.keywords['zh-CN']] },
    categories: [...entry.categories],
    usageRoles: [...entry.usageRoles],
    meaning: { en: entry.meaning.en, 'zh-CN': entry.meaning['zh-CN'] },
    description: entry.description,
    searchText: entry.searchText,
    deprecated: entry.deprecated,
    synonymGroup: entry.synonymGroup,
    variantFamily: entry.variantFamily,
    variantFamilyLimit: entry.variantFamilyLimit,
    selectionOwner: entry.selectionOwner,
    candidateEligible: entry.candidateEligible,
  }));
  const runtimeNames = runtimeManifest.icons.map((entry) => entry.name);
  if (JSON.stringify(entries.map((entry) => entry.name)) !== JSON.stringify(runtimeNames)) {
    throw new Error('Atlas icon-search metadata does not match the Foundation runtime icon list');
  }
  const documentIdentity = entries.map((entry) => ({
    name: entry.name,
    searchText: entry.searchText,
  }));
  return {
    schemaVersion: 'icon-authoring-index-v0',
    source: 'atlas/catalog/icons/policy.mjs',
    generator: 'atlas/catalog/tools/export-catalog.mjs',
    generatedAt,
    iconCatalogVersion: runtimeManifest.iconCatalogVersion,
    manifestHash: runtimeManifest.manifestHash,
    lucide: runtimeManifest.lucide,
    metadataProvenance: ICON_SOURCE_PROVENANCE,
    vector: {
      ...ICON_VECTOR_IDENTITY,
      rowCount: entries.length,
      documentsSha256: sha256(JSON.stringify(stableValue(documentIdentity))),
    },
    entries,
  };
}

/**
 * Each browse destination's components, by A2UI wire name, in catalog order. The Lab
 * shows these as "available in"; a generator's own tests compare them with what it can
 * really emit (Report: generation-core tests/test_report_atlas_components.py). All is
 * every component and is left out.
 */
function buildBrowseScopes(w, components) {
  return Object.fromEntries(w.LP_NAVIGATION.destinations
    .filter((destination) => destination.id !== 'all')
    .map((destination) => {
      const listed = new Set(destination.componentRefs);
      return [destination.id, components.filter((c) => listed.has(c.atlasId)).map((c) => c.a2uiComponent)];
    }));
}

function buildCatalogExtension(w, generatedAt, iconManifest) {
  const publicCatalog = w.LP_PUBLIC_DEFINITIONS.catalog;
  const roleVocabulary = w.LP_PUBLIC_DEFINITIONS.roleVocabulary;
  if (!publicCatalog || !Array.isArray(roleVocabulary)) {
    throw new Error('Foundation public definitions are missing catalog metadata');
  }
  const clusterOrder = w.LP_CLUSTERS.map((c) => c.key);
  const publicById = new Map(w.LP_PUBLIC_DEFINITIONS.components.map((entry) => [entry.atlasId, entry]));

  const components = [];
  for (const key of clusterOrder) {
    for (const knowledge of w.LP_DATA[key] ?? []) {
      const definition = publicById.get(knowledge.id);
      if (!definition) throw new Error(`Atlas knowledge ${knowledge.id} has no Foundation definition`);
      components.push({
        id: definition.id,
        a2uiComponent: definition.a2uiComponent,
        atlasId: definition.atlasId,
        family: definition.family,
        variant: definition.variant,
        variantSource: definition.variantSource,
        name: definition.name,
        nameCn: definition.nameCn,
        role: definition.role,
        roleKey: definition.roleKey,
        layer: definition.layer,
        cluster: definition.cluster,
        archetype: definition.archetype,
        // Renderers that draw this component instead of a placeholder; each renderer's
        // contract test compares its registry with this list.
        platforms: [...definition.platforms],
        ...(definition.deprecated ? { deprecated: true } : {}),
        bindings: knowledge.bindings ?? null,
        events: [...definition.events],
        scrollability: definition.scrollability ?? null,
        printSize: definition.printSize ?? null,
        demoCount: (knowledge.demos ?? []).length,
        ...(definition.contract ? { contract: definition.contract } : {}),
      });
    }
  }
  if (components.length !== publicById.size) {
    throw new Error(`Atlas has ${components.length} knowledge records for ${publicById.size} Foundation definitions`);
  }

  // Family index: gather variants by family.
  const familyMap = new Map();
  for (const c of components) {
    if (!familyMap.has(c.family)) {
      familyMap.set(c.family, {
        id: c.family,
        layer: c.layer,
        clusters: [],
        roles: [],
        variants: [],
      });
    }
    const f = familyMap.get(c.family);
    if (!f.clusters.includes(c.cluster)) f.clusters.push(c.cluster);
    if (c.role && !f.roles.includes(c.role)) f.roles.push(c.role);
    f.variants.push({ id: c.id, atlasId: c.atlasId, variant: c.variant, role: c.role });
  }
  const families = [...familyMap.values()];

  const byRole = {};
  for (const c of components) byRole[c.role ?? 'unknown'] = (byRole[c.role ?? 'unknown'] ?? 0) + 1;
  const byCluster = {};
  for (const c of components) byCluster[c.cluster] = (byCluster[c.cluster] ?? 0) + 1;

  return {
    schemaVersion: 'catalog-extension-v0',
    stability: 'draft — shape may evolve before freezing',
    source: 'atlas/catalog',
    sourceFiles: w.LP_SOURCE_FILES,
    generator: 'atlas/catalog/tools/export-catalog.mjs',
    generatedAt,
    catalog: structuredClone(publicCatalog),
    stats: {
      componentCount: components.length,
      familyCount: families.length,
      clusterCount: w.LP_CLUSTERS.length,
      metaCount: components.filter((c) => c.layer === 'meta').length,
      semanticCount: components.filter((c) => c.layer === 'semantic').length,
      byRole,
      byCluster,
    },
    browseScopes: buildBrowseScopes(w, components),
    roleVocabulary: structuredClone(roleVocabulary),
    icons: {
      source: 'ui-foundation/surface/contracts/catalog/generated/icon-assets.json',
      iconCatalogVersion: iconManifest.iconCatalogVersion,
      lucideVersion: iconManifest.lucide.version,
      manifestHash: iconManifest.manifestHash,
      coreNames: iconManifest.icons
        .filter((entry) => entry.core === true)
        .map((entry) => entry.name),
      names: iconManifest.icons.map((entry) => entry.name),
    },
    clusters: w.LP_CLUSTERS.map((c) => ({
      key: c.key,
      short: c.short,
      label: { ...c.label },
      description: c.catname,
      blurb: c.blurb,
      componentCount: (w.LP_DATA[c.key] ?? []).length,
    })),
    families,
    components,
    gaps: [
      '30/60 components omit an explicit family field in Atlas data (all meta atoms plus 10 explore/recipe semantic components); the exporter falls back to family=name / variant=Default.',
      'bindings in Atlas are natural-language strings rather than structured schemas.',
    ],
  };
}

// --------------------------------------------------------------- style tokens

// ------------------------------------------------------------------------ main

function main() {
  const existingCatalog = path.join(OUT_DIR, 'catalog-extension.json');
  const catalogGeneratedAt = fs.existsSync(existingCatalog)
    ? readJson(existingCatalog).generatedAt
    : new Date().toISOString();
  const existingIconAuthoring = path.join(OUT_DIR, 'icon-authoring-index.json');
  const iconGeneratedAt = fs.existsSync(existingIconAuthoring)
    ? readJson(existingIconAuthoring).generatedAt
    : catalogGeneratedAt;
  const { w, iconManifest } = loadAtlasData();

  const iconAuthoringIndex = buildIconAuthoringIndex(iconGeneratedAt, iconManifest);
  const catalogExtension = buildCatalogExtension(w, catalogGeneratedAt, iconManifest);

  if (process.argv.includes('--check')) {
    const check = (file, expected) => {
      const full = path.join(OUT_DIR, file);
      const actual = JSON.parse(fs.readFileSync(full, 'utf8'));
      delete actual.generatedAt;
      const comparable = structuredClone(expected);
      delete comparable.generatedAt;
      if (JSON.stringify(actual) !== JSON.stringify(comparable)) {
        throw new Error(`${path.relative(REPO_ROOT, full)} is stale; run ./atlas/scripts/export-catalog.sh`);
      }
    };
    check('catalog-extension.json', catalogExtension);
    check('icon-authoring-index.json', iconAuthoringIndex);
    console.log('[export-catalog] checked: Atlas knowledge matches its generated artifacts');
    return;
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const write = (file, data) => {
    const full = path.join(OUT_DIR, file);
    fs.writeFileSync(full, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    return full;
  };

  const a = write('catalog-extension.json', catalogExtension);
  const b = write('icon-authoring-index.json', iconAuthoringIndex);

  const rel = (p) => path.relative(REPO_ROOT, p);
  console.log('[export-catalog] source: atlas/catalog (demo HTML excluded)');
  console.log(
    `[export-catalog] ${rel(a)}: ${catalogExtension.stats.componentCount} components / ` +
    `${catalogExtension.stats.familyCount} families / ${catalogExtension.stats.clusterCount} clusters`,
  );
  console.log(
    `[export-catalog] ${rel(b)}: ${iconAuthoringIndex.entries.length} searchable icons / ` +
      `runtime hash ${iconManifest.manifestHash.slice(0, 12)}`,
  );
}

main();
