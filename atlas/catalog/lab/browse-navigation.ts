import { translate, type Language } from './locale.ts';
import type { Cluster, ComponentRecord, ComponentType, Localized, Navigation, NavigationDestination } from './types.ts';

type NavigationLike = Partial<Navigation> | null | undefined;

function asArray<T>(value: T[] | null | undefined): T[] {
  return Array.isArray(value) ? value : [];
}

export function navigationLabel(value: Localized | null | undefined, language: Language = 'zh'): string {
  if (typeof value === 'string') return value;
  return value?.[language] || value?.zh || value?.en || '';
}

export function destinationById(navigation: NavigationLike, id: string): NavigationDestination | null {
  return asArray(navigation?.destinations).find(destination => destination?.id === id) || null;
}

/**
 * The destinations offered as "available in" filters, in navigation order. All is not one
 * of them: checking nothing already means every component.
 */
export function filterDestinations(navigation: NavigationLike): NavigationDestination[] {
  return asArray(navigation?.destinations).filter(destination => destination?.id && destination.id !== 'all');
}

/** Known filter ids only, once each, in navigation order; All and unknown ids are dropped. */
export function normalizeFilterIds(ids: readonly string[] | null | undefined, navigation: NavigationLike): string[] {
  const wanted = new Set(Array.isArray(ids) ? ids : []);
  return filterDestinations(navigation).map(destination => destination.id).filter(id => wanted.has(id));
}

// The Lab lists components only. The `/components` suffix keeps older links and the
// Playground's links valid. Several filters join with `+`; no filter is `all`.
export function canonicalBrowseHash(filterIds: readonly string[] | null | undefined): string {
  const ids = Array.isArray(filterIds) ? filterIds : [];
  const segment = ids.length ? ids.map(encodeURIComponent).join('+') : 'all';
  return `#/browse/${segment}/components`;
}

export function parseCanonicalBrowseHash(hash: string): { filterIds: string[]; contentTypeId: string } | null {
  const match = /^#\/browse\/([^/]+)\/([^/]+)$/.exec(hash);
  if (!match) return null;
  try {
    return {
      filterIds: match[1].split('+').map(decodeURIComponent),
      contentTypeId: decodeURIComponent(match[2]),
    };
  } catch {
    return null;
  }
}

export function detailBrowseContext(
  lastBrowseRoute: { filterIds?: readonly string[] } | null | undefined,
  navigation: NavigationLike,
): { filterIds: string[]; href: string } {
  const filterIds = normalizeFilterIds(lastBrowseRoute?.filterIds, navigation);
  return { filterIds, href: canonicalBrowseHash(filterIds) };
}

const DETAIL_HASH = /^#\/(?:c\/[^/]+|tokens|design-tokens)$/;

// Patterns, page formats, layouts, samples, styles & assets, the Fixed destinations and the
// long-form pages were removed on 2026-09-19. Their links, and any other unknown Lab hash,
// land on a component list instead of a dead end. An id the navigation does not know is
// dropped; when none is left the list is All. Component details and tokens are not browse
// pages.
export function resolveBrowseRoute(hash: unknown, navigation: NavigationLike): { filterIds: string[]; fallback: boolean } | null {
  if (typeof hash !== 'string' || !hash.startsWith('#/') || DETAIL_HASH.test(hash)) return null;
  if (!destinationById(navigation, 'all')) return null;
  const canonical = parseCanonicalBrowseHash(hash);
  let requested: string[] = [];
  if (canonical) requested = canonical.filterIds.filter(id => id !== 'all');
  else if (hash === '#/widget' || hash.startsWith('#/widget/')) requested = ['chat-widget'];
  const filterIds = normalizeFilterIds(requested, navigation);
  const fallback = !(canonical && canonical.contentTypeId === 'components')
    || filterIds.length !== new Set(requested).size;
  return { filterIds, fallback };
}

/** Components every checked destination lists; no filter means every component. */
export function recordsForFilters<T extends Pick<ComponentRecord, 'id'>>(records: readonly T[], navigation: NavigationLike, filterIds: readonly string[]): T[] {
  const scopes = (Array.isArray(filterIds) ? filterIds : []).map(id => destinationById(navigation, id));
  if (scopes.some(scope => !scope)) return [];
  const refs = scopes.map(scope => new Set(asArray(scope?.componentRefs)));
  return (Array.isArray(records) ? records : []).filter(record => refs.every(ids => ids.has(record?.id)));
}

/** Where a component can be used: every filter destination, and whether it lists the component. */
export function availability(record: Pick<ComponentRecord, 'id'> | null | undefined, navigation: NavigationLike): { destination: NavigationDestination; available: boolean }[] {
  return filterDestinations(navigation).map(destination => ({
    destination, available: asArray(destination.componentRefs).includes(record?.id ?? ''),
  }));
}

/** "Report", "In both Chat Widget and Report", or All when nothing is checked. */
export function browseTitle(navigation: NavigationLike, filterIds: readonly string[], language: Language = 'zh'): string {
  const labels = normalizeFilterIds(filterIds, navigation)
    .map(id => navigationLabel(destinationById(navigation, id)?.label, language));
  if (!labels.length) return navigationLabel(destinationById(navigation, 'all')?.label, language);
  if (labels.length === 1) return labels[0];
  const separator = translate(language, 'listSeparator');
  const list = `${labels.slice(0, -1).join(separator)}${translate(language, 'listAnd')}${labels[labels.length - 1]}`;
  return translate(language, labels.length === 2 ? 'availableInBoth' : 'availableInAll', { list });
}

export const GROUP_MODES = ['type', 'scenario'] as const;
export type GroupMode = (typeof GROUP_MODES)[number];

export function normalizeGroupMode(value: unknown): GroupMode {
  return GROUP_MODES.includes(value as GroupMode) ? value as GroupMode : 'type';
}

export type RecordGroup<T> = { key: string; label: Localized; records: T[] };

/**
 * Records split into ordered, labelled groups: by type from each record's
 * `componentType` and the navigation's `componentTypes`, or by scenario from `cluster`
 * and the cluster list. Order inside a group follows `records`; empty groups are left out.
 */
export function groupRecords<T extends Pick<ComponentRecord, 'componentType' | 'cluster'>>(
  records: readonly T[],
  mode: unknown,
  { componentTypes, clusters }: { componentTypes?: readonly ComponentType[]; clusters?: readonly Cluster[] } = {},
): RecordGroup<T>[] {
  const byType = normalizeGroupMode(mode) === 'type';
  const vocabulary = byType
    ? (Array.isArray(componentTypes) ? componentTypes : []).map(item => ({ key: item.id, label: item.label }))
    : (Array.isArray(clusters) ? clusters : []).map(item => ({ key: item.key, label: item.label }));
  const field = byType ? 'componentType' : 'cluster';
  return vocabulary
    .map(group => ({ ...group, records: (Array.isArray(records) ? records : []).filter(record => record?.[field] === group.key) }))
    .filter(group => group.records.length);
}
