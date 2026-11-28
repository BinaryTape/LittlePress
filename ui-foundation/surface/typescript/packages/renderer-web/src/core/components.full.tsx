import type { A2uiJsonObject } from "./foundation.ts";
import type { RendererRegistry } from "./runtime.tsx";
import {
  renderBodyProse,
  renderFeatureImage,
  renderLede,
  renderArticleHeader,
  renderMediaGallery,
  renderNumberedSection,
  renderPullQuote,
  renderQuoteWall,
  renderStoryCover,
  renderTranscriptExcerpt,
} from "./components/content.tsx";
import {
  renderChapterTimeline,
  renderChecklistCard,
  renderInsightCard,
  renderMetricRow,
  renderSourcesPanel,
  renderStepFlow,
  renderTermDeck,
} from "./components/cards.tsx";
import {
  renderAreaChart,
  renderComparisonTable,
  renderDivergingBarChart,
  renderPieChart,
  renderScatterChart,
  renderRadialBarChart,
  renderQuadrantMap,
  renderRadarInsightChart,
  renderBarChart,
  renderLineChart,
} from "./components/charts.tsx";
import {
  renderShareCta,
  renderStoryEndCard,
} from "./components/actions.tsx";

/**
 * The single Atlas semantic registry entry.
 *
 * Renderers live with their semantic family. Component identifiers remain the
 * canonical catalog identifiers consumed by Foundation and host applications.
 */
export const semanticRendererRegistry: RendererRegistry = Object.freeze({
  PageHero_ArticleHeader: renderArticleHeader,
  PageHero_StoryCover: renderStoryCover,
  LedeParagraph_EditorialLede: renderLede,
  BodySection_BodyProse: renderBodyProse,
  PullQuote_PullQuote: renderPullQuote,
  EditorialImage_FeatureImage: renderFeatureImage,
  BenefitList_ChecklistCard: renderChecklistCard,
  MetricStrip_MetricRow: renderMetricRow,
  SourcesPanel_Default: renderSourcesPanel,
  LPListRow_ChapterTimeline: renderChapterTimeline,
  CtaBlock_ShareCta: renderShareCta,
  CtaBlock_StoryEndCard: renderStoryEndCard,
  BodySection_NumberedSection: renderNumberedSection,
  BenefitList_TermDeck: renderTermDeck,
  PullQuote_QuoteWall: renderQuoteWall,
  MediaGallery_MediaGallery: renderMediaGallery,
  InsightCard_Default: renderInsightCard,
  TranscriptExcerpt_Default: renderTranscriptExcerpt,
  InsightChart_BarChart: renderBarChart,
  InsightChart_LineChart: renderLineChart,
  InsightChart_AreaChart: renderAreaChart,
  InsightChart_PieChart: renderPieChart,
  InsightChart_ScatterChart: renderScatterChart,
  InsightChart_RadialBarChart: renderRadialBarChart,
  InsightChart_RadarInsightChart: renderRadarInsightChart,
  InsightChart_QuadrantMap: renderQuadrantMap,
  InsightChart_DivergingBarChart: renderDivergingBarChart,
  ComparisonTable_Default: renderComparisonTable,
  BenefitList_StepFlow: renderStepFlow,
});

export type { A2uiJsonObject };
