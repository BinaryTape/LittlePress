// Names and readings beside things, drawn over the finished picture so they stay sharp.
import { Box3, CanvasTexture, LinearFilter, Mesh, MeshBasicMaterial, OrthographicCamera, PlaneGeometry, Scene, SRGBColorSpace, Vector3 } from 'three';
import { view } from './view.js';

const FONT = 'system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
const SIDES = [[0, -1], [0.75, -0.8], [-0.75, -0.8], [1, -0.25], [-1, -0.25]];

export function createLabels(renderer, camera) {
  const scene = new Scene(), flat = new OrthographicCamera(0, 1, 0, -1, -1, 1), plane = new PlaneGeometry(1, 1), list = [], spot = new Vector3(), box = new Box3();
  let wide = 1, high = 1, ratio = 1;
  function paint(item) {
    const c = item.canvas.getContext('2d'), s = ratio, big = item.value !== '', lines = item.text.split('\n').slice(0, 4), title = `600 ${big ? 11 : 12}px ${FONT}`, reading = `700 16px ${FONT}`;
    c.font = title; let w = Math.max(...lines.map(line => c.measureText(line).width)); if (big) { c.font = reading; w = Math.max(w, c.measureText(item.value).width); }
    const line = big ? 14 : 16; item.w = Math.ceil(w) + 20; item.h = lines.length * line + (big ? 20 : 0) + 10;
    item.canvas.width = Math.ceil(item.w * s); item.canvas.height = Math.ceil(item.h * s); c.setTransform(s, 0, 0, s, 0, 0);
    c.fillStyle = 'rgba(8,14,24,.78)'; c.beginPath(); c.roundRect(0.5, 0.5, item.w - 1, item.h - 1, 6); c.fill(); c.lineWidth = 1; c.strokeStyle = 'rgba(255,255,255,.16)'; c.stroke();
    if (item.accent) { c.fillStyle = item.accent; c.beginPath(); c.roundRect(0.5, 0.5, 3, item.h - 1, [6, 0, 0, 6]); c.fill(); }
    c.textBaseline = 'middle'; c.font = title; c.fillStyle = big ? '#a9bbcd' : item.color; lines.forEach((text, i) => c.fillText(text, 10, 5 + line * (i + 0.5) + 0.5));
    if (big) { c.font = reading; c.fillStyle = item.color; c.fillText(item.value, 10, item.h - 14.5); }
    // A canvas that changed its size needs a new texture.
    item.mesh.material.map?.dispose(); const map = new CanvasTexture(item.canvas); map.colorSpace = SRGBColorSpace; map.minFilter = LinearFilter; map.generateMipmaps = false; item.mesh.material.map = map; item.mesh.material.needsUpdate = true; item.stale = false;
  }
  const flatMaterial = () => new MeshBasicMaterial({ transparent: true, depthTest: false, depthWrite: false, toneMapped: false, fog: false });
  /** `object` may also be a point `[x, y, z]`. A name, and under it a reading, joined to `object` by a thin line. It takes the side with room; far ones give way to near ones. */
  function add(object, text = '', { value = '', color, accent = '', height = 0, always = false } = {}) {
    let at = null; if (!object?.isObject3D) { at = Array.isArray(object) ? new Vector3(...object) : new Vector3().copy(object ?? { x: 0, y: 0, z: 0 }); object = scene; }
    const item = { object, at, text: String(text), value: String(value ?? ''), color: color ?? '#eef4fb', accent, height, always, canvas: new OffscreenCanvas(8, 8), mesh: new Mesh(plane, flatMaterial()), line: new Mesh(plane, flatMaterial()), stale: true, shown: 0, side: 0, hidden: false };
    scene.add(item.line, item.mesh); list.push(item);
    const set = (name, next) => { next = String(next ?? ''); if (item[name] !== next) { item[name] = next; item.stale = true; } };
    return {
      get text() { return item.text; }, set text(next) { set('text', next); }, get value() { return item.value; }, set value(next) { set('value', next); },
      set color(next) { set('color', next); }, set accent(next) { set('accent', next); }, /** Where it points; setting it lets go of the object. */ get position() { return item.at ??= item.object.getWorldPosition(new Vector3()); }, get visible() { return !item.hidden; }, set visible(next) { item.hidden = !next; },
      remove() { const at = list.indexOf(item); if (at < 0) return; list.splice(at, 1); scene.remove(item.mesh, item.line); item.mesh.material.map?.dispose(); item.mesh.material.dispose(); item.line.material.dispose(); },
    };
  }
  function draw(delta) {
    if (!list.length) return; const taken = [], places = [], free = view.free ?? { left: 0, top: 0, right: wide, bottom: high };
    for (const item of list) {
      if (item.stale) paint(item);
      if (item.at) item.up = 0; else if (item.up === undefined) { box.setFromObject(item.object); item.up = item.height || (item.object.userData.height ?? (box.isEmpty() ? 0 : box.max.y - item.object.getWorldPosition(spot).y)); }
      if (item.at) spot.copy(item.at); else item.object.getWorldPosition(spot); spot.y += item.up; const far = spot.distanceTo(camera.position); spot.project(camera);
      let on = !item.hidden && spot.z < 1 && item.object.visible; for (let p = item.object.parent; p && on; p = p.parent) on = p.visible;
      places.push({ item, far: item.always ? 0 : far, on, x: (spot.x * 0.5 + 0.5) * wide, y: (0.5 - spot.y * 0.5) * high });
    }
    places.sort((a, b) => a.far - b.far);
    for (const { item, on, x, y } of places) {
      let found = null; const leader = 16;
      // The side it had is tried first, so labels do not jump about while the camera moves.
      if (on && x > free.left - 20 && x < free.right + 20 && y > free.top - 20 && y < free.bottom + 40) for (const side of [item.side, 0, 1, 2, 3, 4]) {
        const [sx, sy] = SIDES[side], cx = x + sx * (leader + item.w / 2), cy = y + sy * leader - item.h / 2, r = [cx - item.w / 2 - 3, cy - item.h / 2 - 3, cx + item.w / 2 + 3, cy + item.h / 2 + 3];
        if (r[0] < free.left || r[2] > free.right || r[1] < free.top || r[3] > free.bottom || taken.some(t => r[0] < t[2] && r[2] > t[0] && r[1] < t[3] && r[3] > t[1])) continue;
        found = { cx, cy, r, side }; break;
      }
      if (found) { taken.push(found.r); item.side = found.side; item.cx = Math.round(found.cx * ratio) / ratio; item.cy = Math.round(found.cy * ratio) / ratio; }
      item.shown += ((found ? 1 : 0) - item.shown) * Math.min(1, delta * 9); if (item.shown < 0.01 && !found) item.shown = 0;
      item.mesh.visible = item.line.visible = item.shown > 0.02; if (!item.mesh.visible) continue;
      item.mesh.material.opacity = item.shown; item.line.material.opacity = item.shown * 0.7; item.line.material.color.set(item.accent || '#9fb4c8');
      item.mesh.position.set(item.cx, -item.cy, 0); item.mesh.scale.set(item.w, item.h, 1);
      const ex = Math.max(item.cx - item.w / 2, Math.min(item.cx + item.w / 2, x)), ey = Math.min(item.cy + item.h / 2, y), long = Math.hypot(ex - x, ey - y);
      item.line.position.set((ex + x) / 2, -(ey + y) / 2, 0); item.line.scale.set(1.25, Math.max(0.01, long), 1);
      item.line.rotation.z = -Math.atan2(ex - x, y - ey);
    }
    const auto = renderer.autoClear; renderer.autoClear = false; renderer.setRenderTarget(null); renderer.render(scene, flat); renderer.autoClear = auto;
  }
  return {
    /** What has a name. */
    objects: () => list.filter(item => item.mesh.visible || item.visible !== false).map(item => item.object),
    add, draw, get count() { return list.length; },
    setSize(w, h, r) { wide = w; high = h; flat.right = w; flat.bottom = -h; flat.updateProjectionMatrix(); if (r !== ratio) { ratio = r; for (const item of list) item.stale = true; } },
    dispose() { for (const item of list) { item.mesh.material.map?.dispose(); item.mesh.material.dispose(); item.line.material.dispose(); } plane.dispose(); },
  };
}
