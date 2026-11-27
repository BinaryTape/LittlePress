// A gradient sky with a sun and stars, drawn on a dome that follows the camera.
import { BackSide, Color, Mesh, ShaderMaterial, SphereGeometry, Vector3 } from 'three';
import { clamp } from './random.js';
export function createSky(shared) {
  const uniforms = shared.sky;
  const mesh = new Mesh(new SphereGeometry(900, 48, 24), new ShaderMaterial({
    side: BackSide, depthWrite: false, uniforms: { ...uniforms, uTime: shared.uTime },
    vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `
      uniform vec3 uTop, uHorizon, uSunDir; uniform float uSun, uStars, uTime; varying vec3 vDir;
      float h13(vec3 p){ p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
      void main(){
        vec3 d = normalize(vDir); float y = d.y;
        vec3 bottom = uHorizon * 0.12;
        vec3 col = y > 0.0 ? mix(uHorizon, uTop, pow(smoothstep(0.0, 0.55, y), 0.7)) : mix(uHorizon, bottom, smoothstep(0.0, 0.08, -y));
        float s = max(dot(d, uSunDir), 0.0);
        col += uSun * (vec3(1.0, 0.82, 0.55) * pow(s, 1800.0) * 14.0 + vec3(1.0, 0.5, 0.2) * pow(s, 24.0) * 0.32 + vec3(1.0, 0.45, 0.2) * pow(s, 4.0) * 0.05);
        vec3 q = floor(d * 420.0);
        col += uStars * step(0.9965, h13(q)) * smoothstep(-0.05, 0.25, y) * (0.6 + 0.4 * sin(uTime * 2.0 + h13(q + 7.0) * 40.0)) * vec3(0.8, 0.85, 1.0);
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
      uniforms.uSun.value = clamp(Number(element.getAttribute('sun') ?? 0) || 0, 0, 3);
      uniforms.uStars.value = clamp(Number(element.getAttribute('stars') ?? 0) || 0, 0, 2);
      const dir = (element.getAttribute('sun-direction') ?? '0 0.035 -1').split(' ').map(Number);
      uniforms.uSunDir.value.set(dir[0] || 0, dir[1] || 0.035, dir[2] ?? -1).normalize();
      return true;
    },
  };
}
export const skyUniforms = () => ({ uTop: { value: new Color(0, 0, 0) }, uHorizon: { value: new Color(0, 0, 0) }, uSunDir: { value: new Vector3(0, 0.035, -1).normalize() }, uSun: { value: 0 }, uStars: { value: 0 } });
