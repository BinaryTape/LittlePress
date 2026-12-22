// Something moving through a line: liquid in a pipe, power in a cable, air in a duct, goods on a route.
import { AdditiveBlending, CatmullRomCurve3, Color, Group, Mesh, ShaderMaterial, TubeGeometry } from 'three';
import { material } from './materials.js';
import { createPath } from './path.js';

let wall = null;
/**
 * Pulses of light that run along `line` (points, or a path) at `speed` metres a second, `gap` metres apart. With
 * `pipe: true` they run inside a glass pipe. `speed`, `amount` (0 to 1) and `color` can change at any time.
 */
export function createFlow(line, { radius = 0.05, color = '#4fd0ff', speed = 1, amount = 1, gap = Math.max(0.3, radius * 14), corner = radius * 5, pipe = false } = {}) {
  const path = line?.points ? line : createPath(line, { corner }), object = new Group(), curve = new CatmullRomCurve3(path.points, false, 'catmullrom', 0.5);
  const steps = Math.min(600, Math.max(12, Math.round(path.length / Math.max(radius * 1.5, path.length / 600))));
  const look = new ShaderMaterial({ transparent: true, depthWrite: false, blending: AdditiveBlending,
    uniforms: { colour: { value: new Color(color) }, moved: { value: 0 }, amount: { value: amount }, along: { value: path.length }, gap: { value: gap } },
    vertexShader: 'varying float vAt; varying vec3 vN, vV; void main(){ vAt = uv.x; vN = normalMatrix * normal; vec4 p = modelViewMatrix * vec4(position, 1.0); vV = -p.xyz; gl_Position = projectionMatrix * p; }',
    fragmentShader: `varying float vAt; varying vec3 vN, vV; uniform vec3 colour; uniform float moved, amount, along, gap;
      void main(){ float s = fract((vAt * along - moved) / gap), head = pow(s, 5.0) * smoothstep(1.0, 0.94, s), core = abs(dot(normalize(vN), normalize(vV)));
        gl_FragColor = vec4(colour * (0.1 + 3.2 * head) * (0.35 + 0.65 * core), amount); }` });
  const pulses = new Mesh(new TubeGeometry(curve, steps, radius, 10), look); pulses.userData.air = true; pulses.raycast = () => {}; object.add(pulses);
  if (pipe) object.add(new Mesh(new TubeGeometry(curve, steps, radius * 1.45, 14), wall ??= material('glass', { color: '#cfe6f2' })));
  object.path = path; object.speed = speed;
  Object.defineProperty(object, 'amount', { get: () => look.uniforms.amount.value, set: value => { look.uniforms.amount.value = Math.min(1, Math.max(0, Number(value) || 0)); } });
  Object.defineProperty(object, 'color', { set: value => look.uniforms.colour.value.set(value) });
  object.stage = stage => stage.tick(delta => { look.uniforms.moved.value += delta * (Number(object.speed) || 0); });
  return object;
}
