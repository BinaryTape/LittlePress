// A recording stand-in for the page, evaluated inside QuickJS. Nothing here draws:
// every change becomes one operation that the fixed display checks before applying it.
// Code in this realm is never trusted by the display, including this file once a
// program has run beside it.
import { HTML_NS, SVG_NS, SVG_TAGS } from '../catalog.js';
import { createContext2D } from './canvas.js';

const svgTags = new Set(SVG_TAGS);
// React spells SVG and HTML attributes in camelCase; the page uses these names.
const keepCase = new Set([
  'viewBox', 'preserveAspectRatio', 'gradientUnits', 'gradientTransform', 'spreadMethod',
  'textLength', 'lengthAdjust', 'pathLength', 'clipPathUnits', 'maskUnits', 'maskContentUnits',
  'markerWidth', 'markerHeight', 'markerUnits', 'refX', 'refY', 'patternUnits',
  'patternContentUnits', 'patternTransform', 'filterUnits', 'primitiveUnits', 'stdDeviation',
]);
const renamed = { className: 'class', htmlFor: 'for', tabIndex: 'tabindex', readOnly: 'readonly', maxLength: 'maxlength', minLength: 'minlength', colSpan: 'colspan', rowSpan: 'rowspan', autoComplete: 'autocomplete', inputMode: 'inputmode' };
const kebab = name => name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
const attributeName = name => renamed[name] ?? (keepCase.has(name) || !/[A-Z]/.test(name) ? name : kebab(name));

export const ops = [];
export const nodes = new Map();
let nextId = 2;
// The display forgets a removed subtree. Changes made to one while it is away stay here and
// are sent when it is put back (see `restore`), so nothing names a node the display dropped.
const emit = (node, op) => { if (!node._gone) ops.push(op); };

// React names the double click `onDoubleClick`; the page event is `dblclick`.
const eventAliases = { doubleclick: 'dblclick' };

class EventTargetShim {
  constructor() { this._handlers = new Map(); }
  addEventListener(type, handler) {
    if (typeof handler !== 'function') return;
    type = eventAliases[type] ?? type;
    let set = this._handlers.get(type);
    if (!set) { set = new Set(); this._handlers.set(type, set); this._listen(type, 1); }
    set.add(handler);
  }
  removeEventListener(type, handler) {
    type = eventAliases[type] ?? type;
    const set = this._handlers.get(type);
    if (!set || !set.delete(handler) || set.size) return;
    this._handlers.delete(type);
    this._listen(type, 0);
  }
  _listen() {}
  _dispatch(event) {
    const set = this._handlers.get(event.type);
    if (!set) return;
    for (const handler of [...set]) {
      event.currentTarget = this;
      handler.call(this, event);
      if (event._stopNow) break;
    }
  }
}

export class FakeNode extends EventTargetShim {
  constructor(nodeType, localName, namespaceURI, id = nextId++) {
    super();
    this._id = id; this.nodeType = nodeType; this.localName = localName; this.namespaceURI = namespaceURI;
    this.parentNode = null; this._first = null; this._last = null; this._prev = null; this._next = null;
    nodes.set(id, this);
  }
  get nodeName() { return this.localName ? this.localName.toUpperCase() : '#text'; }
  get tagName() { return this.nodeName; }
  get ownerDocument() { return document; }
  get firstChild() { return this._first; }
  get lastChild() { return this._last; }
  get nextSibling() { return this._next; }
  get previousSibling() { return this._prev; }
  get parentElement() { return this.parentNode; }
  get isConnected() { for (let node = this; node; node = node.parentNode) if (node === root) return true; return false; }
  get childNodes() { const list = []; for (let node = this._first; node; node = node._next) list.push(node); return list; }
  get children() { return this.childNodes.filter(node => node.nodeType === 1); }
  get textContent() { return this.nodeType === 3 ? this._data : this.childNodes.map(node => node.textContent).join(''); }
  contains(other) { for (let node = other; node; node = node.parentNode) if (node === this) return true; return false; }
  _unlink(child) {
    if (child._prev) child._prev._next = child._next; else this._first = child._next;
    if (child._next) child._next._prev = child._prev; else this._last = child._prev;
    child._prev = child._next = child.parentNode = null;
  }
  insertBefore(child, before) {
    if (before && before.parentNode !== this) before = null;
    if (child === before) return child;
    if (child.parentNode) child.parentNode._unlink(child);
    // Into a subtree that is away: the child leaves the display with it and returns with it.
    if (this._gone && !child._gone) { ops.push(['r', child._id]); forget(child); }
    else if (!this._gone && child._gone) restore(child);
    child.parentNode = this;
    if (before) {
      child._next = before; child._prev = before._prev;
      if (before._prev) before._prev._next = child; else this._first = child;
      before._prev = child;
    } else {
      child._prev = this._last;
      if (this._last) this._last._next = child; else this._first = child;
      this._last = child;
    }
    emit(this, ['i', this._id, child._id, before ? before._id : 0]);
    return child;
  }
  appendChild(child) { return this.insertBefore(child, null); }
  removeChild(child) { if (child.parentNode === this) child.remove(); return child; }
  remove() {
    if (!this.parentNode) return;
    this.parentNode._unlink(this);
    if (this._gone) return;
    ops.push(['r', this._id]);
    forget(this);
  }
}
// A removed subtree is dropped on both sides, identifiers included.
function forget(node) {
  nodes.delete(node._id);
  node._gone = true;
  for (let child = node._first; child; child = child._next) forget(child);
}
// A program may put a removed node back (`parent.appendChild(node)` after `node.remove()`).
// The display no longer knows it, so the subtree is sent again as new nodes: new identifiers,
// then what each node is now. A canvas comes back empty until the program draws on it again.
function restore(node) {
  node._gone = false;
  node._id = nextId++;
  nodes.set(node._id, node);
  node._announce();
  for (let child = node._first; child; child = child._next) { restore(child); ops.push(['i', node._id, child._id, 0]); }
}

class FakeText extends FakeNode {
  constructor(text) { super(3, undefined, null); this._data = String(text); this._announce(); }
  _announce() { ops.push(['t', this._id, this._data]); }
  get data() { return this._data; }
  set data(value) { value = String(value); if (value === this._data) return; this._data = value; emit(this, ['d', this._id, value]); }
  get nodeValue() { return this._data; }
  set nodeValue(value) { this.data = value; }
  set textContent(value) { this.data = value; }
  get textContent() { return this._data; }
}

// Properties a program reads back from controls. The display reports the user's value
// with each event, so reads inside a handler see what the user just entered.
const reflected = ['id', 'value', 'checked', 'disabled', 'selected', 'min', 'max', 'step', 'type', 'placeholder', 'name', 'title', 'hidden', 'tabIndex', 'htmlFor', 'className'];

export class FakeElement extends FakeNode {
  constructor(localName, namespaceURI, id) {
    super(1, localName, namespaceURI, id);
    this._attributes = new Map();
    this._rect = { left: 0, top: 0, width: 0, height: 0 };
    const element = this;
    this._styles = {};
    this.style = new Proxy(this._styles, {
      set(target, name, value) {
        if (name === 'cssText') { element._cssText(value); return true; }
        const key = String(name).startsWith('--') ? String(name) : kebab(String(name));
        value = value == null || value === false ? '' : value;
        if (target[key] === value) return true;
        target[key] = value;
        emit(element, ['s', element._id, key, value]);
        return true;
      },
      get(target, name) {
        if (name === 'setProperty') return (key, value) => { element.style[key] = value; };
        if (name === 'removeProperty') return key => { element.style[key] = ''; };
        if (name === 'getPropertyValue') return key => target[kebab(String(key))] ?? '';
        if (name === 'cssText') return Object.entries(target).filter(entry => entry[1] !== '').map(entry => `${entry[0]}:${entry[1]}`).join(';');
        return typeof name === 'string' ? target[kebab(name)] ?? '' : undefined;
      },
    });
    if (localName === 'canvas') { this._width = 300; this._height = 150; this._context = null; }
  }
  /** Tells the display this element exists and what it is now: used once it is restored. */
  _announce() {
    ops.push(['c', this._id, this.localName, this.namespaceURI === SVG_NS ? 1 : 0]);
    for (const [name, value] of this._attributes) ops.push(['a', this._id, name, value]);
    for (const key of Object.keys(this._styles)) if (this._styles[key] !== '') ops.push(['s', this._id, key, this._styles[key]]);
    this._inputOn = false;
    for (const type of this._handlers.keys()) this._listen(type, 1);
  }
  _cssText(text) {
    for (const key of Object.keys(this._styles)) this.style[key] = '';
    for (const part of String(text ?? '').split(';')) {
      const at = part.indexOf(':');
      if (at > 0) this.style[part.slice(0, at).trim()] = part.slice(at + 1).trim();
    }
  }
  setAttribute(name, value) {
    name = attributeName(String(name));
    if (name === 'style') { this._cssText(value); return; }
    if (value !== null && typeof value === 'object') value = Array.isArray(value) ? value.join(' ') : String(value);
    if (this._attributes.get(name) === value) return;
    this._attributes.set(name, value);
    if (this.localName === 'canvas' && (name === 'width' || name === 'height')) {
      const size = Math.max(0, Math.floor(Number(value)) || 0);
      if (name === 'width') this._width = size; else this._height = size;
      this._context?._resized();
    }
    emit(this, ['a', this._id, name, value]);
  }
  getAttribute(name) { const value = this._attributes.get(attributeName(String(name))); return value === undefined ? null : String(value); }
  hasAttribute(name) { return this._attributes.has(attributeName(String(name))); }
  removeAttribute(name) {
    name = attributeName(String(name));
    if (!this._attributes.delete(name)) return;
    emit(this, ['a', this._id, name, null]);
  }
  /**
   * In React, `onChange` on a text field or slider runs on every edit, not when the field
   * loses focus. A `change` listener on such a control therefore also asks for `input`
   * events; `deliver` below decides which handlers each page event runs.
   */
  get _editsLive() {
    if (this.localName === 'textarea') return true;
    const type = this._attributes.get('type');
    return this.localName === 'input' && type !== 'checkbox' && type !== 'radio';
  }
  _listen(type, on) {
    const field = this.localName === 'input' || this.localName === 'textarea';
    if (type === 'input' || (field && type === 'change')) {
      const wanted = this._handlers.has('input') || (field && this._handlers.has('change'));
      if (wanted !== !!this._inputOn) { this._inputOn = wanted; emit(this, ['l', this._id, 'input', wanted ? 1 : 0]); }
      if (type === 'input') return;
    }
    emit(this, ['l', this._id, type, on]);
  }
  /** Runs this node's handlers for one page event. */
  deliver(event) {
    if (event.type === 'change' && this._editsLive) return;
    this._dispatch(event);
    if (event.type === 'input' && this._editsLive && !event._stopNow) {
      event.type = 'change';
      this._dispatch(event);
      event.type = 'input';
    }
  }
  getBoundingClientRect() {
    const rect = this._rect;
    return { x: rect.left, y: rect.top, left: rect.left, top: rect.top, width: rect.width, height: rect.height, right: rect.left + rect.width, bottom: rect.top + rect.height };
  }
  get clientWidth() { return this._rect.width || (this.localName === 'canvas' ? this._width : 0); }
  get clientHeight() { return this._rect.height || (this.localName === 'canvas' ? this._height : 0); }
  get offsetWidth() { return this.clientWidth; }
  get offsetHeight() { return this.clientHeight; }
  get width() { return this.localName === 'canvas' ? this._width : Number(this._attributes.get('width')) || 0; }
  set width(value) { this.setAttribute('width', value); }
  get height() { return this.localName === 'canvas' ? this._height : Number(this._attributes.get('height')) || 0; }
  set height(value) { this.setAttribute('height', value); }
  getContext(kind) {
    if (this.localName !== 'canvas') return null;
    if (kind !== '2d') throw new Error(`Canvas context "${kind}" is not available. Use getContext("2d"), or <Scene3D> for 3D.`);
    return this._context ??= createContext2D(this, commands => emit(this, ['x', this._id, commands]));
  }
  focus() { emit(this, ['f', this._id, 1]); }
  blur() { emit(this, ['f', this._id, 0]); }
  setPointerCapture() {}
  releasePointerCapture() {}
  hasPointerCapture() { return false; }
  scrollIntoView() {}
  set textContent(value) {
    for (const child of this.childNodes) child.remove();
    if (value !== '' && value != null) this.appendChild(new FakeText(value));
  }
  get textContent() { return this.childNodes.map(node => node.textContent).join(''); }
  set innerHTML(_value) { throw new Error('innerHTML is not available. Return JSX elements instead.'); }
  get classList() {
    const element = this, read = () => String(element._attributes.get('class') ?? '').split(/\s+/).filter(Boolean);
    return { add: (...names) => element.setAttribute('class', [...new Set([...read(), ...names])].join(' ')), remove: (...names) => element.setAttribute('class', read().filter(name => !names.includes(name)).join(' ')), contains: name => read().includes(name), toggle: name => { const has = read().includes(name); element.classList[has ? 'remove' : 'add'](name); return !has; } };
  }
}
for (const name of reflected) {
  const attribute = attributeName(name);
  Object.defineProperty(FakeElement.prototype, name, {
    configurable: true,
    get() { const value = this._attributes.get(attribute); return value === undefined ? (name === 'checked' || name === 'disabled' || name === 'selected' || name === 'hidden' ? false : '') : value; },
    set(value) { if (value === false || value == null) this.removeAttribute(attribute); else this.setAttribute(attribute, value); },
  });
}
Object.defineProperty(FakeElement.prototype, 'valueAsNumber', { get() { return Number(this._attributes.get('value')); } });

export const root = new FakeElement('div', HTML_NS, 1);

class FakeDocument extends EventTargetShim {
  constructor() { super(); this.nodeType = 9; this.body = root; this.documentElement = root; this.activeElement = null; this.visibilityState = 'visible'; this.hidden = false; }
  createElementNS(namespace, name) {
    const svg = namespace === SVG_NS || (namespace == null && svgTags.has(name));
    const element = new FakeElement(String(name), svg ? SVG_NS : HTML_NS);
    ops.push(['c', element._id, element.localName, svg ? 1 : 0]);
    return element;
  }
  createElement(name) { return this.createElementNS(svgTags.has(name) && name !== 'title' && name !== 'text' ? SVG_NS : HTML_NS, name); }
  createTextNode(text) { return new FakeText(text); }
  createDocumentFragment() { throw new Error('createDocumentFragment is not available. Return JSX elements instead.'); }
  getElementById(id) {
    if (id === 'root' || id === 'app') return root;
    for (const node of nodes.values()) if (node.nodeType === 1 && node._attributes.get('id') === id && node.isConnected) return node;
    return null;
  }
  querySelector(selector) {
    if (selector === '#root' || selector === '#app' || selector === 'body') return root;
    if (/^#[\w-]+$/.test(selector)) return this.getElementById(selector.slice(1));
    for (const node of nodes.values()) if (node.nodeType === 1 && node.localName === selector && node.isConnected) return node;
    return null;
  }
  _listen(type, on) { ops.push(['l', 0, type, on]); }
}
export const document = new FakeDocument();
