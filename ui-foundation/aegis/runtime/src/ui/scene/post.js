// Cinematic passes for a scene that asks for them: reflections under y = 0, bloom, then one look
// pass (speed blur, chromatic fringe, vignette, grain, impact flash; from the depth buffer also a
// depth of field, ink lines and sharpening) before tone mapping.
import { ACESFilmicToneMapping, Color, DepthTexture, HalfFloatType, UnsignedByteType, Vector2, Vector3, WebGLRenderTarget } from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

/** Draws the scene mirrored in y first (when asked), then the scene itself on top. */
class MirrorRenderPass extends Pass {
  constructor(scene, camera, content, skip) { super(); this.scene = scene; this.camera = camera; this.content = content; this.skip = skip; this.mirror = false; this.needsSwap = false; }
  render(renderer, writeBuffer, readBuffer) {
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(this.renderToScreen ? null : readBuffer);
    renderer.clear();
    if (this.mirror) {
      const hidden = this.skip().filter(object => object.visible);
      for (const object of hidden) object.visible = false;
      this.content.scale.y = -1;
      this.content.updateMatrixWorld(true);
      renderer.render(this.scene, this.camera);
      this.content.scale.y = 1;
      this.content.updateMatrixWorld(true);
      for (const object of hidden) object.visible = true;
    }
    renderer.render(this.scene, this.camera);
    renderer.autoClear = autoClear;
  }
}
const lookShader = samples => ({
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uSpeed: { value: 0 }, uCA: { value: 0 }, uVignette: { value: 0.5 }, uGrain: { value: 0.02 }, uFlash: { value: 0 }, uLens: { value: 1 },
    tDepth: { value: null }, uDepth: { value: new Vector3(0.05, 2000, 10) }, uTexel: { value: new Vector2(1 / 640, 1 / 400) }, uDof: { value: 0 }, uInk: { value: 0 }, uInkColor: { value: new Color('#22304a') } },
  defines: { SAMPLES: samples },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse, tDepth; uniform float uTime, uSpeed, uCA, uVignette, uGrain, uFlash, uLens, uDof, uInk; uniform vec3 uDepth, uInkColor; uniform vec2 uTexel; varying vec2 vUv;
    float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    // uDepth: the camera's near and far planes and the distance in focus. How far from the eye a
    // depth value lies, and how far out of focus that is: sharp around the focus, softer before and
    // beyond it, the sky never fully.
    float away(float z){ return 2.0 * uDepth.x * uDepth.y / (uDepth.y + uDepth.x - (z * 2.0 - 1.0) * (uDepth.y - uDepth.x)); }
    float soft(vec2 uv){ float a = away(texture2D(tDepth, uv).x); return clamp((abs(a - uDepth.z) - uDepth.z * 0.3) / (uDepth.z * 1.6), 0.0, a > uDepth.y * 0.9 ? 0.6 : 1.0); }
    void main(){
      vec2 d = vUv - 0.5; float r = length(d), ca = (0.0005 * uLens + uCA * 0.008) * r;
      vec4 acc = vec4(0.0);
      int samples = uSpeed < 0.002 ? 1 : SAMPLES;
      for (int i = 0; i < SAMPLES; i++){
        if (i >= samples) break;
        vec2 o = d * uSpeed * (float(i) / float(SAMPLES)) * 0.09;
        vec4 g = texture2D(tDiffuse, vUv - o);
        acc += vec4(texture2D(tDiffuse, vUv - o - d * ca).r, g.g, texture2D(tDiffuse, vUv - o + d * ca).b, g.a);
      }
      vec4 col = acc / float(samples);
      if (uDof > 0.0 || uInk > 0.0 || uLens < 0.5) {
        float zc = texture2D(tDepth, vUv).x, blur = uDof > 0.0 ? soft(vUv) * uDof : 0.0;
        if (blur > 0.01) {
          vec3 sum = col.rgb; float total = 1.0;
          for (int i = 0; i < 10; i++){
            float a = float(i) * 2.39996;
            vec2 o = vec2(cos(a) * uTexel.x / uTexel.y, sin(a)) * sqrt((float(i) + 0.5) / 10.0) * blur * 0.016;
            float w = 0.25 + 0.75 * soft(vUv + o); // what is in focus does not smear into the blur
            sum += texture2D(tDiffuse, vUv + o).rgb * w; total += w;
          }
          col.rgb = sum / total;
        }
        vec2 dx = vec2(uTexel.x, 0.0), dy = vec2(0.0, uTexel.y);
        // A drawn picture is crisp where it is in focus.
        if (uLens < 0.5) col.rgb += clamp(col.rgb - (texture2D(tDiffuse, vUv + dx).rgb + texture2D(tDiffuse, vUv - dx).rgb + texture2D(tDiffuse, vUv + dy).rgb + texture2D(tDiffuse, vUv - dy).rgb) * 0.25, -0.2, 0.2) * 0.4 * (1.0 - clamp(blur * 4.0, 0.0, 1.0));
        if (uInk > 0.0) {
          // The depth buffer is flat across any plane, so its second difference is zero on a
          // surface however it slopes, and jumps where one thing ends against another.
          float zl = texture2D(tDepth, vUv - dx).x, zr = texture2D(tDepth, vUv + dx).x, zu = texture2D(tDepth, vUv + dy).x, zd = texture2D(tDepth, vUv - dy).x;
          float bend = (abs(zl + zr - 2.0 * zc) + abs(zu + zd - 2.0 * zc)) * away(zc) / uDepth.x;
          float line = smoothstep(0.02, 0.06, bend) * (1.0 - smoothstep(50.0, 120.0, away(min(zc, min(min(zl, zr), min(zu, zd))))));
          col.rgb = mix(col.rgb, uInkColor, line * uInk * (1.0 - clamp(blur * 2.0, 0.0, 0.8)));
        }
      }
      col.rgb *= mix(1.0, smoothstep(0.92, 0.2, r * 1.15), uVignette * uLens);
      col.rgb += (h(vUv * 1000.0 + fract(uTime) * 100.0) - 0.5) * uGrain * uLens + uFlash * vec3(1.0, 0.92, 0.85) * 0.35;
      gl_FragColor = vec4(max(col.rgb, 0.0), col.a);
    }`,
});

export function createPost(renderer, scene, camera, content, skip, tier, samples = 0) {
  renderer.toneMapping = ACESFilmicToneMapping;
  // Half-float targets keep the bright parts for bloom; the low tier uses 8-bit ones, half the memory.
  const type = tier.name === 'low' ? UnsignedByteType : HalfFloatType;
  // The scene is drawn into one buffer, which has the depth the look pass reads and, for a drawn
  // picture, smoothed edges. The look pass writes the other, which needs neither.
  const composer = new EffectComposer(renderer, new WebGLRenderTarget(1, 1, { type, depthBuffer: false }));
  composer.renderTarget2.dispose();
  const drawnInto = composer.renderTarget2 = composer.readBuffer = new WebGLRenderTarget(1, 1, { type, samples, depthTexture: new DepthTexture(1, 1) });
  const base = new MirrorRenderPass(scene, camera, content, skip);
  const bloom = new UnrealBloomPass(new Vector2(256, 256), 0.85, 0.42, 0.85);
  const look = new ShaderPass(lookShader(tier.blur));
  // The look pass reads the depth of the picture it is handed.
  const drawLook = look.render.bind(look);
  look.render = (target, writeBuffer, readBuffer, ...rest) => { look.uniforms.tDepth.value = readBuffer.depthTexture; drawLook(target, writeBuffer, readBuffer, ...rest); };
  const output = new OutputPass();
  composer.addPass(base); composer.addPass(bloom); composer.addPass(look); composer.addPass(output);
  return {
    // `lens`: 1 keeps the vignette, grain and fringe of a filmed picture, 0 leaves a clean drawn one.
    set({ mirror, bloomStrength, exposure, lens = 1, dof = 0, ink = 0, inkColor }) { look.uniforms.uLens.value = lens; look.uniforms.uDof.value = dof; look.uniforms.uInk.value = ink; if (inkColor) look.uniforms.uInkColor.value.copy(inkColor); base.mirror = mirror && tier.mirror; bloom.strength = bloomStrength; bloom.enabled = bloomStrength > 0; renderer.toneMappingExposure = exposure; },
    look: look.uniforms,
    dropBloom() { bloom.enabled = false; },
    setSize(width, height, ratio) {
      composer.setPixelRatio(ratio); composer.setSize(width, height);
      look.uniforms.uTexel.value.set(1 / Math.max(1, width * ratio), 1 / Math.max(1, height * ratio));
      // The low tier blurs at a quarter of the resolution: bloom is soft anyway.
      if (tier.bloomScale < 1) bloom.setSize(Math.max(1, Math.round(width * ratio * tier.bloomScale)), Math.max(1, Math.round(height * ratio * tier.bloomScale)));
    },
    // The look and output passes each swap the buffers, so a frame ends as it began. Should that
    // ever not hold, the scene still goes into the buffer made for it.
    render(dt) { if (composer.readBuffer !== drawnInto) composer.swapBuffers(); composer.render(dt); },
    dispose() { composer.dispose(); bloom.dispose(); look.dispose(); output.dispose(); },
  };
}
