import type { AegisState } from "@littlepress/ui-foundation-contracts/aegis-runtime";

export type Period = "morning" | "afternoon";
export type Place = {
  id: string; label: string; labelZh: string; kind: string; kindZh: string;
  duration: string; durationZh: string; hours: string; description: string; descriptionZh: string;
};
export type Stop = { placeId: string; period: Period };
const placeFields = ["id", "label", "labelZh", "kind", "kindZh", "duration", "durationZh", "hours", "description", "descriptionZh"] as const;
function isPlace(value: unknown): value is Place {
  return typeof value === "object" && value !== null && placeFields.every(key => key in value && typeof Reflect.get(value, key) === "string" && Reflect.get(value, key).trim().length > 0);
}

/** Host-owned facts and itinerary; the program can only propose a selection. */
export class CityWalkState {
  private state: AegisState = { revision: 0, inputs: { places: [], selectedPlaceId: null, itinerary: [] } };
  private initialized = false;
  private listeners = new Set<(state: AegisState) => void>();
  getSnapshot = () => this.state;
  getPlaces = (): Place[] => this.state.inputs.places as Place[];
  getItinerary = (): Stop[] => this.state.inputs.itinerary as Stop[];
  subscribe = (listener: (state: AegisState) => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  installInitial(value: unknown) {
    if (this.initialized) return;
    if (!value || typeof value !== "object" || !("revision" in value) || value.revision !== 0 || !("inputs" in value) || !value.inputs || typeof value.inputs !== "object") throw new Error("invalid_example_state");
    const inputs = value.inputs;
    if (!("places" in inputs) || !Array.isArray(inputs.places) || inputs.places.length !== 3 || !inputs.places.every(isPlace) || new Set(inputs.places.map(place => place.id)).size !== 3 || !("selectedPlaceId" in inputs) || !inputs.places.some(place => place.id === inputs.selectedPlaceId) || !("itinerary" in inputs) || !Array.isArray(inputs.itinerary) || inputs.itinerary.length) throw new Error("invalid_example_state");
    this.state = { revision: 0, inputs: { places: inputs.places, selectedPlaceId: inputs.selectedPlaceId, itinerary: [] } };
    this.initialized = true;
    this.publish();
  }
  private publish() { for (const listener of this.listeners) listener(this.state); }
  select(id: string | null) {
    if (id !== null && !this.getPlaces().some(place => place.id === id)) return;
    if (this.state.inputs.selectedPlaceId === id) return;
    this.state = { revision: this.state.revision + 1, inputs: { ...this.state.inputs, selectedPlaceId: id } };
    this.publish();
  }
  plan(id: string, period: Period) {
    if (this.state.inputs.selectedPlaceId !== id || !this.getPlaces().some(place => place.id === id) || !["morning", "afternoon"].includes(period)) throw new Error("plan_rejected");
    const stops = [...this.getItinerary().filter(stop => stop.placeId !== id), { placeId: id, period }];
    stops.sort((a, b) => Number(a.period === "afternoon") - Number(b.period === "afternoon"));
    this.state = { revision: this.state.revision + 1, inputs: { ...this.state.inputs, itinerary: stops } };
    this.publish();
  }
  commitOutput = (name: string, value: unknown, revision: number): AegisState => {
    if (name !== "selectedPlaceId" || revision !== this.state.revision || (value !== null && (typeof value !== "string" || !this.getPlaces().some(place => place.id === value)))) throw new Error("output_rejected");
    this.select(value);
    return this.state;
  };
}
