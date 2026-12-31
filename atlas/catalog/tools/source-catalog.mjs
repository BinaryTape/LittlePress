/** Load business-owned JSON and local example files; never evaluate source data as JavaScript. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
export const catalogRoot = fileURLToPath(new URL('../', import.meta.url));
const FOUNDATION_DEFINITIONS = fileURLToPath(new URL(
  '../../../ui-foundation/surface/contracts/catalog/generated/component-definitions.json',
  import.meta.url,
));
const PUBLIC_FIELDS = new Set([
  'family', 'role', 'name', 'cn', 'type', 'cluster', 'archetype', 'platforms',
  'deprecated', 'events', 'scrollability', 'printSize', 'contract',
]);

function sourcePath(root, relative) {
  if (typeof relative !== 'string' || path.isAbsolute(relative) || relative.split('/').includes('..')) {
    throw new Error(`Invalid Atlas source path: ${relative}`);
  }
  const full = path.resolve(root, relative);
  if (!fs.realpathSync(full).startsWith(fs.realpathSync(root) + path.sep)) {
    throw new Error(`Atlas source escapes its owner: ${relative}`);
  }
  return full;
}
function read(root, relative) { return JSON.parse(fs.readFileSync(sourcePath(root, relative), 'utf8')); }

/** Resolve explicit owner manifests; listing order must never encode a business relationship. */
export function loadSourceManifest(root = catalogRoot) {
  const manifest = read(root, 'sources.json');
  if (manifest.schemaVersion !== 'atlas-business-sources-v3') throw new Error('Unsupported Atlas source version.');
  if ('components' in manifest) throw new Error('Business records belong in owner manifests.');
  if (!Array.isArray(manifest.manifests) || !manifest.manifests.length) throw new Error('Missing owner manifests.');
  const files = new Set();
  const sourceManifests = new Set();
  const result = { ...manifest, components: [] };
  for (const entry of manifest.manifests) {
    if (sourceManifests.has(entry)) throw new Error(`Duplicate owner manifest: ${entry}`);
    sourceManifests.add(entry);
    const owner = read(root, entry);
    // Samples and layouts left the Lab on 2026-09-19; owner manifests register components only.
    if (owner.schemaVersion !== 'atlas-owner-sources-v2') throw new Error(`Unsupported owner manifest: ${entry}`);
    const directory = path.posix.dirname(entry);
    if (!Array.isArray(owner.components)) throw new Error(`Missing components in ${entry}`);
    for (const relative of owner.components) {
      if (typeof relative !== 'string' || relative.includes('\\') || path.isAbsolute(relative) || relative.split('/').some(p => !p || p === '.' || p === '..')) {
        throw new Error(`Invalid owner source path: ${relative}`);
      }
      const file = path.posix.join(directory, relative);
      const absolute = sourcePath(root, file);
      if (!fs.realpathSync(absolute).startsWith(fs.realpathSync(path.join(root, directory)) + path.sep)) throw new Error(`Source escapes owner: ${file}`);
      if (files.has(file)) throw new Error(`Duplicate source file: ${file}`);
      files.add(file);
      result.components.push(file);
    }
  }
  const browse = read(root, manifest.browseNavigation);
  const browseSourceFiles = [manifest.browseNavigation, ...browse.destinations.map(item => item.source).filter(Boolean)];
  return { ...result, sourceManifests: [...sourceManifests], browseSourceFiles };
}

/** Browse scopes reference components; they do not own or redefine component contracts. */
function loadBrowseNavigation(root, manifest, records) {
  const navigation = read(root, manifest.browseNavigation);
  if (navigation.schemaVersion !== 'atlas-navigation-scopes-v2') throw new Error('Invalid browse navigation version.');
  const uniqueIds = (items, context) => {
    if (!Array.isArray(items) || items.some(item => !/^[a-z][a-z0-9-]*$/.test(item.id))
      || new Set(items.map(item => item.id)).size !== items.length) throw new Error(`Invalid ${context} identities.`);
  };
  uniqueIds(navigation.groups, 'navigation group');
  uniqueIds(navigation.destinations, 'destination');
  // The component-type vocabulary, in display order; each component names one of these.
  uniqueIds(navigation.componentTypes, 'component type');
  for (const item of [...navigation.groups, ...navigation.destinations, ...navigation.componentTypes]) {
    if (!item.label?.en || !item.label?.zh) throw new Error(`Missing browse label: ${item.id}`);
  }
  const typeIds = new Set(navigation.componentTypes.map(item => item.id));
  for (const record of records) {
    if (!record.componentType) throw new Error(`Missing componentType: ${record.id}`);
    if (!typeIds.has(record.componentType)) throw new Error(`Unknown componentType ${record.componentType}: ${record.id}`);
  }
  const componentIds = new Set(records.map(item => item.id));
  const all = navigation.destinations.filter(item => item.id === 'all');
  if (all.length !== 1 || all[0].group !== null || all[0].source) throw new Error('Navigation requires one computed All scope.');
  const destinations = navigation.destinations.map(({source, ...destination}) => {
    if (destination.id !== 'all' && !navigation.groups.some(group => group.id === destination.group)) throw new Error(`Unknown destination group: ${destination.id}`);
    const scope = source ? read(root, source) : { componentRefs: [...componentIds] };
    if (source && scope.schemaVersion !== 'atlas-browse-scope-v2') throw new Error(`Invalid scope version: ${source}`);
    const refs = scope.componentRefs;
    if (!Array.isArray(refs) || new Set(refs).size !== refs.length || refs.some(id => !componentIds.has(id))) throw new Error('Invalid browse componentRefs.');
    return {...destination, componentRefs: refs};
  });
  return {groups: navigation.groups, destinations, componentTypes: navigation.componentTypes};
}

export function loadBusinessSources(root = catalogRoot, iconRenderer = null, { exampleMode = 'all', componentId } = {}) {
  if (!['none', 'preview', 'all'].includes(exampleMode)) throw new Error(`Unknown example mode: ${exampleMode}`);
  const manifest = loadSourceManifest(root);
  const exportedDefinitions = JSON.parse(fs.readFileSync(FOUNDATION_DEFINITIONS, 'utf8'));
  const publicById = new Map(exportedDefinitions.components.map((entry) => [entry.atlasId, entry]));
  const ids = new Set();
  const names = new Set();
  const records = manifest.components.map((file) => {
    const knowledge = read(root, file);
    const duplicated = Object.keys(knowledge).filter((field) => PUBLIC_FIELDS.has(field));
    if (duplicated.length) {
      throw new Error(`Atlas knowledge ${knowledge.id} repeats Foundation fields: ${duplicated.join(', ')}`);
    }
    const definition = publicById.get(knowledge.id);
    if (!definition) throw new Error(`Atlas knowledge ${knowledge.id} has no Foundation definition.`);
    const c = {
      ...knowledge,
      id: definition.atlasId,
      ...(definition.variantSource === 'explicit' ? { family: definition.family } : {}),
      role: definition.roleKey,
      name: definition.name,
      cn: definition.nameCn,
      type: definition.layer,
      cluster: definition.cluster,
      archetype: definition.archetype,
      platforms: [...definition.platforms],
      ...(definition.deprecated ? { deprecated: true } : {}),
      events: definition.events.join(' · '),
      ...(definition.scrollability ? { scrollability: definition.scrollability } : {}),
      ...(definition.printSize ? { printSize: definition.printSize } : {}),
      ...(definition.contract ? { contract: definition.contract } : {}),
    };
    const wireName = `${c.family || c.name}_${c.family ? c.name : 'Default'}`;
    if (!c.id || ids.has(c.id) || names.has(wireName)) throw new Error(`Duplicate/missing Atlas identity: ${c.id}`);
    ids.add(c.id); names.add(wireName);
    if (c.role === 'foundation' ? c.contract !== undefined : !c.contract) {
      throw new Error(`Incorrect contract ownership for ${c.id}`);
    }
    const selectedExamples = exampleMode === 'none' || (componentId && componentId !== c.id)
      ? [] : exampleMode === 'preview' ? c.examples.slice(0, 1) : c.examples;
    const demos = selectedExamples.map((example) => {
      const demo = { ...example };
      if (exampleMode === 'preview') {
        demo.htmlFile = demo.previewHtmlFile || demo.htmlFile;
        delete demo.previewHtmlFile;
      }
      for (const field of ['html', 'previewHtml']) {
        const key = `${field}File`;
        if (!(key in demo)) continue;
        let html = fs.readFileSync(sourcePath(root, demo[key]), 'utf8');
        if (iconRenderer) html = html.replace(/<!-- atlas-icon (.*?) -->/g, (_, raw) => {
          const { name, ...options } = JSON.parse(raw);
          return iconRenderer(name, options);
        });
        demo[field] = html; delete demo[key];
      }
      if (typeof demo.html !== 'string') throw new Error(`Missing example HTML for ${c.id}`);
      return demo;
    });
    const { examples, ...entry } = c;
    return { ...entry, demos };
  });
  if (records.length !== publicById.size) {
    throw new Error(`Atlas has ${records.length} knowledge records for ${publicById.size} Foundation definitions.`);
  }
  const data = {};
  for (const c of records) (data[c.cluster] ??= []).push(c);
  const nav = read(root, manifest.navigation);
  const navigation = loadBrowseNavigation(root, manifest, records);
  for (const cluster of nav.clusters) {
    if (!cluster.label?.en || !cluster.label?.zh) throw new Error(`Missing cluster label: ${cluster.key}`);
  }
  const widget = read(root, manifest.widget);
  for (const id of widget.componentRefs) if (!ids.has(id)) throw new Error(`Unknown Widget component ${id}`);
  return {
    LP_NAVIGATION: navigation,
    LP_DATA: data,
    LP_CLUSTERS: nav.clusters,
    LP_WIDGET: widget,
    LP_SOURCE_FILES: manifest.components.map((file) => `atlas/catalog/${file}`),
  };
}
