import Foundation

/// Where an `LPGrid_Default` puts its cells: the rule Web gets from CSS Grid and Compose computes in
/// `StaticGridLayout.kt`. The shared cases are `ui-foundation/surface/contracts/fixtures/renderer/grid-flow-layout.json`
/// (copied into the test bundle), whose description states the rule.
struct StaticGridCell: Equatable {
    let column: Int
    let row: Int
    let columnSpan: Int
    let rowSpan: Int
}

/// Requested columns are an upper bound; the minimum track width controls reflow.
enum StaticGridSizing {
    static let maxColumns = 4
    static let maxRowSpan = 4

    static func columns(width: CGFloat, minimum: CGFloat, gap: CGFloat, requested: Int) -> Int {
        min(max(1, min(maxColumns, requested)), max(1, Int(floor((max(0, width) + gap) / (max(1, minimum) + gap)))))
    }

    /// CSS Grid sparse auto-placement of cells spanning (columns, rows), in order.
    static func place(tracks: Int, spans: [(columns: Int, rows: Int)]) -> [StaticGridCell] {
        var occupied = Set<[Int]>()
        var row = 0
        var column = 0
        return spans.map { span in
            let columnSpan = min(max(1, span.columns), tracks)
            let rowSpan = min(max(1, span.rows), maxRowSpan)
            func fits() -> Bool {
                guard column + columnSpan <= tracks else { return false }
                for dr in 0..<rowSpan { for dc in 0..<columnSpan where occupied.contains([row + dr, column + dc]) { return false } }
                return true
            }
            while !fits() {
                column += 1
                if column + columnSpan > tracks { row += 1; column = 0 }
            }
            for dr in 0..<rowSpan { for dc in 0..<columnSpan { occupied.insert([row + dr, column + dc]) } }
            defer { column += columnSpan }
            return StaticGridCell(column: column, row: row, columnSpan: columnSpan, rowSpan: rowSpan)
        }
    }

    /// Each row's height for cells of measured `heights`, as CSS Grid sizes auto rows.
    static func rowHeights(cells: [StaticGridCell], heights: [CGFloat], gap: CGFloat) -> [CGFloat] {
        var rows = [CGFloat](repeating: 0, count: cells.map { $0.row + $0.rowSpan }.max() ?? 0)
        for (cell, height) in zip(cells, heights) where cell.rowSpan == 1 { rows[cell.row] = max(rows[cell.row], height) }
        for size in Set(cells.map(\.rowSpan).filter { $0 > 1 }).sorted() {
            var planned = [CGFloat](repeating: 0, count: rows.count)
            for (cell, height) in zip(cells, heights) where cell.rowSpan == size {
                let spanned = cell.row..<(cell.row + size)
                let need = height - (spanned.reduce(0) { $0 + rows[$1] } + CGFloat(size - 1) * gap)
                if need > 0 { for row in spanned { planned[row] = max(planned[row], need / CGFloat(size)) } }
            }
            for row in rows.indices { rows[row] += planned[row] }
        }
        return rows
    }

    /// The (columns, rows) each child spans from the grid's `itemSpans`, in `children` order.
    static func spans(_ props: [String: Any], count: Int) -> [(columns: Int, rows: Int)] {
        let entries = props["itemSpans"] as? [Any] ?? []
        return (0..<count).map { index in
            let entry = index < entries.count ? entries[index] as? [String: Any] : nil
            return ((entry?["columns"] as? NSNumber)?.intValue ?? 1, (entry?["rows"] as? NSNumber)?.intValue ?? 1)
        }
    }
}

/// Where an `LPFlow_Default` item sits: its column (0 for a full-width item), top, width and height.
struct StaticFlowItem: Equatable {
    let column: Int
    let y: CGFloat
    let width: CGFloat
    let height: CGFloat
}

/// The masonry rule of `LPFlow_Default`, which Web gets from CSS multi-column layout and Compose computes
/// in `StaticGridLayout.kt`; the shared cases are the `flow` ones of `grid-flow-layout.json`.
enum StaticFlowPlacement {
    private static let ratios: [String: CGFloat] = ["square": 1, "portrait": 4.0 / 5.0, "wide": 16.0 / 9.0, "feature": 3.0 / 2.0]

    /// The least height of an item `width` wide with this `aspectRatio` token (width : height); 0 without one.
    static func minimumHeight(width: CGFloat, aspectRatio: String?) -> CGFloat {
        guard let ratio = aspectRatio.flatMap({ ratios[$0] }) else { return 0 }
        return width / ratio
    }

    /// Fill columns in order while each stays within `limit`: each column's items and height.
    private static func fill(_ heights: [CGFloat], gap: CGFloat, limit: CGFloat) -> [(items: [Int], height: CGFloat)] {
        var columns: [(items: [Int], height: CGFloat)] = []
        for (index, height) in heights.enumerated() {
            if let last = columns.last, last.height + gap + height <= limit + 0.001 {
                columns[columns.count - 1] = (last.items + [index], last.height + gap + height)
            } else {
                columns.append(([index], height))
            }
        }
        return columns
    }

    /// CSS multi-column balancing: the least column height for which filling in order needs at most `tracks` columns.
    private static func balance(_ heights: [CGFloat], gap: CGFloat, tracks: Int) -> [(items: [Int], height: CGFloat)] {
        let tallest = heights.max() ?? 0
        var sums = Set<CGFloat>()
        for start in heights.indices {
            var sum = -gap
            for end in start..<heights.count {
                sum += gap + heights[end]
                if sum >= tallest - 0.001 { sums.insert(sum) }
            }
        }
        let candidates = sums.sorted()
        var low = 0
        var high = candidates.count - 1
        while low < high {
            let middle = (low + high) / 2
            if fill(heights, gap: gap, limit: candidates[middle]).count <= tracks { high = middle } else { low = middle + 1 }
        }
        return fill(heights, gap: gap, limit: candidates[low])
    }

    /// Each item's place for items of measured `heights`; `full` marks the full-width ones. Also the flow's height.
    static func place(width: CGFloat, tracks: Int, gap: CGFloat, heights: [CGFloat], full: [Bool]) -> (items: [StaticFlowItem], height: CGFloat) {
        let column = (width - CGFloat(tracks - 1) * gap) / CGFloat(tracks)
        var placed = [StaticFlowItem?](repeating: nil, count: heights.count)
        var y: CGFloat = 0
        var started = false
        var run: [Int] = []
        func flush() {
            guard !run.isEmpty else { return }
            if started { y += gap }
            var tallest: CGFloat = 0
            for (index, filled) in balance(run.map { heights[$0] }, gap: gap, tracks: tracks).enumerated() {
                var top = y
                for member in filled.items {
                    let item = run[member]
                    placed[item] = StaticFlowItem(column: index, y: top, width: column, height: heights[item])
                    top += heights[item] + gap
                }
                tallest = max(tallest, filled.height)
            }
            y += tallest
            started = true
            run = []
        }
        for index in heights.indices {
            if full[index] {
                flush()
                if started { y += gap }
                placed[index] = StaticFlowItem(column: 0, y: y, width: width, height: heights[index])
                y += heights[index]
                started = true
            } else {
                run.append(index)
            }
        }
        flush()
        return (placed.compactMap { $0 }, y)
    }

    /// Each child's (fullWidth, aspectRatio) from the flow's `itemLayouts`, in `children` order.
    static func layouts(_ props: [String: Any], count: Int) -> [(fullWidth: Bool, aspectRatio: String?)] {
        let entries = props["itemLayouts"] as? [Any] ?? []
        return (0..<count).map { index in
            let entry = index < entries.count ? entries[index] as? [String: Any] : nil
            return ((entry?["fullWidth"] as? NSNumber)?.boolValue == true, entry?["aspectRatio"] as? String)
        }
    }
}

#if canImport(UIKit)
import SwiftUI

/// The columns and rows a grid cell spans, read by `StaticGridLayout`.
struct StaticGridSpanKey: LayoutValueKey {
    static let defaultValue = StaticGridSpan(columns: 1, rows: 1)
}

struct StaticGridSpan: Equatable {
    let columns: Int
    let rows: Int
}

/// Places cells by `StaticGridSizing` and stretches each to the height of its rows, as CSS Grid does.
@available(iOS 18.0, *)
struct StaticGridLayout: Layout {
    let requestedColumns: Int
    let minimum: CGFloat
    let gap: CGFloat

    private struct Geometry {
        let track: CGFloat
        let cells: [StaticGridCell]
        let rows: [CGFloat]
    }

    private func cellWidth(_ cell: StaticGridCell, track: CGFloat) -> CGFloat {
        CGFloat(cell.columnSpan) * track + CGFloat(cell.columnSpan - 1) * gap
    }

    private func geometry(width: CGFloat, subviews: Subviews) -> Geometry {
        let tracks = StaticGridSizing.columns(width: width, minimum: minimum, gap: gap, requested: requestedColumns)
        let track = max(0, (width - CGFloat(tracks - 1) * gap) / CGFloat(tracks))
        let cells = StaticGridSizing.place(tracks: tracks, spans: subviews.map {
            let span = $0[StaticGridSpanKey.self]
            return (span.columns, span.rows)
        })
        let heights = zip(subviews, cells).map { subview, cell in
            subview.sizeThatFits(.init(width: cellWidth(cell, track: track), height: nil)).height
        }
        return Geometry(track: track, cells: cells, rows: StaticGridSizing.rowHeights(cells: cells, heights: heights, gap: gap))
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? minimum
        let layout = geometry(width: width, subviews: subviews)
        return CGSize(width: width, height: layout.rows.reduce(0, +) + CGFloat(max(0, layout.rows.count - 1)) * gap)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let layout = geometry(width: bounds.width, subviews: subviews)
        var tops: [CGFloat] = []
        var y = bounds.minY
        for height in layout.rows { tops.append(y); y += height + gap }
        for (subview, cell) in zip(subviews, layout.cells) {
            let spanned = cell.row..<(cell.row + cell.rowSpan)
            let height = spanned.reduce(0) { $0 + layout.rows[$1] } + CGFloat(cell.rowSpan - 1) * gap
            subview.place(at: CGPoint(x: bounds.minX + CGFloat(cell.column) * (layout.track + gap), y: tops[cell.row]),
                          anchor: .topLeading, proposal: .init(width: cellWidth(cell, track: layout.track), height: height))
        }
    }
}

/// How a flow item is laid out, read by `StaticMasonryLayout`.
struct StaticFlowItemKey: LayoutValueKey {
    static let defaultValue = StaticFlowItemLayout(fullWidth: false, aspectRatio: nil)
}

struct StaticFlowItemLayout: Equatable {
    let fullWidth: Bool
    let aspectRatio: String?
}

/// A masonry (`LPFlow_Default`): items fill each column in order with the columns balanced, as CSS
/// multi-column layout draws them on Web; an item with an aspect ratio is at least that tall.
@available(iOS 18.0, *)
struct StaticMasonryLayout: Layout {
    let requestedColumns: Int
    let minimum: CGFloat
    let gap: CGFloat

    private func geometry(width: CGFloat, subviews: Subviews) -> (column: CGFloat, items: [StaticFlowItem], height: CGFloat) {
        let tracks = StaticGridSizing.columns(width: width, minimum: minimum, gap: gap, requested: requestedColumns)
        let column = max(0, (width - CGFloat(tracks - 1) * gap) / CGFloat(tracks))
        let layouts = subviews.map { $0[StaticFlowItemKey.self] }
        let heights = zip(subviews, layouts).map { subview, layout in
            let itemWidth = layout.fullWidth ? width : column
            return max(subview.sizeThatFits(.init(width: itemWidth, height: nil)).height,
                       StaticFlowPlacement.minimumHeight(width: itemWidth, aspectRatio: layout.aspectRatio))
        }
        let placed = StaticFlowPlacement.place(width: width, tracks: tracks, gap: gap, heights: heights, full: layouts.map(\.fullWidth))
        return (column, placed.items, placed.height)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? minimum
        return CGSize(width: width, height: geometry(width: width, subviews: subviews).height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let layout = geometry(width: bounds.width, subviews: subviews)
        for (subview, item) in zip(subviews, layout.items) {
            subview.place(at: CGPoint(x: bounds.minX + CGFloat(item.column) * (layout.column + gap), y: bounds.minY + item.y),
                          anchor: .topLeading, proposal: .init(width: item.width, height: item.height))
        }
    }
}
#endif
