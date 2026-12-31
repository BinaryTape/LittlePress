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
// `transition` (seconds) makes the display animate a change of position, rotation or scale itself.
// `hidden` is always true or false, never left out: a property that goes back to undefined is
// written as an empty string, which would keep a node hidden after `visible` turns true again.
const placed = ({ position, rotation, scale, visible, name, transition, easing }) => ({ position: list(position), rotation: list(rotation), scale: list(scale), hidden: visible === false, name, transition, easing });
const palette = colors => (Array.isArray(colors) ? colors.join(' ') : colors);

/**
 * A 3D view. `camera`: `{ position, target, fov }`. With `orbit` (the default) the user can
 * drag to look around and pinch or scroll to zoom. `autoRotate` turns the view by that many
 * radians per second.
 */
export function Scene3D({ height = 300, background, camera = {}, orbit = true, autoRotate, label, style, sky, mirror, bloom, exposure, quality, pulse, fog, tone, shadows, dof, ink, inkColor, reflections, edges, collide, children, ...rest }) {
  return h('lp-scene3d', defined({
    ...passthrough(rest), height, background, 'camera-position': list(camera.position ?? [4, 3, 6]), 'camera-target': list(camera.target ?? [0, 0, 0]),
    fov: camera.fov ?? 50, orbit: orbit ? true : undefined, 'auto-rotate': autoRotate || undefined, label, style,
    // Cinematic (2.2.0). `sky`: { top, horizon, sun, sunDirection, stars }. `camera.transition`
    // flies to a new view in that many seconds; `camera.follow` keeps the node with that `name`
    // in view. `fog`: { color, near, far } fades distant meshes into the haze. `tone`: 'neutral'
    // shows colours as written instead of the filmic curve.
    'sky-top': sky?.top, 'sky-horizon': sky?.horizon, sun: sky?.sun, 'sun-direction': list(sky?.sunDirection), stars: sky?.stars, clouds: sky?.clouds,
    mirror: mirror ? true : undefined, bloom, exposure, quality, pulse, 'camera-transition': camera.transition, 'camera-follow': camera.follow,
    'fog-color': fog?.color, 'fog-near': fog?.near, 'fog-far': fog?.far, tone,
    // `shadows`: shapes cast shadows from the first DirectionalLight. `dof` (0 to 1) blurs what is
    // nearer or farther than the camera's target. `ink` (0 to 1) draws lines where one thing ends
    // against another, in `inkColor`. `reflections`: 'none', 'studio' (neutral white room) or 'cyber' (dark room, cyan and magenta lights) procedural IBL.
    // `edges` (0 to 1) draws a thin line along every hard edge of each shape. Moving shapes go
    // around still ones (guest/solid.js); `collide={false}` lets them pass through.
    shadows: shadows ? true : undefined, dof, ink, 'ink-color': inkColor, reflections, edges, collide: collide === false ? 'off' : undefined,
  }), children);
}
export const Group3D = ({ children, ...props }) => h('lp-group3d', defined({ ...passthrough(props), ...placed(props) }), children);

/** `geometry`: box, sphere, cylinder, cone, torus, plane, circle, ring, tetrahedron, octahedron, icosahedron. */
export function Mesh({ geometry = 'box', args, color, opacity, wireframe, material, metalness, roughness, emissive, emissiveIntensity, doubleSided, outline, outlineColor, brush, brushSize, children, ...props }) {
  return h('lp-mesh', defined({
    ...passthrough(props), ...placed(props), geometry, args: list(args), color, opacity, wireframe: wireframe ? true : undefined, material,
    metalness, roughness, emissive, 'emissive-intensity': emissiveIntensity, 'double-sided': doubleSided ? true : undefined,
    // `outline` (scene units) draws an ink line around the shape, as on a drawn character.
    outline, 'outline-color': outlineColor,
    // `brush` (0 to 1) breaks the colour into painted patches, `brushSize` scene units across.
    brush, 'brush-size': brushSize,
  }), children);
}
/**
 * GPU-instanced meshes in a single WebGL2 draw call (up to 2,048 instances).
 * `instances`: array of `[x, y, z, sx, sy, sz, r, g, b]` tuples (or a flat numeric array).
 * A short tuple keeps its place: a missing scale is 1 and a missing colour is white.
 */
const MAX_INSTANCES = 2048;
const INSTANCE_DEFAULTS = [0, 0, 0, 1, 1, 1, 1, 1, 1];
const packedInstances = new WeakMap();
function packInstances(instances) {
  if (!Array.isArray(instances)) return instances;
  let text = packedInstances.get(instances);
  if (text === undefined) {
    // Each tuple is packed on its own, so one short tuple cannot shift the ones after it.
    const tuples = instances.some(Array.isArray) ? instances
      : Array.from({ length: Math.floor(instances.length / 9) }, (_, i) => instances.slice(i * 9, i * 9 + 9));
    const out = [];
    for (const tuple of tuples.slice(0, MAX_INSTANCES)) {
      const item = Array.isArray(tuple) ? tuple : [];
      for (let k = 0; k < 9; k++) {
        const value = Number(item[k]);
        out.push(Number.isFinite(value) ? Math.round(value * 1000) / 1000 : INSTANCE_DEFAULTS[k]);
      }
    }
    text = out.join(' ');
    if (instances.length > 8) packedInstances.set(instances, text);
  }
  return text;
}
export function InstancedMesh3D({ geometry = 'box', args, instances = [], color, opacity, wireframe, material, metalness, roughness, emissive, emissiveIntensity, doubleSided, ...props }) {
  return h('lp-instanced-mesh', defined({
    ...passthrough(props), ...placed(props), geometry, args: list(args), instances: packInstances(instances),
    color, opacity, wireframe: wireframe ? true : undefined, material,
    metalness, roughness, emissive, 'emissive-intensity': emissiveIntensity, 'double-sided': doubleSided ? true : undefined,
  }));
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
export function Surface3D({ values = [], xRange = [-1, 1], zRange = [-1, 1], colors = ['#2f6fde', '#e8590c'], wireframe, opacity, material, brush, brushSize, ...props }) {
  const rows = values.length, cols = rows ? values[0].length : 0;
  return h('lp-surface3d', defined({
    ...passthrough(props), ...placed(props), rows, cols, values: heights(values),
    'x-range': list(xRange), 'z-range': list(zRange), 'color-low': colors[0], 'color-high': colors[1], wireframe: wireframe ? true : undefined, opacity, material, brush, 'brush-size': brushSize,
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

/**
 * A field of points (2.2.0). Change `layout` or its numbers and every point flies to its new place
 * in `transition` seconds, on the GPU. Layouts: point, plane, sphere, spiral, box, arcade, bars
 * (`values[row][col]` heights), scatter (`positions`). `motion`: none, wave, glimmer, rise, spin.
 */
const MAX_POSITIONS = 6000;
const sampled = new WeakMap();
// Long `positions` are thinned evenly to at most 6000 points and rounded to 3 decimals, so a
// custom shape always fits the attribute limit; the rest of `count` gathers around them.
function thin(positions) {
  if (!Array.isArray(positions)) return positions;
  let text = sampled.get(positions);
  if (text === undefined) {
    const step = Math.max(1, positions.length / MAX_POSITIONS), out = [];
    for (let k = 0; k < positions.length && out.length < MAX_POSITIONS; k = Math.floor((out.length + 1) * step)) {
      const p = positions[k];
      if (Array.isArray(p)) out.push(p.slice(0, 3).map(value => (Number.isFinite(Number(value)) ? Math.round(Number(value) * 1000) / 1000 : 0)).join(' '));
    }
    text = out.join(' ');
    sampled.set(positions, text);
  }
  return text;
}
export function Points3D({ layout = 'sphere', count, extent, rows, cols, values, positions, colors, pointSize, motion, speed, wind, gravity, transition, seed, opacity, interactive, ...props }) {
  const grid = Array.isArray(values) && Array.isArray(values[0]);
  return h('lp-points3d', defined({
    ...passthrough(props), ...placed(props), layout, count, extent: typeof extent === 'number' ? list([extent, extent, extent]) : list(extent),
    rows: rows ?? (grid ? values.length : undefined), cols: cols ?? (grid ? values[0].length : undefined), values: list(values), positions: thin(positions),
    colors: palette(colors), 'point-size': pointSize, motion, 'motion-speed': speed, wind, gravity, transition, seed, opacity, interactive: interactive ? true : undefined,
  }));
}
/**
 * A shaded sea at y = 0 that reflects the scene's sky (2.2.0). `wind` sets the waves. `drawn`
 * paints it instead: flat bands of `color` that deepen with distance, white lines on the swell.
 */
export const Ocean3D = ({ wind, color, opacity, drawn, ...props }) => h('lp-ocean3d', defined({ ...placed(props), wind, color, opacity, drawn: drawn ? true : undefined }));
/**
 * A flock of birds (2.2.0). `state`: 'shards' (glass pieces hanging at `from`), 'fly' (circling
 * `center` within `spread`), 'dive' (down to `diveTo`). Give it a `name` to follow it with the camera.
 */
export const Flock3D = ({ count, colors, from, center, spread, state, diveTo, birdSize, glow, ...props }) => h('lp-flock3d', defined({
  ...placed(props), count, colors: palette(colors), from: list(from), center: list(center), spread: typeof spread === 'number' ? list([spread, spread * 0.35, spread * 0.65]) : list(spread),
  state, 'dive-to': list(diveTo), 'bird-size': birdSize, glow,
}));
/** A beam of light from `from` to `to` (2.2.0). `radius`: one number or [top, bottom]. */
export const Shaft3D = ({ from, to, radius, color, intensity, visible, name }) => h('lp-shaft3d', defined({
  from: list(from), to: list(to), radius: typeof radius === 'number' ? list([radius * 0.3, radius]) : list(radius), color, intensity, hidden: visible === false, name,
}));
