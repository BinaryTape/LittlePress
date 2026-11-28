/**
 * The Playground's pages, one level, in the order the picker lists them. Widget and Report keep the
 * addresses they have always had; Answer plays a whole Markdown answer; Aegis has a live assistant
 * and fixed examples.
 */
export const playgroundRoutes = [
  { id: "widget", label: "Widget", path: "/playground/flow/chat-widget" },
  { id: "answer", label: "LP-MDX", path: "/playground/flow/chat-answer" },
  { id: "report", label: "Report", path: "/playground/flow/report" },
  { id: "aegis", label: "Aegis", path: "/playground/aegis" },
] as const;

export const relationshipGraphPath = "/playground/flow/chat-widget/relationship-graph";
const relationshipGraphRoute = { ...playgroundRoutes[0], path: relationshipGraphPath } as const;
export type PlaygroundRoute = (typeof playgroundRoutes)[number] | typeof relationshipGraphRoute;
export type PlaygroundRouteId = PlaygroundRoute["id"];

const defaultRoute = playgroundRoutes[0];

export function resolvePlaygroundRoute(pathname: string, _search = ""): PlaygroundRoute {
  const normalizedPath = pathname.length > 1 ? pathname.replace(/\/$/, "") : pathname;
  if (normalizedPath === relationshipGraphPath) return relationshipGraphRoute;
  const matched = playgroundRoutes.find((route) => route.path === normalizedPath);
  if (matched) return matched;
  return defaultRoute;
}

export function canonicalPlaygroundUrl(route: PlaygroundRoute, href: string): string {
  const url = new URL(href);
  url.pathname = route.path;
  return `${url.pathname}${url.search}${url.hash}`;
}
