package ai.littlepress.sdk.compose.atlas

import ai.littlepress.sdk.compose.a2ui.StaticComponentRenderer
import ai.littlepress.sdk.compose.a2ui.atlasStaticComponents

/**
 * The Atlas compositions every default entry point draws, keyed by the generated
 * [atlasStaticComponents]. They are built in, like Foundation's primitives: a Host
 * extension may not register one of these names (see `mergeStaticExtensions`).
 * Renderers consume only the resolved-node API a Host extension also sees.
 */
internal val atlasStaticRenderers: Map<String, StaticComponentRenderer> = mapOf(
    "MetricStrip_MetricRow" to Metrics,
    "BenefitList_StepFlow" to Steps,
    "ComparisonTable_Default" to Comparison,
    "InsightChart_BarChart" to SeriesBars,
    "InsightChart_LineChart" to SeriesLines,
    "InsightChart_AreaChart" to Areas,
    "InsightChart_PieChart" to Shares,
    "InsightChart_ScatterChart" to ScatterChart,
    "InsightChart_RadialBarChart" to Rings,
    "InsightChart_RadarInsightChart" to Radar,
    "InsightChart_QuadrantMap" to Scatter,
    "InsightChart_DivergingBarChart" to DivergingBars,
    "BenefitList_ChecklistCard" to ChecklistCard,
    "BenefitList_TermDeck" to TermDeck,
    "InsightCard_Default" to InsightCard,
    "LPListRow_ChapterTimeline" to ChapterTimeline,
    "SourcesPanel_Default" to SourcesPanel,
    "CtaBlock_StoryEndCard" to StoryEndCard,
    "CtaBlock_ShareCta" to ShareCta,
    "LedeParagraph_EditorialLede" to EditorialLede,
    "BodySection_BodyProse" to BodyProse,
    "BodySection_NumberedSection" to NumberedSection,
    "PullQuote_PullQuote" to PullQuote,
    "PullQuote_QuoteWall" to QuoteWall,
    "TranscriptExcerpt_Default" to TranscriptExcerpt,
    "PageHero_ArticleHeader" to PageHero,
    "PageHero_StoryCover" to PageHero,
    "EditorialImage_FeatureImage" to FeatureImage,
    "MediaGallery_MediaGallery" to MediaGallery,
)
