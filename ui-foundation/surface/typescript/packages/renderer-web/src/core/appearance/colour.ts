/**
 * Colour maths shared by the theme check and the display settings. Every step is defined on
 * 8-bit sRGB channels so Web, Compose and SwiftUI reach the same hex values
 * (ui-foundation/surface/contracts/fixtures/renderer/appearance.json).
 */

export type Rgba = readonly [number, number, number, number];

const HEX = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i;

export function isHex(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
}

export function isHexAlpha(value: unknown): value is string {
  return typeof value === "string" && HEX.test(value);
}

export function parseHex(value: string): Rgba {
  const match = HEX.exec(value);
  if (!match) throw new Error(`not a colour: ${value}`);
  const n = Number.parseInt(match[1]!, 16);
  const alpha = match[2] === undefined ? 1 : Number.parseInt(match[2], 16) / 255;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, alpha];
}

const channel = (x: number): string => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, "0").toUpperCase();

export function toHex(colour: Rgba): string {
  const rgb = `#${channel(colour[0])}${channel(colour[1])}${channel(colour[2])}`;
  return colour[3] >= 0.9995 ? rgb : `${rgb}${channel(colour[3] * 255)}`;
}

/** `amount` of `top` over `base`, both opaque: the CSS `color-mix(in srgb, top amount%, base)`. */
export function mix(top: string, base: string, amount: number): string {
  const a = parseHex(top);
  const b = parseHex(base);
  return toHex([0, 1, 2].map((i) => a[i]! * amount + b[i]! * (1 - amount)).concat(1) as unknown as Rgba);
}

/** `top` painted over the opaque `base`, as the browser composites a translucent colour. */
export function over(top: string, base: string): string {
  const a = parseHex(top);
  const b = parseHex(base);
  return toHex([0, 1, 2].map((i) => a[i]! * a[3] + b[i]! * (1 - a[3])).concat(1) as unknown as Rgba);
}

/** The same colour with a fixed alpha, written `#RRGGBBAA`. */
export function withAlpha(colour: string, alpha: number): string {
  const [r, g, b] = parseHex(colour);
  return toHex([r, g, b, alpha]);
}

function luminance(colour: string): number {
  const [r, g, b] = parseHex(colour);
  const linear = [r, g, b].map((value) => {
    const x = value / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
}

/** WCAG 2 contrast ratio between two opaque colours. */
export function contrastRatio(a: string, b: string): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function toHsl(colour: string): [number, number, number] {
  const [r, g, b] = parseHex(colour).slice(0, 3).map((x) => x / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}

function fromHsl(h: number, s: number, l: number): string {
  if (s === 0) return toHex([l * 255, l * 255, l * 255, 1]);
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue = (t: number): number => {
    const u = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    if (u < 1 / 6) return p + (q - p) * 6 * u;
    if (u < 1 / 2) return q;
    if (u < 2 / 3) return p + (q - p) * (2 / 3 - u) * 6;
    return p;
  };
  return toHex([hue(h + 1 / 3) * 255, hue(h) * 255, hue(h - 1 / 3) * 255, 1]);
}

/**
 * Darken (`direction` -1) or lighten (+1) `colour` in HSL lightness steps of 0.01, keeping hue and
 * saturation, until it reaches `minimum` against every colour in `against`. Returns the first step
 * that does, or the last step tried when lightness runs out.
 */
export function adjustForContrast(colour: string, against: readonly string[], minimum: number, direction: 1 | -1): string {
  const [h, s, l] = toHsl(colour);
  let candidate = colour;
  for (let step = 0; step <= 100; step += 1) {
    const lightness = Math.max(0, Math.min(1, l + direction * step * 0.01));
    candidate = step === 0 ? colour : fromHsl(h, s, lightness);
    if (against.every((other) => contrastRatio(candidate, other) >= minimum)) return candidate;
    if (lightness === 0 || lightness === 1) break;
  }
  return candidate;
}
