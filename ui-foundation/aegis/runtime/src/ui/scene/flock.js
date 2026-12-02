// `lp-flock3d`: glass shards that unfold into articulated birds and fly as one murmuration around
// `center`, then dive to `dive-to`. Every bird is a closed-form function of time in the shader.
import { Color, DoubleSide, Float32BufferAttribute, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, ShaderMaterial, Vector3 } from 'three';
import { clamp, hash } from './random.js';

const DEFAULT_COLORS = ['#ff1a2e', '#1a4dff', '#14d966', '#ff9414', '#9e2eff', '#1ac8f2'];
function birdGeometry() {
  const v = [], part = [], side = [];
  const tri = (a, b, c, p, s) => { v.push(...a, ...b, ...c); part.push(p, p, p); side.push(s, s, s); };
  tri([0, 0, 0.5], [-0.1, 0, 0], [0, 0.06, -0.45], 0, 0); tri([0, 0, 0.5], [0, 0.06, -0.45], [0.1, 0, 0], 0, 0);
  tri([0, 0.03, -0.35], [-0.2, 0, -0.62], [0.2, 0, -0.62], 0, 0);
  for (const s of [-1, 1]) {
    const rf = [0.06 * s, 0, 0.18], rb = [0.06 * s, 0, -0.14], eb = [0.45 * s, 0, -0.08], ef = [0.45 * s, 0, 0.14], tip = [0.95 * s, 0, -0.22];
    tri(rf, rb, eb, 1, s); tri(rf, eb, ef, 1, s); tri(ef, eb, tip, 2, s);
  }
  const g = new InstancedBufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(v, 3));
  g.setAttribute('aPart', new Float32BufferAttribute(part, 1));
  g.setAttribute('aSide', new Float32BufferAttribute(side, 1));
  return g;
}
/** Where the flock's centre is at time t: it wanders around `center` within `spread`. */
export function flockCenter(t, center, spread, out = new Vector3()) {
  return out.set(center.x + Math.sin(t * 0.23) * spread.x * 1.3, center.y + Math.sin(t * 0.37) * spread.y * 0.7, center.z + Math.cos(t * 0.19) * spread.z * 1.6);
}

const vertexShader = `
  attribute float aPart, aSide, iSeed; attribute vec3 iColor;
  uniform float uT, uFly, uDive, uSize; uniform vec3 uFrom, uCenter, uSpread, uDiveTo;
  varying vec3 vColor; varying vec3 vWorld; varying float vFade;
  float hs(float n){ return fract(sin(n) * 43758.5453); }
  vec3 center(float t){ return uCenter + vec3(sin(t * 0.23) * uSpread.x * 1.3, sin(t * 0.37) * uSpread.y * 0.7, cos(t * 0.19) * uSpread.z * 1.6); }
  vec3 flock(float t){
    float a = hs(iSeed * 91.0) * 6.2831853, z = hs(iSeed * 57.0) * 2.0 - 1.0, rr = pow(hs(iSeed * 13.0), 0.33);
    vec3 o = vec3(sqrt(1.0 - z * z) * cos(a), z, sqrt(1.0 - z * z) * sin(a)) * rr * uSpread;
    float spin = t * 0.45 + sin(t * 0.3) * 0.8, cs = cos(spin), sn = sin(spin);
    o.xz = vec2(cs * o.x - sn * o.z, sn * o.x + cs * o.z);
    o.y += sin(o.x * 0.35 + t * 1.6) * uSpread.y * 0.3;
    o *= 1.0 + 0.28 * sin(t * 0.8 + o.x * 0.08);
    return center(t) + o + vec3(sin(t * 2.1 + iSeed * 40.0), cos(t * 1.7 + iSeed * 30.0), sin(t * 1.9 + iSeed * 20.0)) * 0.25;
  }
  vec3 shard(float t){
    float ts = min(t, 2.6) * 0.32;
    vec3 start = uFrom + (vec3(hs(iSeed * 3.1), hs(iSeed * 4.7), hs(iSeed * 6.3)) - 0.5) * vec3(4.0, 4.0, 1.0);
    vec3 v0 = vec3(hs(iSeed * 7.0) * 2.0 - 1.0, hs(iSeed * 11.0) * 1.4 - 0.2, -2.0 - 3.0 * hs(iSeed * 17.0));
    return start + v0 * ts + vec3(0.0, -0.6 * ts * ts, 0.0);
  }
  float flyOf(){ return smoothstep(0.0, 1.0, clamp(uFly * 1.7 - iSeed * 0.7, 0.0, 1.0)); }
  vec3 path(float t){
    vec3 p = mix(shard(t), flock(t), flyOf());
    float lt = clamp((uDive - iSeed * 0.45) / 0.55, 0.0, 1.0);
    vec3 target = uDiveTo + (vec3(hs(iSeed * 21.0), 0.0, hs(iSeed * 23.0)) - 0.5) * uSpread * 2.0;
    return mix(p, target, lt * lt);
  }
  mat3 axisAngle(vec3 a, float g){ float c = cos(g), s = sin(g), t = 1.0 - c;
    return mat3(t*a.x*a.x + c, t*a.x*a.y + s*a.z, t*a.x*a.z - s*a.y, t*a.x*a.y - s*a.z, t*a.y*a.y + c, t*a.y*a.z + s*a.x, t*a.x*a.z + s*a.y, t*a.y*a.z - s*a.x, t*a.z*a.z + c); }
  void main(){
    float f = flyOf();
    float flapAmt = f * (0.55 + 0.45 * smoothstep(-0.4, 0.4, sin(uT * 0.7 + iSeed * 9.0)));
    float ph = uT * (8.0 + 3.0 * iSeed) + iSeed * 20.0;
    float a1 = flapAmt * (0.85 * sin(ph) + 0.15), a2 = flapAmt * 0.6 * sin(ph - 0.9);
    vec3 lp = position;
    if (aPart > 0.5){
      float dx = abs(lp.x) - 0.06;
      if (aPart < 1.5){ lp.x = aSide * (0.06 + dx * cos(a1)); lp.y = dx * sin(a1); }
      else { float dxo = abs(lp.x) - 0.45; vec2 e = vec2(0.06 + 0.39 * cos(a1), 0.39 * sin(a1)); lp.x = aSide * (e.x + dxo * cos(a1 + a2)); lp.y = e.y + dxo * sin(a1 + a2); }
    }
    lp *= (0.8 + 0.6 * iSeed) * mix(1.4, 1.0, f) * uSize;
    vec3 p = path(uT), q = path(uT + 0.05);
    vec3 fwd = normalize(q - p + vec3(0.0, 0.0, -1e-4));
    vec3 right = normalize(cross(fwd, vec3(0.0, 1.0, 0.0)) + vec3(1e-4, 0.0, 0.0)), up = cross(right, fwd);
    vec3 flying = mat3(right, up, fwd) * (axisAngle(vec3(0.0, 0.0, 1.0), sin(uT * 0.9 + iSeed * 5.0) * 0.45) * lp);
    vec3 axis = normalize(vec3(hs(iSeed * 3.0) - 0.5, hs(iSeed * 5.0) - 0.5, hs(iSeed * 9.0) - 0.5) + 1e-3);
    vec3 tumbling = axisAngle(axis, uT * (1.0 + 2.0 * iSeed) + iSeed * 6.0) * lp;
    vec3 world = (modelMatrix * vec4(p + mix(tumbling, flying, smoothstep(0.25, 0.75, f)), 1.0)).xyz;
    vColor = iColor; vWorld = world;
    vFade = 1.0 - smoothstep(uDiveTo.y + 0.5, uDiveTo.y - 1.5, world.y) * step(0.01, uDive);
    gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
  }`;
const fragmentShader = `
  uniform vec3 uSunDir; uniform float uGlow; varying vec3 vColor; varying vec3 vWorld; varying float vFade;
  void main(){
    // A triangle seen edge-on has no screen-space normal; guard it so no NaN reaches bloom.
    vec3 cr = cross(dFdx(vWorld), dFdy(vWorld)); float cl = length(cr);
    vec3 n = cl > 1e-10 ? cr / cl : vec3(0.0, 1.0, 0.0);
    vec3 v = normalize(cameraPosition - vWorld);
    if (dot(n, v) < 0.0) n = -n;
    float sun = max(dot(n, uSunDir), 0.0), back = pow(max(dot(-v, uSunDir), 0.0), 4.0), rim = pow(1.0 - max(dot(n, v), 0.0), 3.0);
    vec3 col = vColor * (0.05 + 0.3 * sun + 0.25 * back) + vColor * rim * 0.6 + vColor * uGlow * 0.45;
    if (any(isnan(col)) || any(isinf(col))) col = vec3(0.0);
    gl_FragColor = vec4(min(col, vec3(16.0)), vFade);
  }`;

export function createFlock(element, shared, budget) {
  const geometry = birdGeometry();
  const uniforms = {
    uT: { value: 0 }, uFly: { value: 0 }, uDive: { value: 0 }, uSize: { value: 1 }, uGlow: { value: 0 }, uSunDir: shared.sky.uSunDir,
    uFrom: { value: new Vector3() }, uCenter: { value: new Vector3(0, 10, -40) }, uSpread: { value: new Vector3(17, 5.5, 11) }, uDiveTo: { value: new Vector3(0, -2.5, 0) },
  };
  const mesh = new Mesh(geometry, new ShaderMaterial({ uniforms, vertexShader, fragmentShader, side: DoubleSide, transparent: true, depthWrite: true }));
  mesh.frustumCulled = false;
  mesh.raycast = () => {};
  let n = 0, colorsKey = '', state = 'shards', glow = 0;
  const v3 = (node, name, fallback) => { const k = (node.getAttribute(name) ?? '').split(' ').map(Number); return k.length === 3 && k.every(Number.isFinite) ? fallback.set(k[0], k[1], k[2]) : fallback; };
  mesh.userData.update = node => {
    const wanted = clamp(Math.round(Number(node.getAttribute('count')) || 1500), 1, budget());
    const colors = node.getAttribute('colors') ?? DEFAULT_COLORS.join(' ');
    if (wanted !== n || colors !== colorsKey) {
      n = wanted; colorsKey = colors;
      const list = colors.split(' ').map(value => new Color(value)), seed = new Float32Array(n), color = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { seed[i] = hash(i, 309); const c = list[Math.floor(hash(i, 307) * list.length)], k = 0.7 + 0.5 * hash(i, 308); color.set([c.r * k, c.g * k, c.b * k], i * 3); }
      geometry.setAttribute('iSeed', new InstancedBufferAttribute(seed, 1));
      geometry.setAttribute('iColor', new InstancedBufferAttribute(color, 3));
      geometry.instanceCount = n;
    }
    v3(node, 'from', uniforms.uFrom.value); v3(node, 'center', uniforms.uCenter.value); v3(node, 'spread', uniforms.uSpread.value); v3(node, 'dive-to', uniforms.uDiveTo.value);
    const next = node.getAttribute('state') ?? 'fly';
    if (next === 'shards' && state !== 'shards') { uniforms.uT.value = 0; uniforms.uFly.value = 0; uniforms.uDive.value = 0; }
    state = next;
    uniforms.uSize.value = clamp(Number(node.getAttribute('bird-size') ?? 1) || 1, 0.2, 6);
    glow = clamp(Number(node.getAttribute('glow') ?? 0) || 0, 0, 3);
  };
  mesh.userData.tick = (t, dt) => {
    const flyTarget = state === 'shards' ? 0 : 1, diveTarget = state === 'dive' ? 1 : 0;
    // Unfolding, diving and a new glow are changes; hanging and circling are ambient motion.
    const changing = () => uniforms.uFly.value !== flyTarget || uniforms.uDive.value !== diveTarget || Math.abs(glow - uniforms.uGlow.value) > 0.01;
    // Reduced motion: the birds move through a change, then hold where they are.
    if (!shared.reducedMotion || changing()) uniforms.uT.value += dt;
    // Shards hang for a moment before they unfold; `fly` and `dive` ease in.
    const ready = state === 'shards' || uniforms.uT.value > 0.9;
    if (ready) uniforms.uFly.value = clamp(uniforms.uFly.value + Math.sign(flyTarget - uniforms.uFly.value) * dt / 2.5, 0, 1);
    uniforms.uDive.value = clamp(uniforms.uDive.value + (state === 'dive' ? dt : -dt) / 2.6, 0, 1);
    uniforms.uGlow.value += (glow - uniforms.uGlow.value) * Math.min(1, dt);
    return changing() ? 2 : 1;
  };
  /** The flock's current centre, for `camera-follow`. */
  mesh.userData.focus = out => (state === 'dive' ? out.copy(uniforms.uDiveTo.value) : flockCenter(uniforms.uT.value, uniforms.uCenter.value, uniforms.uSpread.value, out));
  mesh.userData.update(element);
  if (state !== 'shards') { uniforms.uT.value = 3; uniforms.uFly.value = 1; }
  return mesh;
}
