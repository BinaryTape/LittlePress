import Foundation
import XCTest
import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

/// The Atlas compositions' diagnostics, table and step helpers, and catalog names. Everything here
/// except the builder lookups runs under `swift test` on the Mac; those need UIKit (a Simulator).
final class AtlasContractTests: XCTestCase {
    @MainActor func testAtlasContracts() throws { try AtlasContractChecks.run() }
}

enum AtlasContractChecks {
    @MainActor static func run() throws {
        let metrics = StaticNode(id: "metrics", component: "MetricStrip_MetricRow", props: [
            "id": "metrics", "items": [["label": "月度总额", "value": "$4,237.92", "emphasis": "primary"]],
        ])
        XCTAssert(AtlasStaticExtension.diagnostics(node: metrics).isEmpty, "Valid metric props must not be flagged")
        let unknown = StaticNode(id: "unknown", component: "MetricStrip_MetricRow", props: ["items": [["label": "A", "value": 1]], "customCSS": "hidden"])
        XCTAssert(AtlasStaticExtension.diagnostics(node: unknown).map(\.code) == ["unsupported_property"])
        let invalidChart = StaticNode(id: "chart", component: "InsightChart_LineChart", props: [
            "items": [["label": "A", "value": "not a number"]], "seriesFields": ["value"],
        ])
        XCTAssert(AtlasStaticExtension.diagnostics(node: invalidChart).contains { $0.code == "invalid_chart_value" })
        let invalidTable = StaticNode(id: "table", component: "ComparisonTable_Default", props: [
            "columns": [["label": "A"], ["label": "B"]], "items": [["label": "Row", "cells": [["value": "Only one"]]]],
        ])
        XCTAssert(AtlasStaticExtension.diagnostics(node: invalidTable).contains { $0.code == "invalid_table" })
        // Six columns with a prior-period value per cell (2026-09-23) are a valid table.
        let wideTable = StaticNode(id: "wide", component: "ComparisonTable_Default", props: [
            "columns": (1...6).map { ["label": "M\($0)"] },
            "items": [["label": "Search", "cells": (1...6).map { ["value": $0 * 10, "previous": $0 * 9] }]],
        ])
        XCTAssert(AtlasStaticExtension.diagnostics(node: wideTable).isEmpty, "A six-column table with previous values is valid")
        // A column is numeric only when every value present in it is a number: a missing cell does
        // not count against it, a numeric-looking string or a boolean does.
        let tableRows: [[String: Any]] = [
            ["label": "Search", "cells": [["value": 12.4, "previous": 11.8], ["value": "High"], ["value": 310], ["value": "3.1%"], ["value": true]] as [Any]],
            ["label": "Social", "cells": [["value": 8.9], ["value": "Low"], [String: Any](), ["value": 2]] as [Any]],
            ["label": "Email", "cells": [0, ["value": "Mid"]] as [Any]],
        ]
        XCTAssert(comparisonNumericColumns(tableRows, count: 6) == [true, false, true, false, false, false], "Numeric comparison columns")
        // A JSON number is printed the way a chart prints it; text is drawn exactly as written.
        XCTAssert(comparisonCellText(["value": 12400], "value") == "12,400" && comparisonCellText(["value": true], "value") == "true")
        XCTAssert(comparisonCellText(["value": -620], "value") == "\u{2212}620" && comparisonCellText(-1500, "value") == "\u{2212}1,500")
        XCTAssert(comparisonCellText(["value": 1234.5678], "value") == "1,234.5678", "no rounding")
        XCTAssert(comparisonCellText(["value": "12000"], "value") == "12000" && comparisonCellText(["value": "3.1%"], "value") == "3.1%")
        XCTAssert(comparisonCellText(["value": ""], "value") == nil && comparisonCellText(["value": 1], "previous") == nil)
        XCTAssert(comparisonCellText(["value": 12400, "previous": 11800], "previous") == "11,800")
        XCTAssert([["value": 1284], ["value": -98], ["value": "$48.2k"], [String: Any]()].map(metricValueText)
            == ["1,284", "\u{2212}98", "$48.2k", "—"], "a metric value prints numbers like a chart and text as written")
        // A header lines up with the values under it. The Flow Report sample writes its amounts as
        // text ("4,200", "−620"), so none of its columns is numeric: the values are centred, and the
        // header used to sit at the leading edge. One answer per column, for header and cells.
        let reportRows: [[String: Any]] = [
            ["label": "Organic", "cells": [["value": "4,200", "previous": "4,000"], ["value": 2320], ["value": "High"]] as [Any]],
            ["label": "Paid ads", "cells": [["value": "5,800"], ["value": -620], ["value": "Low"]] as [Any]],
        ]
        let reportNumeric = comparisonNumericColumns(reportRows, count: 3)
        XCTAssert(reportNumeric == [false, true, false])
        XCTAssert((0..<3).map { comparisonColumnAlignment(reportNumeric, $0) } == [.center, .end, .center],
                     "a column's header and cells share one alignment")
        XCTAssert(comparisonColumnAlignment(reportNumeric, 5) == .center)
        let tableCells: [Any] = [["value": 12400, "previous": 11800], ["value": "High", "highlight": true] as [String: Any]]
        XCTAssert(comparisonRowDescription(label: "Search", columns: ["Orders", "Fit"], cells: tableCells)
            == "Search. Orders: 12,400, previous: 11,800. Fit: High", "VoiceOver reads a row with its label and previous values")
        // Status cells take one of the six chip tones; anything else, the old `neutral` too, is drawn
        // without a tone. The words stay the cell's text, so the row VoiceOver reads still names the state.
        XCTAssert(comparisonCellTones == ["default", "accent", "info", "positive", "warning", "danger"])
        let toneCells: [Any] = [["value": "Submitted", "tone": "positive"], ["value": "Missing", "tone": "danger", "highlight": true] as [String: Any],
                                ["value": "Planned", "tone": "default"], ["value": "Exited", "tone": "success"],
                                ["value": "Paused", "tone": "neutral"], ["value": "Actual"], "Plain"]
        XCTAssert(toneCells.map(comparisonCellTone) == ["positive", "danger", "default", nil, nil, nil, nil], "cell tones")
        XCTAssert(comparisonRowDescription(label: "Harbor", columns: ["Data", "Status"], cells: Array(toneCells.prefix(2)))
            == "Harbor. Data: Submitted. Status: Missing", "a toned cell is read by its words")
        let toneTable = StaticNode(id: "tones", component: "ComparisonTable_Default", props: [
            "columns": [["label": "Data"]], "items": [["label": "Harbor", "cells": [["value": "Missing", "tone": "danger"]] as [Any]]],
        ])
        XCTAssert(AtlasStaticExtension.diagnostics(node: toneTable).isEmpty, "a toned cell is valid")
        // A column unit is drawn under the label and read with it: "Revenue (SGD)".
        XCTAssert(comparisonColumnUnit(["label": "Revenue", "unit": "SGD"]) == "SGD")
        XCTAssert(comparisonColumnUnit(["label": "Revenue", "unit": ""]) == nil && comparisonColumnUnit(["label": "Days", "unit": 3]) == nil
            && comparisonColumnUnit(["label": "Status"]) == nil)
        XCTAssert(comparisonColumnHeaderText("Revenue", unit: "SGD") == "Revenue (SGD)" && comparisonColumnHeaderText("Status", unit: nil) == "Status")
        let unitCells: [Any] = [["value": 12400, "previous": 11800], ["value": "Missing", "tone": "danger"]]
        XCTAssert(comparisonRowDescription(label: "Harbor", columns: [comparisonColumnHeaderText("Revenue", unit: "SGD"), "Status"], cells: unitCells)
            == "Harbor. Revenue (SGD): 12,400, previous: 11,800. Status: Missing", "VoiceOver reads the unit with the column name")
        let unitTable = StaticNode(id: "units", component: "ComparisonTable_Default", props: [
            "columns": [["label": "Revenue", "unit": "SGD"]], "items": [["label": "Harbor", "cells": [["value": 12400]] as [Any]]],
        ])
        XCTAssert(AtlasStaticExtension.diagnostics(node: unitTable).isEmpty, "a column unit is valid")
        let missing = StaticNode(id: "missing", component: "BenefitList_StepFlow", props: [:])
        let root = StaticNode(id: "root", component: "lp.stack", props: [:], children: [metrics, missing])
        XCTAssert(AtlasStaticExtension.diagnostics(node: root).map(\.componentId) == ["missing"], "Diagnostics must visit nested Atlas nodes")
        let emptyOther = StaticNode(id: "other", component: "lp.text", props: [:])
        XCTAssert(AtlasStaticExtension.diagnostics(node: emptyOther).isEmpty, "Foundation owns its own diagnostics")
        try checkCatalogPlatforms()
        #if canImport(UIKit)
        if #available(iOS 18.0, *) {
            for name in ["InsightChart_AreaChart", "InsightChart_PieChart", "InsightChart_RadialBarChart",
                         "InsightChart_RadarInsightChart", "InsightChart_QuadrantMap", "InsightChart_ScatterChart"] {
                XCTAssert(AtlasStaticExtension.builders[name] != nil, "\(name) must be drawn, not fall back")
            }
        }
        #endif
        // The multi-series charts read fields the author names, so their rows carry business keys.
        let seriesBar = StaticNode(id: "series-bar", component: "InsightChart_BarChart", props: [
            "items": [["label": "Paid search", "this_week": 4820, "last_week": 4110, "id": "serie_a"],
                      ["label": "Organic", "this_week": 3960, "last_week": 3840, "id": "serie_b"]],
            "labelField": "label", "seriesFields": ["this_week", "last_week"],
            "seriesLabels": ["This week", "Last week"], "unit": "sessions", "variant": "grouped",
            "title": "Sessions by channel",
        ])
        XCTAssert(AtlasStaticExtension.diagnostics(node: seriesBar).isEmpty, "Named chart fields are rendered")
        var strayProperty = seriesBar.props
        strayProperty["orientation"] = "horizontal"
        XCTAssert(AtlasStaticExtension.diagnostics(node: StaticNode(id: "sideways", component: seriesBar.component, props: strayProperty)).isEmpty)
        // S43 has no orientation, so writing one there is reported instead of silently dropped.
        let strayOnLine = StaticNode(id: "series-line", component: "InsightChart_LineChart", props: strayProperty)
        XCTAssert(AtlasStaticExtension.diagnostics(node: strayOnLine).contains {
            $0.code == "unsupported_property" && $0.message.contains("orientation")
        })
        var textValue = seriesBar.props
        textValue["items"] = [["label": "Paid search", "this_week": "lots", "last_week": 4110]]
        XCTAssert(AtlasStaticExtension.diagnostics(node: StaticNode(id: "bad", component: seriesBar.component, props: textValue)).contains {
            $0.code == "invalid_chart_value"
        }, "A named field that is not a number is a value the card can never show")
        var unknownField = seriesBar.props
        unknownField["items"] = [["label": "Paid search", "this_week": 4820, "last_week": 4110, "customCSS": "hidden"]]
        XCTAssert(AtlasStaticExtension.diagnostics(node: StaticNode(id: "extra", component: seriesBar.component, props: unknownField)).contains {
            $0.code == "unsupported_property" && $0.message.contains("customCSS")
        })
        // Icons come from Foundation's bundled Lucide geometry; Atlas only validates names.
        XCTAssert(LucideIcons.isRegistered("hospital") && LucideIcons.isRegistered("home"), "Canonical and alias names resolve")
        XCTAssert(!LucideIcons.isRegistered("unregistered-icon"))
        let unknownIcon = StaticNode(id: "icon", component: "MetricStrip_MetricRow", props: [
            "items": [["label": "Metric", "value": 1, "icon": "unregistered-icon"]],
        ])
        XCTAssert(AtlasStaticExtension.diagnostics(node: unknownIcon).contains { $0.code == "unsupported_icon" })
        let labeledChart = StaticNode(id: "accessible-chart", component: "InsightChart_LineChart", props: [
            "items": [["label": "January", "value": 1], ["label": "February", "value": 2]],
            "seriesFields": ["value"], "accessibility": ["label": "Monthly retention trend"],
        ])
        XCTAssert(AtlasStaticExtension.diagnostics(node: labeledChart).isEmpty)
        var unknownMetadata = labeledChart.props
        unknownMetadata["accessibility"] = ["label": "Retention", "arbitraryRole": "button"]
        let unsupportedMetadata = StaticNode(id: "metadata", component: labeledChart.component, props: unknownMetadata)
        XCTAssert(AtlasStaticExtension.diagnostics(node: unsupportedMetadata).contains {
            $0.code == "unsupported_property" && $0.message.contains("accessibility.arbitraryRole")
        })
        let renamedSteps = StaticNode(id: "steps", component: "BenefitList_StepFlow", props: [
            "items": [["event": "Opened", "at": "20:41"], ["event": "Escalated", "at": "10:15"]],
            "titleField": "event", "detailField": "at", "stateField": "phase",
        ])
        XCTAssert(AtlasStaticExtension.diagnostics(node: renamedSteps).isEmpty, "StepFlow field props are rendered")
        // The five charts added in this round read named fields too, so their rows carry business
        // keys and their own variant enums are accepted where the catalog declares one.
        let shares = StaticNode(id: "shares", component: "InsightChart_PieChart", props: [
            "items": [["label": "Arrived damaged", "requests": 186], ["label": "Wrong size", "requests": 142]],
            "labelField": "label", "seriesFields": ["requests"], "seriesLabels": ["Requests"],
            "unit": "requests", "variant": "donut", "title": "Refund reasons",
        ])
        XCTAssert(AtlasStaticExtension.diagnostics(node: shares).isEmpty, "Named share fields are rendered")
        let area = StaticNode(id: "area", component: "InsightChart_AreaChart", props: [
            "items": [["day": "09-14", "low": 26, "high": 4], ["day": "09-15", "low": 28, "high": 5],
                      ["day": "09-16", "low": 31, "high": 4]],
            "labelField": "day", "seriesFields": ["low", "high"], "seriesLabels": ["Low", "High"],
            "unit": "tickets", "variant": "stacked",
        ])
        XCTAssert(AtlasStaticExtension.diagnostics(node: area).isEmpty, "Named area fields are rendered")
        let rings = StaticNode(id: "rings", component: "InsightChart_RadialBarChart", props: [
            "items": [["label": "API", "spend": 812], ["label": "Storage", "spend": 540]],
            "labelField": "label", "seriesFields": ["spend"], "seriesLabels": ["Spend"], "unit": "USD",
        ])
        XCTAssert(AtlasStaticExtension.diagnostics(node: rings).isEmpty, "Named ring fields are rendered")
        // S46 has no variant, so writing one is reported instead of silently dropped.
        var ringVariant = rings.props
        ringVariant["variant"] = "donut"
        XCTAssert(AtlasStaticExtension.diagnostics(node: StaticNode(id: "ring-variant", component: rings.component, props: ringVariant)).contains {
            $0.code == "unsupported_property" && $0.message.contains("variant")
        })
        let radar = StaticNode(id: "radar", component: "InsightChart_RadarInsightChart", props: [
            "items": [["axis": "Price", "acme": 0.8], ["axis": "Support", "acme": 0.6],
                      ["axis": "Security", "acme": 0.9], ["axis": "Roadmap", "acme": 0.5],
                      ["axis": "Onboarding", "acme": 0.7]],
            "labelField": "axis", "seriesFields": ["acme"], "seriesLabels": ["Acme"], "title": "Vendor fit",
        ])
        XCTAssert(AtlasStaticExtension.diagnostics(node: radar).isEmpty, "Named radar fields are rendered")
        let unsupportedRadar = StaticNode(id: "unsupported-radar", component: "InsightChart_RadarInsightChart", props: [
            "axes": ["Price", "Support", "Security", "Roadmap", "Onboarding"], "values": [0.8, 0.6, 0.9, 0.5, 0.7],
        ])
        XCTAssert(AtlasStaticExtension.diagnostics(node: unsupportedRadar).contains {
            $0.code == "unsupported_property" && $0.message.contains("axes")
        })
        let scatter = StaticNode(id: "scatter", component: "InsightChart_QuadrantMap", props: [
            "items": [["label": "Bulk export", "effort": 2, "impact": 8], ["label": "SSO", "effort": 5, "impact": 9]],
            "labelField": "label", "seriesFields": ["effort", "impact"],
            "seriesLabels": ["Effort", "Impact"], "variant": "scatter",
        ])
        XCTAssert(AtlasStaticExtension.diagnostics(node: scatter).isEmpty, "Named scatter fields are rendered")
        // The scatter chart (S47): a numeric x in the label field, `xAxisLabel`, and a row that
        // leaves a series out (or writes null for it) has no point there, which is not an error.
        let scatterChart = StaticNode(id: "scatter-chart", component: "InsightChart_ScatterChart", props: [
            "items": [["km": 1.2, "bike": 14], ["km": 2.5, "bike": 19, "car": NSNull()], ["km": 6.8, "car": 24]],
            "labelField": "km", "seriesFields": ["bike", "car"], "seriesLabels": ["Bike", "Car"],
            "unit": "min", "xAxisLabel": "Distance (km)", "title": "Delivery time",
        ])
        XCTAssert(AtlasStaticExtension.diagnostics(node: scatterChart).isEmpty, "\(AtlasStaticExtension.diagnostics(node: scatterChart))")
        var scatterText = scatterChart.props
        scatterText["items"] = [["km": 1.2, "bike": "fast"], ["km": 2.5, "bike": 19]]
        XCTAssert(AtlasStaticExtension.diagnostics(node: StaticNode(id: "scatter-text", component: scatterChart.component, props: scatterText))
            .contains { $0.code == "invalid_chart_value" }, "a y that is text is a value the card can never show")
        var scatterX = scatterChart.props
        scatterX["items"] = [["km": "near", "bike": 14], ["km": 2.5, "bike": 19]]
        XCTAssert(AtlasStaticExtension.diagnostics(node: StaticNode(id: "scatter-x", component: scatterChart.component, props: scatterX))
            .contains { $0.code == "invalid_chart_value" }, "an x that is not a number places no point")
        var scatterVariant = scatterChart.props
        scatterVariant["variant"] = "quadrant"
        XCTAssert(AtlasStaticExtension.diagnostics(node: StaticNode(id: "scatter-variant", component: scatterChart.component, props: scatterVariant))
            .contains { $0.code == "unsupported_property" && $0.message.contains("variant") })
        // Every chart that names its series requires seriesFields (2026-09-24): without it the chart
        // falls back and the preview says why, instead of working the series out from the row keys.
        for component in ["InsightChart_BarChart", "InsightChart_LineChart", "InsightChart_AreaChart",
                          "InsightChart_PieChart", "InsightChart_RadialBarChart", "InsightChart_RadarInsightChart",
                          "InsightChart_QuadrantMap", "InsightChart_ScatterChart"] {
            let unnamed = StaticNode(id: "unnamed", component: component, props: [
                "items": [["label": "A", "web": 3, "app": 1], ["label": "B", "web": 4, "app": 2]], "labelField": "label",
            ])
            let found = AtlasStaticExtension.diagnostics(node: unnamed)
            XCTAssert(found.contains { $0.code == "missing_content" && $0.message.contains("seriesFields is required") },
                         "\(component) reports the missing seriesFields")
            XCTAssert(!found.contains { $0.code == "invalid_chart_value" }, "\(component) blames the missing list, not the values")
        }
        // StepFlow: `upcoming` (the description's word until 2026-09-23) is drawn as `pending`.
        XCTAssert(stepFlowState("upcoming") == "pending" && stepFlowState("pending") == "pending")
        XCTAssert(stepFlowState("error") == "error" && stepFlowState("skipped") == "skipped" && stepFlowState(nil) == nil)
        // Charts prefer `title` over `heading` as on Web; the metric strip keeps `heading` first.
        XCTAssert(headingText(title: "Title", heading: "Heading", headline: nil) == "Title")
        XCTAssert(headingText(title: "Title", heading: "Heading", headline: nil, headingFirst: true) == "Heading")
    }

    /// The catalog's `platforms` must list SwiftUI exactly where the renderer registers the component:
    /// the built-in Atlas names, and Foundation's registered set for the Foundation records.
    @MainActor static func checkCatalogPlatforms() throws {
        // The bundle's copy, synced by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`: a Simulator
        // test cannot read the checkout when it sits in a macOS-protected folder such as ~/Desktop.
        func json(_ name: String) throws -> [String: Any] {
            let url = try XCTUnwrap(Bundle.module.url(forResource: name, withExtension: nil, subdirectory: "Fixtures"))
            return try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any] ?? [:]
        }
        let components = try json("component-definitions.json")["components"] as? [[String: Any]] ?? []
        XCTAssert(!components.isEmpty, "The generated Foundation catalog definitions are readable")
        func isFoundation(_ entry: [String: Any]) -> Bool { entry["roleKey"] as? String == "foundation" }
        func listed(foundation: Bool) -> Set<String> {
            Set(components.filter { isFoundation($0) == foundation && ($0["platforms"] as? [String] ?? []).contains("swiftui") }
                .compactMap { $0["a2uiComponent"] as? String })
        }
        XCTAssert(atlasStaticComponents == listed(foundation: false),
                     "Built-in Atlas names and the catalog's SwiftUI platforms must name the same components")
        #if canImport(UIKit)
        if #available(iOS 18.0, *) {
            XCTAssert(Set(AtlasStaticExtension.builders.keys) == atlasStaticComponents,
                         "Every built-in Atlas name has a builder, and no builder is unlisted")
        }
        #endif
        // Foundation registers canonical names (`lp.chip`); its published catalog maps the wire names.
        let base = try json("base-catalog.json")["components"] as? [[String: Any]] ?? []
        var canonical: [String: String] = [:]
        for entry in base { if let wire = entry["wire_name"] as? String, let name = entry["name"] as? String { canonical[wire] = name } }
        let records = components.filter(isFoundation).compactMap { $0["a2uiComponent"] as? String }
        XCTAssert(records.allSatisfy { canonical[$0] != nil }, "Every Foundation record names a Foundation component")
        XCTAssert(Set(records.filter { foundationStaticComponents.contains(canonical[$0] ?? "") }) == listed(foundation: true),
                     "Foundation records must list SwiftUI exactly when Foundation registers them")
    }
}
