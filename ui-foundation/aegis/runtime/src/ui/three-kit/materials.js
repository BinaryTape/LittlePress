// Physically based materials by name. Their detail is computed from the shape's own surface in metres,
// so any geometry can take any of them without texture coordinates.
import { Color, DoubleSide, Matrix4, MeshPhysicalMaterial, MeshStandardMaterial, Vector4 } from 'three';
import { noiseTexture } from './noise.js';

/** What the stage shares with every kit material: its wetness and the picture mirrored in the ground. */
export const surroundings = { wet: { value: 0 }, mirror: { value: null }, mirrorMatrix: { value: new Matrix4() }, mirrorOn: { value: 0 }, time: { value: 0 }, level: { value: 0 } };

// tiles: [broad, fine] metres per repeat; vary/grain: colour change; bump: relief; rough: roughness change.
const KINDS = {
  asphalt: { color: '#4a4c4f', roughness: 0.93, metalness: 0, tiles: [9, 0.9], vary: 0.22, grain: 0.42, bump: 0.011, rough: 0.1, crack: 0.25 },
  concrete: { color: '#8f8f8b', roughness: 0.86, metalness: 0, tiles: [5, 0.8], vary: 0.11, grain: 0.14, bump: 0.0022, rough: 0.12, crack: 0 },
  metal: { color: '#9aa3ad', roughness: 0.34, metalness: 0.74, tiles: [1.6, 0.25], vary: 0.08, grain: 0.05, bump: 0.00003, rough: 0.35, crack: 0 },
  paint: { color: '#c0392b', roughness: 0.38, metalness: 0.25, tiles: [2.5, 0.3], vary: 0.05, grain: 0.02, bump: 0.000004, rough: 0.18, crack: 0, clearcoat: 1 },
  plastic: { color: '#2b2e33', roughness: 0.62, metalness: 0, tiles: [1.2, 0.14], vary: 0.08, grain: 0.05, bump: 0.00009, rough: 0.12, crack: 0 },
  rubber: { color: '#17181a', roughness: 0.88, metalness: 0, tiles: [0.8, 0.16], vary: 0.12, grain: 0.06, bump: 0.00012, rough: 0.1, crack: 0 },
  leather: { color: '#26211e', roughness: 0.58, metalness: 0, tiles: [0.9, 0.16], vary: 0.12, grain: 0.1, bump: 0.00035, rough: 0.2, crack: 0.35 },
  fabric: { color: '#2a3140', roughness: 0.95, metalness: 0, tiles: [0.8, 0.12], vary: 0.16, grain: 0.16, bump: 0.00022, rough: 0.05, crack: 0, sheen: 0.4 },
  wood: { color: '#8a6440', roughness: 0.7, metalness: 0, tiles: [1.8, 0.5], vary: 0.3, grain: 0.18, bump: 0.0006, rough: 0.15, crack: 0, grainStretch: 9 },
  brick: { color: '#8d4b3a', roughness: 0.9, metalness: 0, tiles: [3, 0.7], vary: 0.25, grain: 0.2, bump: 0.004, rough: 0.1, crack: 0, joints: [0.24, 0.08, 0.005, 1], each: 0.5 },
  tiles: { color: '#c9c7c1', roughness: 0.35, metalness: 0, tiles: [5, 0.5], vary: 0.07, grain: 0.03, bump: 0.0008, rough: 0.35, crack: 0, joints: [0.6, 0.6, 0.004, 0], each: 0.1 },
  water: { color: '#0b2a36', roughness: 0.06, metalness: 0, tiles: [14, 1], vary: 0.1, grain: 0, bump: 0, rough: 0, crack: 0 },
  rock: { color: '#6d6a65', roughness: 0.92, metalness: 0, tiles: [4, 1.1], vary: 0.35, grain: 0.3, bump: 0.03, rough: 0.1, crack: 0.3 },
  soil: { color: '#4b3f30', roughness: 0.97, metalness: 0, tiles: [7, 0.8], vary: 0.35, grain: 0.35, bump: 0.02, rough: 0.05, crack: 0, pools: 0.4 },
  grass: { color: '#46552b', roughness: 0.96, metalness: 0, tiles: [11, 0.7], vary: 0.26, grain: 0.5, bump: 0.02, rough: 0.05, crack: 0, pools: 0 },
  sand: { color: '#c2a878', roughness: 0.96, metalness: 0, tiles: [8, 0.6], vary: 0.14, grain: 0.16, bump: 0.01, rough: 0.05, crack: 0 },
  snow: { color: '#e9eef4', roughness: 0.8, metalness: 0, tiles: [10, 0.8], vary: 0.06, grain: 0.05, bump: 0.01, rough: 0.15, crack: 0 },
  polished: { color: '#141a24', roughness: 0.22, metalness: 0.15, tiles: [7, 0.6], vary: 0.12, grain: 0.04, bump: 0.0001, rough: 0.5, crack: 0 },
  matte: { color: '#d9dce1', roughness: 0.9, metalness: 0, tiles: [6, 0.5], vary: 0.03, grain: 0.02, bump: 0.0001, rough: 0.05, crack: 0 },
};

const VERTEX = `
varying vec3 vLpP; varying vec3 vLpN; varying vec3 vLpW; varying vec3 vLpWN;
`;
const PLACE = `
  vec3 lpSize = vec3(length(modelMatrix[0].xyz), length(modelMatrix[1].xyz), length(modelMatrix[2].xyz));
  vec3 lpFrom = vec3(0.0);
  vec4 lpWorld = vec4(transformed, 1.0); vec3 lpWN = objectNormal;
  #ifdef USE_INSTANCING
    lpSize *= vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
    lpFrom = instanceMatrix[3].xyz * 0.73; lpWorld = instanceMatrix * lpWorld; lpWN = mat3(instanceMatrix) * lpWN;
  #endif
  lpWorld = modelMatrix * lpWorld; vLpW = lpWorld.xyz; vLpWN = mat3(modelMatrix) * lpWN;
  #ifdef LP_WORLD
    vLpP = lpWorld.xyz;
  #else
    vLpP = position * lpSize + lpFrom;
  #endif
  vLpN = objectNormal;
`;
const FRAGMENT = `
uniform sampler2D lpNoise; uniform vec4 lpA; uniform vec4 lpB; uniform vec4 lpC; uniform vec4 lpD; uniform float lpTime;
uniform float lpWet; uniform sampler2D lpMirror; uniform mat4 lpMirrorMatrix; uniform float lpMirrorOn; uniform float lpLevel;
varying vec3 vLpP; varying vec3 vLpN; varying vec3 vLpW; varying vec3 vLpWN;
vec4 lpTri(vec3 p){ vec3 w = pow(abs(normalize(vLpN)), vec3(5.0)); w /= w.x + w.y + w.z;
  return texture2D(lpNoise, p.zy) * w.x + texture2D(lpNoise, p.xz) * w.y + texture2D(lpNoise, p.xy) * w.z; }
vec3 lpRelief(vec3 n, vec3 at, float h){ vec3 dx = dFdx(at), dy = dFdy(at); vec3 a = cross(dy, n), b = cross(n, dx); float d = dot(dx, a);
  return normalize(abs(d) * n - sign(d) * (dFdx(h) * a + dFdy(h) * b)); }
`;
const COLOUR = `
  vec3 lpAt = vLpP; lpAt.x /= lpC.y;
  vec4 lpBroad = lpTri(lpAt / lpA.x), lpFine = lpTri(lpAt / lpA.y);
  { // A second, turned copy hides where the first repeats on something wide.
    vec3 lpTurned = vec3(lpAt.x * 0.8 - lpAt.z * 0.6, lpAt.y, lpAt.x * 0.6 + lpAt.z * 0.8) / (lpA.x * 4.7); vec4 lpWide = lpTri(lpTurned); lpBroad = mix(lpBroad, lpWide, 0.55); lpFine.g = mix(0.5, lpFine.g, clamp(1.6 - length(vViewPosition) / (lpA.y * 45.0), 0.0, 1.0)); }
  float lpShade = 1.0 + (lpBroad.r - 0.5) * 2.0 * lpA.z + (lpFine.g - 0.5) * 2.0 * lpA.w;
  float lpCrack = lpB.z * (1.0 - smoothstep(0.02, 0.16, lpFine.b));
  float lpHeight = lpFine.g - lpCrack * 0.8;
  float lpUp = smoothstep(0.75, 0.97, normalize(vLpWN).y);
  float lpPool = 0.0, lpDamp = lpWet * lpC.x;
  diffuseColor.rgb *= max(0.0, lpShade) * (1.0 - lpCrack * 0.55);
  if (lpD.x > 0.0) { // joints between bricks, tiles or slabs
    vec3 lpFace = abs(normalize(vLpN)); vec2 b = (lpFace.y > 0.6 ? vLpP.xz : lpFace.x > 0.5 ? vLpP.zy : vLpP.xy), w = lpD.xy, f = b / w; f.x += step(0.5, lpD.w) * step(1.0, mod(f.y, 2.0)) * 0.5;
    vec2 e = (0.5 - abs(fract(f) - 0.5)) * w; vec2 px = fwidth(b); float soft = max(px.x, px.y), joint = smoothstep(lpD.z, lpD.z + soft + 0.0005, min(e.x, e.y)); joint = mix(joint, 1.0, smoothstep(lpD.z * 3.0, lpD.z * 16.0, soft));
    float each = fract(sin(dot(floor(f), vec2(12.98, 78.23))) * 43758.5);
    diffuseColor.rgb = mix(diffuseColor.rgb * (lpD.w > 0.5 ? 0.8 : 0.45), diffuseColor.rgb * (1.0 + (each - 0.5) * lpC.z), joint); lpHeight += joint * 1.5;
  }
  lpPool = lpB.w * lpDamp * lpUp * smoothstep(0.55, 0.9, lpWet) * smoothstep(0.6, 0.7, lpBroad.a + lpPool + (lpBroad.r - 0.5) * 0.12);
  diffuseColor.rgb *= mix(1.0, 0.52, lpDamp * lpDamp * (0.35 + 0.65 * lpUp)) * mix(1.0, 0.62, lpPool);
`;
const ROUGH = `
  roughnessFactor = clamp(roughnessFactor * (1.0 + (lpBroad.a - 0.5) * 2.0 * lpB.y) + lpCrack * 0.2, 0.03, 1.0);
  roughnessFactor = mix(roughnessFactor, roughnessFactor * mix(0.9, 0.42, step(0.5, lpB.w)), lpDamp * (0.4 + 0.6 * lpUp)); roughnessFactor = mix(roughnessFactor, 0.025, lpPool);
`;
const RELIEF = `
  #ifdef LP_WATER
  { vec2 p = vLpW.xz / lpA.x; float t = lpTime * 0.035; vec2 e = vec2(0.004, 0.0), g = vec2(0.0);
    for (int i = 0; i < 3; i++) { float k = i == 0 ? 1.0 : i == 1 ? 2.7 : 6.3, m = i == 0 ? 0.5 : i == 1 ? 0.32 : 0.18; vec2 q = p * k + vec2(t, -t * 0.7) * (i == 1 ? -1.3 : 1.0); g += m * vec2(texture2D(lpNoise, q + e.xy).r - texture2D(lpNoise, q - e.xy).r, texture2D(lpNoise, q + e.yx).r - texture2D(lpNoise, q - e.yx).r); }
    float calm = 1.0 / (1.0 + length(vViewPosition) / (lpA.x * 9.0)); normal = normalize((viewMatrix * vec4(normalize(vec3(-g.x * 9.0 * calm, 1.0, -g.y * 9.0 * calm)), 0.0)).xyz); }
  #else
  float lpFar = clamp(1.0 - length(vViewPosition) / (lpA.y * 26.0), 0.0, 1.0);
  normal = lpRelief(normal, -vViewPosition, lpHeight * lpB.x * lpFar * (1.0 - lpPool));
  #endif
`;
// The mirrored picture, blurred down the screen the way a rough wet floor smears it.
const MIRROR = `
  #ifdef LP_MIRROR
  if (lpMirrorOn > 0.5 && lpUp > 0.5 && abs(vLpW.y - lpLevel) < 0.12) {
    vec4 m = lpMirrorMatrix * vec4(vLpW, 1.0); vec2 at = m.xy / m.w; vec3 worldN = inverseTransformDirection(normal, viewMatrix);
    float soft = clamp(roughnessFactor * 1.5, 0.0, 1.0); at += worldN.xz * vec2(0.05, 0.09) * LP_RIPPLE;
    vec3 seen = vec3(0.0); float total = 0.0;
    for (int i = -3; i <= 3; i++) { float k = float(i) / 3.0, w = exp(-k * k * 1.5); vec2 shift = vec2(fract(sin(dot(gl_FragCoord.xy + float(i), vec2(12.98, 78.2))) * 43758.5) - 0.5, k) * vec2(0.012, 0.075) * soft;
      seen += min(texture2D(lpMirror, at + shift).rgb, vec3(6.0)) * w; total += w; }
    float facing = clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0), fresnel = lpC.w + (1.0 - lpC.w) * pow(1.0 - facing, 5.0);
    outgoingLight = mix(outgoingLight, seen / total, clamp(fresnel * (1.0 - soft * 0.85) * mix(1.0, max(lpDamp, 0.0), step(0.5, lpC.x)), 0.0, 0.95));
  }
  #endif
`;

const FLAT = ['asphalt', 'concrete', 'tiles', 'polished', 'water', 'metal', 'wood']; // may lie on the ground and show what stands on it
export const SHINY = ['polished', 'water', 'tiles']; // shows it even when dry
function detailed(material, kind, { world = false, dry = false, tint = false } = {}) {
  const k = KINDS[kind], mirror = !dry && FLAT.includes(kind), alone = SHINY.includes(kind);
  const uniforms = {
    lpNoise: { value: noiseTexture() }, lpA: { value: new Vector4(k.tiles[0], k.tiles[1], k.vary, k.grain) }, lpB: { value: new Vector4(k.bump, k.rough, k.crack, k.pools ?? 1) },
    lpC: { value: new Vector4(alone || dry ? 0 : 1, k.grainStretch ?? 1, k.each ?? 0, kind === 'polished' ? 0.1 : 0.03) }, lpD: { value: new Vector4(...(k.joints ?? [0, 0, 0, 0])) }, lpTime: surroundings.time,
    lpWet: surroundings.wet, lpMirror: surroundings.mirror, lpMirrorMatrix: surroundings.mirrorMatrix, lpMirrorOn: surroundings.mirrorOn, lpLevel: surroundings.level,
  };
  material.defines = { ...material.defines, LP_RIPPLE: kind === 'water' ? '3.0' : '1.0', ...(world ? { LP_WORLD: 1 } : {}), ...(mirror ? { LP_MIRROR: 1 } : {}), ...(kind === 'water' ? { LP_WATER: 1 } : {}) };
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>${VERTEX}`).replace('#include <begin_vertex>', `#include <begin_vertex>${PLACE}`);
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>${FRAGMENT}`).replace('#include <color_fragment>', `#include <color_fragment>${COLOUR}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>${ROUGH}`).replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>${RELIEF}`)
      .replace('#include <opaque_fragment>', `${MIRROR}#include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => 'lp-kit-detail';
  Object.assign(material.userData, { mirror, shiny: alone, tint, detail: { A: uniforms.lpA.value, B: uniforms.lpB.value, C: uniforms.lpC.value, D: uniforms.lpD.value } });
  return material;
}

/** Glass only darkens what is behind it a little and shows reflections, more of them at a slant; it has no colour of its own. */
function clear(made) {
  made.onBeforeCompile = shader => { shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `{ float held = diffuseColor.a * 0.55, slant = pow(1.0 - clamp(abs(dot(normal, normalize(vViewPosition))), 0.0, 1.0), 4.0); vec3 shine = totalSpecular * (0.8 + slant); float a = clamp(held + max(shine.r, max(shine.g, shine.b)), 0.02, 0.96);
    outgoingLight = (totalDiffuse * held * 0.5 + shine) / a; diffuseColor.a = a; }\n#include <opaque_fragment>`); };
  made.customProgramCacheKey = () => 'lp-kit-glass'; return made;
}
/**
 * `material('metal', { color, roughness, metalness, map, emissive, emissiveIntensity, opacity, cut, tint, dry })`; an
 * unknown name gives plastic. `cut` drops the transparent parts of `map`, for leaves or fences; `dry` keeps rain off.
 */
export function material(kind = 'plastic', { color, roughness, metalness, emissive, emissiveIntensity, emissiveMap, opacity = 1, side, map, cut = false, world, dry, tint } = {}) {
  if (kind === 'glass') return clear(new MeshPhysicalMaterial({ color: color ?? '#dfeaf2', roughness: roughness ?? 0.04, metalness: 0, transparent: true, opacity: opacity < 1 ? opacity : 0.22, side: side ?? DoubleSide, depthWrite: false }));
  if (kind === 'glow') { const c = new Color(color ?? '#38e1ff'), made = new MeshStandardMaterial({ color: '#000000', emissive: map ? '#ffffff' : c, emissiveMap: map ?? null, emissiveIntensity: emissiveIntensity ?? (map ? 1.2 : 3), roughness: 0.6, transparent: opacity < 1, opacity, ...(side !== undefined ? { side } : {}) }); made.userData.tint = tint; return made; }
  const name = Object.hasOwn(KINDS, kind) ? kind : 'plastic', k = KINDS[name];
  // A picture brings its own colours; the material's colour would darken them.
  const options = { color: color ?? (map ? '#ffffff' : k.color), roughness: roughness ?? k.roughness, metalness: metalness ?? k.metalness, transparent: opacity < 1, opacity, ...(emissive || emissiveMap ? { emissive: emissive ?? '#ffffff', emissiveIntensity: emissiveIntensity ?? 1, emissiveMap: emissiveMap ?? null } : {}), ...(side !== undefined ? { side } : cut ? { side: DoubleSide } : {}), ...(map ? { map } : {}), ...(cut ? { alphaTest: 0.4 } : {}) };
  const made = k.clearcoat || k.sheen ? new MeshPhysicalMaterial({ ...options, clearcoat: k.clearcoat ?? 0, clearcoatRoughness: 0.08, sheen: k.sheen ?? 0, sheenRoughness: 0.7 }) : new MeshStandardMaterial(options);
  return detailed(made, name, { world, dry, tint });
}
export const MATERIALS = [...Object.keys(KINDS), 'glass', 'glow'];
