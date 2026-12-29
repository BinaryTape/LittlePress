// The stage: renderer, light, ground, camera and film that fit the scene by themselves.
import { Box3, DirectionalLight, FogExp2, Group, HalfFloatType, HemisphereLight, Matrix4, Mesh, MeshBasicMaterial, NoToneMapping, PCFShadowMap, PerspectiveCamera, Plane, PlaneGeometry, PMREMGenerator, Raycaster, Scene, SRGBColorSpace, Timer, Vector2, Vector3, Vector4, WebGLRenderer, WebGLRenderTarget } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { material, surroundings } from './materials.js';
import { GLASS_LAYER } from './wet-glass.js';
import { createSky, lightRoom, MOODS } from './sky.js';
import { createFilm } from './film.js';
import { createLabels } from './labels.js';
import { createPace } from './pace.js';
import { createLines } from './lines.js';
import { cutAway, ghost, section } from './ghost.js';
import { view } from './view.js';

const CHOSEN = 5;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/**
 * `mood`: studio, night, day, sunset, overcast, rain or space. `floor`: a material name, or null for none.
 * Add objects with `stage.add(...)`; the camera, light, shadow, haze and ground follow their size.
 * `lens` is its focal length in millimetres, as on a camera; `blur` 0 to 1 softens what is out of focus. `cutaway` leaves out walls and
 * roofs that stand between the camera and what they enclose; `opening` starts with a short camera move;
 * `drift` sways the camera slowly while nobody touches the board.
 */
export function createStage({ mood = 'studio', floor, floorColor, wet, motionBlur = 0, lens, blur, fov = lens >= 8 ? (Math.atan(12 / Math.min(200, lens)) * 360) / Math.PI : 42, orbit = true, autoRotate = 0, cutaway = true, opening = true, drift = floor === 'grid' && !autoRotate } = {}) {
  const look = { ...(MOODS[mood] ?? MOODS.studio) };
  if (floor === 'grid' && !look.stars) look.key *= 1.3; // a light board is close to white
  view.light = Boolean(look.softboxes && !look.stars);
  const renderer = new WebGLRenderer({ canvas: view.canvas, antialias: false, powerPreference: 'high-performance' });
  renderer.outputColorSpace = SRGBColorSpace; renderer.toneMapping = NoToneMapping;
  renderer.localClippingEnabled = true; renderer.shadowMap.enabled = true; renderer.shadowMap.type = PCFShadowMap;
  const scene = new Scene(), camera = new PerspectiveCamera(fov, 1, 0.1, 4000), content = new Group();
  camera.position.set(6, 5, 8);
  const sky = createSky(look); scene.add(sky, content, camera);
  const pmrem = new PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(lightRoom(look), 0.02, 0.1, 100).texture; scene.environmentIntensity = look.environment;
  const sun = new DirectionalLight(look.sunColour, look.sunPower), sunFrom = new Vector3(...look.sun).normalize();
  sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.radius = 3; sun.shadow.bias = -0.0003; sun.shadow.normalBias = 0.03;
  scene.add(sun, sun.target, new HemisphereLight(look.horizon, look.ground, look.fill));
  scene.fog = new FogExp2(look.horizon, 0);
  surroundings.wet.value = wet ?? look.wet ?? 0;
  const film = createFilm(renderer, look, { motionBlur });
  const controls = new OrbitControls(camera, view);
  Object.assign(controls, { enableDamping: true, dampingFactor: 0.07, enabled: orbit, maxPolarAngle: Math.PI * 0.495, autoRotate: autoRotate !== 0, autoRotateSpeed: autoRotate * 9.55 });
  controls.addEventListener('start', () => { touched = true; flight = null; });

  // The ground: far larger than anything on it, so haze hides its edge.
  const lined = floor === 'grid', pale = !look.stars, floorKind = floor === undefined ? look.floor : lined ? 'polished' : floor;
  let ground = null;
  if (floorKind) { ground = new Mesh(new PlaneGeometry(1, 1).rotateX(-Math.PI / 2), typeof floorKind === 'string' ? material(floorKind, { world: true, ...(lined ? (pale ? { color: '#d5dde6', roughness: 0.3 } : {}) : { color: floorColor ?? (floor === undefined ? look.floorColour : undefined) }) }) : floorKind); ground.receiveShadow = true; ground.material.envMap = scene.environment; ground.material.envMapIntensity = look.environment * (look.softboxes && look.stars ? 0.12 : 0.7); if (ground.material.userData.detail) { const { A } = ground.material.userData.detail; A.z *= 0.55; } ground.userData.kit = true; ground.position.y = -0.002; ground.raycast = () => {}; scene.add(ground); }

  const lines = lined && createLines(floorColor, pale); if (lines) scene.add(lines.mesh);

  // What the ground reflects: the scene drawn once more from below the plane y = 0.
  const mirror = new WebGLRenderTarget(2, 2, { type: HalfFloatType, samples: 2 }), mirrorCamera = new PerspectiveCamera(), under = new Plane(), clip = new Vector4(), q = new Vector4();
  surroundings.mirror.value = mirror.texture;
  let shiny = null; const flatBox = new Box3();
  function drawMirror() {
    if (shiny === null) { shiny = []; scene.traverse(item => { if (!item.isMesh || item.isInstancedMesh || ![].concat(item.material).some(m => m?.userData?.mirror)) return; if (!item.geometry.boundingBox) item.geometry.computeBoundingBox(); flatBox.copy(item.geometry.boundingBox).applyMatrix4(item.matrixWorld); if (item === ground || Math.abs(flatBox.max.y - surroundings.level.value) < 0.12) shiny.push(item); }); }
    const wanted = shiny.length > 0 && camera.position.y > surroundings.level.value + 0.02 && (surroundings.wet.value > 0.2 || shiny.some(item => [].concat(item.material).some(m => m.userData?.shiny)));
    surroundings.mirrorOn.value = wanted ? 1 : 0;
    if (!wanted) return;
    camera.updateMatrixWorld();
    mirrorCamera.copy(camera, false);
    const level = surroundings.level.value, flip = new Matrix4().makeTranslation(0, level * 2, 0).multiply(new Matrix4().makeScale(1, -1, 1));
    mirrorCamera.matrixAutoUpdate = false; mirrorCamera.matrixWorldAutoUpdate = false;
    // Mirrored twice (the world, and the picture left to right), so faces keep their winding.
    mirrorCamera.matrixWorld.copy(flip).multiply(camera.matrixWorld).multiply(new Matrix4().makeScale(1, -1, 1));
    mirrorCamera.matrixWorldInverse.copy(mirrorCamera.matrixWorld).invert();
    mirrorCamera.projectionMatrix.copy(camera.projectionMatrix);
    surroundings.mirrorMatrix.value.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(mirrorCamera.projectionMatrix).multiply(mirrorCamera.matrixWorldInverse);
    // Nothing below the ground may show in it: the near plane is laid on the ground.
    under.setFromNormalAndCoplanarPoint(new Vector3(0, 1, 0), new Vector3(0, level - 0.01, 0)).applyMatrix4(mirrorCamera.matrixWorldInverse);
    clip.set(under.normal.x, under.normal.y, under.normal.z, under.constant);
    const p = mirrorCamera.projectionMatrix, e = p.elements;
    q.set((Math.sign(clip.x) + e[8]) / e[0], (Math.sign(clip.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
    clip.multiplyScalar(2 / clip.dot(q));
    e[2] = clip.x; e[6] = clip.y; e[10] = clip.z + 1; e[14] = clip.w;
    mirrorCamera.projectionMatrixInverse.copy(p).invert();
    const shown = shiny.map(item => item.visible); for (const item of shiny) item.visible = false;
    for (const item of hidden) item.visible = false;
    const auto = renderer.shadowMap.autoUpdate; renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(mirror); renderer.clear(); renderer.render(scene, mirrorCamera);
    renderer.shadowMap.autoUpdate = auto;
    shiny.forEach((item, i) => { item.visible = shown[i]; }); for (const item of hidden) item.visible = true;
  }
  let hidden = []; // things too near the camera to be seen in the ground: what it rides in

  // ---- Framing ------------------------------------------------------------------------
  const bounds = new Box3(), size = new Vector3(), middle = new Vector3(), ray = new Raycaster();
  let framed = null, touched = false, reach = 10, flight = null;
  const counts = item => (item.isMesh || item.isPoints || item.isLine) && !item.userData.kit && !item.userData.backdrop;
  // Skies and star fields are drawn round everything: they are seen from inside, or are points far beyond the rest.
  const inner = item => item.isMesh && [].concat(item.material)[0]?.side === 1;
  /**
   * The box round `objects`. Flat ground reaches far beyond what stands on it, so only its part near that counts.
   */
  const measure = objects => {
    bounds.makeEmpty(); const ground = new Box3(), air = new Box3(), box = new Box3();
    for (const object of objects) { object.updateWorldMatrix(true, true); object.traverseVisible(item => { if (!counts(item) || inner(item)) return; item.geometry.boundingBox ?? item.geometry.computeBoundingBox(); if (item.isInstancedMesh) { item.computeBoundingBox(); box.copy(item.boundingBox); } else box.copy(item.geometry.boundingBox); box.applyMatrix4(item.matrixWorld); if (!Number.isFinite(box.min.x + box.max.x + box.min.y + box.max.y + box.min.z + box.max.z)) return; (item.isPoints ? air : low(box) ? ground : bounds).union(box); }); }
    if (bounds.isEmpty()) return bounds.union(ground.isEmpty() ? air : ground);
    const span = bounds.getSize(new Vector3()).length(); if (!ground.isEmpty()) bounds.union(ground.intersect(box.copy(bounds).expandByScalar(span * 0.08))); if (!air.isEmpty() && air.getSize(new Vector3()).length() < span * 1.5) bounds.union(air);
    return bounds;
  };
  const low = box => box.max.y - box.min.y < Math.max(box.max.x - box.min.x, box.max.z - box.min.z) * 0.02 && Math.abs(box.max.y) < Math.max(box.max.x - box.min.x, box.max.z - box.min.z) * 0.02;
  function fit() {
    const whole = measure(content.children); if (whole.isEmpty()) return;
    reach = Math.max(0.02, whole.getSize(size).length() / 2);
    if (ground) { ground.scale.setScalar(reach * 60); const d = ground.material.userData.detail, k = Math.max(0.05, reach / 14); if (d) { d.home ??= [d.A.x, d.A.y, d.D.x, d.D.y, d.D.z]; const [a, b, x, y, z] = d.home; d.A.x = a * k; d.A.y = b * k; d.D.x = x * Math.max(k, 0.05); d.D.y = y * Math.max(k, 0.05); d.D.z = z * k; } }
    const from = Math.max(camera.position.distanceTo(controls.target), reach * 0.6);
    scene.fog.density = look.haze / (from + reach);
    camera.near = clamp(from / 400, 0.005, 1); camera.far = Math.max(400, reach * 80); camera.updateProjectionMatrix();
    film.reach.value = clamp(reach * 0.07, 0.004, 2.5); film.still.value = 0.1;
    if (ground) {
      // It lies at y = 0, or under a broad base, or under everything where a program built round the origin.
      const box = new Box3(), all = whole.getSize(new Vector3()), foot = all.x * all.z; let base = 0, sunk = 0, many = 0, own = false;
      content.traverseVisible(item => { if (!counts(item) || inner(item) || !(item.isInstancedMesh ? item.boundingBox : item.geometry.boundingBox)) return; box.copy(item.isInstancedMesh ? item.boundingBox : item.geometry.boundingBox).applyMatrix4(item.matrixWorld); const area = (box.max.x - box.min.x) * (box.max.z - box.min.z);
        if (low(box)) { if (area > foot * 0.9 && Math.abs(box.max.y) < reach * 0.01) own = true; return; } many++; if (box.min.y < whole.max.y * -0.06) sunk++; if (box.max.y < all.y * 0.3 && box.min.y < base && area > foot * 0.45) base = box.min.y; });
      const deep = sunk > many * 0.2 && !base; surroundings.level.value = deep ? whole.min.y : 0;
      ground.position.y = (deep ? whole.min.y : base) - (own ? reach * 0.02 : clamp(reach * 0.002, 0.0005, 0.04));
      if (lines) { lines.fit(reach, ground.position.y); whole.getCenter(middle); lines.mesh.position.x = middle.x; lines.mesh.position.z = middle.z; }
    }
    whole.getCenter(middle); const span = clamp(reach * 1.05, 0.05, 160);
    sunSpan = span; sunAt.copy(middle);
  }
  let sunSpan = 20; const sunAt = new Vector3();
  function placeSun() {
    const s = sun.shadow.camera; if (s.right !== sunSpan) { s.left = s.bottom = -sunSpan; s.right = s.top = sunSpan; s.near = 0.1; s.far = sunSpan * 6; s.updateProjectionMatrix(); sun.shadow.normalBias = sunSpan * 0.0016; }
    sun.target.position.copy(sunAt); sun.position.copy(sunAt).addScaledVector(sunFrom, sunSpan * 3);
  }
  /** Corners of every mesh of `subjects`, which hug the scene closer than one box around it all. */
  function corners(subjects, tight = true) {
    const list = [], base = [], held = new Box3(), skip = item => tight && (item.isPoints || item.userData.air || shells.some(shell => shell.object === item || shell.object === item.parent)), box = new Box3(), whole = measure(subjects).clone(), wideness = whole.getSize(new Vector3()), span = Math.max(wideness.x, wideness.z);
    for (const object of subjects) object.traverseVisible(item => { if (!counts(item) || inner(item) || skip(item) || list.length > 6000) return; if (item.isInstancedMesh) box.copy(item.boundingBox); else box.copy(item.geometry.boundingBox); const eight = []; for (let i = 0; i < 8; i++) eight.push(new Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).applyMatrix4(item.matrixWorld).clamp(whole.min, whole.max));
      box.setFromPoints(eight); if (tight && box.max.y - box.min.y < span * 0.12 && box.max.x - box.min.x > wideness.x * 0.6 && box.max.z - box.min.z > wideness.z * 0.6) base.push(...eight); else { list.push(...eight); held.union(box); } });
    // A base far wider than what stands on it is not what the picture is of.
    if (list.length && base.length) { const edge = span * 0.05; held.expandByVector(new Vector3(edge, 0, edge)); held.min.y = -Infinity; held.max.y = Infinity; for (const point of base) list.push(point.clamp(held.min, held.max)); } else list.push(...base);
    if (!list.length && tight) return corners(subjects, false);
    return list;
  }
  /** The part of the view that is free of panels: its size and middle, as shares of the whole. */
  function room() {
    const f = view.free, w = f ? (f.right - f.left) / wide : 1, h = f ? (f.bottom - f.top) / high : 1;
    return !f || w < 0.25 || h < 0.25 || ride ? { w: 1, h: 1, x: 0, y: 0 } : { w, h, x: (f.left + f.right) / 2 / wide - 0.5, y: (f.top + f.bottom) / 2 / high - 0.5 };
  }
  const shift = { x: 0, y: 0 };
  /** Moves the picture's middle to the middle of that part. */
  function shiftView(share) {
    const to = room(), x = shift.x + (to.x - shift.x) * share, y = shift.y + (to.y - shift.y) * share; if (Math.abs(x - shift.x) + Math.abs(y - shift.y) < 1e-5 && share < 1) return;
    shift.x = x; shift.y = y; if (x || y) camera.setViewOffset(wide, high, -x * wide, -y * high, wide, high); else camera.clearViewOffset();
  }
  /** Where the camera stands and looks to see `points` from `way`, centred, filling `fill` of the free part of the view. */
  function standOff(points, centre, way, fill) {
    const right = new Vector3().crossVectors(new Vector3(0, 1, 0), way).normalize(), up = new Vector3().crossVectors(way, right), at = centre.clone(), part = room(), tall = Math.tan((camera.fov * Math.PI) / 360) * fill, v = tall * part.h, h = tall * camera.aspect * part.w, d = new Vector3();
    let far = 1; for (const p of points) far = Math.max(far, d.copy(p).sub(at).length() * 2);
    for (let round = 0; round < 8; round++) {
      let l = Infinity, r = -Infinity, b = Infinity, t = -Infinity, near = Infinity;
      for (const p of points) { d.copy(p).sub(at); const depth = Math.max(far * 0.02, far - d.dot(way)), x = d.dot(right) / depth, y = d.dot(up) / depth; l = Math.min(l, x); r = Math.max(r, x); b = Math.min(b, y); t = Math.max(t, y); near = Math.min(near, depth); }
      at.addScaledVector(right, ((l + r) / 2) * far).addScaledVector(up, ((b + t) / 2) * far);
      const grow = Math.max((r - l) / 2 / h, (t - b) / 2 / v); far = Math.max(far * Math.min(2, Math.max(0.6, grow)), 0.2);
    }
    return { eye: at.clone().addScaledVector(way, far), at };
  }
  /** The share of `subject` the camera at `eye` sees with nothing else in front. */
  function clearView(eye, subjects, box) {
    const inside = new Set(); for (const s of subjects) s.traverse(item => inside.add(item));
    const around = box.clone().expandByScalar(box.getSize(new Vector3()).length() * 0.02); let seen = 0, tried = 0; const at = new Vector3(), way = new Vector3();
    for (const fx of [0.15, 0.5, 0.85]) for (const fz of [0.15, 0.5, 0.85]) {
      at.set(box.min.x + (box.max.x - box.min.x) * fx, box.min.y + (box.max.y - box.min.y) * 0.3, box.min.z + (box.max.z - box.min.z) * fz);
      way.copy(at).sub(eye); const long = way.length(); ray.set(eye, way.normalize()); ray.far = long * 0.98; ray.near = 0; tried++;
      if (!ray.intersectObjects(content.children, true).some(hit => !inside.has(hit.object) && !around.containsPoint(hit.point) && !hit.object.material?.transparent && !opened(hit.object, eye))) seen++;
    }
    ray.far = Infinity; return seen / tried;
  }
  /**
   * Shows `subject` (an object, several, or everything) from the direction `from`, as large as it fits.
   * Where something stands in the way, the nearest direction with a clear view is taken instead.
   */
  function frame(subject = content.children, { from = [1, 0.42, 1.3], fill = 0.92, seconds = 0 } = {}) {
    if (!subject || (Array.isArray(subject) && typeof subject[0] === 'number') || (!subject.isObject3D && !Array.isArray(subject))) subject = content.children;
    if (!started) findShells(); const subjects = [].concat(subject).filter(item => item?.isObject3D);
    // Grouping things only to frame them takes them out of the scene; put the group back in.
    for (const item of subjects) { let top = item; while (top.parent) top = top.parent; if (top !== scene) content.add(top); }
    if (!subjects.length || measure(subjects).isEmpty()) subjects.splice(0, Infinity, ...content.children); standing(subjects); framed = { subjects, from, fill }; if (ride) return;
    const box = measure(subjects).clone(); if (box.isEmpty()) return;
    const points = corners(subjects), centre = box.getCenter(new Vector3()), wanted = new Vector3(...from).normalize(), all = subjects === content.children || subject === content.children;
    let best = null; const turn = Math.atan2(wanted.x, wanted.z), lift = Math.asin(clamp(wanted.y, -1, 1));
    for (const up of [0, 0.22, 0.44]) for (const side of [0, 0.35, -0.35, 0.8, -0.8, 1.6, -1.6, 2.4, -2.4, 3.14]) {
      const l = Math.min(1.35, lift + up), way = new Vector3(Math.sin(turn + side) * Math.cos(l), Math.sin(l), Math.cos(turn + side) * Math.cos(l));
      const { eye, at } = standOff(points, centre, way, fill), score = (all ? 1 : clearView(eye, subjects, box)) - Math.abs(side) * 0.05 - up * 0.25;
      if (!best || score > best.score) best = { score, eye, at }; if (all || best.score > 0.93) break;
    }
    if (ground && best.eye.y < ground.position.y + reach * 0.03) best.eye.y = ground.position.y + reach * 0.03;
    if (seconds > 0 && !view.still) flight = { a: camera.position.clone(), b: best.eye, c: controls.target.clone(), d: best.at, t: 0, seconds };
    else { camera.position.copy(best.eye); controls.target.copy(best.at); camera.lookAt(best.at); controls.update(); }
    touched = false; fit(); posed.copy(camera.position); camera.updateMatrixWorld();
  }
  /** Framing a base means framing what stands on it. */
  function standing(subjects) {
    const base = measure(subjects).clone(), size = base.getSize(new Vector3()); if (size.y > Math.max(size.x, size.z) * 0.15 || subjects.length > 3) return;
    const box = new Box3(), at = new Vector3(), own = new Set([content]); for (const item of subjects) item.traverseAncestors(up => { if (up !== scene) own.add(up); });
    for (const item of [...own].flatMap(up => up.children)) { if (subjects.includes(item) || own.has(item) || item.isLight) continue; box.copy(measure([item])); if (box.isEmpty()) continue; box.getCenter(at);
      if (at.x > base.min.x && at.x < base.max.x && at.z > base.min.z && at.z < base.max.z && box.min.y > base.min.y - size.y && box.max.x - box.min.x < size.x * 1.25 && box.max.z - box.min.z < size.z * 1.25) subjects.push(item); }
  }

  // ---- Walls and roofs in front of what they enclose --------------------------------------
  let shells = [];
  /** Thin things as wide as the whole scene, with much of the scene behind them, alone or as a group. */
  function findShells() {
    for (const item of shells) item.object.visible = true; shells = []; if (!cutaway) return;
    const whole = measure(content.children).clone(); if (whole.isEmpty()) return;
    const span = whole.getSize(new Vector3()), centre = whole.getCenter(new Vector3()), box = new Box3(), own = new Vector3(), at = new Vector3(); let inside = 0;
    content.traverseVisible(item => { if (!counts(item)) return; box.copy(item.isInstancedMesh ? item.boundingBox ?? box.makeEmpty() : item.geometry.boundingBox ?? box.makeEmpty()); if (box.isEmpty()) return; box.applyMatrix4(item.matrixWorld).getCenter(at); if (['x', 'z'].every(k => Math.abs(at[k] - centre[k]) < span[k] * 0.36)) inside += item.isInstancedMesh ? Math.min(20, item.count) : 1; });
    if (inside < 20) return;
    const visit = item => {
      if (item.userData.kit || item.isLight || !item.visible) return; box.copy(measure([item])); if (box.isEmpty()) return; box.getSize(own); box.getCenter(at);
      for (const [thin, a, b] of [['x', 'y', 'z'], ['y', 'x', 'z'], ['z', 'x', 'y']]) if (own[thin] < Math.min(own[a], own[b]) * 0.1 && own[a] > span[a] * 0.7 && own[b] > span[b] * 0.7 && Math.abs(at[thin] - centre[thin]) > span[thin] * 0.25 && !(thin === 'y' && at.y < centre.y)) { shells.push({ object: item, thin, at: at[thin], side: Math.sign(at[thin] - centre[thin]) }); return; }
      if (!item.isMesh) for (const child of item.children) visit(child);
    };
    for (const item of content.children) visit(item);
  }
  /** Whether `item` belongs to a wall that is left out when seen from `eye`. */
  const opened = (item, eye) => shells.some(shell => { if ((eye[shell.thin] - shell.at) * shell.side < 0) return false; for (let at = item; at; at = at.parent) if (at === shell.object) return true; return false; });
  function cut() { for (const { object, thin, at, side } of shells) object.visible = ride ? true : (camera.position[thin] - at) * side < 0; }

  // ---- What is selected --------------------------------------------------------------------
  const white = new MeshBasicMaterial({ color: '#ffffff', fog: false, side: 2 }), copies = new Group(); copies.userData.kit = true; scene.add(copies); let marked = [], strength = 0, wanted = 0;
  let chooses = false;
  /** Rings `object` with light and takes the rest back. `index` picks one copy of a `repeat`. `select(null)` ends it. */
  function select(object, options) { if (object) chooses = true; return chooses ? mark(object, options) : stage; }
  /** Where a tap beside everything means something, a tap on a thing chooses it, unless the program marks its choice itself. */
  function choose(found) { if (missed && !chooses) mark(found?.tap.object, { index: found?.hit.instanceId }); }
  function mark(object, { color = '#49c8ff', dim = 0.5, index } = {}) {
    for (const item of marked) item.layers.disable(CHOSEN); marked = []; for (const item of [...copies.children]) copies.remove(item); wanted = object ? 1 : 0; if (!object) return stage;
    film.film.mark.value.set(color); film.film.dim.value = clamp(Number(dim) || 0, 0, 1); content.updateMatrixWorld();
    for (const top of [].concat(object)) top?.traverse?.(item => { if (!item.isMesh || item.userData.air) return;
      if (item.isInstancedMesh && index >= 0 && index < item.count) { const one = new Mesh(item.geometry, white); one.matrixAutoUpdate = false; item.getMatrixAt(index, one.matrix); one.matrix.premultiply(item.matrixWorld); one.raycast = () => {}; one.userData.kit = true; one.layers.set(CHOSEN); copies.add(one); return; }
      item.layers.enable(CHOSEN); marked.push(item); });
    return stage;
  }
  function drawChosen(delta) {
    strength += (wanted - strength) * Math.min(1, delta * 8); if (strength < 0.01 && !wanted) strength = 0; film.film.chosen.value = strength; if (!strength) return;
    if (!wanted) return; const auto = renderer.shadowMap.autoUpdate; renderer.shadowMap.autoUpdate = false; camera.layers.set(CHOSEN); scene.overrideMaterial = white; renderer.setRenderTarget(film.chosen); renderer.clear(); renderer.render(scene, camera); scene.overrideMaterial = null; camera.layers.set(0); renderer.shadowMap.autoUpdate = auto;
  }

  // ---- Taken apart -------------------------------------------------------------------------
  const apart = new Map();
  /** Pieces of `object`: its direct children, or those of the one group they are all in. */
  function pieces(object) { let at = object; while (at.children.length === 1 && at.children[0].children.length) at = at.children[0]; return at.children.filter(item => !item.isLight && !item.userData.kit); }
  /**
   * Moves the parts of `object` away from its middle, 0 together and 1 wide apart, for an exploded view. Parts go the way
   * they already lie; what encloses others is lifted off them.
   */
  function explode(object, amount = 1) {
    let own = apart.get(object);
    if (!own) {
      if (!(amount > 0)) return stage; object.updateWorldMatrix(true, true); const whole = measure([object]).clone(), centre = whole.getCenter(new Vector3()), size = whole.getSize(new Vector3()), parts = pieces(object).map(item => ({ item, box: measure([item]).clone() })).filter(p => !p.box.isEmpty());
      for (const p of parts) p.at = p.box.getCenter(new Vector3());
      const turned = new Matrix4(), long = Math.max(size.x, size.y, size.z), flat = new Vector3();
      for (const p of parts) {
        const holds = parts.filter(o => o !== p && p.box.containsBox(o.box)).length; p.move = p.at.clone().sub(centre); for (const k of ['x', 'y', 'z']) p.move[k] = Math.abs(p.move[k]) < size[k] * 0.06 ? 0 : p.move[k] * (size[k] > long * 0.5 ? 0.8 : 1.5);
        if (holds) p.move.y += p.box.getSize(flat).y * 1.1; if (p.move.y < 0) p.move.y *= 0.15;
        // From metres in the world to the axes of the group the part is in.
        turned.copy(p.item.parent.matrixWorld).invert(); p.rest = p.item.position.clone(); p.move.add(p.at).applyMatrix4(turned).sub(p.at.applyMatrix4(turned));
      }
      apart.set(object, own = { parts, now: 0, to: 0 });
    }
    own.to = clamp(Number(amount) || 0, 0, 2); return stage;
  }
  function moveApart(real) {
    for (const own of apart.values()) { if (Math.abs(own.to - own.now) < 1e-4) continue; own.now += (own.to - own.now) * Math.min(1, real * 3.5); if (Math.abs(own.to - own.now) < 1e-3) own.now = own.to; for (const p of own.parts) p.item.position.copy(p.rest).addScaledVector(p.move, own.now); }
  }

  const posed = new Vector3(6, 5, 8), posed0 = posed.clone();
  /** The share of the view taken up by things right in front of the camera. */
  function blocked(far) {
    let near = 0; const v = new Vector2(); camera.updateMatrixWorld(); for (const x of [-0.7, -0.35, 0, 0.35, 0.7]) for (const y of [-0.5, 0, 0.5]) { ray.setFromCamera(v.set(x, y), camera); ray.near = 0; ray.far = far; if (ray.intersectObjects(content.children, true).some(hit => counts(hit.object) && !inner(hit.object) && !hit.object.material?.transparent && !opened(hit.object, camera.position))) near++; }
    ray.far = Infinity; return near / 15;
  }
  /** A pose the program gave the camera itself is kept, unless something stands right in front of it. */
  function settlePose() {
    if (camera.position.distanceTo(posed) < 1e-4) return; const way = camera.getWorldDirection(new Vector3()), whole = framed?.subjects ?? content.children, box = measure(whole).clone(); if (box.isEmpty()) return;
    const centre = box.getCenter(new Vector3()), far = Math.max(reach * 0.05, centre.clone().sub(camera.position).dot(way));
    if (blocked(Math.max(reach * 0.35, far * 0.65)) > 0.4) frame(whole, { from: way.negate().toArray(), fill: framed?.fill }); else { controls.target.copy(camera.position).addScaledVector(way, far); fit(); touched = true; }
  }

  // ---- Names and taps ------------------------------------------------------------------
  const labels = createLabels(renderer, camera), taps = [], pointer = new Vector2(); let missed = null;
  const shownAll = item => { for (let at = item; at; at = at.parent) if (!at.visible) return false; return true; };
  const find = event => { const r = view.getBoundingClientRect(); pointer.set(((event.clientX - r.left) / r.width) * 2 - 1, 1 - ((event.clientY - r.top) / r.height) * 2); ray.setFromCamera(pointer, camera); ray.near = 0; const hits = ray.intersectObjects(taps.map(t => t.object), true).filter(hit => shownAll(hit.object) && !cutAway(hit)), hit = hits.find(hit => !hit.object.userData.ghost) ?? hits[0]; if (!hit) return null; for (let at = hit.object; at; at = at.parent) { const tap = taps.find(t => t.object === at); if (tap) return { tap, hit }; } return null; };
  let pressed = null, idle = 0, swing = 0;
  /** A board nobody touches sways slowly round what it shows, 14 degrees to each side. */
  function sway(real) {
    if (!drift) return; idle += real; const on = drift && !view.still && !paused && !ride && !flight && !driven && !pressed && idle > 9; swing += ((on ? 1 : 0) - swing) * Math.min(1, real * 1.2); controls.autoRotate = swing > 0.01;
    if (on) phase += real * 0.16; controls.autoRotateSpeed = 0.37 * swing * Math.cos(phase);
  }
  let phase = 0;
  view.addEventListener('pointerdown', event => { pressed = [event.clientX, event.clientY]; idle = 0; });
  view.addEventListener('pointerup', event => { if (pressed && Math.hypot(event.clientX - pressed[0], event.clientY - pressed[1]) < 6) { const found = find(event); choose(found); if (found) found.tap.run(found.hit); else missed?.(); } pressed = null; });
  view.addEventListener('pointermove', event => { if (!event.buttons && taps.length) view.style.cursor = find(event) ? 'pointer' : ''; });

  // ---- Things in the way -------------------------------------------------------------------
  /** How many of the things with a name or a tap cannot be seen, and which one part covers most of them. */
  function covered() {
    const own = new Set([...taps.map(tap => tap.object), ...labels.objects()]), things = [...own].filter(item => item.isObject3D && item !== scene && shownAll(item)), by = new Map(), box = new Box3(), at = new Vector3(), size = new Vector3(); let count = 0, hidden = 0; camera.updateMatrixWorld();
    for (const thing of things.slice(0, 24)) {
      box.copy(measure([thing])); if (box.isEmpty()) continue; count++; box.getSize(size); let seen = false, blame = null;
      for (const [x, y, z] of [[0, 0, 0], [0, 0.4, 0], [-0.35, 0.2, 0.35], [0.35, 0.2, 0.35], [0.35, 0.2, -0.35], [-0.35, 0.2, -0.35]]) {
        box.getCenter(at).add(new Vector3(size.x * x, size.y * y, size.z * z)); const far = at.distanceTo(camera.position); ray.set(camera.position, at.sub(camera.position).normalize()); ray.near = 0; ray.far = far;
        const hit = ray.intersectObjects(content.children, true).find(h => counts(h.object) && shownAll(h.object) && !h.object.material?.transparent && !h.object.userData.ghost && !cutAway(h) && !opened(h.object, camera.position)); ray.far = Infinity;
        let mine = !hit; for (let up = hit?.object; up && !mine; up = up.parent) mine = up === thing; if (mine) { seen = true; break; } blame ??= hit.object;
      }
      if (!seen) { hidden++; by.set(blame, (by.get(blame) ?? 0) + 1); }
    }
    if (count < 2 || hidden < Math.max(2, count * 0.4)) return null; const [part, times] = [...by].sort((a, b) => b[1] - a[1])[0]; if (times < Math.max(2, count * 0.25) && count > 3) return null;
    let named = false; for (let up = part; up; up = up.parent) named ||= own.has(up); return { part, times, hidden, count, named };
  }
  /** Before the first picture: a body that covers most of what is named is cut open toward the camera, a thin one becomes a shell. */
  function uncover() {
    const size = new Vector3(), way = new Vector3(), tried = new Set();
    for (let i = 0; i < 6; i++) {
      const found = covered(); if (!found || found.named) return; const { part } = found; measure([part]).getSize(size); way.copy(camera.position).sub(measure([part]).getCenter(new Vector3()));
      if (part.isInstancedMesh || tried.has(part) || Math.min(size.x, size.y, size.z) < Math.max(size.x, size.y, size.z) * 0.2) { section(part, null); ghost(part); continue; }
      tried.add(part); section(part, size.x <= size.z ? [Math.sign(way.x) || 1, 0, 0] : [0, 0, Math.sign(way.z) || 1]);
    }
  }

  // ---- Drawing -------------------------------------------------------------------------
  const pace = createPace(view.ratio); let shown = false; const ticks = []; let wide = 0, high = 0, time = 0, paused = false, ride = null, riding = null, driven = 0, settled = false, started = false, frames = 0, known = 0, drawn = 0, triangles = 0; const afters = []; film.lens.value = clamp(Number(blur ?? look.blur ?? 0) || 0, 0, 1);
  const timer = new Timer(); let recut = true, freed = null;
  /** New meshes cast and take shadows, however they were added. */
  function settle() {
    if (frames++ % 30) return; let many = 0; content.traverse(() => many++); if (many === known) return; known = many; shiny = null; recut = true; panes.length = 0;
    const late = []; content.traverse(item => { if (item.stage && !item.userData.staged) late.push(item); }); for (const item of late) { item.userData.staged = true; item.stage(stage); }
    content.traverse(item => { if (item.userData.pane) panes.push(item); if (!item.isMesh || item.userData.lpSeen) return; item.userData.lpSeen = true; const m = [].concat(item.material)[0]; if (item.userData.kit || !m || m.transparent || m.isShaderMaterial || m.isMeshBasicMaterial || m.side === 1) return; const glows = m.isMeshStandardMaterial && m.emissiveIntensity >= 2 && m.color.getHex() === 0; item.castShadow = !glows; item.receiveShadow = true; });
  }
  function resize() {
    const w = Math.max(1, view.width), h = Math.max(1, view.height), same = w === wide && h === high; if (same && view.free === freed) return; const first = !wide; freed = view.free;
    if (!same) { wide = w; high = h; apply(); shiftView(1); } else if (framed && !touched && !ride) { frame(framed.subjects, { ...framed, seconds: first ? 0 : 0.7 }); return; } if (framed && !touched && !ride) frame(framed.subjects, framed);
  }
  /** The canvas keeps the screen's sharpness, so names stay easy to read; `pace` says how sharp the scene behind them is. */
  function apply() { pace.full = view.ratio; renderer.setPixelRatio(view.ratio); renderer.setSize(wide, high, false); labels.setSize(wide, high, view.ratio); camera.aspect = wide / high; camera.updateProjectionMatrix(); sharpen(); }
  function sharpen() { const w = Math.max(2, Math.round(wide * pace.ratio)), h = Math.max(2, Math.round(high * pace.ratio)); film.setSize(w, h); mirror.setSize(w >> 1, h >> 1); shiny = null; }
  function draw() {
    timer.update(); const real = Math.min(0.1, timer.getDelta()), delta = paused ? 0 : real; time += delta; resize();
    settle(); const x = camera.position.x + camera.position.z * 3.1 + camera.quaternion.x * 7 + camera.quaternion.y * 11 + camera.position.y * 1.7; for (const tick of ticks) if (!tick.broken) try { tick.run(delta, time); } catch (error) { tick.broken = true; console.error('stage.tick stopped:', error); }
    surroundings.time.value = time; if (lines) lines.mesh.material.uniforms.time.value = time; sky.material.uniforms.time.value = time;
    const own = Math.abs(camera.position.x + camera.position.z * 3.1 + camera.quaternion.x * 7 + camera.quaternion.y * 11 + camera.position.y * 1.7 - x) > 1e-9; driven = own ? driven + 1 : 0; if (driven === 10) { flight = null; camera.near = Math.min(camera.near, 0.05, reach * 0.002); camera.updateProjectionMatrix(); } if (!ride) controls.enabled = orbit && driven < 10;
    if (flight) { flight.t = Math.min(1, flight.t + real / flight.seconds); const k = flight.t * flight.t * (3 - 2 * flight.t); camera.position.lerpVectors(flight.a, flight.b, k); controls.target.lerpVectors(flight.c, flight.d, k); if (flight.t >= 1) flight = null; }
    if (!settled) { settled = true; if (!ride && !own) settlePose(); }
    moveApart(real); sway(real); if (ride) ride(delta, time); else if (stage.orbit && !own) controls.update(real); camera.updateMatrixWorld();
    for (const run of afters) run(delta, time); film.focus.value = Math.max(0.01, ride ? 1e3 : camera.position.distanceTo(controls.target));
    shiftView(ride ? 1 : Math.min(1, real * 5)); if (recut) { recut = false; findShells(); } if (shells.length) cut(); view.wheel = controls.enabled && orbit;
    const both = !pace.inTurns || shiny === null, turn = frames % 2 === 1; placeSun(); if (both || turn) drawMirror();
    const shadows = renderer.shadowMap.autoUpdate; renderer.shadowMap.autoUpdate = shadows && (both || !turn); camera.layers.set(0); renderer.setRenderTarget(film.picture); renderer.clear(); renderer.render(scene, camera); renderer.shadowMap.autoUpdate = shadows; drawn = renderer.info.render.calls; triangles = renderer.info.render.triangles;
    if (panes.length) { film.copyBehind(); for (const pane of panes) pane.material.uniforms.behind.value = film.behind.texture; camera.layers.set(GLASS_LAYER); const auto = renderer.autoClear, back = scene.background; renderer.autoClear = false; const shadow = renderer.shadowMap.autoUpdate; renderer.shadowMap.autoUpdate = false; renderer.setRenderTarget(film.picture); renderer.render(scene, camera); renderer.autoClear = auto; renderer.shadowMap.autoUpdate = shadow; scene.background = back; camera.layers.set(0); }
    drawChosen(real); film.render(camera, real, time); labels.draw(real);
    if (pace.frame(real)) sharpen();
    if (!shown) { shown = true; view.onframe?.(); }
  }
  const panes = [], adopt = scene.add.bind(scene), kept = new Set(scene.children);
  // What a program adds to the scene itself is framed, lit and shaded like the rest.
  scene.add = (...objects) => { for (const object of objects) kept.has(object) || object.isLight ? adopt(object) : content.add(object); return scene; };
  const stage = {
    scene, camera, controls, renderer, sun, sky, content, look, film, frame, select, explode, orbit,
    /** A name beside `object`, with a reading below it: `label(pump, 'P-101', { value: '3.2 bar', accent: '#58d66b' })`. */
    label: (object, text, options) => labels.add(object, text, options),
    get time() { return time; }, get paused() { return paused; }, set paused(value) { paused = Boolean(value); },
    /** Adds objects; what the kit made also starts to move. */
    add(...objects) { for (const object of objects.flat()) { content.add(object); object.traverse(item => { if (item.stage && !item.userData.staged) { item.userData.staged = true; item.stage(stage); } }); } known = -1; frames = 0; return objects[0]; },
    /** Runs `run(delta, time)` before every frame, in seconds; delta is 0 while paused. */
    tick(run) { ticks.push({ run }); return stage; },
    after(run) { afters.push(run); return stage; },
    /** `run(hit)` when `object` is tapped; with null, when nothing that can be tapped is. */
    onTap(object, run) { if (object) taps.push({ object, run }); else missed = run; return stage; },
    /**
     * The camera goes with `object`: `eye` and `look` are places in its own axes, its nose being -z. `ease` 0 fixes the
     * camera to it, as for a seat; more lets it trail behind. `follow(null)` gives the camera back.
     */
    follow(object, { eye = [0, 2.5, 7], look: ahead = [0, 1, -6], ease = 0, blur = 0.6 } = {}) {
      if (!object) { ride = riding = null; hidden = []; controls.enabled = orbit; film.motionBlur = motionBlur; fit(); return stage; }
      riding = [object, { eye, look: ahead, ease, blur }]; let body = object; while (body.parent && body.parent !== content && body.parent !== scene) body = body.parent;
      const at = new Vector3(), to = new Vector3(), aim = new Vector3(), from = new Vector3(...eye), toward = new Vector3(...ahead); let first = true;
      body.updateWorldMatrix(true, true); const own = measure([body]).isEmpty() ? 2 : bounds.getSize(size).length() / 2, seat = ease === 0, away = from.length(), scale = clamp(Math.max(own, away) / 3, Math.max(0.02, reach * 0.004), 1000);
      controls.enabled = false; hidden = seat && from.length() < own * 1.2 ? [body] : []; film.motionBlur = motionBlur || blur; film.reach.value = 0.55 * scale; film.still.value = seat ? Math.max(own * 1.3, away * 1.1) : 0.5 * scale; camera.near = 0.05 * scale; camera.far = 2500 * scale; camera.updateProjectionMatrix(); scene.fog.density = (look.haze * 0.0145) / scale;
      // Little of the sky's light gets inside, and no rain: the inside is a dark frame for what is seen out of it.
      if (hidden.length) body.traverse(item => { for (const m of [].concat(item.material ?? [])) if (m.isMeshStandardMaterial && !m.transparent) { m.envMap = scene.environment; m.envMapIntensity = look.environment * 0.3; if (m.userData.detail) m.userData.detail.C.x = 0; m.needsUpdate = true; } });
      ride = delta => { object.updateWorldMatrix(true, false); at.copy(from).applyMatrix4(object.matrixWorld); to.copy(toward).applyMatrix4(object.matrixWorld);
        const k = first || seat ? 1 : 1 - Math.exp(-delta / Math.max(0.01, ease)); first = false; camera.position.lerp(at, k); aim.lerp(to, k); camera.up.set(0, 1, 0); if (seat) camera.up.transformDirection(object.matrixWorld); camera.lookAt(aim); camera.up.set(0, 1, 0);
        object.getWorldPosition(sunAt); sunSpan = 45 * scale; if (ground) { ground.position.x = sunAt.x; ground.position.z = sunAt.z; } };
      return stage;
    },
    haze(density) { scene.fog.density = density; },
    get exposure() { return film.exposure / look.exposure; }, set exposure(value) { film.exposure = look.exposure * value; }, get wet() { return surroundings.wet.value; }, set wet(value) { surroundings.wet.value = value; }, set motionBlur(value) { film.motionBlur = motionBlur = value; }, set blur(value) { film.lens.value = clamp(Number(value) || 0, 0, 1); },
    /** What is wrong with the picture, in words a program's author can act on. */
    report() {
      const notes = [], advice = [], whole = measure(content.children).clone(); let meshes = 0, low = 0; const box = new Box3(), names = new Map();
      if (whole.isEmpty()) return { notes: ['Nothing visible was added with stage.add().'], advice };
      content.traverseVisible(item => { if (!counts(item) || inner(item)) return; meshes++; if (item.isInstancedMesh) return; box.copy(item.geometry.boundingBox).applyMatrix4(item.matrixWorld); const s = box.getSize(size); if (ground && box.max.y < ground.position.y - 0.01) low++; if (![box.min.x, box.max.y, box.max.z].every(Number.isFinite)) names.set('nan', (names.get('nan') ?? 0) + 1); });
      if (names.get('nan')) notes.push(`${names.get('nan')} meshes have positions that are not numbers.`);
      if (low > 3) notes.push(`${low} meshes lie wholly below the ground and cannot be seen; the lowest point is y = ${whole.min.y.toFixed(2)}, so raise what they belong to.`);
      if (!ride && framed) { const points = corners(framed.subjects), v = new Vector3(); let l = 1, r = -1, b = 1, t = -1; for (const p of points) { v.copy(p).project(camera); if (v.z > 1) continue; l = Math.min(l, v.x); r = Math.max(r, v.x); b = Math.min(b, v.y); t = Math.max(t, v.y); } const part = room(); if (Math.max((r - l) / part.w, (t - b) / part.h) < 0.9) notes.push('What was framed fills less than half of the view; frame() a smaller subject.');
        const clear = framed.subjects.length < content.children.length ? clearView(camera.position, framed.subjects, measure(framed.subjects).clone()) : 1; if (clear < 0.5) notes.push('Something stands between the camera and what was framed; use another `from`.'); }
      if (ride) { ray.set(camera.position, camera.getWorldDirection(new Vector3())); ray.near = 0; ray.far = reach; const hit = ray.intersectObjects(content.children, true).find(h => !h.object.material?.transparent && !h.object.userData.pane); if (hit && hit.distance < reach * 0.004) notes.push('The following camera looks straight into a surface; move `eye` or `look`.'); }
      const calls = drawn; if (calls > 1200) advice.push(`${calls} draw calls a frame; use repeat() for things that occur many times.`);
      const cover = !ride && started ? covered() : null;
      if (cover) notes.push(`${cover.hidden} of ${cover.count} things with a label or a tap cannot be seen: ${cover.times} are inside or behind one part of ${measure([cover.part]).getSize(size).toArray().map(n => n.toFixed(1)).join(' x ')} m. Open that part with section(part, [1, 0, 0]), make it a shell with ghost(part), use glass, or leave it out.`);
      if (film.light.mean !== null) { const gained = (film.light.mean * film.light.gain) / look.key; if (gained < 0.45 && !cover) notes.push('The picture is very dark; add createLight() lamps, glow materials or a brighter mood.'); if (film.light.hot > 0.3) notes.push('A third of the picture is burnt out; lower the lights or emissiveIntensity.'); }
      return { notes, advice, meshes, calls, triangles, size: whole.getSize(new Vector3()).toArray().map(v => Math.round(v * 100) / 100), light: film.light.mean, hot: film.light.hot };
    },
    start() { if (started) return stage; started = true; resize(); settle(); findShells(); recut = false; if (!ride && !framed && camera.position.distanceTo(posed0) < 1e-4) frame(); else { fit(); if (riding) stage.follow(...riding); } if (cutaway && !ride) uncover(); if (opening && !ride && !view.still && framed) {
      // The first seconds: the camera comes down to its place from further round and further off.
      const end = camera.position.clone(), way = end.clone().sub(controls.target), start = way.clone().applyAxisAngle(new Vector3(0, 1, 0), -0.5).multiplyScalar(1.45); start.y += way.length() * 0.18; flight = { a: controls.target.clone().add(start), b: end, c: controls.target.clone(), d: controls.target.clone(), t: 0, seconds: 2.2 }; settled = true; }
      renderer.setAnimationLoop(draw); return stage; },
    dispose() { renderer.setAnimationLoop(null); film.dispose(); mirror.dispose(); pmrem.dispose(); controls.dispose(); renderer.dispose(); labels.dispose(); white.dispose(); },
  };
  view.stage ??= stage; return stage;
}
