import assert from 'node:assert/strict';
import test from 'node:test';
import variant from '@jitl/quickjs-singlefile-browser-release-sync';
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten';
import { bundleGuest } from '../scripts/ui-bundle.mjs';
import { compileExample } from '../scripts/build-ui.mjs';
import { createUiSession } from '../src/ui/session.js';

const module = await newQuickJSWASMModuleFromVariant(variant);
const guestSource = await bundleGuest();

async function start(jsx, options = {}) {
  const reports = [];
  const session = createUiSession(module, { guestSource, ...options, onReport: report => reports.push(report) });
  const first = session.boot({ programSource: await compileExample(jsx), state: { revision: 0, inputs: {} }, environment: { theme: 'light', locale: 'en', reducedMotion: false }, viewport: { width: 360, height: 640 } });
  assert.equal(first.ok, true, JSON.stringify(first));
  const tags = new Map(first.ops.filter(op => op[0] === 'c').map(op => [op[2], op[1]]));
  const listens = first.ops.filter(op => op[0] === 'l').map(op => `${[...tags].find(entry => entry[1] === op[1])?.[0] ?? op[1]}:${op[2]}:${op[3]}`);
  const send = (tag, type, values = {}) => session.deliver({ kind: 'event', path: [tags.get(tag)], type, data: {}, nodes: { [tags.get(tag)]: values } });
  return { session, first, tags, listens, reports, send };
}

test('onChange on a text field or slider runs on every edit, as in React', async () => {
  const run = await start(`function App() {
    return <div>
      <input type="text" onChange={event => lp.report('text', event.target.value)} />
      <textarea onChange={event => lp.report('area', event.target.value)} />
      <select onChange={event => lp.report('select', event.target.value)}><option value="a">a</option></select>
    </div>;
  }`);
  assert.deepEqual(run.listens.sort(), ['input:change:1', 'input:input:1', 'select:change:1', 'textarea:change:1', 'textarea:input:1']);
  assert.equal(run.send('input', 'input', { value: 'h' }).ok, true);
  assert.equal(run.send('input', 'input', { value: 'hi' }).ok, true);
  // The page's own change event on blur must not run the handler a second time.
  assert.equal(run.send('input', 'change', { value: 'hi' }).ok, true);
  assert.equal(run.send('textarea', 'input', { value: 'note' }).ok, true);
  assert.equal(run.send('select', 'change', { value: 'a' }).ok, true);
  assert.deepEqual(run.reports, [{ name: 'text', data: 'h' }, { name: 'text', data: 'hi' }, { name: 'area', data: 'note' }, { name: 'select', data: 'a' }]);
  run.session.dispose();
});

test('a checkbox keeps change semantics, and onInput and onChange can be used together', async () => {
  const run = await start(`function App() {
    return <div>
      <input type="checkbox" onChange={event => lp.report('check', event.target.checked)} />
      <textarea onInput={() => lp.report('typed', 1)} onChange={() => lp.report('changed', 1)} />
    </div>;
  }`);
  assert.equal(run.send('input', 'input', { checked: true }).ok, true);
  assert.equal(run.send('input', 'change', { checked: true }).ok, true);
  assert.equal(run.send('textarea', 'input', { value: 'x' }).ok, true);
  assert.deepEqual(run.reports, [{ name: 'check', data: true }, { name: 'typed', data: 1 }, { name: 'changed', data: 1 }]);
  run.session.dispose();
});

test('onDoubleClick listens for the page event dblclick', async () => {
  const run = await start(`function App() { return <button onDoubleClick={() => lp.report('double', 1)}>x</button>; }`);
  assert.deepEqual(run.listens, ['button:dblclick:1']);
  assert.equal(run.send('button', 'dblclick').ok, true);
  assert.deepEqual(run.reports, [{ name: 'double', data: 1 }]);
  run.session.dispose();
});

test('a late interval runs once per frame message instead of catching up', async () => {
  const run = await start(`function App() {
    useEffect(() => { const id = setInterval(() => lp.report('tick', 1), 100); return () => clearInterval(id); }, []);
    return <p>x</p>;
  }`);
  assert.equal(run.session.deliver({ kind: 'frame', now: 100, animate: false }).ok, true);
  assert.equal(run.reports.length, 1);
  // The page was busy for a long time: one run, and the next is a full interval away.
  const late = run.session.deliver({ kind: 'frame', now: 5000, animate: false });
  assert.equal(run.reports.length, 2);
  assert.equal(late.wants.timer, 100);
  run.session.dispose();
});

test('InstancedMesh3D packs each tuple on its own: a short tuple gets a white colour and does not shift the next', async () => {
  const { first, tags } = await start(`function App() {
    return <Scene3D><InstancedMesh3D instances={[[0, 1, 2, 0, 0, 0], [3, 4, 5, 1, 2, 1, 0.5, 0.25, 0]]} /></Scene3D>;
  }`);
  const id = tags.get('lp-instanced-mesh');
  const packed = first.ops.find(op => op[0] === 'a' && op[1] === id && op[2] === 'instances');
  assert.equal(packed?.[3], '0 1 2 0 0 0 1 1 1 3 4 5 1 2 1 0.5 0.25 0');
});

test('time in which the device did not run the program is not held against it', async () => {
  // A clock that jumps two seconds ahead once, in the middle of a turn, as after a stall.
  let ahead = 0, calls = -1;
  const now = () => { if (calls >= 0 && ++calls === 4) ahead += 2000; return performance.now() + ahead; };
  const run = await start(`function App() {
    return <div>
      <button onClick={() => { let sum = 0; for (let i = 0; i < 300000; i++) sum += i; lp.report('sum', sum); }}>Add</button>
      <a onClick={() => { while (true); }}>Hang</a>
    </div>;
  }`, { now });
  calls = 0;
  const added = run.send('button', 'click');
  assert.equal(added.ok, true, JSON.stringify(added)); assert.equal(ahead, 2000);
  assert.deepEqual(run.reports, [{ name: 'sum', data: 44999850000 }]);
  const started = performance.now(), hung = run.send('a', 'click');
  assert.equal(hung.code, 'cpu_limit'); assert.ok(performance.now() - started < 1500);
  run.session.dispose();
});

test('a loop whose steps are all slow still ends', async () => {
  // Every check comes 100 ms after the one before, as when each step is a slow built-in call.
  let step = 0, time = 0;
  const run = await start('function App() { return <a onClick={() => { while (true); }}>Hang</a>; }', { now: () => (time += step) });
  step = 100; time = 0;
  assert.equal(run.send('a', 'click').code, 'cpu_limit');
  assert.ok(time >= 2500 && time < 3000, `${time} ms`);
  run.session.dispose();
});
