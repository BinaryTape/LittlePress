// Ready-made components a program can use by name. They are ordinary components made of
// the same checked tags a program could write itself; the display styles the `lp-` classes.
import { h } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { frameCallbacks } from './clock.js';

const px = value => (typeof value === 'number' ? `${value}px` : value);
const flexAlign = { start: 'flex-start', end: 'flex-end', center: 'center', stretch: 'stretch', baseline: 'baseline', between: 'space-between', around: 'space-around', evenly: 'space-evenly' };
const cls = (...names) => names.filter(Boolean).join(' ');
// `grow` is accepted on every component: it takes the free space of the Row or Column around it.
const grown = grow => (grow ? { flexGrow: grow === true ? 1 : grow } : undefined);
let nextField = 1;
const useFieldId = () => { const ref = useRef(0); if (!ref.current) ref.current = nextField++; return `lpf${ref.current}`; };

function box(className, { gap, align, justify, padding, wrap, grow, width, height, style, children, className: _ignored, ...rest }, extra) {
  return h('div', {
    ...rest, class: className,
    style: { gap: px(gap), alignItems: flexAlign[align] ?? align, justifyContent: flexAlign[justify] ?? justify, padding: px(padding), flexWrap: wrap ? 'wrap' : undefined, flexGrow: grow === true ? 1 : grow, width: px(width), height: px(height), ...extra, ...style },
  }, children);
}
export const Column = props => box('lp-col', props);
export const Row = props => box('lp-row', props);
export const Grid = ({ columns = 2, ...props }) => box('lp-grid', props, { gridTemplateColumns: typeof columns === 'number' ? `repeat(${columns}, minmax(0, 1fr))` : columns });
export const Card = ({ title, children, ...props }) => box('lp-card', { ...props, children: [title != null && h('div', { class: 'lp-card-title' }, title), children] });
export const Spacer = ({ size }) => h('div', { class: 'lp-spacer', style: size == null ? { flexGrow: 1 } : { width: px(size), height: px(size) } });
export const Divider = () => h('hr', { class: 'lp-divider' });

const textTags = { title: 'h2', heading: 'h3', body: 'p', caption: 'p', mono: 'p', label: 'span' };
export function Text({ variant = 'body', color, align, weight, size, grow, style, children, ...rest }) {
  return h(textTags[variant] ?? 'p', { ...rest, class: cls('lp-text', `lp-text-${textTags[variant] ? variant : 'body'}`, color && tones.has(color) && `lp-tone-${color}`), style: { color: color && !tones.has(color) ? color : undefined, textAlign: align, fontWeight: weight, fontSize: px(size), ...grown(grow), ...style } }, children);
}
const tones = new Set(['muted', 'accent', 'positive', 'danger', 'warning']);
export const Badge = ({ tone = 'accent', grow: _grow, children, ...rest }) => h('span', { ...rest, class: cls('lp-badge', `lp-tone-${tones.has(tone) ? tone : 'accent'}`) }, children);
export const Stat = ({ label, value, unit, tone, grow }) => h('div', { class: 'lp-stat', style: grown(grow) }, [
  h('span', { class: 'lp-stat-label' }, label),
  h('span', { class: cls('lp-stat-value', tone && tones.has(tone) && `lp-tone-${tone}`) }, [value, unit != null && h('small', null, ` ${unit}`)]),
]);

export function Button({ variant = 'secondary', onClick, disabled, grow, children, style, ...rest }) {
  return h('button', { ...rest, type: 'button', class: cls('lp-btn', `lp-btn-${variant}`), disabled: !!disabled, onClick, style: { ...grown(grow), ...style } }, children);
}

function field(label, id, control, value) {
  if (label == null) return control;
  return h('div', { class: 'lp-field' }, [
    h('div', { class: 'lp-field-head' }, [h('label', { for: id }, label), value != null && h('span', { class: 'lp-field-value' }, value)]),
    control,
  ]);
}
export function Slider({ label, grow: _grow, min = 0, max = 100, step = 1, value, onChange, onInput, showValue = true, unit = '', format, disabled, ...rest }) {
  const id = useFieldId();
  const change = event => { const next = Number(event.target.value); (onChange ?? onInput)?.(next, event); };
  const shown = showValue ? (format ? format(value) : `${value}${unit}`) : null;
  return field(label ?? (showValue ? '' : null), id, h('input', { ...rest, id, class: 'lp-slider', type: 'range', min, max, step, value, disabled: !!disabled, onInput: change }), shown);
}
export function Switch({ label, grow: _grow, checked, onChange, disabled, ...rest }) {
  const id = useFieldId();
  return h('label', { class: 'lp-check', for: id }, [
    h('input', { ...rest, id, type: 'checkbox', role: 'switch', class: 'lp-switch', checked: !!checked, disabled: !!disabled, onChange: event => onChange?.(!!event.target.checked, event) }),
    label != null && h('span', null, label),
  ]);
}
export function Checkbox({ label, grow: _grow, checked, onChange, disabled, ...rest }) {
  const id = useFieldId();
  return h('label', { class: 'lp-check', for: id }, [
    h('input', { ...rest, id, type: 'checkbox', class: 'lp-checkbox', checked: !!checked, disabled: !!disabled, onChange: event => onChange?.(!!event.target.checked, event) }),
    label != null && h('span', null, label),
  ]);
}
const optionOf = option => (option !== null && typeof option === 'object' ? { value: option.value ?? option.id, label: option.label ?? option.name ?? String(option.value ?? option.id) } : { value: option, label: String(option) });
export function Select({ label, grow: _grow, options = [], value, onChange, disabled, ...rest }) {
  const id = useFieldId();
  const list = options.map(optionOf);
  const change = event => { const found = list.find(option => String(option.value) === String(event.target.value)); onChange?.(found ? found.value : event.target.value, event); };
  return field(label, id, h('select', { ...rest, id, class: 'lp-select', value: value == null ? '' : String(value), disabled: !!disabled, onChange: change },
    list.map(option => h('option', { key: String(option.value), value: String(option.value), selected: String(option.value) === String(value) }, option.label))));
}
export function TextInput({ label, grow: _grow, value, onChange, placeholder, disabled, type = 'text', ...rest }) {
  const id = useFieldId();
  return field(label, id, h('input', { ...rest, id, class: 'lp-input', type, value: value ?? '', placeholder, disabled: !!disabled, onInput: event => onChange?.(event.target.value, event) }));
}
export function NumberInput({ label, grow: _grow, value, onChange, min, max, step, placeholder, disabled, ...rest }) {
  const id = useFieldId();
  const change = event => { const text = event.target.value; onChange?.(text === '' ? NaN : Number(text), event); };
  return field(label, id, h('input', { ...rest, id, class: 'lp-input', type: 'number', inputMode: 'decimal', value: value == null || Number.isNaN(value) ? '' : value, min, max, step, placeholder, disabled: !!disabled, onInput: change }));
}
export function Tabs({ tabs = [], value, onChange, grow: _grow, ...rest }) {
  const list = tabs.map(optionOf);
  return h('div', { ...rest, class: 'lp-tabs', role: 'tablist' }, list.map(tab => h('button', {
    key: String(tab.value), type: 'button', role: 'tab', class: cls('lp-tab', tab.value === value && 'lp-tab-on'), 'aria-selected': tab.value === value ? 'true' : 'false', onClick: event => onChange?.(tab.value, event),
  }, tab.label)));
}
export function Progress({ value = 0, max = 1, label }) {
  const id = useFieldId();
  return field(label, id, h('progress', { id, class: 'lp-progress', value: Math.max(0, Math.min(max, Number(value) || 0)), max }));
}

/** Calls `callback(deltaSeconds, elapsedSeconds)` before every display frame while mounted. */
export function useFrame(callback, active = true) {
  const latest = useRef(callback);
  latest.current = callback;
  useEffect(() => {
    if (!active) return undefined;
    const entry = (delta, elapsed) => latest.current(delta, elapsed);
    frameCallbacks.add(entry);
    return () => frameCallbacks.delete(entry);
  }, [active]);
}

/**
 * A drawing surface. `draw(ctx, { width, height, time })` runs after every render, and on
 * every display frame when `animate` is set. Coordinates are in CSS pixels.
 */
export function Canvas({ width = 400, height = 300, draw, animate = false, grow: _grow, style, children: _children, ...rest }) {
  const ref = useRef(null), latest = useRef(draw), clock = useRef(0);
  latest.current = draw;
  const paint = () => {
    const canvas = ref.current, context = canvas?.getContext('2d');
    if (context && typeof latest.current === 'function') latest.current(context, { width, height, time: clock.current });
  };
  useLayoutEffect(paint);
  useFrame((delta, elapsed) => { clock.current = elapsed; paint(); }, !!animate);
  return h('canvas', { ...rest, ref, class: 'lp-canvas', width, height, style });
}

const palette = ['#2f6fde', '#e8590c', '#2b8a3e', '#ae3ec9', '#e03131', '#0c8599', '#f08c00', '#5f3dc4'];
const pointOf = (item, index) => (typeof item === 'number' ? { x: index, y: item } : Array.isArray(item) ? { x: item[0], y: item[1] } : { x: item.x ?? index, y: item.y ?? item.value ?? 0 });
const nice = value => (Math.abs(value) >= 1000 || Number.isInteger(value) ? String(Math.round(value * 100) / 100) : value.toPrecision(3));
function extent(values) {
  let low = Infinity, high = -Infinity;
  for (const value of values) if (Number.isFinite(value)) { if (value < low) low = value; if (value > high) high = value; }
  if (low === Infinity) return [0, 1];
  if (low === high) return [low - 1, high + 1];
  return [low, high];
}
function frame(width, height, title, body, legend) {
  return h('div', { class: 'lp-chart' }, [
    title != null && h('div', { class: 'lp-chart-title' }, title),
    h('svg', { viewBox: `0 0 ${width} ${height}`, width: '100%', role: 'img', 'aria-label': typeof title === 'string' ? title : 'chart', style: { maxWidth: px(width), display: 'block' } }, body),
    legend && legend.length > 1 && h('div', { class: 'lp-chart-legend' }, legend.map(entry => h('span', { key: entry.label }, [h('span', { class: 'lp-chart-swatch', style: { background: entry.color } }), entry.label]))),
  ]);
}
/** `data`: numbers, `{x, y}` points, or `series: [{ label, data, color }]`. */
export function LineChart({ data, series, width = 420, height = 240, title, xLabel, yLabel, yMin, yMax, xMin, xMax, area = false, dots = false }) {
  const lines = (series ?? [{ label: yLabel ?? '', data: data ?? [] }]).map((line, index) => ({ label: line.label ?? `#${index + 1}`, color: line.color ?? palette[index % palette.length], points: (line.data ?? []).map(pointOf) }));
  const all = lines.flatMap(line => line.points);
  const [x0, x1] = [xMin ?? extent(all.map(point => point.x))[0], xMax ?? extent(all.map(point => point.x))[1]];
  const [y0, y1] = [yMin ?? Math.min(0, extent(all.map(point => point.y))[0]), yMax ?? extent(all.map(point => point.y))[1]];
  const left = 46, right = 12, top = 10, bottom = xLabel ? 38 : 24, plotW = width - left - right, plotH = height - top - bottom;
  const sx = x => left + ((x - x0) / (x1 - x0 || 1)) * plotW, sy = y => top + plotH - ((y - y0) / (y1 - y0 || 1)) * plotH;
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  return frame(width, height, title, [
    ...ticks.map(tick => h('g', { key: `y${tick}` }, [
      h('line', { x1: left, x2: width - right, y1: top + plotH * (1 - tick), y2: top + plotH * (1 - tick), class: 'lp-chart-grid' }),
      h('text', { x: left - 6, y: top + plotH * (1 - tick) + 4, 'text-anchor': 'end', class: 'lp-chart-tick' }, nice(y0 + (y1 - y0) * tick)),
    ])),
    ...[0, 0.5, 1].map(tick => h('text', { key: `x${tick}`, x: left + plotW * tick, y: top + plotH + 16, 'text-anchor': tick === 0 ? 'start' : tick === 1 ? 'end' : 'middle', class: 'lp-chart-tick' }, nice(x0 + (x1 - x0) * tick))),
    xLabel != null && h('text', { x: left + plotW / 2, y: height - 4, 'text-anchor': 'middle', class: 'lp-chart-tick' }, xLabel),
    ...lines.map(line => {
      const d = line.points.map((point, index) => `${index ? 'L' : 'M'}${sx(point.x).toFixed(1)} ${sy(point.y).toFixed(1)}`).join(' ');
      return h('g', { key: line.label }, [
        area && line.points.length > 1 && h('path', { d: `${d} L${sx(line.points[line.points.length - 1].x).toFixed(1)} ${sy(y0)} L${sx(line.points[0].x).toFixed(1)} ${sy(y0)} Z`, fill: line.color, 'fill-opacity': 0.15 }),
        h('path', { d, fill: 'none', stroke: line.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }),
        dots && line.points.map((point, index) => h('circle', { key: index, cx: sx(point.x), cy: sy(point.y), r: 3, fill: line.color })),
      ]);
    }),
  ], lines);
}
/** `data`: `[{ label, value, color }]` or numbers. */
export function BarChart({ data = [], width = 420, height = 240, title, yMax, yMin = 0 }) {
  const bars = data.map((item, index) => (typeof item === 'number' ? { label: String(index + 1), value: item } : item)).map((item, index) => ({ label: String(item.label ?? index + 1), value: Number(item.value) || 0, color: item.color ?? palette[index % palette.length] }));
  const high = yMax ?? Math.max(1e-9, ...bars.map(bar => bar.value)), low = Math.min(yMin, ...bars.map(bar => bar.value));
  const left = 46, right = 12, top = 10, bottom = 24, plotW = width - left - right, plotH = height - top - bottom;
  const slot = plotW / Math.max(1, bars.length), sy = value => top + plotH - ((value - low) / (high - low || 1)) * plotH;
  return frame(width, height, title, [
    ...[0, 0.5, 1].map(tick => h('g', { key: tick }, [
      h('line', { x1: left, x2: width - right, y1: top + plotH * (1 - tick), y2: top + plotH * (1 - tick), class: 'lp-chart-grid' }),
      h('text', { x: left - 6, y: top + plotH * (1 - tick) + 4, 'text-anchor': 'end', class: 'lp-chart-tick' }, nice(low + (high - low) * tick)),
    ])),
    ...bars.map((bar, index) => h('g', { key: index }, [
      h('rect', { x: left + slot * index + slot * 0.15, width: slot * 0.7, y: Math.min(sy(bar.value), sy(Math.max(0, low))), height: Math.abs(sy(bar.value) - sy(Math.max(0, low))), rx: 3, fill: bar.color }),
      h('text', { x: left + slot * (index + 0.5), y: top + plotH + 16, 'text-anchor': 'middle', class: 'lp-chart-tick' }, bar.label),
    ])),
  ]);
}
/** `data`: `[{ label, value, color }]`. Set `donut` for a ring. */
export function PieChart({ data = [], width = 260, height = 260, title, donut = false, showLabels = true }) {
  const slices = data.map((item, index) => ({ label: String(item.label ?? index + 1), value: Math.max(0, Number(item.value) || 0), color: item.color ?? palette[index % palette.length] }));
  const total = slices.reduce((sum, slice) => sum + slice.value, 0) || 1;
  const cx = width / 2, cy = height / 2, radius = Math.min(width, height) / 2 - 8, inner = donut ? radius * 0.58 : 0;
  let angle = -Math.PI / 2;
  const at = (r, a) => `${(cx + r * Math.cos(a)).toFixed(2)} ${(cy + r * Math.sin(a)).toFixed(2)}`;
  return frame(width, height, title, slices.map((slice, index) => {
    const sweep = (slice.value / total) * Math.PI * 2, start = angle, end = angle + sweep, mid = start + sweep / 2;
    angle = end;
    if (sweep <= 0) return null;
    const large = sweep > Math.PI ? 1 : 0;
    const d = sweep >= Math.PI * 2 - 1e-6
      ? `M${at(radius, 0)} A${radius} ${radius} 0 1 1 ${at(radius, Math.PI)} A${radius} ${radius} 0 1 1 ${at(radius, 0)} Z${inner ? ` M${at(inner, 0)} A${inner} ${inner} 0 1 0 ${at(inner, Math.PI)} A${inner} ${inner} 0 1 0 ${at(inner, 0)} Z` : ''}`
      : inner ? `M${at(radius, start)} A${radius} ${radius} 0 ${large} 1 ${at(radius, end)} L${at(inner, end)} A${inner} ${inner} 0 ${large} 0 ${at(inner, start)} Z`
        : `M${cx} ${cy} L${at(radius, start)} A${radius} ${radius} 0 ${large} 1 ${at(radius, end)} Z`;
    return h('g', { key: index }, [
      h('path', { d, fill: slice.color, 'fill-rule': 'evenodd', class: 'lp-chart-slice' }),
      showLabels && sweep > 0.35 && h('text', { x: cx + (inner ? (radius + inner) / 2 : radius * 0.62) * Math.cos(mid), y: cy + (inner ? (radius + inner) / 2 : radius * 0.62) * Math.sin(mid) + 4, 'text-anchor': 'middle', class: 'lp-chart-slice-label' }, `${Math.round((slice.value / total) * 100)}%`),
    ]);
  }), slices);
}

/**
 * A raster image supplied by the Host under an answer-authorized opaque key (`2.1.0+`).
 * Never accepts URLs or file paths, and never exposes load/error callbacks to the program.
 */
export function HostImage({ imageKey, alt = '', fit = 'contain', style, className, ...rest }) {
  const attrs = { 'image-key': imageKey, alt, fit, style, class: className };
  for (const key in rest) {
    if (key === 'onLoad' || key === 'onError' || key === 'src' || key === 'srcSet' || key === 'srcset' || key === 'children') continue;
    if (/^(?:aria|data)-/.test(key) || /^on[A-Z]/.test(key) || key === 'id' || key === 'role' || key === 'tabIndex' || key === 'title' || key === 'hidden' || key === 'ref') {
      attrs[key] = rest[key];
    }
  }
  return h('lp-image', attrs);
}

/**
 * A Host-mediated PNG export button for a `<Canvas>` (`2.1.0+`).
 * Rendered and activated solely by the trusted display layer; hidden when the Host provides no
 * image saver, and never exposes file paths, PNG bytes or save results back to the program.
 */
export function CanvasExport({ target, filename = 'canvas.png', label, variant = 'secondary', disabled = false, style, className, grow, children, ...rest }) {
  const resolvedLabel = label ?? (typeof children === 'string' ? children : undefined);
  const attrs = {
    target,
    filename,
    label: resolvedLabel,
    variant,
    disabled: !!disabled,
    style: { ...grown(grow), ...style },
    class: className,
  };
  for (const key in rest) {
    if (/^on[A-Z]/.test(key)) continue;
    if (/^(?:aria|data)-/.test(key) || key === 'id' || key === 'title' || key === 'hidden') {
      attrs[key] = rest[key];
    }
  }
  return h('lp-canvas-export', attrs);
}

/**
 * A 3D scene the program draws itself with three.js (2.3.0), where the Host allows it. `draw` runs in a
 * Worker of its own, so everything it uses is written inside it; `values` reach it as they change, and
 * what it passes to `send(name, data)` arrives at `onEvent(name, data)`.
 */
export function ThreeScene({ draw, values, onEvent, label, height = 360, grow, style, className, hidden, id }) {
  return h('lp-three-scene', {
    id, label, class: className, hidden: !!hidden, style: { height: px(height), ...grown(grow), ...style },
    source: typeof draw === 'function' ? Function.prototype.toString.call(draw) : undefined,
    values: values === undefined ? undefined : JSON.stringify(values),
    onScenemessage: typeof onEvent === 'function' ? event => onEvent(event.name, event.data) : undefined,
  });
}
/**
 * A monitoring board: the 3D scene fills it and the panels lie over its edges. `figures` are the headline readings,
 * `alert` ('danger' or 'warning') lights the whole edge, the panels
 * are light over a light scene unless `theme` says otherwise, `clock` shows the time. Without `height` it is 16:9.
 */
export function SceneBoard({ scene, title, subtitle, figures, clock, top, left, right, bottom, height, accent, alert, theme, children }) {
  const side = (name, content) => (content == null || content === false ? null : h('div', { class: `lp-board-${name}` }, content));
  const list = Array.isArray(figures) ? figures.filter(Boolean).slice(0, 6) : [];
  return h('section', { class: cls('lp-board', height != null && 'lp-board-tall', (theme === 'light' || theme === 'dark') && `lp-board-${theme}`, alert && `lp-board-alert lp-tone-${alert === 'warning' ? 'warning' : 'danger'}`), style: { '--lp-board-height': px(height), '--lp-accent': accent } }, [
    h('div', { class: 'lp-board-scene' }, scene),
    (title != null || top != null || clock || list.length > 0) && h('div', { class: 'lp-board-top' }, [
      h('div', { class: 'lp-board-title' }, [title != null && h('strong', null, title), subtitle != null && h('span', null, subtitle)]),
      list.length > 0 && h('div', { class: 'lp-board-figures' }, list.map((item, i) => h('div', { key: i, class: 'lp-figure' }, [
        h('span', { class: 'lp-figure-label' }, item.label),
        h('span', { class: cls('lp-figure-value', tones.has(item.tone) && `lp-tone-${item.tone}`) }, [item.value, item.unit != null && h('small', null, item.unit)])]))),
      h('div', { class: 'lp-board-status' }, [top, clock && h(Clock)])]),
    side('left', left), side('right', right), side('bottom', bottom), children,
  ]);
}
function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const timer = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(timer); }, []);
  return h('span', { class: 'lp-board-clock' }, [now.getHours(), now.getMinutes(), now.getSeconds()].map(part => String(part).padStart(2, '0')).join(':'));
}
/** What happened, newest first: `items` are `{ time, text, tone }`. */
export function EventList({ items = [], max = 6, empty = '–' }) {
  const list = items.filter(Boolean).slice(0, max);
  return h('ol', { class: 'lp-events' }, list.length ? list.map((item, i) => h('li', { key: item.id ?? `${item.time}-${item.text}-${i}`, class: tones.has(item.tone) ? `lp-tone-${item.tone}` : 'lp-tone-muted' }, [
    h('small', null, item.time ?? ''), h('span', null, item.text)])) : h('li', { class: 'lp-tone-muted' }, h('span', null, empty)));
}
const toneColour = tone => (tones.has(tone) ? `var(--lp-${tone})` : 'var(--lp-accent)');
/** One reading on a dial. */
export function Gauge({ value = 0, min = 0, max = 100, label, unit = '', tone, digits = 0, size = 96 }) {
  const share = Math.min(1, Math.max(0, (Number(value) - min) / (max - min || 1))) || 0, long = 2 * Math.PI * 40 * 0.75, shown = Number(value);
  return h('div', { class: 'lp-gauge', style: { width: px(size) } }, [
    h('svg', { viewBox: '0 0 100 84', role: 'img', 'aria-label': `${label ?? ''} ${shown.toFixed(digits)} ${unit}`.trim() }, [
      ...[['var(--lp-track)', 1], [toneColour(tone), share]].map(([stroke, part]) => h('circle', { cx: 50, cy: 48, r: 40, fill: 'none', stroke, 'stroke-width': 7, 'stroke-linecap': 'round', 'stroke-dasharray': `${(long * part).toFixed(2)} 400`, transform: 'rotate(135 50 48)', opacity: part > 0.002 ? 1 : 0 })),
      h('text', { x: 50, y: 52, 'text-anchor': 'middle', class: 'lp-gauge-value' }, Number.isFinite(shown) ? shown.toFixed(digits) : '–'),
      h('text', { x: 50, y: 67, 'text-anchor': 'middle', class: 'lp-gauge-unit' }, unit),
    ]),
    label != null && h('div', { class: 'lp-stat-label' }, label),
  ]);
}
/** A small line without axes, for how one reading has moved. */
export function Sparkline({ data = [], color, tone, height = 36, min, max }) {
  const list = data.map(point => pointOf(point, 0).y).filter(Number.isFinite), low = min ?? Math.min(...list), high = max ?? Math.max(...list), wide = 200;
  const at = (y, i) => `${((i / Math.max(1, list.length - 1)) * wide).toFixed(1)} ${(height - 3 - ((y - low) / (high - low || 1)) * (height - 6)).toFixed(1)}`, line = list.map((y, i) => `${i ? 'L' : 'M'}${at(y, i)}`).join(' '), stroke = color ?? toneColour(tone);
  return h('svg', { class: 'lp-spark', viewBox: `0 0 ${wide} ${height}`, preserveAspectRatio: 'none', style: { height: px(height) }, 'aria-hidden': 'true' }, list.length > 1 && [
    h('path', { d: `${line} L${wide} ${height} L0 ${height} Z`, fill: stroke, 'fill-opacity': 0.14 }), h('path', { d: line, fill: 'none', stroke, 'stroke-width': 1.6, 'vector-effect': 'non-scaling-stroke', 'stroke-linejoin': 'round' })]);
}
