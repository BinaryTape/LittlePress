// Cinematic passes for a scene that asks for them: reflections under y = 0, bloom, then one look
// pass (speed blur, chromatic fringe, vignette, grain, impact flash) before tone mapping.
import { ACESFilmicToneMapping, HalfFloatType, UnsignedByteType, Vector2, WebGLRenderTarget } from 'three';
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
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uSpeed: { value: 0 }, uCA: { value: 0 }, uVignette: { value: 0.5 }, uGrain: { value: 0.02 }, uFlash: { value: 0 } },
  defines: { SAMPLES: samples },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uTime, uSpeed, uCA, uVignette, uGrain, uFlash; varying vec2 vUv;
    float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main(){
      vec2 d = vUv - 0.5; float r = length(d), ca = (0.0015 + uCA * 0.01) * r;
      vec4 acc = vec4(0.0);
      int samples = uSpeed < 0.002 ? 1 : SAMPLES;
      for (int i = 0; i < SAMPLES; i++){
        if (i >= samples) break;
        vec2 o = d * uSpeed * (float(i) / float(SAMPLES)) * 0.09;
        vec4 g = texture2D(tDiffuse, vUv - o);
        acc += vec4(texture2D(tDiffuse, vUv - o - d * ca).r, g.g, texture2D(tDiffuse, vUv - o + d * ca).b, g.a);
      }
      vec4 col = acc / float(samples);
      col.rgb *= mix(1.0, smoothstep(0.92, 0.2, r * 1.15), uVignette);
      col.rgb += (h(vUv * 1000.0 + fract(uTime) * 100.0) - 0.5) * uGrain + uFlash * vec3(1.0, 0.92, 0.85) * 0.35;
      gl_FragColor = vec4(max(col.rgb, 0.0), col.a);
    }`,
});

export function createPost(renderer, scene, camera, content, skip, tier) {
  renderer.toneMapping = ACESFilmicToneMapping;
  // Half-float targets keep the bright parts for bloom; the low tier uses 8-bit ones, half the memory.
  const composer = new EffectComposer(renderer, new WebGLRenderTarget(1, 1, { type: tier.name === 'low' ? UnsignedByteType : HalfFloatType }));
  const base = new MirrorRenderPass(scene, camera, content, skip);
  const bloom = new UnrealBloomPass(new Vector2(256, 256), 0.85, 0.5, 0.6);
  const look = new ShaderPass(lookShader(tier.blur));
  composer.addPass(base); composer.addPass(bloom); composer.addPass(look); composer.addPass(new OutputPass());
  return {
    set({ mirror, bloomStrength, exposure }) { base.mirror = mirror && tier.mirror; bloom.strength = bloomStrength; bloom.enabled = bloomStrength > 0; renderer.toneMappingExposure = exposure; },
    look: look.uniforms,
    dropBloom() { bloom.enabled = false; },
    setSize(width, height, ratio) {
      composer.setPixelRatio(ratio); composer.setSize(width, height);
      // The low tier blurs at a quarter of the resolution: bloom is soft anyway.
      if (tier.bloomScale < 1) bloom.setSize(Math.max(1, Math.round(width * ratio * tier.bloomScale)), Math.max(1, Math.round(height * ratio * tier.bloomScale)));
    },
    render(dt) { composer.render(dt); },
    dispose() { composer.dispose(); bloom.dispose(); },
  };
}
