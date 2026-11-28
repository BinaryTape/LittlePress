import { LabApiClient, LabApiError, LatestRequestCoordinator } from "@littlepress/atlas-lab/api-client";
import { resolveBrowseRoute } from "@littlepress/atlas-lab/browse-navigation";
import type { Bootstrap, ComponentRecord } from "@littlepress/atlas-lab/types";
import { useCallback, useEffect, useRef, useState } from "react";
import { requireStudioToken } from "../shared/studioToken";
import { ATLAS_SERVICE } from "./atlasPreviewStyles";

/** What a hash asks for; browse filters are resolved once the navigation has loaded. */
export type AtlasRoute =
  | { kind: "browse"; hash: string }
  | { kind: "component"; id: string };

export const DEFAULT_HASH = "#/browse/all/components";

/** The design tokens links: a sheet over the page the reader was on, not a page of their own. */
export function isTokensHash(hash: string): boolean {
  return hash === "#/tokens" || hash === "#/design-tokens";
}

export function routeOf(hash: string): AtlasRoute | null {
  const component = /^#\/c\/([^/]+)$/.exec(hash);
  if (component) return { kind: "component", id: component[1] };
  // Browse pages, older links and the pages removed on 2026-09-19 all resolve to a component list.
  return hash.startsWith("#/") ? { kind: "browse", hash } : null;
}

/** The page the data on screen was read for. A browse page carries its resolved filters. */
export type AtlasPage =
  | { kind: "browse"; hash: string; filterIds: string[] }
  | { kind: "component"; hash: string; id: string };

export type AtlasLoaded = {
  page: AtlasPage;
  bootstrap: Bootstrap;
  /** Every component with its first demo; read on browse pages. */
  components: ComponentRecord[] | null;
  /** The open component with all its demos and reference docs. */
  detail: ComponentRecord | null;
};

export type AtlasDataState =
  | { status: "loading"; previous: AtlasLoaded | null; slow: boolean }
  | { status: "ready"; loaded: AtlasLoaded }
  /** `what`: a component id the catalog does not have, or a hash that is no page at all. */
  | { status: "not_found"; what: "page" | "component"; previous: AtlasLoaded | null }
  | { status: "failed"; code: string | null; statusCode: number; message: string; previous: AtlasLoaded | null }
  /** Atlas serves other devices and asked for the studio token; the page shows its prompt. */
  | { status: "locked" };

const api = new LabApiClient(window.fetch.bind(window), ATLAS_SERVICE);

function previousOf(state: AtlasDataState): AtlasLoaded | null {
  if (state.status === "ready") return state.loaded;
  return "previous" in state ? state.previous : null;
}

/**
 * Reads what a route needs from the Atlas service: the navigation and component index
 * (`/api/lab/bootstrap`) for every page, plus the component list on a browse page or the one
 * component on a detail page. A newer route cancels an older request, so a late answer never
 * replaces the page the reader moved to. The page on screen stays while the next one loads;
 * "loading" is only shown when it takes longer than 150 ms. Nothing is read again when only
 * the interface language changes. Atlas serving other devices asks for the studio token
 * (atlas/catalog/README.md); its 401 opens the same token prompt as the Playground's.
 */
export function useAtlasData(hash: string) {
  const [state, setState] = useState<AtlasDataState>({ status: "loading", previous: null, slow: false });
  const coordinator = useRef(new LatestRequestCoordinator());
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);

  useEffect(() => {
    const route = routeOf(hash);
    const request = coordinator.current.begin();
    setState((current) => ({ status: "loading", previous: previousOf(current), slow: false }));
    const slow = window.setTimeout(() => {
      if (request.isCurrent()) setState((current) => current.status === "loading" ? { ...current, slow: true } : current);
    }, 150);
    const unknown = (what: "page" | "component") => setState((current) => ({ status: "not_found", what, previous: previousOf(current) }));
    if (!route) {
      window.clearTimeout(slow);
      unknown("page");
      return () => window.clearTimeout(slow);
    }
    void (async () => {
      try {
        const [bootstrap, list, detail] = await Promise.all([
          api.bootstrap({ signal: request.signal }),
          route.kind === "browse" ? api.components({ signal: request.signal }) : Promise.resolve(null),
          route.kind === "component" ? api.component(route.id, { signal: request.signal }) : Promise.resolve(null),
        ]);
        if (!request.isCurrent()) return;
        let page: AtlasPage;
        if (route.kind === "browse") {
          const resolved = resolveBrowseRoute(route.hash, bootstrap.navigation);
          if (!resolved) { unknown("page"); return; }
          page = { kind: "browse", hash, filterIds: resolved.filterIds };
        } else {
          page = { kind: "component", hash, id: route.id };
        }
        setState({ status: "ready", loaded: { page, bootstrap, components: list, detail } });
      } catch (error) {
        if (!request.isCurrent() || (error instanceof Error && error.name === "AbortError")) return;
        if (error instanceof LabApiError && error.status === 404) {
          unknown(route.kind === "component" ? "component" : "page");
          return;
        }
        if (error instanceof LabApiError && error.status === 401) {
          setState({ status: "locked" });
          requireStudioToken();
          return;
        }
        setState((current) => ({
          status: "failed",
          code: error instanceof LabApiError ? error.code : null,
          statusCode: error instanceof LabApiError ? error.status : 0,
          message: error instanceof Error ? error.message : String(error),
          previous: previousOf(current),
        }));
      } finally {
        window.clearTimeout(slow);
      }
    })();
    return () => window.clearTimeout(slow);
  }, [hash, attempt]);

  return { state, retry };
}
