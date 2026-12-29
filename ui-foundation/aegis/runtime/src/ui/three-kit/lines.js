// Fine lines on the floor, as under a model on a control room's table: light on a dark floor, blue on a light one.
import { AdditiveBlending, Box3, BoxGeometry, Color, Group, Matrix4, Mesh, NormalBlending, PlaneGeometry, ShaderMaterial, Vector3 } from 'three';
import { material } from './materials.js';

export function createLines(color, light = false) {
  const mesh = new Mesh(new PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new ShaderMaterial({ transparent: true, depthWrite: false, blending: light ? NormalBlending : AdditiveBlending, defines: light ? { LIGHT: 1 } : {}, uniforms: { colour: { value: new Color(color ?? (light ? '#3f7fc4' : '#3fb6ff')) }, cell: { value: 1 }, reach: { value: 10 }, time: { value: 0 } },
    vertexShader: 'varying vec2 vAt; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vAt = w.xz - modelMatrix[3].xz; gl_Position = projectionMatrix * viewMatrix * w; }',
    fragmentShader: `varying vec2 vAt; uniform vec3 colour; uniform float cell, reach, time;
      float net(vec2 p, float wide){ vec2 d = abs(fract(p - 0.5) - 0.5) / fwidth(p); return 1.0 - min(min(d.x, d.y) / wide, 1.0); }
      void main(){ float far = length(vAt) / reach, fade = pow(max(0.0, 1.0 - far / 3.2), 2.0), ring = fract(time * 0.09), wave = exp(-pow((far - ring * 3.2) * 9.0, 2.0)) * (1.0 - ring);
        float line = net(vAt / cell, 1.1) * 0.16 + net(vAt / (cell * 5.0), 1.3) * 0.5; float lit = (line * (1.0 + wave * 2.5) + wave * 0.03) * fade;
        #ifdef LIGHT
          gl_FragColor = vec4(colour, min(0.75, lit * 1.5));
        #else
          gl_FragColor = vec4(colour * lit, 1.0);
        #endif
      }` }));
  mesh.userData.kit = mesh.userData.air = true; mesh.raycast = () => {}; mesh.renderOrder = 1;
  return { mesh, fit(reach, level) { const size = Math.pow(10, Math.floor(Math.log10(reach / 4))), step = [1, 2, 5, 10].find(k => k * size >= reach / 9) * size; mesh.scale.setScalar(reach * 7); mesh.position.y = level + reach * 0.0012; mesh.material.uniforms.cell.value = step; mesh.material.uniforms.reach.value = reach; } };
}

/** A thin line of light round the foot of `object`, most often the base a model stands on. Gives `object` back. */
export function trim(object, { color = '#2aa8ff', size } = {}) {
  const box = new Box3(), one = new Box3(), back = new Matrix4(), at = new Vector3(), wide = new Vector3(), line = new Group(); object.updateWorldMatrix(true, true); back.copy(object.matrixWorld).invert();
  object.traverse(item => { if (!item.isMesh || item.userData.air) return; item.geometry.computeBoundingBox(); one.copy(item.geometry.boundingBox).applyMatrix4(new Matrix4().multiplyMatrices(back, item.matrixWorld)); box.union(one); }); if (box.isEmpty()) return object;
  box.getSize(wide); box.getCenter(at); const thick = size ?? Math.min(wide.y * 0.12, Math.max(wide.x, wide.z) * 0.005), glow = material('glow', { color, emissiveIntensity: 1.6 }), y = box.min.y + Math.max(thick, wide.y * 0.16);
  for (const [x, z, w, d] of [[at.x, box.min.z, wide.x, thick], [at.x, box.max.z, wide.x, thick], [box.min.x, at.z, thick, wide.z], [box.max.x, at.z, thick, wide.z]]) { const bar = new Mesh(new BoxGeometry(w + thick, thick, d + thick), glow); bar.position.set(x, y, z); bar.userData.air = bar.userData.kit = true; bar.raycast = () => {}; line.add(bar); }
  line.userData.kit = true; object.add(line); return object;
}
