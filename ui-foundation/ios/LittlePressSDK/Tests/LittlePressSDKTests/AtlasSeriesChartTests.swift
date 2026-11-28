import Foundation
import XCTest
@testable import LittlePressSwiftUI

/*
 Geometry and text of the multi-series charts, on the same rules as the Web renderer.

 `SeriesChartModel.swift` is internal to `LittlePressSwiftUI` and has no UIKit dependency, so these
 checks run under `swift test` on the Mac as well as on a Simulator.
 */
final class AtlasSeriesChartTests: XCTestCase {
    func testSeriesChartGeometryAndText() { SeriesChartTests.run() }
    func testScatterChartGeometryAndText() { ScatterChartTests.run() }
}

/// The scatter chart (S47), on the rules of the Web `seriesCharts.ts` scatter chart section and
/// its tests in `series-charts.test.mjs`.
enum ScatterChartTests {
    private static let deliveries: [Record] = [
        ["km": 1.2, "bike": 14], ["km": 2.5, "bike": 19, "car": 12], ["km": 4, "bike": 27],
        ["km": 6.8, "car": 24], ["km": 8.5, "car": 29],
    ]

    private static func model(_ rows: [Record] = deliveries, fields: [String] = ["bike", "car"],
                              names: [String] = ["Bike", "Car"], labelField: String = "km") -> ScatterChartModel? {
        readScatterChart(rows: rows, labelField: labelField, seriesFields: fields, seriesLabels: names)
    }

    static func run() {
        // One point per row and series, on two value axes of its own; a row with no number for a
        // series has no point for it, and nothing is placed at zero.
        let chart = model()!
        XCTAssertEqual(chart.points.map { "\($0.seriesIndex) \(plainNumber($0.x)) \(plainNumber($0.y))" },
                       ["0 1.2 14", "0 2.5 19", "0 4 27", "1 2.5 12", "1 6.8 24", "1 8.5 29"])
        XCTAssertEqual(chart.x, ScatterAxis(min: 0, max: 10, ticks: [0, 2, 4, 6, 8, 10]))
        XCTAssertEqual(chart.y, ScatterAxis(min: 10, max: 30, ticks: [10, 15, 20, 25, 30]))
        XCTAssertEqual(chart.points.last!.left, 0.85, accuracy: 1e-9)
        XCTAssertEqual(chart.points.last!.bottom, 0.95, accuracy: 1e-9)
        XCTAssertEqual(chart.series.map(\.label), ["Bike", "Car"])

        // The x is a number: a row without one has no point at all, and the table marks it.
        let strayX = model(deliveries + [["km": "far", "bike": 40], ["bike": 41]])!
        XCTAssertEqual(strayX.points.count, 6)
        XCTAssert(strayX.points.allSatisfy { $0.y < 40 })
        let strayRows = scatterTable(strayX, xName: "Distance", unit: nil).rows.suffix(2)
        XCTAssertEqual(strayRows.map(\.label), ["—", "—"])
        XCTAssertEqual(strayRows.map(\.cells), [["40", "—"], ["41", "—"]])

        // Nothing to place falls back instead of drawing an empty plot.
        XCTAssertNil(model([]))
        XCTAssertNil(model(fields: []))
        XCTAssertNil(model([["km": "a", "bike": 1], ["km": "b", "bike": 2]]))
        XCTAssertNil(model([["km": 1], ["km": 2, "bike": NSNull()]]))

        // A single value sits in the middle of a plot that spans around it.
        let flat = readScatterChart(rows: [["x": 5, "y": 7], ["x": 5, "y": 7]], labelField: "x",
                                    seriesFields: ["y"], seriesLabels: [])!
        XCTAssertEqual(flat.points[0].left, 0.5)
        XCTAssertEqual(flat.points[0].bottom, 0.5)
        XCTAssertEqual(flat.x, ScatterAxis(min: 4, max: 6, ticks: [5]))
        XCTAssertEqual(scatterXTicks(flat.x), [ScatterTick(value: 5, label: "5", align: .center)])

        // A flat axis of huge values keeps its real value in the middle of the plot: two points at
        // the same nanosecond timestamp used to get a 0-1 axis and land off the plot.
        let at = 1.7e18
        let flatX = readScatterChart(rows: [["t": at, "v": 3], ["t": at, "v": 4]], labelField: "t",
                                     seriesFields: ["v"], seriesLabels: [])!
        XCTAssertEqual(flatX.x.ticks, [at])
        XCTAssert(flatX.x.min < at && at < flatX.x.max)
        XCTAssert(flatX.points.allSatisfy { abs($0.left - 0.5) < 0.005 })
        XCTAssertEqual(scatterXTicks(flatX.x), [ScatterTick(value: at, label: "1,700,000,000,000,000,000", align: .center)])
        let flatY = readScatterChart(rows: [["t": 1, "v": at], ["t": 2, "v": at]], labelField: "t",
                                     seriesFields: ["v"], seriesLabels: [])!
        XCTAssertEqual(flatY.y.ticks, [at])
        XCTAssert(flatY.points.allSatisfy { abs($0.bottom - 0.5) < 0.005 })

        // A short span of huge values gets distinct ticks inside the axis: millisecond timestamps
        // 12 ms apart used to merge two ticks into one label and put the last one past the axis.
        let base = 1_700_000_000_000.0
        let onX = readScatterChart(rows: [["t": base + 1, "v": 2], ["t": base + 13, "v": 9]], labelField: "t",
                                   seriesFields: ["v"], seriesLabels: [])!
        let onY = readScatterChart(rows: [["t": 2, "v": base + 1], ["t": 9, "v": base + 13]], labelField: "t",
                                   seriesFields: ["v"], seriesLabels: [])!
        for axis in [onX.x, onY.y] {
            XCTAssertEqual(axis, ScatterAxis(min: base, max: base + 15, ticks: [base, base + 5, base + 10, base + 15]))
            XCTAssertEqual(Set(axis.ticks.map(formatValue)).count, axis.ticks.count)
        }
        XCTAssert(onX.points.allSatisfy { (0...1).contains($0.left) } && onY.points.allSatisfy { (0...1).contains($0.bottom) })
        // Too wide to label in full, so the x labels after the first are offsets from it.
        XCTAssertEqual(scatterXTicks(onX.x), [ScatterTick(value: base, label: "1,700,000,000,000", align: .start),
                                              ScatterTick(value: base + 15, label: "+15", align: .end)])

        // Values whose span is not finite draw the fallback, never a plot: -1e308 and 1e308 are
        // finite, but 1e308 - -1e308 is Infinity, and both points used to land at 50%.
        func huge(_ rows: [Record]) -> ScatterChartModel? {
            readScatterChart(rows: rows, labelField: "t", seriesFields: ["v"], seriesLabels: [])
        }
        XCTAssertNil(huge([["t": -1e308, "v": 1], ["t": 1e308, "v": 2]]))
        XCTAssertNil(huge([["t": 1, "v": -1e308], ["t": 2, "v": 1e308]]))
        XCTAssertNil(huge([["t": 1, "v": 1e300], ["t": 2, "v": 1e300]]))
        let edge = huge([["t": -9.9e299, "v": 1], ["t": 9.9e299, "v": 2]])!
        XCTAssert(([edge.x.min, edge.x.max] + edge.x.ticks).allSatisfy(\.isFinite))
        XCTAssert(edge.points.allSatisfy { (0...1).contains($0.left) })

        // Chart numbers print alike on every renderer (Web `formatChartNumber`, Compose `formatValue`):
        // exponent form below 1e-6 and from 1e21, every digit in between, grouped in threes.
        XCTAssertEqual([1e-7, 1e-6, 1e21, 1.7e18, 123.45, -1.5e-6, 1.5e-24, 5e-324, 2.2250738585072014e-308, 0.1 + 0.2, 1e23]
                        .map(formatValue),
                       ["1e-7", "0.000001", "1e+21", "1,700,000,000,000,000,000", "123.45", "−0.0000015", "1.5e-24",
                        "5e-324", "2.2250738585072014e-308", "0.30000000000000004", "1e+23"])

        // The shortest digits closest to the exact value, as ECMAScript prints them; 2^-24 takes the
        // upper 16-digit neighbour, since a power of two rounds in a narrower interval below it.
        XCTAssertEqual([Double(bitPattern: 0x43a462446e20ce16), Double(bitPattern: 0x43bc411758f0fd01),
                        Double(bitPattern: 0x43d875620ce7f345), pow(2, -24), pow(2, -1074), pow(2, -1022), pow(2, 53), pow(2, 1023)]
                        .map(formatValue),
                       ["734,405,834,131,835,600", "2,035,934,177,315,848,400", "7,049,690,547,024,106,000", "5.960464477539063e-8", "5e-324", "2.2250738585072014e-308", "9,007,199,254,740,992", "8.98846567431158e+307"])

        // Values a step cannot be built from. A broken step used to loop forever on a float
        // counter (and Swift trapped converting a non-finite value to Int64), so these run on a
        // background queue and fail if they do not finish in 2 seconds.
        let finished = DispatchSemaphore(value: 0)
        DispatchQueue.global().async {
            scatterAxisEdgeCases()
            finished.signal()
        }
        XCTAssertEqual(finished.wait(timeout: .now() + 2), .success, "a scatter axis did not finish within 2 seconds")

        // Every shared scatter axis case (scatter-axes.json, generated from the Web renderer) draws
        // the ticks, bounds, positions and labels it lists, exactly.
        let shared = DispatchSemaphore(value: 0)
        var mismatches: [String] = []
        var count = 0
        DispatchQueue.global().async {
            (mismatches, count) = sharedScatterAxisMismatches()
            shared.signal()
        }
        XCTAssertEqual(shared.wait(timeout: .now() + 10), .success, "the shared scatter axes did not finish within 10 seconds")
        XCTAssertGreaterThan(count, 1000)
        XCTAssertEqual(Array(mismatches.prefix(20)), [], "\(mismatches.count) of \(count) cases differ")

        // Fractional steps print as the step writes them: 3 * 0.2 is 0.6000000000000001.
        let fractions = readScatterChart(rows: [["t": 0.1, "v": 1], ["t": 0.7, "v": 2]], labelField: "t",
                                         seriesFields: ["v"], seriesLabels: [])!
        XCTAssertEqual(fractions.x.ticks, [0, 0.2, 0.4, 0.6, 0.8])

        // Every series has its own marker shape, so a point is identifiable without colour.
        XCTAssertEqual((0..<4).map(scatterMark), [.circle, .square, .triangle, .diamond])
        XCTAssertEqual(Set((0..<4).map { "\(scatterMarkVertices(scatterMark($0)))" }).count, maxChartSeries)
        XCTAssertEqual(scatterMarkBox, 6)

        // X ticks are all labelled while they fit, and thinned to the ends and middle when not.
        let ten = scatterXTicks(ScatterAxis(min: 0, max: 10, ticks: [0, 2, 4, 6, 8, 10]))
        XCTAssertEqual(ten.map(\.label), ["0", "2", "4", "6", "8", "10"])
        XCTAssertEqual(ten.map(\.align), [.start, .center, .center, .center, .center, .end])
        let wide = ScatterAxis(min: 1_000_000, max: 1_600_000,
                               ticks: [1_000_000, 1_100_000, 1_200_000, 1_300_000, 1_400_000, 1_500_000, 1_600_000])
        XCTAssertEqual(scatterXTicks(wide).map(\.label), ["1,000,000", "1,300,000", "1,600,000"])

        // The text alternative reads each row's x with every series value.
        let table = scatterTable(chart, xName: "Distance (km)", unit: "min")
        XCTAssertEqual(table.columns, ["Distance (km)", "Bike (min)", "Car (min)"])
        XCTAssertEqual(table.rows[1].label, "2.5")
        XCTAssertEqual(table.rows[1].cells, ["19", "12"])
        XCTAssertEqual(table.rows[3].cells, ["—", "24"])
        XCTAssertEqual(scatterTableSpeech(chart, xName: "Distance (km)", unit: "min", summary: "Cars are faster far out").prefix(62),
                       "Cars are faster far out. Distance (km) 1.2: Bike (min) 14, Car")
    }
}

enum SeriesChartTests {
    private static func rows(_ labels: [String], _ columns: [String: [Int?]]) -> [Record] {
        labels.enumerated().map { index, label in
            var row: Record = ["label": label]
            for (field, column) in columns {
                if let value = column[index] { row[field] = NSNumber(value: value) }
            }
            return row
        }
    }

    private static let campaign = rows(
        ["Paid search", "Organic", "Social"],
        ["this_week": [4820, 3960, 2570], "last_week": [4110, 3840, 1980]]
    )

    private static func model(
        _ items: [Record]? = nil,
        fields: [String] = ["this_week", "last_week"],
        names: [String] = ["This week", "Last week"]
    ) -> SeriesChartModel? {
        readSeriesChart(rows: items ?? campaign, labelField: "label", seriesFields: fields, seriesLabels: names)
    }

    static func run() {
        let chart = model()!

        // Reads the named fields and nothing else.
        XCTAssert(chart.labels == ["Paid search", "Organic", "Social"])
        XCTAssert(chart.series.map(\.field) == ["this_week", "last_week"])
        XCTAssert(chart.series.map(\.label) == ["This week", "Last week"])
        XCTAssert(chart.series[0].values.compactMap { $0 } == [4820, 3960, 2570])
        let withId = campaign.map { row -> Record in var copy = row; copy["id"] = NSNumber(value: 7); return copy }
        XCTAssert(model(withId)!.series.count == 2, "a field that is not named is never a series")

        // Series names only apply when every field has one.
        XCTAssert(model(names: ["This week"])!.series.map(\.label) == ["this_week", "last_week"])

        // Missing numbers leave a gap instead of a zero.
        let sparse = readSeriesChart(rows: rows(["W33", "W34", "W35"], ["chat": [610, nil, 742]]),
                                     labelField: "label", seriesFields: ["chat"], seriesLabels: [])!
        XCTAssert(sparse.series[0].values[1] == nil)
        XCTAssert(barRows(sparse, .grouped).reduce(0) { $0 + $1.segments.count } == 2, "a gap draws no bar")

        // Grouped bars grow from zero; stacked bars sit on top of each other.
        let grouped = barRows(barChartModel(chart, .grouped), .grouped)
        XCTAssert(grouped.allSatisfy { $0.segments.allSatisfy { $0.start == 0 } })
        let stackedModel = barChartModel(chart, .stacked)
        XCTAssert(stackedModel.max >= 8930, "a stack is measured against its row totals")
        let stacked = barRows(stackedModel, .stacked)
        for row in stacked {
            XCTAssert(row.segments[0].start == 0)
            XCTAssert(abs(row.segments[1].start - row.segments[0].size) < 1e-9, "segments must not overlap")
            XCTAssert(row.segments.last!.start + row.segments.last!.size <= 1 + 1e-9)
        }

        // A column is square on the zero line and rounded only on its free end: the top of a
        // positive column, the bottom of a negative one; a zero column has no length to round.
        let signed = readSeriesChart(rows: rows(["Organic", "Paid ads", "Flat"],
                                                ["previous": [2100, 300, 0], "current": [2320, -620, 40]]),
                                     labelField: "label", seriesFields: ["previous", "current"], seriesLabels: [])!
        let signedRows = barRows(signed, .grouped)
        XCTAssert(signedRows.map { row in row.segments.map { roundedBarEnd(row, $0, .grouped) } }
                     == [[.top, .top], [.top, .bottom], [nil, .top]], "a negative column rounds its bottom")
        let paid = signedRows[1].segments[1]
        XCTAssert(abs(paid.start + paid.size - axisFraction(signed, 0)) < 1e-9, "the negative column hangs from the zero line")

        // A stack rounds only its outermost segment on each side of zero.
        let signedStack = readSeriesChart(rows: rows(["Mon", "Tue", "Wed", "Thu"],
                                               ["gross": [900, 700, 0, 400], "refunds": [-240, 0, -300, 300], "fees": [-120, -90, 0, 0]]),
                                    labelField: "label", seriesFields: ["gross", "refunds", "fees"], seriesLabels: [])!
        let signedStackRows = barRows(barChartModel(signedStack, .stacked), .stacked)
        let stackEnds: [[BarEnd?]] = [[.top, nil, .bottom], [.top, nil, .bottom], [nil, .bottom, nil], [nil, .top, nil]]
        XCTAssert(signedStackRows.map { row in row.segments.map { roundedBarEnd(row, $0, .stacked) } } == stackEnds,
                     "only the outermost segment each side of zero is rounded")

        // Horizontal rows always label their bars; stacked ones never do.
        XCTAssert(showsValueLabels(chart, BarLayout(variant: .grouped, horizontal: true, named: true)))
        XCTAssert(!showsValueLabels(chart, BarLayout(variant: .stacked, horizontal: true, named: true)))
        XCTAssert(showsValueLabels(chart, BarLayout(variant: .grouped, horizontal: false, named: true)))
        let wide = readSeriesChart(rows: rows((0..<6).map { "W3\($0)" }, ["a": Array(repeating: 1, count: 6), "b": Array(repeating: 2, count: 6)]),
                                   labelField: "label", seriesFields: ["a", "b"], seriesLabels: [])!
        XCTAssert(!showsValueLabels(wide, BarLayout(variant: .grouped, horizontal: false, named: false)))
        XCTAssert(showsValueAxis(wide, BarLayout(variant: .grouped, horizontal: false, named: false)))

        // One unnamed series draws as a single solid line or bar, with no legend.
        let single = readSeriesChart(rows: rows(["A", "B", "C"], ["value": [4, 8, 6]]),
                                     labelField: "label", seriesFields: ["value"], seriesLabels: [])!
        XCTAssert(!showsLegend(single, named: false), "an unnamed single series draws no legend")
        XCTAssert(showsLegend(single, named: true))
        XCTAssert(seriesDash[0] == nil, "series one draws a solid line")
        XCTAssert(endpointSeries(single).count == 1)

        // Past two series only the lead line keeps its endpoints.
        let three = readSeriesChart(rows: rows(["W1", "W2"], ["chat": [1, 2], "email": [3, 4], "phone": [5, 6]]),
                                    labelField: "label", seriesFields: ["chat", "email", "phone"],
                                    seriesLabels: ["Chat", "Email", "Phone"])!
        XCTAssert(endpointSeries(three).map(\.label) == ["Chat"])
        XCTAssert(seriesDash[1] != nil && seriesDash[2] != nil, "every extra line needs its own dash")

        // The unit rides on the name, not on the number.
        let table = chartTable(chart, unit: "sessions")
        XCTAssert(table.columns == ["", "This week (sessions)", "Last week (sessions)"])
        XCTAssert(table.rows[0].cells[0] == "4,820")

        // The text alternative contains every value.
        let speech = chartTableSpeech(chart, unit: "sessions", summary: "Search and social both grew.")
        XCTAssert(speech.hasPrefix("Search and social both grew."))
        for value in ["4,820", "4,110", "3,960", "3,840", "2,570", "1,980", "Paid search", "Organic", "Social", "This week (sessions)"] {
            XCTAssert(speech.contains(value), "the spoken table must contain \(value)")
        }

        // Every row survives at the catalog maximum, and a fifth series is never drawn.
        let eight = readSeriesChart(rows: rows((0..<8).map { "R\($0)" }, ["v": Array(1...8).map { $0 }]),
                                    labelField: "label", seriesFields: ["v"], seriesLabels: [])!
        XCTAssert(eight.labels.count == 8 && barRows(eight, .grouped).count == 8)
        let twelve = readSeriesChart(rows: rows((0..<12).map { "R\($0)" }, ["v": Array(1...12).map { $0 }]),
                                     labelField: "label", seriesFields: ["v"], seriesLabels: [])!
        XCTAssert(lineChartModel(twelve).labels.count == 12)
        let five = readSeriesChart(rows: rows(["R"], ["a": [1], "b": [2], "c": [3], "d": [4], "e": [5]]),
                                   labelField: "label", seriesFields: ["a", "b", "c", "d", "e"], seriesLabels: [])!
        XCTAssert(five.series.count == maxChartSeries)

        // One row is a whole bar chart: S42's data shape allows a single row.
        let oneRow = readSeriesChart(rows: rows(["Inference"], ["value": [20269]]),
                                     labelField: "label", seriesFields: ["value"], seriesLabels: [])!
        XCTAssert(oneRow.labels == ["Inference"])
        let oneRowBars = barRows(oneRow, .grouped)
        XCTAssert(oneRowBars.count == 1 && oneRowBars[0].segments.count == 1)
        XCTAssert(oneRowBars[0].segments[0].size > 0)
        XCTAssert(!showsLegend(oneRow, named: false))

        // Empty or unreadable data falls back instead of drawing half a chart.
        XCTAssert(readSeriesChart(rows: [], labelField: "label", seriesFields: ["value"], seriesLabels: []) == nil)
        let textOnly: [Record] = [["label": "A", "value": "twelve"]]
        XCTAssert(readSeriesChart(rows: textOnly, labelField: "label", seriesFields: ["value"], seriesLabels: []) == nil)
        XCTAssert(readSeriesChart(rows: textOnly, labelField: "label", seriesFields: [], seriesLabels: []) == nil)

        // Row labels wrap onto a second centred line, or turn the chart sideways; never
        // truncated, never broken inside a word, never rotated.
        XCTAssert(rowLabelLayout(["W33", "W34", "W35"]) == .flat)
        XCTAssert(rowLabelLayout(["Paid search", "Social ads", "Email", "Direct"]) == .wrapped)
        XCTAssert(rowLabelLayout(["付费搜索渠道", "自然搜索渠道", "社交媒体渠道", "推荐渠道", "邮件渠道"]) == .wrapped)
        // One word wider than its own column can only be drawn sideways.
        XCTAssert(rowLabelLayout(["Organic", "Referral", "Social", "Email"]) == .horizontal)
        XCTAssert(rowLabelLayout(["Paid search", "Organic search", "Social", "Referral", "Email"]) == .horizontal)
        XCTAssert(maxLabelLines == 2)
        // Five categories in the narrowest card give each label a 54pt column.
        XCTAssert(labelLines("Paid search", column: 54) == ["Paid", "search"])
        XCTAssert(labelLines("付费搜索渠道", column: 54) == ["付费搜索", "渠道"])
        XCTAssert(labelLines("推荐渠道", column: 54) == ["推荐渠道"])
        XCTAssert(labelLines("Organic", column: 54) == nil)
        XCTAssert(labelLines("Paid search", column: 120) == ["Paid search"])

        // Bars keep zero on the axis; lines fill their own range.
        XCTAssert(chart.min == 0, "a bar length must stay proportional to its number")
        let line = lineChartModel(chart)
        XCTAssert(line.min > 0, "a line is read for its shape, so it does not start at zero")
        XCTAssert(line.min <= 1980 && line.max >= 4820)
        XCTAssert(axisFraction(chart, chart.min) == 0 && axisFraction(chart, chart.max) == 1)

        // Chart values print the way a report writes numbers (same cases as Web's
        // formatChartNumber test): grouped in threes, a true minus sign (U+2212), nothing rounded.
        XCTAssert(formatValue(4820) == "4,820" && formatValue(1.5) == "1.5")
        XCTAssert(formatValue(2320) == "2,320" && formatValue(300) == "300" && formatValue(0) == "0")
        XCTAssert(formatValue(-0.0) == "0" && formatValue(1_234_567) == "1,234,567")
        XCTAssert(formatValue(-620) == "\u{2212}620" && formatValue(-1500) == "\u{2212}1,500", "a true minus, not a hyphen")
        XCTAssert(formatValue(1234.5678) == "1,234.5678" && formatValue(-0.5) == "\u{2212}0.5", "nothing is rounded")
        XCTAssert(displayNumber("1234.50") == "1,234.50" && displayNumber("-1e-7") == "\u{2212}1e-7")
        XCTAssert(chartValueText(["value": NSNumber(value: -1500)]) == "\u{2212}1,500")
        XCTAssert(chartValueText(["value": "12%"]) == "12%" && chartValueText([:]) == nil, "text is shown as sent")

        // A JSON number prints the digits the JSON had, as Web's String(JSON.parse(...)) does.
        // The values come from JSONSerialization, like the preview's, whose NSNumber.stringValue
        // printed 82.4 as "82.40000000000001" (2026-10-02, 20-bar fixture).
        let parsed = try! JSONSerialization.jsonObject(with: Data("""
            [82.4, 84.1, 0.3, 1.1, 2.675, 1000000.1, -0.5, 0.1, 12400.0, -620, 1e-7, 0.000001, 1e21, 1e16,
             12345678.5, 1.7976931348623157e308, 5e-324, -0.0, 123456789012345678901234]
            """.utf8)) as! [Any]
        let expected = ["82.4", "84.1", "0.3", "1.1", "2.675", "1,000,000.1", "\u{2212}0.5", "0.1", "12,400",
                        "\u{2212}620", "1e-7", "0.000001", "1e+21", "10,000,000,000,000,000", "12,345,678.5",
                        "1.7976931348623157e+308", "5e-324", "0", "1.2345678901234569e+23"]
        for (value, text) in zip(parsed, expected) {
            XCTAssert(chartValueText(["value": value]) == text, "cell/metric \(value): \(chartValueText(["value": value]) ?? "nil")")
            XCTAssert(metricValueText(["value": value]) == text)
            XCTAssert(comparisonCellText(["value": value, "previous": value], "previous") == text)
        }
        // Bars get the report-sized values only: an axis spanning up to Double.greatestFiniteMagnitude
        // is a separate limit of valueAxis, not what this checks.
        let airlines = readSeriesChart(rows: parsed.prefix(10).map { ["label": "x", "rate": $0] }, labelField: "label",
                                       seriesFields: ["rate"], seriesLabels: [])!
        XCTAssert(barRows(barChartModel(airlines, .grouped), .grouped).map { $0.segments.map(\.text) }
            == expected.prefix(10).map { [$0] }, "bar value labels print the bound digits")
        XCTAssert(chartTable(airlines, unit: nil).rows.map(\.cells) == expected.prefix(10).map { [$0] })
        // A category that is a number prints as Web's String() does, ungrouped.
        let labelled = readSeriesChart(rows: parsed.map { ["label": $0, "v": NSNumber(value: 1)] }, labelField: "label",
                                       seriesFields: ["v"], seriesLabels: [])!
        XCTAssert(labelled.labels == ["82.4", "84.1", "0.3", "1.1", "2.675", "1000000.1", "-0.5", "0.1", "12400",
                                         "-620", "1e-7", "0.000001", "1e+21", "10000000000000000", "12345678.5",
                                         "1.7976931348623157e+308", "5e-324", "0", "1.2345678901234569e+23"], "\(labelled.labels)")
        XCTAssert(plainNumber(1e15) == "1000000000000000" && plainNumber(0.00001) == "0.00001")
        XCTAssert(plainNumber(2.5e-7) == "2.5e-7" && plainNumber(-1.5e22) == "-1.5e+22")

        // A grouped bar chart prints formatted labels, ticks and spoken values.
        let report = readSeriesChart(rows: rows(["Organic", "Paid ads", "Affiliate"],
                                                ["previous": [2100, 300, 600], "current": [2320, -620, 700]]),
                                     labelField: "label", seriesFields: ["previous", "current"], seriesLabels: ["23 Sep", "24 Sep"])!
        let reportPlot = barChartModel(report, .grouped)
        XCTAssert(barRows(reportPlot, .grouped).flatMap { $0.segments.map(\.text) }
            == ["2,100", "2,320", "300", "\u{2212}620", "600", "700"], "bar value labels are formatted")
        XCTAssert(chartTable(report, unit: "SGD").rows[1].cells == ["300", "\u{2212}620"])
        XCTAssert(chartTableSpeech(report, unit: "SGD", summary: nil).contains("\u{2212}620"))
        let reportTicks = reportPlot.ticks.map(formatValue)
        XCTAssert(reportTicks.contains { $0.hasPrefix("\u{2212}") } && !reportTicks.contains { $0.contains("-") },
                     "negative ticks use the same minus")
        // A category that is a number is a name, not a value, and is not grouped.
        let years = readSeriesChart(rows: [["label": NSNumber(value: 2024), "v": NSNumber(value: 1)]],
                                    labelField: "label", seriesFields: ["v"], seriesLabels: [])!
        XCTAssert(years.labels == ["2024"])
        XCTAssert(edgeTicks(chart).count <= 3)

        // Past eight categories the chart turns sideways whatever its labels say: "W1".."W16"
        // fit their own column, but that column is 17pt wide and holds four 4pt bars.
        XCTAssert(maxUprightCategories == 8)
        XCTAssert(rowLabelLayout((1...8).map { "W\($0)" }) == .flat)
        XCTAssert(rowLabelLayout((1...16).map { "W\($0)" }) == .horizontal)
        XCTAssert(rowLabelLayout((1...9).map { "\($0)" }) == .horizontal)

        // 31 markers across 275pt are 9pt apart and 5.5pt wide: a chain of beads over the
        // line. The data keeps every point; only the marker layer thins out.
        func daily(_ count: Int) -> SeriesChartModel {
            let labels = (1...count).map { String(format: "09-%02d", $0) }
            let rows: [Record] = labels.enumerated().map { index, label in
                ["day": label, "spend": NSNumber(value: 1000 + index * 7)]
            }
            return readSeriesChart(rows: rows, labelField: "day", seriesFields: ["spend"], seriesLabels: [])!
        }
        XCTAssert(showsPointMarkers(daily(12)), "a chart inside the old limit is unchanged")
        XCTAssert(showsPointMarkers(daily(18)))
        XCTAssert(!showsPointMarkers(daily(19)))
        XCTAssert(!showsPointMarkers(daily(31)))
        XCTAssert(chartTable(daily(31), unit: "USD").rows.count == 31)

        /* ------------ areas, slices, rings, radar and scatter (S44-S46, S16, S17) ------------ */

        let plot = CGRect(x: 18, y: 18, width: 284, height: 84)
        func backlog(_ columns: [String: [Int?]]) -> SeriesChartModel {
            readSeriesChart(rows: rows(["09-14", "09-15", "09-16"], columns), labelField: "label",
                            seriesFields: ["low", "medium", "high"], seriesLabels: [])!
        }
        let backlogModel = backlog(["low": [26, 28, 31], "medium": [12, 14, 13], "high": [4, 5, 4]])

        // A stacked area is measured against row totals and sits flat on the baseline.
        let stackedArea = areaChartModel(backlogModel, .stacked)
        XCTAssert(stackedArea.max >= 42, "the stacked axis must clear the largest row total")
        XCTAssert(areaChartModel(backlogModel, .overlay).max == backlogModel.max)
        let bands = areaBands(stackedArea, .stacked, plot)
        XCTAssert(bands.count == 3)
        XCTAssert(abs(bands[0].runs[0].floor[0].y - plot.maxY) < 1e-3, "the first band closes on the baseline")
        XCTAssert(bands[1].points.indices.allSatisfy { bands[1].points[$0].y < bands[0].points[$0].y })
        for band in bands {
            XCTAssert(band.runs.count == 1 && band.points.count == 3)
            XCTAssert(band.runs[0].top.count == band.runs[0].floor.count)
        }

        // An area breaks at a row with no number instead of dropping to zero.
        let gappedRows = rows(["09-14", "09-15", "09-16", "09-17", "09-18", "09-19"],
                              ["low": [26, 28, 31, nil, 34, 33], "medium": [12, 14, 13, 15, 17, 16],
                               "high": [4, 5, 4, 6, 5, 4]])
        let gapped = readSeriesChart(rows: gappedRows, labelField: "label",
                                     seriesFields: ["low", "medium", "high"], seriesLabels: [])!
        let gappedLow = areaBands(gapped, .overlay, plot)[0]
        XCTAssert(gappedLow.runs.count == 2, "the gap is a gap, not a dip to the baseline")
        XCTAssert(gappedLow.points.count == 5)
        // A run of one point is no shape at all, so it is not filled either.
        let lone = backlog(["low": [26, nil, 31], "medium": [12, 14, 13], "high": [4, 5, 4]])
        XCTAssert(areaBands(lone, .overlay, plot)[0].runs.isEmpty)

        // Slices keep the order they arrived in and carry their own bound value.
        let refunds = readSeriesChart(rows: rows(["Arrived damaged", "Wrong size", "Late delivery"],
                                                 ["requests": [186, 142, 97]]),
                                      labelField: "label", seriesFields: ["requests"], seriesLabels: [])!
        let slices = pieSlices(refunds, donut: true)
        XCTAssert(slices.map(\.label) == ["Arrived damaged", "Wrong size", "Late delivery"])
        XCTAssert(slices.map(\.value) == [186, 142, 97])
        XCTAssert(slices.map(\.text) == ["186", "142", "97"])
        XCTAssert(slices[0].startAngle == 0)
        for (before, after) in zip(slices, slices.dropFirst()) {
            XCTAssert(abs(before.startAngle + before.sweepAngle - after.startAngle) < 1e-9, "slices must not overlap")
        }
        XCTAssert(abs(slices.last!.startAngle + slices.last!.sweepAngle - 360) < 1e-9, "the slices close the circle")
        // 0.618 is the ratio Swift Charts uses in its own donut example, so the number is written
        // out here rather than read back out of the constant under test.
        XCTAssert(donutHole == 0.618)
        XCTAssert(abs(slices[0].innerRadius - slices[0].outerRadius * 0.618) < 1e-9, "a donut cuts a hole")
        XCTAssert(abs(slices[0].outerRadius - 42) < 1e-9, "the ring fills its own 100-unit box")
        XCTAssert(pieSlices(refunds, donut: false)[0].innerRadius == 0, "a pie closes on the centre")

        // One slice covering the whole circle still draws: the sweep is a full turn, and the view
        // halves the arc the way the Web renderer does so neither end rounds onto the other.
        let whole = pieSlices(readSeriesChart(rows: rows(["All of it", "None"], ["value": [12, 0]]),
                                              labelField: "label", seriesFields: ["value"], seriesLabels: [])!,
                              donut: true)[0]
        XCTAssert(abs(whole.sweepAngle - 360) < 1e-9)

        // A pie of nothing draws nothing, so the catalog fallback runs.
        let zeros = readSeriesChart(rows: rows(["a", "b"], ["value": [0, 0]]), labelField: "label",
                                    seriesFields: ["value"], seriesLabels: [])!
        XCTAssert(pieSlices(zeros, donut: true).isEmpty && radialTracks(zeros).isEmpty)

        // Ordered shapes reuse the four series colours at a lower opacity past the fourth.
        XCTAssert(orderedTone(0) == OrderedTone(series: 1, dim: false))
        XCTAssert(orderedTone(3) == OrderedTone(series: 4, dim: false))
        XCTAssert(orderedTone(4) == OrderedTone(series: 1, dim: true))
        XCTAssert(orderedTone(5) == OrderedTone(series: 2, dim: true))

        // Radial tracks run outside in, scaled against the largest value in the set.
        let usage = readSeriesChart(rows: rows(["API", "Storage", "Seats"], ["used": [812, 540, 233]]),
                                    labelField: "label", seriesFields: ["used"], seriesLabels: [])!
        let tracks = radialTracks(usage)
        XCTAssert(tracks.map(\.value) == [812, 540, 233])
        XCTAssert(tracks.map(\.radius) == [44, 32, 20])
        XCTAssert(tracks[0].sweep == 359.999, "a full turn stops short so both ends exist")
        XCTAssert(tracks[1].sweep < tracks[0].sweep)
        // A fourth track has to fit inside the third without swallowing its own groove.
        let four = radialTracks(readSeriesChart(rows: rows((0..<4).map { "Q\($0)" }, ["used": [10, 20, 30, 40]]),
                                                labelField: "label", seriesFields: ["used"], seriesLabels: [])!)
        XCTAssert(four.map(\.radius) == [44, 34, 24, 14])

        // Radar vertices start at twelve o'clock and stay inside the outer ring.
        let radarCentre = CGPoint(x: 50, y: 50)
        let vertices = radarPoints([1, 0.5, 0, nil, 2], radius: 38, centre: radarCentre)
        XCTAssert(vertices.count == 5)
        XCTAssert(abs(vertices[0].x - 50) < 1e-9 && abs(vertices[0].y - 12) < 1e-9, "the first vertex is straight up")
        XCTAssert(vertices[3] == CGPoint(x: 50, y: 50), "a null score reads as the centre")
        XCTAssert(abs(hypot(vertices[4].x - 50, vertices[4].y - 50) - 38) < 1e-9, "a score above one is clamped")

        // Every radar axis name sits outside its own vertex, anchored by the side it is on.
        let vendorAxes = ["Uptime", "Support", "Pricing", "Security", "Roadmap"]
        let vendorFit = radarLayout(vendorAxes)
        XCTAssert(!vendorFit.row)
        // Five short names fit at the radius S16 already drew at, so nothing shrank.
        XCTAssert(vendorFit.radius == 68)
        XCTAssert(vendorFit.labels.map(\.anchor) == [RadarAnchor.middle, .start, .start, .end, .end])
        XCTAssert(vendorFit.labels.map(\.rise) == [RadarRise.above, .above, .below, .below, .above])
        XCTAssert(vendorFit.labels.map { $0.lines.joined(separator: " ") } == vendorAxes)
        // Clockwise from twelve: the right-hand names start right of the centre line and the
        // left-hand ones end left of it, and nothing hangs outside the box.
        XCTAssert(vendorFit.labels[1].x > vendorFit.centre.x && vendorFit.labels[2].x > vendorFit.centre.x)
        XCTAssert(vendorFit.labels[3].x < vendorFit.centre.x && vendorFit.labels[4].x < vendorFit.centre.x)
        XCTAssert(vendorFit.labels[0].x == vendorFit.centre.x)
        for label in vendorFit.labels {
            let width = label.lines.map { 6 + CGFloat($0.count) * 8 }.max()!
            let left: CGFloat
            switch label.anchor {
            case .start: left = label.x
            case .end: left = label.x - width
            case .middle: left = label.x - width / 2
            }
            XCTAssert(left >= 0 && left + width <= vendorFit.width, "a name never hangs outside the box")
            XCTAssert(label.top >= 0 && label.top + CGFloat(label.lines.count) * radarLabelLine <= vendorFit.height)
        }

        // Six axes get the sixth anchor pair, and the polygon shrinks to make room.
        let limitAxes = ["Price", "Support", "Security", "Roadmap", "Onboarding", "Integrations"]
        let six = radarLayout(limitAxes)
        XCTAssert(!six.row)
        XCTAssert(six.labels.map(\.anchor) == [RadarAnchor.middle, .start, .start, .middle, .end, .end])
        XCTAssert(six.labels.map(\.rise) == [RadarRise.above, .above, .below, .below, .below, .above])
        // "Integrations" is one unbreakable word wider than the column the natural radius leaves
        // it, so the radius steps down until the word fits whole.
        XCTAssert(six.radius == 48, "the polygon shrinks rather than cutting a name")
        XCTAssert(six.labels.allSatisfy { $0.lines.count == 1 })
        // The box is trimmed to the names it actually holds, and the polygon stays inside it.
        XCTAssert(six.labels.map(\.top).min() == 0)
        XCTAssert(six.labels.map { $0.top + CGFloat($0.lines.count) * radarLabelLine }.max() == six.height)
        XCTAssert(six.centre.y - six.radius >= 0 && six.centre.y + six.radius <= six.height)
        // One character wider and even the smallest polygon cannot leave room for that one word.
        let wider = radarLayout(limitAxes.map { $0 == "Integrations" ? "Integrationss" : $0 })
        XCTAssert(wider.row && wider.labels.isEmpty)

        // A CJK name wraps between characters instead of turning the chart into a row.
        let cjk = radarLayout(["价格", "支持", "安全", "路线图", "上手难度", "集成能力"])
        XCTAssert(!cjk.row && cjk.radius == 68)
        XCTAssert(cjk.labels.allSatisfy { $0.lines.count == 1 })
        let longCjk = radarLayout(["客户端访问稳定性", "支持", "安全", "路线图", "上手难度", "集成"])
        XCTAssert(!longCjk.row && longCjk.labels[0].lines == ["客户端访问稳定性"])
        // Two Latin words wrap onto the second line the same rule gives the bar chart.
        let wrapped = radarLayout(["Time to value", "Support quality", "Data residency",
                                   "Roadmap fit", "Onboarding effort", "Cost per seat"])
        XCTAssert(wrapped.labels[1].lines == ["Support", "quality"])
        XCTAssert(wrapped.labels.allSatisfy { $0.lines.count <= maxLabelLines })

        // Names that cannot be placed all fall back to the row together, never half and half.
        let unplaceable = radarLayout(["Implementation effort", "Security certifications",
                                       "Documentation coverage", "Partner ecosystem",
                                       "Total cost of ownership"])
        XCTAssert(unplaceable.row && unplaceable.labels.isEmpty)
        XCTAssert(unplaceable.radius == radarRadius, "the drawing keeps its full size")
        XCTAssert(unplaceable.height == 2 * (68 + 8), "the box keeps only the drawing")
        // One unplaceable name is enough: the other four would have fitted alone.
        let mixed = radarLayout(Array(vendorAxes.prefix(4)) + ["Documentation coverage"])
        XCTAssert(mixed.row && mixed.labels.isEmpty)

        // A radar value column holds its own head, so a series name is never broken.
        let scoreRows = rows(["Price", "Support", "Security"],
                             ["acme": [82, 61, 93], "northwind": [54, 88, 72]])
        let twoSeries = readSeriesChart(rows: scoreRows, labelField: "label",
                                        seriesFields: ["acme", "northwind"],
                                        seriesLabels: ["Acme", "Northwind"])!
        // "Northwind" is nine characters; a 38pt column broke it into "North" and "wind".
        XCTAssert(radarValueColumn(twoSeries) == 6 + 9 * 8)
        // One series has no head at all, so the column only has to hold a 0-1 score.
        let oneSeries = readSeriesChart(rows: scoreRows, labelField: "label",
                                        seriesFields: ["acme"], seriesLabels: ["Acme"])!
        XCTAssert(radarValueColumn(oneSeries) == 38)
        // Past the cap the head wraps rather than eating the axis names' half of the row.
        let wideHead = readSeriesChart(rows: scoreRows, labelField: "label",
                                       seriesFields: ["acme", "northwind"],
                                       seriesLabels: ["Acme Corporation International", "Northwind"])!
        XCTAssert(radarValueColumn(wideHead) == 96)

        // The grid is drawn from the same geometry as the faces.
        let grid = radarGrid(6, radius: six.radius, centre: six.centre)
        XCTAssert(grid.rings.count == 2 && grid.spokes.count == 6)
        for (index, spoke) in grid.spokes.enumerated() {
            XCTAssert(abs(grid.rings[1][index].x - spoke.x) < 1e-9 && abs(grid.rings[1][index].y - spoke.y) < 1e-9,
                         "the outer ring runs through the vertices")
            XCTAssert(abs(grid.rings[0][index].x - (six.centre.x + spoke.x) / 2) < 1e-9,
                         "the inner ring is exactly half the way out")
        }
        XCTAssert(radarPoints([Double?](repeating: 1, count: 6), radius: six.radius, centre: six.centre) == grid.spokes)

        // A scatter reads x, y and an optional weight, each axis scaled on its own.
        let requestRows = rows(["Bulk export", "SSO", "Dark mode"],
                               ["effort": [2, 5, 1], "impact": [8, 9, 4], "accounts": [14, 22, 9]])
        let scatterModel = readSeriesChart(rows: requestRows, labelField: "label",
                                           seriesFields: ["effort", "impact", "accounts"],
                                           seriesLabels: ["Effort", "Impact", "Accounts"])!
        let scatterBox = CGRect(x: 6, y: 6, width: 88, height: 88)
        let scatterPoints3 = scatterPoints(scatterModel, scatterBox)
        XCTAssert(scatterPoints3.count == 3)
        // The cloud fills the plot: the extremes land on its edges, not in one corner.
        XCTAssert(scatterPoints3.map(\.x).min() == 6 && scatterPoints3.map(\.x).max() == 94)
        XCTAssert(scatterPoints3.map(\.y).min() == 6 && scatterPoints3.map(\.y).max() == 94)
        XCTAssert(scatterPoints3[1].radius > scatterPoints3[2].radius, "the heaviest point is the largest marker")
        let plainPoints = scatterPoints(readSeriesChart(rows: requestRows, labelField: "label",
                                                        seriesFields: ["effort", "impact"], seriesLabels: [])!, scatterBox)
        XCTAssert(Set(plainPoints.map(\.radius)).count == 1, "without a weight every marker is the same size")
        XCTAssert(scatterPoints(readSeriesChart(rows: requestRows, labelField: "label",
                                                   seriesFields: ["effort"], seriesLabels: [])!, scatterBox).isEmpty,
                     "one field is not a plot")

        // A scatter drops a row missing either coordinate rather than guessing a zero.
        let withGap = requestRows + rows(["Audit log"], ["effort": [8]])
        let gapScatter = readSeriesChart(rows: withGap, labelField: "label",
                                         seriesFields: ["effort", "impact"], seriesLabels: [])!
        XCTAssert(gapScatter.labels.count == 4 && scatterPoints(gapScatter, scatterBox).count == 3)
        XCTAssert(chartTable(gapScatter, unit: nil).rows[3].cells == ["8", "—"], "the table still carries the row")

        // A point name stays inside the plot, flipping sides, and is dropped rather than clipped.
        let names = scatterLabels(plainPoints)
        XCTAssert(names.count == 3)
        for name in names {
            let point = plainPoints.first { $0.index == name.index }!
            let width = CGFloat(name.label.count) * 8 + 6
            let x = point.x / 100 * scatterLabelBox.width
            let left = name.align == .center ? x - width / 2 : (name.align == .start ? x : x - width)
            let y = point.y / 100 * scatterLabelBox.height
            let top = name.below ? y + name.gap : y - name.gap - 14
            XCTAssert(left >= 0 && left + width <= scatterLabelBox.width, "\(name.label) must stay inside sideways")
            XCTAssert(top >= 0 && top + 14 <= scatterLabelBox.height, "\(name.label) must stay inside vertically")
        }
        // The highest point has no room above it, so its name flips below.
        let highest = plainPoints.min { $0.y < $1.y }!
        XCTAssert(names.first { $0.index == highest.index }!.below)
        // A point against the left edge anchors its name to the point instead of centring.
        let leftmost = plainPoints.min { $0.x < $1.x }!
        XCTAssert(names.first { $0.index == leftmost.index }!.align == .start)
        // Two points on top of each other: the second name has nowhere to go, so it is dropped from
        // the plot rather than clipped or overlapped. The table still names every point.
        let crowdedRows: [Record] = [
            ["label": "Alpha service", "a": NSNumber(value: 1.0), "b": NSNumber(value: 1.0)],
            ["label": "Beta service", "a": NSNumber(value: 1.001), "b": NSNumber(value: 1.001)],
            ["label": "Gamma service", "a": NSNumber(value: 2.0), "b": NSNumber(value: 2.0)],
        ]
        let crowdedModel = readSeriesChart(rows: crowdedRows, labelField: "label",
                                           seriesFields: ["a", "b"], seriesLabels: [])!
        let crowded = scatterLabels(scatterPoints(crowdedModel, scatterBox))
        XCTAssert(crowded.count < 3, "a name that cannot be placed is dropped")
        XCTAssert(chartTable(crowdedModel, unit: nil).rows.count == 3)
        XCTAssert(scatterLabelLimit == 8)
        XCTAssert(scatterLabelBox == CGSize(width: 270, height: 176))

        // Without seriesFields there is no chart, so the catalog fallback runs: JSON object key order
        // is not reliable, and JSONSerialization does not keep it at all (2026-09-24).
        let yearRows = try! JSONSerialization.jsonObject(with: Data(#"[{"label": "Jan", "zeta": 1, "2025": 4, "alpha": 2}, {"label": "Feb", "alpha": 1, "2024": 3, "zeta": 2}]"#.utf8)) as! [Record]
        XCTAssert(readSeriesChart(rows: yearRows, labelField: "label", seriesFields: [], seriesLabels: []) == nil,
                     "a chart without seriesFields is not drawn")
        XCTAssert(readSeriesChart(rows: yearRows, labelField: "label", seriesFields: [""], seriesLabels: []) == nil,
                     "an empty field name is the same as none")
        XCTAssert(model(fields: [])  == nil, "series names alone do not make a chart")
        XCTAssert(readSeriesChart(rows: yearRows, labelField: "label", seriesFields: ["alpha", "2024", "zeta"], seriesLabels: [])!
            .series.map(\.field) == ["alpha", "2024", "zeta"], "named fields are drawn in the order written")

    }
}

/// Every axis invariant the plot relies on: finite, ordered, and holding every value.
private func assertHonest(_ axis: ScatterAxis, _ values: [Double], file: StaticString = #filePath, line: UInt = #line) {
    XCTAssert(([axis.min, axis.max] + axis.ticks).allSatisfy(\.isFinite), "\(axis)", file: file, line: line)
    XCTAssert(zip(axis.ticks, axis.ticks.dropFirst()).allSatisfy { $0 < $1 }, "\(axis)", file: file, line: line)
    XCTAssert(axis.ticks.allSatisfy { (axis.min...axis.max).contains($0) }, "\(axis)", file: file, line: line)
    XCTAssert(values.allSatisfy { (axis.min...axis.max).contains($0) }, "\(axis)", file: file, line: line)
    XCTAssert(axis.ticks.count <= 11, "\(axis)", file: file, line: line)
}

private func scatterOf(_ xs: [Double]) -> ScatterChartModel? {
    readScatterChart(rows: xs.enumerated().map { ["t": $0.element, "v": $0.offset] }, labelField: "t",
                     seriesFields: ["v"], seriesLabels: [])
}

/// The Web `series-charts.test.mjs` cases for adjacent doubles, the 1e300 limit, an underflowing
/// step and values around 1e-24.
private func scatterAxisEdgeCases() {
    // Adjacent doubles near 1e17 get their two true endpoints as ticks.
    let low = 1e17, high = 1e17 + 16
    XCTAssertNotEqual(low, high)
    let adjacent = scatterOf([low, high])!
    assertHonest(adjacent.x, [low, high])
    XCTAssertEqual(adjacent.x.ticks, [low, high])
    XCTAssertEqual(adjacent.points.map(\.left), [0, 1])
    XCTAssertEqual(scatterXTicks(adjacent.x).map(\.label), ["100,000,000,000,000,000", "+16"])

    // Neighbours at the 1e300 limit are drawn on finite, ordered ticks.
    let below = 9.999999999999999e299
    for pair in [[below, 9.999999999999998e299], [-below, -9.999999999999998e299], [-below, below]] {
        guard let model = scatterOf(pair) else { XCTFail("\(pair)"); continue }
        assertHonest(model.x, pair)
    }

    // A step that underflows falls back to the endpoints.
    for pair in [[1e-300, 2e-300], [0, 5e-324], [0, 1e-320], [-5e-324, 5e-324]] {
        guard let model = scatterOf(pair) else { XCTFail("\(pair)"); continue }
        assertHonest(model.x, pair)
        XCTAssert(scatterXTicks(model.x).allSatisfy { !$0.label.isEmpty && !$0.label.contains("NaN") })
    }
    XCTAssertEqual(scatterOf([1e-300, 2e-300])?.x.ticks, [1e-300, 1.5e-300, 2e-300])
    XCTAssertEqual(scatterOf([0, 5e-324])?.x.ticks, [0, 5e-324])

    // Values around 1e-24 keep their own ticks instead of rounding to zero.
    let tiny = scatterOf([1.2e-24, 3.4e-24])!
    assertHonest(tiny.x, [1.2e-24, 3.4e-24])
    XCTAssertEqual(tiny.x.ticks, [1e-24, 2e-24, 3e-24, 4e-24])
    XCTAssertEqual(scatterXTicks(tiny.x).map(\.label), ["1e-24", "2e-24", "3e-24", "4e-24"])
    let fine = scatterOf([1.2e-24, 1.4e-24])!
    assertHonest(fine.x, [1.2e-24, 1.4e-24])
    XCTAssertFalse(fine.x.ticks.contains(0))
}

private struct ScatterAxisCase: Decodable {
    let values: [Double]
    let fallback: Bool?
    let min: Double?
    let max: Double?
    let ticks: [Double]?
    let positions: [Double]?
    let labels: [String]?
}

private struct ScatterAxisFixture: Decodable {
    let cases: [ScatterAxisCase]
}

/// The cases of the bundled `scatter-axes.json` this renderer draws differently, and how many there
/// are. Read with `JSONDecoder`: `JSONSerialization` reads 0.000024999999999999998 as 2.5e-05.
private func sharedScatterAxisMismatches() -> ([String], Int) {
    guard let url = Bundle.module.url(forResource: "scatter-axes.json", withExtension: nil, subdirectory: "Fixtures"),
          let data = try? Data(contentsOf: url),
          let fixture = try? JSONDecoder().decode(ScatterAxisFixture.self, from: data) else {
        return (["scatter-axes.json is missing"], 0)
    }
    var mismatches: [String] = []
    for expected in fixture.cases {
        let model = readScatterChart(rows: expected.values.enumerated().map { ["t": $0.element, "v": $0.offset] },
                                     labelField: "t", seriesFields: ["v"], seriesLabels: [])
        let place = "\(expected.values)"
        if expected.fallback == true {
            if model != nil { mismatches.append("\(place) should fall back") }
            continue
        }
        guard let model else { mismatches.append("\(place) fell back"); continue }
        if model.x.min != expected.min || model.x.max != expected.max {
            mismatches.append("\(place) bounds \(model.x.min)..\(model.x.max)")
        }
        if model.x.ticks != expected.ticks { mismatches.append("\(place) ticks \(model.x.ticks)") }
        let positions = model.points.map { $0.left * 100 }
        if positions != expected.positions { mismatches.append("\(place) positions \(positions)") }
        let labels = scatterXTicks(model.x).map(\.label)
        if labels != expected.labels { mismatches.append("\(place) labels \(labels)") }
    }
    return (mismatches, fixture.cases.count)
}
