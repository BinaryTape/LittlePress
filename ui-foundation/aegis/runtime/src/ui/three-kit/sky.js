// Moods: sky, light, haze and film settings that belong together. Distances are shares of the scene's size.
import { BackSide, BoxGeometry, Color, Mesh, MeshBasicMaterial, Scene, ShaderMaterial, SphereGeometry, Vector3 } from 'three';
import { noiseTexture } from './noise.js';

export const MOODS = {
  studio: { blur: 0.4, key: 0.36, top: '#eef1f5', horizon: '#dde2e8', ground: '#c9ced6', sun: [5, 9, 6], sunColour: '#fff4e6', sunPower: 2.4, fill: 0.15, environment: 0.62, haze: 0.2, exposure: 0.8, bloom: 0.04, contrast: 1.18, vignette: 0.18, grain: 0.01, floor: 'matte', softboxes: 1.7, dim: 0.42, clouds: 0, stars: 0, tone: 'agx' },
  night: { key: 0.07, top: '#060a12', horizon: '#161f2c', ground: '#0c1118', room: '#5a6d8c', sun: [6, 6.4, 5.4], sunColour: '#dce8f8', sunPower: 3.1, fill: 0.9, environment: 1.6, haze: 0.3, exposure: 1.15, bloom: 0.24, contrast: 1.14, vignette: 0.42, grain: 0.022, floor: 'polished', softboxes: 1.6, clouds: 0, stars: 0.25, tone: 'aces', wet: 0.5 },
  day: { key: 0.24, top: '#1f5fb8', horizon: '#bcd6ec', ground: '#77796f', sun: [6, 8, 4], sunColour: '#fff0d8', sunPower: 4.2, fill: 0.25, environment: 0.7, haze: 0.1, exposure: 0.85, bloom: 0.08, contrast: 1.16, vignette: 0.18, grain: 0.008, floor: 'concrete', floorColour: '#74736d', softboxes: 0, clouds: 0.55, stars: 0, tone: 'agx' },
  sunset: { floorColour: '#4d5768', key: 0.15, top: '#1d3a78', horizon: '#f0b48c', ground: '#3c4254', room: '#6d83b8', sun: [9, 3, 4], sunColour: '#ffcf9c', sunPower: 4.6, fill: 0.2, environment: 0.8, haze: 0.09, exposure: 0.85, bloom: 0.16, contrast: 1.18, vignette: 0.3, grain: 0.015, floor: 'asphalt', softboxes: 0, clouds: 0.6, stars: 0, tone: 'agx' },
  overcast: { key: 0.3, top: '#8f9aa3', horizon: '#b4bdc1', ground: '#5d615f', sun: [3, 9, 2], sunColour: '#eef4fa', sunPower: 0.9, fill: 0.2, environment: 0.95, haze: 0.35, exposure: 0.95, bloom: 0.1, contrast: 1.18, vignette: 0.3, grain: 0.02, floor: 'concrete', softboxes: 0, clouds: 0.9, stars: 0, tone: 'agx' },
  rain: { key: 0.22, top: '#66717a', horizon: '#98a3a8', ground: '#3e4240', sun: [2, 9, -3], sunColour: '#dfe9f2', sunPower: 0.7, fill: 0.3, environment: 1.05, haze: 0.5, exposure: 1.2, bloom: 0.16, contrast: 1.16, vignette: 0.42, grain: 0.028, floor: 'asphalt', softboxes: 0, clouds: 1, stars: 0, wet: 1, tone: 'agx' },
  space: { key: 0.02, top: '#010207', horizon: '#02040c', ground: '#010207', sun: [6, 3, 5], sunColour: '#ffffff', sunPower: 2.6, fill: 0.03, environment: 0.16, haze: 0, exposure: 1.05, bloom: 0.35, contrast: 1.04, vignette: 0.3, grain: 0.015, floor: null, softboxes: 0, clouds: 0, stars: 1, tone: 'aces' },
};

export function createSky(mood) {
  const uniforms = { top: { value: new Color(mood.top) }, horizon: { value: new Color(mood.horizon) }, ground: { value: new Color(mood.ground) }, sun: { value: new Vector3(...mood.sun).normalize() }, sunColour: { value: new Color(mood.sunColour).multiplyScalar(mood.sunPower) }, clouds: { value: mood.clouds }, stars: { value: mood.stars }, noise: { value: noiseTexture() }, forLight: { value: 0 }, time: { value: 0 } };
  const material = new ShaderMaterial({
    uniforms, side: BackSide, depthWrite: false, depthTest: false, fog: false, toneMapped: false,
    vertexShader: 'varying vec3 vDir; void main(){ vDir = position; vec4 p = projectionMatrix * vec4(mat3(modelViewMatrix) * position, 1.0); gl_Position = p.xyww; }',
    fragmentShader: `varying vec3 vDir; uniform vec3 top, horizon, ground, sun, sunColour; uniform float clouds, stars, forLight, time; uniform sampler2D noise;
      float hash(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
      void main(){ vec3 d = normalize(vDir); float y = d.y;
        vec3 c = mix(horizon, top, pow(smoothstep(0.0, 0.75, y), 0.7));
        if (y < 0.0) c = mix(horizon, ground, forLight > 0.5 ? smoothstep(0.0, -0.25, y) : 0.0);
        if (clouds > 0.0 && y > 0.0) { vec2 at = d.xz / (y + 0.18) * 0.09 + time * 0.0006;
          float n = texture2D(noise, at).r * 0.55 + texture2D(noise, at * 2.7 + 0.31).a * 0.3 + texture2D(noise, at * 7.0).g * 0.15;
          float cover = smoothstep(0.72 - clouds * 0.42, 0.95 - clouds * 0.3, n) * smoothstep(0.0, 0.22, y);
          vec3 lit = mix(horizon * 0.78, horizon * 1.25 + sunColour * 0.05, smoothstep(0.35, 0.8, n)); c = mix(c, lit, cover * (0.4 + 0.5 * clouds)); }
        float s = max(0.0, dot(d, sun)); if (clouds < 0.8) c += sunColour * (pow(s, 900.0) * 6.0 * (1.0 - forLight) + pow(s, 24.0) * 0.07) * step(-0.02, y) * step(0.01, 1.0 - stars);
        if (stars > 0.0 && forLight < 0.5) { vec3 g = floor(d * 260.0); float h = hash(g); vec3 f = fract(d * 260.0) - 0.5; c += vec3(0.8, 0.88, 1.0) * smoothstep(0.9965, 1.0, h) * smoothstep(0.42, 0.05, length(f)) * stars * 1.6 * smoothstep(-0.05, 0.2, y + stars); }
        gl_FragColor = vec4(c, 1.0); }`,
  });
  const mesh = new Mesh(new SphereGeometry(1, 48, 32), material);
  mesh.frustumCulled = false; mesh.renderOrder = -1000; mesh.raycast = () => {}; mesh.userData.kit = true;
  return mesh;
}
/** The small scene whose picture lights and is reflected by every material. */
export function lightRoom(mood) {
  const room = new Scene(), sky = createSky(mood);
  if (mood.dim) for (const name of ['top', 'horizon', 'ground']) sky.material.uniforms[name].value.multiplyScalar(mood.dim);
  if (mood.room) sky.material.uniforms.horizon.value.set(mood.room); // shade is lit by the blue sky, not by the glow at its edge
  sky.material.uniforms.forLight.value = 1; sky.scale.setScalar(20);
  sky.material.vertexShader = 'varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';
  room.add(sky);
  if (mood.softboxes) {
    const cold = mood.stars > 0;
    for (const [x, y, z, w, h, d, tint] of [[0, 9, 0, 7, 0.1, 4, cold ? '#6f7f94' : '#ffffff'], [-9, 4, 2, 0.1, 4, 7, cold ? '#a8cdf5' : '#ffffff'], [9, 3.5, -3, 0.1, 3, 5, cold ? '#b9c0f2' : '#fff1de'], [2, 4, -10, 6, 1.2, 0.1, cold ? '#86d3f0' : '#ffffff'],
      // Tall strips on the viewer's side: without them everything round and made of metal is black there.
      // The two at the back part dark things from a dark background by their edges.
      ...(cold ? [[-9, 4, -7, 0.1, 9, 5, '#8fc4ff'], [8, 5, -9, 5, 8, 0.1, '#8fc4ff'], [-6, 3, 9, 2.6, 9, 0.1, '#cfe2f7'], [9, 3, 6, 0.1, 9, 2.2, '#ffe0bd'], [1, 8, 10, 7, 1.6, 0.1, '#dbe8f7']] : [])]) {
      const box = new Mesh(new BoxGeometry(w, h, d), new MeshBasicMaterial({ color: new Color(tint).multiplyScalar(mood.softboxes * (cold ? 3 : 2.2)) })); box.position.set(x, y, z); room.add(box);
    }
  }
  return room;
}
