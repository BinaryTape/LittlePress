// Rain on a pane of glass: drops sit, grow, run, and are wiped away.
import { ClampToEdgeWrapping, DataTexture, DoubleSide, FloatType, LinearFilter, Mesh, PlaneGeometry, RedFormat, ShaderMaterial, Vector2, Vector3 } from 'three';

export const GLASS_LAYER = 1; // drawn after everything else, with the picture behind it at hand
/**
 * A pane `width` by `height` facing +z with rain on it, each drop showing the scene behind upside down.
 * `wipe(object)` clears it wherever that object's length passes in front of the pane.
 */
export function createWetGlass({ width = 1.4, height = 0.6, rain = 1, flow = 1 } = {}) {
  const W = 192, H = Math.max(16, Math.min(192, Math.round((W * height) / width))), when = new Float32Array(W * H).fill(-1000), wiped = new DataTexture(when, W, H, RedFormat, FloatType); wiped.minFilter = wiped.magFilter = LinearFilter; wiped.wrapS = wiped.wrapT = ClampToEdgeWrapping; wiped.needsUpdate = true;
  const uniforms = { behind: { value: null }, time: { value: 0 }, wiped: { value: wiped }, size: { value: new Vector2(width, height) }, rain: { value: rain }, flow: { value: flow }, screen: { value: new Vector2(1, 1) } };
  const material = new ShaderMaterial({ uniforms, transparent: false, depthWrite: false, side: DoubleSide,
    vertexShader: 'varying vec2 vAt; varying vec2 vUv; uniform vec2 size; void main(){ vUv = uv; vAt = (uv - 0.5) * size; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `varying vec2 vAt; varying vec2 vUv; uniform sampler2D behind; uniform sampler2D wiped; uniform float time, rain, flow; uniform vec2 size, screen;
      vec3 hash(vec2 p){ vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); q += dot(q, q.yxz + 33.33); return fract((q.xxy + q.yzz) * q.zyx); }
      float since(vec2 at){ return clamp(time - texture2D(wiped, at / size + 0.5).r, 0.0, 14.0); }
      // One layer of resting drops: a lens per cell. Returns the slope (xy) and how much of a drop is here (z).
      vec3 drops(vec2 at, float cell, float often, float seed, float dry){ vec2 id = floor(at / cell); vec3 best = vec3(0.0);
        for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 g = id + vec2(float(x), float(y)); vec3 h = hash(g + seed); vec3 k = hash(g * 1.7 + seed + 9.0); if (k.x > often) continue;
          float life = 5.0 + k.y * 7.0, age = mod(time + k.z * life, life), old = min(age, dry); float size = cell * (0.13 + 0.37 * h.z * h.z) * smoothstep(0.0, 0.22 + k.y * 2.2, old) * smoothstep(life, life - 0.5, age);
          vec2 d = at - (g + 0.2 + h.xy * 0.6) * cell; d.x += sin(d.y / cell * 5.0 + h.x * 6.0) * size * 0.12; d.y *= d.y > 0.0 ? 0.78 : 0.95; float l = length(d) / max(size, 1e-5); if (l < 1.0 && size > cell * 0.02) { float z = sqrt(1.0 - l * l); vec3 s = vec3(d / size, smoothstep(1.0, 0.82, l)); if (s.z > best.z) best = s; } } return best; }
      // Drops that run: down a car's pane at rest, up and outward at speed. They leave a broken trail.
      vec3 runs(vec2 at, float lane, float seed, float dry){ vec2 q = at; q.x += sin(q.y * 21.0 + seed) * 0.006 + sin(q.y * 57.0) * 0.002; float id = floor(q.x / lane); vec3 h = hash(vec2(id, seed)); float x = (fract(q.x / lane) - 0.5) * lane + (h.x - 0.5) * lane * 0.5, span = 0.42 + h.y * 0.5, pace = (0.035 + 0.11 * h.z) * flow;
        float y = fract((q.y + time * pace) / span + h.x) * span, cycle = floor((q.y + time * pace) / span + h.x); if (hash(vec2(id, cycle + seed)).x > 0.5 * rain || dry < 0.6) return vec3(0.0);
        float r = lane * 0.24; vec2 d = vec2(x, y - r * 1.3); d.y *= d.y > 0.0 ? 0.55 : 1.0; float l = length(d) / r; vec3 s = l < 1.0 ? vec3(d / r, smoothstep(1.0, 0.8, l)) : vec3(0.0);
        float bead = lane * 0.55; vec2 b = vec2(x, (fract(y / bead) - 0.5) * bead); float br = r * 0.42 * hash(vec2(floor(y / bead), id + cycle)).x * smoothstep(span, 0.0, y); float bl = length(b) / max(br, 1e-5); if (bl < 1.0 && y > r && s.z < 0.1) s = vec3(b / br, smoothstep(1.0, 0.75, bl)); return s; }
      void main(){ float dry = since(vAt); vec2 at = vAt; vec2 uv = gl_FragCoord.xy / screen;
        vec3 a = drops(at, 0.0125, 0.62 * rain, 3.0, dry), b = drops(at + 0.3, 0.03, 0.5 * rain, 17.0, dry - 0.4), e = drops(at + 0.7, 0.006, 0.6 * rain, 31.0, dry), r = runs(at, 0.055, 5.0, dry);
        vec3 s = a; if (e.z > s.z) s = e; if (b.z > 0.02) s = mix(s, b, b.z); if (r.z > 0.02) s = mix(s, r, r.z);
        float film = exp(-dry * 5.0) * step(dry, 13.0); vec2 smear = vec2(sin(at.y * 900.0 + at.x * 300.0), cos(at.x * 700.0)) * 0.0016 * film;
        vec3 clear = texture2D(behind, uv + smear).rgb; vec2 lens = uv - s.xy * vec2(0.085, 0.15) * (0.6 + 0.4 * dot(s.xy, s.xy));
        vec3 seen = texture2D(behind, clamp(lens, 0.002, 0.998)).rgb; float rim = dot(s.xy, s.xy); seen *= mix(1.12, 0.32, smoothstep(0.45, 1.0, rim)); seen += vec3(0.75, 0.82, 0.88) * smoothstep(0.32, 0.0, length(s.xy - vec2(-0.32, 0.45))) * 0.55;
        float mist = 0.045 * smoothstep(0.4, 6.0, dry); clear = mix(clear, vec3(0.42, 0.46, 0.48), mist);
        gl_FragColor = vec4(mix(clear, seen, s.z * 0.94), 1.0); }` });
  const mesh = new Mesh(new PlaneGeometry(width, height), material); mesh.layers.set(GLASS_LAYER); mesh.userData.pane = true; mesh.userData.kit = true; mesh.raycast = () => {};
  const wipers = [], a = new Vector3(), b = new Vector3();
  /** Marks the four-sided patch a blade swept between two frames as wiped now. */
  function sweep(p, q, time) {
    const list = [p[0], p[1], q[1], q[0]].map(v => [(v.x / width + 0.5) * W, (v.y / height + 0.5) * H]), xs = list.map(v => v[0]), ys = list.map(v => v[1]), x0 = Math.max(0, Math.floor(Math.min(...xs)) - 1), x1 = Math.min(W - 1, Math.ceil(Math.max(...xs)) + 1), y0 = Math.max(0, Math.floor(Math.min(...ys)) - 1), y1 = Math.min(H - 1, Math.ceil(Math.max(...ys)) + 1);
    const near = (x, y, [ax, ay], [bx, by]) => { const dx = bx - ax, dy = by - ay, k = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / Math.max(1e-6, dx * dx + dy * dy))); return Math.hypot(ax + dx * k - x, ay + dy * k - y); };
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { let inside = false; for (let i = 0, j = 3; i < 4; j = i++) { const [ax, ay] = list[i], [bx, by] = list[j]; if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside; } if (inside || near(x, y, list[0], list[1]) < 1.2) when[y * W + x] = time; }
    wiped.needsUpdate = true;
  }
  Object.assign(mesh, {
    wipe(given) { const object = given?.isObject3D ? given : Object.values(given ?? {}).find(v => v?.isObject3D); if (!object || wipers.some(w => w.object === object)) return mesh; object.updateWorldMatrix(true, true); const box = { min: new Vector3(Infinity, Infinity, Infinity), max: new Vector3(-Infinity, -Infinity, -Infinity) }, inverse = object.matrixWorld.clone().invert(), v = new Vector3(); object.traverse(item => { if (!item.isMesh) return; item.geometry.computeBoundingBox(); const g = item.geometry.boundingBox; for (let i = 0; i < 8; i++) { v.set(i & 1 ? g.max.x : g.min.x, i & 2 ? g.max.y : g.min.y, i & 4 ? g.max.z : g.min.z).applyMatrix4(item.matrixWorld).applyMatrix4(inverse); box.min.min(v); box.max.max(v); } });
      const long = ['x', 'y', 'z'].sort((i, j) => box.max[j] - box.min[j] - (box.max[i] - box.min[i]))[0], from = box.min.clone().add(box.max).multiplyScalar(0.5), to = from.clone(); from[long] = box.min[long]; to[long] = box.max[long]; wipers.push({ object, from, to, last: null }); return mesh; },
    stage(stage) { stage.after((delta, time) => { uniforms.time.value = time; uniforms.screen.value.set(stage.film.picture.width, stage.film.picture.height); if (!wipers.length || !delta) return; mesh.updateWorldMatrix(true, false);
      for (const w of wipers) { w.object.updateWorldMatrix(true, false); const now = [w.from, w.to].map((p, i) => mesh.worldToLocal((i ? b : a).copy(p).applyMatrix4(w.object.matrixWorld)).clone()); if (w.last) sweep(w.last, now, time); w.last = now; } }); },
  });
  for (const name of ['rain', 'flow']) Object.defineProperty(mesh, name, { get: () => uniforms[name].value, set(value) { uniforms[name].value = Number(value) || 0; } });
  return mesh;
}
