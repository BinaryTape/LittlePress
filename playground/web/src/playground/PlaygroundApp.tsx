import { useEffect } from "react";
import { ChatPlaygroundApp } from "./flow/widget/ChatPlaygroundApp";
import { AnswerWorkspace } from "./answer/AnswerWorkspace";
import { RelationshipGraphExample } from "./flow/widget/relationshipGraph/RelationshipGraphExample";
import { ReportPlaygroundApp } from "./flow/report/ReportPlaygroundApp";
import { AegisWorkspace } from "./aegis/AegisWorkspace";
import { InternalDiagnosticsProvider } from "./diagnostics/DiagnosticView";
import { canonicalPlaygroundUrl, resolvePlaygroundRoute, relationshipGraphPath } from "./playgroundRoutes";

export function PlaygroundApp({ navigationId }: { navigationId: number }) {
  const pathname = window.location.pathname;
  const search = window.location.search;
  const route = resolvePlaygroundRoute(pathname, search);
  const requestedExample = new URLSearchParams(search).get("example");
  const aegisExample = pathname.replace(/\/$/, "") === "/playground/flow/relationships" ? "city-walk"
    : requestedExample === "city-walk" || requestedExample === "neon-breaker" || requestedExample === "snake" || requestedExample === "pelican" ? requestedExample : "assistant";

  useEffect(() => {
    const canonical = canonicalPlaygroundUrl(route, window.location.href);
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (canonical !== current) window.history.replaceState({}, "", canonical);
  }, [route, pathname, search]);

  return <InternalDiagnosticsProvider>
    {route.path === relationshipGraphPath ? <RelationshipGraphExample />
      : route.id === "widget" ? <ChatPlaygroundApp />
      : route.id === "answer" ? <AnswerWorkspace />
      : route.id === "report" ? <ReportPlaygroundApp />
        : <AegisWorkspace key={navigationId} example={aegisExample} />}
  </InternalDiagnosticsProvider>;
}
