import type { Period, Place } from "./cityWalkState";
export type DetailOutcome =
  | { status: "succeeded"; value: null }
  | { status: "cancelled" }
  | { status: "rejected"; code: "selection_changed" | "details_pending" };

type Pending = {
  place: Place;
  revision: number;
  signal: AbortSignal;
  resolve: (outcome: DetailOutcome) => void;
  abort: () => void;
  settled: boolean;
};

export class CityWalkConfirmation {
  private pending: Pending | null = null;
  private currentSelection: () => unknown;
  private currentRevision: () => number;
  private show: (place: Place | null) => void;
  private opened: (place: Place, period: Period) => void;

  constructor(options: {
    currentSelection: () => unknown;
    currentRevision: () => number;
    show: (place: Place | null) => void;
    opened: (place: Place, period: Period) => void;
  }) {
    this.currentSelection = options.currentSelection;
    this.currentRevision = options.currentRevision;
    this.show = options.show;
    this.opened = options.opened;
  }

  request(place: Place, signal: AbortSignal): Promise<DetailOutcome> {
    if (this.pending) return Promise.resolve({ status: "rejected", code: "details_pending" });
    if (this.currentSelection() !== place.id) return Promise.resolve({ status: "rejected", code: "selection_changed" });
    if (signal.aborted) return Promise.resolve({ status: "cancelled" });
    return new Promise(resolve => {
      const entry: Pending = {
        place, revision: this.currentRevision(), signal, resolve, settled: false,
        abort: () => { this.settle(entry, { status: "cancelled" }); },
      };
      this.pending = entry;
      signal.addEventListener("abort", entry.abort, { once: true });
      this.show(place);
    });
  }

  private settle(entry: Pending, outcome: DetailOutcome): void {
    if (entry.settled) return;
    entry.settled = true;
    entry.signal.removeEventListener("abort", entry.abort);
    if (this.pending === entry) {
      this.pending = null;
      this.show(null);
    }
    entry.resolve(outcome);
  }

  finish(confirmed: boolean, period: Period = "morning"): void {
    const entry = this.pending;
    if (!entry) return;
    const canOpen = confirmed && this.currentSelection() === entry.place.id && this.currentRevision() === entry.revision;
    if (canOpen) this.opened(entry.place, period);
    this.settle(entry, canOpen ? { status: "succeeded", value: null } : { status: "cancelled" });
  }

  cancel(): void { this.finish(false); }
}
