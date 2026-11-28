package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.StaticNode
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.LookaheadScope
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.traversalIndex
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.constrainHeight
import androidx.compose.ui.unit.Dp
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.intOrNull

/**
 * Where an `LPGrid_Default` puts its cells: the rule Web gets from CSS Grid and SwiftUI computes in
 * `StaticGridLayout.swift`. The shared cases are `ui-foundation/surface/contracts/fixtures/renderer/grid-flow-layout.json`
 * (synced into this module's JVM test resources), whose description states the rule.
 */
internal data class StaticGridCell(val column: Int, val row: Int, val columnSpan: Int, val rowSpan: Int)

internal object StaticGridPlacement {
    const val MAX_COLUMNS = 4
    const val MAX_ROW_SPAN = 4

    /** How many equal columns fit: the requested ones, fewer when a cell would be narrower than [minimum]. */
    fun tracks(width: Float, columns: Int, gap: Float, minimum: Float): Int =
        min(columns.coerceIn(1, MAX_COLUMNS), max(1, floor((max(0f, width) + gap) / (max(1f, minimum) + gap)).toInt()))

    /** CSS Grid sparse auto-placement of cells spanning (columns, rows), in order. */
    fun place(tracks: Int, spans: List<Pair<Int, Int>>): List<StaticGridCell> {
        val occupied = HashSet<Pair<Int, Int>>()
        var row = 0
        var column = 0
        return spans.map { (wide, tall) ->
            val columnSpan = wide.coerceIn(1, tracks)
            val rowSpan = tall.coerceIn(1, MAX_ROW_SPAN)
            fun fits() = column + columnSpan <= tracks &&
                (0 until rowSpan).all { dr -> (0 until columnSpan).all { dc -> (row + dr to column + dc) !in occupied } }
            while (!fits()) {
                column += 1
                if (column + columnSpan > tracks) { row += 1; column = 0 }
            }
            for (dr in 0 until rowSpan) for (dc in 0 until columnSpan) occupied += row + dr to column + dc
            StaticGridCell(column, row, columnSpan, rowSpan).also { column += columnSpan }
        }
    }

    /** Each row's height for cells of measured [heights], as CSS Grid sizes auto rows. */
    fun rowHeights(cells: List<StaticGridCell>, heights: List<Float>, gap: Float): List<Float> {
        val rows = FloatArray(cells.maxOfOrNull { it.row + it.rowSpan } ?: 0)
        cells.forEachIndexed { index, cell -> if (cell.rowSpan == 1) rows[cell.row] = max(rows[cell.row], heights[index]) }
        for (size in cells.map { it.rowSpan }.filter { it > 1 }.distinct().sorted()) {
            val planned = FloatArray(rows.size)
            cells.forEachIndexed { index, cell ->
                if (cell.rowSpan != size) return@forEachIndexed
                val spanned = cell.row until cell.row + size
                val need = heights[index] - (spanned.sumOf { rows[it].toDouble() }.toFloat() + (size - 1) * gap)
                if (need > 0f) for (row in spanned) planned[row] = max(planned[row], need / size)
            }
            for (row in rows.indices) rows[row] += planned[row]
        }
        return rows.toList()
    }

    /** The (columns, rows) each child spans from the grid's `itemSpans`, in `children` order. */
    fun spans(props: JsonObject, count: Int): List<Pair<Int, Int>> {
        val entries = props["itemSpans"] as? JsonArray
        return List(count) { index ->
            val entry = entries?.getOrNull(index) as? JsonObject
            fun read(key: String) = (entry?.get(key) as? JsonPrimitive)?.intOrNull ?: 1
            read("columns") to read("rows")
        }
    }

}

internal fun isHiddenNode(node: StaticNode): Boolean = (node.props["visible"] as? JsonPrimitive)?.booleanOrNull == false

private data class NaturalCellHeights(val widths: List<Int>, val heights: List<Float>)

private class CellMeasurements {
    var natural: NaturalCellHeights? = null
}

@Composable
private fun GridFlowCells(children: List<StaticNode>, context: StaticRenderContext) {
    children.forEachIndexed { index, child ->
        key(child.id) {
            Box(Modifier.semantics { traversalIndex = index.toFloat() }) {
                CompositionLocalProvider(LocalStaticFillCell provides true) {
                    context.RenderNode(child, Modifier.fillMaxSize())
                }
            }
        }
    }
}

/**
 * A grid measures the same composition first at its natural height, then at its row
 * height. Lookahead supports children that cannot answer intrinsic-size queries.
 */
@Composable
internal fun FoundationGrid(node: StaticNode, modifier: Modifier, context: StaticRenderContext, gap: Dp, minimum: Dp) {
    val requested = (node.props["columns"] as? JsonPrimitive)?.intOrNull ?: 2
    val all = StaticGridPlacement.spans(node.props, node.children.size)
    val shown = node.children.indices.filterNot { isHiddenNode(node.children[it]) }
    val children = shown.map { node.children[it] }
    val spans = shown.map { all[it] }
    val measurements = remember(node) { CellMeasurements() }
    LookaheadScope {
        Layout(
            modifier = modifier.fillMaxWidth().semantics { isTraversalGroup = true },
            content = { GridFlowCells(children, context) },
        ) { measurables, constraints ->
            if (!constraints.hasBoundedWidth) return@Layout layout(0, 0) {}
            val width = constraints.maxWidth
            val gapPx = gap.toPx()
            val tracks = StaticGridPlacement.tracks(width.toFloat(), requested, gapPx, minimum.toPx())
            val cells = StaticGridPlacement.place(tracks, spans)
            val track = (width - (tracks - 1) * gapPx) / tracks
            val widths = cells.map { cell ->
                (cell.columnSpan * track + (cell.columnSpan - 1) * gapPx).roundToInt().coerceAtLeast(0)
            }
            val natural = measurements.natural?.takeIf { !isLookingAhead && it.widths == widths }
            val sizedRows = natural?.let { StaticGridPlacement.rowHeights(cells, it.heights, gapPx) }
            val placed = measurables.mapIndexed { index, measurable ->
                val cellWidth = widths[index]
                val cellConstraints = if (sizedRows == null) {
                    Constraints.fixedWidth(cellWidth)
                } else {
                    val cell = cells[index]
                    val height = (cell.row until cell.row + cell.rowSpan).sumOf { sizedRows[it].toDouble() }
                    val paddedHeight = (height + (cell.rowSpan - 1) * gapPx).roundToInt()
                    Constraints.fixed(cellWidth, paddedHeight)
                }
                measurable.measure(cellConstraints)
            }
            val measured = placed.map { it.height.toFloat() }
            if (isLookingAhead) measurements.natural = NaturalCellHeights(widths, measured)
            val rows = sizedRows ?: StaticGridPlacement.rowHeights(cells, measured, gapPx)
            val tops = rows.runningFold(0f) { top, height -> top + height + gapPx }
            val total = if (rows.isEmpty()) 0 else (rows.sum() + (rows.size - 1) * gapPx).roundToInt()
            layout(width, constraints.constrainHeight(total)) {
                placed.forEachIndexed { index, placeable ->
                    val cell = cells[index]
                    placeable.placeRelative((cell.column * (track + gapPx)).roundToInt(), tops[cell.row].roundToInt())
                }
            }
        }
    }
}

/** Where an `LPFlow_Default` item sits: its column (0 for a full-width item), top, width and height. */
internal data class StaticFlowItem(val column: Int, val y: Float, val width: Float, val height: Float)

/**
 * The masonry rule of `LPFlow_Default`, which Web gets from CSS multi-column layout and SwiftUI computes
 * in `StaticGridLayout.swift`; the shared cases are the `flow` ones of `grid-flow-layout.json`.
 */
internal object StaticFlowPlacement {
    private val ratios = mapOf("square" to 1f, "portrait" to 4f / 5f, "wide" to 16f / 9f, "feature" to 3f / 2f)

    /** The least height of an item [width] wide with this `aspectRatio` token (width : height); 0 without one. */
    fun minimumHeight(width: Float, aspectRatio: String?): Float = ratios[aspectRatio]?.let { width / it } ?: 0f

    /** Fill columns in order while each stays within [limit]; the columns' items and heights. */
    private fun fill(heights: List<Float>, gap: Float, limit: Float): List<Pair<List<Int>, Float>> {
        val columns = mutableListOf<Pair<MutableList<Int>, Float>>()
        heights.forEachIndexed { index, height ->
            val last = columns.lastOrNull()
            if (last != null && last.second + gap + height <= limit + 0.001f) {
                last.first += index
                columns[columns.lastIndex] = last.first to last.second + gap + height
            } else columns += mutableListOf(index) to height
        }
        return columns
    }

    /** CSS multi-column balancing: the least column height for which filling in order needs at most [tracks] columns. */
    private fun balance(heights: List<Float>, gap: Float, tracks: Int): List<Pair<List<Int>, Float>> {
        val tallest = heights.max()
        val candidates = buildSet {
            for (start in heights.indices) {
                var sum = -gap
                for (end in start until heights.size) { sum += gap + heights[end]; if (sum >= tallest - 0.001f) add(sum) }
            }
        }.sorted()
        var low = 0
        var high = candidates.lastIndex
        while (low < high) {
            val middle = (low + high) / 2
            if (fill(heights, gap, candidates[middle]).size <= tracks) high = middle else low = middle + 1
        }
        return fill(heights, gap, candidates[low])
    }

    /** Each item's place for items of measured [heights]; [full] marks the full-width ones. Also the flow's height. */
    fun place(width: Float, tracks: Int, gap: Float, heights: List<Float>, full: List<Boolean>): Pair<List<StaticFlowItem>, Float> {
        val column = (width - (tracks - 1) * gap) / tracks
        val placed = arrayOfNulls<StaticFlowItem>(heights.size)
        var y = 0f
        var started = false
        val run = mutableListOf<Int>()
        fun flush() {
            if (run.isEmpty()) return
            if (started) y += gap
            var tallest = 0f
            balance(run.map { heights[it] }, gap, tracks).forEachIndexed { index, (members, total) ->
                var top = y
                for (member in members) {
                    val item = run[member]
                    placed[item] = StaticFlowItem(index, top, column, heights[item])
                    top += heights[item] + gap
                }
                tallest = max(tallest, total)
            }
            y += tallest
            started = true
            run.clear()
        }
        heights.indices.forEach { index ->
            if (full[index]) {
                flush()
                if (started) y += gap
                placed[index] = StaticFlowItem(0, y, width, heights[index])
                y += heights[index]
                started = true
            } else run += index
        }
        flush()
        return placed.map { it!! } to y
    }

    fun layouts(props: JsonObject, count: Int): List<Pair<Boolean, String?>> {
        val entries = props["itemLayouts"] as? JsonArray
        return List(count) { index ->
            val entry = entries?.getOrNull(index) as? JsonObject
            ((entry?.get("fullWidth") as? JsonPrimitive)?.booleanOrNull == true) to
                (entry?.get("aspectRatio") as? JsonPrimitive)?.takeIf { it.isString }?.content
        }
    }
}

/**
 * A masonry (`LPFlow_Default`): items fill each column in `children` order with the columns balanced,
 * as CSS multi-column layout draws them on Web. An item with an aspect ratio is at least that tall.
 * Screen readers read the items in `children` order, down each column, not across.
 */
@Composable
internal fun MasonryFlow(node: StaticNode, modifier: Modifier, context: StaticRenderContext, gap: Dp, minimum: Dp) {
    val requested = (node.props["columns"] as? JsonPrimitive)?.intOrNull ?: 2
    val all = StaticFlowPlacement.layouts(node.props, node.children.size)
    val shown = node.children.indices.filterNot { isHiddenNode(node.children[it]) }
    val children = shown.map { node.children[it] }
    val layouts = shown.map { all[it] }
    val measurements = remember(node) { CellMeasurements() }
    LookaheadScope {
        Layout(
            modifier = modifier.fillMaxWidth().semantics { isTraversalGroup = true },
            content = { GridFlowCells(children, context) },
        ) { measurables, constraints ->
            if (!constraints.hasBoundedWidth) return@Layout layout(0, 0) {}
            val width = constraints.maxWidth.toFloat()
            val gapPx = gap.toPx()
            val tracks = StaticGridPlacement.tracks(width, requested, gapPx, minimum.toPx())
            val column = (width - (tracks - 1) * gapPx) / tracks
            val widths = layouts.map { (full, _) ->
                (if (full) width else column).roundToInt().coerceAtLeast(0)
            }
            val natural = measurements.natural?.takeIf { !isLookingAhead && it.widths == widths }
            val ratioHeights = layouts.mapIndexed { index, (_, ratio) ->
                StaticFlowPlacement.minimumHeight(widths[index].toFloat(), ratio).roundToInt()
            }
            val placed = measurables.mapIndexed { index, measurable ->
                val cellWidth = widths[index]
                val cellConstraints = if (natural == null) {
                    Constraints.fixedWidth(cellWidth)
                } else {
                    Constraints.fixed(cellWidth, maxOf(natural.heights[index].roundToInt(), ratioHeights[index]))
                }
                measurable.measure(cellConstraints)
            }
            val measured = placed.map { it.height.toFloat() }
            if (isLookingAhead) measurements.natural = NaturalCellHeights(widths, measured)
            val heights = measured.mapIndexed { index, height -> max(height, ratioHeights[index].toFloat()) }
            val (items, height) = StaticFlowPlacement.place(width, tracks, gapPx, heights, layouts.map { it.first })
            layout(constraints.maxWidth, constraints.constrainHeight(height.roundToInt())) {
                placed.forEachIndexed { index, placeable ->
                    val item = items[index]
                    placeable.placeRelative((item.column * (column + gapPx)).roundToInt(), item.y.roundToInt())
                }
            }
        }
    }
}

/** A grid cell or flow item is drawn at a set height: a card in it fills that height, as CSS Grid stretches it. */
internal val LocalStaticFillCell = compositionLocalOf { false }
