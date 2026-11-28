import { Component, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useUiText } from "../shared/useInterfaceLanguage";
import { WorkspaceRail } from "../shared/WorkspaceChrome";

/*
 * What the docs show when they fail. The docs' code loads only when /docs opens; if that fails (the
 * network dropped, or a newer release replaced the file an open tab asks for) the page says so and
 * offers a reload. Any other error says only that the page went wrong. An empty rail keeps the
 * layout, and on a narrow window it is the menu that still holds the language and Settings. Loaded
 * with the app, not with the docs; a new docs address tries again.
 */

type Failure = "load" | "error";

function Message({ failure }: { failure: Failure }) {
  const t = useUiText();
  return (
    <div className="grid min-h-workspace grid-cols-[260px_minmax(0,1fr)] narrow:grid-cols-1">
      <WorkspaceRail label={t("Docs", "文档")} className="border-r border-border bg-rail">{null}</WorkspaceRail>
      <main className="grid max-w-[620px] content-start justify-items-start gap-3 px-12 pt-20 narrow:px-5 narrow:pt-10">
        <h1 className="text-[22px] font-semibold tracking-tight text-ink">
          {failure === "load" ? t("The docs did not load.", "文档没有加载出来。") : t("Something went wrong on this docs page.", "这一页文档出错了。")}
        </h1>
        <p className="text-ink-soft">
          {failure === "load"
            ? t("The network may have dropped, or a newer version of the app is out.", "可能是网络断了，或者应用有了新版本。")
            : t("Reload the page, or open another page of the docs.", "重新加载试试，或者打开文档的其他页面。")}
        </p>
        <div className="flex flex-wrap items-center gap-4">
          <Button variant="outline" onClick={() => window.location.reload()}>{t("Reload", "重新加载")}</Button>
          {failure === "error" ? <a href="/docs" className="text-ink underline underline-offset-4">{t("Go to the docs' first page", "回到文档首页")}</a> : null}
        </div>
      </main>
    </div>
  );
}

export class DocsBoundary extends Component<{ path: string; children: ReactNode }, { failure: Failure | null }> {
  state: { failure: Failure | null } = { failure: null };

  static getDerivedStateFromError(error: unknown) {
    // What Chrome, Firefox and Safari say when a dynamic import cannot be fetched.
    const load = error instanceof Error && /dynamically imported module|importing a module script failed/i.test(error.message);
    return { failure: load ? "load" : "error" };
  }

  componentDidUpdate(previous: { path: string }) {
    if (this.state.failure && previous.path !== this.props.path) this.setState({ failure: null });
  }

  render() {
    return this.state.failure ? <Message failure={this.state.failure} /> : this.props.children;
  }
}
