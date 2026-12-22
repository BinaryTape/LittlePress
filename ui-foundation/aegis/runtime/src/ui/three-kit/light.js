// Lamps whose strength is given by how far they should reach, not in candela.
import { AdditiveBlending, Color, ConeGeometry, DoubleSide, Group, Matrix4, Mesh, Object3D, PointLight, ShaderMaterial, SpotLight, Vector3 } from 'three';

/** A lamp that lights things up to `reach` metres away. With `angle` (radians) it shines along its own -z, or at `target` once that is moved, and shows a `beam`. */
export function createLight(color = '#ffd9a0', { power = 1, reach = 8, angle, beam = 0.5 } = {}) {
  const object = new Group(), strength = power * 0.13 * reach * reach; let cone = null;
  const lamp = angle ? new SpotLight(color, strength * 1.6, reach * 2.2, Math.min(1.4, angle / 2), 0.5, 2) : new PointLight(color, strength, reach * 2.2, 2);
  object.add(lamp);
  if (angle) { lamp.target.position.set(0, 0, -reach); object.add(lamp.target);
    if (beam > 0) { const wide = Math.tan(Math.min(1.4, angle / 2)) * reach; cone = new Mesh(new ConeGeometry(wide, reach, 48, 1, true).rotateX(Math.PI / 2).translate(0, 0, -reach / 2), new ShaderMaterial({ uniforms: { colour: { value: new Color(color) }, strength: { value: beam * power * 0.35 }, reach: { value: reach } }, transparent: true, depthWrite: false, side: DoubleSide, blending: AdditiveBlending,
      vertexShader: 'varying float vZ; varying vec3 vN, vV; void main(){ vZ = -position.z; vN = normalMatrix * normal; vec4 p = modelViewMatrix * vec4(position, 1.0); vV = -p.xyz; gl_Position = projectionMatrix * p; }',
      fragmentShader: 'varying float vZ; varying vec3 vN, vV; uniform vec3 colour; uniform float strength, reach; void main(){ float k = clamp(vZ / reach, 0.0, 1.0), edge = pow(abs(dot(normalize(vN), normalize(vV))), 2.0); gl_FragColor = vec4(colour, strength * edge * (1.0 - k) * (1.0 - k)); }' })); cone.raycast = () => {}; cone.userData.kit = cone.userData.air = true; object.add(cone); } }
  Object.defineProperty(object, 'power', { get: () => power, set(value) { power = Math.max(0, Number(value) || 0); lamp.intensity = power * 0.13 * reach * reach * (angle ? 1.6 : 1); if (cone) cone.material.uniforms.strength.value = beam * power * 0.35; } });
  object.lamp = lamp; object.target = new Object3D();
  if (angle) { const from = new Vector3(), to = new Vector3(), turn = new Matrix4(), up = new Vector3(0, 1, 0.0001); object.stage = stage => stage.tick(() => { if (!object.target.position.lengthSq()) return; object.getWorldPosition(from); object.target.getWorldPosition(to); if (from.distanceToSquared(to) > 1e-6) object.quaternion.setFromRotationMatrix(turn.lookAt(from, to, up)); }); }
  return object;
}
