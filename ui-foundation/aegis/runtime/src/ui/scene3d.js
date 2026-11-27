// The on-demand scene module. It draws what the checked scene nodes describe, with a pinned
// three.js on a real WebGL canvas. A program never reaches three.js or WebGL: it only sets
// the attributes that `protocol.js` has already checked, and this fixed code reads them.
import {
  AmbientLight, BoxGeometry, BufferGeometry, CircleGeometry, Color, ConeGeometry, CylinderGeometry,
  DirectionalLight, DoubleSide, Float32BufferAttribute, GridHelper, Group, HemisphereLight,
  IcosahedronGeometry, Line, LineBasicMaterial, LineDashedMaterial, LineLoop, Mesh,
  MeshBasicMaterial, MeshStandardMaterial, OctahedronGeometry, PerspectiveCamera, PlaneGeometry,
  PointLight, Raycaster, RingGeometry, Scene, SphereGeometry, Spherical, TetrahedronGeometry,
  TorusGeometry, Vector2, Vector3, WebGLRenderer, Box3, FrontSide, SRGBColorSpace, Plane, NoToneMapping,
} from 'three';
import { UI_LIMITS as limits, SCENE_PLACEMENT, SCENE_LIVE, sceneVertices } from './catalog.js';
import { createPoints } from './scene/points.js';
import { createOcean } from './scene/ocean.js';
import { createFlock } from './scene/flock.js';
import { createShaft } from './scene/shaft.js';
import { createSky, skyUniforms } from './scene/sky.js';
import { createPost } from './scene/post.js';
import { autoTier, pickTier, reducedMotion, TIERS } from './scene/tier.js';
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
    for (const material of [].concat(item.material ?? [])) material.dispose();
  });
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
    const kind = get('kind') ?? 'ambient', color = colour(get('color'), '#ffffff'), intensity = clamp(number(get('intensity'), 1), 0, 20);
    if (kind === 'directional') return new DirectionalLight(color, intensity);
    if (kind === 'point') return new PointLight(color, intensity, 0, 0);
    if (kind === 'hemisphere') return new HemisphereLight(color, colour(get('ground-color'), '#44403c'), intensity);
    return new AmbientLight(color, intensity);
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
    const material = get('material') === 'basic' ? new MeshBasicMaterial(common)
      : new MeshStandardMaterial({ ...common, metalness: clamp(number(get('metalness'), 0.1), 0, 1), roughness: clamp(number(get('roughness'), 0.6), 0, 1), emissive: colour(get('emissive'), '#000000'), flatShading: get('material') === 'flat' });
    return new Mesh((Object.hasOwn(geometries, kind) ? geometries[kind] : geometries.box)(args), material);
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
    return new Mesh(geometry, new MeshStandardMaterial({ vertexColors: true, side: DoubleSide, roughness: 0.7, metalness: 0, wireframe: element.hasAttribute('wireframe'), transparent: opacity < 1, opacity }));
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
  defaults.add(sun);
  scene.add(defaults);
  // What the 2.2.0 effects share: time, pixel ratio, the pointer's ray and the last tap.
  const shared = { uTime: { value: 0 }, uPixelRatio: { value: 1 }, uRayO: { value: new Vector3() }, uRayD: { value: new Vector3(0, 0, -1) }, uBurstC: { value: new Vector3() }, uBurstT: { value: 99 }, rayOn: 0, area: 640 * 400, sky: skyUniforms(), reducedMotion: reducedMotion() };
  const TIER_ORDER = ['low', 'medium', 'high'], deviceTier = autoTier();
  let tier = pickTier(element.getAttribute('quality'), deviceTier), ratioCap = Infinity, bloomOn = true, slowSeconds = 0, frames = 0, fpsSince = performance.now();
  const ctx = { shared, get tier() { return tier; } };
  const content = new Group();
  scene.add(content);
  const sky = createSky(shared);
  scene.add(sky.mesh);
  let lastDrawn = 0, post = null, cinematic = false, pulse, kick = 0, follow = null, cameraTween = null, cameraPlaced = false, baseFov = 50;
  const lastCamera = new Vector3(), focus = new Vector3(), shake = new Vector3();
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
    const ratio = Math.min(window.devicePixelRatio || 1, limits.scene_pixel_ratio, cinematic ? tier.ratio : Infinity, ratioCap, Math.sqrt(limits.canvas_pixels / (width * height)));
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
        if (entry && entry.key !== key && SCENE_LIVE.has(child.localName)) { entry.object.userData.update(child); entry.key = key; }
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
    autoRotate = number(element.getAttribute('auto-rotate'), 0);
    const background = element.getAttribute('background');
    scene.background = background ? colour(background, '#000000') : null;
    canvas.setAttribute('aria-label', element.getAttribute('label') ?? '3D scene');
    // Vertical touch pans stay with the page (or the Host's list); sideways drags and pinches
    // turn and zoom the scene. A mouse drag still turns it every way.
    canvas.style.touchAction = element.hasAttribute('orbit') ? 'pan-y' : '';
    // Cinematic scene (2.2.0): sky, reflections, bloom and impacts go through the fixed passes.
    const nextTier = pickTier(element.getAttribute('quality'), deviceTier);
    if (nextTier !== tier && TIER_ORDER.indexOf(nextTier.name) < TIER_ORDER.indexOf(tier.name)) { tier = nextTier; width = 0; }
    const hasSky = sky.update(element);
    if (hasSky) scene.background = null;
    cinematic = hasSky || element.hasAttribute('bloom') || element.hasAttribute('mirror') || element.hasAttribute('pulse');
    if (cinematic && !post) { post = createPost(renderer, scene, camera, content, () => [sky.mesh, ...[...entries.values()].filter(entry => entry.object.userData.isOcean).map(entry => entry.object)], tier); width = 0; }
    renderer.toneMapping = cinematic ? renderer.toneMapping : NoToneMapping;
    post?.set({ mirror: element.hasAttribute('mirror'), bloomStrength: bloomOn ? clamp(number(element.getAttribute('bloom'), hasSky ? 0.8 : 0), 0, 3) : 0, exposure: clamp(number(element.getAttribute('exposure'), 1), 0.1, 4) });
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
  function drawLabels() {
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
      if (!visible) continue;
      label.style.transform = `translate(-50%, -50%) translate(${((projected.x + 1) / 2) * width}px, ${((1 - projected.y) / 2) * height}px)`;
      label.style.color = node.getAttribute('color') ?? '';
      label.style.background = node.getAttribute('background') ?? '';
      label.style.fontSize = `${clamp(number(node.getAttribute('size'), 13), 8, 40)}px`;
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
    shared.uTime.value = t;
    shared.uBurstT.value += delta;
    // 2: something is changing now (full rate); 1: ambient motion only (paced); 0: still.
    let need = sky.mesh.visible && shared.sky.uStars.value > 0 ? 1 : 0;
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
      for (const entry of entries.values()) if (entry.object.userData.focus && entry.object.userData.node?.getAttribute('name') === follow) { entry.object.userData.focus(focus); target.add(focus.sub(target).multiplyScalar(Math.min(1, delta * 1.2))); animating = true; break; }
    }
    if (kick > 0.002) { kick *= Math.exp(-delta * 3.2); animating = true; } else kick = 0;
    if (animating || autoRotate || dragging || dirty) need = 2;
    if (need) dirty = true;
    if (!dirty) return;
    // Ambient motion alone is drawn at the tier's pace (30 fps on phones), leaving the GPU to the list.
    if (need === 1 && cinematic && now - lastDrawn < 1000 / tier.ambientFps - 2) { schedule(); return; }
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
    if (cinematic && post) {
      const look = post.look;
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
    // A cinematic scene that stays below 40 fps lowers its pixel ratio, then drops bloom.
    if (cinematic) {
      frames++;
      if (now - fpsSince >= 1000) {
        const fps = (frames * 1000) / (now - fpsSince);
        frames = 0; fpsSince = now; slowSeconds = fps < 40 ? slowSeconds + 1 : 0;
        if (slowSeconds >= 2) { slowSeconds = 0; if (renderer.getPixelRatio() > 1) { ratioCap = Math.max(1, renderer.getPixelRatio() - 0.25); width = 0; } else if (bloomOn) { bloomOn = false; post?.dropBloom(); } }
      }
    }
    if (need) schedule();
  }
  function schedule() { if (frame === null && !paused && !disposed) frame = requestAnimationFrame(render); }

  // ---- Looking around and picking, handled here so a drag needs no round trip -----------
  const raycaster = new Raycaster(), pointer = new Vector2();
  let dragging = null, hovered = null;
  const pinch = new Map();
  function pick(event) {
    const rect = canvas.getBoundingClientRect();
    pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    for (const hit of raycaster.intersectObjects(scene.children, true)) {
      for (let object = hit.object; object; object = object.parent) {
        const node = object.userData.node ?? object.userData.owner;
        if (node && object.visible) { for (let at = node; at && at !== element; at = at.parentElement) if (at.hasAttribute('data-lp-on')) return node; break; }
      }
    }
    return null;
  }
  // A picked node receives a page event of its own, so the display's ordinary event path
  // (listeners, bubbling to the scene, payload) applies to 3D objects without special cases.
  const emit = (node, type, event) => node.dispatchEvent(new PointerEvent(type, { bubbles: type !== 'pointerenter' && type !== 'pointerleave', cancelable: true, composed: true, clientX: event.clientX, clientY: event.clientY, pointerId: event.pointerId, pointerType: event.pointerType, isPrimary: event.isPrimary, button: event.button, buttons: event.buttons }));
  const signal = options.signal;
  // Capture keeps a drag alive outside the canvas. It is refused for a pointer that is already
  // up and for events a test dispatches by hand; the press itself still counts.
  const capture = event => { try { canvas.setPointerCapture(event.pointerId); } catch (_) { /* no capture, plain events still arrive */ } };
  canvas.addEventListener('pointerdown', event => {
    const node = pick(event);
    if (node) { event.stopPropagation(); emit(node, 'pointerdown', event); dragging = { node, moved: false }; capture(event); return; }
    if (!element.hasAttribute('orbit')) return;
    pinch.set(event.pointerId, { x: event.clientX, y: event.clientY });
    dragging = { x: event.clientX, y: event.clientY, moved: false };
    capture(event);
  }, { signal });
  canvas.addEventListener('pointermove', event => {
    if (dragging?.node) { event.stopPropagation(); dragging.moved = true; emit(dragging.node, 'pointermove', event); return; }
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
    if (node !== hovered) { if (hovered) emit(hovered, 'pointerleave', event); if (node) emit(node, 'pointerenter', event); hovered = node; canvas.style.cursor = node ? 'pointer' : ''; }
    if (node) emit(node, 'pointermove', event);
  }, { signal });
  const end = event => {
    pinch.delete(event.pointerId);
    if (dragging?.node) { event.stopPropagation(); emit(dragging.node, 'pointerup', event); if (event.type === 'pointerup' && pick(event) === dragging.node) emit(dragging.node, 'click', event); }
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
  canvas.addEventListener('webglcontextrestored', () => { if (disposed) return; lost = false; dirty = true; options.onRestored?.(); schedule(); }, { signal });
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
