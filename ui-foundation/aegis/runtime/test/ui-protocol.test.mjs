import assert from 'node:assert/strict';
import test from 'node:test';
import { createProtocol, ProtocolError } from '../src/ui/protocol.js';
import { safeCss, sceneVertices, UI_LIMITS } from '../src/ui/catalog.js';

function recorder() {
  const calls = [];
  const sink = Object.fromEntries(['element', 'text', 'data', 'insert', 'remove', 'attribute', 'style', 'listen', 'canvas', 'focus']
    .map(name => [name, (...args) => calls.push([name, ...args])]));
  return { calls, protocol: createProtocol(sink) };
}
const code = (run) => { try { run(); } catch (error) { assert.ok(error instanceof ProtocolError); return error.code; } return null; };

test('accepted operations reach the page in order', () => {
  const { calls, protocol } = recorder();
  protocol.applyAll([['c', 2, 'div', 0], ['t', 3, 'hello'], ['i', 2, 3, 0], ['i', 1, 2, 0], ['a', 2, 'title', 'x'], ['s', 2, 'gap', 8], ['l', 2, 'click', 1]]);
  assert.deepEqual(calls, [['element', 2, 'div', false], ['text', 3, 'hello'], ['insert', 2, 3, null], ['insert', 1, 2, null], ['attribute', 2, 'title', 'x'], ['style', 2, 'gap', '8px'], ['listen', 2, 'click', true]]);
  assert.deepEqual(protocol.unsupported(), []);
});

test('tags that could load or run something become inert containers', () => {
  const { calls, protocol } = recorder();
  protocol.applyAll([['c', 2, 'script', 0], ['c', 3, 'iframe', 0], ['c', 4, 'img', 0], ['c', 5, 'a', 0], ['c', 6, 'foreignObject', 1], ['c', 7, 'use', 1], ['c', 8, 'made-up', 0]]);
  assert.deepEqual(calls.filter(call => call[0] === 'element').map(call => call[2]), ['span', 'div', 'span', 'span', 'g', 'g', 'div']);
  assert.deepEqual(protocol.unsupported().map(entry => entry.what), ['tag:script', 'tag:iframe', 'tag:img', 'tag:a', 'tag:foreignObject', 'tag:use', 'tag:made-up']);
});

test('a tag named like a built-in property is an unknown tag, not a prototype lookup', () => {
  const { calls, protocol } = recorder();
  protocol.applyAll([['c', 2, 'toString', 0], ['c', 3, 'constructor', 0], ['c', 4, '__proto__', 0], ['c', 5, 'hasOwnProperty', 1]]);
  assert.deepEqual(calls, [['element', 2, 'div', false], ['element', 3, 'div', false], ['element', 4, 'div', false], ['element', 5, 'g', true]]);
  assert.deepEqual(protocol.unsupported().map(entry => entry.what), ['tag:toString', 'tag:constructor', 'tag:__proto__', 'tag:hasOwnProperty']);
});

test('attributes that name a resource, a handler or a foreign class never reach the page', () => {
  const { calls, protocol } = recorder();
  protocol.applyAll([
    ['c', 2, 'div', 0], ['c', 3, 'rect', 1],
    ['a', 2, 'href', 'https://example.com'], ['a', 2, 'src', 'x.png'], ['a', 2, 'onclick', 'alert(1)'],
    ['a', 2, 'srcdoc', '<p>'], ['a', 2, 'style', 'color:red'], ['a', 2, 'class', 'lp-card evil lp-row'],
    ['a', 2, 'id', 'panel'], ['a', 3, 'fill', 'url(#grad)'], ['a', 3, 'fill', 'url(https://example.com/x.svg#a)'],
    ['a', 2, 'title', 'url(#grad)'], ['a', 3, 'stroke', 'javascript:alert(1)'],
  ]);
  assert.deepEqual(calls.filter(call => call[0] === 'attribute'), [
    ['attribute', 2, 'class', 'lp-card lp-row'], ['attribute', 2, 'id', 'u-panel'], ['attribute', 3, 'fill', 'url(#u-grad)'],
  ]);
});

test('style values cannot carry an address, an escape or a comment', () => {
  for (const value of ['url(https://example.com/a.png)', 'URL( "x" )', 'image-set("a.png" 1x)', '\\75\\72\\6c(x)', 'red; background: blue', 'red /* x */', '@import "a"', 'expression(1)']) {
    assert.equal(safeCss(value), false, value);
  }
  for (const value of ['#fff', 'linear-gradient(90deg, red, blue)', 'var(--lp-accent)', 'translate(4px, 2px) rotate(10deg)', '1px solid rgba(0,0,0,.2)', 12]) {
    assert.equal(safeCss(value), true, String(value));
  }
  const { calls, protocol } = recorder();
  protocol.applyAll([['c', 2, 'div', 0], ['s', 2, 'background', 'url(https://example.com/a.png)'], ['s', 2, 'position', 'fixed'], ['s', 2, 'behavior', 'x'], ['s', 2, 'opacity', 0.5], ['s', 2, 'width', 120], ['s', 2, 'color', '']]);
  assert.deepEqual(calls.filter(call => call[0] === 'style'), [['style', 2, 'opacity', '0.5'], ['style', 2, 'width', '120px'], ['style', 2, 'color', null]]);
});

test('structural violations stop the program', () => {
  assert.equal(code(() => recorder().protocol.applyAll([['i', 1, 99, 0]])), 'unknown_node');
  assert.equal(code(() => recorder().protocol.applyAll([['c', 1, 'div', 0]])), 'invalid_operation');
  assert.equal(code(() => recorder().protocol.applyAll([['c', 2, 'div', 0], ['c', 3, 'div', 0], ['i', 2, 3, 0], ['i', 3, 2, 0]])), 'invalid_operation');
  assert.equal(code(() => recorder().protocol.applyAll([['r', 1]])), 'invalid_operation');
  assert.equal(code(() => recorder().protocol.applyAll([['zz', 1]])), 'invalid_operation');
  assert.equal(code(() => recorder().protocol.applyAll([['t', 2, 'x'.repeat(UI_LIMITS.text_bytes + 1)]])), 'text_too_large');
  const many = [];
  for (let id = 2; id <= UI_LIMITS.nodes + 2; id++) many.push(['c', id, 'div', 0]);
  assert.equal(code(() => recorder().protocol.applyAll(many)), 'node_limit');
  const deep = [];
  for (let id = 2; id <= UI_LIMITS.depth + 3; id++) deep.push(['c', id, 'div', 0], ['i', id - 1, id, 0]);
  assert.equal(code(() => recorder().protocol.applyAll(deep)), 'depth_limit');
});

test('a deep chain cannot be assembled bottom-up or by moving a subtree', () => {
  // Children are attached to parents that are not in the page yet, deepest first.
  const bottomUp = [];
  const count = UI_LIMITS.depth + 5;
  for (let id = 2; id < 2 + count; id++) bottomUp.push(['c', id, 'div', 0]);
  for (let id = 2 + count - 1; id > 2; id--) bottomUp.push(['i', id - 1, id, 0]);
  assert.equal(code(() => recorder().protocol.applyAll(bottomUp)), 'depth_limit');
  // Two chains that each fit are refused when one is moved under the other.
  const half = Math.floor(UI_LIMITS.depth / 2) + 2, twoChains = [];
  for (const base of [100, 200]) {
    for (let index = 0; index < half; index++) twoChains.push(['c', base + index, 'div', 0]);
    for (let index = half - 1; index > 0; index--) twoChains.push(['i', base + index - 1, base + index, 0]);
  }
  const { protocol } = recorder();
  protocol.applyAll([...twoChains, ['i', 1, 100, 0]]);
  assert.equal(protocol.node(100 + half - 1).depth, half);
  assert.equal(code(() => protocol.applyAll([['i', 100 + half - 1, 200, 0]])), 'depth_limit');
  // A chain at exactly the limit is accepted and every level is recorded.
  const exact = [];
  for (let id = 2; id < 2 + UI_LIMITS.depth; id++) exact.push(['c', id, 'div', 0]);
  for (let id = 2 + UI_LIMITS.depth - 1; id > 2; id--) exact.push(['i', id - 1, id, 0]);
  const ok = recorder();
  ok.protocol.applyAll([...exact, ['i', 1, 2, 0]]);
  assert.equal(ok.protocol.node(2 + UI_LIMITS.depth - 1).depth, UI_LIMITS.depth);
});

test('removing a node frees its whole subtree', () => {
  const { protocol } = recorder();
  protocol.applyAll([['c', 2, 'div', 0], ['c', 3, 'canvas', 0], ['i', 2, 3, 0], ['i', 1, 2, 0], ['r', 2]]);
  assert.equal(protocol.size, 1);
  assert.equal(code(() => protocol.applyAll([['a', 3, 'width', 10]])), 'unknown_node');
});

test('canvas commands outside the drawing list are dropped', () => {
  const { calls, protocol } = recorder();
  protocol.applyAll([['c', 2, 'canvas', 0], ['x', 2, [
    ['fillRect', 0, 0, 10, 10], ['drawImage', 'x', 0, 0], ['=', 'fillStyle', 'url(#x)'], ['=', 'fillStyle', '#f00'],
    ['=', 'font', '12px sans-serif'], ['fillText', 'hi', 1, 2], ['arc', 1, 2, 3, 0, 6.28], ['fillRect', 0, 0, Infinity, 1],
    ['getImageData', 0, 0, 1, 1], ['G', 5, 'linear', 0, 0, 1, 1], ['S', 5, 0.5, 'red'], ['=', 'fillStyle', { g: 5 }], ['constructor'],
  ]]]);
  assert.deepEqual(calls.at(-1)[2], [
    ['fillRect', 0, 0, 10, 10], ['=', 'fillStyle', '#f00'], ['=', 'font', '12px sans-serif'], ['fillText', 'hi', 1, 2],
    ['arc', 1, 2, 3, 0, 6.28, false], ['G', 5, 'linear', 0, 0, 1, 1], ['S', 5, 0.5, 'red'], ['=', 'fillStyle', { g: 5 }],
  ]);
});

test('scene nodes accept only their own typed attributes', () => {
  const { calls, protocol } = recorder();
  protocol.applyAll([
    ['c', 2, 'lp-scene3d', 0], ['c', 3, 'lp-mesh', 0], ['c', 4, 'lp-surface3d', 0], ['i', 2, 3, 0], ['i', 2, 4, 0], ['i', 1, 2, 0],
    ['a', 3, 'position', '1 2 3'], ['a', 3, 'position', '1, 2, 3'], ['a', 3, 'position', '1 2'], ['a', 3, 'position', '1 2 x'],
    ['a', 3, 'scale', 2], ['a', 3, 'geometry', 'sphere'], ['a', 3, 'geometry', 'teapot'], ['a', 3, 'color', '#ff0'],
    ['a', 3, 'color', 'url(https://example.com/x)'], ['a', 3, 'wireframe', true], ['a', 3, 'hidden', false], ['a', 3, 'src', 'model.glb'],
    ['a', 3, 'onclick', 'alert(1)'], ['a', 4, 'values', '0 1 1e3 -2.5'], ['a', 4, 'values', '0 1 NaN'], ['a', 2, 'fov', '45'],
    ['s', 3, 'color', 'red'], ['s', 2, 'height', 240], ['l', 3, 'click', 1], ['l', 3, 'keydown', 1], ['l', 2, 'pointerdown', 1],
  ]);
  assert.deepEqual(calls.filter(call => call[0] === 'attribute'), [
    ['attribute', 3, 'position', '1 2 3'], ['attribute', 3, 'position', '1 2 3'], ['attribute', 3, 'scale', '2 2 2'],
    ['attribute', 3, 'geometry', 'sphere'], ['attribute', 3, 'color', '#ff0'], ['attribute', 3, 'wireframe', ''], ['attribute', 3, 'hidden', null],
    ['attribute', 4, 'values', '0 1 1e3 -2.5'], ['attribute', 2, 'fov', '45'],
  ]);
  assert.deepEqual(calls.filter(call => call[0] === 'style' || call[0] === 'listen'), [['style', 2, 'height', '240px'], ['listen', 3, 'click', true], ['listen', 2, 'pointerdown', true]]);
});

test('a scene attribute named like a built-in property is refused', () => {
  const { calls, protocol } = recorder();
  protocol.applyAll([['c', 2, 'lp-mesh', 0], ['a', 2, 'toString', '1'], ['a', 2, 'constructor', '1 2 3'], ['a', 2, '__proto__', '1'], ['a', 2, 'args', '1 2 3']]);
  assert.deepEqual(calls.filter(call => call[0] === 'attribute'), [['attribute', 2, 'args', '1 2 3']]);
  assert.deepEqual(protocol.unsupported().map(entry => entry.what), ['attribute:lp-mesh toString', 'attribute:lp-mesh constructor', 'attribute:lp-mesh __proto__']);
});

test('scenes and their nodes are counted against their own limits', () => {
  const scenes = [];
  for (let id = 2; id <= UI_LIMITS.scenes + 2; id++) scenes.push(['c', id, 'lp-scene3d', 0]);
  assert.equal(code(() => recorder().protocol.applyAll(scenes)), 'scene_limit');
  const nodes = [];
  for (let id = 2; id <= UI_LIMITS.scene_nodes + 2; id++) nodes.push(['c', id, 'lp-mesh', 0]);
  assert.equal(code(() => recorder().protocol.applyAll(nodes)), 'scene_limit');
  const { protocol } = recorder();
  protocol.applyAll([['c', 2, 'lp-scene3d', 0], ['i', 1, 2, 0], ['r', 2], ...[3, 4, 5, 6].map(id => ['c', id, 'lp-scene3d', 0])]);
  assert.equal(protocol.size, 5);
});

test('objects beyond what one scene draws are noted with how many are left out', () => {
  const limit = UI_LIMITS.scene_objects, key = `scene:objects beyond the first ${limit} are not drawn`;
  const { protocol } = recorder();
  // Scene 2 holds a group (3) with `limit` meshes: limit + 1 objects. A mesh's own children are not drawn and not counted.
  const ops = [['c', 2, 'lp-scene3d', 0], ['c', 3, 'lp-group3d', 0], ['i', 2, 3, 0], ['i', 1, 2, 0]];
  for (let index = 0; index < limit; index++) ops.push(['c', 10 + index, 'lp-mesh', 0], ['i', 3, 10 + index, 0]);
  ops.push(['c', 9000, 'lp-mesh', 0], ['i', 10, 9000, 0]);
  protocol.applyAll(ops);
  assert.deepEqual(protocol.unsupported(), [{ what: key, count: 1 }]);
  // Two more at the top level: three left out. The count is the most left out, not the number of turns.
  protocol.applyAll([['c', 9001, 'lp-mesh', 0], ['i', 2, 9001, 0], ['c', 9002, 'lp-light', 0], ['i', 2, 9002, 0]]);
  protocol.applyAll([['a', 9001, 'color', '#ff0']]);
  assert.deepEqual(protocol.unsupported(), [{ what: key, count: 3 }]);
  // Exactly `limit` objects in a second scene is fine.
  const exact = recorder(), within = [['c', 2, 'lp-scene3d', 0], ['i', 1, 2, 0]];
  for (let index = 0; index < limit; index++) within.push(['c', 10 + index, 'lp-mesh', 0], ['i', 2, 10 + index, 0]);
  exact.protocol.applyAll(within);
  assert.deepEqual(exact.protocol.unsupported(), []);
});

test('only listed events can be listened for', () => {
  const { calls, protocol } = recorder();
  protocol.applyAll([['c', 2, 'div', 0], ['l', 2, 'click', 1], ['l', 2, 'click', 1], ['l', 2, 'beforeunload', 1], ['l', 0, 'keydown', 1], ['l', 0, 'message', 1], ['l', 2, 'click', 0]]);
  assert.deepEqual(calls.filter(call => call[0] === 'listen'), [['listen', 2, 'click', true], ['listen', 0, 'keydown', true], ['listen', 2, 'click', false]]);
});

const quiet = limits => createProtocol(Object.fromEntries(['element', 'text', 'data', 'insert', 'remove', 'attribute', 'style', 'listen', 'canvas', 'focus'].map(name => [name, () => {}])), { ...UI_LIMITS, ...limits });

test('re-inserting a large subtree over and over in one turn stops the program', () => {
  // The largest honest case passes: thousands of nodes built bottom-up in one turn.
  const honest = quiet(), build = [];
  let id = 2;
  for (let chain = 0; chain < 60; chain++) {
    const top = id++;
    build.push(['c', top, 'div', 0]);
    let parent = top;
    for (let level = 0; level < 60; level++) { build.push(['c', id, 'div', 0]); parent = id++; }
    // Attach each chain from the leaf upwards, so every insert walks a subtree that already exists.
    for (let node = parent; node > top; node--) build.push(['i', node - 1, node, 0]);
    build.push(['i', 1, top, 0]);
  }
  honest.applyAll(build.slice(0, UI_LIMITS.ops_per_turn));
  // A 2000-node subtree moved between two parents: each move walks all of it on the page's thread.
  const protocol = quiet(), setup = [['c', 2, 'div', 0], ['c', 3, 'div', 0], ['i', 1, 2, 0], ['i', 1, 3, 0], ['c', 4, 'div', 0]];
  for (let index = 0; index < 1999; index++) setup.push(['c', 10 + index, 'span', 0], ['i', 4, 10 + index, 0]);
  protocol.applyAll(setup);
  const moves = count => Array.from({ length: count }, (_, index) => ['i', index % 2 ? 2 : 3, 4, 0]);
  // The budget is per turn: 150 moves (300 000 visits) pass, turn after turn.
  protocol.applyAll(moves(150));
  protocol.applyAll(moves(150));
  assert.equal(code(() => protocol.applyAll(moves(300))), 'cpu_limit');
});

test('invented attribute and property names are counted per element', () => {
  const { calls, protocol } = recorder();
  const limit = UI_LIMITS.free_names, ops = [['c', 2, 'div', 0], ['i', 1, 2, 0]];
  for (let index = 0; index <= limit; index++) ops.push(['a', 2, `data-n${index}`, 'x'], ['s', 2, `--p${index}`, '1px']);
  protocol.applyAll(ops);
  assert.equal(calls.filter(call => call[0] === 'attribute').length, limit);
  assert.equal(calls.filter(call => call[0] === 'style').length, limit);
  assert.deepEqual(protocol.unsupported().map(entry => entry.what), [`attribute:more than ${limit} data-* and aria-* attributes on one element`, `style:more than ${limit} custom properties on one element`]);
  // Listed names are not counted, a name already there can change, and taking one away makes room.
  calls.length = 0;
  protocol.applyAll([['a', 2, 'title', 't'], ['s', 2, 'color', 'red'], ['a', 2, 'data-n0', 'y'], ['a', 2, 'data-n1', null], ['a', 2, 'aria-label', 'z'], ['s', 2, '--p0', null], ['s', 2, '--late', '2px']]);
  assert.deepEqual(calls.map(call => call.slice(2)), [['title', 't'], ['color', 'red'], ['data-n0', 'y'], ['data-n1', null], ['aria-label', 'z'], ['--p0', null], ['--late', '2px']]);
});

test('attribute, style and text values are added up for the whole program', () => {
  const long = 'x'.repeat(400);
  const protocol = quiet({ content_chars: 1000 });
  protocol.applyAll([['c', 2, 'div', 0], ['i', 1, 2, 0], ['a', 2, 'title', long], ['t', 3, long], ['i', 2, 3, 0]]);
  // Replacing a value replaces its size; it is not counted twice.
  for (let round = 0; round < 5; round++) protocol.applyAll([['a', 2, 'title', long.slice(round)], ['d', 3, long.slice(round)]]);
  assert.equal(code(() => protocol.applyAll([['s', 2, '--note', long]])), 'content_limit');
  // A removed node gives its share back.
  const again = quiet({ content_chars: 1000 });
  again.applyAll([['c', 2, 'div', 0], ['i', 1, 2, 0], ['a', 2, 'title', long], ['a', 2, 'data-a', long]]);
  again.applyAll([['r', 2], ['c', 4, 'div', 0], ['i', 1, 4, 0], ['a', 4, 'title', long], ['a', 4, 'data-a', long]]);
  assert.equal(code(() => again.applyAll([['a', 4, 'data-b', long]])), 'content_limit');
  // One style value is held to the size of one attribute value.
  assert.equal(code(() => quiet().applyAll([['c', 2, 'div', 0], ['s', 2, '--big', 'x'.repeat(UI_LIMITS.attribute_bytes + 1)]])), 'attribute_too_large');
});

test('scene geometry is charged by what would be built, per turn and for the whole program', () => {
  const side = UI_LIMITS.scene_surface_side, each = side * side;
  const perTurn = Math.floor(UI_LIMITS.scene_turn_vertices / each), total = Math.floor(UI_LIMITS.scene_vertices / each);
  // A few bytes ask for a full surface: no values at all.
  const surface = id => [['c', id, 'lp-surface3d', 0], ['a', id, 'rows', side], ['a', id, 'cols', side], ['i', 2, id, 0]];
  const start = () => { const protocol = quiet(); protocol.applyAll([['c', 2, 'lp-scene3d', 0], ['i', 1, 2, 0]]); return protocol; };
  const turn = (first, count) => Array.from({ length: count }, (_, index) => surface(first + index)).flat();

  const protocol = start();
  let next = 10;
  for (let built = 0; built + perTurn <= total; built += perTurn, next += perTurn) protocol.applyAll(turn(next, perTurn));
  const left = total % perTurn;
  if (left) { protocol.applyAll(turn(next, left)); next += left; }
  // Moving or hiding what is there builds nothing, however often.
  for (let round = 0; round < 20; round++) protocol.applyAll(Array.from({ length: total }, (_, index) => ['a', 10 + index, 'position', `${round} 0 0`]));
  assert.equal(code(() => protocol.applyAll(turn(next, 1))), 'scene_limit');

  // One turn may not build more than the per-turn share, even in an empty program.
  assert.equal(code(() => start().applyAll(turn(10, perTurn + 1))), 'scene_limit');
  // Removing a surface gives its vertices back; a recoloured one is rebuilt and charged to its turn.
  const reuse = start();
  reuse.applyAll(turn(10, perTurn));
  const live = Array.from({ length: perTurn }, (_, index) => 10 + index);
  for (let round = 0; round < 3 * total; round++) { reuse.applyAll([['r', live.shift()], ...surface(100 + round)]); live.push(100 + round); }
  reuse.applyAll(live.map(id => ['a', id, 'color-low', '#123456']));
  assert.equal(code(() => reuse.applyAll([...live.map(id => ['a', id, 'color-high', '#654321']), ...surface(9000)])), 'scene_limit');

  // Meshes and lines are small; a surface whose values do not match its size is noted.
  const mixed = start(), ops = [];
  for (let index = 0; index < 400; index++) ops.push(['c', 10 + index, 'lp-mesh', 0], ['a', 10 + index, 'geometry', 'sphere'], ['a', 10 + index, 'args', '1 64 48'], ['i', 2, 10 + index, 0]);
  assert.equal(code(() => mixed.applyAll(ops)), 'scene_limit');
  const noted = start();
  noted.applyAll([['c', 10, 'lp-surface3d', 0], ['a', 10, 'rows', 3], ['a', 10, 'cols', 3], ['a', 10, 'values', '1 2 3 4'], ['i', 2, 10, 0], ['c', 11, 'lp-surface3d', 0], ['a', 11, 'rows', 2], ['a', 11, 'cols', 2], ['a', 11, 'values', '1 2 3 4'], ['i', 2, 11, 0]]);
  assert.deepEqual(noted.unsupported(), [{ what: 'surface:values is not rows × cols numbers', count: 1 }]);
});

test('a refused value does not use up one of an element\'s invented names', () => {
  const { calls, protocol } = recorder();
  const limit = UI_LIMITS.free_names, ops = [['c', 2, 'g', 1], ['i', 1, 2, 0]];
  // Refused: markup in an SVG attribute value, an address in a custom property.
  for (let index = 0; index < limit + 5; index++) ops.push(['a', 2, `data-bad${index}`, '<b>'], ['s', 2, `--bad${index}`, 'url(https://example.com/x)']);
  for (let index = 0; index < limit; index++) ops.push(['a', 2, `data-ok${index}`, 'x'], ['s', 2, `--ok${index}`, '1px']);
  protocol.applyAll(ops);
  assert.equal(calls.filter(call => call[0] === 'attribute').length, limit);
  assert.equal(calls.filter(call => call[0] === 'style').length, limit);
  assert.equal(protocol.unsupported().some(entry => entry.what.includes('more than')), false);
});

test('what stands in for a style or script tag is hidden and stays hidden', () => {
  const { calls, protocol } = recorder();
  protocol.applyAll([
    ['c', 2, 'style', 0], ['t', 3, '@keyframes pulse { 50% { opacity: 0.4 } }'], ['i', 2, 3, 0], ['i', 1, 2, 0],
    ['c', 4, 'script', 0], ['c', 5, 'template', 0], ['c', 6, 'a', 0], ['c', 7, 'style', 1],
  ]);
  assert.deepEqual(calls.filter(call => call[0] === 'element').map(call => call.slice(2)), [['span', false], ['span', false], ['div', false], ['span', false], ['g', true]]);
  // Hidden both ways: the attribute for HTML, the style for the SVG group that stands in inside an <svg>.
  assert.deepEqual(calls.filter(call => call[0] === 'attribute'), [2, 4, 5, 7].map(id => ['attribute', id, 'hidden', '']));
  assert.deepEqual(calls.filter(call => call[0] === 'style'), [2, 4, 5, 7].map(id => ['style', id, 'display', 'none']));
  // The program cannot bring it back: nothing it sets on the stand-in reaches the page.
  calls.length = 0;
  protocol.applyAll([['a', 2, 'hidden', null], ['s', 2, 'display', 'block'], ['s', 7, 'display', 'inline'], ['a', 2, 'title', 'x'], ['a', 6, 'title', 'kept']]);
  assert.deepEqual(calls, [['attribute', 6, 'title', 'kept']]);
});

test('instanced meshes, emissive intensity, procedural scene reflections and edges are checked and budgeted', () => {
  const { calls, protocol } = recorder();
  const instances = Array.from({ length: 10 }, (_, i) => `${i} 0.5 0 0.5 1 0.5 0.2 0.8 1`).join(' ');
  protocol.applyAll([
    ['c', 2, 'lp-scene3d', 0], ['i', 1, 2, 0],
    ['a', 2, 'reflections', 'cyber'],
    ['a', 2, 'reflections', 'https://evil.example/env.hdr'],
    ['a', 2, 'edges', '0.6'],
    ['a', 2, 'edges', 'url(https://evil.example/x)'],
    ['c', 3, 'lp-instanced-mesh', 0], ['i', 2, 3, 0],
    ['a', 3, 'geometry', 'box'],
    ['a', 3, 'args', '1 1 1'],
    ['a', 3, 'instances', instances],
    ['a', 3, 'emissive-intensity', 2.5],
    ['c', 4, 'lp-mesh', 0], ['i', 2, 4, 0],
    ['a', 4, 'emissive-intensity', 1.8],
  ]);
  assert.ok(calls.some(c => c[0] === 'attribute' && c[1] === 2 && c[2] === 'reflections' && c[3] === 'cyber'));
  assert.ok(!calls.some(c => c[0] === 'attribute' && c[1] === 2 && c[2] === 'reflections' && c[3].includes('evil')));
  assert.ok(calls.some(c => c[0] === 'attribute' && c[1] === 3 && c[2] === 'instances' && c[3] === instances));
  assert.ok(calls.some(c => c[0] === 'attribute' && c[1] === 3 && c[2] === 'emissive-intensity' && c[3] === '2.5'));
  assert.ok(calls.some(c => c[0] === 'attribute' && c[1] === 4 && c[2] === 'emissive-intensity' && c[3] === '1.8'));
  assert.ok(protocol.unsupported().some(u => u.what.includes('lp-scene3d reflections')));
  assert.ok(calls.some(c => c[0] === 'attribute' && c[1] === 2 && c[2] === 'edges' && c[3] === '0.6'));
  assert.ok(!calls.some(c => c[0] === 'attribute' && c[1] === 2 && c[2] === 'edges' && c[3].includes('evil')));
});

test('an instanced mesh is charged its whole geometry once per instance', () => {
  const tuples = count => Array.from({ length: count }, (_, i) => `${i} 0 0 1 1 1 1 1 1`).join(' ');
  // A box is 24 vertices; 2,048 boxes are 49,152 and fit.
  assert.equal(sceneVertices('lp-instanced-mesh', { geometry: 'box', instances: 2048 * 9 }), 24 * 2048);
  assert.equal(sceneVertices('lp-instanced-mesh', { geometry: 'sphere', args: [0.5, 64, 48], instances: 2048 * 9 }), 65 * 49 * 2048);
  const node = (id, geometry, args, count) => [['c', id, 'lp-instanced-mesh', 0], ['i', 2, id, 0], ['a', id, 'geometry', geometry], ['a', id, 'args', args], ['a', id, 'instances', tuples(count)]];
  const scene = [['c', 2, 'lp-scene3d', 0], ['i', 1, 2, 0]];
  assert.equal(code(() => recorder().protocol.applyAll([...scene, ...node(3, 'box', '1 1 1', 2048)])), null);
  // Five dense spheres of 2,048 instances each would draw millions of vertices a frame.
  const spheres = [3, 4, 5, 6, 7].flatMap(id => node(id, 'sphere', '0.5 64 48', 2048));
  assert.equal(code(() => recorder().protocol.applyAll([...scene, ...spheres])), 'scene_limit');
  // One default sphere (33 × 17 vertices) of 2,048 instances is over the program-wide budget too.
  assert.equal(code(() => recorder().protocol.applyAll([...scene, ...node(3, 'sphere', '0.5', 2048)])), 'scene_limit');
});

test('a scene of the program\'s own takes its function, values and one event, and nothing else', () => {
  const { calls, protocol } = recorder();
  protocol.applyAll([['c', 2, 'lp-three-scene', 0], ['i', 1, 2, 0], ['a', 2, 'source', 'function scene() {}'], ['a', 2, 'values', '{"speed":2}'], ['a', 2, 'label', 'x'.repeat(300)],
    ['a', 2, 'src', 'https://example.com'], ['a', 2, 'onclick', 'x'], ['s', 2, 'height', 300], ['l', 2, 'scenemessage', 1], ['l', 2, 'click', 1]]);
  assert.deepEqual(calls.filter(call => call[0] === 'attribute').map(call => [call[2], call[3].length]), [['source', 19], ['values', 11], ['label', 200]]);
  assert.deepEqual(calls.filter(call => call[0] === 'listen').map(call => call[2]), ['scenemessage']);
  assert.deepEqual(protocol.unsupported().map(entry => entry.what), ['attribute:lp-three-scene src', 'attribute:lp-three-scene onclick', 'event:click']);
  // Its event exists nowhere else, and nothing is put inside it.
  protocol.applyAll([['c', 3, 'div', 0], ['l', 3, 'scenemessage', 1]]);
  assert.equal(calls.filter(call => call[0] === 'listen').length, 1);
  assert.equal(code(() => protocol.applyAll([['i', 2, 3, 0]])), 'invalid_operation');
  assert.equal(code(() => recorder().protocol.applyAll([['c', 2, 'lp-three-scene', 0], ['a', 2, 'values', '{not json']])), 'invalid_operation');
});

test('a function or values over their size are left out and named, and scenes are counted', () => {
  const { calls, protocol } = recorder();
  protocol.applyAll([['c', 2, 'lp-three-scene', 0], ['a', 2, 'source', 'x'.repeat(UI_LIMITS.stage_source_bytes + 1)], ['a', 2, 'values', JSON.stringify('x'.repeat(UI_LIMITS.stage_values_bytes))]]);
  assert.deepEqual(calls.filter(call => call[0] === 'attribute').map(call => call[3]), [null, null]);
  assert.deepEqual(protocol.unsupported().map(entry => entry.what), [`scene:draw is over ${UI_LIMITS.stage_source_bytes} bytes`, `scene:values is over ${UI_LIMITS.stage_values_bytes} bytes`]);
  const scenes = Array.from({ length: UI_LIMITS.stages - 1 }, (_, index) => ['c', 10 + index, 'lp-three-scene', 0]);
  protocol.applyAll(scenes);
  assert.equal(code(() => protocol.applyAll([['c', 50, 'lp-three-scene', 0]])), 'scene_limit');
  // Taking one away makes room for another.
  const again = recorder().protocol;
  again.applyAll([['c', 2, 'lp-three-scene', 0], ['i', 1, 2, 0], ['c', 3, 'lp-three-scene', 0], ['i', 1, 3, 0], ['r', 2], ['c', 4, 'lp-three-scene', 0]]);
});
