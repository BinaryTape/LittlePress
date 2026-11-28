#if canImport(UIKit)
import Foundation
import SwiftUI
import UIKit
import LittlePressSurfaceSpec

/*
 The bar and line charts (S42, S43), for one series or several.

 Horizontal bars are a row grid: one row per category, one 8pt square track per series on the
 muted surface, with the value beside it. The line is a canvas with three hairline rules, a 2pt
 stroke and enlarged endpoints. Labels and values use the same uppercase meta type in both. One
 unnamed series draws in the accent colour with no legend. Extra series add a legend, a dash
 pattern per line, and — only when direct labels no longer fit — a value axis. Geometry and text
 live in `SeriesChartModel.swift`, shared with the tests and kept in step with the Web renderer's
 `seriesCharts.ts`.
 */

/// Plot height of a vertical bar chart, matching the Web `--lp-series-height`.
private let barPlotHeight: CGFloat = 116

/// One lane of a horizontal chart: an 8pt track.
private let laneHeight: CGFloat = 8

/// Column width of one vertical bar, and of one stacked column.
private let slotWidth: CGFloat = 18
private let stackedSlotWidth: CGFloat = 24

/// Corner radius of a column's free end, matching the Web `.lp-series-bar.round-top`.
private let barRadius: CGFloat = 3

/// Breathing room on each side of a label's own column.
private let labelCellPadding: Double = 2

/**
 Series colours.

 With a Host appearance (`.littlePressAppearance`) the series are the theme's `series1`…`series4`,
 repeating. Without one these are Atlas's own `catalog/styles/packs/neutral.json` values for
 `--series-2..4`, light and dark, and `series-1` is the neutral accent, so a chart with one series
 draws in the accent colour.
 */
@available(iOS 18.0, *)
struct SeriesPalette {
    let colors: StaticPreviewColors
    let dark: Bool

    private static let light: [UInt32] = [0x0072F5, 0xC88200, 0x8E4EC6]
    private static let darkTones: [UInt32] = [0x0072F5, 0xFFB224, 0x8E4EC6]

    func tone(_ index: Int) -> Color {
        if let themed = colors.seriesColor(max(index, 0)) { return themed }
        guard index > 0 else { return colors.accent }
        let pack = dark ? Self.darkTones : Self.light
        return Self.color(pack[(index - 1) % pack.count])
    }

    /// Foundation keeps its own hex helper internal, so Atlas converts its own pack values.
    static func color(_ hex: UInt32) -> Color {
        Color(.sRGB, red: Double((hex >> 16) & 255) / 255,
              green: Double((hex >> 8) & 255) / 255, blue: Double(hex & 255) / 255, opacity: 1)
    }
}

/// Only the caption shows under a multi-series chart: the unit rides on the legend names and the
/// summary belongs to the text alternative, the way the Web renderer writes both.
@available(iOS 18.0, *)
struct ChartCaption: View {
    let props: Record
    let colors: StaticPreviewColors
    var body: some View {
        if let caption = atlasText(props, "caption") {
            Text(caption).font(.caption).foregroundStyle(colors.secondaryText)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// Uppercase meta type, the way `.lp-meta` renders every chart label and value on the Web.
@available(iOS 18.0, *)
struct Meta: View {
    let text: String
    var bold = false
    var size: CGFloat = 12
    let colors: StaticPreviewColors
    var body: some View {
        Text(text.uppercased())
            .font(.system(size: size, weight: bold ? .bold : .medium))
            .foregroundStyle(colors.secondaryText)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// Series names always read as text, never as a bare colour chip. Lines repeat their dash pattern
/// in the swatch so the legend matches what is drawn. The unit rides on the names, so it never
/// floats alone and never gets glued onto a number.
@available(iOS 18.0, *)
struct SeriesLegend: View {
    let model: SeriesChartModel
    let unit: String?
    let stroke: Bool
    let palette: SeriesPalette
    /// Draw each series' scatter marker as its swatch.
    var marks = false
    @ScaledMetric(relativeTo: .caption) private var captionSize: CGFloat = 12

    var body: some View {
        FlowLayout(spacing: 12, lineSpacing: 2) {
            ForEach(model.series.indices, id: \.self) { position in
                let entry = model.series[position]
                HStack(spacing: 5) {
                    if marks {
                        ScatterMarkSwatch(mark: scatterMark(entry.index), tone: palette.tone(entry.index))
                            .frame(width: 10, height: 10)
                    } else if stroke {
                        DashSwatch(pattern: seriesDash[entry.index % seriesDash.count], tone: palette.tone(entry.index))
                            .frame(width: 18, height: 8)
                    } else {
                        Rectangle().fill(palette.tone(entry.index)).frame(width: 8, height: 8)
                    }
                    Text(unit?.isEmpty == false ? "\(entry.label) (\(unit!))" : entry.label)
                        .font(.system(size: captionSize))
                        .foregroundStyle(palette.colors.secondaryText)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }
}

@available(iOS 18.0, *)
struct DashSwatch: View {
    let pattern: [CGFloat]?
    let tone: Color
    var body: some View {
        Canvas { context, size in
            var path = Path()
            path.move(to: CGPoint(x: 0, y: size.height / 2))
            path.addLine(to: CGPoint(x: size.width, y: size.height / 2))
            context.stroke(path, with: .color(tone), style: StrokeStyle(lineWidth: 2, lineCap: .round, dash: pattern ?? []))
        }
        .accessibilityHidden(true)
    }
}

/// Wraps the legend onto more lines instead of squeezing or cutting a series name.
@available(iOS 18.0, *)
struct FlowLayout: Layout {
    let spacing: CGFloat
    let lineSpacing: CGFloat
    /// Centres each line, the way the radar's axis-name row is centred on the Web and in Compose.
    var centred = false

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        var rows = 1
        var cursor: CGFloat = 0
        var height: CGFloat = 0
        var lineHeight: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if cursor > 0, cursor + spacing + size.width > width {
                height += lineHeight + lineSpacing
                lineHeight = 0
                cursor = 0
                rows += 1
            }
            cursor += (cursor > 0 ? spacing : 0) + size.width
            lineHeight = Swift.max(lineHeight, size.height)
        }
        return CGSize(width: proposal.width ?? cursor, height: height + lineHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var top = bounds.minY
        for line in lines(in: bounds.width, subviews: subviews) {
            let width = line.views.reduce(0) { $0 + $1.size.width } + spacing * CGFloat(line.views.count - 1)
            var cursor = bounds.minX + (centred ? Swift.max(0, bounds.width - width) / 2 : 0)
            for entry in line.views {
                entry.view.place(at: CGPoint(x: cursor, y: top), proposal: ProposedViewSize(entry.size))
                cursor += entry.size.width + spacing
            }
            top += line.height + lineSpacing
        }
    }

    private struct Line {
        var views: [(view: LayoutSubview, size: CGSize)] = []
        var height: CGFloat = 0
    }

    /// The greedy line breaks both passes share, so a measured height matches a placed one.
    private func lines(in width: CGFloat, subviews: Subviews) -> [Line] {
        var lines: [Line] = [Line()]
        var cursor: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if cursor > 0, cursor + spacing + size.width > width {
                lines.append(Line())
                cursor = 0
            }
            cursor += (cursor > 0 ? spacing : 0) + size.width
            lines[lines.count - 1].views.append((view, size))
            lines[lines.count - 1].height = Swift.max(lines[lines.count - 1].height, size.height)
        }
        return lines
    }
}

/// One lane: the 8pt track, with each segment placed along it.
@available(iOS 18.0, *)
struct SeriesLane: View {
    let segments: [BarSegment]
    let palette: SeriesPalette
    var body: some View {
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                Rectangle().fill(palette.colors.mutedSurface)
                ForEach(segments.indices, id: \.self) { index in
                    let segment = segments[index]
                    Rectangle().fill(palette.tone(segment.seriesIndex))
                        .frame(width: proxy.size.width * CGFloat(segment.size))
                        .offset(x: proxy.size.width * CGFloat(segment.start))
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .frame(height: laneHeight)
    }
}

@available(iOS 18.0, *)
struct SeriesBarsView: View {
    let node: StaticNode
    let model: SeriesChartModel
    let palette: SeriesPalette
    @ScaledMetric(relativeTo: .caption) private var tickSize: CGFloat = 11
    @ScaledMetric(relativeTo: .caption) private var labelRoom: CGFloat = 18

    private var colors: StaticPreviewColors { palette.colors }
    private var variant: BarVariant { atlasText(node.props, "variant") == "stacked" ? .stacked : .grouped }
    private var unit: String? { atlasText(node.props, "unit") }
    private var named: Bool { !strings(node.props, "seriesLabels").isEmpty }

    var body: some View {
        let plot = barChartModel(model, variant)
        let rows = barRows(plot, variant)
        let labelLayout = rowLabelLayout(model.labels)
        let sideways = atlasText(node.props, "orientation") == "horizontal"
        VStack(alignment: .leading, spacing: 8) {
            Heading(props: node.props, colors: colors)
            if showsLegend(model, named: named) {
                SeriesLegend(model: model, unit: unit, stroke: false, palette: palette)
            }
            let horizontal = sideways || labelLayout == .horizontal
            let direct = showsValueLabels(model, BarLayout(variant: variant, horizontal: horizontal, named: named))
            // Upright bars with direct value labels have no axis to carry the unit, so it sits on
            // its own line above the plot. It lives outside the fixed-height box below on purpose:
            // when it was inside, the box was measured without it and the category labels were
            // pushed out of the chart onto whatever came next.
            if !horizontal && direct, let unit {
                Text(unit).font(.system(size: tickSize)).foregroundStyle(colors.secondaryText)
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
            Group {
                if horizontal {
                    // A grid sizes itself to its rows, so a category name that wraps onto two or
                    // three lines makes its row taller. A fixed height counted one line per row,
                    // and the last rows spilled over the caption and the next heading.
                    horizontalBars(plot: plot, rows: rows, direct: direct, axis: !direct)
                        .frame(maxWidth: .infinity, alignment: .topLeading)
                } else {
                    GeometryReader { proxy in
                        // The labels wrap against the column this card actually gives, so a wide
                        // card keeps more of them on one line than the narrow reference allows.
                        verticalBars(plot: plot, rows: rows, direct: direct, axis: !direct, width: Double(proxy.size.width))
                            .frame(width: proxy.size.width, alignment: .topLeading)
                    }
                    .frame(height: chartHeight(labelLayout: labelLayout, horizontal: horizontal, direct: direct, rows: rows))
                }
            }
            // The drawing is replaced by the table, the way the Web renderer hides the plot and
            // offers a visually hidden table instead.
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(chartTableSpeech(model, unit: unit, summary: atlasText(node.props, "summary")))
            ChartCaption(props: node.props, colors: colors)
        }
    }

    /// A plot never scrolls and never clips, so its box is measured, not guessed.
    private func chartHeight(labelLayout: RowLabelLayout, horizontal: Bool, direct: Bool, rows: [BarRow]) -> CGFloat {
        if horizontal {
            let lanes = variant == .stacked ? 1 : model.series.count
            let row = CGFloat(lanes) * laneHeight + CGFloat(lanes - 1) * 7
            return CGFloat(rows.count) * Swift.max(row, tickSize * 1.4) + CGFloat(rows.count - 1) * 14
                + (direct ? 0 : tickSize * 1.4 + 14)
        }
        let lines: CGFloat = labelLayout == .flat ? 1 : CGFloat(maxLabelLines)
        return barPlotHeight + (direct ? labelRoom : 0) + 4 + lines * tickSize * 1.5
    }

    /// One row per category, one 8pt track per series. A `Grid`
    /// gives every row the same label and value columns, the way the Web grid does; stacking plain
    /// rows would let each label set its own width and step the tracks in and out.
    private func horizontalBars(plot: SeriesChartModel, rows: [BarRow], direct: Bool, axis: Bool) -> some View {
        Grid(alignment: .leading, horizontalSpacing: 8, verticalSpacing: 14) {
            ForEach(rows.indices, id: \.self) { rowIndex in
                let row = rows[rowIndex]
                GridRow(alignment: .center) {
                    Meta(text: row.label, colors: colors).frame(minWidth: 58, alignment: .leading)
                    VStack(spacing: 7) {
                        if variant == .stacked {
                            SeriesLane(segments: row.segments, palette: palette)
                        } else {
                            ForEach(model.series.indices, id: \.self) { position in
                                SeriesLane(segments: row.segments.filter { $0.seriesIndex == model.series[position].index },
                                           palette: palette)
                            }
                        }
                    }.frame(minWidth: 80, maxWidth: .infinity)
                    if direct {
                        VStack(alignment: .trailing, spacing: 7) {
                            ForEach(model.series.indices, id: \.self) { position in
                                let segment = row.segments.first { $0.seriesIndex == model.series[position].index }
                                // The lane rhythm keeps the numbers beside their own bars, but the
                                // number itself is measured whole so it is never cut.
                                Meta(text: segment?.text ?? "", bold: true, colors: colors)
                                    .fixedSize().frame(height: laneHeight)
                            }
                        }.fixedSize()
                    }
                }
            }
            if axis {
                GridRow(alignment: .top) {
                    Color.clear.frame(width: 1, height: 1)
                    HStack(spacing: 4) {
                        ForEach(edgeTicks(plot).indices, id: \.self) { index in
                            if index > 0 { Spacer(minLength: 4) }
                            Text(formatValue(edgeTicks(plot)[index]))
                                .font(.system(size: tickSize)).foregroundStyle(colors.secondaryText).fixedSize()
                        }
                    }.frame(maxWidth: .infinity)
                    if let unit {
                        Text(unit).font(.system(size: tickSize)).foregroundStyle(colors.secondaryText).fixedSize()
                    }
                }
            }
        }
    }

    /// Columns growing from the zero line, square there and rounded only on the free end.
    private func verticalBars(plot: SeriesChartModel, rows: [BarRow], direct: Bool, axis: Bool, width: Double) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .top, spacing: 6) {
                if axis { valueAxisColumn(plot: plot, direct: direct) }
                // The labels share this column with the bands, so every label sits over its own
                // category whether or not the value axis is taking room on the left.
                VStack(alignment: .leading, spacing: 4) {
                    ZStack(alignment: .bottom) {
                        gridlines(plot: plot)
                        HStack(alignment: .bottom, spacing: 0) {
                            ForEach(rows.indices, id: \.self) { rowIndex in
                                band(rows[rowIndex], direct: direct)
                            }
                        }
                    }
                    .frame(height: barPlotHeight + (direct ? labelRoom : 0))
                    rowLabels(width: width - (axis ? axisGutterWidth : 0))
                }
            }
        }
    }

    private func valueAxisColumn(plot: SeriesChartModel, direct: Bool) -> some View {
        ZStack(alignment: .bottomTrailing) {
            // A hidden copy of the widest tick gives the gutter a real width.
            Text(plot.ticks.map(formatValue).max(by: { $0.count < $1.count }) ?? "")
                .font(.system(size: tickSize)).hidden()
                .frame(height: barPlotHeight + (direct ? labelRoom : 0), alignment: .bottom)
            ForEach(plot.ticks, id: \.self) { tick in
                Text(formatValue(tick)).font(.system(size: tickSize)).foregroundStyle(colors.secondaryText)
                    .offset(y: tickSize * 0.7 - barPlotHeight * CGFloat(axisFraction(plot, tick)))
            }
        }
    }

    private func gridlines(plot: SeriesChartModel) -> some View {
        Canvas { context, size in
            for tick in plot.ticks {
                let y = size.height - size.height * CGFloat(axisFraction(plot, tick))
                var line = Path()
                line.move(to: CGPoint(x: 0, y: y))
                line.addLine(to: CGPoint(x: size.width, y: y))
                context.stroke(line, with: .color(tick == 0 ? colors.secondaryText : colors.border), lineWidth: 1)
            }
        }
        .frame(height: barPlotHeight)
    }

    private func band(_ row: BarRow, direct: Bool) -> some View {
        HStack(alignment: .bottom, spacing: direct ? 16 : 4) {
            if variant == .stacked {
                stackedColumn(row)
            } else {
                ForEach(model.series.indices, id: \.self) { position in
                    column(row, row.segments.first { $0.seriesIndex == model.series[position].index }, direct: direct)
                }
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 5)
    }

    /// A grouped column: square where it meets the zero line, rounded on its free end.
    @ViewBuilder private func column(_ row: BarRow, _ segment: BarSegment?, direct: Bool) -> some View {
        VStack(spacing: 2) {
            if let segment {
                if direct {
                    // The number is centred on the column but measured without its width, so a
                    // value wider than its own bar sits beside it instead of being cut.
                    Meta(text: segment.text, bold: true, size: tickSize, colors: colors)
                        .fixedSize(horizontal: true, vertical: false)
                }
                columnShape(roundedBarEnd(row, segment, .grouped))
                    .fill(palette.tone(segment.seriesIndex))
                    .frame(width: slotWidth, height: barPlotHeight * CGFloat(segment.size))
                    .padding(.bottom, barPlotHeight * CGFloat(segment.start))
            } else {
                Color.clear.frame(width: slotWidth, height: 0)
            }
        }
    }

    /// A stack: flat everywhere, rounded only on the free end of its outermost segment each side
    /// of zero.
    private func stackedColumn(_ row: BarRow) -> some View {
        ZStack(alignment: .bottom) {
            ForEach(row.segments.indices, id: \.self) { index in
                let segment = row.segments[index]
                columnShape(roundedBarEnd(row, segment, .stacked))
                    .fill(palette.tone(segment.seriesIndex))
                    .frame(width: stackedSlotWidth, height: barPlotHeight * CGFloat(segment.size))
                    // A surface-coloured hairline keeps two adjacent segments apart without colour.
                    .overlay(alignment: .top) {
                        if index > 0 { Rectangle().fill(colors.surface).frame(height: 1) }
                    }
                    .padding(.bottom, barPlotHeight * CGFloat(segment.start))
            }
        }
        .frame(width: stackedSlotWidth, height: barPlotHeight, alignment: .bottom)
    }

    /// The corners of one column: only the free end `roundedBarEnd` names is rounded.
    private func columnShape(_ end: BarEnd?) -> UnevenRoundedRectangle {
        switch end {
        case .top: UnevenRoundedRectangle(topLeadingRadius: barRadius, topTrailingRadius: barRadius)
        case .bottom: UnevenRoundedRectangle(bottomLeadingRadius: barRadius, bottomTrailingRadius: barRadius)
        case nil: UnevenRoundedRectangle()
        }
    }

    /// Category labels: one equal column each, every label centred in its own so it stays over the
    /// bars it names. A label too wide for its column wraps at a space, or between two CJK
    /// characters, onto a second line; the rows stay top-aligned so the axis reads as one line.
    /// The lines come from the shared model, not from SwiftUI's own wrapping, so both renderers
    /// break a label in the same place. Nothing is ever truncated, broken inside a word or
    /// rotated - a label that needs more than that turned the chart sideways.
    private func rowLabels(width: Double) -> some View {
        let column = width / Double(Swift.max(model.labels.count, 1)) - labelCellPadding * 2
        return HStack(alignment: .top, spacing: 0) {
            ForEach(model.labels.indices, id: \.self) { index in
                let lines = labelLines(model.labels[index], column: column) ?? [model.labels[index]]
                VStack(spacing: 0) {
                    ForEach(lines.indices, id: \.self) { line in
                        Meta(text: lines[line], size: tickSize, colors: colors)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .center)
                .padding(.horizontal, CGFloat(labelCellPadding))
            }
        }
    }
}

@available(iOS 18.0, *)
struct SeriesLineView: View {
    let node: StaticNode
    let model: SeriesChartModel
    let palette: SeriesPalette
    @ScaledMetric(relativeTo: .caption) private var captionSize: CGFloat = 12

    private var colors: StaticPreviewColors { palette.colors }
    private var unit: String? { atlasText(node.props, "unit") }
    private var named: Bool { !strings(node.props, "seriesLabels").isEmpty }
    private var single: Bool { model.series.count == 1 }
    private var everyMarker: Bool { showsPointMarkers(model) }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Heading(props: node.props, colors: colors)
            if showsLegend(model, named: named) {
                SeriesLegend(model: model, unit: unit, stroke: true, palette: palette)
            }
            // Three hairline rules, a 2pt stroke, enlarged endpoints.
            Canvas { context, size in
                for index in 0..<3 {
                    let y = 10 + CGFloat(index) * (size.height - 20) / 2
                    var grid = Path()
                    grid.move(to: CGPoint(x: 10, y: y))
                    grid.addLine(to: CGPoint(x: size.width - 10, y: y))
                    context.stroke(grid, with: .color(colors.border), lineWidth: 1)
                }
                let lastIndex = CGFloat(Swift.max(model.labels.count - 1, 1))
                // A run of points breaks wherever a row has no number, so a gap reads as a gap.
                let runs: [[[CGPoint]]] = model.series.map { entry in
                    var shape: [[CGPoint]] = [[]]
                    for (rowIndex, value) in entry.values.enumerated() {
                        guard let value else { shape.append([]); continue }
                        shape[shape.count - 1].append(CGPoint(
                            x: 10 + CGFloat(rowIndex) / lastIndex * (size.width - 20),
                            y: size.height - 10 - CGFloat(axisFraction(model, value)) * (size.height - 20)
                        ))
                    }
                    return shape.filter { !$0.isEmpty }
                }
                // Every underlay first: a later series must not rub out an earlier line.
                for shape in runs {
                    for run in shape where run.count >= 2 {
                        context.stroke(path(run), with: .color(colors.surface),
                                       style: StrokeStyle(lineWidth: 6, lineCap: .round, lineJoin: .round))
                    }
                }
                for (position, entry) in model.series.enumerated() {
                    let tone = single ? colors.accent : palette.tone(entry.index)
                    let dash = single ? nil : seriesDash[entry.index % seriesDash.count]
                    for run in runs[position] where run.count >= 2 {
                        context.stroke(path(run), with: .color(tone),
                                       style: StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round, dash: dash ?? []))
                    }
                    let points = runs[position].flatMap { $0 }
                    // A month of daily points would draw a chain of touching beads over the line,
                    // so past the readable spacing only the two ends keep a marker. Nothing leaves
                    // the line or the text alternative.
                    for (index, point) in points.enumerated() {
                        let last = index == points.count - 1
                        if !everyMarker && index != 0 && !last { continue }
                        let fill = single ? (last ? colors.accent : colors.secondaryText) : tone
                        let radius: CGFloat = last ? 4 : 2.75
                        context.fill(marker(point, radius + 1), with: .color(colors.surface))
                        context.fill(marker(point, radius), with: .color(fill))
                    }
                }
            }
            .frame(height: 144)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(chartTableSpeech(model, unit: unit, summary: atlasText(node.props, "summary")))
            SeriesEndpoints(model: model, single: single, palette: palette)
            ChartCaption(props: node.props, colors: colors)
        }
    }

    private func path(_ run: [CGPoint]) -> Path {
        var line = Path()
        guard let first = run.first else { return line }
        line.move(to: first)
        for point in run.dropFirst() { line.addLine(to: point) }
        return line
    }

    private func marker(_ point: CGPoint, _ radius: CGFloat) -> Path {
        Path(ellipseIn: CGRect(x: point.x - radius, y: point.y - radius, width: radius * 2, height: radius * 2))
    }

}

/// First and last values, called out under the plot. One series needs no attribution;
/// more than one must say which line the number belongs to. The numbers repeat what the table
/// already carries, so they stay visual only. The line chart and the area chart share this row.
@available(iOS 18.0, *)
struct SeriesEndpoints: View {
    let model: SeriesChartModel
    let single: Bool
    let palette: SeriesPalette
    @ScaledMetric(relativeTo: .caption) private var captionSize: CGFloat = 12

    var body: some View {
        HStack(alignment: .top) {
            side(end: false)
            Spacer(minLength: 8)
            side(end: true)
        }
        .accessibilityHidden(true)
    }

    private func side(end: Bool) -> some View {
        VStack(alignment: end ? .trailing : .leading, spacing: 3) {
            ForEach(endpointSeries(model).indices, id: \.self) { position in
                let entry = endpointSeries(model)[position]
                let at = end ? entry.values.count - 1 : 0
                let value = entry.values[at].map(formatValue) ?? "—"
                if single {
                    Text(value).font(.subheadline.bold())
                } else {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(value).font(.subheadline.bold()).foregroundStyle(palette.tone(entry.index))
                        Text(entry.label).font(.system(size: captionSize)).foregroundStyle(palette.colors.secondaryText)
                    }
                }
            }
            Text((end ? model.labels.last : model.labels.first) ?? "")
                .font(.system(size: captionSize)).foregroundStyle(palette.colors.secondaryText)
        }
    }
}

/// Plot height of a scatter chart, matching the Web `.lp-series-chart-scatter`.
private let scatterChartHeight: CGFloat = 160

/// Points and x ticks keep half a marker clear of each end of the rules, so a point on the first
/// or last tick is drawn whole.
private let scatterInset: CGFloat = 6

/// One scatter marker, drawn around (x, y); `grow` widens it for the surface ring under the fill.
func scatterMarkPath(_ mark: ScatterMark, at centre: CGPoint, grow: CGFloat = 0) -> Path {
    var path = Path()
    let corners = scatterMarkVertices(mark, grow: grow)
    if corners.isEmpty {
        let radius = scatterCircleRadius + grow
        path.addEllipse(in: CGRect(x: centre.x - radius, y: centre.y - radius, width: radius * 2, height: radius * 2))
        return path
    }
    path.addLines(corners.map { CGPoint(x: centre.x + $0.x, y: centre.y + $0.y) })
    path.closeSubpath()
    return path
}

@available(iOS 18.0, *)
struct ScatterMarkSwatch: View {
    let mark: ScatterMark
    let tone: Color
    var body: some View {
        Canvas { context, size in
            // The swatch is drawn 10 wide from the 12-unit marker box, like the Web legend.
            let scale = Swift.min(size.width, size.height) / (scatterMarkBox * 2)
            context.scaleBy(x: scale, y: scale)
            context.fill(scatterMarkPath(mark, at: CGPoint(x: scatterMarkBox, y: scatterMarkBox)), with: .color(tone))
        }
        .accessibilityHidden(true)
    }
}

/**
 The scatter chart (S47): two value axes, the bar chart's hairline rules across the plot, and one
 marker per row and series. One unnamed series draws accent circles with no legend; several series
 each take a series colour and their own marker shape, so colour is never the only difference.
 */
@available(iOS 18.0, *)
struct ScatterChartView: View {
    let node: StaticNode
    let model: ScatterChartModel
    let palette: SeriesPalette
    @ScaledMetric(relativeTo: .caption) private var tickSize: CGFloat = 11

    private var colors: StaticPreviewColors { palette.colors }
    private var unit: String? { atlasText(node.props, "unit") }
    private var named: Bool { !strings(node.props, "seriesLabels").isEmpty }
    private var legend: Bool { model.series.count > 1 || named }
    private var single: Bool { model.series.count == 1 && !named }
    private var xName: String? { atlasText(node.props, "xAxisLabel").flatMap { $0.isEmpty ? nil : $0 } }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Heading(props: node.props, colors: colors)
            if legend {
                SeriesLegend(model: SeriesChartModel(labels: [], series: model.series, min: 0, max: 1, ticks: []),
                             unit: unit, stroke: false, palette: palette, marks: true)
            }
            VStack(alignment: .leading, spacing: 4) {
                // Without a legend the unit names the y axis; with one it rides on the names.
                if !legend, let unit {
                    Text(unit).font(.system(size: tickSize)).foregroundStyle(colors.secondaryText)
                        .frame(maxWidth: .infinity, alignment: .trailing)
                }
                HStack(alignment: .top, spacing: 6) {
                    yAxisColumn
                    VStack(alignment: .leading, spacing: 4) {
                        plot.frame(height: scatterChartHeight)
                        xTicks.frame(height: tickSize * 1.4)
                        if let xName {
                            Text(xName).font(.system(size: tickSize)).foregroundStyle(colors.secondaryText)
                                .frame(maxWidth: .infinity, alignment: .trailing)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
            }
            // The drawing is replaced by the table, the way the Web renderer hides the plot and
            // offers a visually hidden table instead.
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(scatterTableSpeech(model, xName: xName ?? atlasText(node.props, "labelField") ?? "label",
                                                   unit: unit, summary: atlasText(node.props, "summary")))
            ChartCaption(props: node.props, colors: colors)
        }
    }

    /// The y ticks in a leading gutter; a hidden copy of the widest one gives it a real width.
    private var yAxisColumn: some View {
        ZStack(alignment: .bottomTrailing) {
            Text(model.y.ticks.map(formatValue).max(by: { $0.count < $1.count }) ?? "")
                .font(.system(size: tickSize)).hidden()
                .frame(height: scatterChartHeight, alignment: .bottom)
            ForEach(model.y.ticks, id: \.self) { tick in
                Text(formatValue(tick)).font(.system(size: tickSize)).foregroundStyle(colors.secondaryText)
                    .offset(y: tickSize * 0.7 - scatterChartHeight * CGFloat(scatterAxisFraction(model.y, tick)))
            }
        }
    }

    private var plot: some View {
        Canvas { context, size in
            for tick in model.y.ticks {
                let y = size.height - size.height * CGFloat(scatterAxisFraction(model.y, tick))
                var line = Path()
                line.move(to: CGPoint(x: 0, y: y))
                line.addLine(to: CGPoint(x: size.width, y: y))
                context.stroke(line, with: .color(tick == 0 ? colors.secondaryText : colors.border), lineWidth: 1)
            }
            let width = size.width - scatterInset * 2
            for point in model.points {
                let centre = CGPoint(x: scatterInset + width * CGFloat(point.left),
                                     y: size.height - size.height * CGFloat(point.bottom))
                let mark = scatterMark(point.seriesIndex)
                let tone = single ? colors.accent : palette.tone(point.seriesIndex)
                // A surface-coloured ring under the fill keeps two overlapping points reading as two.
                context.fill(scatterMarkPath(mark, at: centre, grow: 1), with: .color(colors.surface))
                context.fill(scatterMarkPath(mark, at: centre), with: .color(tone))
            }
        }
    }

    /// The labelled x ticks under the plot, aligned as `scatterXTicks` says: the ends are pulled
    /// inside it, the way the horizontal bar scale labels its own ends, and a lone tick is centred.
    private var xTicks: some View {
        let ticks = scatterXTicks(model.x)
        return GeometryReader { proxy in
            let width = proxy.size.width - scatterInset * 2
            ZStack(alignment: .topLeading) {
                ForEach(ticks.indices, id: \.self) { index in
                    let tick = ticks[index]
                    let x = scatterInset + width * CGFloat(scatterAxisFraction(model.x, tick.value))
                    Text(tick.label).font(.system(size: tickSize)).foregroundStyle(colors.secondaryText)
                        .fixedSize()
                        .alignmentGuide(.leading) { box in
                            switch tick.align {
                            case .start: return -x
                            case .end: return box.width - x
                            case .center: return box.width / 2 - x
                            }
                        }
                }
            }
            .frame(width: proxy.size.width, alignment: .topLeading)
        }
    }
}

/// Foundation keeps its own fallback private, so Atlas mirrors it: the catalog text, never half a
/// chart.
@available(iOS 18.0, *)
struct ChartFallbackView: View {
    let node: StaticNode
    var body: some View {
        let fallback = node.props["fallback"] as? Record
        if (fallback?["strategy"] as? String) != "hide" {
            Text((fallback?["text"] as? String) ?? "Content unavailable").font(.caption)
        }
    }
}
#endif
