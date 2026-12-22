import assert from 'node:assert/strict';
import test from 'node:test';
import { sceneReport } from '@littlepress/generation-aegis-check/ui';

let nextId = 100;
const mesh = (geometry, args, attributes = {}, parent = 1) => ({ id: nextId++, tag: 'lp-mesh', parent, attributes: { geometry, args, ...attributes } });
const box = (size, attributes = {}, parent = 1) => mesh('box', size, attributes, parent);
const label = (text, attributes = {}, parent = 1) => ({ id: nextId++, tag: 'lp-label3d', parent, attributes: { text, ...attributes } });
const group = (attributes = {}, parent = 1) => ({ id: nextId++, tag: 'lp-group3d', parent, attributes });
const scene = (nodes, attributes = {}) => ({ id: 1, attributes: { height: '300', 'camera-position': '6 5 6', 'camera-target': '0 0 0', fov: '50', ...attributes }, nodes });
const trace = (nodes, { changes = [], attributes = {}, last } = {}) => ({
  frameMs: 100, first: [scene(nodes, attributes)], last: [last ?? scene(nodes, attributes)], changes, truncated: false,
});
const codes = report => report.diagnostics.map(item => item.code);
const move = (frame, id, position, extra = []) => [{ frame, id, name: 'position', value: position }, ...extra];

test('a well framed scene has no diagnostics and reports its metrics', () => {
  const report = sceneReport(trace([box('4 2 4')]));
  assert.deepEqual(report.diagnostics, []);
  assert.equal(report.metrics.scenes, 1);
  assert.ok(report.metrics.fill > 0.35 && report.metrics.cutOff === 0);
});

test('a far camera reports a small fill and a suggested distance', () => {
  const report = sceneReport(trace([box('2 2 2')], { attributes: { 'camera-position': '30 25 30' } }));
  assert.deepEqual(codes(report), ['SCENE_FRAMING']);
  assert.ok(report.metrics.fill < 0.2);
  const [item] = report.diagnostics;
  assert.equal(item.severity, 'warning');
  assert.equal(item.phase, 'scene');
  assert.equal(item.line, 1);
  assert.match(item.message, /fills only \d+% of the view\. The content is 2\.0 units across with its centre at \(0\.0, 0\.0, 0\.0\): aim the camera target there and put the camera about [\d.]+ units away, for example at \(/);
  assert.ok(item.message.length < 400);
});

test('a very close camera reports content outside the starting view', () => {
  const report = sceneReport(trace([box('4 2 4')], { attributes: { 'camera-position': '1.5 1.5 3' } }));
  assert.deepEqual(codes(report), ['SCENE_FRAMING']);
  assert.ok(report.metrics.cutOff > 0.1);
  assert.match(report.diagnostics[0].message, /outside the starting view\. The content is 4\.0 units across/);
});

test('content behind the camera counts as fully cut off', () => {
  const report = sceneReport(trace([box('2 2 2', { position: '0 0 20' })]));
  assert.equal(report.metrics.cutOff, 1);
  assert.deepEqual(codes(report), ['SCENE_FRAMING']);
});

test('an off-centre subject asks to aim the camera at its centre', () => {
  const report = sceneReport(trace([box('2 2 2', { position: '12 1 -4' })], { attributes: { 'camera-position': '0 6 12' } }));
  assert.match(report.diagnostics[0].message, /does not look at the content's centre\. .*centre at \(12\.0, 1\.0, -4\.0\): aim the camera target there/);
});

test('a floor is not part of the framed subject', () => {
  const nodes = [box('4 2 4'), mesh('plane', '400 400', { rotation: '-1.5708 0 0' }), mesh('grid', '300 30')];
  assert.deepEqual(sceneReport(trace(nodes)).diagnostics, []);
});

test('a hidden group hides its children from every check', () => {
  const hidden = group({ hidden: '' }); // as the runtime writes `visible={false}`
  const nodes = [box('4 2 4'), hidden, box('2 2 2', { position: '300 0 0' }, hidden.id), label('Hidden', {}, hidden.id)];
  const report = sceneReport(trace(nodes));
  assert.deepEqual(report.diagnostics, []);
  assert.equal(report.metrics.labels, 0);
});

test('group position, scale and a 90 degree turn about y are applied', () => {
  const g = group({ position: '10 0 0', scale: '2 2 2', rotation: '0 1.5707963 0' });
  // The 2 x 1 x 1 box at local (1, 0, 0) becomes 2 x 2 x 4 (turned and doubled) centred at (10, 0, -2).
  const m = box('1 1 1', { position: '10 0 -9' });
  const nodes = [g, box('2 1 1', { position: '1 0 0' }, g.id), m];
  const report = sceneReport(trace(nodes, { changes: move(2, m.id, '10 0 -2') }));
  assert.equal(report.metrics.passThroughs, 1);
  assert.match(report.diagnostics.find(item => item.code === 'SCENE_PASS_THROUGH').message, /at \(10\.0, 0\.0, -2\.0\) \(size 2\.0×2\.0×4\.0\)/);
});

const still = () => box('1 6 6', { name: 'wall', position: '0 3 0' });
const mover = (position = '-4 0.5 0', extra = {}) => box('1 1 1', { name: 'mover', position, ...extra });

test('a box that moves with a transition across a tall still box is reported', () => {
  const m = mover('-4 0.5 0', { transition: '2' });
  const report = sceneReport(trace([still(), m], { changes: move(5, m.id, '4 0.5 0') }));
  assert.equal(report.metrics.passThroughs, 1);
  const item = report.diagnostics.find(entry => entry.code === 'SCENE_PASS_THROUGH');
  assert.ok(item);
  assert.match(item.message, /"mover" at \(-?[\d.]+, 0\.5, 0\.0\) enters "wall" at \(0\.0, 3\.0, 0\.0\) \(size 1\.0×6\.0×6\.0\) at [\d.]+ s/);
  assert.ok(item.message.length < 400);
});

test('without a transition only the new position is tested', () => {
  const m = mover();
  const report = sceneReport(trace([still(), m], { changes: move(5, m.id, '4 0.5 0') }));
  assert.equal(report.metrics.passThroughs, 0);
  const landing = sceneReport(trace([still(), mover()], { changes: move(5, m.id, '0 0.5 0') }));
  assert.equal(landing.metrics.passThroughs, 0, 'a change to a node that does not exist is ignored');
});

test('a box that lands inside a still box without a transition is reported', () => {
  const m = mover();
  assert.equal(sceneReport(trace([still(), m], { changes: move(3, m.id, '0 0.5 0') })).metrics.passThroughs, 1);
});

test('the same box moving around the still box in free space is not reported', () => {
  const m = mover('-4 0.5 -5', { transition: '2' });
  const changes = [...move(5, m.id, '4 0.5 -5'), ...move(10, m.id, '4 0.5 5')];
  const report = sceneReport(trace([still(), m], { changes }));
  assert.equal(report.metrics.passThroughs, 0);
  assert.ok(!codes(report).includes('SCENE_PASS_THROUGH'));
});

test('a flat floor under a moving box is never an obstacle', () => {
  const m = mover('-4 0.5 0', { transition: '1' });
  const floor = mesh('plane', '30 30', { rotation: '-1.5708 0 0', position: '0 0.5 0' });
  const slab = box('30 0.2 30', { position: '0 0.5 0' });
  assert.equal(sceneReport(trace([floor, slab, m], { changes: move(5, m.id, '4 0.5 0') })).metrics.passThroughs, 0);
});

test('a mover that starts inside an obstacle is ignored', () => {
  const m = mover('0 0.5 0', { transition: '1' });
  assert.equal(sceneReport(trace([still(), m], { changes: move(5, m.id, '0 0.5 3') })).metrics.passThroughs, 0);
});

test('a moving child of a still group is tested against a sibling obstacle', () => {
  const g = group();
  const m = box('1 1 1', { name: 'child', position: '-4 0.5 0', transition: '1' }, g.id);
  const report = sceneReport(trace([g, still(), m], { changes: move(2, m.id, '4 0.5 0') }));
  assert.equal(report.metrics.passThroughs, 1);
});

test('a mover and its own parent are never a pair', () => {
  const g = group({ transition: '1' });
  const body = box('2 2 2', { position: '0 1 0' }, g.id);
  const report = sceneReport(trace([g, body], { changes: move(2, g.id, '5 0 0') }));
  assert.equal(report.metrics.passThroughs, 0);
});

test('two labels at the same anchor are counted, not warned about: the scene keeps them apart', () => {
  const nodes = [box('4 2 4'), label('Alpha'), label('Beta')];
  const report = sceneReport(trace(nodes));
  assert.deepEqual(codes(report), []);
  assert.equal(report.metrics.labels, 2);
  assert.equal(report.metrics.labelOverlaps, 1);
  assert.equal(report.metrics.smallLabels, 0);
});

test('labels apart from each other are fine', () => {
  const nodes = [box('4 2 4'), label('Alpha', { position: '-1.5 2 0' }), label('Beta', { position: '1.5 2 0' })];
  const report = sceneReport(trace(nodes));
  assert.equal(report.metrics.labelOverlaps, 0);
  assert.deepEqual(report.diagnostics, []);
});

test('a label under size 13 is counted as small', () => {
  const report = sceneReport(trace([box('4 2 4'), label('tiny', { size: '9', position: '0 2 0' })]));
  assert.equal(report.metrics.smallLabels, 1);
  assert.deepEqual(codes(report), ['SCENE_LABELS']);
  assert.match(report.diagnostics[0].message, /"tiny" \(9\)/);
});

test('wide characters count as a full size, so they take more room', () => {
  const near = (text, x) => label(text, { position: `${x} 2 0` });
  const latin = sceneReport(trace([box('4 2 4'), near('abcd', -0.6), near('abcd', 0.6)]));
  const wide = sceneReport(trace([box('4 2 4'), near('字字字字', -0.6), near('字字字字', 0.6)]));
  assert.ok(wide.metrics.labelOverlaps >= latin.metrics.labelOverlaps);
});

test('an instanced mesh is an obstacle per instance', () => {
  const rack = { id: 50, tag: 'lp-instanced-mesh', parent: 1, attributes: { geometry: 'box', args: '1 1 1', instances: '0 3 0 1 6 6 1 1 1' } };
  const m = mover('-4 0.5 0', { transition: '1' });
  const report = sceneReport(trace([rack, m], { changes: move(2, m.id, '4 0.5 0') }));
  assert.equal(report.metrics.passThroughs, 1);
});

test('nothing measurable gives no diagnostics and null metrics', () => {
  const empty = sceneReport({ frameMs: 100, first: [], last: [], changes: [], truncated: false });
  assert.deepEqual(empty.diagnostics, []);
  assert.deepEqual(empty.metrics, { scenes: 0, fill: null, cutOff: null, passThroughs: 0, labels: 0, labelOverlaps: 0, smallLabels: 0 });
  const light = sceneReport(trace([{ id: 9, tag: 'lp-light', parent: 1, attributes: { kind: 'ambient' } }]));
  assert.deepEqual(light.diagnostics, []);
  assert.equal(light.metrics.fill, null);
});

test('markers on a surface, in a cloud of points or on a larger line plot get no framing advice', () => {
  const marker = mesh('sphere', '0.15');
  const plot = tag => ({ id: nextId++, tag, parent: 1, attributes: { rows: '2', cols: '2', values: '0 1 1 0' } });
  for (const tag of ['lp-surface3d', 'lp-points3d', 'lp-ocean3d', 'lp-flock3d']) assert.deepEqual(codes(sceneReport(trace([marker, plot(tag)]))), [], tag);
  const line = points => ({ id: nextId++, tag: 'lp-line3d', parent: 1, attributes: { points } });
  assert.deepEqual(codes(sceneReport(trace([marker, line('-3 0 0 0 2 0 3 0 0')]))), []);
  // A hidden surface or a line no larger than the solids changes nothing.
  assert.deepEqual(codes(sceneReport(trace([marker, { ...plot('lp-surface3d'), attributes: { hidden: '' } }]))), ['SCENE_FRAMING']);
  assert.deepEqual(codes(sceneReport(trace([marker, line('0 0 0 0.1 0 0')]))), ['SCENE_FRAMING']);
});

test('a mover near a long shape turned off the axes is not said to enter it', () => {
  // The rod's world box is about 7 x 7, but the mover crosses its empty corner.
  const rod = box('10 1 0.2', { rotation: '0 0.785398 0' }), mover = box('1 1 1', { position: '9 0 3' });
  const report = sceneReport(trace([rod, mover], { changes: move(2, mover.id, '2.5 0 2.5') }));
  assert.equal(report.metrics.passThroughs, 0);
  // A cart-shaped box turned with its heading still counts.
  const turned = box('2 1 1.5', { rotation: '0 0.785398 0' }), cart = box('1 1 1', { position: '9 0 0' });
  assert.equal(sceneReport(trace([turned, cart], { changes: move(2, cart.id, '0 0 0') })).metrics.passThroughs, 1);
});

test('a scene with many moving and still instances is reported within its work budget', () => {
  const count = 2000, instances = shift => Array.from({ length: count }, (_, i) => `${(i % 50) * 2 + shift} 0 ${Math.floor(i / 50) * 2} 1 1 1 1 1 1`).join(' ');
  const inst = value => ({ id: nextId++, tag: 'lp-instanced-mesh', parent: 1, attributes: { geometry: 'box', args: '0.5', instances: value } });
  const still = inst(instances(0)), moving = inst(instances(1));
  const changes = Array.from({ length: 240 }, (_, frame) => ({ frame: frame + 1, id: moving.id, name: 'instances', value: instances(1 + 0.001 * (frame + 1)) }));
  const started = performance.now();
  sceneReport(trace([still, moving], { changes }));
  // Without the budget this takes minutes; the wide limit leaves room for a loaded machine.
  assert.ok(performance.now() - started < 10_000);
});
