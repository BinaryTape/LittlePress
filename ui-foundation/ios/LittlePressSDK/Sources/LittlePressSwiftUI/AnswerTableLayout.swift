import CoreGraphics

/// The layout of an `LPTable_Default`, the same rule the Web renderer and Compose
/// (`AnswerTableLayout.kt`) apply, so a table wraps and scrolls alike on every platform. The shared
/// cases are `ui-foundation/surface/contracts/fixtures/renderer/table-layout.json`, copied into the test
/// bundle by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`.
///
/// Placement comes first. The rows are the header rows followed by the body rows; `groupStarts`
/// are the rows where a new group starts (the first body row, each section row and the first
/// footer row). Row by row, each cell takes the next column not covered by a row-spanning cell
/// above it; a `colSpan` stops before a covered column and at the last column, a `rowSpan` stops
/// at the last row of its group, and a cell with no column left is dropped.
///
/// Widths are logical pixels (pt here). A cell's `width` is its content laid out on one line plus
/// its horizontal padding, measured with this platform's fonts:
/// 1. each column takes the widest of its cells with no colSpan, clamped to [48, 280];
/// 2. a spanning cell that needs more than its columns give, up to 280 per spanned column, adds the
///    difference to them in equal shares, in placement order;
/// 3. columns narrower than the container stretch in proportion to fill it; wider ones scroll
///    sideways and nothing shrinks;
/// 4. a cell wraps when its width is more than the width it gets.
///
/// Row heights (`answerTableRowHeights`): each row is as tall as its tallest cell with no rowSpan;
/// a row-spanning cell taller than the rows it covers adds the difference to them in equal shares,
/// in placement order.
struct AnswerTableCell: Equatable {
    var width: CGFloat
    var colSpan: Int = 1
    var rowSpan: Int = 1
}

struct AnswerTableLayout: Equatable {
    var columnWidths: [CGFloat]
    var scroll: Bool
    /// (row, first column) of every cell that wraps.
    var wrapped: [AnswerTableSlot]
    /// Every cell drawn, in placement order.
    var placed: [AnswerTablePlaced]
}

struct AnswerTableSlot: Equatable {
    var row: Int
    var column: Int
}

/// Where one cell sits: its first row and column, how many of each it covers, and its index in
/// its row's array (which keys its spans' paths, never its layout column).
struct AnswerTablePlaced: Equatable {
    var row: Int
    var column: Int
    var rowSpan: Int
    var colSpan: Int
    var cellIndex: Int
}

let answerTableMinColumn: CGFloat = 48
let answerTableMaxColumn: CGFloat = 280

/// The shared placement rule, from each cell's declared `(colSpan, rowSpan)`.
func answerTablePlacement(columns: Int, spans: [[(colSpan: Int, rowSpan: Int)]], groupStarts: [Int] = []) -> [AnswerTablePlaced] {
    guard columns > 0 else { return [] }
    let count = spans.count
    let starts = Set(groupStarts).filter { $0 > 0 && $0 < count }.sorted()
    var covered = Set<Int>()
    func key(_ row: Int, _ column: Int) -> Int { row * columns + column }
    var placed: [AnswerTablePlaced] = []
    for (row, cells) in spans.enumerated() {
        let groupEnd = starts.first { $0 > row } ?? count
        var column = 0
        for (index, cell) in cells.enumerated() {
            while column < columns, covered.contains(key(row, column)) { column += 1 }
            guard column < columns else { break }
            var colSpan = min(max(cell.colSpan, 1), columns - column)
            if colSpan > 1, let blocked = (1..<colSpan).first(where: { covered.contains(key(row, column + $0)) }) {
                colSpan = blocked
            }
            let rowSpan = min(max(cell.rowSpan, 1), groupEnd - row)
            for r in row..<(row + rowSpan) {
                for c in column..<(column + colSpan) { covered.insert(key(r, c)) }
            }
            placed.append(AnswerTablePlaced(row: row, column: column, rowSpan: rowSpan, colSpan: colSpan, cellIndex: index))
            column += colSpan
        }
    }
    return placed
}

func answerTableLayout(columns: Int, rows: [[AnswerTableCell]], containerWidth: CGFloat, groupStarts: [Int] = []) -> AnswerTableLayout {
    guard columns > 0 else { return AnswerTableLayout(columnWidths: [], scroll: false, wrapped: [], placed: []) }
    let placed = answerTablePlacement(columns: columns, spans: rows.map { $0.map { ($0.colSpan, $0.rowSpan) } }, groupStarts: groupStarts)
    func width(_ entry: AnswerTablePlaced) -> CGFloat { rows[entry.row][entry.cellIndex].width }

    var widths = [CGFloat](repeating: 0, count: columns)
    for entry in placed where entry.colSpan == 1 {
        widths[entry.column] = max(widths[entry.column], width(entry))
    }
    widths = widths.map { min(max($0, answerTableMinColumn), answerTableMaxColumn) }

    for entry in placed where entry.colSpan > 1 {
        let range = entry.column..<(entry.column + entry.colSpan)
        let need = min(width(entry), answerTableMaxColumn * CGFloat(entry.colSpan))
        let have = range.reduce(CGFloat(0)) { $0 + widths[$1] }
        if need > have {
            let share = (need - have) / CGFloat(entry.colSpan)
            for index in range { widths[index] += share }
        }
    }

    let total = widths.reduce(0, +)
    let scroll = total > containerWidth
    if !scroll, total < containerWidth, total > 0 {
        let scale = containerWidth / total
        widths = widths.map { $0 * scale }
    }

    let wrapped = placed.filter { entry in
        let given = (entry.column..<(entry.column + entry.colSpan)).reduce(CGFloat(0)) { $0 + widths[$1] }
        return width(entry) > given + 0.01
    }.map { AnswerTableSlot(row: $0.row, column: $0.column) }

    return AnswerTableLayout(columnWidths: widths, scroll: scroll, wrapped: wrapped, placed: placed)
}

/// Row heights from each placed cell's height at the width it gets (`heights[i]` is `placed[i]`'s).
func answerTableRowHeights(rowCount: Int, placed: [AnswerTablePlaced], heights: [CGFloat]) -> [CGFloat] {
    var rows = [CGFloat](repeating: 0, count: rowCount)
    for (entry, height) in zip(placed, heights) where entry.rowSpan == 1 && entry.row < rowCount {
        rows[entry.row] = max(rows[entry.row], height)
    }
    for (entry, height) in zip(placed, heights) where entry.rowSpan > 1 {
        let range = entry.row..<min(entry.row + entry.rowSpan, rowCount)
        guard !range.isEmpty else { continue }
        let have = range.reduce(CGFloat(0)) { $0 + rows[$1] }
        if height > have {
            let share = (height - have) / CGFloat(range.count)
            for index in range { rows[index] += share }
        }
    }
    return rows
}
