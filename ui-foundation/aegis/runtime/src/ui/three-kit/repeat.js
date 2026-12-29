// Many copies of one thing at the cost of one, and places to put them.
import { BufferAttribute, Color, Euler, Group, InstancedMesh, Matrix4, Object3D, Quaternion, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { surroundings } from './materials.js';
import { random } from './noise.js';

const matrix = new Matrix4(), turn = new Quaternion(), euler = new Euler(), spot = new Vector3(), size = new Vector3(), colour = new Color();
function read(place) {
  if (Array.isArray(place)) place = { x: place[0], y: place[1], z: place[2] };
  spot.set(place.x ?? 0, place.y ?? 0, place.z ?? 0); euler.set(place.tilt?.[0] ?? 0, place.turn ?? 0, place.tilt?.[1] ?? 0, 'YXZ'); turn.setFromEuler(euler);
  const s = place.size ?? 1; typeof s === 'number' ? size.setScalar(s) : size.set(s[0], s[1], s[2]); return matrix.compose(spot, turn, size);
}
function swaying(base, amount, height) {
  const made = base.clone(); made.defines = { ...base.defines }; made.userData = base.userData;
  made.onBeforeCompile = (shader, renderer) => { base.onBeforeCompile(shader, renderer); shader.uniforms.lpSwayTime = surroundings.time;
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nuniform float lpSwayTime;').replace('#include <begin_vertex>', `#include <begin_vertex>
      #ifdef USE_INSTANCING
      { float lpAtS = instanceMatrix[3].x * 0.37 + instanceMatrix[3].z * 0.23, lpUpS = clamp(position.y / ${height.toFixed(4)}, 0.0, 1.0), lpPush = lpUpS * lpUpS * ${(amount * height * 0.12).toFixed(5)};
        transformed.x += (sin(lpSwayTime * 1.7 + lpAtS) + 0.5 * sin(lpSwayTime * 4.3 + lpAtS * 3.0)) * lpPush; transformed.z += cos(lpSwayTime * 1.3 + lpAtS) * lpPush * 0.6; }
      #endif`); };
  made.customProgramCacheKey = () => `${base.customProgramCacheKey()}|sway${amount}|${height.toFixed(4)}`; return made;
}
/**
 * Draws `template` (a mesh or a group) at every place `[x, y, z]` or `{ x, y, z, turn, tilt: [x, z], size, color }`.
 * `set(i, place)` moves copy `i`; `anchor(i)` is an object that stays on it, for a label. `color` tints the parts whose
 * material was made with `tint: true`, or every part when none was. A tap on it reports `instanceId`.
 */
export function repeat(template, places, { sway = 0 } = {}) {
  const object = new Group(), count = places.length, by = new Map(), home = new Matrix4(), anchors = new Map(), kept = places.map(place => (Array.isArray(place) ? { x: place[0], y: place[1], z: place[2] } : { ...place }));
  template.updateWorldMatrix(true, true); home.copy(template.matrixWorld).invert(); let height = 0.0001;
  template.traverseVisible(item => {
    if (!item.isMesh || item.isInstancedMesh) return;
    let geometry = item.geometry.clone().applyMatrix4(new Matrix4().multiplyMatrices(home, item.matrixWorld)); geometry.computeBoundingBox(); height = Math.max(height, geometry.boundingBox.max.y);
    if (Array.isArray(item.material)) { by.set({}, { material: item.material, list: [geometry] }); return; }
    if (geometry.index) geometry = geometry.toNonIndexed();
    if (!geometry.attributes.normal) geometry.computeVertexNormals(); if (!geometry.attributes.uv) geometry.setAttribute('uv', new BufferAttribute(new Float32Array(geometry.attributes.position.count * 2), 2));
    for (const name of Object.keys(geometry.attributes)) if (!['position', 'normal', 'uv'].includes(name)) geometry.deleteAttribute(name); geometry.morphAttributes = {};
    if (!by.has(item.material)) by.set(item.material, { material: item.material, list: [] }); by.get(item.material).list.push(geometry);
  });
  const meshes = [...by.values()].map(({ material, list }) => { const mesh = new InstancedMesh(list.length > 1 ? mergeGeometries(list) : list[0], sway && !Array.isArray(material) ? swaying(material, sway, height) : material, count); mesh.frustumCulled = false; mesh.userData.tint = material.userData?.tint; object.add(mesh); return mesh; });
  const tinted = meshes.some(m => m.userData.tint) ? meshes.filter(m => m.userData.tint) : meshes;
  const write = i => { read(kept[i]); for (const mesh of meshes) mesh.setMatrixAt(i, matrix); if (kept[i].color !== undefined) for (const mesh of tinted) { mesh.setColorAt(i, colour.set(kept[i].color)); mesh.instanceColor.needsUpdate = true; } anchors.get(i)?.position.copy(spot); };
  // Copies without a colour stay white where others have one.
  if (kept.some(place => place.color !== undefined)) for (const place of kept) place.color ??= '#ffffff';
  for (let i = 0; i < count; i++) write(i);
  object.count = count; object.places = kept;
  object.set = (i, place) => { if (!(i >= 0 && i < count)) return object; Object.assign(kept[i], Array.isArray(place) ? { x: place[0], y: place[1], z: place[2] } : place); write(i); for (const mesh of meshes) { mesh.instanceMatrix.needsUpdate = true; mesh.boundingSphere = null; mesh.boundingBox = null; } return object; };
  object.anchor = i => { if (!anchors.has(i)) { const at = new Object3D(); read(kept[i]); at.position.copy(spot); at.userData.height = height * size.y; object.add(at); anchors.set(i, at); } return anchors.get(i); };
  return object;
}
/** `count` random places on the ground: `area` is `[width, depth]` or a radius; `keep(x, z)` refuses places; `gap` keeps them apart. */
export function scatter(count, { area = 20, center = [0, 0], keep, gap = 0, size = [0.8, 1.2], y = 0, seed = 1 } = {}) {
  const next = random(seed), list = [], cells = new Map(), cell = Math.max(gap, 0.0001), key = (x, z) => `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
  for (let tries = 0; list.length < count && tries < count * 12; tries++) {
    let x, z; if (Array.isArray(area)) { x = (next() - 0.5) * area[0]; z = (next() - 0.5) * area[1]; } else { const a = next() * Math.PI * 2, r = Math.sqrt(next()) * area; x = Math.cos(a) * r; z = Math.sin(a) * r; }
    x += center[0]; z += center[1]; if (keep && !keep(x, z)) continue;
    if (gap) { let near = false; for (let i = -1; i <= 1 && !near; i++) for (let j = -1; j <= 1 && !near; j++) near = (cells.get(key(x + i * cell, z + j * cell)) ?? []).some(p => Math.hypot(p.x - x, p.z - z) < gap); if (near) continue; }
    const s = typeof size === 'number' ? size : size[0] + next() * (size[1] - size[0]), place = { x, y: typeof y === 'function' ? y(x, z) : y, z, turn: next() * Math.PI * 2, size: s }; list.push(place);
    if (gap) { const k = key(x, z); if (!cells.has(k)) cells.set(k, []); cells.get(k).push(place); }
  }
  return list;
}
