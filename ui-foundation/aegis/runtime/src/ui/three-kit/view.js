// The canvas a scene draws on, as its Worker sees it: a size, pointer events and a cursor.
// There is no page here. The fixed display outside sends the first two and applies the last.

/** Answers what OrbitControls and the stage ask of an element. */
class View extends EventTarget {
  constructor() {
    super();
    this.canvas = null; this.width = 1; this.height = 1; this.ratio = 1;
    /** The part of the canvas no panel covers, in CSS pixels. Null when it is all free. */
    this.free = null;
    /** The reader asked for less motion: the camera cuts instead of flying. */
    this.still = false;
    /** Called with the first stage a program makes. */
    this.stage = null;
    this.light = false; this.onframe = null; this.onlook = null;
    const look = { cursor: '', wheel: true };
    const change = (name, value) => { if (look[name] !== value) { look[name] = value; this.onlook?.({ ...look }); } };
    this.style = { touchAction: '', get cursor() { return look.cursor; }, set cursor(value) { change('cursor', String(value)); } };
    /** Whether the wheel moves the camera; otherwise it scrolls the page. */
    Object.defineProperty(this, 'wheel', { get: () => look.wheel, set: value => change('wheel', Boolean(value)) });
  }
  get clientWidth() { return this.width; }
  get clientHeight() { return this.height; }
  get ownerDocument() { return this; }
  getRootNode() { return this; }
  getBoundingClientRect() { return { left: 0, top: 0, right: this.width, bottom: this.height, x: 0, y: 0, width: this.width, height: this.height }; }
  setPointerCapture() {}
  releasePointerCapture() {}
  hasPointerCapture() { return false; }
  /** Repeats a pointer or wheel event of the page. */
  input({ type, ...data }) {
    const event = new Event(type, { cancelable: true });
    this.dispatchEvent(Object.assign(event, data, { pageX: data.clientX, pageY: data.clientY, offsetX: data.clientX, offsetY: data.clientY }));
  }
}
export const view = new View();
