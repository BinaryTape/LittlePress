// 3D scene components. They only describe: each renders one scene node whose attributes
// the display checks and its scene module draws. Vectors are `[x, y, z]`, angles are radians,
// and y points up.
import { h } from 'preact';

// Turning numbers into text is the slow part of describing a scene. The text of an array is
// remembered while the same array object is passed again, so points computed once cost once.
const texts = new WeakMap();
// Four decimals keep a long list small. A value that is not a finite number becomes 0, as the
// scene module would draw it: one NaN (sin(r)/r at the origin) must not empty a whole surface.
const digits = value => { const number = Number(value); return Number.isFinite(number) ? Math.round(number * 1e4) / 1e4 : 0; };
function list(value) {
  if (!Array.isArray(value)) return typeof value === 'number' && !Number.isFinite(value) ? 0 : value;
  let text = texts.get(value);
  if (text === undefined) { text = value.flat(2).map(digits).join(' '); if (value.length > 8) texts.set(value, text); }
  return text;
}
const defined = props => { const out = {}; for (const key in props) if (props[key] !== undefined) out[key] = props[key]; return out; };
// Event props (`onClick`, `onPointerDown`, …) and `key`/`ref` pass through unchanged.
const passthrough = props => { const out = {}; for (const key in props) if (/^on[A-Z]/.test(key) || key === 'ref') out[key] = props[key]; return out; };
const placed = ({ position, rotation, scale, visible, name }) => ({ position: list(position), rotation: list(rotation), scale: list(scale), hidden: visible === false ? true : undefined, name });

/**
 * A 3D view. `camera`: `{ position, target, fov }`. With `orbit` (the default) the user can
 * drag to look around and pinch or scroll to zoom. `autoRotate` turns the view by that many
 * radians per second.
 */
export function Scene3D({ height = 300, background, camera = {}, orbit = true, autoRotate, label, style, children, ...rest }) {
  return h('lp-scene3d', defined({
    ...passthrough(rest), height, background, 'camera-position': list(camera.position ?? [4, 3, 6]), 'camera-target': list(camera.target ?? [0, 0, 0]),
    fov: camera.fov ?? 50, orbit: orbit ? true : undefined, 'auto-rotate': autoRotate || undefined, label, style,
  }), children);
}
export const Group3D = ({ children, ...props }) => h('lp-group3d', defined({ ...passthrough(props), ...placed(props) }), children);

/** `geometry`: box, sphere, cylinder, cone, torus, plane, circle, ring, tetrahedron, octahedron, icosahedron. */
export function Mesh({ geometry = 'box', args, color, opacity, wireframe, material, metalness, roughness, emissive, doubleSided, children, ...props }) {
  return h('lp-mesh', defined({
    ...passthrough(props), ...placed(props), geometry, args: list(args), color, opacity, wireframe: wireframe ? true : undefined, material,
    metalness, roughness, emissive, 'double-sided': doubleSided ? true : undefined,
  }), children);
}
export const Box = ({ size = [1, 1, 1], ...props }) => h(Mesh, { ...props, geometry: 'box', args: typeof size === 'number' ? [size, size, size] : size });
export const Sphere = ({ radius = 0.5, segments = 32, ...props }) => h(Mesh, { ...props, geometry: 'sphere', args: [radius, segments, Math.max(8, Math.round(segments / 2))] });
export const Cylinder = ({ radius = 0.5, radiusTop, radiusBottom, height = 1, segments = 32, ...props }) => h(Mesh, { ...props, geometry: 'cylinder', args: [radiusTop ?? radius, radiusBottom ?? radius, height, segments] });
export const Cone = ({ radius = 0.5, height = 1, segments = 32, ...props }) => h(Mesh, { ...props, geometry: 'cone', args: [radius, height, segments] });
export const Torus = ({ radius = 0.5, tube = 0.15, segments = 48, ...props }) => h(Mesh, { ...props, geometry: 'torus', args: [radius, tube, 16, segments] });
export const Plane = ({ size = [1, 1], ...props }) => h(Mesh, { doubleSided: true, ...props, geometry: 'plane', args: typeof size === 'number' ? [size, size] : size });
/** A ground grid in the x–z plane. */
export const Grid3D = ({ size = 10, divisions = 10, color = '#8892a0', ...props }) => h(Mesh, { ...props, geometry: 'grid', args: [size, divisions], color });

const light = kind => ({ color, groundColor, intensity, position }) => h('lp-light', defined({ kind, color, 'ground-color': groundColor, intensity, position: list(position) }));
export const AmbientLight = light('ambient');
export const DirectionalLight = light('directional');
export const PointLight = light('point');
export const HemisphereLight = light('hemisphere');

/** A line through `points` (`[[x, y, z], …]`). `closed` joins the last point to the first. */
export function Line3D({ points = [], color, opacity, dashed, closed, arrow, ...props }) {
  return h('lp-line3d', defined({ ...passthrough(props), ...placed(props), points: list(points), color, opacity, dashed: dashed ? true : undefined, closed: closed ? true : undefined, arrow: arrow ? true : undefined }));
}
export const Arrow3D = ({ from = [0, 0, 0], to = [1, 0, 0], ...props }) => h(Line3D, { ...props, points: [from, to], arrow: true });
/** Text that always faces the viewer, anchored at `position`. */
export function Label3D({ text, children, color, size, background, ...props }) {
  const content = text ?? (Array.isArray(children) ? children.join('') : children);
  return h('lp-label3d', defined({ ...placed(props), text: content == null ? '' : String(content), color, size, background }));
}
function heights(values) {
  let text = texts.get(values);
  if (text === undefined) { text = values.map(row => Array.from(row, digits).join(' ')).join(' '); texts.set(values, text); }
  return text;
}
/**
 * A height field. `values[row][column]` is the height at x = xRange[0] + column step and
 * z = zRange[0] + row step. Colours run from `colors[0]` (lowest) to `colors[1]` (highest).
 */
export function Surface3D({ values = [], xRange = [-1, 1], zRange = [-1, 1], colors = ['#2f6fde', '#e8590c'], wireframe, opacity, ...props }) {
  const rows = values.length, cols = rows ? values[0].length : 0;
  return h('lp-surface3d', defined({
    ...passthrough(props), ...placed(props), rows, cols, values: heights(values),
    'x-range': list(xRange), 'z-range': list(zRange), 'color-low': colors[0], 'color-high': colors[1], wireframe: wireframe ? true : undefined, opacity,
  }));
}
/** Three axis arrows with labels, `size` long. */
export function Axes3D({ size = 1, labels = ['x', 'y', 'z'] }) {
  const axes = [[[size, 0, 0], '#e03131'], [[0, size, 0], '#2b8a3e'], [[0, 0, size], '#2f6fde']];
  return h(Group3D, null, axes.map(([to, color], index) => [
    h(Arrow3D, { key: `a${index}`, from: [0, 0, 0], to, color }),
    labels?.[index] != null && h(Label3D, { key: `l${index}`, position: to.map(value => value * 1.08), text: labels[index], color }),
  ]));
}
