import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { catalogRoot, loadBusinessSources, loadSourceManifest } from '../tools/source-catalog.mjs';

function fixture(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-business-source-'));
  const manifest = loadSourceManifest();
  // Copy only declared sources and referenced examples, without caches or assets.
  const files = new Set(['sources.json', ...manifest.sourceManifests, ...manifest.browseSourceFiles, manifest.navigation, manifest.widget, ...manifest.components]);
  for (const name of manifest.components) {
    for (const example of JSON.parse(fs.readFileSync(path.join(catalogRoot, name))).examples) {
      files.add(example.htmlFile); if (example.previewHtmlFile) files.add(example.previewHtmlFile);
    }
  }
  for (const file of files) { const target = path.join(root, file); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.copyFileSync(path.join(catalogRoot, file), target); }
  const edit = (name, update) => { const file = path.join(root, name); const value = JSON.parse(fs.readFileSync(file)); update(value); fs.writeFileSync(file, JSON.stringify(value)); };
  try { run(root, manifest, edit); } finally { fs.rmSync(root, {recursive:true}); }
}

test('business sources cover the current catalog and keep Foundation contracts external', () => {
  const data = loadBusinessSources();
  const components = Object.values(data.LP_DATA).flat();
  assert.equal(components.length,69);
  assert.equal(components.filter(c=>c.contract).length,29);
  // Samples, layouts, page formats, patterns and long-form businesses left the Lab on 2026-09-19.
  assert.deepEqual(Object.keys(data).sort(), ['LP_CLUSTERS', 'LP_DATA', 'LP_NAVIGATION', 'LP_SOURCE_FILES', 'LP_WIDGET']);
  // The Atlas components the Widget line targets; the diverging chart (S18) is not offered.
  // One bar chart (S42) and one line chart (S43) cover one series and several (2026-09-30).
  assert.deepEqual(data.LP_WIDGET.componentRefs, ['S14', 'S19', 'S26', 'S42', 'S43', 'S44', 'S45', 'S46', 'S16', 'S17']);
});
test('the bar and line charts declare the field-name contract and their row limits', () => {
  const components = Object.values(loadBusinessSources().LP_DATA).flat();
  const mapping = ['items','labelField','seriesFields','seriesLabels','unit','title','caption','summary','accessibility'];
  // S42 takes a single row, since it is the only bar chart; S43 still needs two points
  // before a line means anything.
  // Report-standard row counts (2026-09-21): a daily compares nine channels and plots a
  // whole month of days. The series ceiling stays at four, because there are four colours.
  // S42 takes 20 bars since 2026-10-02, for a Flow Report; a Chat Widget card still checks 16.
  for (const [id, minRows, maxRows, extra] of [['S42', 1, 20, ['variant','orientation']], ['S43', 2, 31, []]]) {
    const component = components.find(item => item.id === id);
    assert.ok(component, `${id} must be registered`);
    for (const property of [...mapping, ...extra]) assert.ok(component.contract.properties[property], `${id}.${property}`);
    assert.deepEqual(component.contract.required, ['component', 'items', 'seriesFields']);
    // Field names are dynamic, so dataShapes only pins the row count and that rows are objects.
    assert.deepEqual(component.contract.dataShapes.items, {type:'array', minItems:minRows, maxItems:maxRows, items:{type:'object'}});
    assert.equal(component.contract.dataShapes.seriesFields.maxItems, 4);
    assert.equal(component.contract.dataShapes.seriesLabels.maxItems, 4);
    // The Lab shows at least one series and several side by side (2026-09-30).
    assert.ok(component.demos.length >= 2, `${id} demos`);
  }
  const bar = components.find(item => item.id === 'S42');
  assert.deepEqual(bar.contract.properties.variant.enum, ['grouped', 'stacked']);
  assert.deepEqual(bar.contract.properties.orientation.enum, ['vertical', 'horizontal']);
  // The single-series signal bar (S15) and trend line (S41) were removed on 2026-09-30.
  for (const id of ['S15', 'S41']) assert.equal(components.find(item => item.id === id), undefined);
});
test('every chart that names its series requires seriesFields', () => {
  // JSON object key order is not reliable (RFC 8259, JS integer-like keys, Swift, jsonb),
  // so no renderer may work the series out from the rows (2026-09-24).
  const components = Object.values(loadBusinessSources().LP_DATA).flat();
  const named = components.filter(item => item.contract?.properties?.seriesFields).map(item => item.id).sort();
  assert.deepEqual(named, ['S16', 'S17', 'S42', 'S43', 'S44', 'S45', 'S46', 'S47']);
  for (const id of named) {
    const component = components.find(item => item.id === id);
    assert.ok(component.contract.required.includes('seriesFields'), `${id} must require seriesFields`);
    assert.ok(component.contract.dataShapes.seriesFields.minItems >= 1, `${id} needs at least one series`);
  }
});
// The Foundation components the Chat Widget compiler can put in a bundle, read on 2026-09-20
// from `_BASE_COMPONENT_NAMES` in generation-core's widget_surface/compiler.py (21 tags) plus
// LPAsyncState_Default, which only its loading and error bundles emit. Atlas must not import
// generation-core, so this list is copied by hand; `flow/README.md` records how to redo it.
// Left out on purpose: M11 LPPager, M16 LPAvatar, M17 LPMediaFrame, M18 LPActionRow,
// M19 LPAdContainer, M20 LPChartElements — no authoring tag reaches them, and the chart
// tags that do produce lp.chart-elements are rewritten to an Atlas component before output.
const WIDGET_FOUNDATION_REFS = [
  'M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8', 'M9', 'M10', 'M12', 'M13', 'M14', 'M15',
  'M21', 'M22', 'M23', 'M24', 'M25', 'M26', 'M27', 'M28',
];
test('browse offers All and the Flow destinations, and All lists every component', () => {
  const data = loadBusinessSources(undefined, null, {exampleMode:'none'});
  const scopes = data.LP_NAVIGATION.destinations;
  assert.deepEqual(data.LP_NAVIGATION.groups.map(group=>group.id),['flow']);
  // Summarize Screen was removed on 2026-09-30: it had no definition, code or requirement.
  assert.deepEqual(scopes.map(item=>item.id),['all','chat-widget','chat-answer','report']);
  const all = scopes.find(item=>item.id==='all');
  assert.deepEqual(new Set(all.componentRefs),new Set(Object.values(data.LP_DATA).flat().map(item=>item.id)));
  const chatWidget = scopes.find(item=>item.id==='chat-widget');
  assert.deepEqual(new Set(chatWidget.componentRefs),new Set([...data.LP_WIDGET.componentRefs, ...WIDGET_FOUNDATION_REFS]));
});
test('a missing or unknown component type fails instead of dropping out of every group', () => {
  fixture((root,m,edit)=>{
    edit('content-components/MetricStrip_MetricRow.json', x=>{ delete x.componentType; });
    assert.throws(()=>loadBusinessSources(root),/Missing componentType: S14/);
  });
  fixture((root,m,edit)=>{
    edit('content-components/MetricStrip_MetricRow.json', x=>{ x.componentType='charts'; });
    assert.throws(()=>loadBusinessSources(root),/Unknown componentType charts: S14/);
  });
  fixture((root,m,edit)=>{
    edit(m.browseNavigation, x=>{ delete x.componentTypes[0].label.zh; });
    assert.throws(()=>loadBusinessSources(root),/Missing browse label: controls/);
  });
  fixture((root,m,edit)=>{
    edit(m.browseNavigation, x=>{ x.componentTypes.push({...x.componentTypes[0]}); });
    assert.throws(()=>loadBusinessSources(root),/Invalid component type identities/);
  });
});
test('scenario groups carry a label in both interface languages', () => fixture((root,m,edit)=>{
  const clusters = loadBusinessSources(undefined, null, {exampleMode:'none'}).LP_CLUSTERS;
  assert.deepEqual(clusters.map(cluster => cluster.label.en), ['Foundation', 'Editorial', 'Data & charts', 'Stories & campaigns', 'Social', 'Commerce & ads']);
  edit(m.navigation, x=>{ delete x.clusters[1].label; });
  assert.throws(()=>loadBusinessSources(root),/Missing cluster label: a/);
}));
test('the Chat Widget scope lists only Foundation components a Widget can emit', () => {
  const data = loadBusinessSources(undefined, null, {exampleMode:'none'});
  const foundation = new Set(Object.values(data.LP_DATA).flat().filter(item=>item.role==='foundation').map(item=>item.id));
  const scope = data.LP_NAVIGATION.destinations.find(item=>item.id==='chat-widget');
  const listed = scope.componentRefs.filter(id=>foundation.has(id));
  assert.deepEqual(listed.slice().sort(), WIDGET_FOUNDATION_REFS.slice().sort());
});
test('browse scopes reject missing and repeated component refs', () => fixture((root,m,edit)=>{
  edit('flow/report/index.json', x=>x.componentRefs.push('missing'));
  assert.throws(()=>loadBusinessSources(root),/Invalid browse componentRefs/);
  edit('flow/report/index.json', x=>{ x.componentRefs.pop(); x.componentRefs.push(x.componentRefs[0]); });
  assert.throws(()=>loadBusinessSources(root),/Invalid browse componentRefs/);
}));
test('sources written before the 2026-09-19 cleanup fail instead of loading partially', () => {
  fixture((root,m,edit)=>{
    edit(m.sourceManifests[0], x=>{ x.schemaVersion='atlas-owner-sources-v1'; x.samples=[]; x.layouts=[]; });
    assert.throws(()=>loadBusinessSources(root),/Unsupported owner manifest/);
  });
  fixture((root,m,edit)=>{
    edit(m.browseNavigation, x=>{ x.schemaVersion='atlas-navigation-scopes-v1'; });
    assert.throws(()=>loadBusinessSources(root),/Invalid browse navigation version/);
  });
  fixture((root,m,edit)=>{
    edit('flow/report/index.json', x=>{ x.schemaVersion='atlas-browse-scope-v1'; });
    assert.throws(()=>loadBusinessSources(root),/Invalid scope version/);
  });
});
test('duplicate identities fail instead of silently replacing a component', () => fixture((root,m,edit)=>{
  edit('foundation-guidance/sources.json', x=>x.components.push(x.components[0]));
  assert.throws(()=>loadBusinessSources(root), /Duplicate/);
}));
test('Atlas semantic knowledge cannot redefine a Foundation wire contract', () => fixture((root,m,edit)=>{
  const name=m.components.find(f=>f.startsWith('content-components/'));
  edit(name, x=>x.contract={properties:{}});
  assert.throws(()=>loadBusinessSources(root), /repeats Foundation fields: contract/);
}));
test('Foundation guidance cannot redefine public component metadata', () => fixture((root,m,edit)=>{
  edit(m.components[0], x=>x.events='click');
  assert.throws(()=>loadBusinessSources(root), /repeats Foundation fields: events/);
}));
test('Widget index rejects dangling component references', () => fixture((root,m,edit)=>{
  edit(m.widget, x=>x.componentRefs.push('S999'));
  assert.throws(()=>loadBusinessSources(root), /Unknown Widget component/);
}));
test('example paths cannot escape Atlas', () => fixture((root,m,edit)=>{
  edit(m.components[0], x=>x.examples[0].htmlFile='../outside.html');
  assert.throws(()=>loadBusinessSources(root), /Invalid Atlas source path/);
}));
test('navigation metadata does not read example HTML', () => fixture((root,m)=>{
  const record = JSON.parse(fs.readFileSync(path.join(root,m.components[0])));
  fs.unlinkSync(path.join(root,record.examples[0].htmlFile));
  assert.ok(loadBusinessSources(root,null,{exampleMode:'none'}).LP_NAVIGATION.destinations.length);
  assert.throws(()=>loadBusinessSources(root), /ENOENT/);
}));
test('one component detail does not read other component examples', () => fixture((root,m)=>{
  const record = JSON.parse(fs.readFileSync(path.join(root,m.components[0])));
  fs.unlinkSync(path.join(root,record.examples[0].htmlFile));
  const data = loadBusinessSources(root,null,{componentId:'S14'});
  const components = Object.values(data.LP_DATA).flat();
  assert.ok(components.find(c=>c.id==='S14').demos.length);
  assert.ok(components.filter(c=>c.id!=='S14').every(c=>c.demos.length===0));
}));

test('owner manifests cannot register a sibling file', () => fixture((root,m,edit)=>{
  edit('long-form/report/sources.json', x => x.components.push('../content/PageHero_ArticleHeader.json'));
  assert.throws(() => loadBusinessSources(root), /Invalid owner source path/);
}));
test('a new destination loads from navigation data without a Lab code change', () => fixture((root,m,edit)=>{
  fs.mkdirSync(path.join(root, 'flow/brief'), { recursive: true });
  fs.writeFileSync(path.join(root, 'flow/brief/index.json'), JSON.stringify({
    schemaVersion: 'atlas-browse-scope-v2', componentRefs: ['S14'],
  }));
  edit(m.browseNavigation, x => x.destinations.push({id:'brief',label:{en:'Brief',zh:'简报'},group:'flow',source:'flow/brief/index.json'}));
  const result = loadBusinessSources(root, null, {exampleMode:'none'});
  assert.deepEqual(result.LP_NAVIGATION.destinations.find(d => d.id === 'brief').componentRefs, ['S14']);
}));
