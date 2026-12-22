// Moving shapes keep out of still ones in every Scene3D (2.3.0). A program moves a thing by changing
// its `position`, each frame or once with a `transition`. When that would carry a solid shape into a
// still solid shape at its height, the display is sent a way around instead (route.js), faster than
// the program moves it, until it is back where the program put it. Only a step that would make one of
// its parts, as the program draws it, touch a still shape is steered: one that passes close by is
// left alone. Going around, it keeps farther from still shapes than its farthest corner, so it touches
// none however it turns; it goes back to the program's place straight, turned as the program has it,
// once that way is clear. A place it cannot reach is waited for as near as it gets. Lowered onto a
// still shape it is above, it stops on top until it is past it (settle). What moves with
// the shape (a label, a load) goes with it. A still shape smaller and lower than the mover's solid
// parts by the program's place is a load it may be there to pick up, and is let through. A shape moved
// by a `transition` in whole strokes, never farther than about its own length from its first place (a
// door into its wall, a drawer), works in place and is not steered. Only what
// the display is sent changes: the program reads back its own values. `<Scene3D collide={false}>`
// turns it off.
import { frameCallbacks } from './clock.js';
import { nodes } from './dom.js';
import { search, routeAt, rectangle, inside, crosses } from './route.js';

const HOLD_MS = 1000; // a node whose position changed this recently is moving
const FLAT = new Set(['plane', 'grid', 'circle', 'ring']);
const THIN = 0.25; // a part lower than this share of its longer side on the ground (a ring, a plate) is flat: it does not count in a mover's size against a load
const SEE_THROUGH = 0.3; // a shape fainter than this, or a wireframe, is not in the way (as in the checker's scene report)
const MAX_INSTANCES = 2048;
const MAX_PARTS = 256; // a moving node that draws more shapes than this (a swarm of instances) is not steered
const MAX_PLANS = 2; // route searches per flush; a mover that gets none waits a frame
const MAX_CELLS = 6000; // grid cells those searches may cover together; the first always runs
const SIDE = 96; // grid cells along the longer side of a search, at most; cells are as large as the clearance
const REPLAN_MS = 250; // a mover plans again at most this often while its place moves
const NEAR = 1e-4;
const TOUCH = 0.005; // a still shape whose bottom is this far below a mover's top touches it
const IN_PLACE = 1.1; // a part that never goes farther from its first place than this many times its own length that way works in place
const STROKE = 0.25; // and it goes there in one change of place, at least this share of that length: small steps each frame are a journey
const ROOM = 0.03; // what a mover keeps beyond its farthest corner from a still shape while going around
const EDGE = 1e-4; // shapes that meet no deeper than this do not touch
const LOW = -1e6; // the height given to the search, so that every rectangle is in the way
const IDENTITY = { r: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };
const NAMES = ['position', 'rotation', 'transition'];

const scenes = new Set();
const tracks = new WeakMap(); // node -> what the program set, its world, its shapes, its steering, what was sent
const stood = new WeakMap(); // scene -> its still shapes at the last flush
const managed = new Set(); // nodes sent other values than the program's
let lastNow = null, movedAt = -Infinity, versions = 0;
const keepFrames = () => {};

const numbers = value => (value == null ? [] : String(value).split(/[\s,]+/).filter(Boolean).map(part => (Number.isFinite(Number(part)) ? Number(part) : 0)));
function vec(value, fallback) { const n = numbers(value); return n.length >= 3 ? n.slice(0, 3) : n.length === 1 ? [n[0], n[0], n[0]] : fallback; }
const text = values => values.map(value => Math.round(value * 1e4) / 1e4).join(' ');
const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
const active = track => !!track?.steer && (track.steer.away || track.steer.turn !== 0 || track.steer.lift > 0);

/** T · R(Euler XYZ, as three.js) · S: a row-major linear part and a translation. */
function localMatrix(attributes) {
  const p = vec(attributes.get('position'), [0, 0, 0]), [x, y, z] = vec(attributes.get('rotation'), [0, 0, 0]), s = vec(attributes.get('scale'), [1, 1, 1]);
  const a = Math.cos(x), b = Math.sin(x), c = Math.cos(y), d = Math.sin(y), e = Math.cos(z), f = Math.sin(z);
  const r = [c * e, -c * f, d, a * f + b * e * d, a * e - b * f * d, -b * c, b * f - a * e * d, b * e + a * f * d, a * c];
  return { r: r.map((value, index) => value * s[index % 3]), t: p };
}
const apply = (m, p) => [0, 1, 2].map(i => m.r[i * 3] * p[0] + m.r[i * 3 + 1] * p[1] + m.r[i * 3 + 2] * p[2] + m.t[i]);
function multiply(parent, child) {
  const r = [];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r.push(parent.r[i * 3] * child.r[j] + parent.r[i * 3 + 1] * child.r[3 + j] + parent.r[i * 3 + 2] * child.r[6 + j]);
  return { r, t: apply(parent, child.t) };
}
/** The change of a node's own position that moves it by `(dx, dy, dz)` in the world. */
function toLocal(m, dx, dy, dz) {
  const [a, b, c, d, e, f, g, h, i] = m.r;
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (Math.abs(det) < 1e-12) return [dx, dy, dz];
  return [((e * i - f * h) * dx + (c * h - b * i) * dy + (b * f - c * e) * dz) / det,
    ((f * g - d * i) * dx + (a * i - c * g) * dy + (c * d - a * f) * dz) / det,
    ((d * h - e * g) * dx + (b * g - a * h) * dy + (a * e - b * d) * dz) / det];
}

/** Full local extents of a geometry as the scene module builds it. */
function geometrySize(geometry, args) {
  const a = index => args[index];
  switch (geometry) {
    case 'box': { const w = a(0) ?? 1; return [w, a(1) ?? w, a(2) ?? w]; }
    case 'cylinder': { const top = a(0) ?? 0.5, width = 2 * Math.max(top, a(1) ?? top); return [width, a(2) ?? 1, width]; }
    case 'cone': { const width = 2 * (a(0) ?? 0.5); return [width, a(1) ?? 1, width]; }
    case 'torus': { const r = a(0) ?? 0.5, t = a(1) ?? 0.15; return [2 * (r + t), 2 * (r + t), 2 * t]; }
    default: { const w = 2 * (a(0) ?? 0.5); return [w, w, w]; }
  }
}

/** A shape's world box and its rectangle on the ground, turned with it when it stands upright. */
function footprint(world, center, size) {
  const half = size.map(value => Math.abs(value) / 2), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let corner = 0; corner < 8; corner++) {
    const q = apply(world, [center[0] + (corner & 1 ? half[0] : -half[0]), center[1] + (corner & 2 ? half[1] : -half[1]), center[2] + (corner & 4 ? half[2] : -half[2])]);
    for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], q[i]); hi[i] = Math.max(hi[i], q[i]); }
  }
  const middle = apply(world, center), r = world.r, up = Math.hypot(r[1], r[4], r[7]);
  const rect = up > 0 && Math.abs(r[4]) / up > 0.999
    ? { position: middle, size: [Math.abs(size[0]) * Math.hypot(r[0], r[3], r[6]), 1, Math.abs(size[2]) * Math.hypot(r[2], r[5], r[8])], rotation: Math.atan2(-r[6], r[0]) }
    : { position: middle, size: [hi[0] - lo[0], 1, hi[2] - lo[2]], rotation: 0 };
  return { lo, hi, rect, edge: rectangle(rect, 0), area: (hi[0] - lo[0]) * (hi[2] - lo[2]), flat: hi[1] - lo[1] < THIN * Math.max(hi[0] - lo[0], hi[2] - lo[2]) };
}

/** The solid shapes a mesh draws: opaque, not flat, with some height. */
function shapesOf(node, world) {
  const a = node._attributes, geometry = String(a.get('geometry') ?? 'box'), wireframe = a.get('wireframe');
  if (FLAT.has(geometry) || Number(a.get('opacity') ?? 1) < SEE_THROUGH || (wireframe != null && wireframe !== false && wireframe !== 'false')) return [];
  const size = geometrySize(geometry, numbers(a.get('args')));
  let list;
  if (node.localName === 'lp-mesh') list = [footprint(world, [0, 0, 0], size)];
  else {
    const n = numbers(a.get('instances'));
    list = [];
    for (let i = 0; i + 3 <= n.length && list.length < MAX_INSTANCES; i += 9) list.push(footprint(world, [n[i], n[i + 1], n[i + 2]], size.map((value, k) => value * (n[i + 3 + k] ?? 1))));
  }
  return list.filter(shape => shape.hi[1] - shape.lo[1] > 0.005 && shape.area > 0);
}

/**
 * Every node of a scene in the world. A node is moving when its position changed lately or the
 * display still shows it elsewhere; what is under a moving node moves with it.
 */
function survey(scene, now) {
  const still = [], owners = new Map(), crowds = new Set();
  const visit = (parent, parentWorld, parentVersion, owner) => {
    for (let node = parent._first; node; node = node._next) {
      if (node.nodeType !== 1) continue;
      const a = node._attributes, hidden = a.get('hidden');
      if (hidden === true || hidden === 'true') continue;
      const position = a.get('position');
      let track = tracks.get(node);
      if (!track) tracks.set(node, track = { program: position, movedAt: -Infinity });
      else if (position !== track.program) { track.program = position; track.movedAt = now; }
      const key = `${position}|${a.get('rotation')}|${a.get('scale')}`;
      if (track.key !== key || track.parentVersion !== parentVersion) {
        Object.assign(track, { key, parentVersion, parent: parentWorld, world: multiply(parentWorld, localMatrix(a)), version: ++versions });
      }
      const mine = owner ?? (now - track.movedAt < HOLD_MS || active(track) || active(tracks.get(track.host)) ? node : null);
      if (mine === node) {
        const at = track.world.t;
        track.step = track.lastAt ? [at[0] - track.lastAt[0], at[2] - track.lastAt[2]] : [0, 0];
        track.fall = track.lastAt ? at[1] - track.lastAt[1] : 0;
        owners.set(node, { node, track, box: null, bulk: null, parts: [], at: [at[0], at[2]] });
      }
      track.lastAt = track.world.t;
      if (node.localName === 'lp-mesh' || node.localName === 'lp-instanced-mesh') {
        const instances = a.get('instances');
        if (track.instances !== instances) {
          if (track.instances !== undefined) track.instancesAt = now;
          track.instances = instances;
          track.count = node.localName === 'lp-mesh' ? 1 : Math.min(MAX_INSTANCES, Math.floor(numbers(instances).length / 9));
          track.shapeKey = undefined;
        }
        // Copies moved one by one stand in nobody's way until they rest, and a crowd is not steered:
        // neither is measured, which would cost more each frame than the rest of the scene.
        if (now - track.instancesAt < HOLD_MS) { visit(node, track.world, track.version, mine); continue; }
        if (mine && (crowds.has(mine) || owners.get(mine).parts.length + track.count > MAX_PARTS)) { crowds.add(mine); visit(node, track.world, track.version, mine); continue; }
        const shapeKey = `${track.version}|${a.get('geometry')}|${a.get('args')}|${a.get('opacity')}|${a.get('wireframe')}`;
        if (track.shapeKey !== shapeKey) Object.assign(track, { shapeKey, shapes: shapesOf(node, track.world) });
        if (!mine) for (const shape of track.shapes) still.push(shape);
        else {
          const entry = owners.get(mine);
          for (const shape of track.shapes) {
            entry.parts.push(shape);
            entry.box = grow(entry.box, shape);
            if (!shape.flat) entry.bulk = grow(entry.bulk, shape);
          }
        }
      }
      visit(node, track.world, track.version, mine);
    }
  };
  visit(scene, IDENTITY, 0, null);
  for (const node of crowds) { owners.get(node).track.steer = undefined; owners.delete(node); }
  return { still, movers: group([...owners.values()]) };
}

/** `box` grown to hold `part` (a new box when there is none). */
function grow(box, part) {
  if (!part) return box;
  if (!box) return { lo: [...part.lo], hi: [...part.hi] };
  for (let i = 0; i < 3; i++) { box.lo[i] = Math.min(box.lo[i], part.lo[i]); box.hi[i] = Math.max(box.hi[i], part.hi[i]); }
  return box;
}

/**
 * Moving nodes as movers, largest first, each with every part it draws (`parts`, `box`) and its bulky
 * parts (`bulk`, all of them when every part is flat), which size it against a load. A node that
 * moves as a larger one does (the same step this frame, beside or on it), such as its label or its
 * load, rides it and is shown where it is shown.
 */
function group(owners) {
  const measure = entry => entry.bulk ?? entry.box;
  const area = entry => { const box = measure(entry); return box ? (box.hi[0] - box.lo[0]) * (box.hi[2] - box.lo[2]) : 0; };
  const movers = [];
  for (const entry of owners.sort((a, b) => area(b) - area(a))) {
    const step = entry.track.step, moving = Math.hypot(...step) > NEAR;
    const host = movers.find(mover => {
      const { lo, hi } = mover.base, reach = Math.max(0.5, 0.5 * Math.max(hi[0] - lo[0], hi[2] - lo[2]));
      const beside = entry.at[0] >= lo[0] - reach && entry.at[0] <= hi[0] + reach && entry.at[1] >= lo[2] - reach && entry.at[1] <= hi[2] + reach;
      const same = Math.hypot(step[0] - mover.step[0], step[1] - mover.step[1]) <= 1e-3 + 0.02 * Math.hypot(...mover.step);
      return beside && same && (moving || entry.track.host === mover.node);
    });
    if (host) {
      entry.track.host = host.node;
      host.riders.push(entry);
      host.box = grow(host.box, entry.box);
      host.bulk = grow(host.bulk, entry.bulk);
      host.parts.push(...entry.parts);
    } else {
      entry.track.host = undefined;
      if (entry.box) movers.push({ node: entry.node, track: entry.track, step, fall: entry.track.fall, base: measure(entry), box: grow(null, entry.box), bulk: grow(null, entry.bulk), parts: [...entry.parts], riders: [] });
    }
  }
  for (const mover of movers) mover.bulk ??= mover.box;
  return movers;
}

const near = (shape, ax, az, bx, bz, margin) => shape.hi[0] >= Math.min(ax, bx) - margin && shape.lo[0] <= Math.max(ax, bx) + margin && shape.hi[2] >= Math.min(az, bz) - margin && shape.lo[2] <= Math.max(az, bz) + margin;
const blocks = (shape, radius, ax, az, bx, bz) => near(shape, ax, az, bx, bz, radius + 0.01) && crosses(rectangle(shape.rect, radius), ax, az, bx, bz);
const clearOf = (obstacles, radius, [ax, az], [bx, bz]) => !obstacles.some(shape => blocks(shape, radius, ax, az, bx, bz));

/** Whether rectangle `a` (route.js), moved by `(fx, fz)` and then along `(dx, dz)`, comes into rectangle `b` (separating axes). */
function sweeps(a, b, fx, fz, dx, dz) {
  const length = Math.hypot(dx, dz);
  for (let axis = 0; axis < 5; axis++) {
    let ux, uz;
    if (axis === 0) [ux, uz] = [a.cos, -a.sin]; else if (axis === 1) [ux, uz] = [a.sin, a.cos];
    else if (axis === 2) [ux, uz] = [b.cos, -b.sin]; else if (axis === 3) [ux, uz] = [b.sin, b.cos];
    else if (length > 1e-9) [ux, uz] = [-dz / length, dx / length]; else break;
    // A rectangle's shadow on the axis: its middle, give or take its half sides along it.
    const ra = a.hx * Math.abs(a.cos * ux - a.sin * uz) + a.hz * Math.abs(a.sin * ux + a.cos * uz);
    const rb = b.hx * Math.abs(b.cos * ux - b.sin * uz) + b.hz * Math.abs(b.sin * ux + b.cos * uz);
    const pa = (a.x + fx) * ux + (a.z + fz) * uz, pd = dx * ux + dz * uz, pb = b.x * ux + b.z * uz;
    if (Math.max(pa, pa + pd) + ra <= pb - rb + EDGE || pb + rb <= Math.min(pa, pa + pd) - ra + EDGE) return false;
  }
  return true;
}
/**
 * Whether a mover's parts, as the program draws them at its place but moved by `from`, touch a still
 * shape on their way along `along`: a part already touching a shape where it starts is not stopped by it.
 */
function partsHit(parts, obstacles, floor, lift, [fx, fz], [dx, dz]) {
  // First the shapes near the whole mover's way, then each part against those.
  let lowX = Infinity, highX = -Infinity, lowZ = Infinity, highZ = -Infinity;
  for (const part of parts) { lowX = Math.min(lowX, part.lo[0]); highX = Math.max(highX, part.hi[0]); lowZ = Math.min(lowZ, part.lo[2]); highZ = Math.max(highZ, part.hi[2]); }
  lowX += fx + Math.min(0, dx); highX += fx + Math.max(0, dx); lowZ += fz + Math.min(0, dz); highZ += fz + Math.max(0, dz);
  const nearby = obstacles.filter(shape => shape.hi[0] > lowX && shape.lo[0] < highX && shape.hi[2] > lowZ && shape.lo[2] < highZ);
  if (!nearby.length) return false;
  for (const part of parts) {
    const minX = part.lo[0] + fx + Math.min(0, dx), maxX = part.hi[0] + fx + Math.max(0, dx), minZ = part.lo[2] + fz + Math.min(0, dz), maxZ = part.hi[2] + fz + Math.max(0, dz);
    for (const shape of nearby) {
      if (shape.hi[0] <= minX || shape.lo[0] >= maxX || shape.hi[2] <= minZ || shape.lo[2] >= maxZ) continue;
      if (shape.hi[1] <= Math.max(part.lo[1] + lift, floor) || shape.lo[1] >= part.hi[1] + lift - TOUCH) continue;
      if (sweeps(part.edge, shape.edge, fx, fz, dx, dz) && !sweeps(part.edge, shape.edge, fx, fz, 0, 0)) return true;
    }
  }
  return false;
}

/**
 * A way from `from` to `to` keeping `gap` from the obstacles: searched among those near the straight
 * way, in a wider area while the way found comes nearer than `keep` to others, and cut short before
 * it would. A place the mover cannot stand on (too near a still shape) ends beside that shape, and a
 * place it cannot reach ends as near as it gets: it is never given less room.
 */
function plan(from, to, obstacles, gap, keep, budget) {
  let margin = Math.max(2, 0.5 * Math.hypot(to[0] - from[0], to[1] - from[1])), route = null;
  for (let round = 0; round < 3; round++) {
    const around = obstacles.filter(shape => near(shape, from[0], from[1], to[0], to[1], gap + margin));
    budget.cells -= cellsFor(around, from, to, gap);
    route = search([from[0], LOW, from[1]], [to[0], LOW, to[1]], around.map(shape => shape.rect), gap, 1, SIDE);
    if (cut(route, obstacles, keep) === route) break;
    margin *= 3;
  }
  return cut(route, obstacles, keep);
}

/** The route up to where it would first come nearer than `keep` to an obstacle, or the route itself. */
function cut(route, obstacles, keep) {
  const points = route.points, grow = keep;
  for (let index = 1; index < points.length; index++) {
    const [ax, , az] = points[index - 1], [bx, , bz] = points[index];
    // A leg that starts too near a shape walks out of it; that shape is not in its way.
    const hit = obstacles.filter(shape => blocks(shape, grow, ax, az, bx, bz) && !inside(rectangle(shape.rect, grow), ax, az));
    if (!hit.length) continue;
    let low = 0, high = 1;
    for (let step = 0; step < 12; step++) {
      const middle = (low + high) / 2;
      if (hit.some(shape => blocks(shape, grow, ax, az, ax + (bx - ax) * middle, az + (bz - az) * middle))) high = middle; else low = middle;
    }
    const kept = points.slice(0, index).concat([[ax + (bx - ax) * low, points[index][1], az + (bz - az) * low]]);
    let length = 0;
    for (let k = 1; k < kept.length; k++) length += Math.hypot(kept[k][0] - kept[k - 1][0], kept[k][2] - kept[k - 1][2]);
    return { points: kept, length, reached: false, cut: true };
  }
  return route;
}

/** About how many grid cells a search lays over these shapes and ends. */
function cellsFor(shapes, from, to, gap) {
  let minX = Math.min(from[0], to[0]), maxX = Math.max(from[0], to[0]), minZ = Math.min(from[1], to[1]), maxZ = Math.max(from[1], to[1]);
  for (const shape of shapes) { minX = Math.min(minX, shape.lo[0] - gap); maxX = Math.max(maxX, shape.hi[0] + gap); minZ = Math.min(minZ, shape.lo[2] - gap); maxZ = Math.max(maxZ, shape.hi[2] + gap); }
  const cell = Math.max(gap, Math.max(maxX - minX, maxZ - minZ) / (SIDE - 4), 1e-3);
  return ((maxX - minX) / cell + 5) * ((maxZ - minZ) / cell + 5);
}

function turnToward(s, target, dt) {
  const change = wrap(target - s.turn), most = 2 * Math.PI * dt;
  s.turn = Math.abs(change) <= most ? target : wrap(s.turn + Math.sign(change) * most);
  if (Math.abs(s.turn) < NEAR) s.turn = 0;
  if (s.turn !== target) s.busy = true;
}

/** Moves one mover's shown middle toward the program's, around what is in its way. */
function steer(mover, still, now, dt, budget) {
  const s = glide(mover, still, now, dt, budget);
  settle(mover, still, s, dt);
  return s;
}

/** How long a box `width` by `depth` is along `(dx, dz)`, through its middle. */
const lengthAlong = (dx, dz, width, depth) => Math.hypot(dx, dz) * Math.min(Math.abs(dx) > 0 ? width / Math.abs(dx) : Infinity, Math.abs(dz) > 0 ? depth / Math.abs(dz) : Infinity) || Infinity;

/** Steering on the ground: the shown offset and turn of a mover (see the top of this file). */
function glide(mover, still, now, dt, budget) {
  const s = mover.track.steer ??= { offset: [0, 0], turn: 0, lift: 0, goal: null, speed: 0, fallSpeed: 0, angle: null, route: null, away: false, busy: false, planned: -Infinity, looked: -Infinity, homing: false, jumped: false };
  const { lo, hi } = mover.box, width = hi[0] - lo[0], depth = hi[2] - lo[2];
  const bulk = mover.bulk, area = (bulk.hi[0] - bulk.lo[0]) * (bulk.hi[2] - bulk.lo[2]);
  const goal = [(mover.base.lo[0] + mover.base.hi[0]) / 2, (mover.base.lo[2] + mover.base.hi[2]) / 2];
  // The first move a node makes starts where it was at the last look.
  const before = s.goal ?? [goal[0] - mover.step[0], goal[1] - mover.step[1]], step = Math.hypot(goal[0] - before[0], goal[1] - before[1]);
  s.goal = goal; s.from = before;
  // A journey leaves the place it started from; a door or a drawer only slides about its own length.
  const first = s.first ??= before, away = Math.hypot(goal[0] - first[0], goal[1] - first[1]);
  if (away > IN_PLACE * lengthAlong(goal[0] - first[0], goal[1] - first[1], width, depth)
    || (step > NEAR && step < STROKE * lengthAlong(goal[0] - before[0], goal[1] - before[1], width, depth))) s.travels = true;
  s.busy = false; s.jumped = false;
  const transition = Number(mover.node._attributes.get('transition')) || 0, fall = Math.abs(mover.fall ?? 0);
  if (step > NEAR) {
    s.angle = Math.atan2(goal[0] - before[0], goal[1] - before[1]);
    const speed = transition > 0 ? step / transition : dt > 0 ? step / dt : 0;
    if (speed > 0) s.speed = transition > 0 || !s.speed ? speed : s.speed * 0.8 + speed * 0.2;
  }
  if (fall > NEAR) {
    const speed = transition > 0 ? fall / transition : dt > 0 ? fall / dt : 0;
    if (speed > 0) s.fallSpeed = transition > 0 || !s.fallSpeed ? speed : s.fallSpeed * 0.8 + speed * 0.2;
  }
  // A jump (a reset, a new layout) is not a journey.
  if (transition <= 0 && Math.hypot(step, fall) > Math.max(3, 6 * Math.max(width, depth))) { Object.assign(s, { offset: [0, 0], turn: 0, lift: 0, route: null, away: false, homing: false, jumped: true }); return s; }
  // Where the display shows it now: where the program had it, moved by the offset sent then.
  let shown = [before[0] + s.offset[0], before[1] + s.offset[1]];
  // Going around, it keeps its middle farther from still shapes than its farthest corner, measured
  // from the program's place (so a load on one side counts), so no part touches them however it turns.
  const reach = Math.max(0.01, Math.hypot(Math.max(goal[0] - lo[0], hi[0] - goal[0]), Math.max(goal[1] - lo[2], hi[2] - goal[1])));
  const radius = reach + ROOM;
  // In its way: a still shape at its height (not the floor it stands on, a little sunk in it or not,
  // nor a roof it passes under without touching), that it is not already inside, and not a smaller,
  // lower load by the program's place, which it may be there to pick up.
  // Heights as shown: lifted onto what it was not let sink into (settle).
  const lift = s.lift, floor = lo[1] + lift + sinking(mover);
  // While the program has the mover, only what its step could touch matters.
  const reachX = [Math.min(lo[0], lo[0] + before[0] - goal[0]), Math.max(hi[0], hi[0] + before[0] - goal[0])], reachZ = [Math.min(lo[2], lo[2] + before[1] - goal[1]), Math.max(hi[2], hi[2] + before[1] - goal[1])];
  if (!s.away && step <= NEAR) { turnToward(s, 0, dt); return s; }
  const around = s.away ? still : still.filter(shape => shape.hi[0] > reachX[0] && shape.lo[0] < reachX[1] && shape.hi[2] > reachZ[0] && shape.lo[2] < reachZ[1]);
  const inTheWay = shape => shape.hi[1] > floor && shape.lo[1] < hi[1] + lift - TOUCH && !inside(shape.edge, shown[0], shown[1])
    && !(shape.hi[1] <= hi[1] && shape.area < 0.5 * area && inside(rectangle(shape.rect, radius), goal[0], goal[1]));
  let obstacles = around.filter(inTheWay);
  if (!s.away) {
    if (transition > 0 && !s.travels) { turnToward(s, 0, dt); return s; }
    // The program's own step is left alone unless a part of it, as the program draws it, would touch one.
    if (!partsHit(mover.parts, obstacles, floor, lift, [before[0] - goal[0], before[1] - goal[1]], [goal[0] - before[0], goal[1] - before[1]])) { turnToward(s, 0, dt); return s; }
    s.away = true; s.route = null;
    obstacles = still.filter(inTheWay);
  }
  // Back to the program's place in a straight line, turned as the program has it, once no part
  // would touch anything that way: it first turns where it is, if it has room to.
  // Room to turn: no still shape nearer its middle than its farthest corner.
  const room = at => !obstacles.some(shape => near(shape, at[0], at[1], at[0], at[1], reach) && inside(rectangle(shape.rect, reach), at[0], at[1]));
  // A mover not yet on its way back looks for it at most as often as it plans.
  const home = [shown[0] - goal[0], shown[1] - goal[1]];
  const look = s.homing || now - s.looked >= REPLAN_MS;
  if (look) s.looked = now;
  if (look && (s.turn === 0 || room(shown))
    && !partsHit(mover.parts, obstacles, floor, lift, home, [-home[0], -home[1]])) {
    s.route = null; s.homing = true;
    if (s.turn !== 0) { turnToward(s, 0, dt); s.busy = true; return s; }
    const distance = Math.hypot(...home), left = Math.max(1.5 * s.speed, 0.5) * dt, share = Math.min(1, left / Math.max(distance, NEAR));
    s.offset = [home[0] * (1 - share), home[1] * (1 - share)];
    if (share >= 1 || Math.hypot(...s.offset) < 1e-3) { s.offset = [0, 0]; s.away = false; s.homing = false; } else s.busy = true;
    return s;
  }
  s.homing = false;
  const previous = shown;
  let left = Math.max(1.5 * s.speed, 0.5) * dt;
  for (let leg = 0; leg < 4 && left > NEAR; leg++) {
    // A way is planned again when its place has moved by a quarter of what is left of it.
    // A way cut short is tried again after a second.
    const stale = s.route && now - s.planned >= REPLAN_MS
      && (Math.hypot(s.route.goal[0] - goal[0], s.route.goal[1] - goal[1]) > Math.max(0.5, width, depth, 0.25 * (s.route.path.length - s.route.walked))
        || (s.route.path.cut && now - s.planned >= 4 * REPLAN_MS)
        || (s.changed && !s.route.path.reached));
    if (!s.route || stale) {
      if (!stale && clearOf(obstacles, radius, shown, goal)) {
        const distance = Math.hypot(goal[0] - shown[0], goal[1] - shown[1]), share = Math.min(1, left / Math.max(distance, NEAR));
        shown = [shown[0] + (goal[0] - shown[0]) * share, shown[1] + (goal[1] - shown[1]) * share];
        break;
      }
      if (budget.plans <= 0 || budget.cells <= 0) { s.busy = true; break; }
      budget.plans--;
      s.planned = now; s.changed = false;
      s.route = { path: plan(shown, goal, obstacles, radius, reach, budget), goal, walked: 0 };
    }
    const route = s.route, use = Math.min(left, Math.max(0, route.path.length - route.walked));
    route.walked += use; left -= use;
    const at = routeAt(route.path, route.walked);
    shown = [at.position[0], at.position[2]];
    if (route.walked < route.path.length - NEAR) break;
    // At the end of a way that could not reach the program's place: wait beside it until it moves.
    // What stands still has changed since: it plans once more as soon as it may.
    if (!route.path.reached) { if (s.changed) s.busy = true; break; }
    s.route = null;
  }
  s.offset = [shown[0] - goal[0], shown[1] - goal[1]];
  const moved = [shown[0] - previous[0], shown[1] - previous[1]];
  if (Math.hypot(...moved) > NEAR) s.busy = true;
  let target = s.turn;
  if (!s.route && Math.hypot(...s.offset) < 1e-3) { s.offset = [0, 0]; s.away = false; target = 0; }
  else if (Math.hypot(...moved) > NEAR && s.angle !== null) target = wrap(Math.atan2(moved[0], moved[1]) - s.angle);
  // It turns the way it goes, a full turn a second at most, where it has room to.
  if (target === s.turn || room(shown)) turnToward(s, target, dt);
  return s;
}

/** How far a mover may stand sunk in what it stands on: a little, as in a floor. */
const sinking = mover => Math.min(0.05, 0.2 * (mover.box.hi[1] - mover.box.lo[1]));

/**
 * A mover the program lowers onto or into a still shape it is above stops on top of it, shown no
 * deeper in it than it was, and comes down to the program's height once it is no longer above it,
 * at 1.5 times its own speed (at least 0.5 per second). A shape it was already sunk in deeper than a
 * floor (it was beside or inside it) does not hold it up.
 */
function settle(mover, still, s, dt) {
  const fall = mover.fall ?? 0;
  if (s.jumped || (fall >= -NEAR && s.lift <= 0)) return;
  // A step the display animates (a `transition`) starts where it was: if that is above a shape the
  // step lowers it into, the display is driven from there instead, as on a way around.
  const transition = Number(mover.node._attributes.get('transition')) || 0, takeOver = transition > 0 && !s.away && fall < -NEAR;
  const sink = sinking(mover), [gx, gz] = s.goal, cos = Math.cos(s.turn), sin = Math.sin(s.turn);
  const [ox, oz] = takeOver ? [s.from[0] - gx, s.from[1] - gz] : s.offset;
  let need = 0;
  for (const part of mover.parts) {
    // Where the part's bottom was shown last frame, and where it is shown now (offset and turned).
    const was = part.lo[1] - fall + s.lift;
    let edge = part.edge;
    if (s.turn !== 0) {
      const rx = edge.x - gx, rz = edge.z - gz, c = edge.cos * cos - edge.sin * sin, n = edge.sin * cos + edge.cos * sin;
      edge = { ...edge, x: gx + cos * rx + sin * rz, z: gz - sin * rx + cos * rz, cos: c, sin: n };
    }
    const reach = Math.hypot(edge.hx, edge.hz), x = edge.x + ox, z = edge.z + oz;
    for (const shape of still) {
      if (shape.hi[1] - sink > was + EDGE || shape.hi[1] <= part.lo[1] + need) continue;
      if (shape.hi[0] <= x - reach || shape.lo[0] >= x + reach || shape.hi[2] <= z - reach || shape.lo[2] >= z + reach) continue;
      if (sweeps(edge, shape.edge, ox, oz, 0, 0)) need = Math.max(need, Math.min(shape.hi[1], was) - part.lo[1]);
    }
  }
  if (takeOver && need > 0) Object.assign(s, { away: true, route: null, homing: false, offset: [ox, oz], busy: true });
  const before = s.lift;
  // Coming down it never goes up: a program that raises it takes back as much of the lift.
  s.lift = need >= s.lift ? need : Math.max(need, Math.min(s.lift - Math.max(1.5 * Math.max(s.speed, s.fallSpeed), 0.5) * dt, s.lift - fall));
  if (s.lift < 1e-3) s.lift = 0;
  if (s.lift > 0 && s.lift < before) s.busy = true;
}

/** What the display is sent for a node moved by `(dx, dy, dz)` and turned by `turn`: other names keep the program's value. */
function shownValues(track, node, dx, dy, dz, turn) {
  const a = node._attributes, out = {};
  if (Math.hypot(dx, dy, dz) >= NEAR) {
    const [lx, ly, lz] = toLocal(track.parent ?? IDENTITY, dx, dy, dz), p = vec(a.get('position'), [0, 0, 0]);
    out.position = text([p[0] + lx, p[1] + ly, p[2] + lz]);
    out.transition = 0;
  }
  if (turn !== 0) { const r = vec(a.get('rotation'), [0, 0, 0]); out.rotation = text([r[0], r[1] + turn, r[2]]); }
  return out;
}

/**
 * Rewrites one flush's operations so that moving shapes go around still ones. Called just before
 * the operations leave the realm; `now` is the realm clock in milliseconds.
 */
export function keepApart(ops, now) {
  for (const op of ops) {
    if (op[0] === 'c') {
      const node = nodes.get(op[1]);
      if (node && op[2] === 'lp-scene3d') scenes.add(node);
      // A node announced again (put back after a removal) shows the program's values once more.
      const track = node && tracks.get(node);
      if (track) track.sent = undefined;
    } else if (op[0] === 'a' && op[2] === 'position') movedAt = now;
  }
  const dt = lastNow === null ? 0 : Math.min(0.1, Math.max(0, (now - lastNow) / 1000));
  lastNow = now;
  if (!managed.size && (!scenes.size || now - movedAt >= HOLD_MS)) { frameCallbacks.delete(keepFrames); return; }
  const budget = { plans: MAX_PLANS, cells: MAX_CELLS }, wanted = new Map();
  let busy = false;
  for (const scene of scenes) {
    if (scene._gone || !scene.isConnected) { scenes.delete(scene); continue; }
    if (scene._attributes.get('collide') === 'off') continue;
    const { still, movers } = survey(scene, now);
    // A way that could not reach its place may be open once a still shape goes, comes or changes.
    const seen = stood.get(scene);
    if (!seen || seen.length !== still.length || still.some((shape, index) => shape !== seen[index])) {
      stood.set(scene, still);
      for (const mover of movers) if (mover.track.steer?.away) mover.track.steer.changed = true;
    }
    // The mover that planned longest ago plans first.
    const order = movers.slice().sort((a, b) => (a.track.steer?.planned ?? -Infinity) - (b.track.steer?.planned ?? -Infinity));
    for (const mover of order) {
      const s = steer(mover, still, now, dt, budget);
      busy ||= s.busy;
      if (!s.away && s.turn === 0 && s.lift === 0) continue;
      const [gx, gz] = s.goal, cos = Math.cos(s.turn), sin = Math.sin(s.turn);
      wanted.set(mover.node, shownValues(mover.track, mover.node, s.offset[0], s.lift, s.offset[1], s.turn));
      for (const rider of mover.riders) {
        // A load turns with the mover about its middle; a label only goes where it goes.
        const turns = rider.box !== null, rx = rider.at[0] - gx, rz = rider.at[1] - gz;
        const dx = turns ? gx + s.offset[0] + cos * rx + sin * rz - rider.at[0] : s.offset[0];
        const dz = turns ? gz + s.offset[1] - sin * rx + cos * rz - rider.at[1] : s.offset[1];
        wanted.set(rider.node, shownValues(rider.track, rider.node, dx, s.lift, dz, turns ? s.turn : 0));
      }
    }
  }
  for (const node of managed) if (!wanted.has(node)) wanted.set(node, null);
  const drop = new Set(), send = [];
  for (const [node, values] of wanted) {
    const track = tracks.get(node);
    if (node._gone) { managed.delete(node); track.sent = undefined; continue; }
    const sent = track.sent ?? {};
    for (const name of NAMES) {
      const value = values?.[name];
      if (value !== undefined) {
        drop.add(`${node._id}|${name}`);
        if (value !== sent[name]) send.push(['a', node._id, name, value]);
      } else if (sent[name] !== undefined) send.push(['a', node._id, name, node._attributes.get(name) ?? null]);
    }
    track.sent = values && Object.keys(values).length ? values : undefined;
    if (track.sent) managed.add(node); else managed.delete(node);
  }
  // The program's own changes to what is shown elsewhere are held back; it still reads them back.
  if (drop.size) {
    let kept = 0;
    for (const op of ops) if (!(op[0] === 'a' && drop.has(`${op[1]}|${op[2]}`))) ops[kept++] = op;
    ops.length = kept;
  }
  for (const op of send) ops.push(op);
  if (busy) frameCallbacks.add(keepFrames); else frameCallbacks.delete(keepFrames);
}
