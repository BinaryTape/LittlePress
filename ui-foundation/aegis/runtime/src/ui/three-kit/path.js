// A line through points that things travel along and strips are laid on.
import { CatmullRomCurve3, Vector3 } from 'three';
import { point } from './shapes.js';

/** `corner` metres rounds the corners of straight legs; without it the path bends smoothly through every point. */
export function createPath(points, { closed = false, corner } = {}) {
  const given = points.map(point), line = [];
  if (corner === undefined && given.length > 2) { const curve = new CatmullRomCurve3(given, closed, 'centripetal'), n = given.length * 40; for (let i = 0; i <= n; i++) line.push(curve.getPoint(i / n)); }
  else {
    const n = given.length, legs = closed ? n : n - 1;
    given.forEach((p, i) => { const before = given[(i - 1 + n) % n], after = given[(i + 1) % n]; if (!corner || (!closed && (i === 0 || i === n - 1))) { line.push(p.clone()); return; }
      const a = before.clone().sub(p), b = after.clone().sub(p), r = Math.min(corner, a.length() / 2, b.length() / 2), from = p.clone().addScaledVector(a.normalize(), r), to = p.clone().addScaledVector(b.normalize(), r);
      for (let k = 0; k <= 10; k++) { const t = k / 10; line.push(from.clone().multiplyScalar((1 - t) * (1 - t)).addScaledVector(p, 2 * t * (1 - t)).addScaledVector(to, t * t)); } });
    if (closed && legs) line.push(line[0].clone());
  }
  const clean = line.filter((p, i) => i === 0 || p.distanceTo(line[i - 1]) > 1e-6); if (clean.length < 2) clean.push(clean[0].clone().add(new Vector3(0, 0, -0.001)));
  const along = [0]; for (let i = 1; i < clean.length; i++) along.push(along[i - 1] + clean[i].distanceTo(clean[i - 1]));
  const length = along[along.length - 1], last = clean.length - 1;
  const ways = clean.map((p, i) => { const a = clean[i === 0 ? (closed ? last - 1 : 0) : i - 1], b = clean[i === last ? (closed ? 1 : last) : i + 1]; return b.clone().sub(a).normalize(); });
  const wrap = d => (closed ? ((d % length) + length) % length : Math.min(length, Math.max(0, d)));
  const path = { length, closed, points: clean,
    /** Where one is after `distance` metres. */
    at(distance) { const d = wrap(Number(distance) || 0); let low = 0, high = last; while (high - low > 1) { const m = (low + high) >> 1; along[m] <= d ? (low = m) : (high = m); }
      const k = (d - along[low]) / Math.max(1e-9, along[high] - along[low]), tangent = ways[low].clone().lerp(ways[high], k).normalize(), flat = Math.hypot(tangent.x, tangent.z) || 1;
      return { position: clean[low].clone().lerp(clean[high], k), tangent, right: new Vector3(-tangent.z / flat, 0, tangent.x / flat), heading: Math.atan2(-tangent.x, -tangent.z), pitch: Math.asin(Math.min(1, Math.max(-1, tangent.y))) }; },
    /** Puts `object` there, its nose (-z) along the path; `side` metres to the right, `up` metres above. */
    place(object, distance, { side = 0, up = 0 } = {}) { const a = path.at(distance); object.position.copy(a.position).addScaledVector(a.right, side); object.position.y += up; object.rotation.order = 'YXZ'; object.rotation.set(a.pitch, a.heading, 0); return a; },
    /** Metres from the point `(x, z)` to the path. */
    away(x, z) { let best = Infinity; for (let i = 1; i < clean.length; i++) { const a = clean[i - 1], b = clean[i], dx = b.x - a.x, dz = b.z - a.z, k = Math.min(1, Math.max(0, ((x - a.x) * dx + (z - a.z) * dz) / Math.max(1e-9, dx * dx + dz * dz))); best = Math.min(best, Math.hypot(a.x + dx * k - x, a.z + dz * k - z)); } return best; },
  };
  return path;
}
