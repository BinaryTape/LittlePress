import { rendererStylePacks } from "@littlepress/renderer-web";
import type { HomeCopy, HomeLanguage } from "./copy";

/*
 * The bookshop widget as a real A2UI surface: the same messages a LittlePress widget hands a host,
 * built from the page's copy so both languages match the rest of the page. It is drawn by the
 * complete Web renderer (`@littlepress/renderer-web`), so each style pack shows its own metric
 * strip, bar chart, note and button rather than a recoloured copy.
 *
 * The values are the example week's; the bar chart reads the numbers, never text.
 */

export function bookshopSurface(copy: HomeCopy, language: HomeLanguage) {
  const widget = copy.compare.widget;
  const sales = copy.report.sales;
  return {
    protocol: { version: "v1.0", schema: "agent_to_renderer", media_type: "application/a2ui+json" },
    messages: [
      {
        version: "v1.0",
        createSurface: {
          surfaceId: `home.fit.bookshop.${language}`,
          catalogId: "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
          sendDataModel: false,
          metadata: {
            extensions: {
              littlepress: {
                surfaceTitle: widget.title,
                surfaceType: "chat_widget",
                language: language === "zh" ? "zh-CN" : "en",
                stylePack: "neutral",
                mode: "light",
                flowModel: "widget",
                frame: "card",
                density: "standard",
              },
            },
          },
          components: [
            { id: "root", component: "LPStack_Default", axis: "vertical", gap: "md", align: "stretch", justify: "start", wrap: false, children: ["title", "metrics", "chart", "note", "actions"] },
            { id: "title", component: "LPText_Default", role: "title", text: { path: "/data/title" } },
            { id: "metrics", component: "MetricStrip_MetricRow", items: { path: "/data/metrics" }, caption: { path: "/data/changes" } },
            {
              id: "chart",
              component: "InsightChart_BarChart",
              items: { path: "/data/sections" },
              labelField: "section",
              seriesFields: ["thisWeek", "lastWeek"],
              seriesLabels: sales.legend,
              variant: "grouped",
              orientation: "horizontal",
              title: sales.title,
              accessibility: { label: sales.title },
            },
            { id: "note", component: "LPCard_Default", tone: "tonal", padding: "compact", children: ["noteText"] },
            { id: "noteText", component: "LPText_Default", role: "body", text: { path: "/data/note" } },
            { id: "actions", component: "LPStack_Default", axis: "horizontal", gap: "sm", align: "center", justify: "start", wrap: true, children: ["write"] },
            { id: "write", component: "LPButton_Default", label: widget.action, intent: "accent", tapAction: { event: { name: "report.write" } } },
          ],
          dataModel: {
            data: {
              title: widget.title,
              metrics: widget.metrics.map((metric, i) => ({ id: `metric-${i}`, label: metric.label, value: metric.value, ...(i === 0 ? { emphasis: "primary" } : {}) })),
              changes: widget.metrics.map((metric) => `${metric.label} ${metric.change}`).join(" · "),
              sections: sales.groups.map((group) => ({ section: group.label, thisWeek: group.current, lastWeek: group.previous })),
              note: widget.note,
            },
          },
        },
      },
    ],
  };
}

/** The renderer's style packs, in its own order. */
export const packs = rendererStylePacks;
