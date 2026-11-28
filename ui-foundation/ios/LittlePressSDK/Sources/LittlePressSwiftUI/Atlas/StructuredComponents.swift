#if canImport(UIKit)
import Foundation
import SwiftUI
import UIKit
import LittlePressSurfaceSpec

/// Cells one row of the metric strip holds before it wraps; a narrow card halves it. A marketing
/// daily carries six to ten KPIs, and twelve tracks on one line would be unreadable at any width.
/// Four or fewer cells still take a track each, so nothing drawn today changes.
let metricRowCells = 4

@available(iOS 18.0, *)
private struct MetricMinimumWidth: LayoutValueKey { static let defaultValue: CGFloat = 0 }
@available(iOS 18.0, *)
private struct MetricWeight: LayoutValueKey { static let defaultValue: CGFloat = 1 }

/// Preserve the catalog's metric strip until its values really need more width.
/// Subviews contain the metric cells followed by one separator for each cell.
@available(iOS 18.0, *)
private struct MetricLayout: Layout {
    private func widths(_ width: CGFloat, row: [Int], columns: Int, subviews: Subviews) -> [CGFloat] {
        let totalWeight = row.reduce(CGFloat(columns - row.count)) { $0 + subviews[$1][MetricWeight.self] }
        let available = max(0, width - CGFloat(max(0, row.count - 1)) * 21)
        return row.map { available * subviews[$0][MetricWeight.self] / max(1, totalWeight) }
    }
    private func rows(_ width: CGFloat, subviews: Subviews) -> (Int, [[Int]]) {
        let count = subviews.count / 2
        guard count > 0 else { return (1, []) }
        let outerWidth = width + 24 // The strip's two 12pt insets.
        let requested = (outerWidth <= 340 && count > 2) || (outerWidth <= 430 && count >= 4) ? 2 : min(count, metricRowCells)
        for columns in stride(from: requested, through: 1, by: -1) {
            let rows = stride(from: 0, to: count, by: columns).map { Array($0..<min($0 + columns, count)) }
            if columns == 1 || rows.allSatisfy({ row in
                let widths = widths(width, row: row, columns: columns, subviews: subviews)
                return row.enumerated().allSatisfy { widths[$0.offset] >= subviews[$0.element][MetricMinimumWidth.self] }
            }) { return (columns, rows) }
        }
        return (1, [])
    }
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? 360
        let (columns, rows) = rows(width, subviews: subviews)
        var height: CGFloat = 0
        for row in rows {
            let widths = widths(width, row: row, columns: columns, subviews: subviews)
            height += row.enumerated().map { subviews[$0.element].sizeThatFits(ProposedViewSize(width: widths[$0.offset], height: nil)).height }.max() ?? 0
        }
        return CGSize(width: width, height: height + CGFloat(max(0, rows.count - 1)) * 14)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let (columns, rows) = rows(bounds.width, subviews: subviews)
        let count = subviews.count / 2
        var y = bounds.minY
        for row in rows {
            let widths = widths(bounds.width, row: row, columns: columns, subviews: subviews)
            let height = row.enumerated().map { subviews[$0.element].sizeThatFits(ProposedViewSize(width: widths[$0.offset], height: nil)).height }.max() ?? 0
            var x = bounds.minX
            for (column, index) in row.enumerated() {
                subviews[index].place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(width: widths[column], height: nil))
                subviews[count + index].place(at: CGPoint(x: x - 11, y: y), proposal: ProposedViewSize(width: column == 0 ? 0 : 1, height: column == 0 ? 0 : height))
                x += widths[column] + 21
            }
            y += height + 14
        }
    }
}

@available(iOS 18.0, *)
@MainActor struct Metrics: View {
    let node: StaticNode
    let items: [Record]
    let context: StaticRenderContext
    private var colors: StaticPreviewColors { context.colors }
    @ScaledMetric(relativeTo: .body) private var valueSize: CGFloat = 26
    @ScaledMetric(relativeTo: .body) private var minimumSize: CGFloat = 18
    @ScaledMetric(relativeTo: .caption) private var labelSize: CGFloat = 12
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Heading(props: node.props, colors: colors, headingFirst: true)
            UnitLine(props: node.props, colors: colors)
            MetricLayout {
                ForEach(items.indices, id: \.self) { index in
                    VStack(alignment: .leading, spacing: 5) {
                        if items.contains(where: { atlasText($0, "icon") != nil }) {
                            Group {
                                if let icon = atlasText(items[index], "icon") {
                                    context.render(StaticNode(id: "\(node.id)/icon/\(index)", component: "lp.icon",
                                                              props: ["name": icon, "decorative": true, "size": "sm"], children: []))
                                } else { Color.clear.frame(width: 16) }
                            }.frame(height: 16)
                        }
                        Text(metricValueText(items[index])).font(.system(size: valueSize, weight: .bold))
                            .lineLimit(1).minimumScaleFactor(18.0 / 26.0)
                            .foregroundStyle(colors.primaryText)
                        Text(label(items[index])).font(.system(size: labelSize)).foregroundStyle(colors.secondaryText)
                            .fixedSize(horizontal: false, vertical: true)
                    }.frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityElement(children: .combine)
                        .layoutValue(key: MetricMinimumWidth.self, value: (metricValueText(items[index]) as NSString).size(withAttributes: [.font: UIFont.systemFont(ofSize: minimumSize, weight: .bold)]).width + 1)
                        .layoutValue(key: MetricWeight.self, value: atlasText(items[index], "emphasis") == "primary" ? 1.22 : 1)
                }
                ForEach(items.indices, id: \.self) { _ in Rectangle().fill(colors.border).accessibilityHidden(true) }
            }.padding(12).background(colors.mutedSurface, in: RoundedRectangle(cornerRadius: 7))
                .overlay(RoundedRectangle(cornerRadius: 7).stroke(colors.border))
            Caption(props: node.props, colors: colors)
        }
    }
}

/// Atlas rule: 2-10 steps; longer records belong in a list.
let stepFlowMaxSteps = 10

@available(iOS 18.0, *)
struct Steps: View {
    let node: StaticNode
    let items: [Record]
    let colors: StaticPreviewColors
    /// Item fields optionally renamed by titleField / detailField / stateField.
    private func field(_ key: String) -> String? { (node.props[key] as? String).flatMap { $0.isEmpty ? nil : $0 } }
    private func stepState(_ item: Record) -> String? { stepFlowState(atlasText(item, field("stateField") ?? "state")) }
    /// Web and Compose number an untitled step, so it never reads as a blank row.
    private func stepTitle(_ item: Record, index: Int) -> String {
        let title = field("titleField").map { atlasText(item, $0) ?? "" } ?? label(item)
        return title.isEmpty ? "Step \(index + 1)" : title
    }
    private func stepDetail(_ item: Record) -> String? {
        if let key = field("detailField") { return atlasText(item, key) }
        return atlasText(item, "detail") ?? atlasText(item, "body") ?? atlasText(item, "description")
    }
    private var current: Int {
        let inferred = items.firstIndex { stepState($0) == "current" } ?? items.filter { stepState($0) == "done" }.count
        return Int(min(max(number(node.props, "current") ?? Double(inferred), 0), Double(max(items.count - 1, 0))))
    }
    // Web `.lp-step-flow`: uppercase meta progress line, 25pt ring markers on a 1pt hairline rail,
    // heading-sized labels; done = accent ring on accent-soft, current = filled accent, pending = muted.
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            // The optional header lines, in the contract's kicker, title and body roles.
            Kicker(props: node.props, colors: colors)
            if let headline = atlasText(node.props, "headline") {
                Text(headline).font(.system(size: 21, weight: .medium)).fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
            }
            if let body = atlasText(node.props, "body") { Text(body).font(.system(size: 15)).foregroundStyle(colors.secondaryText) }
            Text("STEP \(min(current + 1, items.count)) OF \(items.count)").font(.system(size: 12, weight: .medium)).foregroundStyle(colors.secondaryText)
            VStack(alignment: .leading, spacing: 0) {
                ForEach(items.indices, id: \.self) { index in
                    let state = stepState(items[index]) ?? (index < current ? "done" : index == current ? "current" : "pending")
                    let ink = state == "current" ? colors.accent : state == "pending" ? colors.secondaryText : colors.primaryText
                    HStack(alignment: .top, spacing: 9) {
                        VStack(spacing: 0) {
                            Rectangle().fill(index > 0 ? colors.border : Color.clear).frame(width: 1, height: 7)
                            marker(index: index, state: state)
                            Rectangle().fill(index < items.count - 1 ? colors.border : Color.clear).frame(width: 1).frame(maxHeight: .infinity)
                        }.frame(width: 25).accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(stepTitle(items[index], index: index)).font(.system(size: 18, weight: .medium)).foregroundStyle(ink)
                            if let detail = stepDetail(items[index]) {
                                Text(detail).font(.system(size: 12, weight: .medium)).foregroundStyle(colors.secondaryText)
                            }
                        }.padding(.vertical, 7).frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityElement(children: .combine).accessibilityValue(state)
                }
            }
            Caption(props: node.props, colors: colors)
        }
    }
    @ViewBuilder private func marker(index: Int, state: String) -> some View {
        // Web: an accent ring for done, current and error; the hairline ring otherwise.
        let ring = ["done", "current", "error"].contains(state) ? colors.accent : colors.border
        let fill = state == "current" ? colors.accent : state == "done" ? colors.accentContainer : Color.clear
        ZStack {
            Circle().fill(fill)
            Circle().stroke(ring, lineWidth: 1)
            if state == "done" { LucideIcon("check", size: 12)?.foregroundStyle(colors.accent) }
            else if state == "error" { Text("!").font(.system(size: 12, weight: .bold)).foregroundStyle(colors.accent) }
            else { Text("\(index + 1)").font(.system(size: 10, weight: .bold, design: .monospaced)).foregroundStyle(state == "current" ? colors.onAccent : colors.secondaryText) }
        }.frame(width: 25, height: 25)
    }
}

@available(iOS 18.0, *)
struct Comparison: View {
    let node: StaticNode
    let items: [Record]
    let colors: StaticPreviewColors
    /// A Host theme's `radius.pill` for the tone badges; nil draws a capsule.
    var pillRadius: CGFloat? = nil
    @State private var scrollOffset: CGFloat = 0
    @State private var pinnedRowHeights: [Int: CGFloat] = [:]
    private var columns: [Record] { node.props["columns"] as? [Record] ?? node.props["cols"] as? [Record] ?? [] }
    private var cellRows: [[Any]] { items.map { $0["cells"] as? [Any] ?? [] } }
    private var valueColumns: Int { max(columns.count, cellRows.map(\.count).max() ?? 0) }
    /// Web `.lp-comparison-table`: 120pt label column + 110pt per value column; a narrower host
    /// scrolls the value columns sideways beside a pinned label column.
    private var neededWidth: CGFloat { 120 + 110 * CGFloat(valueColumns) }
    var body: some View {
        let numeric = comparisonNumericColumns(items, count: valueColumns)
        VStack(alignment: .leading, spacing: 8) {
            Kicker(props: node.props, colors: colors)
            // `label` names the table for VoiceOver only, as on Web; it is never drawn.
            named(ViewThatFits(in: .horizontal) {
                table(numeric: numeric).frame(minWidth: neededWidth, maxWidth: .infinity)
                pinnedTable(numeric: numeric)
            })
            Caption(props: node.props, colors: colors)
        }.fixedSize(horizontal: false, vertical: true)
    }
    // Caption-sized cells, bold headers, leading row labels, each value column's header and values
    // centred (trailing with tabular figures in a numeric column, `comparisonColumnAlignment`), a
    // hairline under every row, highlight = bold accent on accent-soft, `previous` as a smaller
    // secondary line. Nil widths share the host width.
    private func frameAlignment(_ column: ComparisonColumnAlignment) -> Alignment { column == .end ? .trailing : .center }
    private func textAlignment(_ column: ComparisonColumnAlignment) -> TextAlignment { column == .end ? .trailing : .center }
    private func headerCell(_ index: Int, numeric: [Bool], width: CGFloat?) -> some View {
        let column = comparisonColumnAlignment(numeric, index)
        let alignment = frameAlignment(column)
        return VStack(alignment: column == .end ? .trailing : .center, spacing: 0) {
            Text(label(columns[index])).font(.system(size: 12, weight: .bold))
            // The unit: a smaller secondary line under the label, like `previous`.
            if let unit = comparisonColumnUnit(columns[index]) {
                Text(unit).font(.system(size: 11)).foregroundStyle(colors.secondaryText)
            }
        }.multilineTextAlignment(textAlignment(column))
            .padding(.horizontal, 6).padding(.vertical, 7)
            .frame(width: width, alignment: alignment).frame(maxWidth: width == nil ? .infinity : nil, alignment: alignment)
    }
    private func rowLabel(_ index: Int, width: CGFloat?) -> some View {
        Text(label(items[index])).font(.system(size: 12, weight: .bold)).padding(.horizontal, 6).padding(.vertical, 7)
            .frame(width: width, alignment: .leading).frame(maxWidth: width == nil ? .infinity : nil, alignment: .leading)
    }
    private func valueCell(_ cell: Any, column index: Int, numeric numericColumns: [Bool], width: CGFloat?) -> some View {
        let highlighted = (cell as? Record)?["highlight"] as? Bool == true
        let column = comparisonColumnAlignment(numericColumns, index)
        let numeric = column == .end
        let alignment = frameAlignment(column)
        let tone = comparisonCellTone(cell).map { colors.chip($0) }
        let value = Text(comparisonCellText(cell, "value") ?? comparisonCellText(cell, "label") ?? "")
            .font(.system(size: 12, weight: highlighted ? .bold : .medium))
            .foregroundStyle(tone?.foreground ?? (highlighted ? colors.accent : colors.primaryText))
        let previous = comparisonCellText(cell, "previous")
        return VStack(alignment: numeric ? .trailing : .center, spacing: 0) {
            if let tone {
                // Web `.lp-comparison-tone`: the value as a chip-coloured badge. Its words name the
                // state, so colour is never the only signal.
                (numeric ? value.monospacedDigit() : value)
                    .padding(.horizontal, 7).padding(.vertical, 1)
                    .background(tone.background, in: toneShape)
                    .overlay(toneShape.stroke(tone.border))
            } else {
                numeric ? value.monospacedDigit() : value
            }
            if let previous {
                let line = Text(previous).font(.system(size: 11)).foregroundStyle(colors.secondaryText)
                numeric ? line.monospacedDigit() : line
            }
        }
        .multilineTextAlignment(textAlignment(column))
        .padding(.horizontal, 6).padding(.vertical, 7)
        .frame(width: width, alignment: alignment).frame(maxWidth: width == nil ? .infinity : nil, maxHeight: .infinity, alignment: alignment)
        .background(highlighted ? colors.accentContainer : Color.clear)
    }
    private var toneShape: AnyShape { pillRadius.map { AnyShape(RoundedRectangle(cornerRadius: $0)) } ?? AnyShape(Capsule()) }
    private func rowDescription(_ index: Int) -> String {
        comparisonRowDescription(label: label(items[index]),
                                 columns: columns.map { comparisonColumnHeaderText(label($0), unit: comparisonColumnUnit($0)) },
                                 cells: cellRows[index])
    }
    /// The whole table fits: one grid sharing the host width.
    @ViewBuilder private func table(numeric: [Bool]) -> some View {
        Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
            if !columns.isEmpty {
                GridRow(alignment: .top) {
                    Text("").frame(maxWidth: .infinity, alignment: .leading)
                    ForEach(columns.indices, id: \.self) { index in headerCell(index, numeric: numeric, width: nil) }
                }.accessibilityHidden(true)
                Divider().gridCellUnsizedAxes(.horizontal).accessibilityHidden(true)
            }
            ForEach(items.indices, id: \.self) { index in
                GridRow(alignment: .center) {
                    rowLabel(index, width: nil)
                    ForEach(cellRows[index].indices, id: \.self) { cellIndex in
                        valueCell(cellRows[index][cellIndex], column: cellIndex, numeric: numeric, width: nil)
                    }
                }.accessibilityElement(children: .ignore).accessibilityLabel(rowDescription(index))
                Divider().gridCellUnsizedAxes(.horizontal).accessibilityHidden(true)
            }
        }
    }
    /// The columns do not fit: the label column stays put and the value columns scroll beside it.
    /// The two sides are separate grids, so every row's height is reported from both sides
    /// (`ComparisonRowHeight`, the header is row -1) and the taller side's height is given to both;
    /// that keeps the rows and their hairlines level. A hidden zero-width copy of the other side,
    /// the earlier attempt, did not size the rows.
    @ViewBuilder private func pinnedTable(numeric: [Bool]) -> some View {
        HStack(alignment: .top, spacing: 0) {
            Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
                if !columns.isEmpty {
                    GridRow(alignment: .top) {
                        Color.clear.frame(width: 120, height: pinnedRowHeights[-1] ?? 0)
                    }
                    Divider().gridCellUnsizedAxes(.horizontal)
                }
                ForEach(items.indices, id: \.self) { index in
                    GridRow(alignment: .center) {
                        levelled(index, rowLabel(index, width: 120))
                    }
                    Divider().gridCellUnsizedAxes(.horizontal)
                }
            }
            // Read with each row's values instead, so VoiceOver keeps the row together.
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 6) {
                ScrollView(.horizontal, showsIndicators: false) {
                    Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
                        if !columns.isEmpty {
                            GridRow(alignment: .top) {
                                ForEach(columns.indices, id: \.self) { index in
                                    levelled(-1, headerCell(index, numeric: numeric, width: 110))
                                }
                            }.accessibilityHidden(true)
                            Divider().gridCellUnsizedAxes(.horizontal).accessibilityHidden(true)
                        }
                        ForEach(items.indices, id: \.self) { index in
                            GridRow(alignment: .center) {
                                ForEach(cellRows[index].indices, id: \.self) { cellIndex in
                                    levelled(index, valueCell(cellRows[index][cellIndex], column: cellIndex, numeric: numeric, width: 110))
                                }
                            }.accessibilityElement(children: .ignore).accessibilityLabel(rowDescription(index))
                            Divider().gridCellUnsizedAxes(.horizontal).accessibilityHidden(true)
                        }
                    }
                }
                .onScrollGeometryChange(for: CGFloat.self, of: { $0.contentOffset.x + $0.contentInsets.leading }) { _, offset in
                    scrollOffset = offset
                }
                ComparisonScrollBar(offset: scrollOffset, contentWidth: 110 * CGFloat(valueColumns), colors: colors)
                    .frame(height: 6).accessibilityHidden(true)
            }
        }
        .onPreferenceChange(ComparisonRowHeight.self) { pinnedRowHeights = $0 }
    }
    /// Reports a pinned cell's height under its row and takes the row's levelled height.
    /// The cell is measured at the height its content needs (`fixedSize`), not at the height
    /// the grid hands it: a value cell fills whatever it is given (`maxHeight: .infinity`), so
    /// measuring after layout fed each row's levelled height back into itself and every row
    /// grew to the same, too-tall height.
    private func levelled(_ row: Int, _ cell: some View) -> some View {
        cell.fixedSize(horizontal: false, vertical: true)
            .background(GeometryReader { proxy in
                Color.clear.preference(key: ComparisonRowHeight.self, value: [row: proxy.size.height])
            })
            .frame(minHeight: pinnedRowHeights[row], alignment: .center)
    }
    @ViewBuilder private func named(_ content: some View) -> some View {
        if let name = atlasText(node.props, "label"), !name.isEmpty {
            content.accessibilityElement(children: .contain).accessibilityLabel(name)
        } else {
            content
        }
    }
}

/// Heights of the pinned table's rows (-1 is the header) as each side reports them; the taller
/// side wins, so both grids draw every row at the same height.
@available(iOS 18.0, *)
private struct ComparisonRowHeight: PreferenceKey {
    static let defaultValue: [Int: CGFloat] = [:]
    static func reduce(value: inout [Int: CGFloat], nextValue: () -> [Int: CGFloat]) {
        value.merge(nextValue(), uniquingKeysWith: max)
    }
}

/// Web's drawn scrollbar: a 6pt surface-2 track under the value columns with an ink-2 thumb, visible
/// before anything has scrolled — the system indicator only appears while a finger is moving it.
@available(iOS 18.0, *)
private struct ComparisonScrollBar: View {
    let offset: CGFloat
    let contentWidth: CGFloat
    let colors: StaticPreviewColors
    var body: some View {
        GeometryReader { proxy in
            let viewport = proxy.size.width
            let thumb = contentWidth > 0 ? viewport * min(1, viewport / contentWidth) : viewport
            let travel = max(0, contentWidth - viewport)
            let fraction = travel > 0 ? min(max(offset / travel, 0), 1) : 0
            ZStack(alignment: .leading) {
                RoundedRectangle(cornerRadius: 3).fill(colors.mutedSurface)
                RoundedRectangle(cornerRadius: 3).fill(colors.secondaryText).frame(width: thumb).offset(x: (viewport - thumb) * fraction)
            }
        }
    }
}
#endif
