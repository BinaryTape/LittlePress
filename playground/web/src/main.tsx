import React, { lazy, Suspense, useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import { PlaygroundApp } from "./playground/PlaygroundApp";
import { AtlasApp } from "./atlas/AtlasApp";
import { DocsBoundary } from "./docs/DocsBoundary";
// The docs bring their compiled pages with them; only /docs loads them.
const DocsApp = lazy(() => import("./docs/DocsApp").then((module) => ({ default: module.DocsApp })));
import { WorkspaceShell } from "./shared/WorkspaceChrome";
import { useInterfaceLanguage } from "./shared/useInterfaceLanguage";
import { useAppearanceClass } from "./shared/appearance";
import { navigateWorkspace } from "./shared/navigation";
import { workspacePreferences } from "./shared/workspacePreferences";
import { StudioTokenGate } from "./shared/StudioTokenGate";
import "./styles/tailwind.css";
import "./styles/global.css";

// A link from the website names its language (?lang=en or ?lang=zh-Hans). It becomes the interface
// language before the first render, so the page (and a #heading in the address) is laid out once,
// in that language; then the parameter leaves the address.
const address = new URL(window.location.href);
const named = address.searchParams.get("lang");
if (named !== null) {
  if (named === "en" || named === "zh-Hans") workspacePreferences.setInterfaceLanguage(named === "en" ? "en" : "zh");
  address.searchParams.delete("lang");
  window.history.replaceState(window.history.state, "", address);
}

function WorkspaceApp(): React.ReactElement {
  const language = useInterfaceLanguage();
  useEffect(() => { document.documentElement.lang = language === "zh" ? "zh-Hans" : "en"; }, [language]);
  useAppearanceClass();
  const [navigation, setNavigation] = useState(() => ({ url: new URL(window.location.href), id: 0 }));
  const { pathname: path } = navigation.url;
  useEffect(() => {
    const update = () => setNavigation(previous => ({ url: new URL(window.location.href), id: previous.id + 1 }));
    window.addEventListener("popstate", update);
    return () => window.removeEventListener("popstate", update);
  }, []);
  // Every other address, the root included, opens the Playground, which moves it to its own page.
  const current = /^\/atlas\/?$/.test(path) ? "atlas"
    : /^\/docs(?:\/|$)/.test(path) ? "docs" : "playground";
  return <div
    onClick={(event) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element).closest<HTMLAnchorElement>("a[href]");
      if (!anchor || anchor.target || anchor.hasAttribute("download")) return;
      const url = new URL(anchor.href);
      if (url.origin !== location.origin || !/^\/(?:playground(?:\/.*)?|atlas\/?|docs(?:\/.*)?|)$/.test(url.pathname)) return;
      // A link to a heading on the same page is the browser's to follow: it scrolls there.
      if (url.pathname === location.pathname && url.search === location.search && url.hash) return;
      event.preventDefault();
      navigateWorkspace(url.href);
    }}>
    <WorkspaceShell current={current} path={path}>
      {current === "atlas" ? <AtlasApp />
        : current === "docs" ? <DocsBoundary path={path}><Suspense fallback={null}><DocsApp path={path} /></Suspense></DocsBoundary>
        : <PlaygroundApp navigationId={navigation.id} />}
    </WorkspaceShell>
  </div>;
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode><StudioTokenGate><WorkspaceApp /></StudioTokenGate></React.StrictMode>
);
