// A coloured light shaft: an open cone, additive, brightest along its length with drifting dust.
import { AdditiveBlending, CylinderGeometry, DoubleSide, Mesh, ShaderMaterial, Color, Vector3 } from 'three';
import { clamp } from './random.js';
export function createShaft(element, shared) {
  const v3 = (name, fallback) => { const n = (element.getAttribute(name) ?? '').split(' ').map(Number); return n.length === 3 && n.every(Number.isFinite) ? new Vector3(...n) : fallback; };
  const from = v3('from', new Vector3(0, 4, 0)), to = v3('to', new Vector3(0, 0, 0));
  const radius = (element.getAttribute('radius') ?? '0.4 1.3').split(' ').map(Number);
  const dir = new Vector3().subVectors(to, from), length = Math.max(0.01, dir.length());
  const color = new Color('#fff1d6');
  try { if (element.getAttribute('color')) color.set(element.getAttribute('color')); } catch (_) { /* checked */ }
  const mesh = new Mesh(new CylinderGeometry(clamp(radius[0] || 0.4, 0.01, 50), clamp(radius[1] ?? 1.3, 0.01, 50), length, 16, 1, true), new ShaderMaterial({
    transparent: true, depthWrite: false, blending: AdditiveBlending, side: DoubleSide,
    uniforms: { uTime: shared.uTime, uColor: { value: color }, uIntensity: { value: clamp(Number(element.getAttribute('intensity') ?? 1) || 0, 0, 4) } },
    vertexShader: `varying vec2 vUv; varying float vFacing;
      void main(){ vUv = uv; vec4 wp = modelMatrix * vec4(position, 1.0); vec3 n = normalize(mat3(modelMatrix) * normal);
        vFacing = abs(dot(n, normalize(cameraPosition - wp.xyz))); gl_Position = projectionMatrix * viewMatrix * wp; }`,
    fragmentShader: `uniform float uTime, uIntensity; uniform vec3 uColor; varying vec2 vUv; varying float vFacing;
      void main(){
        float dust = 0.75 + 0.25 * sin(vUv.x * 40.0 + uTime * 0.7) * sin(vUv.y * 23.0 - uTime * 0.5);
        float a = pow(vFacing, 2.0) * smoothstep(0.0, 0.25, vUv.y) * smoothstep(1.0, 0.6, vUv.y) * dust * uIntensity * 0.16;
        gl_FragColor = vec4(uColor, a);
      }`,
  }));
  mesh.position.copy(from).addScaledVector(dir, 0.5);
  mesh.quaternion.setFromUnitVectors(new Vector3(0, -1, 0), dir.normalize());
  mesh.raycast = () => {};
  mesh.userData.animated = true;
  mesh.userData.fixedPlacement = true;
  return mesh;
}
