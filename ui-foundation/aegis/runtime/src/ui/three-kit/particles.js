// Small things in the air: weather that surrounds the viewer, and jets that leave a point.
import { AdditiveBlending, DynamicDrawUsage, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, NormalBlending, Object3D, PlaneGeometry, ShaderMaterial, Color, Vector3, DoubleSide } from 'three';
import { point } from './shapes.js';
import { random } from './noise.js';

const KINDS = {
  rain: { count: 5000, velocity: [0.8, -11, 0.3], area: [26, 14, 26], size: 0.006, stretch: 0.022, color: '#c7d6e0', opacity: 0.24 },
  snow: { count: 4000, velocity: [0.4, -1.1, 0.2], area: [30, 16, 30], size: 0.05, wander: 0.5, color: '#ffffff', opacity: 0.85 },
  dust: { count: 700, velocity: [0.06, 0.03, 0.04], area: [16, 8, 16], size: 0.02, wander: 0.4, color: '#fff2d8', opacity: 0.3 },
  smoke: { count: 220, velocity: [0, 1.4, 0], spread: 0.35, life: 4, size: 0.45, grow: 4, color: '#8b8f94', opacity: 0.32, puff: 1 },
  steam: { count: 160, velocity: [0, 1.1, 0], spread: 0.25, life: 2.4, size: 0.2, grow: 4, color: '#ffffff', opacity: 0.22, puff: 1 },
  fire: { count: 260, velocity: [0, 2.2, 0], spread: 0.35, life: 0.9, size: 0.34, grow: 0.35, color: '#ff9a3c', end: '#c2230a', opacity: 0.6, glow: 3, puff: 1 },
  sparks: { count: 240, velocity: [0, 3, 0], spread: 2.4, life: 1.1, size: 0.02, gravity: 9.8, stretch: 0.03, color: '#ffc46b', end: '#ff4a12', opacity: 1, glow: 6 },
  bubbles: { count: 120, velocity: [0, 0.7, 0], spread: 0.12, life: 4, size: 0.04, wander: 0.15, color: '#d8f4ff', opacity: 0.55, ring: 1 },
};
export const PARTICLES = Object.keys(KINDS);

/**
 * `createParticles('rain')` fills the air round the viewer; with `area` and `center` it stays in one box.
 * `createParticles('smoke', { from })` leaves an object or a point `[x, y, z]`; `velocity` turns with that object.
 */
export function createParticles(kind = 'dust', options = {}) {
  const k = { ...(KINDS[kind] ?? KINDS.dust), ...options }, from = k.from, jet = from !== undefined || k.life !== undefined, count = Math.min(20000, Math.max(1, Math.round(k.count))), next = random(k.seed ?? 4);
  const quad = new PlaneGeometry(1, 1), geometry = new InstancedBufferGeometry(); geometry.index = quad.index; geometry.setAttribute('position', quad.attributes.position);
  const seed = new Float32Array(count * 4); for (let i = 0; i < seed.length; i++) seed[i] = next(); geometry.setAttribute('seed', new InstancedBufferAttribute(seed, 4));
  const born = new InstancedBufferAttribute(new Float32Array(count * 4).fill(-1e6), 4), aim = new InstancedBufferAttribute(new Float32Array(count * 3), 3); if (jet) { for (const a of [born, aim]) a.setUsage(DynamicDrawUsage); } geometry.setAttribute('born', born); geometry.setAttribute('aim', aim); geometry.instanceCount = count;
  const life = k.life ?? 1, colour = new Color(k.color).multiplyScalar(k.glow ?? 1), end = new Color(k.end ?? k.color).multiplyScalar(k.glow ?? 1), velocity = point(k.velocity ?? [0, 0, 0]);
  const uniforms = { time: { value: 0 }, box: { value: point(k.area ?? [20, 10, 20]) }, middle: { value: point(k.center ?? [0, 0, 0]) }, fall: { value: velocity }, travel: { value: new Vector3() }, size: { value: k.size }, stretch: { value: k.stretch ?? 0 }, wander: { value: k.wander ?? 0 }, grow: { value: k.grow ?? 1 }, life: { value: life }, gravity: { value: k.gravity ?? 0 }, colour: { value: colour }, end: { value: end }, opacity: { value: k.opacity } };
  const material = new ShaderMaterial({ uniforms, transparent: true, depthWrite: false, side: DoubleSide, blending: k.glow ? AdditiveBlending : NormalBlending, defines: { ...(jet ? { JET: 1 } : {}), ...(k.center ? { FIXED: 1 } : {}), ...(k.puff ? { PUFF: 1 } : {}), ...(k.ring ? { RING: 1 } : {}) },
    vertexShader: `attribute vec4 seed, born; attribute vec3 aim; uniform float time, size, stretch, wander, grow, life, gravity, opacity; uniform vec3 box, middle, fall, travel; varying float vA, vOld, vTurn; varying vec2 vAt;
      void main(){ vec3 p, v; float s = size * (0.6 + seed.w * 0.8), a = opacity; vOld = 0.0; vAt = position.xy * 2.0; vTurn = seed.x * 6.283;
        #ifdef JET
          float age = time - born.w, k = age / (life * (0.7 + seed.z * 0.5)); vOld = clamp(k, 0.0, 1.0); v = aim; v.y -= gravity * age; p = born.xyz + aim * age; p.y -= 0.5 * gravity * age * age;
          s *= mix(1.0, grow, sqrt(vOld)); a *= (k < 0.0 || k > 1.0) ? 0.0 : smoothstep(0.0, 0.08, k) * (1.0 - k * k); vTurn += age * (seed.y - 0.5);
        #else
          p = seed.xyz * box + fall * time * (0.85 + seed.w * 0.3); v = fall;
          #ifdef FIXED
            p = mod(p, box) - box * 0.5 + middle;
          #else
            p = mod(p - cameraPosition + box * 0.5, box) - box * 0.5 + cameraPosition; v -= travel;
          #endif
          float far = distance(p, cameraPosition); a *= smoothstep(0.3, 1.2, far);
          #ifndef FIXED
            a *= smoothstep(box.x * 0.5, box.x * 0.35, far); s += far * size * 0.12;
          #endif
        #endif
        p += vec3(sin(time * 0.9 + seed.x * 40.0), sin(time * 0.6 + seed.y * 40.0) * 0.4, cos(time * 0.8 + seed.z * 40.0)) * wander * (0.3 + 0.7 * vOld);
        vec3 view = normalize(p - cameraPosition);
        if (stretch > 0.0) { vec3 dir = normalize(v + vec3(1e-5)), across = normalize(cross(dir, view)); p += dir * position.y * max(s, min(1.6, length(v) * stretch)) + across * position.x * s; }
        else { vec3 right = normalize(cross(view, vec3(0.0, 1.0, 0.0))), up = cross(right, view); p += (right * position.x + up * position.y) * s; }
        vA = a; gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0); if (a <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }`,
    fragmentShader: `varying float vA, vOld, vTurn; varying vec2 vAt; uniform vec3 colour, end;
      float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); } float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
      void main(){ float r = length(vAt), a = smoothstep(1.0, 0.35, r); vec3 c = mix(colour, end, vOld);
        #ifdef PUFF
          vec2 q = mat2(cos(vTurn), sin(vTurn), -sin(vTurn), cos(vTurn)) * vAt + vTurn * 3.0; float f = n(q * 1.6) * 0.6 + n(q * 3.7) * 0.4; a = smoothstep(1.0, 0.1, r) * smoothstep(0.2, 0.75, f + 0.25 * (1.0 - r)); c *= 0.75 + 0.35 * f + 0.15 * vAt.y;
        #endif
        #ifdef RING
          a = smoothstep(1.0, 0.92, r) * (0.18 + smoothstep(0.6, 0.95, r) + smoothstep(0.35, 0.0, length(vAt - vec2(-0.35, 0.4))));
        #endif
        gl_FragColor = vec4(c, vA * a); }` });
  const mesh = new Mesh(geometry, material); mesh.frustumCulled = false; mesh.raycast = () => {}; mesh.userData.kit = true; mesh.userData.air = true; mesh.renderOrder = 10;
  const last = new Vector3(NaN), moved = new Vector3(), at = new Vector3(), was = new Vector3(NaN), way = new Vector3(); let owed = 0, head = 0, amount = 1;
  const source = from?.isObject3D ? from : null, fixed = source ? null : point(from ?? [0, 0, 0]);
  function spawn(delta, time) {
    owed += (count / life) * amount * delta; let many = Math.min(count, Math.floor(owed)); owed -= many;
    if (source) { source.updateWorldMatrix(true, false); at.setFromMatrixPosition(source.matrixWorld); } else at.copy(fixed); if (was.x !== was.x) was.copy(at);
    for (let i = 0; i < many; i++) { const s = (i + next()) / many; way.copy(velocity).multiplyScalar(0.75 + next() * 0.5).add(moved.set(next() - 0.5, next() - 0.5, next() - 0.5).multiplyScalar((k.spread ?? 0) * 2)); if (source) way.transformDirection(source.matrixWorld).multiplyScalar(velocity.length() * (0.75 + next() * 0.5) || 1); born.setXYZW(head, was.x + (at.x - was.x) * s, was.y + (at.y - was.y) * s, was.z + (at.z - was.z) * s, time - delta * (1 - s)); aim.setXYZ(head, way.x, way.y, way.z); head = (head + 1) % count; }
    if (many) { born.needsUpdate = true; aim.needsUpdate = true; } was.copy(at);
  }
  mesh.stage = stage => { let clock = 0; if (jet) for (let t = 0; t < life; t += 0.05) { clock += 0.05; spawn(0.05, clock); }
    stage.tick(delta => { clock += delta; uniforms.time.value = clock; if (jet) { if (delta > 0) spawn(delta, clock); return; } const c = stage.camera.position; if (delta > 0 && last.x === last.x) { moved.copy(c).sub(last).divideScalar(delta); if (moved.length() < 120) uniforms.travel.value.lerp(moved, 0.2); } last.copy(c); }); };
  /** 0 to 1: how much of it there is; 0 stops a jet while what left it lives on. */
  Object.defineProperty(mesh, 'amount', { get: () => amount, set(value) { amount = Math.min(1, Math.max(0, Number(value) || 0)); if (!jet) geometry.instanceCount = Math.round(count * amount); } });
  return mesh;
}
