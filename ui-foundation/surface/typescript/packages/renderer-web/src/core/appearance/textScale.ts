/**
 * Non-linear text scaling, the same on every platform (docs/architecture/host-appearance.md §5.2).
 * Body text grows the most; large titles and figures grow less, so a card at text scale 2 stays
 * readable instead of a few huge numbers pushing everything else out. The table follows the shape
 * of Android 14's font scale tables: for each scale, the size a given base size becomes.
 */

/** Base sizes the table is written for (px, dp or pt). Above the last one nothing grows. */
const baseSizes = [8, 10, 12, 14, 18, 20, 24, 30, 100] as const;

/** Scale -> the size each base size becomes. Between two scales the result is interpolated. */
const curves: ReadonlyArray<readonly [number, readonly number[]]> = [
  [1, [8, 10, 12, 14, 18, 20, 24, 30, 100]],
  [1.15, [9.2, 11.5, 13.8, 16.4, 19.8, 21.8, 25.2, 30, 100]],
  [1.3, [10.4, 13, 15.6, 18.8, 21.6, 23.6, 26.4, 30, 100]],
  [1.5, [12, 15, 18, 22, 24, 26, 28, 30, 100]],
  [1.8, [14.4, 18, 21.6, 24.4, 27.6, 30.8, 32.8, 34.8, 100]],
  [2, [16, 20, 24, 26, 30, 34, 36, 38, 100]],
];

function along(table: readonly number[], size: number): number {
  if (size <= baseSizes[0]) return size * (table[0]! / baseSizes[0]);
  for (let i = 1; i < baseSizes.length; i += 1) {
    const upper = baseSizes[i]!;
    if (size <= upper) {
      const lower = baseSizes[i - 1]!;
      const t = (size - lower) / (upper - lower);
      return table[i - 1]! + (table[i]! - table[i - 1]!) * t;
    }
  }
  return size;
}

const round = (value: number): number => Math.round(value * 100) / 100;

/**
 * The size `size` becomes at text scale `scale`. Below 1 every size shrinks in proportion.
 * Above 2 the result at 2 grows in proportion to the extra scale.
 */
export function scaleTextSize(size: number, scale: number): number {
  if (scale <= 1) return round(size * scale);
  if (scale >= 2) return round(along(curves[curves.length - 1]![1], size) * (scale / 2));
  for (let i = 1; i < curves.length; i += 1) {
    const [upperScale, upperTable] = curves[i]!;
    if (scale <= upperScale) {
      const [lowerScale, lowerTable] = curves[i - 1]!;
      const t = (scale - lowerScale) / (upperScale - lowerScale);
      const low = along(lowerTable, size);
      return round(low + (along(upperTable, size) - low) * t);
    }
  }
  return round(size);
}
