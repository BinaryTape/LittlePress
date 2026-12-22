// The picture after the scene is drawn: contact shade from depth, lens or motion blur, bloom, then film.
// Exposure follows the picture's own brightness within limits, so too many or too few lamps still give a readable picture.
import { Color, DepthTexture, GLSL3, HalfFloatType, Matrix4, NoBlending, RawShaderMaterial, ShaderMaterial, UnsignedByteType, UnsignedIntType, Vector2, WebGLRenderTarget } from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

const VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 1.0, 1.0); }';
export function createFilm(renderer, mood, { shade = true, motionBlur = 0 } = {}) {
  const half = { type: HalfFloatType };
  const picture = new WebGLRenderTarget(2, 2, { ...half, samples: 4, depthTexture: new DepthTexture(2, 2, UnsignedIntType) });
  const behind = new WebGLRenderTarget(2, 2, half), joined = new WebGLRenderTarget(2, 2, half), contact = new WebGLRenderTarget(2, 2, { type: UnsignedByteType }), chosen = new WebGLRenderTarget(2, 2, { type: UnsignedByteType, samples: 4 });
  const copy = new ShaderMaterial({ uniforms: { t: { value: picture.texture } }, vertexShader: VERT, blending: NoBlending, depthTest: false, depthWrite: false, fragmentShader: 'varying vec2 vUv; uniform sampler2D t; void main(){ gl_FragColor = vec4(texture2D(t, vUv).rgb, 1.0); }' });
  const quad = new FullScreenQuad(), bloom = new UnrealBloomPass(new Vector2(256, 256), mood.bloom, 0.75, 0.85);
  const shared = { tDepth: { value: picture.depthTexture }, inverse: { value: new Matrix4() }, projection: { value: new Matrix4() }, size: { value: new Vector2() }, full: { value: new Vector2() } };
  const ao = new ShaderMaterial({
    uniforms: { ...shared, reach: { value: 0.5 } }, vertexShader: VERT, blending: NoBlending, depthTest: false, depthWrite: false,
    fragmentShader: `varying vec2 vUv; uniform highp sampler2D tDepth; uniform mat4 inverse, projection; uniform vec2 size, full; uniform float reach;
      // Depth is known at the middle of each pixel; reading between them would give flat ground false slopes.
      vec3 at(vec2 uv){ uv = (floor(uv * full) + 0.5) / full; vec4 p = inverse * vec4(vec3(uv, texture2D(tDepth, uv).r) * 2.0 - 1.0, 1.0); return p.xyz / p.w; }
      void main(){ if (texture2D(tDepth, vUv).r >= 0.99999) { gl_FragColor = vec4(1.0); return; }
        vec3 p = at(vUv); vec2 t = 1.0 / size; vec3 l = at(vUv - vec2(t.x, 0.0)), r = at(vUv + vec2(t.x, 0.0)), d = at(vUv - vec2(0.0, t.y)), u = at(vUv + vec2(0.0, t.y));
        vec3 dx = abs(l.z - p.z) < abs(r.z - p.z) ? p - l : r - p, dy = abs(d.z - p.z) < abs(u.z - p.z) ? p - d : u - p, n = normalize(cross(dx, dy));
        float R = min(reach, -p.z * 0.045), radius = min(0.08, R * projection[1][1] * 0.5 / -p.z), turn = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2832, sum = 0.0;
        for (int i = 0; i < 14; i++) { float k = (float(i) + 0.5) / 14.0, a = turn + k * 15.08; vec3 v = at(vUv + vec2(cos(a) * size.y / size.x, sin(a)) * radius * k) - p; float vv = dot(v, v), f = max(R * R - vv, 0.0) / (R * R); sum += f * f * f * max(dot(v, n) + p.z * 0.006, 0.0) / (vv + 0.0001 * R + 0.00001); }
        gl_FragColor = vec4(vec3(clamp(1.0 - sum * R * 0.2, 0.22, 1.0)), 1.0); }`,
  });
  const join = new ShaderMaterial({
    uniforms: { ...shared, tPicture: { value: picture.texture }, tContact: { value: contact.texture }, shade: { value: shade ? 1 : 0 }, blur: { value: 0 }, before: { value: new Matrix4() }, toWorld: { value: new Matrix4() }, still: { value: 2.5 }, focus: { value: 10 }, lens: { value: 0 } }, vertexShader: VERT, blending: NoBlending, depthTest: false, depthWrite: false,
    fragmentShader: `varying vec2 vUv; uniform sampler2D tPicture, tContact; uniform highp sampler2D tDepth; uniform mat4 before, toWorld, inverse; uniform vec2 size; uniform float shade, blur, still, focus, lens;
      float far(vec2 uv){ vec4 p = inverse * vec4(vec3(uv, texture2D(tDepth, uv).r) * 2.0 - 1.0, 1.0); return -p.z / p.w; }
      // One pixel that is not a number, from a shader of the program's own, would spread over the whole picture.
      vec3 sound(vec3 c){ return any(isnan(c)) || any(isinf(c)) ? vec3(0.0) : clamp(c, vec3(0.0), vec3(60.0)); }
      void main(){ vec3 c = sound(texture2D(tPicture, vUv).rgb); float z = far(vUv);
        if (blur > 0.0 && z > still) { vec4 w = toWorld * vec4(vec3(vUv, texture2D(tDepth, vUv).r) * 2.0 - 1.0, 1.0); vec4 o = before * w; vec2 v = clamp((vUv - (o.xy / o.w * 0.5 + 0.5)) * blur, -0.06, 0.06);
          float j = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5, n = 1.0;
          for (int i = 1; i <= 8; i++) { vec2 q = vUv + v * ((float(i) + j) / 8.0 - 0.5); if (far(q) > still) { c += min(sound(texture2D(tPicture, q).rgb), vec3(8.0)); n += 1.0; } } c /= n; }
        else if (lens > 0.0) { float own = min(0.012, lens * 0.012 * abs(1.0 - focus / z)); if (own * size.y > 0.8) { float n = 1.0, turn = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2832;
          for (int i = 0; i < 20; i++) { float a = turn + float(i) * 2.39996, r = sqrt((float(i) + 0.5) / 20.0) * own; vec2 q = vUv + vec2(cos(a) * size.y / size.x, sin(a)) * r; float f = far(q), k = f < z ? min(1.0, lens * 0.012 * abs(1.0 - focus / f) / own + 0.02) : 1.0; c += min(sound(texture2D(tPicture, q).rgb), vec3(8.0)) * k; n += k; } c /= n; } }
        if (shade > 0.0) { float a = 0.0, total = 0.0; for (int x = -1; x <= 2; x++) for (int y = -1; y <= 2; y++) { vec2 q = vUv + (vec2(float(x), float(y)) - 0.5) * 2.0 / size; float k = 1.0 / (0.02 + abs(far(q) - z) / z * 12.0); a += texture2D(tContact, q).r * k; total += k; }
          c *= mix(a / total, 1.0, smoothstep(0.8, 3.0, max(c.r, max(c.g, c.b)))); }
        gl_FragColor = vec4(min(sound(c), vec3(6.0)), 1.0); }`,
  });
  const film = new RawShaderMaterial({
    glslVersion: GLSL3, blending: NoBlending, depthTest: false, depthWrite: false, defines: { TONE: mood.tone === 'agx' ? 'AgXToneMapping' : 'ACESFilmicToneMapping' },
    uniforms: { tPicture: { value: joined.texture }, toneMappingExposure: { value: mood.exposure }, contrast: { value: mood.contrast }, vignette: { value: mood.vignette }, grain: { value: mood.grain }, time: { value: 0 }, tChosen: { value: chosen.texture }, chosen: { value: 0 }, dim: { value: 0.5 }, mark: { value: new Color('#49c8ff') }, size: shared.full },
    vertexShader: 'precision highp float; in vec3 position; in vec2 uv; out vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 1.0, 1.0); }',
    fragmentShader: `precision highp float; precision highp int; in vec2 vUv; out vec4 colour; uniform sampler2D tPicture, tChosen; uniform float contrast, vignette, grain, time, chosen, dim; uniform vec3 mark; uniform vec2 size;
      #include <tonemapping_pars_fragment>
      #include <colorspace_pars_fragment>
      void main(){ vec3 c = texture(tPicture, vUv).rgb; vec2 d = vUv - 0.5; c *= 1.0 - vignette * smoothstep(0.1, 0.62, dot(d, d) * 1.6);
        c = TONE(c); c = sRGBTransferOETF(vec4(clamp(c, 0.0, 1.0), 1.0)).rgb; c = clamp((c - 0.46) * contrast + 0.46, 0.0, 1.0);
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722)); c = mix(vec3(l), c, 1.18);
        if (chosen > 0.0) { float own = texture(tChosen, vUv).r, line = 0.0, halo = 0.0; float px = size.y / 600.0;
          for (int i = 0; i < 12; i++) { float a = float(i) * 0.5236; vec2 q = vec2(cos(a), sin(a)) / size * px; line = max(line, texture(tChosen, vUv + q * 1.6).r); halo += texture(tChosen, vUv + q * 7.0).r / 12.0; }
          c = mix(c, mix(c, vec3(l), 0.55) * (1.0 - dim), (1.0 - own) * chosen); c = mix(c, mark, max(line - own, 0.0) * chosen); c += mark * halo * (1.0 - own) * 0.45 * chosen; }
        float g = fract(sin(dot(gl_FragCoord.xy + fract(time) * 517.0, vec2(12.9898, 78.233))) * 43758.5453) - 0.5; colour = vec4(c + g * grain * (1.2 - l), 1.0); }`,
  });
  // How bright the picture is: 24 by 24 averages on a logarithmic scale, read back now and then without waiting.
  const small = new WebGLRenderTarget(24, 24, { type: UnsignedByteType, depthBuffer: false }), pixels = new Uint8Array(24 * 24 * 4); let reading = false, since = 0;
  const meter = new ShaderMaterial({ uniforms: { t: { value: joined.texture } }, vertexShader: VERT, blending: NoBlending, depthTest: false, depthWrite: false, fragmentShader: `varying vec2 vUv; uniform sampler2D t; void main(){ float s = 0.0, hot = 0.0; for (int x = 0; x < 5; x++) for (int y = 0; y < 5; y++) { vec3 c = texture2D(t, vUv + (vec2(float(x), float(y)) - 2.0) / 120.0).rgb; float l = dot(c, vec3(0.2126, 0.7152, 0.0722)); s += log2(max(l, 0.0005)); hot += step(1.4, l); } gl_FragColor = vec4((s / 25.0 + 11.0) / 15.0, hot / 25.0, 0.0, 1.0); }` });
  const light = { mean: null, top: 1, hot: 0, gain: 1 }, sorted = new Float32Array(576);
  function measure(delta) {
    // Dark parts may be lifted a little; bright ones are held.
    if (light.mean !== null) { const wanted = Math.max(0.35, Math.min(1.5, mood.key / light.mean, 1.7 / (light.top * mood.exposure))); light.gain += ((wanted < 1 ? wanted : Math.pow(wanted, 0.75)) - light.gain) * (light.fresh ? 1 : Math.min(1, delta * 2)); light.fresh = false; }
    since += delta; if (reading || (since < 0.25 && light.mean !== null)) return; since = 0; reading = true; run(meter, small);
    renderer.readRenderTargetPixelsAsync(small, 0, 0, 24, 24, pixels).then(() => { let sum = 0, hot = 0, weight = 0; for (let i = 0; i < 576; i++) sorted[i] = pixels[i * 4]; sorted.sort(); light.top = Math.pow(2, (sorted[553] / 255) * 15 - 11); for (let i = 0; i < 576; i++) { const x = (i % 24) / 23 - 0.5, y = Math.floor(i / 24) / 23 - 0.5, w = 1.2 - (x * x + y * y) * 1.6; sum += (pixels[i * 4] / 255) * w; hot += pixels[i * 4 + 1] / 255; weight += w; } if (light.mean === null) light.fresh = true; light.mean = Math.pow(2, (sum / weight) * 15 - 11); light.hot = hot / 576; }).catch(() => {}).finally(() => { reading = false; });
  }
  const run = (material, target) => { quad.material = material; renderer.setRenderTarget(target); quad.render(renderer); };
  const now = new Matrix4(); let first = true;
  return {
    picture, behind, bloom, chosen, reach: ao.uniforms.reach, still: join.uniforms.still, focus: join.uniforms.focus, lens: join.uniforms.lens, light, exposure: mood.exposure, motionBlur, film: film.uniforms,
    copyBehind() { run(copy, behind); },
    setSize(w, h) { picture.setSize(w, h); joined.setSize(w, h); behind.setSize(w, h); contact.setSize(w >> 1, h >> 1); chosen.setSize(w, h); bloom.setSize(w, h); shared.size.value.set(w, h); shared.full.value.set(w, h); },
    render(camera, delta, time) {
      shared.projection.value.copy(camera.projectionMatrix); shared.inverse.value.copy(camera.projectionMatrixInverse);
      if (shade) { shared.size.value.set(contact.width, contact.height); run(ao, contact); }
      shared.size.value.set(picture.width, picture.height);
      now.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      join.uniforms.toWorld.value.copy(now).invert(); if (first) { join.uniforms.before.value.copy(now); first = false; }
      join.uniforms.blur.value = this.motionBlur * Math.min(2, 0.016 / Math.max(delta, 0.004));
      run(join, joined); join.uniforms.before.value.copy(now);
      if (bloom.strength > 0.01) bloom.render(renderer, null, joined, delta, false);
      measure(Math.max(delta, 0.001)); film.uniforms.toneMappingExposure.value = this.exposure * light.gain;
      film.uniforms.time.value = time; run(film, null);
    },
    dispose() { for (const item of [picture, behind, joined, contact, chosen, small, meter, bloom, ao, join, film, copy, quad]) item.dispose(); },
  };
}
