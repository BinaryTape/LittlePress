import { over } from "./colour.ts";
import type { ResolvedAppearance } from "./resolve.ts";
import { scaleTextSize } from "./textScale.ts";

/**
 * The appearance an `aegis-quickjs-ui` program receives (`environment.appearance`): final CSS px and
 * colours already chosen for light or dark. The shape and ranges are the Aegis UI runtime's
 * (docs/architecture/surface-pipeline.md).
 */
export type AegisAppearanceValues = {
  color: {
    bg: string; surface: string; border: string; text: string; muted: string; accent: string;
    accentText: string; positive: string; danger: string; warning: string; track: string;
  };
  text: { body: number; title: number; heading: number; caption: number };
  boldText: boolean;
  minTouchTarget: number;
  controlHeight: number;
  radius: { control: number; card: number; pill: number };
  space: { gap: number; cardPadding: number; cardGap: number };
};

const clamp = (value: number, min: number, max: number): number =>
  Number.isFinite(value) ? Math.round(Math.min(max, Math.max(min, value)) * 100) / 100 : min;

/**
 * A resolved appearance as an Aegis program's appearance, so programs draw with the cards'
 * colours, sizes and shapes. Every number is kept inside the runtime's range: a very large text
 * scale gives the largest control the runtime accepts instead of a program that cannot start.
 *
 * @param cssPx Turns a text size already through the text scale curve into CSS px. Web text is
 *   already CSS px; Android passes its `sp` conversion, which adds the system font size.
 */
export function aegisAppearance(resolved: ResolvedAppearance, cssPx: (size: number) => number = (size) => size): AegisAppearanceValues {
  const c = resolved.color;
  const text = (role: keyof ResolvedAppearance["type"]) => clamp(cssPx(scaleTextSize(resolved.type[role].size, resolved.textScale)), 8, 96);
  const body = resolved.type.bodyMedium.size;
  // Text-sized parts grow by the ratio body text grows by, as the cards' controls do.
  const grow = scaleTextSize(body, resolved.textScale) / body;
  return {
    // The program sits on a card, so its background is the card surface as it shows: painted over the
    // page background (a theme may make the card see-through), never a translucent colour the
    // runtime would put on white.
    color: {
      bg: over(c.surface, c.background), surface: c.surfaceVariant, border: c.outline, text: c.text, muted: c.textVariant,
      accent: c.accent, accentText: c.onAccent, positive: c.positive, danger: c.danger, warning: c.warning,
      track: c.surfaceVariant,
    },
    text: { body: text("bodyMedium"), title: text("titleLarge"), heading: text("titleSmall"), caption: text("labelSmall") },
    boldText: resolved.boldText,
    minTouchTarget: clamp(resolved.minTouchTarget, 16, 128),
    controlHeight: clamp(resolved.size.control * grow, 16, 128),
    radius: { control: clamp(resolved.radius.control, 0, 999), card: clamp(resolved.radius.surfaceLarge, 0, 999), pill: clamp(resolved.radius.pill, 0, 999) },
    space: { gap: clamp(resolved.space.sm, 0, 64), cardPadding: clamp(resolved.space.md, 0, 64), cardGap: clamp(resolved.space.xs, 0, 64) },
  };
}
