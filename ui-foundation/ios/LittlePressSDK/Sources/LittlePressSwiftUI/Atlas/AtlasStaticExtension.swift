import Foundation
import LittlePressSurfaceSpec
#if canImport(UIKit)
import SwiftUI
import UIKit
#endif

/// Atlas combinations over Foundation's resolved nodes; no transport or protocol decoder.
///
/// Built in: `StaticSurfaceView` draws these names and reports their diagnostics by default, and
/// `atlasStaticComponents` (generated from the catalog) lists them. Hosts never inject them.
enum AtlasStaticExtension {
    #if canImport(UIKit)
    @available(iOS 18.0, *)
    @MainActor static var builders: [String: StaticComponentBuilder] {
        [
            "MetricStrip_MetricRow": { node, context in
                accessible(Metrics(node: node, items: records(node, keys: ["items"]), context: context), node: node)
            },
            "BenefitList_StepFlow": { node, context in
                accessible(Steps(node: node, items: Array(records(node, keys: ["items", "steps"]).prefix(stepFlowMaxSteps)), colors: context.colors), node: node)
            },
            "ComparisonTable_Default": { node, context in
                accessible(Comparison(node: node, items: records(node, keys: ["items", "rows"]), colors: context.colors,
                                      pillRadius: context.appearance.map { CGFloat(radiusFor(.pill, 999, $0)) }), node: node)
            },
            "InsightChart_BarChart": { node, context in
                guard let model = seriesModel(node) else { return AnyView(ChartFallbackView(node: node)) }
                return accessible(SeriesBarsView(node: node, model: model, palette: palette(context)), node: node)
            },
            "InsightChart_LineChart": { node, context in
                guard let model = seriesModel(node), model.labels.count >= 2 else {
                    return AnyView(ChartFallbackView(node: node))
                }
                return accessible(SeriesLineView(node: node, model: lineChartModel(model), palette: palette(context)), node: node)
            },
            "InsightChart_AreaChart": { node, context in
                let variant: AreaVariant = atlasText(node.props, "variant") == "stacked" ? .stacked : .overlay
                guard let base = seriesModel(node), base.labels.count >= 2 else {
                    return AnyView(ChartFallbackView(node: node))
                }
                return accessible(AreaChartView(node: node, model: areaChartModel(base, variant),
                                                variant: variant, palette: palette(context)), node: node)
            },
            "InsightChart_PieChart": { node, context in
                guard let model = seriesModel(node) else { return AnyView(ChartFallbackView(node: node)) }
                let slices = pieSlices(model, donut: atlasText(node.props, "variant") == "donut")
                guard !slices.isEmpty else { return AnyView(ChartFallbackView(node: node)) }
                return accessible(SharesView(node: node, model: model, slices: slices, palette: palette(context)), node: node)
            },
            "InsightChart_ScatterChart": { node, context in
                guard let model = scatterModel(node) else { return AnyView(ChartFallbackView(node: node)) }
                return accessible(ScatterChartView(node: node, model: model, palette: palette(context)), node: node)
            },
            "InsightChart_RadialBarChart": { node, context in
                guard let model = seriesModel(node) else { return AnyView(ChartFallbackView(node: node)) }
                let tracks = radialTracks(model)
                guard !tracks.isEmpty else { return AnyView(ChartFallbackView(node: node)) }
                return accessible(RingsView(node: node, model: model, tracks: tracks, palette: palette(context)), node: node)
            },
            "InsightChart_RadarInsightChart": { node, context in
                guard let model = seriesModel(node), model.labels.count >= 3 else {
                    return AnyView(ChartFallbackView(node: node))
                }
                return accessible(RadarView(node: node, model: model, palette: palette(context)), node: node)
            },
            "InsightChart_QuadrantMap": { node, context in
                guard let model = seriesModel(node) else { return AnyView(ChartFallbackView(node: node)) }
                let points = scatterPoints(model, scatterPlot)
                guard !points.isEmpty else { return AnyView(ChartFallbackView(node: node)) }
                return accessible(ScatterView(node: node, model: model, points: points, palette: palette(context)), node: node)
            },
            "InsightChart_DivergingBarChart": { node, context in
                let surfaceRadius = CGFloat(radiusFor(.surface, 8, context.appearance))
                guard let model = readDivergingBarModel(node.props) else {
                    return accessible(AtlasFallbackView<EmptyView>(node: node, colors: context.colors, surfaceRadius: surfaceRadius, appearance: context.appearance, degraded: nil), node: node)
                }
                return accessible(DivergingBarsView(node: node, model: model, colors: context.colors, appearance: context.appearance), node: node)
            },
            "BenefitList_ChecklistCard": editorialBuilder,
            "BenefitList_TermDeck": editorialBuilder,
            "InsightCard_Default": editorialBuilder,
            "LPListRow_ChapterTimeline": editorialBuilder,
            "SourcesPanel_Default": editorialBuilder,
            "CtaBlock_StoryEndCard": { node, context in
                accessible(StoryEndCardView(node: node, context: context), node: node)
            },
            "CtaBlock_ShareCta": { node, context in
                accessible(ShareCtaView(node: node, context: context), node: node)
            },
            "LedeParagraph_EditorialLede": { node, context in
                accessible(EditorialLedeView(node: node, context: context), node: node)
            },
            "BodySection_BodyProse": { node, context in
                accessible(BodyProseView(node: node, context: context), node: node)
            },
            "BodySection_NumberedSection": { node, context in
                accessible(NumberedSectionView(node: node, context: context), node: node)
            },
            "PullQuote_PullQuote": { node, context in
                accessible(PullQuoteView(node: node, context: context), node: node)
            },
            "PullQuote_QuoteWall": { node, context in
                accessible(QuoteWallView(node: node, context: context), node: node)
            },
            "TranscriptExcerpt_Default": { node, context in
                accessible(TranscriptExcerptView(node: node, context: context), node: node)
            },
            "PageHero_ArticleHeader": { node, context in AnyView(AtlasPageHeroView(node: node, context: context)) },
            "PageHero_StoryCover": { node, context in AnyView(AtlasPageHeroView(node: node, context: context)) },
            "EditorialImage_FeatureImage": { node, context in AnyView(AtlasFeatureImageView(node: node, context: context)) },
            "MediaGallery_MediaGallery": { node, context in AnyView(AtlasMediaGalleryView(node: node, context: context)) },
        ]
    }

    @available(iOS 18.0, *)
    @MainActor private static func editorialBuilder(_ node: StaticNode, _ context: StaticRenderContext) -> AnyView {
        AnyView(EditorialCardsView(node: node, context: context))
    }
    #endif

    /// The bound records plus the field names to read; the renderer never guesses either.
    @MainActor static func seriesModel(_ node: StaticNode) -> SeriesChartModel? {
        readSeriesChart(
            rows: records(node, keys: ["items", "series"]),
            labelField: atlasText(node.props, "labelField"),
            seriesFields: strings(node.props, "seriesFields"),
            seriesLabels: strings(node.props, "seriesLabels")
        )
    }

    /// A scatter chart reads the same props, with the label field holding each row's x.
    @MainActor static func scatterModel(_ node: StaticNode) -> ScatterChartModel? {
        readScatterChart(
            rows: records(node, keys: ["items", "series"]),
            labelField: atlasText(node.props, "labelField"),
            seriesFields: strings(node.props, "seriesFields"),
            seriesLabels: strings(node.props, "seriesLabels")
        )
    }

    #if canImport(UIKit)
    /// The surface's colour mode: the Host appearance's, else the Host's explicit choice, then the bundle's own mode.
    @available(iOS 18.0, *)
    @MainActor private static func palette(_ context: StaticRenderContext) -> SeriesPalette {
        SeriesPalette(colors: context.colors, dark: context.prefersDarkTheme)
    }
    #endif

    /// Every chart that names its own fields, so the property allow-list cannot be a fixed set of
    /// item keys: the rows carry whatever business fields the author bound.
    static let seriesChartComponents: Set<String> = [
        "InsightChart_BarChart", "InsightChart_LineChart", "InsightChart_AreaChart",
        "InsightChart_PieChart", "InsightChart_RadialBarChart", "InsightChart_RadarInsightChart",
        "InsightChart_QuadrantMap", "InsightChart_ScatterChart",
    ]

    /// Evaluate once before capture, independently of SwiftUI's body evaluation count.
    @MainActor static func diagnostics(node: StaticNode) -> [PreviewDiagnostic] {
        var result = node.children.flatMap { diagnostics(node: $0) }
        if let present = editorialContentPresent(node) ?? mediaContentPresent(node) {
            if !present {
                result.append(PreviewDiagnostic(code: "missing_content", componentId: node.id, message: "No bound content"))
            }
            return result
        }
        let supported: Set<String>
        let keys: [String]
        switch node.component {
        case "MetricStrip_MetricRow":
            supported = ["items", "heading", "title", "caption", "kicker", "unit"]; keys = ["items"]
        case "BenefitList_StepFlow":
            supported = ["items", "steps", "current", "headline", "body", "caption", "kicker", "titleField", "detailField", "stateField"]; keys = ["items", "steps"]
        case "ComparisonTable_Default":
            supported = ["items", "rows", "columns", "cols", "caption", "kicker", "label"]; keys = ["items", "rows"]
        case "InsightChart_BarChart":
            supported = ["items", "series", "heading", "title", "caption", "summary", "kicker", "unit",
                         "labelField", "seriesFields", "seriesLabels", "variant", "orientation"]; keys = ["items", "series"]
        case "InsightChart_LineChart":
            // S43 declares no variant or orientation, so writing one is worth reporting.
            supported = ["items", "series", "heading", "title", "caption", "summary", "kicker", "unit",
                         "labelField", "seriesFields", "seriesLabels"]; keys = ["items", "series"]
        case "InsightChart_AreaChart", "InsightChart_PieChart":
            // S44 takes overlay|stacked and S45 pie|donut, so both carry a variant.
            supported = ["items", "series", "heading", "title", "caption", "summary", "kicker", "unit",
                         "labelField", "seriesFields", "seriesLabels", "variant"]; keys = ["items", "series"]
        case "InsightChart_ScatterChart":
            // S47 has no variant; `xAxisLabel` names the x axis, `unit` the y values.
            supported = ["items", "series", "heading", "title", "caption", "summary", "kicker", "unit",
                         "labelField", "seriesFields", "seriesLabels", "xAxisLabel"]; keys = ["items", "series"]
        case "InsightChart_RadialBarChart":
            // S46 has no variant: one set of tracks, one unit, read against the largest value.
            supported = ["items", "series", "heading", "title", "caption", "summary", "kicker", "unit",
                         "labelField", "seriesFields", "seriesLabels"]; keys = ["items", "series"]
        case "InsightChart_RadarInsightChart":
            // S16's axes + values form left the contract on 2026-09-24, so writing one is reported.
            supported = ["items", "heading", "title", "label", "caption", "summary", "kicker", "unit",
                         "labelField", "seriesFields", "seriesLabels"]; keys = ["items"]
        case "InsightChart_QuadrantMap":
            // `unit` is accepted and read only by the data table: the two axes measure two things,
            // so it never names one of them.
            supported = ["items", "series", "heading", "title", "label", "caption", "summary", "kicker",
                         "unit", "labelField", "seriesFields", "seriesLabels", "variant"]; keys = ["items", "series"]
        case "InsightChart_DivergingBarChart":
            supported = ["items", "pairs", "poles", "heading", "title", "label", "caption", "kicker", "unit", "series", "value"]
            keys = ["items", "pairs"]
        case "CtaBlock_StoryEndCard":
            supported = ["headline", "result", "body", "label", "intent", "caption", "items", "kicker"]
            keys = []
        case "CtaBlock_ShareCta":
            supported = ["kicker", "title", "headline", "note", "body", "caption", "label", "intent", "items"]
            keys = []
        case "LedeParagraph_EditorialLede":
            supported = ["text", "dropcap", "attribution", "body", "caption", "emphasis", "heading", "items", "kicker", "label", "number", "title"]
            keys = []
        case "BodySection_BodyProse":
            supported = ["crosshead", "heading", "title", "paragraphs", "text", "body", "caption", "emphasis", "kicker", "label"]
            keys = []
        case "BodySection_NumberedSection":
            supported = ["number", "kicker", "title", "body", "attribution", "caption", "dropcap", "emphasis", "heading", "items", "label", "text"]
            keys = []
        case "PullQuote_PullQuote":
            supported = ["text", "attribution", "body", "caption", "dropcap", "emphasis", "heading", "items", "kicker", "label", "number", "title"]
            keys = []
        case "PullQuote_QuoteWall":
            supported = ["items", "quotes", "attribution", "body", "caption", "dropcap", "emphasis", "heading", "kicker", "label", "number", "text", "title"]
            keys = []
        case "TranscriptExcerpt_Default":
            supported = ["items", "turns", "attribution", "body", "caption", "dropcap", "emphasis", "heading", "kicker", "label", "number", "text", "title"]
            keys = []
        default: return result
        }
        let common: Set<String> = ["id", "component", "fallback", "accessibility"]
        for key in node.props.keys.sorted() where !supported.contains(key) && !common.contains(key) {
            let code = key.hasSuffix("Action") ? "static_action" : "unsupported_property"
            result.append(PreviewDiagnostic(code: code, componentId: node.id, message: "\(node.component).\(key) is not rendered in static SwiftUI preview"))
        }
        if let raw = node.props["accessibility"] {
            if let metadata = raw as? Record {
                for key in metadata.keys.sorted() where key != "label" {
                    result.append(PreviewDiagnostic(code: "unsupported_property", componentId: node.id,
                                                    message: "\(node.component).accessibility.\(key) is not rendered"))
                }
                if let rawLabel = metadata["label"], (rawLabel as? String)?.isEmpty != false {
                    result.append(PreviewDiagnostic(code: "invalid_accessibility", componentId: node.id,
                                                    message: "Accessibility label must be nonempty text"))
                }
            } else {
                result.append(PreviewDiagnostic(code: "invalid_accessibility", componentId: node.id,
                                                message: "Accessibility metadata must be an object"))
            }
        }
        if !node.children.isEmpty {
            result.append(PreviewDiagnostic(code: "unsupported_children", componentId: node.id, message: "Atlas data combinations do not render child nodes"))
        }
        switch node.component {
        case "InsightChart_DivergingBarChart":
            if readDivergingBarModel(node.props) == nil {
                result.append(PreviewDiagnostic(code: "missing_content", componentId: node.id, message: "No diverging bar chart pairs"))
            }
            return result
        case "CtaBlock_StoryEndCard":
            if firstNonEmptyText(node.props, "headline") == nil && firstNonEmptyText(node.props, "result") == nil && firstNonEmptyText(node.props, "body") == nil {
                result.append(PreviewDiagnostic(code: "missing_content", componentId: node.id, message: "StoryEndCard requires headline, result or body"))
            }
            return result
        case "CtaBlock_ShareCta":
            let title = firstNonEmptyText(node.props, "title", "headline")
            let hasShare = node.declaredActions.contains("shareAction") || node.actions["shareAction"] != nil
            if title == nil && !hasShare {
                result.append(PreviewDiagnostic(code: "missing_content", componentId: node.id, message: "ShareCta requires title or shareAction"))
            }
            return result
        case "LedeParagraph_EditorialLede":
            if firstNonEmptyText(node.props, "text") == nil {
                result.append(PreviewDiagnostic(code: "missing_content", componentId: node.id, message: "EditorialLede requires text"))
            }
            return result
        case "BodySection_BodyProse":
            if readBodyProseBlocks(node.props).isEmpty {
                result.append(PreviewDiagnostic(code: "missing_content", componentId: node.id, message: "BodyProse requires paragraphs or text"))
            }
            return result
        case "BodySection_NumberedSection":
            if firstNonEmptyText(node.props, "title") == nil && firstNonEmptyText(node.props, "body") == nil {
                result.append(PreviewDiagnostic(code: "missing_content", componentId: node.id, message: "NumberedSection requires title or body"))
            }
            return result
        case "PullQuote_PullQuote":
            if firstNonEmptyText(node.props, "text") == nil {
                result.append(PreviewDiagnostic(code: "missing_content", componentId: node.id, message: "PullQuote requires text"))
            }
            return result
        case "PullQuote_QuoteWall":
            if records(node, keys: ["items", "quotes"]).isEmpty {
                result.append(PreviewDiagnostic(code: "missing_content", componentId: node.id, message: "QuoteWall requires at least one quote"))
            }
            return result
        case "TranscriptExcerpt_Default":
            if records(node, keys: ["items", "turns"]).isEmpty {
                result.append(PreviewDiagnostic(code: "missing_content", componentId: node.id, message: "TranscriptExcerpt requires at least one turn"))
            }
            return result
        default:
            break
        }
        let items = records(node, keys: keys)
        if items.isEmpty {
            result.append(PreviewDiagnostic(code: "missing_content", componentId: node.id, message: "No chart or list data"))
        }
        // StepFlow may rename its title, detail, and state item fields.
        let renamed = ["titleField", "detailField", "stateField"].compactMap { node.props[$0] as? String }.filter { !$0.isEmpty }
        let titleField = (node.props["titleField"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        let seriesChart = Self.seriesChartComponents.contains(node.component)
        let labelKey = (node.props["labelField"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "label"
        let namedFields = strings(node.props, "seriesFields")
        var itemFields: Set<String>
        switch node.component {
        case "MetricStrip_MetricRow": itemFields = ["id", "label", "title", "name", "value", "emphasis", "icon"]
        case "BenefitList_StepFlow": itemFields = ["id", "label", "title", "name", "detail", "body", "description", "state"]
        case "ComparisonTable_Default": itemFields = ["id", "label", "title", "name", "cells"]
        default:
            // Every chart reads whatever fields the author named, so its rows carry business keys.
            // Every other key still has to be one the renderer draws.
            itemFields = ["id", labelKey]
            itemFields.formUnion(namedFields)
        }
        if node.component == "BenefitList_StepFlow" { itemFields.formUnion(renamed) }
        if seriesChart, namedFields.isEmpty {
            // No renderer works the series out from the row keys: their order is not reliable.
            result.append(PreviewDiagnostic(code: "missing_content", componentId: node.id,
                                            message: "\(node.component).seriesFields is required"))
        }
        for (index, item) in items.enumerated() {
            for key in item.keys.sorted() where !itemFields.contains(key) {
                // Without named fields nothing is drawn, so the missing list is reported once above.
                if seriesChart, namedFields.isEmpty { continue }
                result.append(PreviewDiagnostic(code: "unsupported_property", componentId: node.id,
                                                message: "\(node.component).items[\(index)].\(key) is not rendered"))
            }
            if seriesChart {
                if (atlasText(item, labelKey) ?? "").isEmpty, chartNumber(item, labelKey) == nil {
                    result.append(PreviewDiagnostic(code: "missing_content", componentId: node.id, message: "Item \(index) has no label"))
                }
                continue
            }
            if (titleField.map { atlasText(item, $0) ?? "" } ?? label(item)).isEmpty {
                result.append(PreviewDiagnostic(code: "missing_content", componentId: node.id, message: "Item \(index) has no label"))
            }
            if node.component == "MetricStrip_MetricRow", atlasText(item, "value") == nil {
                result.append(PreviewDiagnostic(code: "missing_content", componentId: node.id, message: "Metric \(index) has no value"))
            }
            if node.component == "MetricStrip_MetricRow", let icon = atlasText(item, "icon"),
               !LucideIcons.isRegistered(icon) {
                result.append(PreviewDiagnostic(code: "unsupported_icon", componentId: node.id, message: "Metric \(index) icon is not registered: \(icon)"))
            }
        }
        if seriesChart {
            // A row may leave a named field out, which the renderer draws as a gap; a field that
            // is present but not a number is a value the card can never show. A chart with no
            // named fields was already reported as missing them.
            // A scatter row may also hold `null` for a series it has no point in, and its x must be a
            // number: a row without one places no point at all.
            let scatter = node.component == "InsightChart_ScatterChart"
            let present = { (item: Record, field: String) in item[field] != nil && !(scatter && item[field] is NSNull) }
            if !namedFields.isEmpty,
               items.contains(where: { item in namedFields.contains { present(item, $0) && chartNumber(item, $0) == nil } })
                || (scatter ? items.contains { chartNumber($0, labelKey) == nil } || Self.scatterModel(node) == nil
                            : Self.seriesModel(node) == nil) {
                result.append(PreviewDiagnostic(code: "invalid_chart_value", componentId: node.id, message: "Chart values must be finite numbers"))
            }
        }
        if node.component == "ComparisonTable_Default" {
            let columns = node.props["columns"] as? [Record] ?? node.props["cols"] as? [Record] ?? []
            if columns.isEmpty || items.contains(where: { ($0["cells"] as? [Any])?.count != columns.count }) {
                result.append(PreviewDiagnostic(code: "invalid_table", componentId: node.id, message: "Table columns and row cell counts must match"))
            }
        }
        return result
    }
}
