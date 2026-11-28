// `lp-ocean3d`: a shaded sea surface that follows the camera. Its four big waves are the same as
// the `wave` motion of `lp-points3d`, so points ride it. It reflects the scene's sky and sun, or,
// when `drawn`, is painted in flat bands with white lines and glints, as in a drawn background.
import { Color, Mesh, PlaneGeometry, ShaderMaterial } from 'three';
import { clamp } from './random.js';
export function createOcean(element, shared, resolution) {
  const size = 170;
  const uniforms = {
    uTime: shared.uTime, uTop: shared.sky.uTop, uHorizon: shared.sky.uHorizon, uSunDir: shared.sky.uSunDir, uSun: shared.sky.uSun,
    uWind: { value: 0 }, uDeep: { value: new Color(0.004, 0.028, 0.04) }, uAlpha: { value: 1 }, uDrawn: { value: 0 },
  };
  const mesh = new Mesh(new PlaneGeometry(size, size, resolution, resolution).rotateX(-Math.PI / 2), new ShaderMaterial({
    uniforms, transparent: true, depthWrite: true,
    vertexShader: `
      uniform float uTime, uWind; varying vec3 vWorld; varying vec3 vNormal; varying float vCrest;
      const vec3 W0 = vec3(0.2873, 0.9578, 14.0); const vec3 W1 = vec3(-0.6585, 0.7526, 8.0);
      const vec3 W2 = vec3(0.9320, 0.3624, 5.0); const vec3 W3 = vec3(-0.1961, -0.9806, 3.1);
      void wave(vec3 w, vec2 xz, float t, float amp, inout vec3 p, inout vec3 n, inout float crest){
        float k = 6.2831853 / w.z, om = sqrt(9.8 * k), a = amp * w.z / 14.0, f = k * dot(w.xy, xz) - om * t;
        p.xz += w.xy * (0.55 * a * cos(f)); p.y += a * sin(f); n.xz -= w.xy * (k * a * cos(f)); n.y -= 0.55 * k * a * sin(f); crest += a * sin(f);
      }
      void main(){
        vec3 base = (modelMatrix * vec4(position, 1.0)).xyz;
        vec3 p = base, n = vec3(0.0, 1.0, 0.0); float crest = 0.0, amp = 1.2 * (1.0 - exp(-uWind / 18.0)); // saturates: a gale is rough, never spiky
        wave(W0, base.xz, uTime, amp, p, n, crest); wave(W1, base.xz, uTime, amp, p, n, crest);
        wave(W2, base.xz, uTime, amp, p, n, crest); wave(W3, base.xz, uTime, amp, p, n, crest);
        vWorld = p; vNormal = n; vCrest = crest / max(amp * 2.1, 1e-3);
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 uTop, uHorizon, uSunDir, uDeep; uniform float uSun, uTime, uWind, uAlpha, uDrawn; varying vec3 vWorld; varying vec3 vNormal; varying float vCrest;
      float h12(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
      float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(h12(i), h12(i + vec2(1, 0)), f.x), mix(h12(i + vec2(0, 1)), h12(i + vec2(1, 1)), f.x), f.y); }
      vec3 skyColor(vec3 d){
        vec3 c = mix(uHorizon, uTop, pow(smoothstep(0.0, 0.55, max(d.y, 0.0)), 0.7)); float s = max(dot(d, uSunDir), 0.0);
        return c + uSun * (vec3(1.0, 0.8, 0.5) * pow(s, 700.0) * 9.0 + vec3(1.0, 0.5, 0.2) * pow(s, 30.0) * 0.35);
      }
      void main(){
        vec2 xz = vWorld.xz; float n0 = noise(xz * 1.7 + uTime * 0.6);
        vec2 g = vec2(n0 - noise(xz * 1.7 + vec2(0.4, 0.0) + uTime * 0.6), n0 - noise(xz * 1.7 + vec2(0.0, 0.4) + uTime * 0.6));
        vec3 n = normalize(vNormal + vec3(g.x, 0.0, g.y) * (0.25 + uWind * 0.02));
        vec3 toCam = cameraPosition - vWorld; float dist = length(toCam); vec3 v = toCam / dist;
        vec3 r = reflect(-v, n); r.y = abs(r.y);
        float fres = 0.02 + 0.98 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
        float back = pow(max(dot(-v, uSunDir) * 0.5 + 0.5, 0.0), 3.0);
        vec3 sss = vec3(0.03, 0.32, 0.26) * max(vCrest, 0.0) * back * (0.3 + uSun);
        float foam = smoothstep(0.62, 1.0, vCrest + (noise(xz * 3.0 + uTime) - 0.5) * 0.35) * smoothstep(3.0, 10.0, uWind);
        if (uDrawn > 0.5) {
          // Flat bands: pale and green near the eye, deep blue far out; their edges wander.
          float far = clamp(smoothstep(5.0, 62.0, dist) + (noise(xz * 0.22 + uTime * 0.05) - 0.5) * 0.16, 0.0, 1.0);
          float k = far * 4.0, f = floor(k), band = (f + smoothstep(0.42, 0.58, k - f)) / 4.0;
          vec3 paint = mix(mix(uDeep, vec3(0.3, 0.86, 0.9), 0.4), mix(uDeep, uTop, 0.45) * 0.86, band);
          // Thin white lines lying along the swell, in loose groups, fading with distance.
          float streak = 1.0 - smoothstep(0.012, 0.03, abs(noise(vec2(xz.x * 0.5, xz.y * 2.2) + vec2(uTime * 0.22, uTime * 0.05)) - 0.5));
          float lines = streak * smoothstep(0.45, 0.62, noise(xz * 0.33 + vec2(-uTime * 0.04, 3.7))) * (1.0 - smoothstep(26.0, 58.0, dist));
          float crest = smoothstep(0.62, 0.7, vCrest + (noise(xz * 3.0 + uTime) - 0.5) * 0.35) * smoothstep(3.0, 10.0, uWind);
          // A few hard glints on the sun's road, near enough to stay crisp.
          vec3 mirror = reflect(-v, normalize(vNormal)); mirror.y = abs(mirror.y);
          float glint = step(0.88, noise(xz * 3.6 + vec2(uTime * 0.9, -uTime * 0.7))) * smoothstep(0.05, 0.3, pow(max(dot(mirror, uSunDir), 0.0), 40.0)) * (1.0 - smoothstep(22.0, 52.0, dist)) * uSun * 2.0;
          paint = mix(paint, vec3(1.0), clamp(max(lines * 0.9, crest * 0.8) + glint, 0.0, 1.0));
          float mist = smoothstep(45.0, 84.0, dist);
          gl_FragColor = vec4(mix(paint, uHorizon, mist), mix(uAlpha, 1.0, max(band, mist)) * (1.0 - smoothstep(70.0, 84.0, dist)));
          return;
        }
        vec3 col = mix(uDeep + sss, skyColor(r), fres) + vec3(0.85, 0.9, 0.95) * foam * 0.55;
        float haze = smoothstep(25.0, 82.0, dist);
        col = mix(col, uHorizon, haze);
        gl_FragColor = vec4(col, mix(uAlpha, 1.0, max(fres, haze)) * (1.0 - smoothstep(70.0, 84.0, dist)));
      }`,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;
  mesh.raycast = () => {};
  mesh.userData.isOcean = true;
  let wind = 0;
  const step = size / resolution;
  mesh.userData.update = node => {
    wind = clamp(Number(node.getAttribute('wind') ?? 6) || 0, 0, 60);
    try { uniforms.uDeep.value.set(node.getAttribute('color') ?? '#011018'); } catch (_) { /* checked */ }
    uniforms.uAlpha.value = clamp(Number(node.getAttribute('opacity') ?? 1), 0, 1);
    uniforms.uDrawn.value = node.hasAttribute('drawn') ? 1 : 0;
  };
  mesh.userData.tick = (t, dt, camera) => {
    uniforms.uWind.value += (wind - uniforms.uWind.value) * Math.min(1, dt * 2);
    mesh.position.x = Math.round(camera.position.x / step) * step;
    mesh.position.z = Math.round(camera.position.z / step) * step;
    return Math.abs(wind - uniforms.uWind.value) > 0.01 ? 2 : uniforms.uWind.value > 0.01 ? 1 : 0;
  };
  mesh.userData.keepXZ = true;
  mesh.userData.update(element);
  uniforms.uWind.value = wind;
  return mesh;
}
