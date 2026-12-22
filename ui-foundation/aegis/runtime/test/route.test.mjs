import assert from 'node:assert/strict';
import test from 'node:test';
import { planRoute, routeAt } from '../src/ui/guest/route.js';

/** How far a point on the ground is from a box's footprint; 0 inside it. */
function gapTo(box, [x, , z]) {
  const turn = Array.isArray(box.rotation) ? box.rotation[1] : box.rotation ?? 0, cos = Math.cos(turn), sin = Math.sin(turn);
  const dx = x - box.position[0], dz = z - box.position[2];
  const lx = cos * dx - sin * dz, lz = sin * dx + cos * dz;
  return Math.hypot(Math.max(0, Math.abs(lx) - box.size[0] / 2), Math.max(0, Math.abs(lz) - box.size[2] / 2));
}
/** The smallest gap between any box and the route, walked every centimetre. */
function nearest(route, boxes) {
  let low = Infinity;
  for (let distance = 0; distance <= route.length; distance += 0.01) {
    const { position } = routeAt(route, distance);
    for (const box of boxes) low = Math.min(low, gapTo(box, position));
  }
  return low;
}
const end = route => route.points.at(-1);

test('a clear way is one straight leg', () => {
  const route = planRoute([0, 0, 0], [4, 0, 3], { around: [{ position: [0, 0.5, 5], size: [1, 1, 1] }], clearance: 0.3 });
  assert.deepEqual(route.points, [[0, 0, 0], [4, 0, 3]]);
  assert.equal(route.length, 5);
  assert.equal(route.reached, true);
});

test('a route goes around a box in the way, keeping its clearance', () => {
  const boxes = [{ position: [0, 0.5, 0], size: [2, 1, 4] }];
  const route = planRoute([-4, 0, 0], [4, 0, 0], { around: boxes, clearance: 0.4 });
  assert.equal(route.reached, true);
  assert.ok(route.points.length >= 3, JSON.stringify(route.points));
  assert.deepEqual(end(route), [4, 0, 0]);
  assert.ok(route.length > 8 && route.length < 11, `${route.length}`);
  assert.ok(nearest(route, boxes) >= 0.4 * 0.8, `${nearest(route, boxes)}`);
});

test('a goal inside a box ends beside the box, on the side the goal is nearest', () => {
  const boxes = [{ position: [0, 0.5, 0], size: [2, 1, 1] }];
  const route = planRoute([0, 0, -5], [0.2, 0, -0.3], { around: boxes, clearance: 0.3 });
  assert.equal(route.reached, false);
  const [x, , z] = end(route);
  assert.ok(Math.abs(x - 0.2) < 1e-3 && Math.abs(z - -0.8) < 1e-3, `${x} ${z}`);
  assert.ok(nearest(route, boxes) >= 0.3 - 1e-3);
});

test('a goal on the middle line of a box ends on the side the route comes from', () => {
  const boxes = [{ position: [0, 1, 6], size: [10, 2, 1] }];
  assert.ok(end(planRoute([0, 0, 0], [2, 0, 6], { around: boxes, clearance: 0.5 }))[2] < 5.5);
  assert.ok(end(planRoute([0, 0, 12], [2, 0, 6], { around: boxes, clearance: 0.5 }))[2] > 6.5);
});

test('with no way to the goal the route ends as near as it can get, through no box', () => {
  // A goal walled in on four sides.
  const boxes = [
    { position: [0, 0.5, 2], size: [5, 1, 1] }, { position: [0, 0.5, -2], size: [5, 1, 1] },
    { position: [2, 0.5, 0], size: [1, 1, 5] }, { position: [-2, 0.5, 0], size: [1, 1, 5] },
  ];
  const route = planRoute([8, 0, 0], [0, 0, 0], { around: boxes, clearance: 0.3 });
  assert.equal(route.reached, false);
  const [x, , z] = end(route);
  // Just outside a wall: its outer face (2.5) plus the clearance.
  assert.ok(Math.hypot(x, z) > 2.75 && Math.hypot(x, z) < 3.2, `${x} ${z}`);
  assert.ok(nearest(route, boxes) >= 0.3 * 0.8);
});

test('an aisle wide enough for the clearance is used; a narrower one is not', () => {
  const rows = gap => [{ position: [0, 0.5, gap / 2 + 0.5], size: [8, 1, 1] }, { position: [0, 0.5, -gap / 2 - 0.5], size: [8, 1, 1] }];
  const wide = planRoute([-6, 0, 0], [6, 0, 0], { around: rows(1.2), clearance: 0.4 });
  assert.equal(wide.reached, true);
  assert.ok(Math.abs(wide.length - 12) < 1e-6, `straight down the aisle: ${wide.length}`);
  const narrow = planRoute([-6, 0, 0], [6, 0, 0], { around: rows(0.6), clearance: 0.4 });
  assert.equal(narrow.reached, true);
  assert.ok(narrow.length > 13, `around the rows: ${narrow.length}`);
  assert.ok(nearest(narrow, rows(0.6)) >= 0.4 * 0.8);
});

test('a turned box is avoided as turned', () => {
  const boxes = [{ position: [0, 0.5, 0], size: [6, 1, 0.5], rotation: [0, Math.PI / 4, 0] }];
  const route = planRoute([-3, 0, -3], [3, 0, 3], { around: boxes, clearance: 0.3 });
  assert.equal(route.reached, true);
  assert.ok(nearest(route, boxes) >= 0.3 * 0.8, `${nearest(route, boxes)}`);
});

test('a mover that starts too close to a box walks out of it first', () => {
  const boxes = [{ position: [0, 0.5, 0], size: [2, 1, 2] }];
  const route = planRoute([1.1, 0, 0], [5, 0, 0], { around: boxes, clearance: 0.4 });
  assert.deepEqual(route.points[0], [1.1, 0, 0]);
  assert.deepEqual(end(route), [5, 0, 0]);
  assert.equal(route.reached, true);
});

test('a floor or a mat no higher than the start and goal is ground to cross, not in the way', () => {
  const around = [{ position: [0, -0.05, 0], size: [40, 0.1, 30] }, { position: [0, 0.01, 0], size: [2, 0.02, 2] }];
  const route = planRoute([-4, 0.25, 0], [4, 0.25, 0], { around, clearance: 0.4 });
  assert.equal(route.points.length, 2);
  assert.equal(route.reached, true);
  const curb = planRoute([-4, 0, 0], [4, 0, 0], { around: [{ position: [0, 0.05, 0], size: [0.5, 0.1, 6] }], clearance: 0.4 });
  assert.ok(curb.points.length > 2, 'a curb higher than the route is in the way');
});

test('height changes evenly from start to goal', () => {
  const route = planRoute([0, 0, 0], [4, 2, 0]);
  assert.deepEqual(routeAt(route, 2).position, [2, 1, 0]);
});

test('routeAt walks the route and turns a +z face the way it goes', () => {
  const route = { points: [[0, 0, 0], [0, 0, 2], [3, 0, 2]], length: 5, reached: true };
  assert.deepEqual(routeAt(route, 1), { position: [0, 0, 1], heading: 0, done: false });
  const turned = routeAt(route, 3.5);
  assert.deepEqual(turned.position, [1.5, 0, 2]);
  assert.ok(Math.abs(turned.heading - Math.PI / 2) < 1e-9);
  assert.deepEqual(routeAt(route, 9), { position: [3, 0, 2], heading: Math.PI / 2, done: true });
  assert.deepEqual(routeAt(route.points, -1).position, [0, 0, 0]);
  assert.deepEqual(routeAt([], 1), { position: [0, 0, 0], heading: 0, done: true });
  assert.equal(routeAt(route.points, Infinity).done, true);
  assert.deepEqual(routeAt(route.points, Infinity).position, route.points.at(-1));
});

test('a large floor of boxes plans quickly and the same way every time', () => {
  // 120 boxes in rows 1.8 apart; the goal is in the aisle between the sixth and seventh row.
  const boxes = [];
  for (let row = 0; row < 12; row++) for (let bay = 0; bay < 10; bay++) boxes.push({ position: [bay * 2.4 - 12, 1, row * 3 - 18], size: [2, 2, 1.2] });
  const started = performance.now();
  const route = planRoute([-14, 0, -20], [5.1, 0, -1.5], { around: boxes, clearance: 0.45 });
  const ms = performance.now() - started;
  assert.equal(route.reached, true);
  assert.deepEqual(end(route), [5.1, 0, -1.5]);
  assert.ok(nearest(route, boxes) >= 0.45 * 0.8, `${nearest(route, boxes)}`);
  assert.ok(ms < 500, `${ms.toFixed(1)} ms`);
  assert.deepEqual(planRoute([-14, 0, -20], [5.1, 0, -1.5], { around: boxes, clearance: 0.45 }), route);
});

test('a small clearance over a large area plans on cells larger than the clearance', () => {
  // The grid then grows each box by a whole cell instead of the clearance.
  const boxes = [{ position: [0, 1, 0], size: [1, 2, 30] }];
  const route = planRoute([-40, 0, 0], [40, 0, 0], { around: boxes, clearance: 0.02 });
  assert.equal(route.reached, true);
  assert.ok(nearest(route, boxes) >= 0.02 * 0.8, `${nearest(route, boxes)}`);
});

test('entries of `around` that are not boxes are left out', () => {
  const route = planRoute([-3, 0, 0], [3, 0, 0], { around: [null, undefined, 4, 'box'] });
  assert.deepEqual(route.points, [[-3, 0, 0], [3, 0, 0]]);
  assert.equal(route.reached, true);
});
