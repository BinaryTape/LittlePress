// The look a Host may give the program area. Without one, the built-in palette below is used
// for the Host's light or dark theme. A Host appearance is checked again here, also when the Host
// already checked it: a field out of range or text that is hard to read sends the whole
// appearance back to the built-in look, so a program is never drawn half in one and half in the other.
import { parseAegisUiEnvironment } from '@littlepress/contracts/aegis-ui-runtime';

export const PALETTES = Object.freeze({
  light: Object.freeze({ bg: '#ffffff', surface: '#f5f6f8', border: '#d9dde3', text: '#17212b', muted: '#5b6877', accent: '#1f5fd0', accentText: '#ffffff', positive: '#17723b', danger: '#b42318', warning: '#9a5b00', track: '#e3e6eb' }),
  dark: Object.freeze({ bg: '#111821', surface: '#1b2430', border: '#334052', text: '#f2f6fa', muted: '#a0b1c5', accent: '#78baff', accentText: '#0b1622', positive: '#7bdca4', danger: '#ffaaa5', warning: '#ffcf7a', track: '#2a3546' }),
});
/** The built-in sizes in CSS px: body 15, and the stylesheet's rem ratios for the other levels. */
export const BUILT_IN_TEXT = Object.freeze({ body: 15, title: 18.75, heading: 15.75, caption: 12.75 });
const MIN_CONTRAST = 4.5;

const channels = hex => {
  const value = hex.slice(1);
  const pair = index => parseInt(value.slice(index, index + 2), 16);
  return [pair(0) / 255, pair(2) / 255, pair(4) / 255, value.length === 8 ? pair(6) / 255 : 1];
};
/** `color` drawn over the opaque `under` ([r, g, b] in 0–1). */
const over = (color, under) => { const [r, g, b, a] = channels(color); return [r, g, b].map((channel, index) => channel * a + under[index] * (1 - a)); };
const luminance = rgb => {
  const [r, g, b] = rgb.map(channel => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (one, two) => { const [high, low] = [luminance(one), luminance(two)].sort((a, b) => b - a); return (high + 0.05) / (low + 0.05); };

/**
 * Why `appearance` cannot be used, or null when it can. The fields are checked with the Host
 * contract; then text against its background must reach 4.5:1, every colour drawn over `bg`,
 * which itself is drawn over white (light theme) or black (dark theme).
 */
export function appearanceProblem(appearance, dark) {
  try { parseAegisUiEnvironment({ theme: 'light', locale: 'en', reducedMotion: false, appearance }); }
  catch (error) { return `invalid${error?.path ? `:${error.path.replace(/^\/appearance/, '') || '/'}` : ''}`; }
  const color = appearance.color;
  const page = over(color.bg, dark ? [0, 0, 0] : [1, 1, 1]);
  const surface = over(color.surface, page), accent = over(color.accent, page);
  for (const [name, text, under] of [['text/bg', color.text, page], ['text/surface', color.text, surface], ['muted/bg', color.muted, page], ['accentText/accent', color.accentText, accent]]) {
    if (ratio(over(text, under), under) < MIN_CONTRAST) return `contrast:${name}`;
  }
  return null;
}

/**
 * A Host's accent for a panel on `ground`, which is not the Host's own background: as it is when it
 * reaches 4.5:1 there, otherwise mixed with white (or black, on a light ground) until it does.
 */
export function accentOn(ground, { accent, accentText }) {
  const under = over(ground, [0, 0, 0]), toward = luminance(under) < 0.18 ? 1 : 0, from = over(accent, under); let to = from;
  for (let share = 0; ratio(to, under) < MIN_CONTRAST && share < 1;) { share += 0.05; to = from.map(channel => channel + (toward - channel) * share); }
  if (to === from) return { accent, accentText };
  const hex = `#${to.map(channel => Math.round(channel * 255).toString(16).padStart(2, '0')).join('')}`;
  return { accent: hex, accentText: ratio(over(accentText, to), to) >= MIN_CONTRAST ? accentText : ground };
}

/** The appearance to draw with: the Host's when it passes the checks, otherwise none, with the reason. */
export function checkedAppearance(environment) {
  const appearance = environment?.appearance;
  if (appearance === undefined) return { appearance: null, status: { status: 'built-in' } };
  const problem = appearanceProblem(appearance, environment.theme === 'dark');
  if (problem) return { appearance: null, status: { status: 'fallback', reason: problem } };
  return { appearance, status: { status: 'host' } };
}

/**
 * `environment` with a large-text appearance: the built-in look for its theme, with every text
 * size doubled. The service-side check tries a program with it once to see that it still runs.
 */
export function largeTextEnvironment(environment = { theme: 'light', locale: 'en', reducedMotion: false }) {
  const scale = 2;
  return {
    ...environment,
    appearance: {
      color: { ...PALETTES[environment.theme === 'dark' ? 'dark' : 'light'] },
      text: Object.fromEntries(Object.entries(BUILT_IN_TEXT).map(([name, size]) => [name, size * scale])),
      boldText: false, minTouchTarget: 48, controlHeight: 40,
      radius: { control: 8, card: 12, pill: 999 },
      space: { gap: 12, cardPadding: 14, cardGap: 10 },
    },
  };
}
