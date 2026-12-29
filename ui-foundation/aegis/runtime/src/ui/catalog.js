// Single owner of what a program may ask the fixed display to create. The display
// validator, the service-side trial run and the authoring guide all read this file.

export const UI_LIMITS = Object.freeze({
  heap_bytes: 64 * 1024 * 1024,
  stack_bytes: 512 * 1024,
  // Wall-clock budgets for one step inside the Worker. The page stays responsive while a
  // step runs, so these are sized for slow phones and busy machines, not for frame rate.
  // A pause longer than `stall_ms` between two checks counts as the device's, not the program's,
  // up to `stalls_ms` in one step: as long as the page waits for a Worker's answer.
  initialization_ms: 3000,
  turn_ms: 500,
  stall_ms: 50,
  stalls_ms: 2000,
  promise_jobs: 4096,
  flush_rounds: 8,
  turn_bytes: 512 * 1024,
  ops_per_turn: 20000,
  nodes: 4000,
  depth: 64,
  // Nodes visited in one turn while inserted subtrees are checked and re-levelled. Building
  // the largest allowed tree bottom-up takes nodes × depth visits; the page's own thread does
  // this work, so a program that re-inserts a large subtree over and over stops here.
  tree_steps: 400000,
  // `data-*` and `aria-*` attributes, and `--custom` properties, one element may carry.
  // Every other attribute and style name comes from a fixed list.
  free_names: 32,
  // Characters of attribute, style and text values the page holds for the program at once.
  content_chars: 8 * 1024 * 1024,
  text_bytes: 4096,
  attribute_bytes: 4096,
  path_bytes: 65536,
  canvases: 16,
  canvas_commands: 20000,
  canvas_pixels: 4000000,
  canvas_side: 4096,
  gradients: 256,
  listeners: 2000,
  timers: 256,
  timer_turns: 64,
  requests_per_turn: 32,
  report_bytes: 2048,
  reports_per_10s: 20,
  scenes: 4,
  scene_nodes: 1500,
  // A scene draws its first 500 objects (depth first, through groups); the checker notes the rest.
  scene_objects: 500,
  scene_line_points: 4096,
  scene_surface_side: 128,
  // Vertices of everything the program's scenes describe, and of what one turn builds or
  // rebuilds. A 128 × 128 surface is 16384; see `sceneVertices`.
  scene_vertices: 300000,
  scene_turn_vertices: 100000,
  // Room for a 128 × 128 surface or a 4096-point line written with four decimals.
  scene_list_bytes: 196608,
  scene_pixel_ratio: 2,
  // Particles have budgets of their own (2.2.0): points of every `lp-points3d`, birds of every
  // `lp-flock3d`. The display draws fewer on slower devices (see scene/tier.js).
  scene_points: 131072,
  scene_birds: 4096,
  // GPU-instanced meshes per `lp-instanced-mesh` node (1 WebGL2 draw call).
  scene_instances: 2048,
  // `<ThreeScene>`: scenes in one program, the text of a `draw` function, its `values` and one event.
  stages: 2,
  stage_source_bytes: 196608,
  stage_values_bytes: 65536,
  stage_event_bytes: 8192,
  // Pixels a scene draws at most; it goes lower by itself where the device is slow.
  stage_pixels: 5000000,
});

export const HTML_NS = 'http://www.w3.org/1999/xhtml';
export const SVG_NS = 'http://www.w3.org/2000/svg';

export const HTML_TAGS = Object.freeze([
  'div', 'span', 'p', 'h1', 'h2', 'h3', 'h4', 'strong', 'em', 'b', 'i', 'small', 'code', 'pre',
  'label', 'button', 'input', 'textarea', 'select', 'option', 'progress', 'ul', 'ol', 'li',
  'table', 'thead', 'tbody', 'tr', 'th', 'td', 'br', 'hr', 'section', 'header', 'footer', 'main',
  'article', 'canvas',
]);
export const SVG_TAGS = Object.freeze([
  'svg', 'g', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path', 'text', 'tspan',
  'defs', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'title', 'mask', 'marker', 'pattern',
  // Filter primitives that only compute from what is already drawn. `feImage` loads a
  // resource and is deliberately absent.
  'filter', 'feGaussianBlur', 'feOffset', 'feMerge', 'feMergeNode', 'feFlood', 'feComposite',
  'feColorMatrix', 'feDropShadow', 'feBlend',
]);
// Tags a model writes from habit that the display never creates. They become an inert
// container so the rest of the program still runs, and are reported as unsupported.
export const INERT_TAGS = Object.freeze({
  a: 'span', img: 'span', form: 'div', nav: 'div', aside: 'div', figure: 'div', figcaption: 'div',
  fieldset: 'div', legend: 'div', details: 'div', summary: 'div', video: 'div', audio: 'div',
  iframe: 'div', dialog: 'div', image: 'g', use: 'g', foreignObject: 'g', style: 'span', script: 'span',
});
// Tags whose text is code or page metadata, never something to read. A page does not show
// what is inside them, so their inert replacement is hidden and stays hidden: a program that
// writes `<style>{css}</style>` from habit must not get its CSS printed on screen.
export const SILENT_TAGS = new Set(['style', 'script', 'template', 'noscript', 'head', 'meta', 'link', 'base']);

const GLOBAL_ATTRIBUTES = [
  'id', 'class', 'title', 'role', 'tabindex', 'hidden', 'dir', 'lang', 'draggable',
];
const HTML_ATTRIBUTES = [
  ...GLOBAL_ATTRIBUTES, 'for', 'type', 'value', 'checked', 'disabled', 'readonly', 'placeholder',
  'min', 'max', 'step', 'name', 'selected', 'rows', 'cols', 'colspan', 'rowspan', 'width',
  'height', 'maxlength', 'minlength', 'required', 'autocomplete', 'inputmode', 'multiple', 'size',
  'low', 'high', 'optimum', 'label',
];
const SVG_ATTRIBUTES = [
  ...GLOBAL_ATTRIBUTES, 'viewBox', 'preserveAspectRatio', 'width', 'height', 'x', 'y', 'x1', 'y1',
  'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'd', 'points', 'dx', 'dy', 'rotate', 'transform',
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity',
  'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset',
  'stroke-miterlimit', 'opacity', 'clip-path', 'clip-rule', 'font-size', 'font-family',
  'font-weight', 'font-style', 'text-anchor', 'dominant-baseline', 'alignment-baseline',
  'letter-spacing', 'text-decoration', 'textLength', 'lengthAdjust', 'pathLength',
  'gradientUnits', 'gradientTransform', 'spreadMethod', 'fx', 'fy', 'offset', 'stop-color',
  'stop-opacity', 'clipPathUnits', 'vector-effect', 'paint-order', 'visibility', 'display',
  'pointer-events', 'cursor', 'shape-rendering', 'xmlns', 'type', 'mask', 'maskUnits',
  'maskContentUnits', 'marker-start', 'marker-mid', 'marker-end', 'markerWidth', 'markerHeight',
  'markerUnits', 'refX', 'refY', 'orient', 'patternUnits', 'patternContentUnits',
  'patternTransform', 'filter', 'filterUnits', 'primitiveUnits', 'stdDeviation', 'in', 'in2',
  'result', 'flood-color', 'flood-opacity', 'operator', 'mode', 'values', 'k1', 'k2', 'k3', 'k4',
  'color-interpolation-filters',
];
// 3D scenes. A program describes nodes; the display's scene module draws them with a pinned
// three.js. Value kinds: `n` number, `v2`/`v3` numbers separated by spaces, `nums` a list
// of numbers, `color`, `bool`, `text`, or a list of allowed words.
const EASINGS = ['linear', 'ease', 'ease-in', 'ease-out', 'spring'];
// `transition` (seconds) makes the display animate placement changes itself (2.2.0).
const SCENE_NODE = { position: 'v3', rotation: 'v3', scale: 'v3', hidden: 'bool', name: 'text', transition: 'n', easing: EASINGS };
export const SCENE_NODES = Object.freeze({
  'lp-scene3d': {
    height: 'n', background: 'color', 'camera-position': 'v3', 'camera-target': 'v3', fov: 'n', orbit: 'bool', 'auto-rotate': 'n', label: 'text',
    // 2.2.0 cinematic scene: sky, bloom and impacts, all drawn by the fixed display.
    'sky-top': 'color', 'sky-horizon': 'color', sun: 'n', 'sun-direction': 'v3', stars: 'n', clouds: 'n', mirror: 'bool', bloom: 'n', exposure: 'n',
    quality: ['auto', 'low', 'medium', 'high'], pulse: 'n', 'camera-transition': 'n', 'camera-follow': 'text',
    // Distance haze: meshes, lines and surfaces fade to `fog-color` between `fog-near` and `fog-far`.
    'fog-color': 'color', 'fog-near': 'n', 'fog-far': 'n',
    // `neutral` shows colours as written, with no vignette, grain or fringe (for flat, drawn looks);
    // `filmic` is the cinematic default.
    tone: ['filmic', 'neutral'],
    // Cast shadows from the first directional light; a depth of field that keeps the camera's
    // target sharp; ink lines where one thing ends against another; procedural PMREM reflections and
    // `edges`, lines along the hard edges of every shape; `collide: 'off'` lets moving shapes pass
    // through still ones (2.3.0).
    shadows: 'bool', dof: 'n', ink: 'n', 'ink-color': 'color',
    reflections: ['none', 'studio', 'cyber'], edges: 'n', collide: ['on', 'off'],
  },
  'lp-group3d': { ...SCENE_NODE },
  'lp-mesh': { ...SCENE_NODE, geometry: ['box', 'sphere', 'cylinder', 'cone', 'torus', 'plane', 'circle', 'ring', 'tetrahedron', 'octahedron', 'icosahedron', 'grid'], args: 'nums', color: 'color', opacity: 'n', wireframe: 'bool', material: ['standard', 'basic', 'flat', 'toon'], metalness: 'n', roughness: 'n', emissive: 'color', 'emissive-intensity': 'n', 'double-sided': 'bool', outline: 'n', 'outline-color': 'color', brush: 'n', 'brush-size': 'n' },
  // 2.3.0: GPU-instanced meshes.
  'lp-instanced-mesh': {
    ...SCENE_NODE,
    geometry: ['box', 'sphere', 'cylinder', 'cone', 'octahedron', 'icosahedron'],
    args: 'nums',
    // Flat stride-9 numeric list: [x, y, z, sx, sy, sz, r, g, b, ...]
    instances: 'nums',
    color: 'color', opacity: 'n', wireframe: 'bool',
    material: ['standard', 'basic', 'flat', 'toon'],
    metalness: 'n', roughness: 'n', emissive: 'color', 'emissive-intensity': 'n', 'double-sided': 'bool',
  },
  'lp-light': { kind: ['ambient', 'directional', 'point', 'hemisphere'], color: 'color', 'ground-color': 'color', intensity: 'n', position: 'v3' },
  'lp-line3d': { ...SCENE_NODE, points: 'nums', color: 'color', opacity: 'n', dashed: 'bool', closed: 'bool', arrow: 'bool' },
  'lp-label3d': { ...SCENE_NODE, text: 'text', color: 'color', size: 'n', background: 'color' },
  'lp-surface3d': { ...SCENE_NODE, rows: 'n', cols: 'n', values: 'nums', 'x-range': 'v2', 'z-range': 'v2', 'color-low': 'color', 'color-high': 'color', wireframe: 'bool', opacity: 'n', material: ['standard', 'basic', 'flat', 'toon'], brush: 'n', 'brush-size': 'n' },
  // 2.2.0: a field of points that morphs on the GPU whenever its layout or values change.
  'lp-points3d': {
    ...SCENE_NODE, count: 'n', layout: ['point', 'plane', 'sphere', 'spiral', 'box', 'arcade', 'bars', 'scatter'], extent: 'v3', rows: 'n', cols: 'n',
    values: 'nums', positions: 'nums', colors: 'colors', 'point-size': 'n', motion: ['none', 'wave', 'glimmer', 'rise', 'spin'], 'motion-speed': 'n',
    wind: 'n', gravity: 'n', seed: 'n', opacity: 'n', interactive: 'bool',
  },
  'lp-ocean3d': { ...SCENE_NODE, wind: 'n', color: 'color', opacity: 'n', drawn: 'bool' },
  'lp-flock3d': { ...SCENE_NODE, count: 'n', colors: 'colors', from: 'v3', center: 'v3', spread: 'v3', state: ['shards', 'fly', 'dive'], 'dive-to': 'v3', 'bird-size': 'n', glow: 'n' },
  'lp-shaft3d': { from: 'v3', to: 'v3', radius: 'v2', color: 'color', intensity: 'n', hidden: 'bool', name: 'text' },
});
/** Scene nodes the display keeps and updates in place, so a change animates instead of rebuilding. */
export const SCENE_LIVE = new Set(['lp-points3d', 'lp-ocean3d', 'lp-flock3d']);
/** Attributes that only move or label a scene node: changing one does not rebuild its geometry. */
export const SCENE_PLACEMENT = new Set(['position', 'rotation', 'scale', 'hidden', 'name', 'text', 'size', 'background', 'transition', 'easing']);
const whole = (value, low, high, fallback) => Math.min(high, Math.max(low, Math.round(Number.isFinite(value) ? value : fallback)));
/**
 * How many vertices the scene module builds for one scene node. `shape` holds what decides
 * it: `geometry` and `args` (numbers) of a mesh, `points` (how many numbers) and `arrow` of a
 * line, `rows` and `cols` of a surface. The operation check and the scene module both count
 * with this function, so what is charged is what is built.
 */
export function sceneVertices(tag, shape, limits = UI_LIMITS) {
  if (tag === 'lp-surface3d') return whole(Number(shape.rows), 2, limits.scene_surface_side, 2) * whole(Number(shape.cols), 2, limits.scene_surface_side, 2);
  if (tag === 'lp-line3d') return Math.min(Math.floor((shape.points ?? 0) / 3), limits.scene_line_points) + (shape.arrow ? 64 : 0);
  if (tag === 'lp-instanced-mesh') {
    const base = sceneVertices('lp-mesh', { geometry: shape.geometry, args: shape.args }, limits);
    // The GPU draws the whole geometry once per instance, so every copy is charged in full.
    const count = Math.min(Math.floor((shape.instances ?? 0) / 9), limits.scene_instances);
    return base * count;
  }
  if (tag !== 'lp-mesh') return 0; // points, birds and the ocean have budgets of their own
  const a = shape.args ?? [], round = (index, low, high, fallback) => whole(a[index], low, high, fallback);
  switch (shape.geometry ?? 'box') {
    case 'sphere': return (round(1, 3, 64, 32) + 1) * (round(2, 2, 48, 16) + 1);
    case 'cylinder': return 6 * round(3, 3, 64, 32) + 4;
    case 'cone': return 6 * round(2, 3, 64, 32) + 4;
    case 'torus': return (round(2, 3, 32, 16) + 1) * (round(3, 3, 128, 48) + 1);
    case 'plane': return 4;
    case 'circle': return round(1, 3, 64, 32) + 2;
    case 'ring': return 2 * (round(2, 3, 64, 32) + 1);
    case 'tetrahedron': return 12;
    case 'icosahedron': return 60 * (round(1, 0, 3, 0) + 1) ** 2;
    case 'grid': return 4 * (round(1, 1, 100, 10) + 1);
    default: return 24;
  }
}
/** Points and birds one node asks for, each held to its own program-wide budget. */
export function sceneParticles(tag, shape, limits = UI_LIMITS) {
  if (tag === 'lp-points3d') return { points: whole(Number(shape.count ?? 20000), 1, limits.scene_points, 20000), birds: 0 };
  if (tag === 'lp-flock3d') return { points: 0, birds: whole(Number(shape.count ?? 1500), 1, limits.scene_birds, 1500) };
  return { points: 0, birds: 0 };
}
export const SCENE_EVENTS = new Set(['click', 'dblclick', 'pointerdown', 'pointermove', 'pointerup', 'pointerenter', 'pointerleave', 'mousedown', 'mousemove', 'mouseup', 'mouseenter', 'mouseleave']);
/** The on-demand module that draws scenes; listed in the runtime manifest. */
export const SCENE_MODULE = 'scene3d.js';
/** `<ThreeScene>` (2.3.0): the program's own three.js function, in a Worker of its own, where the Host allows it. */
export const STAGE_TAG = 'lp-three-scene';
/** The on-demand module that Worker starts with: three.js and the kit. */
export const STAGE_MODULE = 'three-stage.js';
/** The only event the scene's element has: what the function passed to `send`. */
export const STAGE_EVENT = 'scenemessage';
export const STAGE_ATTRIBUTE_SET = new Set(['source', 'values', 'label', 'class', 'id', 'hidden']);
/** Controlled custom element for Host-authorized raster images (2.1.0+). */
export const HOST_IMAGE_TAG = 'lp-image';
export const HOST_IMAGE_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const HOST_IMAGE_FITS = Object.freeze(['contain', 'cover', 'fill', 'none', 'scale-down']);
export const HOST_IMAGE_FIT_SET = new Set(HOST_IMAGE_FITS);
export const HOST_IMAGE_ATTRIBUTE_SET = new Set(['image-key', 'alt', 'fit', 'class', 'id', 'title', 'role', 'tabindex', 'hidden']);
/** Controlled custom element for Host-mediated PNG export of a <canvas> (2.1.0+). */
export const CANVAS_EXPORT_TAG = 'lp-canvas-export';
export const CANVAS_EXPORT_VARIANTS = Object.freeze(['primary', 'secondary', 'ghost']);
export const CANVAS_EXPORT_VARIANT_SET = new Set(CANVAS_EXPORT_VARIANTS);
export const CANVAS_EXPORT_ATTRIBUTE_SET = new Set(['target', 'filename', 'label', 'variant', 'disabled', 'class', 'id', 'title', 'hidden']);
export const CANVAS_EXPORT_MAX_NODES = 16;
export const HTML_ATTRIBUTE_SET = new Set(HTML_ATTRIBUTES);
export const SVG_ATTRIBUTE_SET = new Set(SVG_ATTRIBUTES);
export const LONG_ATTRIBUTES = new Set(['d', 'points']);
export const INPUT_TYPES = new Set(['text', 'number', 'range', 'checkbox', 'radio', 'color', 'date', 'time', 'search']);
export const BUTTON_TYPES = new Set(['button']);

// CSS the program may set through `style`. Values never contain an address: see `safeCss`.
export const STYLE_PROPERTIES = new Set([
  'display', 'flex', 'flex-direction', 'flex-wrap', 'flex-flow', 'flex-grow', 'flex-shrink',
  'flex-basis', 'justify-content', 'justify-items', 'justify-self', 'align-items', 'align-content',
  'align-self', 'place-items', 'place-content', 'place-self', 'gap', 'row-gap', 'column-gap',
  'order', 'grid', 'grid-template', 'grid-template-columns', 'grid-template-rows',
  'grid-template-areas', 'grid-auto-flow', 'grid-auto-columns', 'grid-auto-rows', 'grid-column',
  'grid-row', 'grid-area', 'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height',
  'aspect-ratio', 'box-sizing', 'margin', 'margin-top', 'margin-right', 'margin-bottom',
  'margin-left', 'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'position', 'top', 'right', 'bottom', 'left', 'inset', 'z-index', 'overflow', 'overflow-x',
  'overflow-y', 'color', 'background', 'background-color', 'background-image', 'background-size',
  'background-position', 'background-repeat', 'border', 'border-top', 'border-right',
  'border-bottom', 'border-left', 'border-width', 'border-style', 'border-color', 'border-radius',
  'border-top-left-radius', 'border-top-right-radius', 'border-bottom-left-radius',
  'border-bottom-right-radius', 'border-collapse', 'border-spacing', 'outline', 'outline-offset',
  'box-shadow', 'opacity', 'visibility', 'font', 'font-size', 'font-weight', 'font-style',
  'font-family', 'font-variant-numeric', 'line-height', 'letter-spacing', 'text-align',
  'text-decoration', 'text-transform', 'text-overflow', 'text-shadow', 'white-space',
  'word-break', 'overflow-wrap', 'vertical-align', 'list-style', 'list-style-type', 'cursor',
  'pointer-events', 'user-select', 'touch-action', 'transform', 'transform-origin', 'transition',
  'transition-property', 'transition-duration', 'transition-timing-function', 'transition-delay',
  'filter', 'backdrop-filter', 'mix-blend-mode', 'object-fit', 'accent-color', 'fill', 'stroke',
  'stroke-width', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-linecap', 'stroke-linejoin',
  'will-change', 'table-layout', 'caret-color', 'resize', 'scroll-behavior', 'isolation',
  'fill-opacity', 'stroke-opacity', 'stroke-miterlimit', 'paint-order', 'text-anchor',
  'dominant-baseline', 'vector-effect', 'transform-box',
]);

export const EVENTS = new Set([
  'click', 'dblclick', 'input', 'change', 'pointerdown', 'pointermove', 'pointerup',
  'pointercancel', 'pointerenter', 'pointerleave', 'mousedown', 'mousemove', 'mouseup',
  'mouseenter', 'mouseleave', 'touchstart', 'touchmove', 'touchend', 'touchcancel', 'keydown',
  'keyup', 'focus', 'blur', 'wheel',
]);
// Events a program may listen for on `window` or `document`.
export const GLOBAL_EVENTS = new Set([
  'keydown', 'keyup', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'mousedown',
  'mousemove', 'mouseup', 'touchstart', 'touchmove', 'touchend', 'touchcancel', 'resize', 'blur',
  'focus', 'click', 'wheel',
]);

export const CANVAS_METHODS = new Set([
  'save', 'restore', 'scale', 'rotate', 'translate', 'transform', 'setTransform',
  'resetTransform', 'clearRect', 'fillRect', 'strokeRect', 'beginPath', 'closePath', 'moveTo',
  'lineTo', 'bezierCurveTo', 'quadraticCurveTo', 'arc', 'arcTo', 'ellipse', 'rect', 'roundRect',
  'fill', 'stroke', 'clip', 'fillText', 'strokeText', 'setLineDash', 'reset',
]);
export const CANVAS_PROPERTIES = new Set([
  'fillStyle', 'strokeStyle', 'lineWidth', 'lineCap', 'lineJoin', 'miterLimit', 'lineDashOffset',
  'font', 'textAlign', 'textBaseline', 'direction', 'globalAlpha', 'globalCompositeOperation',
  'shadowBlur', 'shadowColor', 'shadowOffsetX', 'shadowOffsetY', 'filter',
  'imageSmoothingEnabled', 'letterSpacing',
]);

/** A CSS or canvas value is refused when it could name a resource or leave its declaration. */
export function safeCss(value) {
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'string' || value.length > 1024) return false;
  // `url(`, `image-set(`, `@import`, escapes and declaration terminators never reach the page.
  return !/url\s*\(|image-set|image\s*\(|element\s*\(|expression|@|\\|\/\*|[;{}<>]|javascript:/i.test(value);
}
