// The on-demand scene module. It draws what the checked scene nodes describe, with a pinned
// three.js on a real WebGL canvas. A program never reaches three.js or WebGL: it only sets
// the attributes that `protocol.js` has already checked, and this fixed code reads them.
import {
  AmbientLight, BoxGeometry, BufferGeometry, CircleGeometry, Color, ConeGeometry, CylinderGeometry, DataTexture,
  DirectionalLight, DoubleSide, BackSide, Float32BufferAttribute, Fog, GridHelper, Group, HemisphereLight,
  IcosahedronGeometry, InstancedMesh, Line, LineBasicMaterial, LineDashedMaterial, LineLoop, Matrix4, Mesh,
  MeshBasicMaterial, MeshStandardMaterial, MeshToonMaterial, NearestFilter, OctahedronGeometry, PerspectiveCamera, PlaneGeometry,
  PMREMGenerator, PointLight, Quaternion, Raycaster, RedFormat, RingGeometry, Scene, SphereGeometry, Spherical, TetrahedronGeometry,
  TorusGeometry, Vector2, Vector3, WebGLRenderer, Box3, FrontSide, SRGBColorSpace, Plane, NoToneMapping,
  ACESFilmicToneMapping, NeutralToneMapping, BasicShadowMap, EdgesGeometry, LineSegments,
} from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { UI_LIMITS as limits, SCENE_PLACEMENT, SCENE_LIVE, sceneVertices } from './catalog.js';
import { createPoints } from './scene/points.js';
import { createOcean } from './scene/ocean.js';
import { createFlock } from './scene/flock.js';
import { createShaft } from './scene/shaft.js';
import { createSky, skyUniforms } from './scene/sky.js';
import { createPost } from './scene/post.js';
import { autoTier, createPaceWatch, pickTier, reducedMotion, TIERS } from './scene/tier.js';
import { EASE } from './scene/random.js';

const numbers = (text, fallback = []) => (text ? text.split(' ').map(Number) : fallback);
const number = (text, fallback) => { const value = Number(text); return text !== null && text !== '' && Number.isFinite(value) ? value : fallback; };
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const count = (value, low, high, fallback) => clamp(Math.round(Number.isFinite(value) ? value : fallback), low, high);
function colour(text, fallback) {
  const value = new Color(fallback);
  if (text) { try { value.set(text); } catch (_) { /* an unknown colour keeps the default */ } }
  return value;
}

const geometries = {
  box: a => new BoxGeometry(a[0] ?? 1, a[1] ?? a[0] ?? 1, a[2] ?? a[0] ?? 1),
  sphere: a => new SphereGeometry(a[0] ?? 0.5, count(a[1], 3, 64, 32), count(a[2], 2, 48, 16)),
  cylinder: a => new CylinderGeometry(a[0] ?? 0.5, a[1] ?? a[0] ?? 0.5, a[2] ?? 1, count(a[3], 3, 64, 32)),
  cone: a => new ConeGeometry(a[0] ?? 0.5, a[1] ?? 1, count(a[2], 3, 64, 32)),
  torus: a => new TorusGeometry(a[0] ?? 0.5, a[1] ?? 0.15, count(a[2], 3, 32, 16), count(a[3], 3, 128, 48)),
  plane: a => new PlaneGeometry(a[0] ?? 1, a[1] ?? a[0] ?? 1),
  circle: a => new CircleGeometry(a[0] ?? 0.5, count(a[1], 3, 64, 32)),
  ring: a => new RingGeometry(a[0] ?? 0.3, a[1] ?? 0.5, count(a[2], 3, 64, 32)),
  tetrahedron: a => new TetrahedronGeometry(a[0] ?? 0.5),
  octahedron: a => new OctahedronGeometry(a[0] ?? 0.5),
  icosahedron: a => new IcosahedronGeometry(a[0] ?? 0.5, count(a[1], 0, 3, 0)),
};

function release(object) {
  object.traverse(item => {
    item.geometry?.dispose();
    // An instanced mesh's own dispose() frees its per-instance matrix and colour buffers.
    if (item.isLight || item.isInstancedMesh) item.dispose();
    for (const material of [].concat(item.material ?? [])) material.dispose();
  });
}

/**
 * The material a mesh or surface asks for. `toon` lights the way a cel is painted: one flat
 * shade, one flat light, a hard line between them. `base` holds the node's standard defaults.
 */
function shaded(get, common, ctx, base = { metalness: 0.1, roughness: 0.6 }) {
  const strength = clamp(number(get('brush'), 0), 0, 1);
  if (strength <= 0) return lit(get, common, ctx, base);
  const at = numbers(get('position'), [0, 0, 0]);
  return brushed(lit(get, common, ctx, base), strength, clamp(number(get('brush-size'), 1), 0.05, 100), ((at[0] || 0) * 1.7 + (at[1] || 0) * 3.1 + (at[2] || 0) * 5.3) % 50);
}
function lit(get, common, ctx, base) {
  const kind = get('material'), emissive = colour(get('emissive'), '#000000');
  const emissiveIntensity = clamp(number(get('emissive-intensity'), 1), 0, 10);
  if (kind === 'basic') {
    const material = new MeshBasicMaterial({ ...common, toneMapped: emissiveIntensity <= 1.01 });
    if (emissiveIntensity > 1) material.color.multiplyScalar(emissiveIntensity);
    return material;
  }
  if (kind === 'toon') return new MeshToonMaterial({ ...common, emissive, emissiveIntensity, gradientMap: ctx.ramp() });
  return new MeshStandardMaterial({ ...common, metalness: clamp(number(get('metalness'), base.metalness), 0, 1), roughness: clamp(number(get('roughness'), base.roughness), 0, 1), emissive, emissiveIntensity, flatShading: kind === 'flat' });
}

// Brushwork: the colour breaks into flat patches, lighter and warmer here, darker and cooler
// there, with short dabs across them, the way gouache is laid on a painted background. The
// pattern is fixed to the shape, so it does not swim when the shape moves.
const BRUSH = `
varying vec3 vLpAt; uniform vec3 uBrush;
float lpHash(vec3 p){ p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float lpNoise(vec3 p){ vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(lpHash(i), lpHash(i + vec3(1, 0, 0)), f.x), mix(lpHash(i + vec3(0, 1, 0)), lpHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(lpHash(i + vec3(0, 0, 1)), lpHash(i + vec3(1, 0, 1)), f.x), mix(lpHash(i + vec3(0, 1, 1)), lpHash(i + vec3(1, 1, 1)), f.x), f.y), f.z); }
vec3 lpBrush(vec3 base){
  vec3 p = vLpAt * uBrush.y + uBrush.z;
  float wide = lpNoise(p) * 0.65 + lpNoise(p * 2.3 + 4.7) * 0.35, dabs = lpNoise(p * vec3(5.5, 5.5, 2.2) + 9.1);
  float tone = smoothstep(0.46, 0.5, wide) * 0.55 + smoothstep(0.52, 0.58, dabs) * 0.45 - 0.5;
  return mix(base, base * (tone > 0.0 ? vec3(1.14, 1.1, 0.86) : vec3(0.8, 0.92, 1.0)), uBrush.x * abs(tone) * 1.2);
}`;
function brushed(material, strength, size, seed) {
  material.onBeforeCompile = shader => {
    shader.uniforms.uBrush = { value: new Vector3(strength, 1 / size, seed) };
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vLpAt;').replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvLpAt = transformed;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>${BRUSH}`).replace('#include <color_fragment>', '#include <color_fragment>\n\tdiffuseColor.rgb = lpBrush(diffuseColor.rgb);');
  };
  material.customProgramCacheKey = () => 'lp-brush';
  return material;
}

// A flat shape has no rim to show: its hull is the same sheet, moved along its one normal.
const FLAT = new Set(['plane', 'circle', 'ring']);
/**
 * An ink line around a mesh: the same shape drawn inside out, a little larger and in one colour,
 * so only its rim shows behind the mesh. `width` is in scene units.
 */
function inked(geometry, width, color) {
  const material = new MeshBasicMaterial({ color, side: BackSide });
  // One program serves every width: it is a uniform, so a new or changing width compiles nothing.
  material.onBeforeCompile = shader => {
    shader.uniforms.uInk = { value: width };
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nuniform float uInk;').replace('#include <begin_vertex>', '#include <begin_vertex>\n\ttransformed += normalize(normal) * uInk;');
  };
  material.customProgramCacheKey = () => 'lp-ink';
  const hull = new Mesh(geometry, material);
  hull.raycast = () => {};
  return hull;
}

/**
 * Lines along the hard edges of shapes, for a scene's `edges` (0 to 1): where two faces meet at
 * more than 30 degrees, so a box shows its outline and a sphere or the side of a cylinder none.
 * A line takes its shape's colour (an instanced copy's own colour) drawn halfway to white on a
 * dark `background` and to black on a light one or none.
 */
function edgeLines(shape, toward, room) {
  // Finding the edges costs far more than counting them, and a shape without lines (a sphere, or one
  // past the budget) is asked again at every change of the scene: the count stays with its geometry.
  const copies = shape.isInstancedMesh ? shape.count : 1, known = shape.geometry.userData.edgeVertices;
  if (known === 0 || known * copies > room) return null;
  const edges = new EdgesGeometry(shape.geometry, 30), source = edges.attributes.position;
  shape.geometry.userData.edgeVertices = source.count;
  if (source.count === 0 || source.count * copies > room) { edges.dispose(); return null; }
  const base = shape.material.color ?? new Color('#ffffff');
  let line;
  if (shape.isInstancedMesh) {
    // Each copy's lines are placed and coloured as the copy is.
    const positions = new Float32Array(source.count * copies * 3), colours = new Float32Array(positions.length);
    const matrix = new Matrix4(), point = new Vector3(), tint = new Color();
    for (let copy = 0; copy < copies; copy++) {
      shape.getMatrixAt(copy, matrix);
      if (shape.instanceColor) shape.getColorAt(copy, tint); else tint.setRGB(1, 1, 1);
      tint.multiply(base).lerp(toward, 0.55);
      for (let index = 0; index < source.count; index++) {
        point.fromBufferAttribute(source, index).applyMatrix4(matrix);
        const at = (copy * source.count + index) * 3;
        positions[at] = point.x; positions[at + 1] = point.y; positions[at + 2] = point.z;
        colours[at] = tint.r; colours[at + 1] = tint.g; colours[at + 2] = tint.b;
      }
    }
    edges.dispose();
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new Float32BufferAttribute(colours, 3));
    line = new LineSegments(geometry, new LineBasicMaterial({ vertexColors: true, transparent: true }));
  } else {
    line = new LineSegments(edges, new LineBasicMaterial({ color: base.clone().lerp(toward, 0.55), transparent: true }));
  }
  line.raycast = () => {}; // a click goes to the shape
  line.userData.toward = toward.getHex();
  return line;
}

/**
 * Gives every solid shape of a scene its edge lines, or takes them away when `strength` is 0.
 * The lines of one scene hold at most `scene_vertices` vertices, given to shapes in the order
 * they come; a shape past that has none.
 */
function drawEdges(entries, strength, background) {
  const ground = background ? colour(background, '#ffffff') : null;
  const toward = new Color(ground && ground.r * 0.2126 + ground.g * 0.7152 + ground.b * 0.0722 < 0.18 ? '#ffffff' : '#000000');
  let room = limits.scene_vertices;
  for (const [node, entry] of entries) {
    const shape = entry.object;
    if ((node.localName !== 'lp-mesh' && node.localName !== 'lp-instanced-mesh') || !shape.isMesh) continue;
    const wanted = strength > 0 && !shape.material.wireframe;
    let line = shape.userData.edges;
    if (line && (!wanted || line.userData.toward !== toward.getHex() || line.geometry.attributes.position.count > room)) {
      shape.remove(line); line.geometry.dispose(); line.material.dispose(); line = shape.userData.edges = null;
      shape.material.polygonOffset = false;
    }
    if (!wanted) continue;
    line ??= shape.userData.edges = edgeLines(shape, toward, room);
    if (!line) continue;
    if (line.parent !== shape) shape.add(line);
    // The faces sit a little behind their lines, which would otherwise break up where they meet.
    Object.assign(shape.material, { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    room -= line.geometry.attributes.position.count;
    line.material.opacity = strength * shape.material.opacity;
  }
}

/** Builds the three.js object for one scene node from its checked attributes. */
function build(element, ctx) {
  const get = name => element.getAttribute(name);
  const tag = element.localName;
  const opacity = clamp(number(get('opacity'), 1), 0, 1);
  if (tag === 'lp-group3d') return new Group();
  // 2.2.0 cinematic nodes: live objects that update in place (see SCENE_LIVE) and animate.
  if (tag === 'lp-points3d') return createPoints(element, ctx.shared, () => ctx.tier.points);
  if (tag === 'lp-ocean3d') return createOcean(element, ctx.shared, ctx.tier.ocean);
  if (tag === 'lp-flock3d') return createFlock(element, ctx.shared, () => ctx.tier.birds);
  if (tag === 'lp-shaft3d') return createShaft(element, ctx.shared);
  if (tag === 'lp-light') {
    const kind = get('kind') ?? 'ambient';
    const light = kind === 'directional' ? new DirectionalLight() : kind === 'point' ? new PointLight('#ffffff', 1, 0, 0) : kind === 'hemisphere' ? new HemisphereLight() : new AmbientLight();
    // A light of the same kind is changed where it is: a new one would cast into a new shadow map.
    light.userData.kind = kind;
    light.userData.update = node => {
      light.color.copy(colour(node.getAttribute('color'), '#ffffff'));
      light.groundColor?.copy(colour(node.getAttribute('ground-color'), '#44403c'));
      light.intensity = clamp(number(node.getAttribute('intensity'), 1), 0, 20);
    };
    light.userData.update(element);
    return light;
  }
  if (tag === 'lp-mesh') {
    const kind = get('geometry') ?? 'box', args = numbers(get('args')).slice(0, 8).map(value => (Number.isFinite(value) ? value : undefined));
    if (kind === 'grid') {
      const grid = new GridHelper(clamp(args[0] ?? 10, 0.01, 1000), count(args[1], 1, 100, 10), colour(get('color'), '#8892a0'), colour(get('color'), '#8892a0'));
      grid.material.transparent = true;
      grid.material.opacity = 0.6 * opacity;
      return grid;
    }
    const common = { color: colour(get('color'), '#8aa4c8'), wireframe: element.hasAttribute('wireframe'), transparent: opacity < 1, opacity, side: element.hasAttribute('double-sided') ? DoubleSide : FrontSide };
    const mesh = new Mesh((Object.hasOwn(geometries, kind) ? geometries[kind] : geometries.box)(args), shaded(get, common, ctx));
    const outline = clamp(number(get('outline'), 0), 0, 0.5);
    if (outline > 0 && opacity >= 1 && !common.wireframe && !FLAT.has(kind)) mesh.add(inked(mesh.geometry, outline, colour(get('outline-color'), '#2a2433')));
    // Used when the scene asks for `shadows`: solid shapes cast them, lit ones receive them.
    mesh.castShadow = opacity >= 1 && !common.wireframe;
    mesh.receiveShadow = true;
    return mesh;
  }
  if (tag === 'lp-instanced-mesh') {
    const kind = get('geometry') ?? 'box';
    const args = numbers(get('args')).slice(0, 8).map(value => (Number.isFinite(value) ? value : undefined));
    const vals = numbers(get('instances')).filter(Number.isFinite);
    const total = clamp(Math.floor(vals.length / 9), 0, limits.scene_instances);
    const geometry = (Object.hasOwn(geometries, kind) ? geometries[kind] : geometries.box)(args);
    const common = { color: colour(get('color'), '#ffffff'), wireframe: element.hasAttribute('wireframe'), transparent: opacity < 1, opacity, side: element.hasAttribute('double-sided') ? DoubleSide : FrontSide };
    const inst = new InstancedMesh(geometry, lit(get, common, ctx, { metalness: 0.45, roughness: 0.3 }), Math.max(1, total));
    inst.count = total;
    const mat4 = new Matrix4(), pos = new Vector3(), quat = new Quaternion(), scl = new Vector3(), col = new Color();
    for (let i = 0; i < total; i++) {
      const o = i * 9;
      pos.set(vals[o], vals[o + 1], vals[o + 2]);
      scl.set(vals[o + 3], vals[o + 4], vals[o + 5]);
      mat4.compose(pos, quat, scl);
      inst.setMatrixAt(i, mat4);
      col.setRGB(clamp(vals[o + 6], 0, 4), clamp(vals[o + 7], 0, 4), clamp(vals[o + 8], 0, 4));
      inst.setColorAt(i, col);
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    inst.castShadow = opacity >= 1 && !common.wireframe;
    inst.receiveShadow = true;
    return inst;
  }
  if (tag === 'lp-line3d') {
    const values = numbers(get('points')).slice(0, limits.scene_line_points * 3).filter(Number.isFinite);
    const points = values.slice(0, values.length - (values.length % 3));
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(points, 3));
    const options = { color: colour(get('color'), '#5b6877'), transparent: opacity < 1, opacity };
    const dashed = element.hasAttribute('dashed');
    const line = new (element.hasAttribute('closed') ? LineLoop : Line)(geometry, dashed ? new LineDashedMaterial({ ...options, dashSize: 0.12, gapSize: 0.08 }) : new LineBasicMaterial(options));
    if (dashed) line.computeLineDistances();
    if (element.hasAttribute('arrow') && points.length >= 6) {
      const end = new Vector3(...points.slice(-3)), start = new Vector3(...points.slice(-6, -3));
      const length = end.distanceTo(start), head = clamp(length * 0.18, 0.04, 0.4);
      const cone = new Mesh(new ConeGeometry(head * 0.4, head, 16), new MeshBasicMaterial(options));
      cone.position.copy(end).addScaledVector(end.clone().sub(start).normalize(), -head / 2);
      cone.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), end.clone().sub(start).normalize());
      const group = new Group();
      group.add(line, cone);
      return group;
    }
    return line;
  }
  if (tag === 'lp-surface3d') {
    const rows = count(Number(get('rows')), 2, limits.scene_surface_side, 2), cols = count(Number(get('cols')), 2, limits.scene_surface_side, 2);
    const values = numbers(get('values')), x = numbers(get('x-range'), [-1, 1]), z = numbers(get('z-range'), [-1, 1]);
    const geometry = new BufferGeometry(), positions = [], colors = [], indices = [];
    let low = Infinity, high = -Infinity;
    for (let index = 0; index < rows * cols; index++) { const value = Number.isFinite(values[index]) ? values[index] : 0; if (value < low) low = value; if (value > high) high = value; }
    const cold = colour(get('color-low'), '#2f6fde'), hot = colour(get('color-high'), '#e8590c'), mixed = new Color();
    for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) {
      const value = Number.isFinite(values[row * cols + col]) ? values[row * cols + col] : 0;
      positions.push(x[0] + ((x[1] - x[0]) * col) / (cols - 1), value, z[0] + ((z[1] - z[0]) * row) / (rows - 1));
      mixed.copy(cold).lerp(hot, high > low ? (value - low) / (high - low) : 0.5);
      colors.push(mixed.r, mixed.g, mixed.b);
    }
    for (let row = 0; row < rows - 1; row++) for (let col = 0; col < cols - 1; col++) {
      const a = row * cols + col, b = a + 1, c = a + cols, d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    const surface = new Mesh(geometry, shaded(get, { vertexColors: true, side: DoubleSide, wireframe: element.hasAttribute('wireframe'), transparent: opacity < 1, opacity }, ctx, { metalness: 0, roughness: 0.7 }));
    surface.castShadow = opacity >= 1 && !element.hasAttribute('wireframe');
    surface.receiveShadow = true;
    return surface;
  }
  return new Group();
}

const BUILD_ATTRIBUTES = new Set([...SCENE_PLACEMENT, 'data-lp-on', 'data-lp-id']);
/** What `sceneVertices` counts a node by, read from the node the way `build` reads it. */
const shapeOf = element => {
  const get = name => element.getAttribute(name), tag = element.localName;
  if (tag === 'lp-surface3d') return { rows: Number(get('rows')), cols: Number(get('cols')) };
  if (tag === 'lp-line3d') return { points: get('points') ? get('points').split(' ').length : 0, arrow: element.hasAttribute('arrow') };
  if (tag === 'lp-mesh') return { geometry: get('geometry') ?? undefined, args: numbers(get('args')).slice(0, 8) };
  if (tag === 'lp-instanced-mesh') return { geometry: get('geometry') ?? undefined, args: numbers(get('args')).slice(0, 8), instances: get('instances') ? get('instances').split(' ').length : 0 };
  return {};
};
const signature = element => { let text = ''; for (const attribute of element.attributes) if (!BUILD_ATTRIBUTES.has(attribute.name) || element.localName === 'lp-light' && attribute.name !== 'position') text += `${attribute.name}=${attribute.value};`; return text; };

/**
 * Mounts one scene. `element` is the checked `lp-scene3d` node; its descendants are the checked
 * scene nodes. Returns `{ sync, rect, setPaused, dispose }`.
 */
function mount(element, options = {}) {
  const canvas = document.createElement('canvas');
  canvas.className = 'lp-scene-canvas';
  canvas.setAttribute('role', 'img');
  const overlay = document.createElement('div');
  overlay.className = 'lp-scene-labels';
  let renderer;
  try { renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'default' }); }
  catch (_) { return null; }
  renderer.outputColorSpace = SRGBColorSpace;
  element.append(canvas, overlay);
  const scene = new Scene(), camera = new PerspectiveCamera(50, 1, 0.05, 2000);
  const defaults = new Group();
  defaults.add(new HemisphereLight('#ffffff', '#3a4250', 1.1));
  const sun = new DirectionalLight('#ffffff', 1.6);
  sun.position.set(4, 8, 6);
  sun.userData.dir = sun.position.clone().normalize();
  defaults.add(sun);
  scene.add(defaults);
  // What the 2.2.0 effects share: time, pixel ratio, the pointer's ray and the last tap.
  const shared = { uTime: { value: 0 }, uPixelRatio: { value: 1 }, uRayO: { value: new Vector3() }, uRayD: { value: new Vector3(0, 0, -1) }, uBurstC: { value: new Vector3() }, uBurstT: { value: 99 }, rayOn: 0, area: 640 * 400, sky: skyUniforms(), reducedMotion: reducedMotion() };
  const TIER_ORDER = ['low', 'medium', 'high'], deviceTier = autoTier();
  let tier = pickTier(element.getAttribute('quality'), deviceTier), ratioCap = Infinity, bloomOn = true, drawn = false;
  const keepsUp = createPaceWatch(() => tier);
  // The two light steps of `toon` materials: one small texture per scene, made when first asked for.
  let rampTexture = null;
  const ramp = () => {
    if (!rampTexture) {
      rampTexture = new DataTexture(new Uint8Array([140, 140, 255, 255]), 4, 1, RedFormat);
      rampTexture.minFilter = rampTexture.magFilter = NearestFilter;
      rampTexture.needsUpdate = true;
    }
    return rampTexture;
  };
  const ctx = { shared, ramp, get tier() { return tier; } };
  const content = new Group();
  scene.add(content);
  const sky = createSky(shared);
  scene.add(sky.mesh);
  let lastDrawn = 0, post = null, cinematic = false, pulse, kick = 0, follow = null, cameraTween = null, cameraPlaced = false, baseFov = 50;
  const lastCamera = new Vector3(), focus = new Vector3(), shake = new Vector3();
  let caster = null; // the directional light that casts the scene's shadows, when it asks for them
  // Procedural PMREM reflections (`reflections`): zero external textures. `studio` is a neutral
  // white room; `cyber` darkens the walls and turns its lights cyan and magenta.
  let pmrem = null, envRT = null, envMode = 'none';
  const applyReflections = nextMode => {
    const mode = nextMode === 'studio' || nextMode === 'cyber' ? nextMode : 'none';
    if (mode === envMode) return;
    envMode = mode;
    if (envRT) { envRT.dispose(); envRT = null; }
    scene.environment = null;
    if (mode === 'none') return;
    if (!pmrem) pmrem = new PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    if (mode === 'cyber') {
      let light = 0;
      room.traverse(item => {
        const material = item.material;
        if (!material) return;
        if (material.side === BackSide) material.color.set('#0b1020');
        else if (material.emissiveIntensity > 1) material.emissive.set(light++ % 2 ? '#e879f9' : '#22d3ee');
      });
    }
    envRT = pmrem.fromScene(room, 0.04);
    room.dispose();
    scene.environment = envRT.texture;
    scene.environmentIntensity = mode === 'cyber' ? 0.55 : 0.85;
  };
  const entries = new Map(), labels = new Map();
  const target = new Vector3(), spherical = new Spherical(), offset = new Vector3();
  let width = 0, height = 0, dirty = true, frame = null, paused = false, disposed = false, lost = false;
  let cameraKey = '', userMoved = false, last = performance.now(), autoRotate = 0;

  function placeCamera() {
    const key = `${element.getAttribute('camera-position')}|${element.getAttribute('camera-target')}`;
    if (key !== cameraKey) {
      // The program moved the camera: its description wins over what the user dragged to.
      cameraKey = key;
      userMoved = false;
      const position = numbers(element.getAttribute('camera-position'), [4, 3, 6]), look = numbers(element.getAttribute('camera-target'), [0, 0, 0]);
      const nextTarget = new Vector3(look[0] ?? 0, look[1] ?? 0, look[2] ?? 0);
      offset.set(position[0] ?? 4, position[1] ?? 3, position[2] ?? 6).sub(nextTarget);
      if (offset.lengthSq() < 1e-6) offset.set(0, 0, 1);
      const nextSpherical = new Spherical().setFromVector3(offset);
      // `camera-transition` (2.2.0): fly to the new view instead of cutting to it.
      const seconds = clamp(number(element.getAttribute('camera-transition'), 0), 0, 30);
      if (cameraPlaced && seconds > 0 && !shared.reducedMotion) {
        let dTheta = nextSpherical.theta - spherical.theta;
        dTheta -= Math.round(dTheta / (Math.PI * 2)) * Math.PI * 2;
        cameraTween = { target: [target.clone(), nextTarget], radius: [spherical.radius, nextSpherical.radius], phi: [spherical.phi, nextSpherical.phi], theta: [spherical.theta, spherical.theta + dTheta], start: performance.now() / 1000, duration: seconds };
      } else { cameraTween = null; target.copy(nextTarget); spherical.copy(nextSpherical); }
      cameraPlaced = true;
    }
    baseFov = camera.fov = clamp(number(element.getAttribute('fov'), 50), 10, 120);
    camera.position.setFromSpherical(spherical).add(target);
    camera.lookAt(target);
    camera.updateProjectionMatrix();
  }
  function resize() {
    const nextWidth = Math.max(1, Math.round(element.clientWidth)), nextHeight = Math.max(1, Math.round(clamp(number(element.getAttribute('height'), 300), 80, 1200)));
    if (nextWidth === width && nextHeight === height) return;
    width = nextWidth; height = nextHeight;
    element.style.height = `${height}px`;
    const ratio = Math.min(window.devicePixelRatio || 1, limits.scene_pixel_ratio, !cinematic ? Infinity : drawn ? tier.drawn : tier.ratio, ratioCap, Math.sqrt(limits.canvas_pixels / (width * height)));
    renderer.setPixelRatio(ratio);
    renderer.setSize(width, height, false);
    post?.setSize(width, height, ratio);
    shared.uPixelRatio.value = ratio;
    shared.area = width * height;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    dirty = true;
  }
  function place(object, to, light) {
    if (object.userData.keepXZ) object.position.y = to.p[1]; else object.position.fromArray(to.p);
    if (!light) { object.rotation.set(to.r[0], to.r[1], to.r[2]); object.scale.fromArray(to.s); }
  }
  function apply(entry, node) {
    const object = entry.object;
    object.visible = !node.hasAttribute('hidden');
    entry.listens = node.hasAttribute('data-lp-on');
    if (object.userData.fixedPlacement) return;
    const position = numbers(node.getAttribute('position'), [0, 0, 0]), rotation = numbers(node.getAttribute('rotation'), [0, 0, 0]), scale = numbers(node.getAttribute('scale'), [1, 1, 1]);
    const to = { p: [position[0] || 0, position[1] || 0, position[2] || 0], r: [rotation[0] || 0, rotation[1] || 0, rotation[2] || 0], s: [scale[0] ?? 1, scale[1] ?? 1, scale[2] ?? 1] };
    const key = `${to.p}|${to.r}|${to.s}`;
    if (key === entry.placedKey) return;
    // `transition` (2.2.0): the display animates the move itself, with no round trip per frame.
    const seconds = clamp(number(node.getAttribute('transition'), 0), 0, 30), light = node.localName === 'lp-light';
    if (entry.placedKey !== undefined && seconds > 0 && !shared.reducedMotion) {
      entry.tween = { from: { p: object.position.toArray(), r: [object.rotation.x, object.rotation.y, object.rotation.z], s: object.scale.toArray() }, to, start: performance.now() / 1000, duration: seconds, ease: EASE[node.getAttribute('easing') ?? 'ease'] ?? EASE.ease, light };
    } else { entry.tween = null; place(object, to, light); }
    // A directional light's place is where its light comes from; a shadow caster is moved to keep that.
    if (object.isDirectionalLight) { object.userData.dir = new Vector3().fromArray(to.p); if (object.userData.dir.lengthSq() < 1e-8) object.userData.dir.set(0, 1, 0); object.userData.dir.normalize(); }
    entry.placedKey = key;
  }
  /** Brings the three.js objects in line with the checked nodes. Cheap when nothing changed. */
  function sync() {
    if (disposed) return;
    const seen = new Set();
    let lights = 0, objects = 0, vertices = 0;
    const visit = (node, parent) => {
      for (const child of node.children) {
        if (child === canvas || child === overlay || !child.localName.startsWith('lp-')) continue;
        if (++objects > limits.scene_objects) return;
        if (child.localName === 'lp-label3d') { seen.add(child); labels.set(child, parent); continue; }
        const key = signature(child);
        let entry = entries.get(child);
        const live = SCENE_LIVE.has(child.localName) || child.localName === 'lp-light' && entry?.object.userData.kind === (child.getAttribute('kind') ?? 'ambient');
        if (entry && entry.key !== key && live) { entry.object.userData.update(child); entry.key = key; }
        const fresh = !entry || entry.key !== key;
        // The operation check already holds the whole program to this budget; a scene never
        // builds past it, and counts each node once per build, not once per frame.
        const cost = fresh ? sceneVertices(child.localName, shapeOf(child), limits) : entry.vertices;
        if ((vertices += cost) > limits.scene_vertices) return;
        seen.add(child);
        if (child.localName === 'lp-light') lights++;
        if (fresh) {
          const object = build(child, ctx);
          if (entry) { for (const kid of [...entry.object.children].filter(kid => kid.userData.node)) object.add(kid); entry.object.removeFromParent(); release(entry.object); }
          object.userData.node = child;
          object.traverse(item => { item.userData.owner ??= child; });
          entry = { object, key, vertices: cost };
          entries.set(child, entry);
        }
        if (entry.object.parent !== parent) parent.add(entry.object);
        apply(entry, child);
        if (child.localName === 'lp-group3d') visit(child, entry.object);
      }
    };
    visit(element, content);
    for (const [node, entry] of entries) if (!seen.has(node)) { entry.object.removeFromParent(); release(entry.object); entries.delete(node); }
    for (const node of labels.keys()) if (!seen.has(node)) { labels.delete(node); labelNodes.get(node)?.remove(); labelNodes.delete(node); }
    defaults.visible = lights === 0;
    drawEdges(entries, clamp(number(element.getAttribute('edges'), 0), 0, 1), element.getAttribute('background'));
    // `shadows`: the first directional light casts them over what the camera looks at.
    const shadows = element.hasAttribute('shadows');
    if (shadows !== renderer.shadowMap.enabled) {
      // The basic kind compares depths in the shader. The filtered kind relies on a hardware
      // comparison sampler, which reads everything as shadowed in iOS WebKit.
      renderer.shadowMap.enabled = shadows; renderer.shadowMap.type = BasicShadowMap;
      scene.traverse(item => { for (const material of [].concat(item.material ?? [])) material.needsUpdate = true; });
    }
    const nextCaster = shadows ? (lights === 0 ? sun : [...entries.values()].map(entry => entry.object).find(object => object.isDirectionalLight && object.visible) ?? null) : null;
    if (nextCaster !== caster) {
      // A light that stops casting gives its shadow map back.
      if (caster) { caster.castShadow = false; caster.shadow.dispose(); caster.shadow.map = null; }
      caster = nextCaster;
      if (caster) { caster.castShadow = true; const size = tier.name === 'low' ? 1024 : 2048; caster.shadow.mapSize.set(size, size); caster.shadow.bias = -0.0004; caster.shadow.normalBias = 0.04; }
    }
    autoRotate = number(element.getAttribute('auto-rotate'), 0);
    const background = element.getAttribute('background');
    scene.background = background ? colour(background, '#000000') : null;
    // A paused scene has given its reflections back; resuming builds them again.
    applyReflections(paused ? 'none' : element.getAttribute('reflections'));
    // Haze: the fixed materials of meshes, lines and surfaces fade to one colour with distance.
    const fogFar = number(element.getAttribute('fog-far'), 0);
    if (fogFar > 0) {
      const fogNear = clamp(number(element.getAttribute('fog-near'), 0), 0, fogFar), fogColour = colour(element.getAttribute('fog-color') ?? element.getAttribute('sky-horizon') ?? background, '#ffffff');
      if (scene.fog) { scene.fog.color.copy(fogColour); scene.fog.near = fogNear; scene.fog.far = fogFar; } else scene.fog = new Fog(fogColour, fogNear, fogFar);
    } else scene.fog = null;
    canvas.setAttribute('aria-label', element.getAttribute('label') ?? '3D scene');
    // Vertical touch pans stay with the page (or the Host's list); sideways drags and pinches
    // turn and zoom the scene. A mouse drag still turns it every way.
    canvas.style.touchAction = element.hasAttribute('orbit') ? 'pan-y' : '';
    // Cinematic scene (2.2.0): sky, reflections, bloom and impacts go through the fixed passes.
    const nextTier = pickTier(element.getAttribute('quality'), deviceTier);
    if (nextTier !== tier && TIER_ORDER.indexOf(nextTier.name) < TIER_ORDER.indexOf(tier.name)) { tier = nextTier; width = 0; }
    const hasSky = sky.update(element);
    if (hasSky) scene.background = null;
    cinematic = hasSky || element.hasAttribute('bloom') || element.hasAttribute('mirror') || element.hasAttribute('pulse') || element.hasAttribute('dof') || element.hasAttribute('ink');
    // A drawn picture has its edges smoothed in the buffer the scene is drawn into, so its passes are made anew.
    if ((element.getAttribute('tone') === 'neutral') !== drawn) { drawn = !drawn; width = 0; post?.dispose(); post = null; }
    if (cinematic && !post) { post = createPost(renderer, scene, camera, content, () => [sky.mesh, ...[...entries.values()].filter(entry => entry.object.userData.isOcean).map(entry => entry.object)], tier, drawn ? 4 : 0); width = 0; }
    // `tone="neutral"` leaves colours below the highlights as written: flat, painted looks need that.
    renderer.toneMapping = !cinematic ? NoToneMapping : element.getAttribute('tone') === 'neutral' ? NeutralToneMapping : ACESFilmicToneMapping;
    // A filmed sky glows unless told otherwise. A drawn one washes out under bloom, so it glows only when asked.
    post?.set({ mirror: element.hasAttribute('mirror'), bloomStrength: bloomOn ? clamp(number(element.getAttribute('bloom'), hasSky && !drawn ? 0.8 : 0), 0, 3) : 0, exposure: clamp(number(element.getAttribute('exposure'), 1), 0.1, 4), lens: element.getAttribute('tone') === 'neutral' ? 0 : 1,
      dof: clamp(number(element.getAttribute('dof'), 0), 0, 1), ink: clamp(number(element.getAttribute('ink'), 0), 0, 1), inkColor: colour(element.getAttribute('ink-color'), '#22304a') });
    const nextPulse = element.getAttribute('pulse');
    if (nextPulse !== null && pulse !== undefined && nextPulse !== pulse && !shared.reducedMotion) kick = 1;
    pulse = nextPulse;
    follow = element.getAttribute('camera-follow');
    placeCamera();
    resize();
    dirty = true;
    schedule();
  }
  const labelNodes = new Map(), projected = new Vector3();
  // 2.3.0: names never cover each other. The nearer name keeps its point; another one moves just
  // above or below its point, or fades out until the view or the names change. Names already
  // showing go first, those on their point before those moved off it, and a moved one keeps its
  // side until its point is free, so names whose depths cross do not swap places. A faded name
  // stays in the page for assistive technology. `labelPlaces` holds a showing name's side: 0, -1 or 1.
  const labelBoxes = new WeakMap(), labelPlaces = new WeakMap(), LABEL_GAP = 2;
  function drawLabels() {
    // Writes first, then one read of the sizes that changed, then the positions: one layout per frame.
    const shown = [];
    for (const [node, parent] of labels) {
      let label = labelNodes.get(node);
      if (!label) { label = document.createElement('span'); label.className = 'lp-scene-label'; overlay.append(label); labelNodes.set(node, label); }
      const text = node.getAttribute('text') ?? '';
      if (label.textContent !== text) label.textContent = text;
      const position = numbers(node.getAttribute('position'), [0, 0, 0]);
      projected.set(position[0] || 0, position[1] || 0, position[2] || 0);
      parent.updateWorldMatrix(true, false);
      projected.applyMatrix4(parent.matrixWorld).project(camera);
      const visible = projected.z > -1 && projected.z < 1 && !node.hasAttribute('hidden');
      label.style.display = visible ? '' : 'none';
      if (!visible) { labelPlaces.delete(label); continue; }
      label.style.color = node.getAttribute('color') ?? '';
      label.style.background = node.getAttribute('background') ?? '';
      const size = clamp(number(node.getAttribute('size'), 13), 8, 40);
      label.style.fontSize = `${size}px`;
      shown.push({ label, text, size, x: ((projected.x + 1) / 2) * width, y: ((1 - projected.y) / 2) * height, depth: projected.z });
    }
    for (const item of shown) {
      const box = labelBoxes.get(item.label);
      item.box = box && box.text === item.text && box.size === item.size ? box : { text: item.text, size: item.size, width: item.label.offsetWidth, height: item.label.offsetHeight };
      // A scene that is not laid out yet measures nothing: measure again on the next frame.
      if (item.box.width > 0) labelBoxes.set(item.label, item.box);
    }
    const before = item => labelPlaces.get(item.label);
    const rank = item => { const side = before(item); return side === undefined ? 2 : side === 0 ? 0 : 1; };
    shown.sort((a, b) => rank(a) - rank(b) || a.depth - b.depth);
    const taken = [];
    for (const item of shown) {
      const { width: w, height: h } = item.box, step = h + LABEL_GAP;
      let side = null;
      for (const candidate of before(item) === 1 ? [0, 1, -1] : [0, -1, 1]) {
        const left = item.x - w / 2, top = item.y + candidate * step - h / 2;
        if (taken.some(other => left < other.right + LABEL_GAP && left + w + LABEL_GAP > other.left && top < other.bottom + LABEL_GAP && top + h + LABEL_GAP > other.top)) continue;
        taken.push({ left, top, right: left + w, bottom: top + h });
        side = candidate;
        break;
      }
      if (side === null) labelPlaces.delete(item.label);
      else labelPlaces.set(item.label, side);
      item.label.style.opacity = side === null ? '0' : '';
      item.label.style.transform = `translate(-50%, -50%) translate(${item.x}px, ${item.y + (side ?? 0) * step}px)`;
    }
  }
  function render(now) {
    frame = null;
    if (disposed || paused || lost) return;
    const delta = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (autoRotate && !dragging) { spherical.theta += autoRotate * delta; dirty = true; }
    // 2.2.0: live nodes, transitions, camera moves and impacts animate here, frame by frame.
    const t = now / 1000;
    // Reduced motion: what moves by itself holds still. Its clock stops here, and below a scene
    // with nothing else to show draws no frames. Changes the program makes still play.
    shared.uTime.value = shared.reducedMotion ? 0 : t;
    shared.uBurstT.value += delta;
    // 2: something is changing now (full rate); 1: ambient motion only (paced); 0: still.
    let need = sky.mesh.visible && (shared.sky.uStars.value > 0 || shared.sky.uClouds.value > 0) ? 1 : 0;
    let animating = false;
    for (const entry of entries.values()) {
      if (entry.tween) {
        const tw = entry.tween, k = clamp((t - tw.start) / tw.duration, 0, 1), e = tw.ease(k), mix = (a, b) => a.map((value, i) => value + (b[i] - value) * e);
        place(entry.object, { p: mix(tw.from.p, tw.to.p), r: mix(tw.from.r, tw.to.r), s: mix(tw.from.s, tw.to.s) }, tw.light);
        if (k >= 1) entry.tween = null;
        animating = true;
      }
      const tick = entry.object.userData.tick;
      if (entry.object.visible) { const level = tick ? Number(tick(t, delta, camera)) || 0 : entry.object.userData.animated ? 1 : 0; if (level > need) need = level; }
    }
    if (cameraTween) {
      const c = cameraTween, e = EASE.ease(clamp((t - c.start) / c.duration, 0, 1));
      target.lerpVectors(c.target[0], c.target[1], e);
      spherical.radius = c.radius[0] + (c.radius[1] - c.radius[0]) * e; spherical.phi = c.phi[0] + (c.phi[1] - c.phi[0]) * e; spherical.theta = c.theta[0] + (c.theta[1] - c.theta[0]) * e;
      if (e >= 1) cameraTween = null;
      animating = true;
    }
    if (follow && !cameraTween) {
      for (const entry of entries.values()) {
        if (entry.object.userData.node?.getAttribute('name') !== follow) continue;
        // A flock says where its birds are; any other named node is followed at its own place,
        // and only while the view still has to catch up, so a still scene stays still. Birds
        // that reduced motion holds in place are followed the same way.
        const live = entry.object.userData.focus;
        if (live) live(focus); else entry.object.getWorldPosition(focus);
        focus.sub(target);
        if ((live && !shared.reducedMotion) || focus.lengthSq() > 1e-8) { target.add(focus.multiplyScalar(Math.min(1, delta * (live ? 1.2 : 3)))); animating = true; }
        break;
      }
    }
    if (kick > 0.002) { kick *= Math.exp(-delta * 3.2); animating = true; } else kick = 0;
    if (need === 1 && shared.reducedMotion) need = 0;
    if (animating || autoRotate || dragging || dirty) need = 2;
    if (!need) return;
    // Ambient motion alone is drawn at the tier's pace (30 fps on phones) whatever the screen's own
    // rate, leaving the GPU to the list: the frame waits until that much time has passed.
    if (need === 1 && cinematic && now - lastDrawn < 1000 / tier.ambientFps - 2) { schedule(); return; }
    const gap = now - lastDrawn, ambientOnly = need === 1;
    lastDrawn = now;
    dirty = false;
    resize();
    camera.position.setFromSpherical(spherical).add(target);
    camera.lookAt(target);
    const speed = camera.position.distanceTo(lastCamera) / Math.max(delta, 1e-3);
    lastCamera.copy(camera.position);
    shake.set((Math.random() - 0.5) * kick * 0.22, (Math.random() - 0.5) * kick * 0.22, 0).applyQuaternion(camera.quaternion);
    camera.position.add(shake);
    camera.fov = baseFov + kick * 7;
    camera.updateProjectionMatrix();
    sky.mesh.position.copy(camera.position);
    if (caster) {
      // The shadow map covers what the camera looks at, from where the light is described to come.
      const reach = clamp(spherical.radius * 2.2, 6, 90), box = caster.shadow.camera;
      if (Math.abs(box.right - reach) > reach * 0.1) { box.left = box.bottom = -reach; box.right = box.top = reach; box.near = 1; box.far = reach * 6; box.updateProjectionMatrix(); }
      caster.target.position.copy(target);
      caster.position.copy(target).addScaledVector(caster.userData.dir, reach * 3);
      caster.target.updateMatrixWorld();
    }
    if (cinematic && post) {
      const look = post.look;
      look.uDepth.value.set(camera.near, camera.far, spherical.radius);
      look.uTime.value = t;
      look.uSpeed.value += ((shared.reducedMotion ? 0 : clamp(speed / 45, 0, 1)) - look.uSpeed.value) * Math.min(1, delta * 6);
      look.uCA.value = kick * 0.8 + look.uSpeed.value * 0.3;
      look.uFlash.value = kick * 0.5;
      post.render(delta);
    } else renderer.render(scene, camera);
    camera.position.sub(shake);
    camera.fov = baseFov;
    drawLabels();
    options.onFrame?.();
    // A cinematic scene that stays slow lowers its pixel ratio, then drops bloom.
    if (cinematic && keepsUp(now, gap, ambientOnly)) {
      if (renderer.getPixelRatio() > 1) { ratioCap = Math.max(1, renderer.getPixelRatio() - 0.25); width = 0; } else if (bloomOn) { bloomOn = false; post?.dropBloom(); }
    }
    if (need) schedule();
  }
  function schedule() { if (frame === null && !paused && !disposed) frame = requestAnimationFrame(render); }

  // ---- Looking around and picking, handled here so a drag needs no round trip -----------
  const raycaster = new Raycaster(), pointer = new Vector2();
  let dragging = null, hovered = null;
  const met = new Vector3();
  const pinch = new Map();
  function pick(event) {
    const rect = canvas.getBoundingClientRect();
    pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    for (const hit of raycaster.intersectObjects(scene.children, true)) {
      for (let object = hit.object; object; object = object.parent) {
        const node = object.userData.node ?? object.userData.owner;
        if (node && object.visible) { for (let at = node; at && at !== element; at = at.parentElement) if (at.hasAttribute('data-lp-on')) { met.copy(hit.point); return node; } break; }
      }
    }
    return null;
  }
  // A picked node receives a page event of its own, so the display's ordinary event path
  // (listeners, bubbling to the scene, payload) applies to 3D objects without special cases.
  // `at` is where the pointer's ray met the object; the display passes it on as `event.point`.
  const emit = (node, type, event, at) => {
    const out = new PointerEvent(type, { bubbles: type !== 'pointerenter' && type !== 'pointerleave', cancelable: true, composed: true, clientX: event.clientX, clientY: event.clientY, pointerId: event.pointerId, pointerType: event.pointerType, isPrimary: event.isPrimary, button: event.button, buttons: event.buttons });
    if (at) out.lpPoint = [at.x, at.y, at.z];
    node.dispatchEvent(out);
  };
  /** Where the pointer's ray meets one node's own object now, or null: a drag may leave it. */
  const meet = (node, event) => {
    const entry = entries.get(node), rect = canvas.getBoundingClientRect();
    if (!entry) return null;
    pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    const hit = raycaster.intersectObject(entry.object, true)[0];
    return hit ? met.copy(hit.point) : null;
  };
  const signal = options.signal;
  // Capture keeps a drag alive outside the canvas. It is refused for a pointer that is already
  // up and for events a test dispatches by hand; the press itself still counts.
  const capture = event => { try { canvas.setPointerCapture(event.pointerId); } catch (_) { /* no capture, plain events still arrive */ } };
  canvas.addEventListener('pointerdown', event => {
    const node = pick(event);
    if (node) { event.stopPropagation(); emit(node, 'pointerdown', event, met); dragging = { node, moved: false }; capture(event); return; }
    if (!element.hasAttribute('orbit')) return;
    pinch.set(event.pointerId, { x: event.clientX, y: event.clientY });
    dragging = { x: event.clientX, y: event.clientY, moved: false };
    capture(event);
  }, { signal });
  canvas.addEventListener('pointermove', event => {
    if (dragging?.node) { event.stopPropagation(); dragging.moved = true; emit(dragging.node, 'pointermove', event, meet(dragging.node, event)); return; }
    if (dragging) {
      const previous = pinch.get(event.pointerId);
      if (pinch.size === 2 && previous) {
        const other = [...pinch].find(entry => entry[0] !== event.pointerId)[1];
        const before = Math.hypot(previous.x - other.x, previous.y - other.y), after = Math.hypot(event.clientX - other.x, event.clientY - other.y);
        if (before > 0 && after > 0) spherical.radius = clamp(spherical.radius * (before / after), 0.2, 500);
      } else {
        spherical.theta -= ((event.clientX - dragging.x) / Math.max(1, width)) * Math.PI * 2;
        spherical.phi = clamp(spherical.phi - ((event.clientY - dragging.y) / Math.max(1, height)) * Math.PI, 0.05, Math.PI - 0.05);
      }
      if (previous) { previous.x = event.clientX; previous.y = event.clientY; }
      dragging.x = event.clientX; dragging.y = event.clientY; dragging.moved = userMoved = true;
      dirty = true;
      schedule();
      return;
    }
    const node = pick(event);
    if (node !== hovered) { if (hovered) emit(hovered, 'pointerleave', event); if (node) emit(node, 'pointerenter', event, met); hovered = node; canvas.style.cursor = node ? 'pointer' : ''; }
    if (node) emit(node, 'pointermove', event, met);
  }, { signal });
  const end = event => {
    pinch.delete(event.pointerId);
    if (dragging?.node) { event.stopPropagation(); emit(dragging.node, 'pointerup', event, meet(dragging.node, event)); if (event.type === 'pointerup' && pick(event) === dragging.node) emit(dragging.node, 'click', event, met); }
    if (!pinch.size) dragging = null;
  };
  canvas.addEventListener('pointerup', end, { signal });
  canvas.addEventListener('pointercancel', end, { signal });
  // The page click that follows a picked object's pointerup was already delivered above.
  canvas.addEventListener('click', event => { if (pick(event)) event.stopPropagation(); }, { signal });
  canvas.addEventListener('wheel', event => {
    if (!element.hasAttribute('orbit')) return;
    event.preventDefault();
    spherical.radius = clamp(spherical.radius * Math.exp(event.deltaY * 0.001), 0.2, 500);
    userMoved = dirty = true;
    schedule();
  }, { signal, passive: false });
  // Asking the browser to restore the context is only right while the scene is alive:
  // dispose() loses the context on purpose to give it back.
  canvas.addEventListener('webglcontextlost', event => { if (disposed) return; event.preventDefault(); lost = true; options.onLost?.(); }, { signal });
  // A restored context comes back with empty render targets, so the reflections are built again.
  canvas.addEventListener('webglcontextrestored', () => {
    if (disposed) return;
    lost = false; dirty = true;
    if (envRT) { envRT.dispose(); envRT = null; }
    pmrem?.dispose(); pmrem = null;
    scene.environment = null; envMode = 'none';
    options.onRestored?.();
    sync();
    schedule();
  }, { signal });
  // Interactive points (2.2.0): the pointer's ray pushes them aside and a tap sends out a ring,
  // both inside the display, with no round trip.
  const rayFrom = event => {
    const rect = canvas.getBoundingClientRect();
    pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    shared.uRayO.value.copy(raycaster.ray.origin); shared.uRayD.value.copy(raycaster.ray.direction);
  };
  let tap = null;
  canvas.addEventListener('pointermove', event => { rayFrom(event); shared.rayOn = event.pointerType === 'mouse' || event.buttons ? 1 : 0; schedule(); }, { signal });
  canvas.addEventListener('pointerleave', () => schedule(), { signal });
  canvas.addEventListener('pointerleave', () => { shared.rayOn = 0; }, { signal });
  canvas.addEventListener('pointerdown', event => { tap = { x: event.clientX, y: event.clientY, at: performance.now() }; }, { signal });
  canvas.addEventListener('pointerup', event => {
    if (tap && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) < 8 && performance.now() - tap.at < 350) {
      rayFrom(event);
      const plane = new Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new Vector3()).negate(), target);
      if (raycaster.ray.intersectPlane(plane, shared.uBurstC.value)) { shared.uBurstT.value = 0; dirty = true; schedule(); }
    }
    tap = null;
    if (event.pointerType !== 'mouse') shared.rayOn = 0;
  }, { signal });
  const observer = new ResizeObserver(() => { dirty = true; schedule(); });
  observer.observe(element);

  return {
    sync,
    /** The screen box of one drawn scene node, for tools that need to find it; null when it is not drawn. */
    rect(node) {
      const entry = entries.get(node), bounds = canvas.getBoundingClientRect();
      if (!entry) return null;
      const box = new Box3().setFromObject(entry.object), corner = new Vector3();
      let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
      for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
        corner.set(x, y, z).project(camera);
        const px = bounds.left + ((corner.x + 1) / 2) * bounds.width, py = bounds.top + ((1 - corner.y) / 2) * bounds.height;
        left = Math.min(left, px); right = Math.max(right, px); top = Math.min(top, py); bottom = Math.max(bottom, py);
      }
      return { x: left, y: top, width: right - left, height: bottom - top };
    },
    get userMoved() { return userMoved; },
    setPaused(value) {
      paused = value;
      if (paused) {
        // A paused scene gives its GPU memory back (passes and the drawing buffer), so a list of
        // many scenes stays within a phone's budget; resuming rebuilds them.
        if (frame !== null) { cancelAnimationFrame(frame); frame = null; }
        post?.dispose(); post = null;
        if (envRT) { envRT.dispose(); envRT = null; scene.environment = null; envMode = 'none'; }
        renderer.setSize(1, 1, false);
        width = 0;
      } else { last = performance.now(); dirty = true; sync(); }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      for (const entry of entries.values()) release(entry.object);
      entries.clear();
      if (envRT) { envRT.dispose(); envRT = null; }
      if (pmrem) { pmrem.dispose(); pmrem = null; }
      rampTexture?.dispose();
      post?.dispose();
      sky.mesh.geometry.dispose();
      sky.mesh.material.dispose();
      renderer.dispose();
      // Give the context back at once: a page may hold only a few WebGL contexts.
      renderer.forceContextLoss();
      canvas.remove();
      overlay.remove();
    },
  };
}

globalThis.__lpScene3d = Object.freeze({ mount });
