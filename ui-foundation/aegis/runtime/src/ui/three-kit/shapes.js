// Modelling tools: geometry with bevels, smooth hulls, tubes, ribbons and land. They draw nothing in particular.
import { BufferGeometry, CatmullRomCurve3, CylinderGeometry, ExtrudeGeometry, Float32BufferAttribute, LatheGeometry, Mesh, Path, PlaneGeometry, Shape, TubeGeometry, Vector2, Vector3 } from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { material } from './materials.js';

export const point = p => (Array.isArray(p) ? new Vector3(p[0] ?? 0, p[1] ?? 0, p[2] ?? 0) : new Vector3(p.x ?? 0, p.y ?? 0, p.z ?? 0));
const flat = p => (Array.isArray(p) ? new Vector2(p[0], p[1]) : new Vector2(p.x, p.y));

/** Turns a closed shape right side out, whichever way round its points were given. */
function outward(geometry) {
  const p = geometry.attributes.position, index = geometry.index, n = index ? index.count : p.count, a = new Vector3(), b = new Vector3(), c = new Vector3(); let volume = 0;
  const at = i => (index ? index.getX(i) : i);
  for (let i = 0; i < n; i += 3) volume += a.fromBufferAttribute(p, at(i)).dot(b.fromBufferAttribute(p, at(i + 1)).cross(c.fromBufferAttribute(p, at(i + 2))));
  if (volume >= 0 || !index) return geometry;
  for (let i = 0; i < n; i += 3) { const k = index.getX(i); index.setX(i, index.getX(i + 1)); index.setX(i + 1, k); }
  const normal = geometry.attributes.normal; for (let i = 0; i < normal.count; i++) normal.setXYZ(i, -normal.getX(i), -normal.getY(i), -normal.getZ(i));
  return geometry;
}

function box(width = 1, height = 1, depth = 1, bevel = Math.min(width, height, depth) * 0.06) {
  return new RoundedBoxGeometry(width, height, depth, 3, Math.max(0.0001, Math.min(bevel, width / 2.01, height / 2.01, depth / 2.01)));
}
/** Upright, centred. `top` is another radius for a cone; `bevel` rounds both rims. */
function cylinder(radius = 0.5, height = 1, { top = radius, bevel = Math.min(radius, height) * 0.05, sides = 48 } = {}) {
  if (sides < 12 || bevel <= 0) return new CylinderGeometry(top, radius, height, sides);
  const h = height / 2, points = [[0, -h]], b = Math.min(bevel, h);
  if (radius > b) for (let i = 0; i <= 3; i++) { const a = (i / 3) * Math.PI / 2; points.push([radius - b + Math.sin(a) * b, -h + b - Math.cos(a) * b]); } else points.push([radius, -h]);
  if (top > b) for (let i = 0; i <= 3; i++) { const a = (i / 3) * Math.PI / 2; points.push([top - b + Math.cos(a) * b, h - b + Math.sin(a) * b]); } else points.push([Math.max(top, 0.0001), h]);
  points.push([0, h]); return creased(new LatheGeometry(points.map(flat), sides));
}
/** Keeps the flat ends of a turned shape flat: rings on the axis take the normal of their face. */
function creased(geometry) { return outward(geometry); }

/** A flat outline `[[x, y], ...]` given thickness along z, centred on z = 0. `smooth` bends the outline through its points. */
function extrude(points, depth = 1, { bevel = 0.02, smooth = false, holes = [] } = {}) {
  const trace = (target, list) => { const all = list.map(flat); target.moveTo(all[0].x, all[0].y); if (smooth) target.splineThru([...all.slice(1), all[0]]); else { for (const p of all.slice(1)) target.lineTo(p.x, p.y); target.closePath(); } return target; };
  const outline = trace(new Shape(), points), b = Math.max(0, Math.min(bevel, depth / 2.01)); for (const hole of holes) outline.holes.push(trace(new Path(), hole));
  return new ExtrudeGeometry(outline, { depth: depth - b * 2, bevelEnabled: b > 0, bevelSize: b, bevelOffset: -b, bevelThickness: b, bevelSegments: 3, curveSegments: 12 }).translate(0, 0, b - depth / 2);
}
/** A profile `[[radius, y], ...]` turned round the y axis. */
function lathe(points, sides = 64) { return outward(new LatheGeometry(points.map(p => { const v = flat(p); v.x = Math.max(0, v.x); return v; }), sides)); }
/** A round bar along points; `closed` joins its ends. */
function tube(points, radius = 0.05, { closed = false, sides = 12, smooth = true } = {}) {
  const curve = new CatmullRomCurve3(points.map(point), closed, smooth ? 'centripetal' : 'catmullrom', smooth ? 0.5 : 0.01);
  return new TubeGeometry(curve, Math.min(600, Math.max(12, points.length * 10)), radius, sides, closed);
}
/**
 * A smooth hull through cross-sections `{ z, y, x, width, height, round }`: `round` 1 is an ellipse, 0 nearly a box.
 */
function loft(sections, { around = 40, smooth = 6 } = {}) {
  const list = sections.map(s => ({ z: s.z ?? 0, x: s.x ?? 0, y: s.y ?? 0, width: Math.max(0.0001, s.width ?? 1), height: Math.max(0.0001, s.height ?? s.width ?? 1), round: s.round ?? 1 })).sort((a, b) => a.z - b.z), rows = [];
  const between = (key, i, k) => { const p0 = list[Math.max(0, i - 1)][key], p1 = list[i][key], p2 = list[i + 1][key], p3 = list[Math.min(list.length - 1, i + 2)][key], v = 0.5 * (2 * p1 + (p2 - p0) * k + (2 * p0 - 5 * p1 + 4 * p2 - p3) * k * k + (3 * p1 - p0 - 3 * p2 + p3) * k * k * k); return Math.min(Math.max(p1, p2), Math.max(Math.min(p1, p2), v)); };
  for (let i = 0; i < list.length - 1; i++) for (let s = 0; s < smooth; s++) { const k = s / smooth, row = { z: list[i].z + (list[i + 1].z - list[i].z) * k }; for (const key of ['x', 'y', 'width', 'height', 'round']) row[key] = between(key, i, k); rows.push(row); }
  rows.push(list[list.length - 1]);
  const position = [], uv = [], index = [], z0 = rows[0].z, long = Math.max(0.0001, rows[rows.length - 1].z - z0);
  const ring = row => { const e = 2 / (2 + (1 - Math.min(1, Math.max(0, row.round))) * 9), out = []; for (let j = 0; j <= around; j++) { const a = (j / around) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a); out.push([row.x + Math.sign(c) * Math.pow(Math.abs(c), e) * row.width / 2, row.y + Math.sign(s) * Math.pow(Math.abs(s), e) * row.height / 2, row.z]); } return out; };
  rows.forEach((row, i) => { ring(row).forEach((p, j) => { position.push(...p); uv.push(j / around, (row.z - z0) / long); }); if (i) for (let j = 0; j < around; j++) { const a = (i - 1) * (around + 1) + j, c = a + around + 1; index.push(a, a + 1, c, a + 1, c + 1, c); } });
  for (const [row, front] of [[rows[0], false], [rows[rows.length - 1], true]]) { const middle = position.length / 3; position.push(row.x, row.y, row.z); uv.push(0.5, front ? 1 : 0); for (const p of ring(row)) { position.push(...p); uv.push(0.5, front ? 1 : 0); } for (let j = 1; j <= around; j++) front ? index.push(middle, middle + j, middle + j + 1) : index.push(middle, middle + j + 1, middle + j); }
  const geometry = new BufferGeometry(); geometry.setAttribute('position', new Float32BufferAttribute(position, 3)); geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2)); geometry.setIndex(index); geometry.computeVertexNormals();
  // The seam's two edges share one normal.
  const n = geometry.attributes.normal; for (let i = 0; i < rows.length; i++) { const a = i * (around + 1), b = a + around, v = new Vector3(n.getX(a) + n.getX(b), n.getY(a) + n.getY(b), n.getZ(a) + n.getZ(b)).normalize(); n.setXYZ(a, v.x, v.y, v.z); n.setXYZ(b, v.x, v.y, v.z); }
  return geometry;
}
/** A flat strip of `width` along a path from `createPath`: `u` runs across it, `v` along it once every `width` metres. */
function ribbon(path, width = 1, { lift = 0.02 } = {}) {
  const rows = Math.min(3000, Math.max(2, Math.ceil(path.length / Math.max(width * 0.2, path.length / 3000)))), position = [], uv = [], index = [];
  for (let i = 0; i <= rows; i++) { const d = (path.length * i) / rows, a = path.at(path.closed && i === rows ? 0 : d); for (const s of [-0.5, 0.5]) { position.push(a.position.x + a.right.x * s * width, a.position.y + lift, a.position.z + a.right.z * s * width); uv.push(s + 0.5, d / width); } if (i) { const b = i * 2; index.push(b - 2, b - 1, b, b - 1, b + 1, b); } }
  const geometry = new BufferGeometry(); geometry.setAttribute('position', new Float32BufferAttribute(position, 3)); geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2)); geometry.setIndex(index); geometry.computeVertexNormals(); return geometry;
}
/** Land of `size` by `size` metres whose height at each place is `height(x, z)`. */
function land(size = 100, height = () => 0, parts = 160) {
  const geometry = new PlaneGeometry(size, size, parts, parts).rotateX(-Math.PI / 2), p = geometry.attributes.position; for (let i = 0; i < p.count; i++) p.setY(i, Number(height(p.getX(i), p.getZ(i))) || 0);
  geometry.computeVertexNormals(); return geometry;
}
export const shape = { box, cylinder, extrude, lathe, tube, loft, ribbon, land };

const plain = new Map();
/** Adds a mesh to `parent` and returns it. `look` is a material, or the name of one. */
export function part(parent, geometry, look = 'plastic', position = [0, 0, 0], rotation = [0, 0, 0], scale = 1) {
  if (typeof look === 'string') { if (!plain.has(look)) plain.set(look, material(look)); look = plain.get(look); }
  const mesh = new Mesh(geometry, look); mesh.position.copy(point(position)); const r = point(rotation); mesh.rotation.set(r.x, r.y, r.z); typeof scale === 'number' ? mesh.scale.setScalar(scale) : mesh.scale.copy(point(scale)); parent?.add(mesh); return mesh;
}
