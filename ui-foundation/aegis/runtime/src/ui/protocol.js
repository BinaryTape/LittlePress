// Checks every operation a program produced before anything touches the page. This is the
// boundary: code inside QuickJS, including the fixed in-realm code, is never trusted here.
// The module has no page dependency, so the service-side trial run uses the same checks.
import {
  UI_LIMITS, HTML_TAGS, SVG_TAGS, INERT_TAGS, SILENT_TAGS, HTML_ATTRIBUTE_SET, SVG_ATTRIBUTE_SET,
  LONG_ATTRIBUTES, INPUT_TYPES, STYLE_PROPERTIES, EVENTS, GLOBAL_EVENTS, CANVAS_METHODS,
  CANVAS_PROPERTIES, SCENE_NODES, SCENE_EVENTS, SCENE_PLACEMENT, sceneVertices, sceneParticles, safeCss,
  HOST_IMAGE_TAG, HOST_IMAGE_KEY, HOST_IMAGE_FIT_SET, HOST_IMAGE_ATTRIBUTE_SET,
  CANVAS_EXPORT_TAG, CANVAS_EXPORT_VARIANT_SET, CANVAS_EXPORT_ATTRIBUTE_SET, CANVAS_EXPORT_MAX_NODES,
  STAGE_TAG, STAGE_EVENT, STAGE_ATTRIBUTE_SET,
} from './catalog.js';

export class ProtocolError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const bad = code => { throw new ProtocolError(code); };
const htmlTags = new Set(HTML_TAGS), svgTags = new Set(SVG_TAGS);
const isId = value => Number.isSafeInteger(value) && value > 0 && value < 2 ** 31;
const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const DATA_ATTRIBUTE = /^(?:aria|data)-[a-z0-9-]{1,40}$/;
const LOCAL_REFERENCE = /^url\(\s*['"]?#([A-Za-z][A-Za-z0-9_-]{0,63})['"]?\s*\)$/;
const BOOLEAN_ATTRIBUTES = new Set(['hidden', 'disabled', 'checked', 'selected', 'readonly', 'required', 'multiple']);
const UNITLESS = new Set(['opacity', 'z-index', 'flex', 'flex-grow', 'flex-shrink', 'order', 'line-height', 'font-weight', 'aspect-ratio', 'grid-row', 'grid-column', 'grid-area', 'stroke-dashoffset', 'stroke-dasharray']);
const POSITIONS = new Set(['static', 'relative', 'absolute']);
const FILL_RULES = new Set(['nonzero', 'evenodd']);
const GRADIENT_ARGUMENTS = { linear: 4, radial: 6, conic: 3 };
const finite = value => typeof value === 'number' && Number.isFinite(value);
const NUMBER_LIST = /^-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?(?: -?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)*$/i;

const HEX_COLOUR = /^#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?$/;
/** Returns the checked text of a scene attribute, or undefined when the value is not allowed. */
function sceneValue(kind, value, limits) {
  if (Array.isArray(kind)) return kind.includes(value) ? value : undefined;
  if (kind === 'bool') return value === true || value === '' || value === 'true' ? '' : null;
  if (kind === 'n') { const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value; return finite(number) ? String(number) : undefined; }
  if (kind === 'text') return typeof value === 'string' || finite(value) ? String(value).slice(0, 200) : undefined;
  if (kind === 'color') return typeof value === 'string' && value.length <= 64 && safeCss(value) ? value : undefined;
  // A palette: one to eight hex colours separated by spaces.
  if (kind === 'colors') { const list = typeof value === 'string' ? value.trim().split(/\s+/) : []; return list.length >= 1 && list.length <= 8 && list.every(item => HEX_COLOUR.test(item)) ? list.join(' ') : undefined; }
  if (typeof value === 'number') value = String(value);
  if (typeof value !== 'string') return undefined;
  const text = value.trim().replace(/[\s,]+/g, ' ');
  if (text.length > (kind === 'nums' ? limits.scene_list_bytes : 256) || !NUMBER_LIST.test(text)) return undefined;
  const count = text.split(' ').length;
  if (kind === 'v3') return count === 3 ? text : count === 1 ? `${text} ${text} ${text}` : undefined;
  if (kind === 'v2') return count === 2 ? text : undefined;
  return text;
}
const bytes = text => { let total = 0; for (let index = 0; index < text.length; index++) { const code = text.charCodeAt(index); total += code < 0x80 ? 1 : code < 0x800 ? 2 : 3; } return total; };

function checkCommand(command) {
  if (!Array.isArray(command) || typeof command[0] !== 'string' || command.length > 12) bad('invalid_canvas_command');
  const [name, ...args] = command;
  if (name === '=') {
    const [property, value] = args;
    if (!CANVAS_PROPERTIES.has(property)) return null;
    if (value !== null && typeof value === 'object') return isId(value.g) ? ['=', property, { g: value.g }] : null;
    if (typeof value === 'boolean' || finite(value)) return ['=', property, value];
    return typeof value === 'string' && value.length <= 256 && safeCss(value) ? ['=', property, value] : null;
  }
  if (name === 'G') {
    const [id, kind, ...numbers] = args;
    if (!isId(id) || GRADIENT_ARGUMENTS[kind] !== numbers.length || !numbers.every(finite)) return null;
    return command;
  }
  if (name === 'S') return isId(args[0]) && finite(args[1]) && args[1] >= 0 && args[1] <= 1 && typeof args[2] === 'string' && args[2].length <= 128 && safeCss(args[2]) ? command : null;
  if (name === 'D') return typeof args[0] === 'string' && args[0].length <= UI_LIMITS.path_bytes ? command : null;
  if (!CANVAS_METHODS.has(name)) return null;
  if (name === 'fillText' || name === 'strokeText') {
    if (!finite(args[1]) || !finite(args[2]) || (args[3] !== undefined && !finite(args[3]))) return null;
    return [name, String(args[0]).slice(0, UI_LIMITS.text_bytes), args[1], args[2], ...(args[3] === undefined ? [] : [args[3]])];
  }
  if (name === 'fill' || name === 'clip') return args.length === 0 ? [name] : FILL_RULES.has(args[0]) ? [name, args[0]] : [name];
  if (name === 'setLineDash') return Array.isArray(args[0]) && args[0].length <= 32 && args[0].every(finite) ? [name, args[0]] : [name, []];
  if (name === 'roundRect') {
    const radii = args[4];
    const ok = radii === undefined || finite(radii) || (Array.isArray(radii) && radii.length <= 4 && radii.every(finite));
    return args.slice(0, 4).every(finite) && ok ? [name, ...args.slice(0, 4), ...(radii === undefined ? [] : [radii])] : null;
  }
  if (name === 'arc' || name === 'ellipse') {
    const count = name === 'arc' ? 5 : 7;
    if (!args.slice(0, count).every(finite) || args.length < count) return null;
    return [name, ...args.slice(0, count), args[count] === true];
  }
  return args.every(finite) ? command : null;
}

/**
 * Keeps the checked shape of what the program has built and forwards each accepted change
 * to `sink`. A structural violation throws `ProtocolError`; an unsupported tag, attribute,
 * style or event is left out and recorded in `unsupported`.
 */
export function createProtocol(sink, limits = UI_LIMITS, imageLimits = null) {
  const model = new Map([[1, { element: true, tag: 'div', svg: false, parent: null, children: new Set(), depth: 0 }]]);
  const unsupported = new Map();
  let listeners = 0, canvases = 0, stages = 0, scenes = 0, sceneNodes = 0, sceneMoved = false, hostImages = 0, canvasExports = 0;
  // Totals the page's own thread and memory pay for: see `tree_steps`, `content_chars` and
  // `scene_vertices` in the limits.
  let steps = 0, content = 0, vertices = 0, points = 0, birds = 0;
  const sceneIds = new Set(), sceneBuilt = new Set(), imageKeys = new Set();
  const note = (kind, name) => { const key = `${kind}:${name}`.slice(0, 80); if (unsupported.size < 64 || unsupported.has(key)) unsupported.set(key, (unsupported.get(key) ?? 0) + 1); };
  const get = id => (isId(id) ? model.get(id) : undefined) ?? bad('unknown_node');
  const element = id => { const node = get(id); if (!node.element) bad('invalid_operation'); return node; };
  const text = value => { if (typeof value !== 'string') bad('invalid_operation'); if (value.length > limits.text_bytes || bytes(value) > limits.text_bytes) bad('text_too_large'); return value; };
  // Each value is short, but there may be many: what a node holds is added up for the program.
  const hold = (node, key, size) => {
    const sizes = node.sizes ??= new Map();
    content += size - (sizes.get(key) ?? 0);
    if (size) sizes.set(key, size); else sizes.delete(key);
    if (content > limits.content_chars) bad('content_limit');
  };
  // Names a program invents (`data-*`, `aria-*`, `--custom`) are counted per element: `room`
  // asks before a value is checked, `keep` records the name only once a value is written.
  const room = (node, field, key) => { const names = node[field]; return !names || names.has(key) || names.size < limits.free_names; };
  const keep = (node, field, key, on) => { const names = node[field] ??= new Set(); if (on) names.add(key); else names.delete(key); };

  function drop(id) {
    const pending = [id];
    while (pending.length) {
      const current = pending.pop(), node = model.get(current);
      if (!node) continue;
      model.delete(current);
      if (node.tag === 'canvas') canvases--;
      if (node.hostImage) hostImages--;
      if (node.canvasExport) canvasExports--;
      if (node.stage) stages--;
      if (node.scene) { sceneNodes--; vertices -= node.vertices ?? 0; points -= node.points ?? 0; birds -= node.birds ?? 0; if (node.tag === 'lp-scene3d') { scenes--; sceneIds.delete(current); } }
      if (node.sizes) for (const size of node.sizes.values()) content -= size;
      if (node.listeners) listeners -= node.listeners.size;
      if (node.children) for (const child of node.children) pending.push(child);
    }
  }
  // A tree is usually built bottom-up: children are attached to a parent that is not in
  // the page yet. Depth is therefore checked for the whole subtree at every insert, and
  // the subtree's depths are refreshed, so a deep chain cannot be assembled in pieces.
  function place(id, depth) {
    const pending = [[id, depth]];
    let deepest = depth;
    while (pending.length) {
      const [current, level] = pending.pop(), node = model.get(current);
      if (!node) continue;
      if (++steps > limits.tree_steps) bad('cpu_limit');
      if (level > limits.depth) bad('depth_limit');
      node.depth = level;
      if (level > deepest) deepest = level;
      if (node.children) for (const child of node.children) pending.push([child, level + 1]);
    }
    return deepest;
  }
  function attribute(id, node, name, value) {
    if (typeof name !== 'string' || name.length > 64) bad('invalid_operation');
    if (name === 'xmlns' || name === 'key' || name === 'ref') return;
    let invented = false;
    const put = checked => {
      if (invented) keep(node, 'freeAttributes', name, checked !== null);
      hold(node, `a:${name}`, checked === null ? 0 : checked.length);
      sink.attribute(id, name, checked);
    };
    if (node.scene) {
      // Own entries only: an attribute called `toString` is not a typed scene attribute.
      const kind = Object.hasOwn(SCENE_NODES[node.tag], name) ? SCENE_NODES[node.tag][name] : undefined;
      if (kind === undefined) { note('attribute', `${node.tag} ${name}`); return; }
      const checked = value === null || value === undefined || value === false ? null : sceneValue(kind, value, limits);
      if (checked === undefined) { note('attribute', `${node.tag} ${name} value`); return; }
      shape(id, node, name, checked);
      put(checked);
      return;
    }
    if (node.hostImage) {
      const fixed = HOST_IMAGE_ATTRIBUTE_SET.has(name);
      if (!(fixed || DATA_ATTRIBUTE.test(name))) { note('attribute', `${HOST_IMAGE_TAG} ${name}`); return; }
      const off = value === null || value === undefined || value === false || (typeof value === 'number' && !Number.isFinite(value));
      invented = !fixed;
      if (invented && !off && !room(node, 'freeAttributes', name)) { note('attribute', `more than ${limits.free_names} data-* and aria-* attributes on one element`); return; }
      if (name === 'hidden') { put(value === true || value === '' || value === 'hidden' || value === 'true' ? '' : null); return; }
      if (off) { put(null); return; }
      if (typeof value === 'number') value = String(value);
      else if (value === true) value = 'true';
      if (typeof value !== 'string') bad('invalid_operation');
      if (name === 'image-key') {
        const trimmed = value.trim();
        if (!HOST_IMAGE_KEY.test(trimmed)) { note('attribute', `${HOST_IMAGE_TAG} image-key`); put(null); return; }
        if (!imageKeys.has(trimmed)) {
          if (imageKeys.size >= imageLimits.max_keys) bad('image_limit');
          imageKeys.add(trimmed);
        }
        put(trimmed);
        return;
      }
      if (name === 'alt') {
        if (value.length > 512) value = value.slice(0, 512);
        put(value);
        return;
      }
      if (name === 'fit') {
        if (!HOST_IMAGE_FIT_SET.has(value)) { note('attribute', `${HOST_IMAGE_TAG} fit`); return; }
        put(value);
        return;
      }
      if (value.length > limits.attribute_bytes) bad('attribute_too_large');
      if (name === 'class') {
        const kept = value.split(/\s+/).filter(token => /^lp-[a-z0-9-]{1,40}$/.test(token));
        if (value.trim() && kept.length !== value.trim().split(/\s+/).length) note('attribute', 'className');
        value = kept.join(' ');
      } else if (name === 'id') {
        if (!NAME.test(value)) { note('attribute', name); return; }
        value = `u-${value}`;
      } else if (name === 'tabindex') {
        value = Number(value) < 0 ? '-1' : '0';
      }
      put(value);
      return;
    }
    if (node.canvasExport) {
      const fixed = CANVAS_EXPORT_ATTRIBUTE_SET.has(name);
      if (!(fixed || DATA_ATTRIBUTE.test(name))) { note('attribute', `${CANVAS_EXPORT_TAG} ${name}`); return; }
      const off = value === null || value === undefined || value === false || (typeof value === 'number' && !Number.isFinite(value));
      invented = !fixed;
      if (invented && !off && !room(node, 'freeAttributes', name)) { note('attribute', `more than ${limits.free_names} data-* and aria-* attributes on one element`); return; }
      if (name === 'hidden' || name === 'disabled') { put(value === true || value === '' || value === name || value === 'true' ? '' : null); return; }
      if (off) { put(null); return; }
      if (typeof value === 'number') value = String(value);
      else if (value === true) value = 'true';
      if (typeof value !== 'string') bad('invalid_operation');
      if (name === 'target') {
        const trimmed = value.trim();
        if (!NAME.test(trimmed)) { note('attribute', `${CANVAS_EXPORT_TAG} target`); put(null); return; }
        put(`u-${trimmed}`);
        return;
      }
      if (name === 'filename') {
        put(value.slice(0, 128));
        return;
      }
      if (name === 'label') {
        put(value.slice(0, 80));
        return;
      }
      if (name === 'variant') {
        if (!CANVAS_EXPORT_VARIANT_SET.has(value)) { note('attribute', `${CANVAS_EXPORT_TAG} variant`); return; }
        put(value);
        return;
      }
      if (value.length > limits.attribute_bytes) bad('attribute_too_large');
      if (name === 'class') {
        const kept = value.split(/\s+/).filter(token => /^lp-[a-z0-9-]{1,40}$/.test(token));
        if (value.trim() && kept.length !== value.trim().split(/\s+/).length) note('attribute', 'className');
        value = kept.join(' ');
      } else if (name === 'id') {
        if (!NAME.test(value)) { note('attribute', name); return; }
        value = `u-${value}`;
      }
      put(value);
      return;
    }
    if (node.stage) {
      if (!STAGE_ATTRIBUTE_SET.has(name)) { note('attribute', `${STAGE_TAG} ${name}`); return; }
      if (name === 'hidden') { put(value === true || value === '' || value === 'hidden' || value === 'true' ? '' : null); return; }
      if (value === null || value === undefined || value === false) { put(null); return; }
      if (typeof value !== 'string') { note('attribute', `${STAGE_TAG} ${name} value`); return; }
      if (name === 'source' || name === 'values') {
        // Checked for size and, for the values, for being JSON. What the function does is for its Worker to hold.
        const most = name === 'source' ? limits.stage_source_bytes : limits.stage_values_bytes;
        if (value.length > most || bytes(value) > most) { note('scene', `${name === 'source' ? 'draw' : 'values'} is over ${most} bytes`); put(null); return; }
        if (name === 'values') try { JSON.parse(value); } catch (_) { bad('invalid_operation'); }
        put(value); return;
      }
      if (name === 'label') { put(value.slice(0, 200)); return; }
      if (value.length > limits.attribute_bytes) bad('attribute_too_large');
      if (name === 'class') value = value.split(/\s+/).filter(token => /^lp-[a-z0-9-]{1,40}$/.test(token)).join(' ');
      else if (!NAME.test(value)) { note('attribute', name); return; }
      else value = `u-${value}`;
      put(value); return;
    }
    const fixed = (node.svg ? SVG_ATTRIBUTE_SET : HTML_ATTRIBUTE_SET).has(name);
    if (!(fixed || DATA_ATTRIBUTE.test(name)) || name === 'draggable') { note('attribute', name); return; }
    const off = value === null || value === undefined || value === false || (typeof value === 'number' && !Number.isFinite(value));
    invented = !fixed;
    if (invented && !off && !room(node, 'freeAttributes', name)) { note('attribute', `more than ${limits.free_names} data-* and aria-* attributes on one element`); return; }
    if (BOOLEAN_ATTRIBUTES.has(name)) { put(value === true || value === '' || value === name || value === 'true' ? '' : null); return; }
    if (off) { put(null); return; }
    if (typeof value === 'number') value = String(value);
    else if (value === true) value = 'true';
    if (typeof value !== 'string') bad('invalid_operation');
    if (value.length > (LONG_ATTRIBUTES.has(name) ? limits.path_bytes : limits.attribute_bytes)) bad('attribute_too_large');
    if (name === 'class') {
      const kept = value.split(/\s+/).filter(token => /^lp-[a-z0-9-]{1,40}$/.test(token));
      if (value.trim() && kept.length !== value.trim().split(/\s+/).length) note('attribute', 'className');
      value = kept.join(' ');
    } else if (name === 'id' || name === 'for') {
      if (!NAME.test(value)) { note('attribute', name); return; }
      value = `u-${value}`;
    } else if (name === 'type') {
      if (node.tag === 'button') value = 'button';
      else if (node.tag === 'input' && !INPUT_TYPES.has(value)) { note('input type', value.slice(0, 20)); value = 'text'; }
    } else if (name === 'tabindex') {
      value = Number(value) < 0 ? '-1' : '0';
    } else if (/url\s*\(/i.test(value)) {
      const reference = LOCAL_REFERENCE.exec(value.trim());
      if (!reference || !node.svg) { note('attribute', `${name} with url()`); return; }
      value = `url(#u-${reference[1]})`;
    } else if (node.svg && !LONG_ATTRIBUTES.has(name) && /[<>]|javascript:|\\/i.test(value)) { note('attribute', name); return; }
    put(value);
  }
  // What decides a scene node's geometry is kept, so its vertices can be counted after the turn.
  function shape(id, node, name, checked) {
    if (SCENE_PLACEMENT.has(name) || node.tag === 'lp-scene3d') return;
    sceneBuilt.add(id);
    const kept = node.shape ??= {};
    if (name === 'rows' || name === 'cols') kept[name] = checked === null ? undefined : Number(checked);
    else if (name === 'geometry') kept.geometry = checked ?? undefined;
    else if (name === 'count') kept.count = checked === null ? undefined : Number(checked);
    else if (name === 'arrow') kept.arrow = checked !== null;
    else if (name === 'args') kept.args = checked === null ? undefined : checked.split(' ', 8).map(Number);
    else if (name === 'points' || name === 'values' || name === 'instances') { let count = 0; if (checked) { count = 1; for (let index = 0; index < checked.length; index++) if (checked.charCodeAt(index) === 32) count++; } kept[name] = count; }
  }
  function style(id, node, name, value) {
    if (typeof name !== 'string' || name.length > 64) bad('invalid_operation');
    // Vendor-prefixed hints such as -webkit-tap-highlight-color have no effect here and are
    // not worth a warning.
    if (/^-(?:webkit|moz|ms|o)-/.test(name)) return;
    const custom = /^--[a-z0-9-]{1,40}$/i.test(name);
    if (!custom && !STYLE_PROPERTIES.has(name)) { note('style', name); return; }
    const put = checked => {
      if (custom) keep(node, 'freeStyles', name, checked !== null);
      hold(node, `s:${name}`, checked === null ? 0 : checked.length);
      sink.style(id, name, checked);
    };
    const off = value === '' || value === null || value === undefined || value === false || (typeof value === 'number' && !Number.isFinite(value));
    if (custom && !off && !room(node, 'freeStyles', name)) { note('style', `more than ${limits.free_names} custom properties on one element`); return; }
    if (off) { put(null); return; }
    if (typeof value === 'number') value = custom || UNITLESS.has(name) || value === 0 ? String(value) : `${value}px`;
    if (typeof value !== 'string') bad('invalid_operation');
    if (value.length > limits.attribute_bytes) bad('attribute_too_large');
    if (!safeCss(value)) { note('style', `${name} value`); return; }
    if (name === 'position' && !POSITIONS.has(value.trim())) { note('style', `position: ${value.slice(0, 16)}`); return; }
    put(value);
  }

  function apply(op) {
    if (!Array.isArray(op) || typeof op[0] !== 'string') bad('invalid_operation');
    const [kind, id] = op;
    if (kind === 'c') {
      if (!isId(id) || model.has(id) || typeof op[2] !== 'string') bad('invalid_operation');
      if (model.size >= limits.nodes) bad('node_limit');
      let tag = op[2], svg = svgTags.has(tag), silent = false;
      if (Object.hasOwn(SCENE_NODES, tag)) {
        if (++sceneNodes > limits.scene_nodes || (tag === 'lp-scene3d' && ++scenes > limits.scenes)) bad('scene_limit');
        model.set(id, { element: true, tag, svg: false, scene: true, parent: null, children: new Set(), depth: 0 });
        if (tag === 'lp-scene3d') sceneIds.add(id); else sceneBuilt.add(id);
        sink.element(id, tag, false);
        return;
      }
      if (tag === HOST_IMAGE_TAG && imageLimits) {
        if (++hostImages > imageLimits.max_nodes) bad('image_limit');
        model.set(id, { element: true, tag, svg: false, hostImage: true, parent: null, children: new Set(), depth: 0 });
        sink.element(id, tag, false);
        return;
      }
      if (tag === CANVAS_EXPORT_TAG && imageLimits) {
        if (++canvasExports > CANVAS_EXPORT_MAX_NODES) bad('node_limit');
        model.set(id, { element: true, tag, svg: false, canvasExport: true, parent: null, children: new Set(), depth: 0 });
        sink.element(id, tag, false);
        return;
      }
      if (tag === STAGE_TAG) {
        if (++stages > limits.stages) bad('scene_limit');
        model.set(id, { element: true, tag, svg: false, stage: true, parent: null, children: new Set(), depth: 0 });
        sink.element(id, tag, false);
        return;
      }
      if (!svg && !htmlTags.has(tag)) {
        note('tag', tag.slice(0, 40));
        silent = SILENT_TAGS.has(tag);
        // Own entries only: a tag called `toString` must not pick up a built-in from the prototype.
        const inert = Object.hasOwn(INERT_TAGS, tag) ? INERT_TAGS[tag] : 'div';
        tag = op[3] ? 'g' : (inert === 'g' ? 'div' : inert);
        svg = tag === 'g';
      }
      if (tag === 'canvas' && ++canvases > limits.canvases) bad('canvas_limit');
      model.set(id, { element: true, tag, svg, silent, parent: null, children: new Set(), depth: 0 });
      sink.element(id, tag, svg);
      // `hidden` hides an HTML stand-in; an SVG `<g>` does not know it, so the style says it too.
      if (silent) { sink.attribute(id, 'hidden', ''); sink.style(id, 'display', 'none'); }
    } else if (kind === 't') {
      if (!isId(id) || model.has(id)) bad('invalid_operation');
      if (model.size >= limits.nodes) bad('node_limit');
      const node = { element: false, parent: null, depth: 0 }, value = text(op[2]);
      model.set(id, node);
      hold(node, 't', value.length);
      sink.text(id, value);
    } else if (kind === 'd') {
      const node = get(id), value = text(op[2]);
      if (node.element) bad('invalid_operation');
      hold(node, 't', value.length);
      sink.data(id, value);
    } else if (kind === 'i') {
      const parent = element(id), child = get(op[2]);
      if (op[2] === 1 || parent.hostImage || parent.canvasExport || parent.stage) bad('invalid_operation');
      for (let node = parent, at = id; node; at = node.parent, node = at === null ? null : model.get(at)) if (at === op[2]) bad('invalid_operation');
      const before = op[3] === 0 ? null : (isId(op[3]) && parent.children.has(op[3]) && op[3] !== op[2] ? op[3] : null);
      if (child.parent !== null) model.get(child.parent)?.children.delete(op[2]);
      // The whole subtree is checked and re-levelled before the node is attached.
      place(op[2], parent.depth + 1);
      child.parent = id;
      parent.children.add(op[2]);
      if (parent.scene || child.scene) sceneMoved = true;
      sink.insert(id, op[2], before);
    } else if (kind === 'r') {
      if (id === 1) bad('invalid_operation');
      const node = get(id);
      if (node.parent !== null) model.get(node.parent)?.children.delete(id);
      drop(id);
      sink.remove(id);
    } else if (kind === 'a') {
      const node = element(id);
      // What stands in for a `<style>` or `<script>` stays hidden whatever the program sets on it.
      if (node.silent) return;
      attribute(id, node, op[2], op[3]);
    } else if (kind === 's') {
      // A scene node has no box of its own; only the scene's container takes styles.
      const node = element(id);
      if (node.silent || (node.scene && node.tag !== 'lp-scene3d')) return;
      style(id, node, op[2], op[3]);
    } else if (kind === 'l') {
      const type = op[2], on = op[3] === 1;
      if (typeof type !== 'string') bad('invalid_operation');
      const node = id === 0 ? (model.get(0) ?? model.set(0, { element: false, global: true, parent: null }).get(0)) : element(id);
      if (node.stage ? type !== STAGE_EVENT : type === STAGE_EVENT) { note('event', type.slice(0, 30)); return; }
      if (node.canvasExport) { note('event', `${CANVAS_EXPORT_TAG} ${type}`.slice(0, 40)); return; }
      if (!node.stage && !(id === 0 ? GLOBAL_EVENTS : node.scene && node.tag !== 'lp-scene3d' ? SCENE_EVENTS : EVENTS).has(type)) { note('event', type.slice(0, 30)); return; }
      node.listeners ??= new Set();
      if (on === node.listeners.has(type)) return;
      if (on) { if (++listeners > limits.listeners) bad('listener_limit'); node.listeners.add(type); } else { listeners--; node.listeners.delete(type); }
      sink.listen(id, type, on);
    } else if (kind === 'x') {
      if (element(id).tag !== 'canvas' || !Array.isArray(op[2])) bad('invalid_operation');
      if (op[2].length > limits.canvas_commands) bad('canvas_command_limit');
      const commands = [];
      for (const command of op[2]) { const checked = checkCommand(command); if (checked) commands.push(checked); else note('canvas', String(command?.[0] === '=' ? command[1] : command?.[0]).slice(0, 30)); }
      sink.canvas(id, commands);
    } else if (kind === 'f') {
      element(id);
      sink.focus(id, op[2] === 1);
    } else bad('invalid_operation');
  }

  // The scene module draws a scene's first `scene_objects` objects: its scene children and,
  // through groups, theirs. The rest are not drawn, so the trial and the model hear about it.
  function countSceneObjects() {
    for (const id of sceneIds) {
      let objects = 0;
      const pending = [...model.get(id).children];
      while (pending.length) {
        const node = model.get(pending.pop());
        if (!node?.scene) continue;
        objects++;
        if (node.tag === 'lp-group3d') pending.push(...node.children);
      }
      if (objects > limits.scene_objects) {
        const key = `scene:objects beyond the first ${limits.scene_objects} are not drawn`;
        if (unsupported.size < 64 || unsupported.has(key)) unsupported.set(key, Math.max(unsupported.get(key) ?? 0, objects - limits.scene_objects));
      }
    }
  }

  // Geometry is charged once per turn, from what each touched scene node says at the end of
  // it: the whole program against `scene_vertices`, this turn's building against
  // `scene_turn_vertices`. A few bytes of attributes can ask for a 128 × 128 surface, so the
  // count is of what would be built, not of what was sent.
  function countSceneVertices() {
    let built = 0;
    for (const id of sceneBuilt) {
      const node = model.get(id);
      if (!node) continue;
      const kept = node.shape ?? {}, now = sceneVertices(node.tag, kept, limits);
      vertices += now - (node.vertices ?? 0);
      node.vertices = now;
      built += now;
      if (node.tag === 'lp-surface3d' && kept.values !== undefined && kept.values !== now) note('surface', 'values is not rows × cols numbers');
      const particles = sceneParticles(node.tag, kept, limits);
      points += particles.points - (node.points ?? 0); birds += particles.birds - (node.birds ?? 0);
      node.points = particles.points; node.birds = particles.birds;
      if (kept.count !== undefined && kept.count > (node.tag === 'lp-flock3d' ? limits.scene_birds : limits.scene_points)) note('scene', `${node.tag} count above the limit is drawn at the limit`);
    }
    sceneBuilt.clear();
    if (vertices > limits.scene_vertices || built > limits.scene_turn_vertices || points > limits.scene_points || birds > limits.scene_birds) bad('scene_limit');
  }

  return {
    /** Applies one turn's operations in order. */
    applyAll(ops) {
      if (!Array.isArray(ops) || ops.length > limits.ops_per_turn) bad('turn_too_large');
      steps = 0;
      for (const op of ops) {
        try { apply(op); }
        catch (error) { if (error instanceof ProtocolError) error.operation = Array.isArray(op) ? op.slice(0, 3) : null; throw error; }
      }
      if (sceneBuilt.size) countSceneVertices();
      if (sceneMoved) { sceneMoved = false; countSceneObjects(); }
    },
    get size() { return model.size; },
    has: id => model.has(id),
    node: id => model.get(id),
    unsupported: () => [...unsupported].map(([key, count]) => ({ what: key, count })),
    imageKeys: () => [...imageKeys].sort(),
    /** Records a write the page refused for a reason only the page knows, such as focus. */
    note,
  };
}

/** A sink that only counts, for trial runs without a page. */
export function createCountingSink() {
  const stats = { elements: 0, texts: 0, textLength: 0, canvasCommands: 0, listeners: 0, tags: {} };
  return {
    stats,
    element(_id, tag) { stats.elements++; stats.tags[tag] = (stats.tags[tag] ?? 0) + 1; },
    text(_id, value) { stats.texts++; stats.textLength += value.trim().length; },
    data(_id, value) { stats.textLength += value.trim().length; },
    insert() {}, remove() {}, attribute() {}, style() {}, focus() {},
    listen(_id, _type, on) { stats.listeners += on ? 1 : -1; },
    canvas(_id, commands) { stats.canvasCommands += commands.length; },
  };
}
