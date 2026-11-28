#if canImport(UIKit)
import Foundation
import SwiftUI
import UIKit
import LittlePressSurfaceSpec

/*
 The area, share, ring, radar and scatter charts (S44, S45, S46, S16 and S17's scatter form).

 They reuse the bar and line charts' drawing instead of a second chart language: the area is the
 line chart's canvas with the space beneath it filled, the ring is the bar chart's 8pt track bent
 into a circle, and every one of them names its own values in text beside the drawing rather than
 computing a share or a total. Geometry lives in `SeriesChartModel.swift`, shared with the contract
 tests and kept in step with the Web renderer's `seriesCharts.ts`; nothing here holds a number of
 its own that the model could hold instead.
 */

/// The line plot's height and inset, the way `SeriesLineView` draws its own canvas.
private let linePlotHeight: CGFloat = 144
private let plotInset: CGFloat = 10

/// Stroke weights: the 2pt chart line, and the surface-coloured seam under a stacked edge.
private let lineStroke: CGFloat = 2
private let seamStroke: CGFloat = 4

/// Fill opacity of an area band. An overlay stays lighter so two bands can be read through.
private let areaOverlayAlpha = 0.2
private let areaStackedAlpha = 0.28

/// The ring's drawn size and the track weight, matching the Web `min(100%, 148px)` and 8px groove.
private let ringSize: CGFloat = 148
private let ringStroke: CGFloat = 8

/// Card width at which the ring and its list sit side by side (Web `@container (min-width: 380px)`).
private let ringSideBySide: CGFloat = 380

/// The list beside a ring stays a readable column instead of stretching a wide card.
private let listMaximumWidth: CGFloat = 320

/// Hairline weight, and the opacity a fifth or sixth ordered shape is drawn at.
private let hairline: CGFloat = 1
private let dimAlpha = 0.55

/// Fill opacity of a radar face; the second series is lighter so two faces stay separable.
private let radarFillAlpha = 0.26
private let radarSecondFillAlpha = 0.12

/// The scatter plot box: the Web's 176px minimum height, with the same trailing room.
private let scatterHeight: CGFloat = 176
private let scatterTrailing: CGFloat = 16

/// The scatter plot in percentages: the markers are placed over the box, not drawn inside it.
let scatterPlot = CGRect(x: 6, y: 6, width: 88, height: 88)

/// The 100-unit box every ring, slice and radar face is laid out in before it is scaled.
private let shapeBox: CGFloat = 100

/// The meta type size every chart label and value shares with the Web `--meta` role.
private let metaSize: CGFloat = 12
private let tickSize: CGFloat = 11

/* ------------------------------------------------------------------ areas */

/**
 The area chart (S44): the line chart with the space beneath it filled.

 A flat low-opacity fill of the same ordered colour — no gradient, no shadow — closed on the
 baseline, so the shape sits flat the way a bar does. Every edge carries a surface-coloured seam, so
 two stacked bands never meet colour to colour. The Web draws no point markers here, and neither
 does this: the shape and the first and last values are what an area is read for.
 */
@available(iOS 18.0, *)
struct AreaChartView: View {
    let node: StaticNode
    let model: SeriesChartModel
    let variant: AreaVariant
    let palette: SeriesPalette

    private var colors: StaticPreviewColors { palette.colors }
    private var unit: String? { atlasText(node.props, "unit") }
    private var named: Bool { !strings(node.props, "seriesLabels").isEmpty }
    private var single: Bool { model.series.count == 1 }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Heading(props: node.props, colors: colors)
            if showsLegend(model, named: named) {
                SeriesLegend(model: model, unit: unit, stroke: true, palette: palette)
            }
            Canvas { context, size in
                for index in 0..<3 {
                    let y = plotInset + CGFloat(index) * (size.height - 2 * plotInset) / 2
                    var grid = Path()
                    grid.move(to: CGPoint(x: plotInset, y: y))
                    grid.addLine(to: CGPoint(x: size.width - plotInset, y: y))
                    context.stroke(grid, with: .color(colors.border), lineWidth: hairline)
                }
                let plot = CGRect(x: plotInset, y: plotInset,
                                  width: size.width - 2 * plotInset, height: size.height - 2 * plotInset)
                let bands = areaBands(model, variant, plot)
                let alpha = variant == .stacked ? areaStackedAlpha : areaOverlayAlpha
                // Fills first, then every seam, then every edge: a later band must not rub out the
                // stroke of an earlier one, which is the order the Web renderer paints in too.
                for band in bands {
                    for run in band.runs {
                        context.fill(shape(run), with: .color(palette.tone(band.seriesIndex).opacity(alpha)))
                    }
                }
                for band in bands {
                    for run in band.runs {
                        context.stroke(edge(run.top), with: .color(colors.surface),
                                       style: StrokeStyle(lineWidth: seamStroke, lineCap: .round, lineJoin: .round))
                    }
                }
                for band in bands {
                    let dash = seriesDash[band.seriesIndex % seriesDash.count] ?? []
                    for run in band.runs {
                        context.stroke(edge(run.top), with: .color(palette.tone(band.seriesIndex)),
                                       style: StrokeStyle(lineWidth: lineStroke, lineCap: .round, lineJoin: .round, dash: dash))
                    }
                }
            }
            .frame(height: linePlotHeight)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(chartTableSpeech(model, unit: unit, summary: atlasText(node.props, "summary")))
            SeriesEndpoints(model: model, single: single, palette: palette)
            ChartCaption(props: node.props, colors: colors)
        }
    }

    /// The filled shape of one run: its top edge, then its floor read back the other way.
    private func shape(_ run: AreaRun) -> Path {
        var path = edge(run.top)
        for point in run.floor.reversed() { path.addLine(to: point) }
        path.closeSubpath()
        return path
    }

    private func edge(_ points: [CGPoint]) -> Path {
        var path = Path()
        guard let first = points.first else { return path }
        path.move(to: first)
        for point in points.dropFirst() { path.addLine(to: point) }
        return path
    }
}

/* ------------------------------------------------------- shares and rings */

/**
 The share chart (S45): a pie or a donut, with every slice named and valued in the list beside it.

 The renderer never writes a percentage or a total, because neither is a value the author bound;
 the geometry is the only place a share appears. A donut's hole stays empty for the same reason.
 */
@available(iOS 18.0, *)
struct SharesView: View {
    let node: StaticNode
    let model: SeriesChartModel
    let slices: [PieSlice]
    let palette: SeriesPalette

    private var colors: StaticPreviewColors { palette.colors }
    private var unit: String? { atlasText(node.props, "unit") }

    var body: some View {
        RingBody(
            node: node,
            speech: chartTableSpeech(model, unit: unit, summary: atlasText(node.props, "summary")),
            unit: unit,
            colors: colors,
            entries: slices.map { slice in
                let tone = orderedTone(slice.index)
                return RingEntry(id: slice.index, label: slice.label, value: slice.text,
                                 tint: palette.tone(tone.series - 1), dim: tone.dim)
            }
        ) {
            Canvas { context, size in
                let scale = Swift.min(size.width, size.height) / shapeBox
                let centre = CGPoint(x: size.width / 2, y: size.height / 2)
                for slice in slices {
                    let tone = orderedTone(slice.index)
                    let wedge = wedgePath(slice, centre: centre, scale: scale)
                    context.fill(wedge, with: .color(palette.tone(tone.series - 1).opacity(tone.dim ? dimAlpha : 1)))
                    // Slices touch, so each one carries a surface-coloured hairline of its own.
                    context.stroke(wedge, with: .color(colors.surface), lineWidth: 1.5)
                }
            }
        }
    }

    /// The wedge of one slice, with the hole already cut for a donut. Each arc is drawn in two
    /// halves for the reason the Web renderer halves it: one arc whose two ends land on the same
    /// point can disappear, which would silently lose a slice that covers the whole circle.
    private func wedgePath(_ slice: PieSlice, centre: CGPoint, scale: CGFloat) -> Path {
        var path = Path()
        let outer = slice.outerRadius * scale
        if slice.innerRadius <= 0 {
            path.move(to: centre)
            path.addArcHalves(centre: centre, radius: outer, from: slice.startAngle, sweep: slice.sweepAngle)
        } else {
            path.addArcHalves(centre: centre, radius: outer, from: slice.startAngle, sweep: slice.sweepAngle)
            // The inner edge runs back the other way, so it is drawn from the end angle.
            path.addArcHalves(centre: centre, radius: slice.innerRadius * scale,
                              from: slice.startAngle + slice.sweepAngle, sweep: -slice.sweepAngle)
        }
        path.closeSubpath()
        return path
    }
}

/**
 The radial progress chart (S46): one to four concentric tracks, read against the largest value.

 The groove is the bar chart's 8pt track bent into a circle — same weight, same muted
 surface, square ends — and the proportion is the renderer's reading of the bound numbers, never a
 share the card prints. One set of tracks carries one unit, which rides on the list header.
 */
@available(iOS 18.0, *)
struct RingsView: View {
    let node: StaticNode
    let model: SeriesChartModel
    let tracks: [RadialTrack]
    let palette: SeriesPalette

    private var colors: StaticPreviewColors { palette.colors }
    private var unit: String? { atlasText(node.props, "unit") }

    var body: some View {
        RingBody(
            node: node,
            speech: chartTableSpeech(model, unit: unit, summary: atlasText(node.props, "summary")),
            unit: unit,
            colors: colors,
            entries: tracks.map { track in
                RingEntry(id: track.index, label: track.label, value: track.text,
                          tint: palette.tone(orderedTone(track.index).series - 1), dim: false)
            }
        ) {
            Canvas { context, size in
                let scale = Swift.min(size.width, size.height) / shapeBox
                let centre = CGPoint(x: size.width / 2, y: size.height / 2)
                for track in tracks {
                    var groove = Path()
                    groove.addArcHalves(centre: centre, radius: track.radius * scale, from: 0, sweep: 359.999)
                    context.stroke(groove, with: .color(colors.mutedSurface),
                                   style: StrokeStyle(lineWidth: ringStroke, lineCap: .butt))
                }
                for track in tracks {
                    var arc = Path()
                    arc.addArcHalves(centre: centre, radius: track.radius * scale, from: 0, sweep: track.sweep)
                    // A rounded cap would read as more value than the number carries.
                    context.stroke(arc, with: .color(palette.tone(orderedTone(track.index).series - 1)),
                                   style: StrokeStyle(lineWidth: ringStroke, lineCap: .butt))
                }
            }
        }
    }
}

/// One line of the list beside a ring: a colour chip, the name, and the bound value.
@available(iOS 18.0, *)
struct RingEntry: Identifiable {
    let id: Int
    let label: String
    let value: String
    let tint: Color
    let dim: Bool
}

/**
 The shared body of the two circular charts: the drawing, and a list that names and values every
 shape in it. The list is what carries the meaning, so the drawing is replaced by the data table for
 assistive technology rather than read twice.

 `ViewThatFits` is how the Web's `@container (min-width: 380px)` reads in SwiftUI: the side-by-side
 candidate declares a 380pt floor, so it is chosen exactly when the card can hold it.
 */
@available(iOS 18.0, *)
private struct RingBody<Plot: View>: View {
    let node: StaticNode
    let speech: String
    let unit: String?
    let colors: StaticPreviewColors
    let entries: [RingEntry]
    @ViewBuilder let plot: Plot

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Heading(props: node.props, colors: colors)
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .center, spacing: 16) {
                    plot.frame(width: ringSize, height: ringSize)
                    list.frame(maxWidth: listMaximumWidth, alignment: .leading)
                    Spacer(minLength: 0)
                }
                .frame(minWidth: ringSideBySide, maxWidth: .infinity, alignment: .leading)
                VStack(alignment: .leading, spacing: 12) {
                    // The ring is centred; the list keeps its leading edge, the way the Web grid
                    // centres the plot and starts the list.
                    plot.frame(width: ringSize, height: ringSize).frame(maxWidth: .infinity)
                    list.frame(maxWidth: listMaximumWidth, alignment: .leading)
                }
                .frame(maxWidth: .infinity)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(speech)
            ChartCaption(props: node.props, colors: colors)
        }
    }

    private var list: some View {
        VStack(alignment: .leading, spacing: 5) {
            // The unit heads the list, so it never gets glued onto one of the numbers under it.
            if let unit, !unit.isEmpty {
                Text(unit).font(.system(size: metaSize, weight: .medium))
                    .foregroundStyle(colors.secondaryText)
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
            ForEach(entries) { entry in
                HStack(spacing: 7) {
                    Rectangle().fill(entry.tint.opacity(entry.dim ? dimAlpha : 1)).frame(width: 8, height: 8)
                    Text(entry.label).font(.system(size: metaSize, weight: .medium))
                        .foregroundStyle(colors.secondaryText)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 8)
                    Text(entry.value).font(.system(size: metaSize, weight: .medium))
                        .foregroundStyle(colors.primaryText).fixedSize()
                }
            }
        }
    }
}

/* ------------------------------------------------------------------ radar */

/**
 The radar chart (S16) in its record-plus-field-name form: every axis is a row, every series a named
 field. A second series is told apart by its dash pattern and a lighter fill, not by colour.

 Every axis is named outside its own vertex, placed by `radarLayout` so the name is never rotated,
 never cut and never broken inside a word; a hairline grid of two rings and one spoke per axis
 stands behind the faces, and the list under the drawing gives every axis its score the way the
 share and ring charts name every slice and track.
 */
@available(iOS 18.0, *)
struct RadarView: View {
    let node: StaticNode
    let model: SeriesChartModel
    let palette: SeriesPalette

    private var colors: StaticPreviewColors { palette.colors }
    private var unit: String? { atlasText(node.props, "unit") }
    private var named: Bool { !strings(node.props, "seriesLabels").isEmpty }

    var body: some View {
        let layout = radarLayout(model.labels)
        let grid = radarGrid(model.labels.count, radius: layout.radius, centre: layout.centre)
        let legend = showsLegend(model, named: named)
        VStack(alignment: .leading, spacing: 8) {
            Heading(props: node.props, colors: colors)
            if legend {
                SeriesLegend(model: model, unit: unit, stroke: true, palette: palette)
            }
            VStack(spacing: 8) {
                // One drawn size at every card width, the way the share and ring charts keep
                // theirs: the box is a point per model unit, so the names render at the size the
                // placement model measured them at instead of growing with the card.
                ZStack(alignment: .topLeading) {
                    Canvas { context, _ in
                        for ring in grid.rings {
                            context.stroke(closed(ring), with: .color(colors.border), lineWidth: hairline)
                        }
                        var spokes = Path()
                        for spoke in grid.spokes {
                            spokes.move(to: layout.centre)
                            spokes.addLine(to: spoke)
                        }
                        context.stroke(spokes, with: .color(colors.border), lineWidth: hairline)
                        // Later faces are drawn first so the lead series is never covered.
                        for entry in model.series.reversed() {
                            let face = closed(radarPoints(entry.values, radius: layout.radius, centre: layout.centre))
                            let tone = palette.tone(entry.index)
                            context.fill(face, with: .color(tone.opacity(entry.index == 1 ? radarSecondFillAlpha : radarFillAlpha)))
                            context.stroke(face, with: .color(tone),
                                           style: StrokeStyle(lineWidth: lineStroke, dash: seriesDash[entry.index % seriesDash.count] ?? []))
                        }
                    }
                    .frame(width: layout.width, height: layout.height)
                    ForEach(layout.labels.indices, id: \.self) { index in
                        axisName(layout.labels[index])
                    }
                }
                .frame(width: layout.width, height: layout.height)
                // All or nothing: when one name could not be placed beside its vertex, every name
                // falls back to this row, clockwise from twelve.
                if layout.row {
                    FlowLayout(spacing: 10, lineSpacing: 4, centred: true) {
                        ForEach(model.labels.indices, id: \.self) { index in
                            // `.lp-chart-legend` is the meta size in muted ink, but not the
                            // uppercase `.lp-meta` role, so a name keeps the author's case.
                            Text(model.labels[index]).font(.system(size: metaSize, weight: .medium))
                                .foregroundStyle(colors.secondaryText).fixedSize()
                        }
                    }
                }
                RadarValues(model: model, unit: legend ? nil : unit, colors: colors)
                    .frame(maxWidth: listMaximumWidth)
            }
            .frame(maxWidth: .infinity)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(chartTableSpeech(model, unit: unit, summary: atlasText(node.props, "summary")))
            ChartCaption(props: node.props, colors: colors)
        }
    }

    /// A closed path through the points the radar model placed.
    private func closed(_ points: [CGPoint]) -> Path {
        var path = Path()
        guard let first = points.first else { return path }
        path.move(to: first)
        for point in points.dropFirst() { path.addLine(to: point) }
        path.closeSubpath()
        return path
    }

    /**
     Places an axis name outside its vertex without taking any room in the drawing. The side comes
     from `radarLayout`, which already proved the name fits there; the alignment guides read the
     name's measured size, so the name is laid out whole and never cut to make it fit.
     */
    private func axisName(_ label: RadarAxisLabel) -> some View {
        Text(label.lines.joined(separator: "\n"))
            .font(.system(size: metaSize, weight: .medium))
            .foregroundStyle(colors.secondaryText)
            .multilineTextAlignment(label.anchor == .end ? .trailing : (label.anchor == .start ? .leading : .center))
            .fixedSize()
            .alignmentGuide(.leading) { box in
                switch label.anchor {
                case .start: return -label.x
                case .middle: return box.width / 2 - label.x
                case .end: return box.width - label.x
                }
            }
            .alignmentGuide(.top) { _ in -label.top }
    }
}

/**
 Every axis named with its own score, the way the share and ring charts name every slice and track.

 A radar's numbers are its vertices, and a vertex carries no number a reader can read off the
 drawing: six axes across two series is twelve values that used to live only in the spoken data
 table. The column heads repeat the series names in the legend's order, because two bare columns of
 numbers cannot say which vendor they belong to, and the numbers stay in ink — the series colours
 are drawn to clear a 3:1 shape contrast, not the 4.5:1 that text needs.
 */
@available(iOS 18.0, *)
private struct RadarValues: View {
    let model: SeriesChartModel
    let unit: String?
    let colors: StaticPreviewColors

    var body: some View {
        let table = chartTable(model, unit: nil)
        // The column is as wide as the widest thing in it, so a series name is never broken.
        let column = radarValueColumn(model)
        VStack(alignment: .leading, spacing: 5) {
            // The unit heads the list, so it never gets glued onto one of the numbers under it.
            if let unit, !unit.isEmpty {
                Text(unit).font(.system(size: metaSize, weight: .medium))
                    .foregroundStyle(colors.secondaryText)
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
            if model.series.count > 1 {
                HStack(spacing: 10) {
                    Spacer(minLength: 0)
                    ForEach(model.series.indices, id: \.self) { index in
                        Text(model.series[index].label).font(.system(size: metaSize, weight: .medium))
                            .foregroundStyle(colors.secondaryText)
                            .frame(width: column, alignment: .trailing)
                    }
                }
            }
            ForEach(table.rows.indices, id: \.self) { rowIndex in
                let row = table.rows[rowIndex]
                HStack(spacing: 10) {
                    Text(row.label).font(.system(size: metaSize, weight: .medium))
                        .foregroundStyle(colors.secondaryText)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    ForEach(row.cells.indices, id: \.self) { cellIndex in
                        Text(row.cells[cellIndex]).font(.system(size: metaSize, weight: .medium))
                            .foregroundStyle(colors.primaryText)
                            .frame(width: column, alignment: .trailing)
                    }
                }
            }
        }
    }
}

/* ---------------------------------------------------------------- scatter */

/**
 The scatter form of the quadrant map (S17): the same plot, sized from the two named fields with an
 optional third read as the marker weight.

 The two axes measure two different things, so one `unit` cannot name both: the axis names are the
 series names and nothing else. Up to eight points are named on the plot itself, and the data table
 names every point either way — nothing hides behind a hover a touch screen cannot produce.
 */
@available(iOS 18.0, *)
struct ScatterView: View {
    let node: StaticNode
    let model: SeriesChartModel
    let points: [ScatterPoint]
    let palette: SeriesPalette

    private var colors: StaticPreviewColors { palette.colors }
    private var unit: String? { atlasText(node.props, "unit") }
    private var quadrant: Bool { atlasText(node.props, "variant") == "quadrant" }

    var body: some View {
        // Past the limit the plot stops naming points at all; under it, a name is drawn only where
        // it fits, and the data table names every point either way.
        let names = points.count <= scatterLabelLimit ? scatterLabels(points) : []
        VStack(alignment: .leading, spacing: 8) {
            Heading(props: node.props, colors: colors)
            VStack(alignment: .leading, spacing: 4) {
                // The Web turns this name on its side in a gutter beside the plot. Neither native
                // toolkit can lay out rotated text without clipping a long name, and this module
                // never rotates text, so the name takes a line of its own above the plot instead.
                Text(model.series.count > 1 ? model.series[1].label : "Y axis")
                    .font(.system(size: metaSize, weight: .medium)).foregroundStyle(colors.secondaryText)
                GeometryReader { proxy in
                    ZStack(alignment: .topLeading) {
                        Canvas { context, size in
                            var axes = Path()
                            axes.move(to: CGPoint(x: 0, y: 0))
                            axes.addLine(to: CGPoint(x: 0, y: size.height))
                            axes.addLine(to: CGPoint(x: size.width, y: size.height))
                            context.stroke(axes, with: .color(colors.secondaryText), lineWidth: hairline)
                            // The quadrant tint belongs to variant="quadrant"; a scatter is bare.
                            if quadrant {
                                var cross = Path()
                                cross.move(to: CGPoint(x: size.width / 2, y: 0))
                                cross.addLine(to: CGPoint(x: size.width / 2, y: size.height))
                                cross.move(to: CGPoint(x: 0, y: size.height / 2))
                                cross.addLine(to: CGPoint(x: size.width, y: size.height / 2))
                                context.stroke(cross, with: .color(colors.border), lineWidth: hairline)
                            }
                            for point in points {
                                let centre = CGPoint(x: size.width * point.x / 100, y: size.height * point.y / 100)
                                // A surface-coloured hairline around the marker keeps two
                                // overlapping points reading as two.
                                context.fill(marker(centre, point.radius + hairline), with: .color(colors.surface))
                                context.fill(marker(centre, point.radius), with: .color(palette.tone(0)))
                            }
                        }
                        ForEach(names.indices, id: \.self) { index in
                            name(names[index], in: proxy.size)
                        }
                    }
                }
                .frame(height: scatterHeight)
                .padding(.trailing, scatterTrailing)
                Text(model.series.isEmpty ? "X axis" : model.series[0].label)
                    .font(.system(size: metaSize, weight: .medium)).foregroundStyle(colors.secondaryText)
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(chartTableSpeech(model, unit: unit, summary: atlasText(node.props, "summary")))
            ChartCaption(props: node.props, colors: colors)
        }
    }

    private func marker(_ centre: CGPoint, _ radius: CGFloat) -> Path {
        Path(ellipseIn: CGRect(x: centre.x - radius, y: centre.y - radius, width: radius * 2, height: radius * 2))
    }

    /**
     Places a point's name beside its marker. The side comes from `scatterLabels`, which already
     proved the name fits there; the alignment guides read the name's measured size, so the name is
     laid out whole and never cut to make it fit.
     */
    private func name(_ name: ScatterLabel, in size: CGSize) -> some View {
        let point = points.first { $0.index == name.index }
        let x = size.width * (point?.x ?? 0) / 100
        let y = size.height * (point?.y ?? 0) / 100
        return Meta(text: name.label, size: tickSize, colors: colors)
            .fixedSize()
            .alignmentGuide(.leading) { box in
                switch name.align {
                case .center: return box.width / 2 - x
                case .start: return -x
                case .end: return box.width - x
                }
            }
            .alignmentGuide(.top) { box in
                name.below ? -(y + name.gap) : box.height + name.gap - y
            }
    }
}

@available(iOS 18.0, *)
extension Path {
    /**
     An arc drawn as two halves, measured in degrees clockwise from twelve o'clock.

     One arc command whose two ends round to the same point can draw nothing, which silently loses a
     track or a slice that covers the whole circle; halving it keeps the two ends apart at every
     sweep. This is the same split the Web renderer's `arcPath()` makes.
     */
    mutating func addArcHalves(centre: CGPoint, radius: CGFloat, from: Double, sweep: Double) {
        let clockwise = sweep < 0
        for half in 0..<2 {
            let start = Angle.degrees(from + sweep / 2 * Double(half) - 90)
            let end = Angle.degrees(from + sweep / 2 * Double(half + 1) - 90)
            addArc(center: centre, radius: radius, startAngle: start, endAngle: end, clockwise: clockwise)
        }
    }
}
#endif
