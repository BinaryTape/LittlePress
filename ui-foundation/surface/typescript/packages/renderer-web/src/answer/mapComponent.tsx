import { Component, useCallback, useEffect, useMemo, useState } from "react";
import type { ErrorInfo, ReactNode } from "react";
import { isRecord, type A2uiComponent } from "../core/messages.ts";
import { resolveValue } from "../core/binding.ts";
import { isChineseLanguage, surfaceLanguage } from "../controls/fieldMessages.ts";
import { surfaceIsStreaming } from "../controls/actionDispatch.ts";
import {
  actionHandler,
  type ComponentRenderer,
  type MapAdapterProps,
  type MapPlace,
  type MapPlaceGroup,
  type RenderContext,
} from "../core/context.ts";
import { withFallback } from "../core/component-support.tsx";
import { LucideIcon } from "../core/LucideIcon.tsx";
import { nfcKey, validDisplayText, validLinkUrl, validStableId } from "./hostValues.ts";

export const MAX_MAP_PLACES = 50;

export function isSafeMapUrl(value: unknown): value is string {
  return validLinkUrl(value) !== null;
}

export function normalizeMapPlaces(raw: unknown): MapPlace[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_MAP_PLACES) return [];
  const seenNfcIds = new Set<string>();
  const places: MapPlace[] = [];
  for (const item of raw) {
    if (!isRecord(item)) return [];
    const id = validStableId(item.id, 120);
    if (id === null) return [];
    const nfcId = nfcKey(id);
    if (seenNfcIds.has(nfcId)) return [];
    const rawName = validDisplayText(item.name, 200);
    if (rawName === null) return [];
    const name = rawName.trim();
    const lat = item.lat;
    const lng = item.lng;
    if (typeof lat !== "number" || !Number.isFinite(lat) || lat < -90 || lat > 90) return [];
    if (typeof lng !== "number" || !Number.isFinite(lng) || lng < -180 || lng > 180) return [];
    seenNfcIds.add(nfcId);

    const place: MapPlace = { id, name, lat, lng };
    const rawAddress = validDisplayText(item.address, 300);
    if (rawAddress !== null) {
      place.address = rawAddress.trim();
    }
    if (typeof item.day === "number" && Number.isInteger(item.day) && item.day >= 1 && item.day <= 365) {
      place.day = item.day;
    } else {
      const rawDay = validDisplayText(item.day, 80);
      if (rawDay !== null) {
        place.day = rawDay.trim();
      }
    }
    if (typeof item.order === "number" && Number.isInteger(item.order) && item.order >= 1 && item.order <= 1000) {
      place.order = item.order;
    }
    const safeUrl = validLinkUrl(item.url);
    if (safeUrl !== null) {
      place.url = safeUrl;
    }
    places.push(place);
  }
  return places;
}

function sortByOrder(entries: readonly { place: MapPlace; index: number }[]): MapPlace[] {
  return [...entries]
    .sort((a, b) => {
      const aHas = typeof a.place.order === "number";
      const bHas = typeof b.place.order === "number";
      if (aHas && bHas && a.place.order !== b.place.order) return a.place.order! - b.place.order!;
      if (aHas !== bHas) return aHas ? -1 : 1;
      return a.index - b.index;
    })
    .map((entry) => entry.place);
}

export function groupMapPlaces(places: readonly MapPlace[], chinese: boolean): MapPlaceGroup[] {
  const hasDay = places.some((place) => place.day !== undefined);
  if (!hasDay) {
    return [{
      key: "all",
      label: null,
      places: sortByOrder(places.map((place, index) => ({ place, index }))),
    }];
  }
  const buckets = new Map<string, { label: string; items: { place: MapPlace; index: number }[] }>();
  const ungrouped: { place: MapPlace; index: number }[] = [];
  places.forEach((place, index) => {
    if (place.day === undefined) {
      ungrouped.push({ place, index });
      return;
    }
    const key = typeof place.day === "number" ? `day:${place.day}` : `label:${place.day}`;
    const label = typeof place.day === "number"
      ? (chinese ? `第 ${place.day} 天` : `Day ${place.day}`)
      : place.day;
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.items.push({ place, index });
    } else {
      buckets.set(key, { label, items: [{ place, index }] });
    }
  });
  const groups: MapPlaceGroup[] = [...buckets.entries()].map(([key, bucket]) => ({
    key,
    label: bucket.label,
    places: sortByOrder(bucket.items),
  }));
  if (ungrouped.length > 0) {
    groups.push({
      key: "other",
      label: chinese ? "其他地点" : "Other places",
      places: sortByOrder(ungrouped),
    });
  }
  return groups;
}

type BoundaryProps = {
  resetKey: string;
  onError: () => void;
  children: ReactNode;
};

type BoundaryState = {
  failed: boolean;
  resetKey: string;
};

class MapAdapterBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { failed: false, resetKey: this.props.resetKey };

  static getDerivedStateFromError(): Partial<BoundaryState> {
    return { failed: true };
  }

  static getDerivedStateFromProps(props: BoundaryProps, state: BoundaryState): Partial<BoundaryState> | null {
    if (props.resetKey !== state.resetKey) {
      return { failed: false, resetKey: props.resetKey };
    }
    return null;
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    this.props.onError();
  }

  render() {
    if (this.state.failed) return null;
    return this.props.children;
  }
}

function MapAdapterHost({
  renderMap,
  adapterProps,
}: {
  renderMap: (props: MapAdapterProps) => ReactNode;
  adapterProps: MapAdapterProps;
}) {
  const rendered = renderMap(adapterProps);
  if (rendered === null || rendered === undefined || rendered === false) return null;
  return (
    <div className="lp-map-adapter" data-map-adapter="mounted">
      {rendered}
    </div>
  );
}

function MapBlock({
  component,
  context,
  places,
}: {
  component: A2uiComponent;
  context: RenderContext;
  places: readonly MapPlace[];
}) {
  const zh = isChineseLanguage(surfaceLanguage(context.state?.rendererHints));
  const isStreaming = surfaceIsStreaming(context.state) || component.streaming === true;
  const [selectedPlaceId, setSelectedPlaceId] = useState<string | null>(null);
  const [adapterFailed, setAdapterFailed] = useState(false);

  const title = typeof component.title === "string" && component.title.trim() ? component.title.trim() : undefined;
  const caption = typeof component.caption === "string" && component.caption.trim() ? component.caption.trim() : undefined;
  const connectRoute = component.connectRoute === true;
  const groups = useMemo(() => groupMapPlaces(places, zh), [places, zh]);

  useEffect(() => {
    if (selectedPlaceId && !places.some((place) => place.id === selectedPlaceId)) {
      setSelectedPlaceId(null);
    }
  }, [places, selectedPlaceId]);

  useEffect(() => {
    setAdapterFailed(false);
  }, [component.id, context.renderMap]);

  const handleFail = useCallback((_reason?: string) => {
    setAdapterFailed(true);
  }, []);

  const openPlaceUrl = useCallback((place: MapPlace) => {
    if (!place.url || isStreaming) return;
    const handler = actionHandler(
      { functionCall: { call: "openUrl", args: { url: place.url } } },
      component,
      context,
      {},
      `places/${place.id}/open`,
    );
    if (handler && !handler.disabled) handler();
  }, [component, context, isStreaming]);

  const shouldMountAdapter = Boolean(context.renderMap) && !isStreaming && !adapterFailed;
  const mapMode = shouldMountAdapter
    ? "adapter"
    : isStreaming
      ? "streaming"
      : adapterFailed
        ? "fallback"
        : "list";

  const adapterProps: MapAdapterProps = {
    componentId: component.id,
    title,
    places,
    groups,
    connectRoute,
    selectedPlaceId,
    onSelectPlace: setSelectedPlaceId,
    onOpenUrl: openPlaceUrl,
    onFail: handleFail,
  };

  return (
    <section
      className="lp-map"
      data-a2ui-component={component.component}
      data-map-mode={mapMode}
      data-streaming={isStreaming ? "true" : undefined}
      aria-label={title ?? (zh ? "地点列表" : "Places")}
    >
      {title ? <h3 className="lp-map-title">{title}</h3> : null}

      {shouldMountAdapter && context.renderMap ? (
        <MapAdapterBoundary
          resetKey={`${component.id}:${places.map((p) => p.id).join(",")}`}
          onError={handleFail}
        >
          <MapAdapterHost renderMap={context.renderMap} adapterProps={adapterProps} />
        </MapAdapterBoundary>
      ) : null}

      <div className="lp-map-groups">
        {groups.map((group) => (
          <div key={group.key} className="lp-map-group" data-map-group={group.key}>
            {group.label ? <p className="lp-map-day">{group.label}</p> : null}
            <ol className="lp-map-list">
              {group.places.map((place, index) => {
                const selected = selectedPlaceId === place.id;
                const badgeNumber = place.order ?? index + 1;
                const openHandler = place.url && !isStreaming
                  ? actionHandler(
                    { functionCall: { call: "openUrl", args: { url: place.url } } },
                    component,
                    context,
                    {},
                    `places/${place.id}/open`,
                  )
                  : undefined;
                const openDisabled = !openHandler || openHandler.disabled === true;
                return (
                  <li
                    key={place.id}
                    className="lp-map-item"
                    data-place-id={place.id}
                    data-selected={selected ? "true" : undefined}
                  >
                    <button
                      type="button"
                      className="lp-map-row"
                      aria-pressed={selected}
                      disabled={isStreaming}
                      onClick={() => {
                        if (isStreaming) return;
                        setSelectedPlaceId((current) => (current === place.id ? null : place.id));
                      }}
                    >
                      <span className="lp-map-index" aria-hidden="true">{badgeNumber}</span>
                      <span className="lp-map-copy">
                        <span className="lp-map-name">{place.name}</span>
                        {place.address ? <span className="lp-map-address">{place.address}</span> : null}
                      </span>
                    </button>
                    {place.url ? (
                      <button
                        type="button"
                        className="lp-map-open"
                        data-action-key={`places/${place.id}/open`}
                        disabled={openDisabled}
                        aria-label={`${zh ? "打开" : "Open"} ${place.name}`}
                        onClick={() => {
                          if (!openDisabled) openHandler?.();
                        }}
                      >
                        <span>{zh ? "打开" : "Open"}</span>
                        <LucideIcon name="external-link" size="sm" decorative />
                      </button>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          </div>
        ))}
      </div>

      {caption ? <p className="lp-map-caption">{caption}</p> : null}
    </section>
  );
}

export const renderMap: ComponentRenderer = (component, context) => {
  const resolved = resolveValue(component.places, context.binding, context.valueFunctions);
  const places = normalizeMapPlaces(resolved);
  return withFallback(component, places.length > 0, (
    <MapBlock component={component} context={context} places={places} />
  ));
};
