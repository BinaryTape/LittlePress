// A pure, deterministic analysis of a recorded 3D scene trace. It reports three things a model
// can fix in a repair round: a badly framed camera, moving shapes that pass through still ones,
// and labels that are too small (overlapping labels are counted; the scene keeps them apart).
// Nothing here knows what the scene depicts.
import type { UiDiagnostic } from "./types.js";

export interface SceneTraceNode { id: number; tag: string; parent: number | null; attributes: Record<string, string> }
export interface SceneTraceScene { id: number; attributes: Record<string, string>; nodes: SceneTraceNode[] }
export type SceneTraceChange =
  | { frame: number; id: number; name: string; value: string | null }
  | { frame: number; id: number; added: { tag: string; parent: number | null; attributes: Record<string, string> } }
  | { frame: number; id: number; removed: true };
export interface SceneTrace { frameMs: number; first: SceneTraceScene[]; last: SceneTraceScene[]; changes: SceneTraceChange[]; truncated: boolean }

export interface SceneReportOptions {
  /** Width in pixels the view is measured at. Defaults to 688, the view on a 720px-wide screen. */
  sceneWidthPx?: number;
}
export interface SceneMetrics {
  scenes: number;
  /** Share of the view (0..1) the content spans along its larger axis, or null when unknown. */
  fill: number | null;
  /** Share (0..1) of the content's projected area outside the starting view, or null. */
  cutOff: number | null;
  passThroughs: number;
  labels: number;
  labelOverlaps: number;
  smallLabels: number;
}

type Vec = [number, number, number];
interface Mat { r: number[]; t: Vec }
interface Box { lo: Vec; hi: Vec }
interface Item extends Box { key: string; nodeId: number; geometry: string; name: string; color: string; flat: boolean; solid: boolean; loose: boolean; faint: boolean }
type State = Map<number, SceneTraceNode>;

const FLAT = new Set(["plane", "grid", "circle", "ring"]);
const MAX_INSTANCES = 2048;
const MAX_FRAMES = 1500;
const MAX_LABELS = 400;
// The replay is bounded by counted work, not time, so a report is the same on every machine: shapes
// looked at over all frames, and mover-obstacle pairs compared. What was found by then is reported.
const MAX_REPLAY_ITEMS = 300_000;
const MAX_REPLAY_PAIRS = 10_000_000;
// A shape turned off the axes fills little of its world box; past this ratio the box says nothing
// about what the shape touches.
const LOOSE = 3;
const MAX_MESSAGE = 400;
const EPS = 1e-6;

const finite = (value: number): number => (Number.isFinite(value) ? value : 0);
const nums = (text: string | undefined): number[] => (text ? text.split(/[\s,]+/).filter(Boolean).map(part => finite(Number(part))) : []);
function vec(text: string | undefined, fallback: Vec): Vec {
  const values = nums(text);
  return values.length ? [values[0] ?? fallback[0], values[1] ?? fallback[1], values[2] ?? fallback[2]] : fallback;
}
const fixed = (value: number): string => { const text = value.toFixed(1); return text === "-0.0" ? "0.0" : text; };
const point = (p: Vec): string => `(${fixed(p[0])}, ${fixed(p[1])}, ${fixed(p[2])})`;
const cap = (message: string): string => (message.length <= MAX_MESSAGE ? message : `${message.slice(0, MAX_MESSAGE - 3)}...`);
const clip = (text: string, length = 24): string => { const chars = Array.from(text); return chars.length <= length ? text : `${chars.slice(0, length - 1).join("")}...`; };
const round = (value: number, places = 4): number => Math.round(value * 10 ** places) / 10 ** places;

// ----- Transforms -----

const IDENTITY: Mat = { r: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };
/** T · R(Euler XYZ, as three.js) · S as a linear part (row-major 3x3) and a translation. */
function localMatrix(attributes: Record<string, string>): Mat {
  const p = vec(attributes.position, [0, 0, 0]);
  const [x, y, z] = vec(attributes.rotation, [0, 0, 0]);
  const s = vec(attributes.scale, [1, 1, 1]);
  const a = Math.cos(x), b = Math.sin(x), c = Math.cos(y), d = Math.sin(y), e = Math.cos(z), f = Math.sin(z);
  const rotation = [c * e, -c * f, d, a * f + b * e * d, a * e - b * f * d, -b * c, b * f - a * e * d, b * e + a * f * d, a * c];
  return { r: rotation.map((value, index) => value * s[index % 3]!), t: p };
}
function multiply(parent: Mat, child: Mat): Mat {
  const r: number[] = [];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r.push(parent.r[i * 3]! * child.r[j]! + parent.r[i * 3 + 1]! * child.r[3 + j]! + parent.r[i * 3 + 2]! * child.r[6 + j]!);
  return { r, t: apply(parent, child.t) };
}
function apply(m: Mat, p: Vec): Vec {
  return [0, 1, 2].map(i => m.r[i * 3]! * p[0] + m.r[i * 3 + 1]! * p[1] + m.r[i * 3 + 2]! * p[2] + m.t[i]!) as Vec;
}
function transformBox(m: Mat, center: Vec, half: Vec): Box {
  const lo: Vec = [Infinity, Infinity, Infinity], hi: Vec = [-Infinity, -Infinity, -Infinity];
  for (let corner = 0; corner < 8; corner++) {
    const q = apply(m, [center[0] + (corner & 1 ? half[0] : -half[0]), center[1] + (corner & 2 ? half[1] : -half[1]), center[2] + (corner & 4 ? half[2] : -half[2])]);
    for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i]!, q[i]!); hi[i] = Math.max(hi[i]!, q[i]!); }
  }
  return { lo, hi };
}
const extent = (box: Box): Vec => [box.hi[0] - box.lo[0], box.hi[1] - box.lo[1], box.hi[2] - box.lo[2]];
const centerOf = (box: Box): Vec => [(box.lo[0] + box.hi[0]) / 2, (box.lo[1] + box.hi[1]) / 2, (box.lo[2] + box.hi[2]) / 2];
const sameBox = (a: Box, b: Box): boolean => [0, 1, 2].every(i => Math.abs(a.lo[i]! - b.lo[i]!) < EPS && Math.abs(a.hi[i]! - b.hi[i]!) < EPS);
const overlapOn = (a: Box, b: Box, axis: number): number => Math.min(a.hi[axis]!, b.hi[axis]!) - Math.max(a.lo[axis]!, b.lo[axis]!);

/** Full local extents of a geometry as the scene module builds it (plane in XY, grid in XZ). */
function geometrySize(geometry: string, args: number[]): Vec {
  const a = (index: number): number | undefined => args[index];
  switch (geometry) {
    case "box": { const w = a(0) ?? 1; return [w, a(1) ?? w, a(2) ?? w]; }
    case "cylinder": { const top = a(0) ?? 0.5, width = 2 * Math.max(top, a(1) ?? top); return [width, a(2) ?? 1, width]; }
    case "cone": { const width = 2 * (a(0) ?? 0.5); return [width, a(1) ?? 1, width]; }
    case "torus": { const r = a(0) ?? 0.5, t = a(1) ?? 0.15; return [2 * (r + t), 2 * (r + t), 2 * t]; }
    case "plane": { const w = a(0) ?? 1; return [w, a(1) ?? w, 0]; }
    case "circle": { const w = 2 * (a(0) ?? 0.5); return [w, w, 0]; }
    case "ring": { const w = 2 * (a(1) ?? 0.5); return [w, w, 0]; }
    case "grid": { const w = a(0) ?? 10; return [w, 0, w]; }
    default: { const w = 2 * (a(0) ?? 0.5); return [w, w, w]; } // sphere and the polyhedra
  }
}

// ----- Scene state -----

function cloneState(scene: SceneTraceScene): State {
  const state: State = new Map();
  for (const node of scene.nodes) state.set(node.id, { id: node.id, tag: node.tag, parent: node.parent, attributes: { ...node.attributes } });
  return state;
}
function applyChange(state: State, sceneId: number, change: SceneTraceChange): void {
  if ("added" in change) {
    const { parent } = change.added;
    if (parent === null || parent === sceneId || state.has(parent)) state.set(change.id, { id: change.id, tag: change.added.tag, parent, attributes: { ...change.added.attributes } });
  } else if ("removed" in change) {
    state.delete(change.id);
  } else {
    const node = state.get(change.id);
    if (!node) return;
    if (change.value === null) delete node.attributes[change.name];
    else node.attributes[change.name] = change.value;
  }
}

interface World { m: Mat; hidden: boolean }
/** World transforms of one state. A node under a removed or unknown parent has no world. */
class Evaluator {
  private readonly memo = new Map<number, World | null>();
  constructor(readonly state: State, readonly sceneId: number, private readonly cache: Map<number, { sig: string; items: Item[] }>) {}

  world(id: number, depth = 0): World | null {
    if (this.memo.has(id)) return this.memo.get(id)!;
    const node = this.state.get(id);
    let result: World | null = null;
    if (node && depth < 64) {
      const own = localMatrix(node.attributes), hidden = node.attributes.hidden !== undefined;
      if (node.parent === null || node.parent === this.sceneId) result = { m: own, hidden };
      else {
        const parent = this.world(node.parent, depth + 1);
        if (parent) result = { m: multiply(parent.m, own), hidden: hidden || parent.hidden };
      }
    }
    this.memo.set(id, result);
    return result;
  }
  parentMatrix(node: SceneTraceNode): Mat | null {
    if (node.parent === null || node.parent === this.sceneId) return IDENTITY;
    return this.world(node.parent)?.m ?? null;
  }
  ancestors(id: number): number[] {
    const out: number[] = [];
    for (let node = this.state.get(id), guard = 0; node && guard < 64; node = node.parent === null ? undefined : this.state.get(node.parent), guard++) out.push(node.id);
    return out;
  }
  private signature(id: number): string {
    const parts: string[] = [];
    for (const ancestor of this.ancestors(id)) {
      const a = this.state.get(ancestor)!.attributes;
      parts.push(`${a.hidden ?? ""}|${a.position ?? ""}|${a.rotation ?? ""}|${a.scale ?? ""}`);
    }
    const a = this.state.get(id)!.attributes;
    return `${parts.join("/")}#${a.geometry ?? ""}|${a.args ?? ""}|${a.instances ?? ""}|${a.opacity ?? ""}|${a.wireframe ?? ""}|${a.name ?? ""}|${a.color ?? ""}`;
  }

  /** Visible meshes and mesh instances as world boxes. */
  items(): Item[] {
    const out: Item[] = [];
    for (const node of this.state.values()) {
      if (node.tag !== "lp-mesh" && node.tag !== "lp-instanced-mesh") continue;
      const sig = this.signature(node.id), cached = this.cache.get(node.id);
      if (cached && cached.sig === sig) { out.push(...cached.items); continue; }
      const world = this.world(node.id), items: Item[] = [];
      if (world && !world.hidden) {
        const geometry = node.attributes.geometry ?? "box", size = geometrySize(geometry, nums(node.attributes.args));
        const half: Vec = [size[0] / 2, size[1] / 2, size[2] / 2];
        const [a, b, c, d, e, f, g, h, i] = world.m.r as [number, number, number, number, number, number, number, number, number];
        const scaled = Math.abs(a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g));
        // A wireframe or a shape fainter than 0.3 is seen through; the runtime lets movers pass it too.
        const wire = node.attributes.wireframe, faint = (wire !== undefined && wire !== "false") || Number(node.attributes.opacity ?? 1) < 0.3;
        const make = (key: string, box: Box, own: Vec): Item => {
          const flat = FLAT.has(geometry), ext = extent(box);
          const solid = !flat && Math.max(ext[0], ext[1], ext[2]) > 0 && ext[1] >= 0.05 * Math.max(ext[0], ext[2]);
          const volume = scaled * 8 * own[0] * own[1] * own[2], loose = volume > 0 && ext[0] * ext[1] * ext[2] > LOOSE * volume;
          return { ...box, key, nodeId: node.id, geometry, name: node.attributes.name ?? "", color: node.attributes.color ?? "", flat, solid, loose, faint };
        };
        if (node.tag === "lp-mesh") items.push(make(String(node.id), transformBox(world.m, [0, 0, 0], half), half));
        else {
          const values = nums(node.attributes.instances), count = Math.min(Math.floor(values.length / 9), MAX_INSTANCES);
          for (let i = 0; i < count; i++) {
            const v = values.slice(i * 9, i * 9 + 9), own = [half[0] * v[3]!, half[1] * v[4]!, half[2] * v[5]!].map(Math.abs) as Vec;
            items.push(make(`${node.id}:${i}`, transformBox(world.m, [v[0]!, v[1]!, v[2]!], own), own));
          }
        }
      }
      this.cache.set(node.id, { sig, items });
      out.push(...items);
    }
    return out;
  }
}

// ----- Camera -----

interface Camera { position: Vec; forward: Vec; right: Vec; up: Vec; tan: number; aspect: number; distance: number; target: Vec }
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec): number => Math.hypot(a[0], a[1], a[2]);
function makeCamera(scene: SceneTraceScene, widthPx: number): Camera | null {
  const position = vec(scene.attributes["camera-position"], [4, 3, 6]), target = vec(scene.attributes["camera-target"], [0, 0, 0]);
  const delta: Vec = [target[0] - position[0], target[1] - position[1], target[2] - position[2]], distance = norm(delta);
  if (distance < EPS) return null;
  const forward: Vec = [delta[0] / distance, delta[1] / distance, delta[2] / distance];
  let right = cross(forward, [0, 1, 0]);
  right = norm(right) < 1e-6 ? [1, 0, 0] : [right[0] / norm(right), right[1] / norm(right), right[2] / norm(right)];
  const height = Number(scene.attributes.height), fovValue = Number(scene.attributes.fov);
  const h = Number.isFinite(height) && height > 0 ? height : 300, fov = Number.isFinite(fovValue) && fovValue > 0 && fovValue < 180 ? fovValue : 50;
  return { position, forward, right, up: cross(right, forward), tan: Math.tan((fov * Math.PI) / 360), aspect: widthPx / h, distance, target };
}
/** Normalised device coordinates of a point, or null when it is not in front of the camera. */
function project(camera: Camera, p: Vec): { x: number; y: number; depth: number } | null {
  const d: Vec = [p[0] - camera.position[0], p[1] - camera.position[1], p[2] - camera.position[2]], depth = dot(d, camera.forward);
  if (depth <= 0.1) return null;
  return { x: dot(d, camera.right) / (depth * camera.tan * camera.aspect), y: dot(d, camera.up) / (depth * camera.tan), depth };
}
const corners = (box: Box): Vec[] => [0, 1, 2, 3, 4, 5, 6, 7].map(c => [c & 1 ? box.hi[0] : box.lo[0], c & 2 ? box.hi[1] : box.lo[1], c & 4 ? box.hi[2] : box.lo[2]] as Vec);

// ----- Framing -----

interface Framing { fill: number; cutOff: number; diagnostic: UiDiagnostic | null }
// The authoring guide's rule: at the default fov of 50, about 1.3 times the content's largest size.
const FIT_DISTANCE = 1.3 * Math.tan((50 * Math.PI) / 360);
function framing(items: Item[], anchors: Vec[], camera: Camera): Framing | null {
  const solids = items.filter(item => item.solid);
  const subject: Box[] = [...(solids.length ? solids : items), ...anchors.map(anchor => ({ lo: anchor, hi: anchor }))];
  const lo: Vec = [Infinity, Infinity, Infinity], hi: Vec = [-Infinity, -Infinity, -Infinity];
  const grow = (p: Vec): void => { for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i]!, p[i]!); hi[i] = Math.max(hi[i]!, p[i]!); } };
  for (const item of subject) { grow(item.lo); grow(item.hi); }
  if (!Number.isFinite(lo[0])) return null;
  const middle = centerOf({ lo, hi }), size = Math.max(...extent({ lo, hi }));
  if (size < EPS) return null; // a single point has no framing
  // Each shape is projected on its own: the corners of one box drawn around everything can sit
  // right beside the camera while every shape is in view.
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, cut = 0;
  for (const item of subject) {
    const projected = corners(item).map(corner => project(camera, corner));
    const front = projected.filter((p): p is { x: number; y: number; depth: number } => p !== null);
    if (front.length < projected.length) { cut += project(camera, centerOf(item)) ? 0.5 : 1; continue; }
    const xs = front.map(p => p.x), ys = front.map(p => p.y);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    minX = Math.min(minX, x0); maxX = Math.max(maxX, x1); minY = Math.min(minY, y0); maxY = Math.max(maxY, y1);
    const area = (x1 - x0) * (y1 - y0);
    const inside = Math.max(0, Math.min(x1, 1) - Math.max(x0, -1)) * Math.max(0, Math.min(y1, 1) - Math.max(y0, -1));
    cut += area > EPS ? 1 - inside / area : Math.max(Math.abs(x0), Math.abs(y0)) <= 1 ? 0 : 1;
  }
  const clippedSpan = (min: number, max: number): number => Math.max(0, Math.min(max, 1) - Math.max(min, -1)) / 2;
  const fill = Number.isFinite(minX) ? Math.max(clippedSpan(minX, maxX), clippedSpan(minY, maxY)) : 0;
  const cutOff = cut / subject.length;
  const centre = project(camera, middle);
  const off = !centre || Math.max(Math.abs(centre.x), Math.abs(centre.y)) > 0.5;
  const parts: string[] = [];
  if (fill < 0.35) parts.push(`the content fills only ${Math.round(fill * 100)}% of the view`);
  if (cutOff > 0.1) parts.push(`about ${Math.round(cutOff * 100)}% of the content is outside the starting view`);
  if (off) parts.push("the camera does not look at the content's centre");
  const metrics = { fill: round(fill), cutOff: round(cutOff) };
  if (!parts.length) return { ...metrics, diagnostic: null };
  // Keep the side the camera looks from, raised to at least 30 degrees above the ground.
  const away: Vec = [camera.position[0] - camera.target[0], camera.position[1] - camera.target[1], camera.position[2] - camera.target[2]];
  const flat = Math.hypot(away[0], away[2]), heading = flat > EPS ? [away[0] / flat, away[2] / flat] : [0, 1];
  const rise = Math.max(Math.atan2(away[1], flat), Math.PI / 6);
  const distance = (size * FIT_DISTANCE) / camera.tan;
  const position: Vec = [middle[0] + heading[0]! * Math.cos(rise) * distance, middle[1] + Math.sin(rise) * distance, middle[2] + heading[1]! * Math.cos(rise) * distance];
  return { ...metrics, diagnostic: warning("SCENE_FRAMING", `The 3D view frames its content badly: ${parts.join("; ")}. The content is ${fixed(size)} units across with its centre at ${point(middle)}: aim the camera target there and put the camera about ${fixed(distance)} units away, for example at ${point(position)}.`) };
}

function warning(code: string, message: string): UiDiagnostic {
  return { severity: "warning", phase: "scene", code, line: 1, column: 1, message: cap(message) };
}

// Drawn things whose extent is not known here: with one in view, the solids are not the whole subject.
const UNMEASURED = new Set(["lp-surface3d", "lp-points3d", "lp-ocean3d", "lp-flock3d"]);
/** Whether the solids are only part of what the scene shows: markers on a surface, a cloud of points or a line plot. */
function partOfMore(evaluator: Evaluator, items: Item[]): boolean {
  const largest = (boxes: Box[]): number => {
    let size = 0;
    for (let axis = 0; axis < 3; axis++) {
      let lo = Infinity, hi = -Infinity;
      for (const box of boxes) { lo = Math.min(lo, box.lo[axis]!); hi = Math.max(hi, box.hi[axis]!); }
      size = Math.max(size, hi - lo);
    }
    return size;
  };
  const lines: Box[] = [];
  for (const node of evaluator.state.values()) {
    if (!UNMEASURED.has(node.tag) && node.tag !== "lp-line3d") continue;
    const world = evaluator.world(node.id);
    if (!world || world.hidden) continue;
    if (node.tag !== "lp-line3d") return true;
    const values = nums(node.attributes.points);
    for (let i = 0; i + 2 < values.length; i += 3) { const at = apply(world.m, [values[i]!, values[i + 1]!, values[i + 2]!]); lines.push({ lo: at, hi: at }); }
  }
  return lines.length > 0 && largest(items.filter(item => item.solid)) < 0.5 * largest(lines);
}

// ----- Pass-through -----

/** The scene at the end of one frame: items, the parent links, and the `transition` of every node changed in it. */
interface Snapshot { frame: number; changed: Map<number, number>; items: Map<string, Item>; parents: Map<number, number | null> }
function chain(parents: Map<number, number | null>, id: number): number[] {
  const out: number[] = [];
  for (let current: number | null | undefined = id, guard = 0; current !== null && current !== undefined && parents.has(current) && guard < 64; current = parents.get(current), guard++) out.push(current);
  return out;
}
const describe = (item: Item, box: Box): string => {
  const label = item.name ? `"${clip(item.name)}"` : `the ${item.color ? `${clip(item.color, 12)} ` : ""}${item.geometry}`;
  return `${label} at ${point(centerOf(box))}`;
};
function passThroughs(sceneId: number, first: State, changes: SceneTraceChange[], frameMs: number): { count: number; examples: string[] } {
  const cache = new Map<number, { sig: string; items: Item[] }>();
  const state = cloneState({ id: sceneId, attributes: {}, nodes: [...first.values()] });
  const snapshot = (frame: number, changedIds: Set<number>): Snapshot => {
    const evaluator = new Evaluator(state, sceneId, cache);
    const changed = new Map<number, number>();
    for (const id of changedIds) changed.set(id, finite(Number(state.get(id)?.attributes.transition)));
    return { frame, changed, items: new Map(evaluator.items().map(item => [item.key, item])), parents: new Map([...state.values()].map(node => [node.id, node.parent])) };
  };
  const snapshots: Snapshot[] = [snapshot(0, new Set())];
  let looked = snapshots[0]!.items.size;
  const ordered = changes.map((change, index) => ({ change, index })).sort((a, b) => a.change.frame - b.change.frame || a.index - b.index);
  for (let i = 0; i < ordered.length && snapshots.length <= MAX_FRAMES && looked < MAX_REPLAY_ITEMS;) {
    const frame = ordered[i]!.change.frame, changed = new Set<number>();
    for (; i < ordered.length && ordered[i]!.change.frame === frame; i++) { applyChange(state, sceneId, ordered[i]!.change); changed.add(ordered[i]!.change.id); }
    snapshots.push(snapshot(frame, changed));
    looked += snapshots.at(-1)!.items.size;
  }
  if (snapshots.length < 2) return { count: 0, examples: [] };

  // Movers change their box during the replay; obstacles are solid, not see-through, and never change.
  const initial = snapshots[0]!.items, keys = new Set<string>();
  for (const s of snapshots) for (const key of s.items.keys()) keys.add(key);
  const movers = new Set<string>(), obstacles: Item[] = [];
  for (const key of keys) {
    const boxes = snapshots.map(s => s.items.get(key));
    const present = boxes.filter((b): b is Item => b !== undefined);
    const moves = present.some(b => !sameBox(b, present[0]!));
    if (moves) movers.add(key);
    else if (present.length === snapshots.length && present[0]!.solid && !present[0]!.loose && !present[0]!.faint) obstacles.push(present[0]!);
  }
  if (!movers.size || !obstacles.length) return { count: 0, examples: [] };

  const related = (parents: Map<number, number | null>, a: number, b: number): boolean => a === b || chain(parents, a).includes(b) || chain(parents, b).includes(a);
  const seen = new Set<string>(), examples: string[] = [];
  const startsInside = (moverKey: string, obstacle: Item): boolean => {
    const m = initial.get(moverKey);
    return !!m && [0, 1, 2].every(axis => overlapOn(m, obstacle, axis) > 0);
  };
  let pairs = 0;
  for (let s = 1; s < snapshots.length && pairs < MAX_REPLAY_PAIRS; s++) {
    const now = snapshots[s]!, before = snapshots[s - 1]!;
    for (const key of movers) {
      const item = now.items.get(key);
      if (!item || !item.solid || item.loose) continue;
      if (pairs >= MAX_REPLAY_PAIRS) break;
      const previous = before.items.get(key);
      if (previous && sameBox(previous, item)) continue;
      // The display animates a change on a node (or an ancestor) that has a transition in a straight line.
      let transition = 0;
      for (const id of chain(now.parents, item.nodeId)) transition = Math.max(transition, now.changed.get(id) ?? 0);
      const ext = extent(item);
      const probes: { box: Box; at: number }[] = [{ box: item, at: 0 }];
      if (previous && transition > 0) {
        const c0 = centerOf(previous), c1 = centerOf(item), e0 = extent(previous);
        const horizontal = Math.min(ext[0], ext[2]) > EPS ? Math.min(ext[0], ext[2]) : Math.max(ext[0], ext[2]);
        const step = Math.max(0.25 * horizontal, EPS), samples = Math.min(50, Math.max(1, Math.ceil(norm([c1[0] - c0[0], c1[1] - c0[1], c1[2] - c0[2]]) / step)));
        for (let k = 1; k <= samples; k++) {
          const t = k / samples, c = [0, 1, 2].map(i => c0[i]! + (c1[i]! - c0[i]!) * t), h = [0, 1, 2].map(i => (e0[i]! + (ext[i]! - e0[i]!) * t) / 2);
          probes.push({ box: { lo: [0, 1, 2].map(i => c[i]! - h[i]!) as Vec, hi: [0, 1, 2].map(i => c[i]! + h[i]!) as Vec }, at: t });
        }
      }
      // The box around the whole step: most obstacles are nowhere near it.
      const way: Box = { lo: [...item.lo], hi: [...item.hi] };
      for (const { box } of probes) for (let i = 0; i < 3; i++) { way.lo[i] = Math.min(way.lo[i]!, box.lo[i]!); way.hi[i] = Math.max(way.hi[i]!, box.hi[i]!); }
      pairs += obstacles.length;
      for (const obstacle of obstacles) {
        if (way.hi[0] <= obstacle.lo[0] || way.lo[0] >= obstacle.hi[0] || way.hi[2] <= obstacle.lo[2] || way.lo[2] >= obstacle.hi[2] || way.hi[1] <= obstacle.lo[1] || way.lo[1] >= obstacle.hi[1]) continue;
        pairs += probes.length;
        const pair = `${item.nodeId}>${obstacle.nodeId}`;
        if (seen.has(pair) || related(now.parents, item.nodeId, obstacle.nodeId) || startsInside(key, obstacle)) continue;
        const probe = probes.find(p => [0, 1, 2].every(axis => overlapOn(p.box, obstacle, axis) > 0.25 * ext[axis]!));
        if (!probe) continue;
        seen.add(pair);
        if (examples.length < 3) {
          const size = extent(obstacle), time = (now.frame * frameMs) / 1000 + probe.at * transition;
          examples.push(`${describe(item, probe.box)} enters ${describe(obstacle, obstacle)} (size ${size.map(fixed).join("×")}) at ${time.toFixed(1)} s`);
        }
      }
    }
  }
  return { count: seen.size, examples };
}

// ----- Labels -----

const isWide = (code: number): boolean =>
  (code >= 0x1100 && code <= 0x115f) || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff) ||
  (code >= 0xfe30 && code <= 0xfe6f) || (code >= 0xff00 && code <= 0xff60) || (code >= 0xffe0 && code <= 0xffe6);
interface Placed { text: string; size: number; x0: number; y0: number; x1: number; y1: number }

function placeLabels(evaluator: Evaluator, camera: Camera, widthPx: number, heightPx: number): Placed[] {
  const placed: Placed[] = [];
  for (const node of evaluator.state.values()) {
    if (node.tag !== "lp-label3d") continue;
    const text = node.attributes.text ?? "", world = evaluator.world(node.id);
    if (!text.trim() || !world || world.hidden) continue;
    const ndc = project(camera, world.m.t);
    if (!ndc || Math.abs(ndc.x) > 1 || Math.abs(ndc.y) > 1) continue;
    const sizeValue = Number(node.attributes.size);
    const size = Math.min(40, Math.max(8, node.attributes.size !== undefined && Number.isFinite(sizeValue) ? sizeValue : 13));
    let width = 8;
    for (const char of text) width += isWide(char.codePointAt(0)!) ? size : 0.6 * size;
    const height = 1.4 * size + 4, cx = ((ndc.x + 1) / 2) * widthPx, cy = ((1 - ndc.y) / 2) * heightPx;
    placed.push({ text, size, x0: cx - width / 2, x1: cx + width / 2, y0: cy - height / 2, y1: cy + height / 2 });
    if (placed.length >= MAX_LABELS) break;
  }
  return placed;
}

// ----- Report -----

const withNodes = (scenes: SceneTraceScene[]): number[] => scenes.flatMap((scene, index) => (scene.nodes.length ? [index] : []));

/** Turns a recorded scene trace into at most one warning per concern, plus numbers for evaluation. */
const SHAPE_TAGS = new Set(["lp-mesh", "lp-instanced-mesh", "lp-group3d"]);
/** Whether a shape or group changes position during the trace: 2.3.0 keeps such movers out of still shapes. */
export function movesShapes(trace: SceneTrace): boolean {
  const shapes = new Set<number>();
  for (const scene of trace.first) for (const node of scene.nodes) if (SHAPE_TAGS.has(node.tag)) shapes.add(node.id);
  for (const change of trace.changes) {
    if ("added" in change) { if (SHAPE_TAGS.has(change.added.tag)) shapes.add(change.id); }
    else if ("name" in change && change.name === "position" && shapes.has(change.id)) return true;
  }
  return false;
}

export function sceneReport(trace: SceneTrace, options: SceneReportOptions = {}): { diagnostics: UiDiagnostic[]; metrics: SceneMetrics } {
  const metrics: SceneMetrics = { scenes: 0, fill: null, cutOff: null, passThroughs: 0, labels: 0, labelOverlaps: 0, smallLabels: 0 };
  const diagnostics: UiDiagnostic[] = [];
  const candidates = withNodes(trace.first ?? []);
  metrics.scenes = candidates.length;
  if (!candidates.length) return { diagnostics, metrics };
  const widthPx = options.sceneWidthPx !== undefined && options.sceneWidthPx > 0 ? options.sceneWidthPx : 688;
  const scene = trace.first[candidates[0]!]!;
  const startState = cloneState(scene);
  const cache = new Map<number, { sig: string; items: Item[] }>();

  // Framing, at the first frame.
  const startEvaluator = new Evaluator(startState, scene.id, cache);
  const camera = makeCamera(scene, widthPx);
  if (camera) {
    const anchors: Vec[] = [];
    for (const node of startState.values()) {
      if (node.tag !== "lp-label3d" || !(node.attributes.text ?? "").trim()) continue;
      const world = startEvaluator.world(node.id);
      if (world && !world.hidden) anchors.push(world.m.t);
    }
    const items = startEvaluator.items(), result = partOfMore(startEvaluator, items) ? null : framing(items, anchors, camera);
    if (result) {
      metrics.fill = result.fill;
      metrics.cutOff = result.cutOff;
      if (result.diagnostic) diagnostics.push(result.diagnostic);
    }
  }

  // Pass-through, replayed from the first frame.
  const moves = passThroughs(scene.id, startState, trace.changes ?? [], trace.frameMs);
  metrics.passThroughs = moves.count;
  if (moves.count) {
    const more = moves.count > moves.examples.length ? ` (${moves.count} pairs in total)` : "";
    // The advice goes before the examples, so the length cap cuts examples, not advice.
    diagnostics.push(warning("SCENE_PASS_THROUGH", `Moving shapes pass through still shapes${more}. Leave \`collide\` on, so the scene steers movers around still shapes, and move them along the ground; for your own way, plan it with \`planRoute(from, to, { around: [{ position, size }, ...] })\` and place the mover at \`routeAt(route, distance).position\`. Seen: ${moves.examples.join("; ")}.`));
  }

  // Labels, at the last frame.
  const lastScene = trace.last?.find(candidate => candidate.id === scene.id && candidate.nodes.length) ?? trace.last?.[candidates[0]!] ?? scene;
  const lastCamera = makeCamera(lastScene, widthPx);
  if (lastCamera) {
    const heightValue = Number(lastScene.attributes.height), heightPx = Number.isFinite(heightValue) && heightValue > 0 ? heightValue : 300;
    const placed = placeLabels(new Evaluator(cloneState(lastScene), lastScene.id, new Map()), lastCamera, widthPx, heightPx);
    const pairs: [Placed, Placed][] = [];
    for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) {
      const a = placed[i]!, b = placed[j]!;
      const inter = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
      const smaller = Math.min((a.x1 - a.x0) * (a.y1 - a.y0), (b.x1 - b.x0) * (b.y1 - b.y0));
      if (inter > 0.3 * smaller) pairs.push([a, b]);
    }
    const small = placed.filter(label => label.size < 13);
    metrics.labels = placed.length;
    // Overlaps are only counted: the 2.3.0 scene moves or fades a name that would cover another.
    metrics.labelOverlaps = pairs.length;
    metrics.smallLabels = small.length;
    const parts: string[] = [];
    if (small.length) parts.push(`${small.length} label${small.length === 1 ? " is" : "s are"} smaller than size 13, for example ${small.slice(0, 3).map(label => `"${clip(label.text, 16)}" (${label.size})`).join(", ")}; use size 13 or more`);
    if (parts.length) diagnostics.push(warning("SCENE_LABELS", `Labels are hard to read: ${parts.join("; ")}.`));
  }
  return { diagnostics, metrics };
}
