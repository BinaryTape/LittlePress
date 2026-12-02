// A gradient sky with a sun, stars and drawn clouds, on a dome that follows the camera.
import { BackSide, Color, Mesh, ShaderMaterial, SphereGeometry, Vector3 } from 'three';
import { clamp } from './random.js';
export function createSky(shared) {
  const uniforms = shared.sky;
  const mesh = new Mesh(new SphereGeometry(900, 48, 24), new ShaderMaterial({
    side: BackSide, depthWrite: false, uniforms: { ...uniforms, uTime: shared.uTime },
    vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `
      uniform vec3 uTop, uHorizon, uSunDir, uBelow; uniform float uSun, uStars, uTime, uClouds; varying vec3 vDir;
      float h13(vec3 p){ p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
      float vnoise(vec3 p){ vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(mix(h13(i), h13(i + vec3(1, 0, 0)), f.x), mix(h13(i + vec3(0, 1, 0)), h13(i + vec3(1, 1, 0)), f.x), f.y),
                   mix(mix(h13(i + vec3(0, 0, 1)), h13(i + vec3(1, 0, 1)), f.x), mix(h13(i + vec3(0, 1, 1)), h13(i + vec3(1, 1, 1)), f.x), f.y), f.z); }
      float fbm(vec3 p, int octaves){ float a = 0.5, v = 0.0, w = 0.0; for (int i = 0; i < 4; i++){ if (i >= octaves) break; v += a * vnoise(p); w += a; p = p * 2.03 + 17.1; a *= 0.5; } return v / w; }
      // Cumulus heaps standing on the horizon, drawn the way a background painter would: a crisp
      // edge, white where the light falls and flat steps of blue shade under every billow.
      vec4 clouds(vec3 d, float s){
        vec2 around = normalize(d.xz + vec2(1e-5)); float turn = uTime * 0.003, c = cos(turn), sn = sin(turn);
        vec3 ring = vec3(around.x * c - around.y * sn, 0.0, around.x * sn + around.y * c);
        float el = d.y / max(length(d.xz), 1e-3), light;
        // The great heaps on the horizon.
        float top = uClouds * (0.02 + 0.42 * smoothstep(0.39, 0.7, fbm(ring * 2.5 + vec3(3.1, 0.0, 7.7), 3)));
        vec3 p = vec3(ring.x * 7.0, el * 9.0, ring.z * 7.0);
        float heap = 1.0 - smoothstep(-0.004, 0.004, el - top - (fbm(p * 1.3 + 5.0, 4) - 0.5) * 0.17 * uClouds), inside = heap;
        // Small fair-weather clouds higher up, wider than they are tall.
        vec3 q = vec3(ring.x * 4.2, el * 13.0, ring.z * 4.2) + vec3(31.0, 0.0, 12.0);
        if (heap < 1.0) inside = max(heap, smoothstep(0.0, 0.008, (fbm(q, 4) - 0.68 + 0.1 * uClouds) * smoothstep(0.07, 0.15, el) * (1.0 - smoothstep(0.7, 1.1, el))));
        if (inside <= 0.0) return vec4(0.0);
        if (heap > 0.0) light = 0.5 + (fbm(p, 3) - fbm(p + vec3(0.0, 0.5, 0.0), 3)) * 2.4 + (fbm(p * 2.6, 2) - 0.5) * 0.25 + 0.28 - clamp((top - el) / max(top, 1e-3), 0.0, 1.0) * 0.45;
        else light = 0.5 + (fbm(q, 3) - fbm(q + vec3(0.0, 0.8, 0.0), 3)) * 3.2 + 0.26;
        vec3 col = mix(mix(uHorizon, vec3(0.46, 0.56, 0.86), 0.8), mix(uHorizon, vec3(0.74, 0.83, 0.97), 0.7), smoothstep(0.3, 0.32, light));
        col = mix(col, vec3(1.0, 0.99, 0.96), smoothstep(0.5, 0.52, light)) + uSun * vec3(1.0, 0.85, 0.6) * pow(s, 6.0) * 0.22;
        return vec4(mix(uHorizon, col, smoothstep(0.0, 0.08, el)), inside);
      }
      void main(){
        vec3 d = normalize(vDir); float y = d.y;
        vec3 col = y > 0.0 ? mix(uHorizon, uTop, pow(smoothstep(0.0, 0.55, y), 0.7)) : mix(uHorizon, uBelow, smoothstep(0.0, 0.08, -y));
        float s = max(dot(d, uSunDir), 0.0);
        col += uSun * (vec3(1.0, 0.82, 0.55) * pow(s, 1800.0) * 14.0 + vec3(1.0, 0.5, 0.2) * pow(s, 24.0) * 0.32 + vec3(1.0, 0.45, 0.2) * pow(s, 4.0) * 0.05);
        vec3 q = floor(d * 420.0);
        col += uStars * step(0.9965, h13(q)) * smoothstep(-0.05, 0.25, y) * (0.6 + 0.4 * sin(uTime * 2.0 + h13(q + 7.0) * 40.0)) * vec3(0.8, 0.85, 1.0);
        if (uClouds > 0.0 && y > 0.0) { vec4 cloud = clouds(d, s); col = mix(col, cloud.rgb, cloud.a); }
        gl_FragColor = vec4(col, 1.0);
      }`,
  }));
  mesh.renderOrder = -10;
  mesh.frustumCulled = false;
  mesh.raycast = () => {};
  return {
    mesh,
    /** Reads the scene's sky attributes; false when the scene has no sky. */
    update(element) {
      const top = element.getAttribute('sky-top'), horizon = element.getAttribute('sky-horizon');
      mesh.visible = !!(top || horizon);
      if (!mesh.visible) return false;
      try { uniforms.uTop.value.set(top ?? horizon); uniforms.uHorizon.value.set(horizon ?? top); } catch (_) { /* checked colours */ }
      // Under the horizon the sky is dark, as at night. A scene with fog fades into its fog colour
      // there instead, so ground that ends before the horizon leaves no dark band behind it.
      uniforms.uBelow.value.copy(uniforms.uHorizon.value).multiplyScalar(0.12);
      if (Number(element.getAttribute('fog-far')) > 0) { try { uniforms.uBelow.value.set(element.getAttribute('fog-color') ?? horizon ?? top); } catch (_) { /* checked colours */ } }
      uniforms.uSun.value = clamp(Number(element.getAttribute('sun') ?? 0) || 0, 0, 3);
      uniforms.uStars.value = clamp(Number(element.getAttribute('stars') ?? 0) || 0, 0, 2);
      uniforms.uClouds.value = clamp(Number(element.getAttribute('clouds') ?? 0) || 0, 0, 1);
      const dir = (element.getAttribute('sun-direction') ?? '0 0.035 -1').split(' ').map(Number);
      uniforms.uSunDir.value.set(dir[0] || 0, dir[1] || 0.035, dir[2] ?? -1).normalize();
      return true;
    },
  };
}
export const skyUniforms = () => ({ uTop: { value: new Color(0, 0, 0) }, uHorizon: { value: new Color(0, 0, 0) }, uSunDir: { value: new Vector3(0, 0.035, -1).normalize() }, uSun: { value: 0 }, uStars: { value: 0 }, uClouds: { value: 0 }, uBelow: { value: new Color(0, 0, 0) } });
