// Seeing into things: a casing turned into a faint shell, so what runs inside it shows.
import { AdditiveBlending, Box3, Color, DoubleSide, Plane, ShaderMaterial, Vector3 } from 'three';

const shells = new Map();
function shell(color) {
  if (!shells.has(color)) shells.set(color, new ShaderMaterial({ transparent: true, depthWrite: false, side: DoubleSide, blending: AdditiveBlending, uniforms: { colour: { value: new Color(color) } },
    vertexShader: `varying vec3 vN, vV; void main(){ vec3 n = normal; vec4 p = vec4(position, 1.0);
      #ifdef USE_INSTANCING
        p = instanceMatrix * p; n = mat3(instanceMatrix) * n;
      #endif
      vN = normalMatrix * n; p = modelViewMatrix * p; vV = -p.xyz; gl_Position = projectionMatrix * p; }`,
    fragmentShader: 'varying vec3 vN, vV; uniform vec3 colour; void main(){ float edge = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.4); gl_FragColor = vec4(colour * (0.018 + edge * 0.75), 1.0); }' }));
  return shells.get(color);
}
/** Turns `object` into a see-through shell, or back with `on = false`. */
export function ghost(object, on = true, { color = '#6fc6ff' } = {}) {
  object.traverse(item => {
    if (!item.isMesh || item.userData.air) return; const kept = item.userData.solid;
    if (on) { item.userData.solid ??= { material: item.material, castShadow: item.castShadow }; item.material = shell(color); item.castShadow = false; item.userData.ghost = true; }
    else if (kept) { item.material = kept.material; item.castShadow = kept.castShadow; delete item.userData.solid; delete item.userData.ghost; }
  });
  return object;
}
const box = new Box3();
/** The same material that stops at `plane`; where the cut opens a body, its inner side shows one even colour, as in a drawing. */
function cutMaterial(material, plane, face) {
  const made = material.clone(), before = material.onBeforeCompile, key = material.customProgramCacheKey();
  Object.assign(made, { userData: material.userData, side: DoubleSide, clippingPlanes: [plane], clipShadows: true });
  made.onBeforeCompile = (shader, renderer) => { before.call(material, shader, renderer); shader.uniforms.lpFace = { value: face }; shader.fragmentShader = `uniform vec3 lpFace;\n${shader.fragmentShader.replace('#include <opaque_fragment>', '#include <opaque_fragment>\n if (!gl_FrontFacing) gl_FragColor = vec4(lpFace, 1.0);')}`; };
  made.customProgramCacheKey = () => `${key}-cut`; return made;
}
/**
 * Cuts `object` open on the side that faces `from`: `at` 0.5 takes away the half on that side, `section(object, null)`
 * closes it again. What lies inside and is not part of `object` stays whole.
 */
export function section(object, from = [0, 0, 1], { at = 0.5, color } = {}) {
  object.updateWorldMatrix(true, true); box.setFromObject(object); const way = from && new Vector3(...from).normalize();
  if (way) {
    let low = Infinity, high = -Infinity; const v = new Vector3(); for (let i = 0; i < 8; i++) { const d = v.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).dot(way); low = Math.min(low, d); high = Math.max(high, d); }
    way.negate().normalize(); var plane = new Plane(way, high - (high - low) * Math.min(1, Math.max(0, at)));
  }
  const made = new Map();
  object.traverse(item => {
    if (!item.isMesh || item.userData.air || item.userData.ghost) return; if (item.userData.whole) { item.material = item.userData.whole; delete item.userData.whole; } if (!plane) return;
    const cut = m => { if (m.isShaderMaterial) return m; if (!made.has(m)) made.set(m, cutMaterial(m, plane, new Color(color ?? m.color).multiplyScalar(color ? 1 : 0.55))); return made.get(m); };
    item.userData.whole = item.material; item.material = Array.isArray(item.material) ? item.material.map(cut) : cut(item.material);
  });
  return object;
}
/** Whether a ray met a part that a section has taken away. */
export const cutAway = hit => [].concat(hit.object.material ?? []).some(m => m.clippingPlanes?.some(plane => plane.distanceToPoint(hit.point) < 0));
/** A colour between `colors` for a reading of `value`: `heat(82, 20, 120)`. */
export function heat(value, low = 0, high = 1, colors = ['#2f6bff', '#22c7d6', '#58d66b', '#ffd23f', '#ff8a2a', '#ff3b2e']) {
  const at = Math.min(1, Math.max(0, (value - low) / (high - low || 1))) * (colors.length - 1), i = Math.min(colors.length - 2, Math.floor(at));
  return `#${new Color(colors[i]).lerp(new Color(colors[i + 1]), at - i).getHexString()}`;
}
