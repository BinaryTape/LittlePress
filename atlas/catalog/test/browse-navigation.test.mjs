import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import {
  availability,
  browseTitle,
  canonicalBrowseHash,
  detailBrowseContext,
  filterDestinations,
  groupRecords,
  navigationLabel,
  normalizeFilterIds,
  normalizeGroupMode,
  parseCanonicalBrowseHash,
  recordsForFilters,
  resolveBrowseRoute,
} from '../lab/browse-navigation.ts';

const navigation = {
  groups: [
    { id: 'flow', label: { en: 'Flow Layout', zh: '流式布局' } },
  ],
  destinations: [
    { id: 'all', label: { en: 'All', zh: '全部' }, group: null },
    { id: 'chat-widget', label: { en: 'Chat Widget', zh: '对话组件' }, group: 'flow', componentRefs: ['M1', 'M22', 'S14'] },
    { id: 'report', label: { en: 'Report', zh: '报告' }, group: 'flow', componentRefs: ['M1', 'S14', 'S19'] },
    { id: 'brief', label: { en: 'Brief', zh: '简报' }, group: 'flow', componentRefs: ['M1', 'S19'] },
  ],
  componentTypes: [
    { id: 'controls', label: { en: 'Controls', zh: '控件' } },
    { id: 'layout', label: { en: 'Layout', zh: '布局' } },
    { id: 'content', label: { en: 'Content', zh: '内容' } },
  ],
};
const clusters = [
  { key: 'meta', label: { en: 'Foundation', zh: '基础组件' } },
  { key: 'a', label: { en: 'Editorial', zh: '编辑长文' } },
  { key: 'b', label: { en: 'Data & charts', zh: '数据图表' } },
];
const records = [
  { id: 'M1', cluster: 'meta', componentType: 'content' },
  { id: 'M22', cluster: 'meta', componentType: 'controls' },
  { id: 'S14', cluster: 'b', componentType: 'content' },
  { id: 'S19', cluster: 'b', componentType: 'layout' },
];

const registeredNavigation = JSON.parse(fs.readFileSync(new URL('../navigation.json', import.meta.url)));

test('registered navigation keeps the requested labels and order', () => {
  assert.deepEqual(registeredNavigation.groups.map(group => group.label.en), ['Flow Layout']);
  // Summarize Screen was removed on 2026-09-30: it had no definition, code or requirement.
  assert.deepEqual(registeredNavigation.destinations.map(destination => destination.label.en), [
    'All', 'Chat Widget', 'LP-MDX', 'Report',
  ]);
  // Component types follow OpenAI ChatKit's widget categories, plus Blocks for whole
  // blocks ChatKit has no counterpart for.
  assert.deepEqual(registeredNavigation.componentTypes.map(type => [type.id, type.label.en, type.label.zh]), [
    ['controls', 'Controls', '控件'], ['layout', 'Layout', '布局'], ['typography', 'Typography', '文字'],
    ['content', 'Content', '内容'], ['blocks', 'Blocks', '组合块'],
  ]);
  // The Lab lists components only since 2026-09-19; there is no content-type dimension left.
  assert.equal('contentTypes' in registeredNavigation, false);
});

test('every destination except All is a filter, in navigation order', () => {
  assert.deepEqual(filterDestinations(navigation).map(item => item.id), ['chat-widget', 'report', 'brief']);
  assert.deepEqual(normalizeFilterIds(['brief', 'all', 'missing', 'chat-widget', 'brief'], navigation), ['chat-widget', 'brief']);
});

test('filters join with + in the hash, and no filter is all', () => {
  assert.equal(canonicalBrowseHash([]), '#/browse/all/components');
  assert.equal(canonicalBrowseHash(['chat-widget']), '#/browse/chat-widget/components');
  assert.equal(canonicalBrowseHash(['chat-widget', 'report']), '#/browse/chat-widget+report/components');
  assert.deepEqual(parseCanonicalBrowseHash('#/browse/chat-widget+report/components'), {
    filterIds: ['chat-widget', 'report'], contentTypeId: 'components',
  });
  assert.deepEqual(resolveBrowseRoute('#/browse/chat-widget+report/components', navigation), {
    filterIds: ['chat-widget', 'report'], fallback: false,
  });
  // The same filters in another order are the same page.
  assert.deepEqual(resolveBrowseRoute('#/browse/report+chat-widget/components', navigation).filterIds, ['chat-widget', 'report']);
  assert.deepEqual(resolveBrowseRoute('#/browse/all/components', navigation), { filterIds: [], fallback: false });
});

test('single-destination and legacy links keep working', () => {
  assert.deepEqual(resolveBrowseRoute('#/browse/report/components', navigation), { filterIds: ['report'], fallback: false });
  assert.deepEqual(resolveBrowseRoute('#/browse/chat-widget/components', navigation), { filterIds: ['chat-widget'], fallback: false });
  assert.deepEqual(resolveBrowseRoute('#/widget', navigation), { filterIds: ['chat-widget'], fallback: true });
  assert.deepEqual(resolveBrowseRoute('#/widget/extensions', navigation), { filterIds: ['chat-widget'], fallback: true });
});

test('unknown ids are dropped, and a link left with none lands on All', () => {
  assert.deepEqual(resolveBrowseRoute('#/browse/missing+report/components', navigation), { filterIds: ['report'], fallback: true });
  assert.deepEqual(resolveBrowseRoute('#/browse/all+report/components', navigation), { filterIds: ['report'], fallback: false });
});

test('links to removed pages land on a component list', () => {
  assert.deepEqual(resolveBrowseRoute('#/browse/chat-widget/samples', navigation), {
    filterIds: ['chat-widget'], fallback: true,
  });
  for (const hash of [
    '#/browse/retired/layouts', '#/browse/missing/components', '#/samples', '#/layouts',
    '#/sample/finance', '#/l/MAG-01', '#/long-form/report', '#/anything',
  ]) {
    assert.deepEqual(resolveBrowseRoute(hash, navigation), { filterIds: [], fallback: true }, hash);
  }
});

test('component details and tokens are not browse pages', () => {
  for (const hash of ['#/c/S14', '#/tokens', '#/design-tokens', '', 'browse']) {
    assert.equal(resolveBrowseRoute(hash, navigation), null, hash);
  }
  assert.equal(resolveBrowseRoute('#/widget', { destinations: [] }), null);
});

test('malformed canonical hashes fall back instead of throwing', () => {
  assert.equal(parseCanonicalBrowseHash('#/browse/%/components'), null);
  assert.equal(parseCanonicalBrowseHash('#/browse/all/%E0%A4%A'), null);
  assert.equal(parseCanonicalBrowseHash('#/browse/report+%/components'), null);
  assert.deepEqual(resolveBrowseRoute('#/browse/%/components', navigation), { filterIds: [], fallback: true });
  assert.deepEqual(resolveBrowseRoute('#/browse/all/%E0%A4%A', navigation), { filterIds: [], fallback: true });
});

test('several filters keep only the components every one of them lists', () => {
  const ids = filterIds => recordsForFilters(records, navigation, filterIds).map(item => item.id);
  assert.deepEqual(ids([]), ['M1', 'M22', 'S14', 'S19']);
  assert.deepEqual(ids(['chat-widget']), ['M1', 'M22', 'S14']);
  assert.deepEqual(ids(['chat-widget', 'report']), ['M1', 'S14']);
  assert.deepEqual(ids(['chat-widget', 'report', 'brief']), ['M1']);
  assert.deepEqual(ids(['missing']), []);
});

test('availability lists every filter destination, available or not', () => {
  assert.deepEqual(availability({ id: 'M22' }, navigation).map(item => [item.destination.id, item.available]), [
    ['chat-widget', true], ['report', false], ['brief', false],
  ]);
});

test('the page title names the checked destinations', () => {
  assert.equal(browseTitle(navigation, [], 'zh'), '全部');
  assert.equal(browseTitle(navigation, [], 'en'), 'All');
  assert.equal(browseTitle(navigation, ['report'], 'zh'), '报告');
  assert.equal(browseTitle(navigation, ['chat-widget', 'report'], 'zh'), '对话组件和报告都能用');
  assert.equal(browseTitle(navigation, ['chat-widget', 'report'], 'en'), 'In both Chat Widget and Report');
  assert.equal(browseTitle(navigation, ['chat-widget', 'report', 'brief'], 'zh'), '对话组件、报告和简报都能用');
  assert.equal(browseTitle(navigation, ['chat-widget', 'report', 'brief'], 'en'), 'In all of Chat Widget, Report and Brief');
});

test('grouping by type follows the type vocabulary and hides empty groups', () => {
  const groups = groupRecords(records, 'type', { componentTypes: navigation.componentTypes, clusters });
  assert.deepEqual(groups.map(group => [group.key, group.records.map(item => item.id)]), [
    ['controls', ['M22']], ['layout', ['S19']], ['content', ['M1', 'S14']],
  ]);
  const onlyContent = groupRecords(records.filter(item => item.componentType === 'content'), 'type', { componentTypes: navigation.componentTypes, clusters });
  assert.deepEqual(onlyContent.map(group => group.key), ['content']);
});

test('grouping by scenario follows the cluster order', () => {
  const groups = groupRecords(records, 'scenario', { componentTypes: navigation.componentTypes, clusters });
  assert.deepEqual(groups.map(group => [group.key, group.records.map(item => item.id)]), [
    ['meta', ['M1', 'M22']], ['b', ['S14', 'S19']],
  ]);
  assert.equal(groups[1].label.en, 'Data & charts');
});

test('an unknown or missing group mode is by type', () => {
  assert.equal(normalizeGroupMode('scenario'), 'scenario');
  assert.equal(normalizeGroupMode(null), 'type');
  assert.equal(normalizeGroupMode('cluster'), 'type');
});

test('localized labels fall back without exposing object text', () => {
  assert.equal(navigationLabel({ en: 'Report', zh: '报告' }, 'zh'), '报告');
  assert.equal(navigationLabel({ en: 'Report' }, 'zh'), 'Report');
});

test('detail navigation keeps the last filters and falls back to All after refresh', () => {
  assert.deepEqual(detailBrowseContext({ filterIds: ['chat-widget', 'report'] }, navigation), {
    filterIds: ['chat-widget', 'report'], href: '#/browse/chat-widget+report/components',
  });
  assert.deepEqual(detailBrowseContext(null, navigation), {
    filterIds: [], href: '#/browse/all/components',
  });
  assert.deepEqual(detailBrowseContext({ filterIds: ['missing'] }, navigation), {
    filterIds: [], href: '#/browse/all/components',
  });
});
