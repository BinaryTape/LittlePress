// `lp-points3d`: one field of points that morphs on the GPU whenever its layout or values change.
// Layouts are fixed generators here; a program only picks one and sets its numbers.
import { AdditiveBlending, BufferAttribute, BufferGeometry, Color, DynamicDrawUsage, Points, ShaderMaterial, Sphere, Vector3, Vector4 } from 'three';
import { clamp, gauss, hash, smooth } from './random.js';

const MAX_DELAY = 0.45;
const MOTIONS = { none: [0, 0, 0, 0], wave: [1, 0, 0, 0], glimmer: [0, 1, 0, 0], rise: [0, 0, 1, 0], spin: [0, 0, 0, 1] };
const PALETTES = {
  point: ['#ffe9c4'], plane: ['#0d3b4c', '#1b5c6e'], sphere: ['#9cc2ff', '#ffffff', '#ffb36b'], spiral: ['#ffc27a', '#8db4ff', '#ff5c9a'],
  box: ['#9cc2ff', '#ffd27a'], arcade: ['#86b8ff', '#ff2a3f', '#2a5cff', '#1fd16b', '#ff9a1a', '#9b3dff'], bars: ['#ffb45c', '#b8cfff', '#3ce0cc'], scatter: ['#9cc2ff', '#ffd27a', '#ff6b8a'],
};
// Additive points pile up into white where they are dense far away; these thin them by distance.
const DENSITY = { plane: [9, 0.12], arcade: [12, 0.15], bars: [18, 0.34] };

const vertexShader = `
  attribute vec3 aFrom, aTo; attribute vec4 cFrom, cTo; attribute float aSeed, aDelay, aGroup;
  uniform float uProgress, uTime, uTimeFrom, uTimeTo, uWind, uGrav, uSpin, uSwirl, uPixelRatio, uSize, uRayOn, uBurstT, uOpacity, uInteractive, uFill;
  uniform vec4 uMotFrom, uMotTo; uniform vec2 uDensity; uniform vec3 uRayO, uRayD, uBurstC;
  varying vec3 vColor; varying float vAlpha;
  vec3 sea(vec3 p, float t, out float crest){
    vec2 dirs[4]; dirs[0] = vec2(0.2873, 0.9578); dirs[1] = vec2(-0.6585, 0.7526); dirs[2] = vec2(0.9320, 0.3624); dirs[3] = vec2(-0.1961, -0.9806);
    float lens[4]; lens[0] = 14.0; lens[1] = 8.0; lens[2] = 5.0; lens[3] = 3.1;
    float amp = 1.2 * (1.0 - exp(-uWind / 18.0)); vec3 o = vec3(0.0); crest = 0.0;
    for (int k = 0; k < 4; k++){
      float kk = 6.2831853 / lens[k]; float w = sqrt(9.8 * kk); float a = amp * lens[k] / 14.0;
      float ph = kk * dot(dirs[k], p.xz) - w * t;
      o.xz += dirs[k] * (0.55 * a * cos(ph)); o.y += a * sin(ph); crest += a * sin(ph);
    }
    crest = crest / max(amp * 2.1, 1e-3);
    return p + o;
  }
  vec3 motion(vec3 p, vec4 w, float t, inout vec3 col, inout float alpha){
    if (w.x > 0.0){
      float crest; vec3 q = sea(p, t, crest); q.y += 0.06;
      vec3 c = col * (0.7 + 0.6 * crest) + vec3(0.9, 0.95, 1.0) * smoothstep(0.6, 1.0, crest) * 0.35;
      p = mix(p, q, w.x); col = mix(col, c, w.x);
    }
    if (w.y > 0.0) col *= mix(1.0, 0.65 + 0.7 * pow(0.5 + 0.5 * sin(t * 1.7 + aSeed * 60.0), 3.0), w.y);
    if (w.z > 0.0){
      float local = max(0.0, t - 0.25 - aGroup * 1.6);
      float rise = 0.5 * uGrav * local * local;
      p.y += w.z * rise;
      p.xz += w.z * vec2(sin(aGroup * 31.0), cos(aGroup * 17.0)) * rise * 0.08;
      alpha *= mix(1.0, 1.0 - smoothstep(80.0, 140.0, abs(rise)), w.z);
    }
    if (w.w > 0.0){
      float r = length(p.xz), ang = -t * uSpin * 3.0 / (1.0 + r * 0.18) * w.w, cs = cos(ang), sn = sin(ang);
      p.xz = vec2(cs * p.x - sn * p.z, sn * p.x + cs * p.z);
    }
    return p;
  }
  void main(){
    vec3 colA = cFrom.rgb, colB = cTo.rgb; float alphaA = 1.0, alphaB = 1.0;
    vec3 pa = motion(aFrom, uMotFrom, uTimeFrom, colA, alphaA);
    vec3 pb = motion(aTo, uMotTo, uTimeTo, colB, alphaB);
    float lt = clamp((uProgress - aDelay) / ${(1 - MAX_DELAY).toFixed(2)}, 0.0, 1.0);
    float e = lt < 0.5 ? 4.0 * lt * lt * lt : 1.0 - pow(-2.0 * lt + 2.0, 3.0) / 2.0;
    float mid = sin(3.14159265 * e) * uSwirl;
    vec3 p = mix(pa, pb, e);
    float s = aSeed * 6.2831853;
    p += mid * (vec3(sin(s * 3.0 + uTime * 0.7), 0.0, cos(s * 5.0 + uTime * 0.6)) * (1.5 + 4.0 * aSeed) + vec3(0.0, 2.0 + 6.0 * fract(aSeed * 7.0), 0.0));
    vec3 col = mix(colA, colB, e) * (1.0 + mid * 0.3);
    float alpha = mix(alphaA, alphaB, e) * uOpacity * uFill;
    float size = mix(cFrom.a, cTo.a, e);
    vec3 world = (modelMatrix * vec4(p, 1.0)).xyz;
    // Pointer push and tap ring, only for interactive points. Written without pow() of a
    // negative number or reversed smoothstep edges: both are undefined in GLSL (NaN on Metal).
    if (uInteractive > 0.5){
      vec3 v = world - uRayO; float proj = max(dot(v, uRayD), 0.0); vec3 off = world - (uRayO + uRayD * proj);
      float d = length(off); float R = clamp(proj * 0.07, 0.3, 7.0);
      float f = uRayOn * (1.0 - smoothstep(0.0, R, d));
      world += (d > 1e-4 ? off / d : vec3(0.0, 1.0, 0.0)) * f * R * 0.9;
      col += col * f * 1.2;
      vec3 bv = world - uBurstC; float bd = length(bv); float x = (bd - uBurstT * 16.0) / 2.2;
      float ring = uBurstT < 6.0 ? exp(-x * x) * exp(-uBurstT * 1.3) : 0.0;
      world += (bd > 1e-4 ? bv / bd : vec3(0.0)) * ring * 2.6 + vec3(0.0, ring * 1.6, 0.0);
      col += vec3(0.8, 0.9, 1.0) * ring * 0.9;
    }
    if (any(isnan(world))) { world = vec3(0.0); alpha = 0.0; }
    vec4 mv = viewMatrix * vec4(world, 1.0);
    float depth = max(-mv.z, 0.05);
    alpha *= smoothstep(0.2, 1.4, depth) * (1.0 - smoothstep(110.0, 190.0, depth)) * clamp(uDensity.x / depth, uDensity.y, 1.0);
    gl_PointSize = clamp(uSize * size * uPixelRatio * 60.0 / depth, 1.0, 26.0 * uPixelRatio);
    gl_Position = projectionMatrix * mv;
    if (any(isnan(col))) col = vec3(0.0);
    vColor = col; vAlpha = alpha;
  }`;
const fragmentShader = `
  varying vec3 vColor; varying float vAlpha;
  void main(){ vec2 c = gl_PointCoord - 0.5; float r2 = dot(c, c) * 4.0; if (r2 > 1.0) discard; gl_FragColor = vec4(min(vColor, vec3(12.0)), exp(-r2 * 4.0) * vAlpha); }`;

const nums = text => (text ? text.split(' ').map(Number).filter(Number.isFinite) : []);
function palette(text, layout) {
  const list = (text ? text.split(' ') : PALETTES[layout] ?? PALETTES.sphere).map(value => { try { return new Color(value); } catch (_) { return new Color('#ffffff'); } });
  return list.length ? list : [new Color('#ffffff')];
}
function readParams(element, n) {
  const get = name => element.getAttribute(name);
  const layout = get('layout') ?? 'sphere';
  const extent = nums(get('extent'));
  const defaults = { plane: [46, 0, 50], arcade: [8, 11, 48], bars: [56, 30, 56], spiral: [56, 2, 56], sphere: [10, 10, 10], box: [10, 10, 10], scatter: [1, 1, 1], point: [0, 0, 0] }[layout];
  return {
    n, layout, extent: [0, 1, 2].map(k => (Number.isFinite(extent[k]) ? extent[k] : defaults[k])),
    rows: clamp(Math.round(Number(get('rows')) || 14), 1, 64), cols: clamp(Math.round(Number(get('cols')) || 14), 1, 64),
    values: nums(get('values')), positions: nums(get('positions')), colors: palette(get('colors'), layout),
    seed: Math.round(Number(get('seed')) || 0), size: clamp(Number(get('point-size') ?? 1) || 1, 0.3, 8),
  };
}

/** Writes one layout into the destination arrays: positions, colours (rgb + size), delays, groups. */
function layout(params, P, C, D, G, from) {
  const { n, extent: [ex, ey, ez], colors, seed } = params;
  const S = seed * 7919;
  const setP = (i, x, y, z) => { P[i * 3] = x; P[i * 3 + 1] = y; P[i * 3 + 2] = z; };
  const setC = (i, c, k, s) => { C[i * 4] = c.r * k; C[i * 4 + 1] = c.g * k; C[i * 4 + 2] = c.b * k; C[i * 4 + 3] = s * params.size; };
  const pick = (i, k) => colors[Math.floor(hash(i + S, k) * colors.length)];
  switch (params.layout) {
    case 'point':
      for (let i = 0; i < n; i++) {
        setP(i, gauss(i, 21) * 0.025, gauss(i, 23) * 0.025, gauss(i, 25) * 0.025); setC(i, colors[0], 0.006 * Math.max(1, 32768 / n), 1);
        D[i] = clamp(1 - Math.hypot(from[i * 3], from[i * 3 + 1], from[i * 3 + 2]) / 40, 0, 1) * 0.38 + hash(i, 27) * 0.06;
      }
      return;
    case 'plane': {
      const side = Math.ceil(Math.sqrt(n));
      for (let i = 0; i < n; i++) {
        const x = ((i % side) / side - 0.5) * ex + (hash(i, 31) - 0.5) * 0.15, z = (Math.floor(i / side) / side - 0.5) * ez + (hash(i, 32) - 0.5) * 0.15;
        setP(i, x, 0, z); setC(i, colors[i % colors.length], 0.9 + 0.5 * hash(i, 33), 1.0);
        D[i] = clamp(Math.hypot(x, z) / Math.max(1, Math.hypot(ex, ez) / 2), 0, 1) * 0.4 + hash(i, 34) * 0.05;
      }
      return;
    }
    case 'sphere':
      for (let i = 0; i < n; i++) {
        const y = 1 - (2 * (i + 0.5)) / n, r = Math.sqrt(1 - y * y), th = i * 2.399963 + S, shell = 1 + gauss(i, 41) * 0.015;
        setP(i, Math.cos(th) * r * ex * 0.5 * shell, y * ey * 0.5 * shell, Math.sin(th) * r * ez * 0.5 * shell);
        setC(i, pick(i, 42), 0.5 + 0.6 * hash(i, 43), 0.8); D[i] = (0.5 - y * 0.5) * 0.35 + hash(i, 44) * 0.08;
      }
      return;
    case 'box':
      for (let i = 0; i < n; i++) {
        setP(i, (hash(i + S, 51) - 0.5) * ex, (hash(i + S, 52) - 0.5) * ey, (hash(i + S, 53) - 0.5) * ez);
        setC(i, pick(i, 54), 0.4 + 0.6 * hash(i, 55), 0.8); D[i] = hash(i, 56) * MAX_DELAY;
      }
      return;
    case 'spiral': {
      const R = ex / 2, core = colors[0], arm = colors[1] ?? colors[0], accent = colors[2] ?? arm, mixed = new Color();
      for (let i = 0; i < n; i++) {
        const k = hash(i, 90);
        let x, y, z, r;
        if (k < 0.16) { x = gauss(i, 91) * R * 0.085; z = gauss(i, 93) * R * 0.085; y = gauss(i, 95) * Math.max(ey, 0.1) * 0.7; r = Math.hypot(x, z); mixed.copy(core); }
        else if (k < 0.98) {
          r = R * (0.05 + 0.95 * Math.pow(hash(i, 96), 0.85));
          const a = Math.floor(hash(i, 97) * 3), th = a * 2.0943951 + Math.log(r / R * 28 + 1) * 2.3 + gauss(i, 98) * 0.38 * (1.25 - r / R);
          x = r * Math.cos(th); z = r * Math.sin(th); y = gauss(i, 99) * Math.max(ey, 0.1) * 0.2 * (1 - r / R);
          mixed.copy(core).lerp(arm, smooth(clamp((r / R - 0.1) / 0.45, 0, 1)));
          if (hash(i, 100) < 0.035) mixed.copy(accent).multiplyScalar(1.4);
        } else { x = gauss(i, 101) * R * 0.5; y = gauss(i, 102) * R * 0.3; z = gauss(i, 103) * R * 0.5; r = Math.hypot(x, z); mixed.copy(arm).multiplyScalar(0.5); }
        setP(i, x, y, z); setC(i, mixed, 0.4 + 0.4 * hash(i, 104), 0.9);
        D[i] = clamp(r / R, 0, 1) * 0.36 + hash(i, 105) * 0.08;
      }
      return;
    }
    case 'arcade': {
      // A pointed-arch arcade along z: ribs and columns, leaded glass in the side walls, a rose
      // window at the far end, a faint vault and dust in the light. colors[0] is the ribs.
      const W = ex / 2, YS = ey * 0.45, apex = ey, L = ez / 2, R = (W * W + (apex - YS) ** 2) / (2 * W), CX = R - W, PHI = Math.acos(clamp(-CX / R, -1, 1));
      const bays = Math.max(2, Math.round(ez / 2)), glass = colors.length > 1 ? colors.slice(1) : colors, rib = colors[0];
      const stained = (key, k) => { const c = glass[Math.floor(hash(key, 41) * glass.length)]; return [c, k * (0.7 + 0.5 * hash(key, 42))]; };
      const dark = new Color(0.01, 0.01, 0.012), roseY = YS + (apex - YS) * 0.3, roseR = Math.min(W * 0.9, (apex - YS) * 0.75);
      for (let i = 0; i < n; i++) {
        const kind = hash(i, 51), u = hash(i, 52), v = hash(i, 53), side = hash(i, 54) < 0.5 ? -1 : 1;
        let x, y, z, c = rib, k = 0.6, s = 0.8;
        if (kind < 0.24) {
          const zz = -L + (Math.floor(u * (bays + 1)) / bays) * ez;
          if (v < 0.62) {
            const t = hash(i, 55);
            if (t < 0.3) { x = side * W; y = (t / 0.3) * YS; } else { const phi = Math.PI - ((t - 0.3) / 0.7) * (Math.PI - PHI); x = side * -(CX + R * Math.cos(phi)); y = YS + R * Math.sin(phi); }
            z = zz;
          } else {
            const lane = Math.floor(hash(i, 56) * 5), phi = [PHI, Math.PI - 0.55 * (Math.PI - PHI), Math.PI][Math.min(2, Math.floor(lane / 2))];
            x = lane === 0 ? 0 : (lane % 2 ? 1 : -1) * -(CX + R * Math.cos(phi)); y = lane === 0 ? apex : YS + R * Math.sin(phi); z = -L + hash(i, 57) * ez;
          }
          x += gauss(i, 58) * 0.03; y += gauss(i, 59) * 0.03;
        } else if (kind < 0.62) {
          z = -L + hash(i, 60) * ez; y = YS * 0.1 + v * YS * 0.85; x = side * (W - 0.04);
          const cz = Math.floor(z / 0.42), cy = Math.floor(y / 0.42), lead = (z / 0.42 - cz) < 0.14 || (y / 0.42 - cy) < 0.14;
          if (lead) { c = dark; k = 1; } else [c, k] = stained(cz * 131 + cy * 17 + (side > 0 ? 7 : 0), 0.85);
          s = 1.5;
        } else if (kind < 0.75) {
          const rr = roseR * Math.sqrt(u), th = v * 6.2831853, ring = Math.floor((rr / roseR) * 3.7), petal = Math.floor(((th + ring * 0.26) / 6.2831853) * 12);
          x = rr * Math.cos(th); y = roseY + rr * Math.sin(th); z = -L - 1;
          const lead = ((rr / roseR) * 3.7) % 1 < 0.12 || ((((th + ring * 0.26) / 6.2831853) * 12) % 1) < 0.1;
          if (lead) { c = dark; k = 1; } else [c, k] = ring === 0 ? [glass[glass.length - 1], 0.7] : stained(ring * 40 + petal, 0.7);
          s = 1.4;
        } else if (kind < 0.88) {
          const phi = Math.PI - u * (Math.PI - PHI); x = side * -(CX + R * Math.cos(phi)); y = YS + R * Math.sin(phi); z = -L + v * ez; k = 0.25; s = 1.2;
        } else { x = (u - 0.5) * W * 1.7; y = v * apex * 0.9; z = -L + hash(i, 61) * ez; c = glass[0]; k = 0.18; s = 0.7; }
        setP(i, x, y, z); setC(i, c, k, s);
        D[i] = clamp((L - z) / ez, 0, 1) * 0.36 + hash(i, 62) * 0.08;
      }
      return;
    }
    case 'bars': {
      // A grid of bars (`values`, row by row, scaled so the tallest is extent[1]) with lit windows
      // on their faces: a city, or a 3D bar chart. Each bar is one group, for the `rise` motion.
      const { rows, cols, values } = params, cellX = ex / cols, cellZ = ez / rows;
      let top = 0;
      for (let k = 0; k < rows * cols; k++) top = Math.max(top, Number.isFinite(values[k]) ? values[k] : 0);
      const bars = [], cumulative = [];
      let total = 0;
      for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) {
        const k = row * cols + col, raw = values.length ? (Number.isFinite(values[k]) ? values[k] : 0) : hash(k + S, 13) ** 2 * Math.exp(-(((col + 0.5) / cols - 0.5) ** 2 + ((row + 0.5) / rows - 0.5) ** 2) * 6);
        const h = Math.max(0.3, (values.length ? (top > 0 ? raw / top : 0) : raw) * ey);
        // A bar fills 62% of its cell, so a program can put a solid Box exactly inside it.
        const w = cellX * 0.62, d = cellZ * 0.62;
        const x = -ex / 2 + (col + 0.5) * cellX, z = -ez / 2 + (row + 0.5) * cellZ;
        bars.push({ x, z, w, d, h, group: hash(k + S, 14), delay: clamp(0.04 + (Math.hypot(x, z) / Math.max(1, Math.hypot(ex, ez) / 2)) * 0.32 + hash(k, 15) * 0.06, 0, 0.4) });
        total += 2 * (w + d) * h; cumulative.push(total);
      }
      const darkWindow = new Color(0.015, 0.015, 0.022);
      for (let i = 0; i < n; i++) {
        let lo = 0, hi = bars.length - 1;
        const want = hash(i, 76) * total;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (cumulative[mid] < want) lo = mid + 1; else hi = mid; }
        const b = bars[lo], around = hash(i, 77) * 2 * (b.w + b.d);
        let face, along;
        if (around < b.w) { face = 0; along = around; } else if (around < b.w + b.d) { face = 1; along = around - b.w; } else if (around < 2 * b.w + b.d) { face = 2; along = around - b.w - b.d; } else { face = 3; along = around - 2 * b.w - b.d; }
        const span = face % 2 ? b.d : b.w, step = Math.max(0.12, Math.min(0.32, span / 3)), floorH = 0.3;
        const fl = Math.floor((hash(i, 78) * b.h) / floorH), cl = Math.floor(along / step);
        const y = Math.min((fl + 0.5) * floorH + (hash(i, 79) - 0.5) * 0.14, b.h - 0.1), a = Math.min(span, (cl + 0.5) * step + (hash(i, 80) - 0.5) * step * 0.55);
        const hx = b.w / 2 + 0.03, hz = b.d / 2 + 0.03;
        const x = face === 0 ? b.x - b.w / 2 + a : face === 1 ? b.x + hx : face === 2 ? b.x + b.w / 2 - a : b.x - hx;
        const z = face === 0 ? b.z + hz : face === 1 ? b.z + b.d / 2 - a : face === 2 ? b.z - hz : b.z - b.d / 2 + a;
        setP(i, x, y, z);
        const key = lo * 100003 + face * 10007 + fl * 101 + cl;
        if (hash(key, 81) < 0.32) setC(i, darkWindow, 1, 1.0);
        else setC(i, colors[Math.floor(hash(key, 82) * colors.length)], 0.95 + 0.55 * hash(key, 83), 1.05);
        D[i] = clamp(b.delay + (y / Math.max(b.h, 1)) * 0.28 * (1 - b.delay), 0, MAX_DELAY);
        G[i] = b.group;
      }
      return;
    }
    default: { // scatter: explicit x y z triples, colours in turn
      const m = Math.floor(params.positions.length / 3);
      for (let i = 0; i < n; i++) {
        if (!m) { setP(i, 0, 0, 0); setC(i, colors[0], 0.5, 1); D[i] = 0; continue; }
        const j = i % m, jitter = i < m ? 0 : 0.08;
        setP(i, params.positions[j * 3] + gauss(i, 61) * jitter, params.positions[j * 3 + 1] + gauss(i, 62) * jitter, params.positions[j * 3 + 2] + gauss(i, 63) * jitter);
        setC(i, colors[j % colors.length], i < m ? 1 : 0.35, 1.2); D[i] = (j / m) * 0.3;
      }
    }
  }
}

/**
 * Creates the live object for one `lp-points3d`. `shared` holds the scene's uniforms (time,
 * pixel ratio, pointer ray, burst) and `budget()` the points this device draws per node.
 */
export function createPoints(element, shared, budget) {
  const material = new ShaderMaterial({
    transparent: true, depthWrite: false, blending: AdditiveBlending, vertexShader, fragmentShader,
    uniforms: {
      uProgress: { value: 1 }, uTime: shared.uTime, uTimeFrom: { value: 0 }, uTimeTo: { value: 0 }, uMotFrom: { value: new Vector4() }, uMotTo: { value: new Vector4() },
      uWind: { value: 0 }, uGrav: { value: 0 }, uSpin: { value: 0 }, uSwirl: { value: 1 }, uPixelRatio: shared.uPixelRatio, uSize: { value: 1 }, uOpacity: { value: 1 },
      uDensity: { value: [1000, 1] }, uRayO: shared.uRayO, uRayD: shared.uRayD, uRayOn: { value: 0 }, uInteractive: { value: 0 }, uFill: { value: 1 }, uBurstC: shared.uBurstC, uBurstT: shared.uBurstT,
    },
  });
  const U = material.uniforms;
  const object = new Points(new BufferGeometry(), material);
  object.frustumCulled = false;
  object.raycast = () => {};
  let n = 0, A = null, start = 0, duration = 0, worldStart = 0, previousStart = 0, layoutKey = '', target = { wind: 0, grav: 0, spin: 0 };
  const now = () => performance.now() / 1000;
  function allocate(next) {
    const old = A, oldN = n;
    n = next;
    A = { from: new Float32Array(n * 3), to: new Float32Array(n * 3), cFrom: new Float32Array(n * 4), cTo: new Float32Array(n * 4), seed: new Float32Array(n), delay: new Float32Array(n), group: new Float32Array(n) };
    for (let i = 0; i < n; i++) A.seed[i] = hash(i, 999);
    if (old) for (let i = 0; i < n; i++) { const j = i % oldN; A.to.set(old.to.subarray(j * 3, j * 3 + 3), i * 3); A.cTo.set(old.cTo.subarray(j * 4, j * 4 + 4), i * 4); A.group[i] = old.group[j]; }
    const geometry = new BufferGeometry();
    for (const [name, key, size] of [['aFrom', 'from', 3], ['aTo', 'to', 3], ['cFrom', 'cFrom', 4], ['cTo', 'cTo', 4], ['aSeed', 'seed', 1], ['aDelay', 'delay', 1], ['aGroup', 'group', 1]]) {
      const attribute = new BufferAttribute(A[key], size); attribute.setUsage(DynamicDrawUsage); geometry.setAttribute(name, attribute);
    }
    geometry.setAttribute('position', geometry.getAttribute('aTo'));
    geometry.boundingSphere = new Sphere(new Vector3(), 1e4);
    object.geometry.dispose();
    object.geometry = geometry;
  }
  function update(node) {
    const get = name => node.getAttribute(name);
    const wanted = clamp(Math.round(Number(get('count')) || 20000), 1, budget());
    const params = readParams(node, wanted);
    const key = JSON.stringify([params.layout, params.extent, params.rows, params.cols, params.seed, params.size, get('values'), get('positions'), get('colors'), wanted]);
    const motion = MOTIONS[get('motion') ?? 'none'] ?? MOTIONS.none;
    target = { wind: clamp(Number(get('wind') ?? 0) || 0, 0, 60), grav: clamp(Number(get('gravity') ?? 9.8) || 0, -60, 60), spin: clamp(Number(get('motion-speed') ?? 0.3) || 0, -5, 5) };
    U.uOpacity.value = clamp(Number(get('opacity') ?? 1), 0, 1);
    U.uInteractive.value = node.hasAttribute('interactive') ? 1 : 0;
    const density = DENSITY[params.layout] ?? [1000, 1];
    if (key === layoutKey && motion.every((value, k) => value === U.uMotTo.value.getComponent(k))) return;
    const t = now();
    if (!A || wanted !== n) allocate(wanted);
    // The current picture becomes the source: an interrupted morph continues from where it is.
    const progress = clamp((t - start) / Math.max(duration, 1e-3), 0, 1);
    for (let i = 0; i < n; i++) {
      const lt = clamp((progress - A.delay[i]) / (1 - MAX_DELAY), 0, 1), e = lt < 0.5 ? 4 * lt * lt * lt : 1 - Math.pow(-2 * lt + 2, 3) / 2;
      for (let c = 0; c < 3; c++) A.from[i * 3 + c] += (A.to[i * 3 + c] - A.from[i * 3 + c]) * e;
      for (let c = 0; c < 4; c++) A.cFrom[i * 4 + c] += (A.cTo[i * 4 + c] - A.cFrom[i * 4 + c]) * e;
    }
    const first = layoutKey === '';
    if (key !== layoutKey) layout(params, A.to, A.cTo, A.delay, A.group, A.from);
    else A.delay.fill(0);
    if (first) { A.from.set(A.to); A.cFrom.set(A.cTo); }
    layoutKey = key;
    U.uMotFrom.value.copy(U.uMotTo.value); U.uMotTo.value.fromArray(motion);
    previousStart = worldStart; worldStart = t; start = t;
    const seconds = Number(get('transition') ?? 2.4);
    duration = first ? 0 : clamp(Number.isFinite(seconds) ? seconds : 2.4, 0, 20) * (shared.reducedMotion ? 0.2 : 1);
    U.uSwirl.value = shared.reducedMotion ? 0 : 1;
    U.uDensity.value = density;
    for (const name of Object.keys(object.geometry.attributes)) object.geometry.attributes[name].needsUpdate = true;
  }
  object.userData.update = update;
  object.userData.tick = (t, dt) => {
    // Reduced motion: wind, spin and fall hold at their first moment; a change of layout still plays.
    U.uTimeTo.value = shared.reducedMotion ? 0 : t - worldStart; U.uTimeFrom.value = shared.reducedMotion ? 0 : t - previousStart;
    U.uProgress.value = duration > 0 ? clamp((t - start) / duration, 0, 1) : 1;
    U.uWind.value += (target.wind - U.uWind.value) * Math.min(1, dt * 2);
    U.uGrav.value = target.grav; U.uSpin.value += (target.spin - U.uSpin.value) * Math.min(1, dt * 1.5);
    U.uRayOn.value += (U.uInteractive.value * shared.rayOn - U.uRayOn.value) * Math.min(1, dt * 8);
    // Additive points pile up into white when many share a small canvas: keep the same look at
    // any size by thinning each point as points per CSS pixel rise.
    U.uFill.value = clamp(shared.area / (n * 10), 0.25, 1);
    const changing = U.uProgress.value < 1 || U.uRayOn.value > 0.01 || (U.uInteractive.value > 0 && shared.uBurstT.value < 6) || Math.abs(target.wind - U.uWind.value) > 0.01 || Math.abs(target.spin - U.uSpin.value) > 0.001;
    const moving = U.uMotTo.value.lengthSq() > 0 || U.uMotFrom.value.lengthSq() > 0;
    return changing ? 2 : moving ? 1 : 0;
  };
  update(element);
  return object;
}
