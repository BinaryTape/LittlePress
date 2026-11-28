// A recording 2D context with the browser's method names. Calls are stored as
// commands and replayed on a real canvas by the fixed display after it checks them.
import { CANVAS_METHODS, CANVAS_PROPERTIES } from '../catalog.js';

const defaults = {
  fillStyle: '#000000', strokeStyle: '#000000', lineWidth: 1, lineCap: 'butt', lineJoin: 'miter',
  miterLimit: 10, lineDashOffset: 0, font: '10px sans-serif', textAlign: 'start',
  textBaseline: 'alphabetic', direction: 'inherit', globalAlpha: 1,
  globalCompositeOperation: 'source-over', shadowBlur: 0, shadowColor: 'rgba(0, 0, 0, 0)',
  shadowOffsetX: 0, shadowOffsetY: 0, filter: 'none', imageSmoothingEnabled: true, letterSpacing: '0px',
};
let nextPaint = 1;

class Gradient {
  constructor(context, kind, args) { this._context = context; this.id = nextPaint++; context._push(['G', this.id, kind, ...args]); }
  addColorStop(offset, color) { this._context._push(['S', this.id, Number(offset), String(color)]); }
}

/** Path2D records its segments and is replayed into the current path when used. */
export class Path2D {
  constructor(source) {
    this._commands = [];
    if (source instanceof Path2D) this._commands = source._commands.slice();
    else if (typeof source === 'string') this._commands.push(['D', source]);
  }
  addPath(path) { if (path instanceof Path2D) this._commands.push(...path._commands); }
}
for (const name of ['closePath', 'moveTo', 'lineTo', 'bezierCurveTo', 'quadraticCurveTo', 'arc', 'arcTo', 'ellipse', 'rect', 'roundRect']) {
  Path2D.prototype[name] = function (...args) { this._commands.push([name, ...args]); };
}

// Glyph widths in em. There is no layout engine in this realm, so text measurement is
// an estimate: stable across platforms, close enough to centre and wrap labels.
function advance(code) {
  if (code >= 0x2e80) return 1;
  if (code === 32) return 0.28;
  if (code >= 48 && code <= 57) return 0.56;
  if ('iljI.,:;|!\'`'.includes(String.fromCharCode(code))) return 0.26;
  if ('mwMW@%'.includes(String.fromCharCode(code))) return 0.86;
  if (code >= 65 && code <= 90) return 0.66;
  return 0.53;
}
export function fontSize(font) {
  const match = /(\d+(?:\.\d+)?)px/.exec(String(font));
  return match ? Number(match[1]) : 10;
}

export function createContext2D(canvas, flush) {
  let commands = [], state = { ...defaults }, stack = [], pending = false;
  const schedule = () => { if (!pending) { pending = true; flushes.add(send); } };
  const send = () => { pending = false; if (commands.length) { const batch = commands; commands = []; flush(batch); } };
  const context = {
    canvas,
    _push(command) { commands.push(command); schedule(); },
    _resized() { commands = [['reset']]; state = { ...defaults }; stack = []; schedule(); },
    save() { stack.push({ ...state }); context._push(['save']); },
    restore() { if (stack.length) state = stack.pop(); context._push(['restore']); },
    reset() { state = { ...defaults }; stack = []; commands = [['reset']]; schedule(); },
    createLinearGradient: (...args) => new Gradient(context, 'linear', args.map(Number)),
    createRadialGradient: (...args) => new Gradient(context, 'radial', args.map(Number)),
    createConicGradient: (...args) => new Gradient(context, 'conic', args.map(Number)),
    createPattern() { throw new Error('createPattern is not available. Use a gradient or draw the pattern with shapes.'); },
    drawImage() { throw new Error('drawImage is not available. Draw with shapes, paths, gradients and text.'); },
    getImageData() { throw new Error('getImageData is not available. Keep the data you need in JavaScript variables.'); },
    putImageData() { throw new Error('putImageData is not available. Draw with fillRect instead.'); },
    createImageData() { throw new Error('createImageData is not available. Draw with fillRect instead.'); },
    isPointInPath() { throw new Error('isPointInPath is not available. Test the point with your own geometry.'); },
    isPointInStroke() { throw new Error('isPointInStroke is not available. Test the point with your own geometry.'); },
    measureText(text) {
      const size = fontSize(state.font);
      let width = 0;
      for (const char of String(text)) width += advance(char.codePointAt(0));
      width *= size;
      return { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width, actualBoundingBoxAscent: size * 0.8, actualBoundingBoxDescent: size * 0.2, fontBoundingBoxAscent: size * 0.9, fontBoundingBoxDescent: size * 0.25 };
    },
    getLineDash: () => state._dash ?? [],
    getTransform() { throw new Error('getTransform is not available. Track the transform in your own variables.'); },
    getContextAttributes: () => ({ alpha: true }),
  };
  for (const name of CANVAS_METHODS) {
    if (context[name]) continue;
    context[name] = (...args) => {
      if (name === 'setLineDash') state._dash = Array.from(args[0] ?? []);
      if ((name === 'fill' || name === 'stroke' || name === 'clip') && args[0] instanceof Path2D) {
        const path = args[0];
        context._push(['beginPath']);
        for (const command of path._commands) context._push(command);
        context._push([name, ...args.slice(1)]);
        return;
      }
      context._push([name, ...args]);
    };
  }
  for (const name of CANVAS_PROPERTIES) {
    Object.defineProperty(context, name, {
      enumerable: true,
      get: () => state[name],
      set(value) {
        if (state[name] === value) return;
        state[name] = value;
        context._push(['=', name, value instanceof Gradient ? { g: value.id } : value]);
      },
    });
  }
  return context;
}

/** Contexts with unsent commands; the runtime drains them at the end of each turn. */
export const flushes = new Set();
export function flushCanvases() {
  for (const send of [...flushes]) { flushes.delete(send); send(); }
}
