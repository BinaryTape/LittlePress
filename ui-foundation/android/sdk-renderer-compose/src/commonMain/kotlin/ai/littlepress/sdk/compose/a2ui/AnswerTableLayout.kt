package ai.littlepress.sdk.compose.a2ui

/**
 * Placement, column widths and row heights of an `LPTable_Default`, the same rule the Web
 * renderer and SwiftUI (`AnswerTableLayout.swift`) apply, so a table wraps and scrolls alike on
 * every platform. The shared cases are `ui-foundation/surface/contracts/fixtures/renderer/table-layout.json`,
 * synced into this module's JVM test resources by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`.
 *
 * Placement: rows are the header rows, then the body rows; `groupStarts` are the rows where a new
 * group starts (the first body row, each section row, the first footer row). Row by row, each cell
 * takes the next column not covered by a row-spanning cell above it; a `colSpan` stops before a
 * covered column and at the last column, a `rowSpan` stops at the last row of its group, and a cell
 * with no column left is dropped.
 *
 * Widths are logical pixels (dp here). A cell's `width` is its content laid out on one line plus
 * its horizontal padding, measured with this platform's fonts:
 * 1. each column takes the widest of its cells with no colSpan, clamped to [48, 280];
 * 2. a spanning cell that needs more than its columns give, up to 280 per spanned column, adds
 *    the difference to them in equal shares, in placement order;
 * 3. columns narrower than the container stretch in proportion to fill it; wider ones scroll
 *    sideways and nothing shrinks;
 * 4. a cell wraps when its width is more than the width it gets.
 *
 * Heights: each row is as tall as its tallest cell with no rowSpan; a row-spanning cell taller than
 * the rows it covers adds the difference to them in equal shares, in placement order.
 */
internal data class AnswerTableCell(val width: Float, val colSpan: Int = 1, val rowSpan: Int = 1)

/** Where one cell of a table is drawn: its source position (`row`, `index` in that row) and the grid area it covers. */
internal data class AnswerTablePlaced(val row: Int, val index: Int, val column: Int, val rowSpan: Int, val colSpan: Int)

internal data class AnswerTableLayout(
    val columnWidths: List<Float>,
    val scroll: Boolean,
    /** (row, first column) of every cell that wraps. */
    val wrapped: List<Pair<Int, Int>>,
    /** Every cell drawn, in placement order. */
    val placed: List<AnswerTablePlaced> = emptyList(),
)

internal const val answerTableMinColumn = 48f
internal const val answerTableMaxColumn = 280f

/** Places cells given as (colSpan, rowSpan) per row; see the file comment for the rule. */
internal fun answerTablePlacement(columns: Int, rows: List<List<Pair<Int, Int>>>, groupStarts: List<Int> = emptyList()): List<AnswerTablePlaced> {
    if (columns <= 0) return emptyList()
    val count = rows.size
    val starts = groupStarts.filter { it in 1 until count }.distinct().sorted()
    val covered = HashSet<Long>()
    fun key(row: Int, column: Int) = (row.toLong() shl 32) or column.toLong()
    val placed = mutableListOf<AnswerTablePlaced>()
    rows.forEachIndexed { rowIndex, row ->
        val end = starts.firstOrNull { it > rowIndex } ?: count
        var column = 0
        for ((index, spans) in row.withIndex()) {
            while (column < columns && key(rowIndex, column) in covered) column++
            if (column >= columns) break
            var colSpan = spans.first.coerceIn(1, columns - column)
            for (offset in 1 until colSpan) if (key(rowIndex, column + offset) in covered) { colSpan = offset; break }
            val rowSpan = spans.second.coerceIn(1, end - rowIndex)
            for (r in rowIndex until rowIndex + rowSpan) for (c in column until column + colSpan) covered += key(r, c)
            placed += AnswerTablePlaced(rowIndex, index, column, rowSpan, colSpan)
            column += colSpan
        }
    }
    return placed
}

internal fun answerTableLayout(
    columns: Int,
    rows: List<List<AnswerTableCell>>,
    containerWidth: Float,
    groupStarts: List<Int> = emptyList(),
): AnswerTableLayout {
    if (columns <= 0) return AnswerTableLayout(emptyList(), scroll = false, wrapped = emptyList())
    val placed = answerTablePlacement(columns, rows.map { row -> row.map { it.colSpan to it.rowSpan } }, groupStarts)
    fun width(place: AnswerTablePlaced) = rows[place.row][place.index].width

    val widths = FloatArray(columns) { 0f }
    for (place in placed) if (place.colSpan == 1) widths[place.column] = maxOf(widths[place.column], width(place))
    for (index in widths.indices) widths[index] = widths[index].coerceIn(answerTableMinColumn, answerTableMaxColumn)

    for (place in placed) {
        if (place.colSpan == 1) continue
        val need = minOf(width(place), answerTableMaxColumn * place.colSpan)
        val have = (place.column until place.column + place.colSpan).sumOf { widths[it].toDouble() }.toFloat()
        if (need > have) {
            val share = (need - have) / place.colSpan
            for (index in place.column until place.column + place.colSpan) widths[index] += share
        }
    }

    val total = widths.sum()
    val scroll = total > containerWidth
    if (!scroll && total < containerWidth && total > 0f) {
        val scale = containerWidth / total
        for (index in widths.indices) widths[index] *= scale
    }

    val wrapped = placed.filter { place ->
        val given = (place.column until place.column + place.colSpan).sumOf { widths[it].toDouble() }.toFloat()
        width(place) > given + 0.01f
    }.map { it.row to it.column }

    return AnswerTableLayout(widths.toList(), scroll, wrapped, placed)
}

/** Row heights from the height of each placed cell at the width it gets (`heights`, parallel to `placed`); see the file comment. */
internal fun answerTableRowHeights(rowCount: Int, placed: List<AnswerTablePlaced>, heights: List<Float>): List<Float> {
    val rows = FloatArray(rowCount) { 0f }
    placed.forEachIndexed { index, place -> if (place.rowSpan == 1) rows[place.row] = maxOf(rows[place.row], heights[index]) }
    placed.forEachIndexed { index, place ->
        if (place.rowSpan == 1) return@forEachIndexed
        val covered = place.row until place.row + place.rowSpan
        val have = covered.sumOf { rows[it].toDouble() }.toFloat()
        if (heights[index] > have) {
            val share = (heights[index] - have) / place.rowSpan
            for (row in covered) rows[row] += share
        }
    }
    return rows.toList()
}
