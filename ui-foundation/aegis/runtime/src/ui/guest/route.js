// Routes on the ground plane (x, z) for things that move among solid boxes (2.3.0). A route is
// the shortest way that keeps `clearance` from every box: it goes around boxes, ends beside a
// box when the goal is inside one, and ends as near as it can get when no way reaches the goal,
// so a moving thing never passes through a box. Pure functions: the same input gives the same
// route on every runtime.

const MAX_SIDE = 160; // grid cells along the longer side, at most
const EPSILON = 1e-6;

const finite = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const vector = value => (Array.isArray(value) ? [finite(value[0]), finite(value[1]), finite(value[2])] : [0, 0, 0]);

/**
 * One box of `around` as a rectangle on the ground grown by `grow`: `{ position, size, rotation }`
 * as a `Box` takes them (`size` a number or `[w, h, d]`, `rotation` radians about y or `[x, y, z]`).
 */
export function rectangle(box, grow) {
  const [x, , z] = vector(box?.position);
  const size = typeof box?.size === 'number' ? [box.size, box.size, box.size] : Array.isArray(box?.size) ? box.size : [1, 1, 1];
  const turn = Array.isArray(box?.rotation) ? finite(box.rotation[1]) : finite(box?.rotation);
  const hx = Math.abs(finite(size[0], 1)) / 2 + grow, hz = Math.abs(finite(size[2], 1)) / 2 + grow;
  const cos = Math.cos(turn), sin = Math.sin(turn);
  return {
    x, z, hx, hz, cos, sin,
    // How far the rectangle reaches along x and z, for quick rejection.
    ex: Math.abs(cos) * hx + Math.abs(sin) * hz, ez: Math.abs(sin) * hx + Math.abs(cos) * hz,
  };
}
/** The height of a box's top face, as it stands upright. */
function top(box) {
  const size = typeof box?.size === 'number' ? box.size : Array.isArray(box?.size) ? finite(box.size[1], 1) : 1;
  return vector(box?.position)[1] + Math.abs(size) / 2;
}
/** A point in the rectangle's own frame (three.js turns +x toward -z for a positive y rotation). */
const local = (r, px, pz) => { const dx = px - r.x, dz = pz - r.z; return [r.cos * dx - r.sin * dz, r.sin * dx + r.cos * dz]; };
export const inside = (r, px, pz) => { const [lx, lz] = local(r, px, pz); return Math.abs(lx) < r.hx - EPSILON && Math.abs(lz) < r.hz - EPSILON; };
/** Whether the segment from (ax, az) to (bx, bz) enters the rectangle; touching its edge does not. */
export function crosses(r, ax, az, bx, bz) {
  if (Math.max(ax, bx) <= r.x - r.ex || Math.min(ax, bx) >= r.x + r.ex || Math.max(az, bz) <= r.z - r.ez || Math.min(az, bz) >= r.z + r.ez) return false;
  const [px, pz] = local(r, ax, az), [qx, qz] = local(r, bx, bz);
  let low = 0, high = 1;
  for (const [start, end, half] of [[px, qx, r.hx - EPSILON], [pz, qz, r.hz - EPSILON]]) {
    const delta = end - start;
    if (Math.abs(delta) < 1e-12) { if (Math.abs(start) >= half) return false; continue; }
    let enter = (-half - start) / delta, leave = (half - start) / delta;
    if (enter > leave) [enter, leave] = [leave, enter];
    low = Math.max(low, enter); high = Math.min(high, leave);
    if (low >= high) return false;
  }
  return true;
}
const clear = (rects, ax, az, bx, bz) => rects.every(r => !crosses(r, ax, az, bx, bz));
/** The nearest point on the rectangle's edge to a point inside it, a hair outside. */
function pushOut(r, px, pz, sx, sz) {
  const [lx, lz] = local(r, px, pz), [fx, fz] = local(r, sx, sz);
  // A point on the middle line goes out on the side the start is on.
  const side = (value, from) => (Math.abs(value) > EPSILON ? value : from) < 0 ? -1 : 1;
  let ox = lx, oz = lz;
  if (r.hx - Math.abs(lx) < r.hz - Math.abs(lz)) ox = side(lx, fx) * (r.hx + EPSILON * 10); else oz = side(lz, fz) * (r.hz + EPSILON * 10);
  // Back to the world: the inverse of `local`.
  return [r.x + r.cos * ox + r.sin * oz, r.z - r.sin * ox + r.cos * oz];
}

/** A binary heap of `[score, cell]` pairs, lowest score first. */
/** A binary min-heap of grid cells by score, in two flat arrays (no allocation per entry). */
function heap() {
  const scores = [], cells = [];
  const swap = (a, b) => { const score = scores[a], cell = cells[a]; scores[a] = scores[b]; cells[a] = cells[b]; scores[b] = score; cells[b] = cell; };
  return {
    get size() { return cells.length; },
    push(score, cell) {
      scores.push(score); cells.push(cell);
      for (let at = cells.length - 1; at > 0;) {
        const up = (at - 1) >> 1;
        if (scores[up] <= scores[at]) break;
        swap(up, at); at = up;
      }
    },
    pop() {
      const top = cells[0], lastScore = scores.pop(), lastCell = cells.pop();
      if (cells.length) {
        scores[0] = lastScore; cells[0] = lastCell;
        for (let at = 0, size = cells.length; ;) {
          const left = at * 2 + 1, right = left + 1;
          let low = at;
          if (left < size && scores[left] < scores[low]) low = left;
          if (right < size && scores[right] < scores[low]) low = right;
          if (low === at) break;
          swap(low, at); at = low;
        }
      }
      return top;
    },
  };
}

/**
 * Plans a move on the ground from `from` to `to` (`[x, y, z]`) around the boxes in `around`,
 * keeping `clearance` (about half the mover's width plus a gap) from each. Returns
 * `{ points, length, reached }`: the corners of the route as `[x, y, z]` from `from` to its end,
 * the ground length, and whether it ends at `to`. When `to` is inside a grown box the route ends
 * beside that box; when no way reaches `to`, it ends at the nearest point it can reach.
 */
export function planRoute(from, to, { around = [], clearance = 0.3 } = {}) {
  return search(from, to, around, clearance, 2, MAX_SIDE);
}

/**
 * planRoute on a grid whose cells are no smaller than `clearance / fine` and number at most `side`
 * along its longer side. The scene's own steering (solid.js) uses coarser cells than planRoute.
 */
export function search(from, to, around, clearance, fine, side) {
  const start = vector(from), goal = vector(to), gap = Math.max(0, finite(clearance, 0.3));
  // A box whose top is no higher than the start and the goal is ground to cross, such as a floor.
  const ground = Math.min(start[1], goal[1]) + EPSILON;
  const boxes = (Array.isArray(around) ? around : []).filter(box => box && typeof box === 'object' && top(box) > ground), rects = boxes.map(box => rectangle(box, gap));
  let [gx, gz] = [goal[0], goal[2]];
  // A goal inside a box moves to that box's edge; a few pushes settle it between touching boxes.
  for (let round = 0; round < 4; round++) {
    const holder = rects.find(r => inside(r, gx, gz));
    if (!holder) break;
    [gx, gz] = pushOut(holder, gx, gz, start[0], start[2]);
  }
  const startFree = !rects.some(r => inside(r, start[0], start[2]));
  const goalFree = !rects.some(r => inside(r, gx, gz));
  const finish = corners => {
    const flat = [];
    for (const point of corners) if (!flat.length || Math.hypot(point[0] - flat.at(-1)[0], point[1] - flat.at(-1)[1]) > EPSILON) flat.push(point);
    let length = 0;
    for (let index = 1; index < flat.length; index++) length += Math.hypot(flat[index][0] - flat[index - 1][0], flat[index][1] - flat[index - 1][1]);
    // Height changes evenly from `from` to `to` along the way.
    let walked = 0;
    const points = flat.map((point, index) => {
      if (index > 0) walked += Math.hypot(point[0] - flat[index - 1][0], point[1] - flat[index - 1][1]);
      const share = length > 0 ? walked / length : 1;
      return [point[0], start[1] + (goal[1] - start[1]) * share, point[1]];
    });
    const end = flat.at(-1);
    return { points, length, reached: Math.hypot(end[0] - goal[0], end[1] - goal[2]) <= EPSILON * 100 };
  };
  if (startFree && goalFree && clear(rects, start[0], start[2], gx, gz)) return finish([[start[0], start[2]], [gx, gz]]);

  // A grid over everything in play. A cell is blocked when its centre is inside a box grown by
  // at least one cell, so a step between free cells never reaches a box itself.
  let minX = Math.min(start[0], gx, goal[0]), maxX = Math.max(start[0], gx, goal[0]);
  let minZ = Math.min(start[2], gz, goal[2]), maxZ = Math.max(start[2], gz, goal[2]);
  for (const r of rects) { minX = Math.min(minX, r.x - r.ex); maxX = Math.max(maxX, r.x + r.ex); minZ = Math.min(minZ, r.z - r.ez); maxZ = Math.max(maxZ, r.z + r.ez); }
  const cell = Math.max(gap / fine, Math.max(maxX - minX, maxZ - minZ) / (side - 4), 1e-3);
  minX -= cell * 2; minZ -= cell * 2; maxX += cell * 2; maxZ += cell * 2;
  const nx = Math.ceil((maxX - minX) / cell) + 1, nz = Math.ceil((maxZ - minZ) / cell) + 1;
  const grid = cell > gap ? boxes.map(box => rectangle(box, cell)) : rects;
  const blocked = new Uint8Array(nx * nz);
  for (const r of grid) {
    const x0 = Math.max(0, Math.floor((r.x - r.ex - minX) / cell)), x1 = Math.min(nx - 1, Math.ceil((r.x + r.ex - minX) / cell));
    const z0 = Math.max(0, Math.floor((r.z - r.ez - minZ) / cell)), z1 = Math.min(nz - 1, Math.ceil((r.z + r.ez - minZ) / cell));
    for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) if (inside(r, minX + ix * cell, minZ + iz * cell)) blocked[iz * nx + ix] = 1;
  }
  const centre = index => [minX + (index % nx) * cell, minZ + Math.floor(index / nx) * cell];
  const at = (px, pz) => Math.min(nz - 1, Math.max(0, Math.round((pz - minZ) / cell))) * nx + Math.min(nx - 1, Math.max(0, Math.round((px - minX) / cell)));
  /** The free cell nearest a point, searched ring by ring. */
  const nearestFree = (px, pz) => {
    const home = at(px, pz), hx = home % nx, hz = Math.floor(home / nx);
    for (let ring = 0; ring < Math.max(nx, nz); ring++) {
      let best = -1, bestDistance = Infinity;
      for (let iz = hz - ring; iz <= hz + ring; iz++) for (let ix = hx - ring; ix <= hx + ring; ix++) {
        if (ix < 0 || iz < 0 || ix >= nx || iz >= nz || (Math.abs(ix - hx) !== ring && Math.abs(iz - hz) !== ring)) continue;
        const index = iz * nx + ix;
        if (blocked[index]) continue;
        const [cx, cz] = centre(index), distance = Math.hypot(cx - px, cz - pz);
        if (distance < bestDistance) { best = index; bestDistance = distance; }
      }
      if (best >= 0) return best;
    }
    return -1;
  };
  const first = nearestFree(start[0], start[2]), last = nearestFree(gx, gz);
  if (first < 0) return finish([[start[0], start[2]]]);

  // A* over the grid, eight ways, never cutting a blocked corner.
  const cost = new Float64Array(nx * nz).fill(Infinity), parent = new Int32Array(nx * nz).fill(-1);
  const done = new Uint8Array(nx * nz);
  const [lx, lz] = last >= 0 ? centre(last) : [gx, gz];
  const guess = index => { const dx = Math.abs(minX + (index % nx) * cell - lx), dz = Math.abs(minZ + Math.floor(index / nx) * cell - lz); return Math.max(dx, dz) + (Math.SQRT2 - 1) * Math.min(dx, dz); };
  const open = heap();
  cost[first] = 0; open.push(guess(first), first);
  let closest = first, closestDistance = Infinity;
  while (open.size) {
    const current = open.pop();
    if (done[current]) continue;
    done[current] = 1;
    const ix = current % nx, iz = Math.floor(current / nx), distance = Math.hypot(minX + ix * cell - gx, minZ + iz * cell - gz);
    if (distance < closestDistance - EPSILON) { closest = current; closestDistance = distance; }
    if (current === last) break;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dz) continue;
      const jx = ix + dx, jz = iz + dz;
      if (jx < 0 || jz < 0 || jx >= nx || jz >= nz) continue;
      const next = jz * nx + jx;
      if (blocked[next] || done[next] || (dx && dz && (blocked[iz * nx + jx] || blocked[jz * nx + ix]))) continue;
      const step = cost[current] + (dx && dz ? Math.SQRT2 : 1) * cell;
      if (step < cost[next]) { cost[next] = step; parent[next] = current; open.push(step + guess(next), next); }
    }
  }
  const end = done[last] ? last : closest;
  const steps = [];
  for (let index = end; index >= 0; index = parent[index]) steps.unshift(index);
  const corners = steps.map(centre);
  // Exact ends where they are free and in plain sight of the grid route; a mover that starts too
  // close to a box walks straight out of it.
  if (!startFree || clear(rects, start[0], start[2], corners[0][0], corners[0][1])) corners.unshift([start[0], start[2]]);
  if (end === last && goalFree && clear(rects, corners.at(-1)[0], corners.at(-1)[1], gx, gz)) corners.push([gx, gz]);
  // Pull the route tight: from each corner go straight as far as it stays in plain sight,
  // reaching ahead in doubling steps and then narrowing down, so a long route stays quick.
  const seen = (from, to) => clear(rects, corners[from][0], corners[from][1], corners[to][0], corners[to][1]);
  const tight = [corners[0]];
  for (let index = 0, final = corners.length - 1; index < final;) {
    let good = index + 1, step = 1;
    if (seen(index, final)) good = final;
    else {
      while (good + step <= final && seen(index, good + step)) { good += step; step *= 2; }
      for (let low = good + 1, high = Math.min(final, good + step - 1); low <= high;) {
        const middle = (low + high) >> 1;
        if (seen(index, middle)) { good = middle; low = middle + 1; } else high = middle - 1;
      }
    }
    tight.push(corners[good]);
    index = good;
  }
  return finish(tight);
}

/**
 * Where a mover is `distance` along a route from `planRoute` (or a list of `[x, y, z]` points):
 * `{ position, heading, done }`. `heading` turns a figure whose face is on its +z side the way it
 * moves (`rotation={[0, heading, 0]}`); `done` is true once `distance` reaches the route's end.
 */
export function routeAt(route, distance) {
  const points = (Array.isArray(route) ? route : Array.isArray(route?.points) ? route.points : []).map(vector);
  if (!points.length) return { position: [0, 0, 0], heading: 0, done: true };
  let left = Math.max(0, Number(distance) || 0), heading = 0; // Infinity is the route's end
  for (let index = 1; index < points.length; index++) {
    const a = points[index - 1], b = points[index], dx = b[0] - a[0], dz = b[2] - a[2], step = Math.hypot(dx, dz);
    if (step <= EPSILON) continue;
    heading = Math.atan2(dx, dz);
    if (left < step) { const share = left / step; return { position: [a[0] + dx * share, a[1] + (b[1] - a[1]) * share, a[2] + dz * share], heading, done: false }; }
    left -= step;
  }
  return { position: points.at(-1), heading, done: true };
}
