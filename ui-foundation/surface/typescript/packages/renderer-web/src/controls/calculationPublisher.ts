/**
 * The snapshot publication policy for a calculation surface, kept outside React so the
 * equality-before-setter rule is testable without a renderer.
 *
 * React 18 keeps an equal updater queued and can replay it against an older base state, which
 * schedules another commit — the loop that made typing into a surface with calculations take the
 * page down. Comparing *before* calling the setter is what breaks that loop.
 */
export interface CalculationSnapshot {
  surfaceId: string | null;
  snapshot: string;
}

/** Returns `previous` itself when nothing changed, so the caller can skip the setter. */
export function calculationSnapshotFor(
  previous: CalculationSnapshot,
  surfaceId: string | null,
  snapshot: string,
): CalculationSnapshot {
  return previous.surfaceId === surfaceId && previous.snapshot === snapshot
    ? previous
    : { surfaceId, snapshot };
}
