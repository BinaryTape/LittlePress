import Foundation

/**
 Geometry and text for the multi-series charts (S42, S43).

 This is the Swift twin of the Web renderer's `seriesCharts.ts`: the renderer only ever receives
 records plus the field names to read, and it never reshapes, pads or truncates the data.
 Everything that can be decided without a View lives here so it stays testable and so
 `ChartComponents.swift` keeps no numbers of its own. Colour is chosen by series index, so this
 file returns indices, never colours.
 */

/// How many series one chart may draw; the compiler rejects more upstream.
let maxChartSeries = 4

/// Dash patterns per series index, so a line is identifiable without colour. In points, on/off.
let seriesDash: [[CGFloat]?] = [nil, [7, 4], [2, 4], [10, 4, 2, 4]]

struct ChartSeries {
    /// Record field this series reads.
    let field: String
    /// Legend text: the author's label when given, otherwise the field name.
    let label: String
    /// 0-based; picks the colour and the dash pattern.
    let index: Int
    /// One entry per row, in row order. `nil` means the row had no number. Every label the card
    /// shows for one of these is `formatValue(value)`.
    let values: [Double?]
}

struct SeriesChartModel {
    let labels: [String]
    let series: [ChartSeries]
    /// Lower end of the drawn value axis (never above zero for bars).
    let min: Double
    /// Upper end of the drawn value axis.
    let max: Double
    let ticks: [Double]
}

enum BarVariant { case grouped, stacked }

struct BarSegment {
    let seriesIndex: Int
    /// Fraction of the axis this segment covers.
    let size: Double
    /// Fraction from the axis minimum to where the segment begins.
    let start: Double
    let value: Double
    let text: String
}

struct BarRow {
    let label: String
    let segments: [BarSegment]
}

struct BarLayout {
    let variant: BarVariant
    let horizontal: Bool
    /// Author-supplied series names; an unnamed single series needs no legend.
    let named: Bool
}

/// How the category labels under a vertical bar chart are laid out.
enum RowLabelLayout { case flat, wrapped, horizontal }

/// Lines a wrapped label may take before the chart is turned sideways instead.
let maxLabelLines = 2

/// Categories an upright bar chart can hold before it turns sideways whatever its labels say. The
/// label rule alone is not enough once a report binds sixteen channels: short names such as
/// "W1".."W16" fit their own column, but that column is 17pt wide and four grouped bars inside it
/// are 4pt each. Eight is the width this chart was measured at, so nothing drawn today changes.
let maxUprightCategories = 8

func strings(_ props: Record, _ key: String) -> [String] {
    guard let raw = props[key] as? [Any] else { return [] }
    return raw.compactMap { $0 as? String }.filter { !$0.isEmpty }
}

/// A bound number, or `nil` for text, booleans and anything not finite.
func chartNumber(_ row: Record, _ field: String) -> Double? {
    guard let value = row[field] as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID() else { return nil }
    return value.doubleValue.isFinite ? value.doubleValue : nil
}

/// Prints a bound number the way the Web renderer does, with JavaScript's `String(number)`: no
/// unit, no padding, no rounding, no grouping. Every number this module draws as text starts
/// here, so 82.4 reads "82.4" on all three renderers.
///
/// The digits are the shortest ones that read back as the same `Double`, which is what JSON's
/// author wrote for any ordinary number. `NSNumber.stringValue` must not be used for this: it
/// prints 16 significant digits, so the 82.4 `JSONSerialization` returns reads
/// "82.40000000000001" and 1.7976931348623157e308 loses its last digit.
///
/// Swift's `description` already holds those shortest digits, but lays them out differently
/// ("1e-07", "1e+16", "100.0"), so they are read back out and placed by ECMAScript's
/// Number::toString rule: written out in full from 1e-6 up to below 1e21 ("0.000001",
/// "10000000000000000"), exponent form outside it ("1e-7", "1e+21"). -0 prints "0".
func plainNumber(_ value: Double) -> String {
    guard value.isFinite else { return value.isNaN ? "NaN" : value < 0 ? "-Infinity" : "Infinity" }
    guard value != 0 else { return "0" }
    let printed = value.magnitude.description
    var mantissa = printed
    var exponent = 0
    if let mark = printed.firstIndex(where: { $0 == "e" || $0 == "E" }) {
        mantissa = String(printed[..<mark])
        exponent = Int(printed[printed.index(after: mark)...]) ?? 0
    }
    let parts = mantissa.split(separator: ".", maxSplits: 1, omittingEmptySubsequences: false)
    var digits = Array(parts[0] + (parts.count > 1 ? parts[1] : ""))
    // The value is 0.d1d2…dk × 10^point; leading zeros move the point, trailing ones do not.
    var point = parts[0].count + exponent
    while digits.first == "0" { digits.removeFirst(); point -= 1 }
    while digits.last == "0" { digits.removeLast() }
    let count = digits.count
    let text: String
    if count <= point && point <= 21 {
        text = String(digits) + String(repeating: "0", count: point - count)
    } else if 0 < point && point <= 21 {
        text = String(digits[..<point]) + "." + String(digits[point...])
    } else if -6 < point && point <= 0 {
        text = "0." + String(repeating: "0", count: -point) + String(digits)
    } else {
        let power = point - 1
        let lead = count == 1 ? String(digits) : String(digits[0]) + "." + String(digits[1...])
        text = lead + "e" + (power < 0 ? "-" : "+") + String(abs(power))
    }
    return value < 0 ? "-" + text : text
}

/// U+2212, the minus sign report text is written with ("−620"), not the hyphen `String` prints.
let minusSign = "\u{2212}"

/// A number as a chart prints it on the card, on its axis and in its spoken table (Web
/// `formatChartNumber`): the integer digits grouped in threes with a comma and a true minus sign,
/// so `2320` reads "2,320" and `-620` reads "−620", the way a report's tables write numbers.
/// Nothing is rounded: every digit of `number` is kept. Exponent forms keep their shape apart
/// from the sign. `number` is `plainNumber`'s output; a bound value gets here through
/// `formatValue`.
func displayNumber(_ number: String) -> String {
    let negative = number.hasPrefix("-")
    let digits = negative ? String(number.dropFirst()) : number
    let parts = digits.split(separator: ".", maxSplits: 1, omittingEmptySubsequences: false)
    let whole = parts.first.map(String.init) ?? ""
    let fraction = parts.count > 1 ? String(parts[1]) : nil
    let isDigits = { (text: String) in !text.isEmpty && text.allSatisfy { ("0"..."9").contains($0) } }
    let plain = isDigits(whole) && (fraction.map(isDigits) ?? true)
    var body = digits
    if plain {
        var grouped = ""
        for (offset, character) in whole.enumerated() {
            if offset > 0 && (whole.count - offset) % 3 == 0 { grouped.append(",") }
            grouped.append(character)
        }
        body = grouped + (fraction.map { ".\($0)" } ?? "")
    }
    // -0 prints as "0" on Web, so it does here too.
    return negative && digits.contains(where: { ("1"..."9").contains($0) }) ? minusSign + body : body
}

/// A chart value as printed; see `displayNumber`. Category names use `plainNumber` instead.
func formatValue(_ value: Double) -> String { displayNumber(plainNumber(value)) }

/// A record field printed as a value by the metric strip and the comparison table (Web
/// `cellText`): a JSON number goes through `formatValue`, text and booleans are shown as sent,
/// and a number that is not finite draws nothing.
func chartValueText(_ row: Record, _ field: String = "value") -> String? {
    if let number = row[field] as? NSNumber {
        if CFGetTypeID(number) == CFBooleanGetTypeID() { return number.boolValue ? "true" : "false" }
        return number.doubleValue.isFinite ? formatValue(number.doubleValue) : nil
    }
    return row[field] as? String
}

private func readLabel(_ row: Record, _ field: String, _ index: Int) -> String {
    if let value = row[field] as? String, !value.isEmpty { return value }
    // A category that is a number (a year, say) is a name, so it is not grouped.
    if let number = chartNumber(row, field) { return plainNumber(number) }
    return "Row \(index + 1)"
}

private func niceStep(_ rough: Double) -> Double {
    guard rough > 0 else { return 1 }
    let magnitude = pow(10, floor(log10(rough)))
    let fraction = rough / magnitude
    let step = fraction <= 1 ? 1.0 : fraction <= 2 ? 2.0 : fraction <= 5 ? 5.0 : 10.0
    return step * magnitude
}

/// Twelve significant digits, matching the Web renderer's `toPrecision(12)` on tick labels.
private func roundTick(_ value: Double) -> Double {
    guard value != 0, value.isFinite else { return 0 }
    let factor = pow(10, Double(12 - Int(ceil(log10(abs(value))))))
    return (value * factor).rounded() / factor
}

/// Rounded axis bounds and tick values. A bar axis always contains zero so bar lengths stay
/// proportional to the numbers they show.
func valueAxis(_ values: [Double], targetTicks: Int = 4, includeZero: Bool = true) -> (min: Double, max: Double, ticks: [Double]) {
    guard !values.isEmpty else { return (0, 1, [0, 1]) }
    let rawMin = includeZero ? Swift.min(0, values.min() ?? 0) : (values.min() ?? 0)
    let rawMax = includeZero ? Swift.max(0, values.max() ?? 0) : (values.max() ?? 0)
    let span = rawMax - rawMin
    guard span != 0 else { return (0, 1, [0, 1]) }
    let step = niceStep(span / Double(Swift.max(1, targetTicks)))
    let low = (rawMin / step).rounded(.down) * step
    let high = (rawMax / step).rounded(.up) * step
    var ticks: [Double] = []
    // Integer arithmetic on the step index avoids float drift on tick labels.
    var index = 0
    while low + Double(index) * step <= high + step / 1000 {
        ticks.append(roundTick(low + Double(index) * step))
        index += 1
    }
    return (low, high, ticks)
}

/// Normalizes the bound rows into a drawable model, or `nil` when there is nothing honest to
/// draw. `nil` is what sends the component to its catalog fallback; the renderer never draws half
/// a chart.
///
/// `seriesFields` is required. Without it there is no chart: JSON object key order is not
/// reliable (`JSONSerialization` does not keep it at all), so working the series out from the
/// rows would order and colour them differently here than on Web and Compose.
func readSeriesChart(rows: [Record], labelField: String?, seriesFields: [String], seriesLabels: [String]) -> SeriesChartModel? {
    guard !rows.isEmpty else { return nil }
    let key = (labelField?.isEmpty == false) ? labelField! : "label"
    let fields = Array(seriesFields.filter { !$0.isEmpty }.prefix(maxChartSeries))
    guard !fields.isEmpty else { return nil }

    let names = seriesLabels.filter { !$0.isEmpty }
    let series = fields.enumerated().map { index, field in
        ChartSeries(
            field: field,
            // Labels only apply when the author gave one per field; a partial list would silently
            // rename the wrong series.
            label: names.count == fields.count ? names[index] : field,
            index: index,
            values: rows.map { chartNumber($0, field) }
        )
    }
    guard series.contains(where: { $0.values.contains(where: { $0 != nil }) }) else { return nil }

    let axis = valueAxis(series.flatMap { $0.values.compactMap { $0 } })
    return SeriesChartModel(
        labels: rows.enumerated().map { readLabel($1, key, $0) },
        series: series, min: axis.min, max: axis.max, ticks: axis.ticks
    )
}

/// A line is read for its shape, so it fills the plot between its own extremes instead of being
/// pinned to zero.
func lineChartModel(_ model: SeriesChartModel) -> SeriesChartModel {
    let values = model.series.flatMap { $0.values.compactMap { $0 } }
    guard !values.isEmpty else { return model }
    let axis = valueAxis(values, targetTicks: 3, includeZero: false)
    return SeriesChartModel(labels: model.labels, series: model.series, min: axis.min, max: axis.max, ticks: axis.ticks)
}

/// Where a value sits on the axis, as a fraction (0-1) from the axis minimum.
func axisFraction(_ model: SeriesChartModel, _ value: Double) -> Double {
    let span = model.max - model.min
    guard span > 0 else { return 0 }
    return (value - model.min) / span
}

/// A stacked chart is measured against its row totals, not its single values; scaling it like a
/// grouped chart would push the top of every stack off the plot.
func barChartModel(_ model: SeriesChartModel, _ variant: BarVariant) -> SeriesChartModel {
    guard variant == .stacked else { return model }
    var totals: [Double] = []
    for rowIndex in model.labels.indices {
        var positive = 0.0
        var negative = 0.0
        for entry in model.series {
            guard let value = entry.values[rowIndex] else { continue }
            if value < 0 { negative += value } else { positive += value }
        }
        totals.append(positive)
        totals.append(negative)
    }
    let axis = valueAxis(totals)
    return SeriesChartModel(labels: model.labels, series: model.series, min: axis.min, max: axis.max, ticks: axis.ticks)
}

/// Bar rectangles per row. Grouped bars all grow from the zero line; stacked bars sit on top of
/// each other in series order. Rows with a missing value simply have one fewer segment — nothing
/// is padded to zero.
func barRows(_ model: SeriesChartModel, _ variant: BarVariant) -> [BarRow] {
    let zero = axisFraction(model, 0)
    return model.labels.enumerated().map { rowIndex, label in
        var segments: [BarSegment] = []
        var stackTop = zero
        var stackBottom = zero
        for entry in model.series {
            guard let value = entry.values[rowIndex] else { continue }
            let point = axisFraction(model, value)
            let text = formatValue(value)
            if variant == .stacked {
                let size = abs(point - zero)
                // Negative stacked values grow downwards from the same baseline; the compiler
                // rejects them, but the renderer must not overlap if one slips through.
                let start = value < 0 ? stackBottom - size : stackTop
                if value < 0 { stackBottom -= size } else { stackTop += size }
                segments.append(BarSegment(seriesIndex: entry.index, size: size, start: start, value: value, text: text))
            } else {
                segments.append(BarSegment(seriesIndex: entry.index, size: abs(point - zero),
                                           start: Swift.min(point, zero), value: value, text: text))
            }
        }
        return BarRow(label: label, segments: segments)
    }
}

/// The end of an upright column that is rounded.
enum BarEnd { case top, bottom }

/// The end on the zero line is always square and only the free end, away from zero, is rounded:
/// the top of a positive column, the bottom of a negative one. In a stack only the outermost
/// segment on each side of zero has a free end; every other segment touches a neighbour at both
/// ends. A segment with no length draws nothing, so it has no end to round. Horizontal rows are
/// 8pt tracks that stay square at both ends, so they never ask. Web `roundedBarEnd`.
func roundedBarEnd(_ row: BarRow, _ segment: BarSegment, _ variant: BarVariant) -> BarEnd? {
    guard segment.size > 0, segment.value != 0 else { return nil }
    let positive = segment.value > 0
    if variant == .stacked {
        // Series stack in order, so the last one on a side is the one furthest from zero.
        let outermost = row.segments.last { $0.size > 0 && $0.value != 0 && ($0.value > 0) == positive }
        guard outermost?.seriesIndex == segment.seriesIndex else { return nil }
    }
    return positive ? .top : .bottom
}

/// Whether every bar can carry its own value beside or above it. Horizontal rows
/// always have room beside the track; a vertical group only has room while the labels stay wider
/// apart than they are long, which is eight bars across a 390pt card. Stacked segments never do:
/// their end is a running total the renderer is not allowed to compute.
func showsValueLabels(_ model: SeriesChartModel, _ layout: BarLayout) -> Bool {
    if layout.variant == .stacked { return false }
    if layout.horizontal { return true }
    return model.series.count <= 2 && model.labels.count * model.series.count <= 8
}

/// A value axis only appears when the bars could not be labelled directly.
func showsValueAxis(_ model: SeriesChartModel, _ layout: BarLayout) -> Bool { !showsValueLabels(model, layout) }

/// One unnamed series needs no key, so it draws without a legend; a named series or more than one
/// gets one.
func showsLegend(_ model: SeriesChartModel, named: Bool) -> Bool { model.series.count > 1 || named }

/// Which series get their first and last value called out under a line.
/// Three or more sets of endpoint labels collide at 390pt, so past two only the lead series is
/// labelled; the rest stay in the legend and in the text alternative.
func endpointSeries(_ model: SeriesChartModel) -> [ChartSeries] {
    model.series.count <= 2 ? model.series : Array(model.series.prefix(1))
}

/// Inline size of the line plot inside the narrowest card (310pt x 284/320).
private let narrowPlotWidth: Double = 275

/// Smallest gap between two markers that still reads as two points, in points.
private let markerMinimumGap: Double = 16

/// Whether every point on a line gets its own marker.
///
/// A month of daily points is 31 markers across 275pt: 9pt apart, drawn 5.5pt wide, which turns the
/// line into a chain of beads and hides the shape the chart exists to show. Past that only the two
/// endpoints keep a marker, because those are the points the endpoint values name. Nothing is
/// dropped from the data or the text alternative, and a chart inside the old twelve-point limit is
/// unchanged. The numbers match `seriesCharts.ts` so both renderers thin the same chart.
func showsPointMarkers(_ model: SeriesChartModel) -> Bool {
    guard model.labels.count >= 2 else { return true }
    return narrowPlotWidth / Double(model.labels.count - 1) >= markerMinimumGap
}

/// Ticks a narrow horizontal scale can label without crowding: the ends, plus the middle one only
/// when the tick count actually has a middle.
func edgeTicks(_ model: SeriesChartModel) -> [Double] {
    let ticks = model.ticks
    if ticks.count <= 3 { return ticks }
    guard let first = ticks.first, let last = ticks.last else { return ticks }
    return ticks.count % 2 == 1 ? [first, ticks[(ticks.count - 1) / 2], last] : [first, last]
}

/* ------------------------------------------------------------------ areas */

enum AreaVariant { case overlay, stacked }

/// One unbroken run of an area: its top edge, and the floor the fill closes on.
struct AreaRun {
    let top: [CGPoint]
    let floor: [CGPoint]
}

struct AreaBand {
    let seriesIndex: Int
    /// Filled shapes, one per unbroken run of values; the top edge is also the 2pt stroke.
    let runs: [AreaRun]
    /// Every drawn vertex in row order, gaps left out: what the shape's outline passes through.
    let points: [CGPoint]
}

/// Stacked areas are measured against row totals, the way stacked bars are; an overlay keeps the
/// shared axis so the two shapes can be compared directly. Either way the axis contains zero,
/// because an area is read from its baseline. The twin of `areaChartModel()` in `seriesCharts.ts`.
func areaChartModel(_ model: SeriesChartModel, _ variant: AreaVariant) -> SeriesChartModel {
    guard variant == .stacked else { return model }
    let totals = model.labels.indices.map { rowIndex in
        model.series.reduce(0.0) { $0 + ($1.values[rowIndex] ?? 0) }
    }
    let axis = valueAxis(totals)
    return SeriesChartModel(labels: model.labels, series: model.series, min: axis.min, max: axis.max, ticks: axis.ticks)
}

/// The filled shapes and their top edges. A row with no number ends the run, so a gap in the data
/// is a gap in the area rather than a silent zero; the shape always closes on the baseline, never
/// on a rounded cap. A run of one point is no shape at all, so it is not filled either. The twin of
/// `areaBands()` in `seriesCharts.ts`.
func areaBands(_ model: SeriesChartModel, _ variant: AreaVariant, _ plot: CGRect) -> [AreaBand] {
    let lastIndex = CGFloat(Swift.max(model.labels.count - 1, 1))
    func atX(_ rowIndex: Int) -> CGFloat { plot.minX + CGFloat(rowIndex) / lastIndex * plot.width }
    func atY(_ value: Double) -> CGFloat { plot.minY + plot.height - CGFloat(axisFraction(model, value)) * plot.height }
    var base = [Double](repeating: 0, count: model.labels.count)
    return model.series.map { entry in
        var runs: [AreaRun] = []
        var points: [CGPoint] = []
        var run: [(row: Int, top: Double, floor: Double)] = []
        func close() {
            if run.count >= 2 {
                runs.append(AreaRun(
                    top: run.map { CGPoint(x: atX($0.row), y: atY($0.top)) },
                    floor: run.map { CGPoint(x: atX($0.row), y: atY($0.floor)) }
                ))
            }
            run = []
        }
        for (rowIndex, value) in entry.values.enumerated() {
            guard let value else { close(); continue }
            let floor = variant == .stacked ? base[rowIndex] : model.min
            let top = variant == .stacked ? floor + value : value
            if variant == .stacked { base[rowIndex] = top }
            run.append((rowIndex, top, floor))
            points.append(CGPoint(x: atX(rowIndex), y: atY(top)))
        }
        close()
        return AreaBand(seriesIndex: entry.index, runs: runs, points: points)
    }
}

/* ----------------------------------------------------------------- slices */

/// One slice, as an angle rather than a path.
///
/// The Web twin returns an SVG path because a single arc command whose ends round to the same point
/// draws nothing, so it halves every arc; a `Path.addArc` has no such degeneracy, and the angles
/// here are the same numbers that path is built from. Angles are degrees clockwise from twelve
/// o'clock; radii are in the model's own 100-unit box, which the view scales to the size it draws at.
struct PieSlice {
    let label: String
    let value: Double
    /// The bound value exactly as it was written, for the list beside the ring.
    let text: String
    /// 0-based slice order; picks the colour, cycling past four.
    let index: Int
    let startAngle: Double
    let sweepAngle: Double
    let outerRadius: CGFloat
    let innerRadius: CGFloat
}

/// Radius of the hole, as a share of the outer radius. A pie has none.
/// 0.618 is the ratio Swift Charts uses in its own donut example.
let donutHole: CGFloat = 0.618

/// Slices in the order the rows arrived, sized by their share of the total.
///
/// The share is geometry, not a number the card shows: the renderer never writes a percentage or a
/// total, because neither is a value the author bound. Rows with no number, or a total of zero,
/// produce nothing so the fallback runs. The twin of `pieSlices()` in `seriesCharts.ts`.
func pieSlices(_ model: SeriesChartModel, donut: Bool, size: CGFloat = 100) -> [PieSlice] {
    guard let entry = model.series.first else { return [] }
    let values = entry.values.map { value in (value ?? 0) > 0 ? value! : 0 }
    let total = values.reduce(0, +)
    guard total > 0 else { return [] }
    let centre = size / 2
    let outer = centre * 0.84
    let inner = donut ? outer * donutHole : 0
    var start = 0.0
    return model.labels.enumerated().map { rowIndex, label in
        let sweep = values[rowIndex] / total * 360
        let slice = PieSlice(label: label, value: values[rowIndex],
                             text: formatValue(values[rowIndex]),
                             index: rowIndex, startAngle: start, sweepAngle: sweep,
                             outerRadius: outer, innerRadius: inner)
        start += sweep
        return slice
    }
}

/// Colour token and opacity for an ordered shape; `series` is 1-based, like the Web token names.
struct OrderedTone: Equatable {
    let series: Int
    let dim: Bool
}

/// Colour token for an ordered shape. There are four series colours, so a fifth or sixth slice
/// reuses the first two at a lower opacity; the name and value next to every slice are what
/// actually tells them apart. The twin of `orderedTone()` in `seriesCharts.ts`.
func orderedTone(_ index: Int) -> OrderedTone {
    OrderedTone(series: (index % maxChartSeries) + 1, dim: index >= maxChartSeries)
}

/* ------------------------------------------------------------------ rings */

struct RadialTrack {
    let label: String
    let value: Double
    /// The bound value exactly as it was written, for the list beside the rings.
    let text: String
    /// 0-based track order, outside in; picks the colour.
    let index: Int
    /// Radius in the model's own 100-unit box.
    let radius: CGFloat
    /// Degrees clockwise from twelve o'clock.
    let sweep: Double
}

/// Outermost track radius, the widest step inwards, and the smallest track, in the 100-unit box.
let radialOuter: CGFloat = 44
private let radialStep: CGFloat = 12
private let radialInnermost: CGFloat = 14

/// One track per row, outside in, scaled against the largest value in the set.
///
/// The scale is the renderer's own reading of the bound numbers, the way the bar chart sizes its
/// bars; the card still shows only the values the author bound, never a share or
/// a total. The twin of `radialTracks()` in `seriesCharts.ts`.
func radialTracks(_ model: SeriesChartModel) -> [RadialTrack] {
    guard let entry = model.series.first else { return [] }
    let values = entry.values.map { value in (value ?? 0) > 0 ? value! : 0 }
    guard let top = values.max(), top > 0 else { return [] }
    // Four tracks need a tighter step, or the innermost ring would be narrower than its own groove.
    let step = Swift.min(radialStep, (radialOuter - radialInnermost) / CGFloat(Swift.max(1, model.labels.count - 1)))
    return model.labels.enumerated().map { rowIndex, label in
        RadialTrack(label: label, value: values[rowIndex],
                    text: formatValue(values[rowIndex]),
                    index: rowIndex,
                    radius: radialOuter - CGFloat(rowIndex) * step,
                    // A full turn stops a thousandth short of closing, so the ends stay apart.
                    sweep: Swift.min(values[rowIndex] / top * 360, 359.999))
    }
}

/* ---------------------------------------------------------------- scatter */

struct ScatterPoint {
    let label: String
    let index: Int
    /// Plot coordinates, in the units of the `CGRect` passed in.
    let x: CGFloat
    let y: CGFloat
    /// Marker radius in points; constant unless a third field carries a weight.
    let radius: CGFloat
    /// Bound values in series order, for the text alternative and the labels.
    let values: [Double]
}

/// Point radius range, in points. The small end still clears a 24pt target with its label.
private let pointMinimumRadius: CGFloat = 4
private let pointMaximumRadius: CGFloat = 11

/// Points drawn with their names beside them; past this only the table names them.
let scatterLabelLimit = 8

private func span(_ values: [Double?]) -> (low: Double, high: Double) {
    let finite = values.compactMap { $0 }
    let low = finite.min() ?? 0
    let high = finite.max() ?? 0
    // A flat axis would divide by zero; centring it keeps the point on the plot.
    return high > low ? (low, high) : (low - 1, high + 1)
}

/// Points placed inside `plot` from the first two named fields, with an optional third read as the
/// marker weight. Each axis is scaled against its own range, so the cloud fills the plot instead of
/// hugging a corner. A row missing either coordinate is dropped rather than placed at a guessed
/// zero. The twin of `scatterPoints()` in `seriesCharts.ts`.
func scatterPoints(_ model: SeriesChartModel, _ plot: CGRect) -> [ScatterPoint] {
    guard model.series.count >= 2 else { return [] }
    let across = model.series[0]
    let up = model.series[1]
    // An axis with no number at all has no range to scale against, so there is nothing to place.
    guard across.values.contains(where: { $0 != nil }), up.values.contains(where: { $0 != nil }) else { return [] }
    let weight = model.series.count >= 3 && model.series[2].values.contains(where: { $0 != nil })
        ? model.series[2] : nil
    let horizontal = span(across.values)
    let vertical = span(up.values)
    let weights = weight.map { span($0.values) }
    var points: [ScatterPoint] = []
    for (rowIndex, label) in model.labels.enumerated() {
        guard let x = across.values[rowIndex], let y = up.values[rowIndex] else { continue }
        let size = weight?.values[rowIndex]
        let ratio = (weights != nil && size != nil)
            ? (size! - weights!.low) / (weights!.high - weights!.low) : nil
        points.append(ScatterPoint(
            label: label,
            index: rowIndex,
            x: plot.minX + CGFloat((x - horizontal.low) / (horizontal.high - horizontal.low)) * plot.width,
            y: plot.minY + plot.height - CGFloat((y - vertical.low) / (vertical.high - vertical.low)) * plot.height,
            radius: ratio == nil
                ? pointMinimumRadius + 1
                : pointMinimumRadius + CGFloat(ratio!) * (pointMaximumRadius - pointMinimumRadius),
            values: model.series.compactMap { $0.values[rowIndex] }
        ))
    }
    return points
}

/// How the name lines up with its point when an edge is in the way.
enum ScatterAlign { case center, start, end }

struct ScatterLabel {
    let index: Int
    let label: String
    /// The name sits under its point instead of above it.
    let below: Bool
    let align: ScatterAlign
    /// Clearance between the point's centre and the near edge of the name, in points.
    let gap: CGFloat
}

/// The plot box point names are placed in: the narrowest card the Widget supports. The plot's
/// height is fixed, and a wider card only spreads the points further apart, so a placement that
/// works here works everywhere.
let scatterLabelBox = CGSize(width: 270, height: 176)

/// One line of the label type role, and the clearance past the marker's edge.
private let scatterLabelLine: CGFloat = 14
private let scatterLabelClearance: CGFloat = 4

/// Where each point's name goes, or nothing when it cannot go anywhere.
///
/// A name is never cut and never hangs outside the plot: it starts above its point and flips below,
/// then to one side, until it fits the box without touching a name already placed. A point that
/// still has nowhere to put its name keeps it in the text alternative only — dropping the label is
/// honest, a clipped or overlapping one is not. The twin of `scatterLabels()` in `seriesCharts.ts`.
func scatterLabels(_ points: [ScatterPoint], box: CGSize = scatterLabelBox) -> [ScatterLabel] {
    var placed: [CGRect] = []
    var names: [ScatterLabel] = []
    for point in points {
        let width = CGFloat(labelWidth(point.label))
        let x = point.x / 100 * box.width
        let y = point.y / 100 * box.height
        let gap = point.radius + scatterLabelClearance
        var chosen: (name: ScatterLabel, rect: CGRect)?
        for below in [false, true] {
            for align in [ScatterAlign.center, .start, .end] {
                let left: CGFloat
                switch align {
                case .center: left = x - width / 2
                case .start: left = x
                case .end: left = x - width
                }
                let top = below ? y + gap : y - gap - scatterLabelLine
                let rect = CGRect(x: left, y: top, width: width, height: scatterLabelLine)
                if rect.minX < 0 || rect.maxX > box.width || rect.minY < 0 || rect.maxY > box.height { continue }
                if placed.contains(where: { $0.intersects(rect) }) { continue }
                chosen = (ScatterLabel(index: point.index, label: point.label, below: below, align: align, gap: gap), rect)
                break
            }
            if chosen != nil { break }
        }
        guard let chosen else { continue }
        placed.append(chosen.rect)
        names.append(chosen.name)
    }
    return names
}

/* ------------------------------------------------------------- row labels */

/// Width of one label character. The labels use the Web `--meta` role: 11-12pt with per-pack
/// tracking, which is 8pt per Latin character in the widest of the five packs. A full-width
/// character takes its own em. The numbers match `seriesCharts.ts` so both renderers turn the same
/// chart sideways for the same labels.
private let labelCharacterWidth: Double = 8
private let labelWideCharacterWidth: Double = 12

/// Breathing room kept between two neighbouring labels.
private let labelGap: Double = 6

/// Inline size of the chart inside the narrowest card the Widget supports, in points.
let narrowChartWidth: Double = 310

/// Room the value axis and its gap take out of the chart's inline size, in points.
let axisGutterWidth: Double = 40

/// The second range runs to U+A4CF, not U+4DBF: the CJK ideographs themselves start at U+4E00, so
/// the shorter range measured every Chinese label as if it were Latin and matched
/// `seriesCharts.ts` only for kana.
private func isWideCharacter(_ scalar: Unicode.Scalar) -> Bool {
    switch scalar.value {
    case 0x1100...0x115F, 0x2E80...0xA4CF, 0xA960...0xA97F, 0xAC00...0xD7A3,
         0xF900...0xFAFF, 0xFE30...0xFE4F, 0xFF00...0xFF60, 0xFFE0...0xFFE6:
        return true
    default:
        return false
    }
}

private func labelWidth(_ label: String) -> Double {
    label.unicodeScalars.reduce(labelGap) { $0 + (isWideCharacter($1) ? labelWideCharacterWidth : labelCharacterWidth) }
}

private func widestLabel(_ labels: [String]) -> Double {
    labels.reduce(0) { Swift.max($0, labelWidth($1)) }
}

/// The pieces of a label that may not be broken. A run of Latin letters, digits or punctuation
/// stays whole. A full-width character is a piece of its own, because CJK writes no spaces:
/// without a break between two characters, a multi-character CJK label could never wrap onto a second
/// line.
private func labelSegments(_ label: String) -> [String] {
    var segments: [String] = []
    var word = ""
    for character in label {
        if character.isWhitespace {
            if !word.isEmpty { segments.append(word) }
            word = ""
        } else if character.unicodeScalars.allSatisfy(isWideCharacter) {
            if !word.isEmpty { segments.append(word) }
            word = ""
            segments.append(String(character))
        } else {
            word.append(character)
        }
    }
    if !word.isEmpty { segments.append(word) }
    return segments
}

/// A space is written back only between two Latin runs; CJK runs together.
private func joinsWithSpace(_ line: String, _ segment: String) -> Bool {
    let previous = line.unicodeScalars.last.map(isWideCharacter) ?? false
    let next = segment.unicodeScalars.first.map(isWideCharacter) ?? false
    return !previous && !next
}

/// The lines a label takes in a column this wide, greedily filled the way a renderer wraps it, or
/// `nil` when one of its unbreakable runs is wider than the column and the label can only be drawn
/// on a sideways chart. The numbers match `seriesCharts.ts` so both renderers make the same choice.
func labelLines(_ label: String, column: Double) -> [String]? {
    var lines: [String] = []
    var line = ""
    for segment in labelSegments(label) {
        if labelWidth(segment) > column { return nil }
        if line.isEmpty {
            line = segment
            continue
        }
        let joined = line + (joinsWithSpace(line, segment) ? " " : "") + segment
        if labelWidth(joined) > column {
            lines.append(line)
            line = segment
        } else {
            line = joined
        }
    }
    lines.append(line)
    return lines
}

/// A label is never cut, never broken inside a word and never rotated, so the layout follows the
/// text instead of the number of categories: a label that fits its own column keeps one line, a
/// longer one wraps onto at most two lines, each centred under its own category, and a label that
/// even two lines cannot hold turns the whole chart on its side, where every category has a row of
/// its own. Every label stays over the bars it names; the previous rule staggered alternate labels
/// onto a second row, which moved them away from their own category.
func rowLabelLayout(_ labels: [String]) -> RowLabelLayout {
    guard !labels.isEmpty else { return .flat }
    if labels.count > maxUprightCategories { return .horizontal }
    let column = (narrowChartWidth - axisGutterWidth) / Double(labels.count)
    // Step 1 measures the whole label, step 2 the longest run inside it.
    if widestLabel(labels) <= column { return .flat }
    let wraps = labels.allSatisfy { label in
        guard let lines = labelLines(label, column: column) else { return false }
        return lines.count <= maxLabelLines
    }
    return wraps ? .wrapped : .horizontal
}

/* ------------------------------------------------------------------ radar */

/*
 Where a radar axis name goes, and how big the polygon has to be to leave room for it.

 The drawing is a fixed box, laid out once for the narrowest card the Widget supports, exactly the
 way the share and ring charts keep one drawn size at every width: a radar is read for the shape of
 its polygon, and the shape does not get clearer by being stretched across a wide card. Everything
 here is the Swift twin of the radar block in `seriesCharts.ts`, so both renderers place the same
 name on the same side at the same radius.
 */

/// How a name lines up with the point it is anchored to, across and down.
enum RadarAnchor: Equatable { case start, middle, end }

enum RadarRise: Equatable { case above, middle, below }

struct RadarAxisLabel: Equatable {
    /// Axis index, clockwise from twelve o'clock.
    let index: Int
    /// One or two lines from `labelLines`: never cut, never broken inside a word.
    let lines: [String]
    /// Horizontal alignment of the text block at `x`.
    let anchor: RadarAnchor
    /// Which side of its vertex the block sits on; `middle` centres it on the vertex.
    let rise: RadarRise
    /// The anchor point, in the radar box.
    let x: CGFloat
    /// Top edge of the text block, in the radar box.
    let top: CGFloat
}

struct RadarLayout {
    let width: CGFloat
    let height: CGFloat
    let centre: CGPoint
    /// Radius the outermost ring and a 1.0 score reach.
    let radius: CGFloat
    /// Placed names in axis order; empty when `row` is true.
    let labels: [RadarAxisLabel]
    /// True when no radius could hold every name and they all drop to one row under the chart.
    let row: Bool
}

struct RadarGrid {
    let rings: [[CGPoint]]
    let spokes: [CGPoint]
}

/// The radar box is as wide as the chart inside the narrowest card, in points.
let radarBoxWidth: CGFloat = CGFloat(narrowChartWidth)

/// The polygon's natural radius, the smallest it may shrink to, and the step it shrinks by. The
/// natural radius is the size S16 already drew at (38 of a 100-unit box scaled to 180pt), so a
/// radar whose names fit is not made smaller by this change.
let radarRadius: CGFloat = 68
private let radarMinimumRadius: CGFloat = 44
private let radarRadiusStep: CGFloat = 4

/// Clearance from a vertex to the near edge of its name, and one line of the name, in points.
private let radarLabelGap: CGFloat = 8
let radarLabelLine: CGFloat = 14

/// Breathing room kept inside the box's own edges.
private let radarEdgePad: CGFloat = 2

/// How far off the centre line a vertex has to sit before it counts as being on that side. A vertex
/// on the vertical gets a centred name, one on the horizontal gets a name centred on its own line.
private let radarSide = 0.15

/// Guide rings, as fractions of the declared 0-1 range. Two is what the reading needs — "past
/// halfway" and "at the top" — and the spokes already say how many axes there are; a quarter ring
/// is 22pt across at the narrowest card and only adds clutter at the centre, where every polygon is
/// at its busiest.
let radarRings: [CGFloat] = [0.5, 1]

/// Height of the box at a given radius: the polygon plus the tallest name it can carry, on both
/// sides. The room is always reserved for the tallest name a rule allows, so the vertical always
/// fits and the fit test below only ever has to measure width — and a polygon that shrank to make
/// room takes a shorter box with it instead of leaving a band of nothing.
func radarBoxHeight(_ radius: CGFloat) -> CGFloat {
    2 * (radius + radarLabelGap + CGFloat(maxLabelLines) * radarLabelLine)
}

/// Angle of one axis in radians, starting at twelve o'clock and running clockwise.
func radarAngle(_ index: Int, count: Int) -> Double {
    -Double.pi / 2 + Double(index) * Double.pi * 2 / Double(Swift.max(count, 3))
}

/// Vertex coordinates of one radar face. Values outside 0-1 are clamped, because an axis only
/// reaches the outer ring; a row with no number sits at the centre rather than breaking the closed
/// shape. The twin of `radarPoints()` in `seriesCharts.ts`.
func radarPoints(_ values: [Double?], radius: CGFloat, centre: CGPoint) -> [CGPoint] {
    values.enumerated().map { index, raw in
        let angle = radarAngle(index, count: values.count)
        let value = Swift.min(Swift.max(raw ?? 0, 0), 1)
        return CGPoint(x: centre.x + CGFloat(cos(angle) * value) * radius,
                       y: centre.y + CGFloat(sin(angle) * value) * radius)
    }
}

/// The grid behind the faces: one hairline polygon per ring and one spoke from the centre to each
/// vertex.
///
/// The rings are polygons, not circles, because the data is a polygon: a circle only touches the
/// axes it happens to cross, so it cannot tell a reader where "half" is on the axis they are
/// looking at. The spokes are what tie a vertex to the name printed outside it. The twin of
/// `radarGrid()` in `seriesCharts.ts`.
func radarGrid(_ count: Int, radius: CGFloat, centre: CGPoint) -> RadarGrid {
    let full = [Double?](repeating: 1, count: Swift.max(count, 3))
    return RadarGrid(
        rings: radarRings.map { radarPoints(full, radius: radius * $0, centre: centre) },
        spokes: radarPoints(full, radius: radius, centre: centre),
    )
}

/// Width a name may take at `x`, given how it lines up there.
private func radarColumn(_ x: CGFloat, anchor: RadarAnchor, width: CGFloat) -> CGFloat {
    switch anchor {
    case .start: return width - x - radarEdgePad
    case .end: return x - radarEdgePad
    case .middle: return 2 * Swift.min(x - radarEdgePad, width - x - radarEdgePad)
    }
}

/// Every name placed at this radius, or `nil` as soon as one of them cannot fit.
private func radarNames(_ labels: [String], radius: CGFloat, centre: CGPoint, width: CGFloat) -> [RadarAxisLabel]? {
    var placed: [RadarAxisLabel] = []
    for (index, label) in labels.enumerated() {
        let angle = radarAngle(index, count: labels.count)
        let across = cos(angle)
        let down = sin(angle)
        // The anchor sits straight out from the vertex, so the name clears the polygon on the
        // diagonals as well as on the axes.
        let x = centre.x + (radius + radarLabelGap) * CGFloat(across)
        let y = centre.y + (radius + radarLabelGap) * CGFloat(down)
        let anchor: RadarAnchor = across > radarSide ? .start : (across < -radarSide ? .end : .middle)
        let rise: RadarRise = down < -radarSide ? .above : (down > radarSide ? .below : .middle)
        guard let lines = labelLines(label, column: Double(radarColumn(x, anchor: anchor, width: width))),
              lines.count <= maxLabelLines else { return nil }
        let block = CGFloat(lines.count) * radarLabelLine
        let top: CGFloat
        switch rise {
        case .above: top = y - block
        case .below: top = y
        case .middle: top = y - block / 2
        }
        placed.append(RadarAxisLabel(index: index, lines: lines, anchor: anchor, rise: rise, x: x, top: top))
    }
    return placed
}

/**
 Where every axis name goes, and how large the polygon may be.

 Each name sits outside its own vertex, lined up by the side of the chart it is on: a vertex on the
 right starts its name there and runs outwards, one on the left ends it there, and one straight
 above or below the centre gets a centred name. Nothing is rotated and nothing is cut. A name that
 does not fit on one line wraps onto a second with the same `labelLines` rule the bar chart uses,
 and if two lines still do not fit, the polygon shrinks — a smaller polygon moves its side vertices
 inwards, which is exactly the room a side name needs. Only when the smallest polygon still cannot
 hold every name do all the names drop to one row under the chart, the way S16 drew them before. It
 is all or nothing: half the names beside their vertices and half in a row below would be read as
 two different things. The twin of `radarLayout()` in `seriesCharts.ts`.
 */
func radarLayout(_ labels: [String], width: CGFloat = radarBoxWidth) -> RadarLayout {
    var radius = radarRadius
    while radius >= radarMinimumRadius {
        let height = radarBoxHeight(radius)
        let centre = CGPoint(x: width / 2, y: height / 2)
        if let placed = radarNames(labels, radius: radius, centre: centre, width: width) {
            // The box reserved room for the tallest name the rule allows; now that every name is
            // placed, it is trimmed to the one that actually reaches furthest, so a chart whose
            // names all fit on one line does not carry a band of nothing.
            let first = placed.map(\.top).min() ?? 0
            let last = placed.map { $0.top + CGFloat($0.lines.count) * radarLabelLine }.max() ?? height
            return RadarLayout(
                width: width,
                height: last - first,
                centre: CGPoint(x: centre.x, y: centre.y - first),
                radius: radius,
                labels: placed.map {
                    RadarAxisLabel(index: $0.index, lines: $0.lines, anchor: $0.anchor,
                                   rise: $0.rise, x: $0.x, top: $0.top - first)
                },
                row: false,
            )
        }
        radius -= radarRadiusStep
    }
    // No name is drawn beside the polygon, so the box keeps only the drawing.
    let height = 2 * (radarRadius + radarLabelGap)
    return RadarLayout(width: width, height: height, centre: CGPoint(x: width / 2, y: height / 2),
                       radius: radarRadius, labels: [], row: true)
}

struct ChartTable {
    /// Row-label column header first, then one header per series.
    let columns: [String]
    let rows: [(label: String, cells: [String])]
}

/// The text alternative. It carries every row and every series, and the unit rides in the column
/// header instead of being glued onto each number.
func chartTable(_ model: SeriesChartModel, unit: String?) -> ChartTable {
    let suffix = (unit?.isEmpty == false) ? " (\(unit!))" : ""
    return ChartTable(
        columns: [""] + model.series.map { "\($0.label)\(suffix)" },
        rows: model.labels.enumerated().map { rowIndex, label in
            (label, model.series.map { entry in
                entry.values[rowIndex].map(formatValue) ?? "—"
            })
        }
    )
}

/// The table spoken as one string. VoiceOver reads the plot as one element, so it repeats every
/// row and every series — what the Web renderer's visually hidden table carries.
func chartTableSpeech(_ model: SeriesChartModel, unit: String?, summary: String?) -> String {
    let table = chartTable(model, unit: unit)
    let head = Array(table.columns.dropFirst())
    let body = table.rows.map { row in
        let cells = row.cells.enumerated().map { index, cell in
            "\(index < head.count ? head[index] : "") \(cell)".trimmingCharacters(in: .whitespaces)
        }
        return "\(row.label): " + cells.joined(separator: ", ")
    }.joined(separator: "; ")
    if let summary, !summary.isEmpty { return "\(summary). \(body)" }
    return body
}

/**
 Width one value column under a radar needs, in points.

 The column has to hold a 0-1 score and, when there are two series, the series name over it. A
 fixed column wrapped "Northwind" into "North"/"wind", and a name broken in the middle is exactly
 what this chart's label rules forbid. Past the cap the head wraps instead of eating the room the
 axis names need on the other side of the row. The twin of `radarValueColumn()` in
 `seriesCharts.ts`.
 */
private let radarValueColumnMinimum: CGFloat = 38
private let radarValueColumnMaximum: CGFloat = 96

func radarValueColumn(_ model: SeriesChartModel) -> CGFloat {
    let table = chartTable(model, unit: nil)
    let texts = (model.series.count > 1 ? model.series.map(\.label) : []) + table.rows.flatMap(\.cells)
    let widest = texts.map { CGFloat(labelWidth($0)) }.max() ?? radarValueColumnMinimum
    return Swift.min(radarValueColumnMaximum, Swift.max(radarValueColumnMinimum, widest))
}

/* ---------------------------------------------------------- scatter chart */

/*
 The scatter chart (S47) reads its rows the way the line chart does — one `labelField` and up to
 four `seriesFields` — except that the label field holds a number: each row is one x value, and
 each series a y value drawn as a point at it. A row with no number for a series simply has no
 point for it, so two groups measured at different x values share one list of rows. The twin of
 the scatter chart section of `seriesCharts.ts`.
 */

/// Marker shape per series index, so a series is identifiable without colour.
enum ScatterMark: CaseIterable { case circle, square, triangle, diamond }

func scatterMark(_ seriesIndex: Int) -> ScatterMark {
    ScatterMark.allCases[((seriesIndex % 4) + 4) % 4]
}

/// Half the side of the box every marker is drawn in; the Web draws it 12px wide.
let scatterMarkBox: CGFloat = 6

/// The circle marker's radius, the Web `SCATTER_MARK_PATHS.circle`.
let scatterCircleRadius: CGFloat = 4

/// A polygon marker's corners around (0, 0), the same geometry as the Web `SCATTER_MARK_PATHS`;
/// empty for the circle. Each covers about the area of the 8-unit circle, so no series looks
/// heavier than another. `grow` pushes every edge out evenly, which is how the 1-unit surface
/// ring is drawn under the fill.
func scatterMarkVertices(_ mark: ScatterMark, grow: CGFloat = 0) -> [CGPoint] {
    switch mark {
    case .circle:
        return []
    case .square:
        let half = 3.5 + grow
        return [CGPoint(x: -half, y: -half), CGPoint(x: half, y: -half), CGPoint(x: half, y: half), CGPoint(x: -half, y: half)]
    case .triangle:
        // Offsetting each edge by `grow` moves the apex about twice as far as the base corners.
        return [CGPoint(x: 0, y: -5 - grow * 2), CGPoint(x: 4.8 + grow * 1.73, y: 3.4 + grow),
                CGPoint(x: -4.8 - grow * 1.73, y: 3.4 + grow)]
    case .diamond:
        let reach = 4.8 + grow * 1.41
        return [CGPoint(x: 0, y: -reach), CGPoint(x: reach, y: 0), CGPoint(x: 0, y: reach), CGPoint(x: -reach, y: 0)]
    }
}

struct ScatterAxis: Equatable {
    let min: Double
    let max: Double
    let ticks: [Double]
}

struct ScatterChartPoint {
    let seriesIndex: Int
    let rowIndex: Int
    /// The bound values.
    let x: Double
    let y: Double
    /// Where the point sits, as fractions (0-1) from the plot's leading and bottom edges.
    let left: Double
    let bottom: Double
}

struct ScatterChartModel {
    /// One entry per row: its x value, or `nil` when the row has none.
    let xs: [Double?]
    let series: [ChartSeries]
    let x: ScatterAxis
    let y: ScatterAxis
    /// Every drawable point, series by series in row order.
    let points: [ScatterChartPoint]
}

/// Ticks per axis the plot aims for, before rounding to a readable step.
private let scatterTargetTicks = 4.0

/// How far a flat axis reaches either side of its one value: a tenth of it, and at least 1.
private let scatterFlatReach = 0.1

/// The largest magnitude a scatter value may have (Web `SCATTER_MAX_MAGNITUDE`). Below it every
/// span, step, tick and bound the axes are built from is finite; -1e308 and 1e308 are each
/// finite, but the span between them is not. The LP-MDX compiler refuses such rows; a renderer
/// given them anyway draws the fallback.
let scatterMaxMagnitude = 1e300

/// The most steps an axis is built from; four are aimed for, so more means a broken step.
private let scatterMaxSteps = 10.0

/// Past this many steps from zero a tick is already a whole number of them, so is kept as is.
private let scatterExactSteps = 1e15

/// 10^`exponent` as the double nearest it, read from its decimal text rather than from `pow`, so
/// it is the same double on every platform (the JVM's `Math.pow(10, -5)` is one unit off). Every
/// scatter step is computed with the same operations in the same order as Web's `decimalPower`,
/// `decimalExponent`, `scatterStep` and `roundTick`.
private func decimalPower(_ exponent: Int) -> Double {
    Double("1e\(exponent)") ?? .nan
}

/// The largest e with `decimalPower(e) <= value`, for a positive finite value; `log10` is only a guess.
private func decimalExponent(_ value: Double) -> Int {
    let guess = Int(log10(value).rounded(.down))
    if decimalPower(guess) > value { return guess - 1 }
    return decimalPower(guess + 1) <= value ? guess + 1 : guess
}

/// A readable step (1, 2 or 5 times a power of ten) at least `rough`.
private func scatterStep(_ rough: Double) -> Double {
    let magnitude = decimalPower(decimalExponent(rough))
    let fraction = rough / magnitude
    let factor = fraction <= 1 ? 1.0 : fraction <= 2 ? 2.0 : fraction <= 5 ? 5.0 : 10.0
    return factor * magnitude
}

/// `value` rounded (half up) one decimal place finer than `step`, read back from its decimal
/// digits so it carries no float noise at any magnitude: 3 x 0.2 reads 0.6, and 3 x 1e-25 reads
/// 3e-25. A value too far from zero for that, or a place that cannot be represented, is kept.
/// Nothing non-finite is ever turned into an integer.
private func roundTick(_ value: Double, _ step: Double) -> Double {
    guard value != 0, value.isFinite else { return value }
    let place = decimalExponent(step) - 1
    let scale = decimalPower(abs(place))
    guard scale.isFinite, scale != 0 else { return value }
    let scaled = place >= 0 ? value / scale : value * scale
    guard scaled.isFinite, abs(scaled) < scatterExactSteps else { return value }
    guard let rounded = Double("\(Int64((scaled + 0.5).rounded(.down)))e\(place)"), rounded.isFinite else { return value }
    return rounded
}

/// Rounded bounds and ticks for one axis, hugging the data like the line chart's value axis
/// (Web `scatterAxis`). The step comes from the span, never from the size of the values, so
/// millisecond timestamps 12 ms apart get ticks 5 ms apart. The ticks are counted before they are
/// built and there are never more than `scatterMaxSteps + 1`, so no loop runs on a float counter.
/// When the step cannot be told apart from the values (it underflows, adding it changes nothing,
/// or its ticks are not strictly increasing and around the data), the axis is just the two true
/// endpoints. A flat axis keeps its one value as its only tick, in the middle of a reach of a
/// tenth of it either side (at least 1).
func scatterAxis(_ values: [Double]) -> ScatterAxis {
    let low = values.min() ?? 0
    let high = values.max() ?? 0
    if low == high {
        let reach = Swift.max(abs(low) * scatterFlatReach, 1)
        return ScatterAxis(min: low - reach, max: low + reach, ticks: [low])
    }
    let endpoints = ScatterAxis(min: low, max: high, ticks: [low, high])
    let rough = (high - low) / scatterTargetTicks
    guard rough > 0, rough.isFinite else { return endpoints }
    let step = scatterStep(rough)
    guard step > 0, step.isFinite, low + step != low, high - step != high else { return endpoints }
    let start = (low / step).rounded(.down) * step
    let count = ((high - start) / step).rounded(.up)
    guard start.isFinite, count.isFinite, count >= 1, count <= scatterMaxSteps else { return endpoints }
    let ticks = (0...Int(count)).map { roundTick(start + Double($0) * step, step) }
    let ordered = ticks.indices.allSatisfy { ticks[$0].isFinite && ($0 == 0 || ticks[$0] > ticks[$0 - 1]) }
    guard ordered, ticks[0] <= low, ticks[ticks.count - 1] >= high else { return endpoints }
    return ScatterAxis(min: ticks[0], max: ticks[ticks.count - 1], ticks: ticks)
}

func scatterAxisFraction(_ axis: ScatterAxis, _ value: Double) -> Double {
    let span = axis.max - axis.min
    return span > 0 ? (value - axis.min) / span : 0.5
}

/// The drawable scatter, or `nil` when there is no point to draw. As for the other charts,
/// `seriesFields` is required and `labelField` defaults to `"label"`; a row whose x is not a
/// number has no point in any series.
func readScatterChart(rows: [Record], labelField: String?, seriesFields: [String], seriesLabels: [String]) -> ScatterChartModel? {
    guard let base = readSeriesChart(rows: rows, labelField: labelField, seriesFields: seriesFields, seriesLabels: seriesLabels) else {
        return nil
    }
    let key = (labelField?.isEmpty == false) ? labelField! : "label"
    let xs = rows.map { chartNumber($0, key) }
    let pairs: [(series: Int, row: Int, x: Double, y: Double)] = base.series.flatMap { entry in
        entry.values.enumerated().compactMap { rowIndex, y in
            guard let x = xs[rowIndex], let y else { return nil }
            return (entry.index, rowIndex, x, y)
        }
    }
    guard !pairs.isEmpty else { return nil }
    guard pairs.allSatisfy({ abs($0.x) < scatterMaxMagnitude && abs($0.y) < scatterMaxMagnitude }) else { return nil }
    let x = scatterAxis(pairs.map(\.x))
    let y = scatterAxis(pairs.map(\.y))
    return ScatterChartModel(
        xs: xs, series: base.series, x: x, y: y,
        points: pairs.map {
            ScatterChartPoint(seriesIndex: $0.series, rowIndex: $0.row, x: $0.x, y: $0.y,
                              left: scatterAxisFraction(x, $0.x), bottom: scatterAxisFraction(y, $0.y))
        }
    )
}

enum ScatterTickAlign: Equatable { case start, center, end }

struct ScatterTick: Equatable {
    let value: Double
    let label: String
    let align: ScatterTickAlign
}

/// The x ticks that are labelled, and how (Web `scatterXTicks`). Every tick while the labels fit
/// side by side in the narrowest card; past that, the ends and the middle tick. When even those
/// do not fit — large values a short span apart, such as timestamps — the first keeps its full
/// value and the others are written as offsets from it ("+5"). The first label starts at its tick
/// and the last ends at its tick; a lone tick is centred.
func scatterXTicks(_ axis: ScatterAxis) -> [ScatterTick] {
    let ticks = axis.ticks
    guard let first = ticks.first, let last = ticks.last else { return [] }
    let room = narrowChartWidth - axisGutterWidth
    func labelled(_ values: [Double], _ labels: [String]) -> [ScatterTick] {
        values.enumerated().map { index, value in
            let align: ScatterTickAlign = values.count == 1 ? .center
                : index == 0 ? .start : index == values.count - 1 ? .end : .center
            return ScatterTick(value: value, label: labels[index], align: align)
        }
    }
    let full = ticks.map(formatValue)
    if widestLabel(full) * Double(ticks.count) <= room { return labelled(ticks, full) }
    let thinned = ticks.count % 2 == 1 ? [first, ticks[(ticks.count - 1) / 2], last] : [first, last]
    let thinnedFull = thinned.map(formatValue)
    if widestLabel(thinnedFull) * Double(thinned.count) <= room { return labelled(thinned, thinnedFull) }
    let offsets = thinned.enumerated().map { index, value in
        index == 0 ? thinnedFull[0] : "+" + formatValue(roundTick(value - first, ticks[1] - ticks[0]))
    }
    if offsets.map(labelWidth).reduce(0, +) <= room { return labelled(thinned, offsets) }
    return labelled([first, last], [first, last].map(formatValue))
}

/// The text alternative: one row per record, its x value first and then every series, so each
/// point is read with both of its numbers.
func scatterTable(_ model: ScatterChartModel, xName: String, unit: String?) -> ChartTable {
    let suffix = (unit?.isEmpty == false) ? " (\(unit!))" : ""
    return ChartTable(
        columns: [xName] + model.series.map { "\($0.label)\(suffix)" },
        rows: model.xs.enumerated().map { rowIndex, x in
            (x.map(formatValue) ?? "—", model.series.map { entry in entry.values[rowIndex].map(formatValue) ?? "—" })
        }
    )
}

/// The table spoken as one string, the way `chartTableSpeech` reads the other charts: the
/// summary first, then every row with its x named.
func scatterTableSpeech(_ model: ScatterChartModel, xName: String, unit: String?, summary: String?) -> String {
    let table = scatterTable(model, xName: xName, unit: unit)
    let head = Array(table.columns.dropFirst())
    let body = table.rows.map { row in
        let cells = row.cells.enumerated().map { index, cell in
            "\(index < head.count ? head[index] : "") \(cell)".trimmingCharacters(in: .whitespaces)
        }
        return "\(xName) \(row.label): " + cells.joined(separator: ", ")
    }.joined(separator: "; ")
    if let summary, !summary.isEmpty { return "\(summary). \(body)" }
    return body
}
