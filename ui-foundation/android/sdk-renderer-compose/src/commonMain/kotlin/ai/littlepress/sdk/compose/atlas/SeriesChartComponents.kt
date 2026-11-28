package ai.littlepress.sdk.compose.atlas

import ai.littlepress.sdk.compose.LocalLittlePressAppearance
import ai.littlepress.sdk.compose.seriesColorFor
import ai.littlepress.sdk.compose.LocalLittlePressColors
import ai.littlepress.sdk.compose.a2ui.*
import ai.littlepress.sdk.compose.foundation.LpText
import ai.littlepress.sdk.runtime.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.SubcomposeLayout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.roundToInt
import kotlinx.serialization.json.JsonObject

/*
 * The bar and line charts (S42, S43), for one series or several.
 *
 * A horizontal bar chart is a row grid: an uppercase label, an 8dp square-cornered track on the
 * muted surface, and a bold value, one row per category. A line chart is a 144dp canvas with three
 * hairline rules, a 2dp stroke and enlarged endpoints. Labels and values share one small meta type.
 * One unnamed series draws in the accent colour with no legend. Extra series add a legend, a dash
 * pattern per line, and — only when direct labels no longer fit — a value axis. Geometry and text
 * live in `SeriesChartModel.kt`, shared with the tests and kept in step with the Web renderer's
 * `seriesCharts.ts`.
 */

/** Plot height of a vertical bar chart, matching the Web `--lp-series-height`. */
private val BAR_PLOT_HEIGHT = 116.dp

/** One lane of a horizontal chart: an 8dp square-cornered track. */
private val LANE_HEIGHT = 8.dp

/** Column width of one vertical bar, and of one stacked column. */
private val SLOT_WIDTH = 18.dp
private val STACKED_SLOT_WIDTH = 24.dp

/** Type sizes of the meta row (labels and values) and of axis ticks. */
internal const val META_SIZE = 12
internal const val TICK_SIZE = 11

/**
 * Series colours.
 *
 * The native static preview resolves only the neutral palette — so these are Atlas's own
 * `catalog/styles/packs/neutral.json` values for `--series-2..4`, light and dark. `series-1` is
 * the theme accent, so a single series draws in the accent. There is no generated pack-token
 * path into the native themes today; when one exists these four move onto it.
 */
private val SERIES_LIGHT = listOf(Color(0xFF0072F5), Color(0xFFC88200), Color(0xFF8E4EC6))
private val SERIES_DARK = listOf(Color(0xFF0072F5), Color(0xFFFFB224), Color(0xFF8E4EC6))

@Composable
internal fun seriesColor(index: Int): Color {
    // With an appearance, Web's `--series-1..4` from the theme.
    seriesColorFor(maxOf(index, 0), LocalLittlePressAppearance.current)?.let { return it }
    val colors = LocalLittlePressColors.current
    if (index <= 0) return colors.accent
    val pack = if (colors.surface.luminance() < 0.5f) SERIES_DARK else SERIES_LIGHT
    return pack[(index - 1) % pack.size]
}

/** Foundation keeps its own fallback private, so Atlas mirrors it: the catalog text, never half a chart. */
@Composable
internal fun ChartFallback(node: StaticNode, modifier: Modifier) {
    val fallback = node.props["fallback"] as? JsonObject
    if (fallback?.string("strategy") == "hide") return
    LpText(fallback?.text("text") ?: "Content unavailable", modifier, sizeSp = 13)
}

internal fun chartModel(node: StaticNode, items: List<JsonObject>): SeriesChartModel? = readSeriesChart(
    items,
    node.props.text("labelField"),
    node.props.strings("seriesFields"),
    node.props.strings("seriesLabels"),
)

/**
 * Series names always read as text, never as a bare colour chip. Lines repeat their dash pattern
 * in the swatch so the legend matches what is drawn. The unit rides on the names, so it never
 * floats alone and never gets glued onto a number.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun SeriesLegend(model: SeriesChartModel, unit: String?, stroke: Boolean) = SeriesLegend(model.series, unit, stroke)

/**
 * The legend for any list of series. With [marks], each swatch is the series' scatter marker, so
 * the legend matches the points drawn.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun SeriesLegend(series: List<ChartSeries>, unit: String?, stroke: Boolean, marks: Boolean = false) {
    val colors = LocalLittlePressColors.current
    FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        series.forEach { entry ->
            val tint = seriesColor(entry.index)
            Row(horizontalArrangement = Arrangement.spacedBy(5.dp), verticalAlignment = Alignment.CenterVertically) {
                if (marks) {
                    Canvas(Modifier.size(10.dp)) {
                        drawScatterMark(scatterMark(entry.index), center, tint, ring = null, scale = 10f / 12f)
                    }
                } else if (stroke) {
                    Canvas(Modifier.size(18.dp, 8.dp)) {
                        val pattern = SERIES_DASH[entry.index % SERIES_DASH.size]
                        drawLine(
                            tint, Offset(0f, size.height / 2), Offset(size.width, size.height / 2),
                            strokeWidth = 2.dp.toPx(), cap = StrokeCap.Round,
                            pathEffect = pattern?.let { PathEffect.dashPathEffect(it.map { step -> step.dp.toPx() }.toFloatArray()) },
                        )
                    }
                } else {
                    Box(Modifier.size(8.dp).background(tint))
                }
                LpText(if (unit.isNullOrEmpty()) entry.label else "${entry.label} ($unit)", sizeSp = META_SIZE, color = colors.secondaryText)
            }
        }
    }
}

/** Uppercase meta type, the way `.lp-meta` renders every chart label and value on the Web. */
@Composable
internal fun Meta(text: String, modifier: Modifier = Modifier, bold: Boolean = false, sizeSp: Int = META_SIZE) {
    LpText(
        text.uppercase(), modifier, sizeSp = sizeSp,
        weight = if (bold) FontWeight.Bold else FontWeight.Medium,
        color = LocalLittlePressColors.current.secondaryText,
    )
}

/** One lane: the 8dp track, with each segment laid out by weight. */
@Composable
private fun SeriesLane(segments: List<BarSegment>, modifier: Modifier = Modifier) {
    val colors = LocalLittlePressColors.current
    Row(modifier.fillMaxWidth().height(LANE_HEIGHT).background(colors.mutedSurface)) {
        var cursor = 0f
        segments.sortedBy { it.start }.forEach { segment ->
            val gap = segment.start - cursor
            if (gap > 0.0005f) Spacer(Modifier.weight(gap))
            Box(Modifier.weight(segment.size.coerceAtLeast(0.0005f)).fillMaxHeight().background(seriesColor(segment.seriesIndex)))
            cursor = segment.start + segment.size
        }
        if (cursor < 0.9995f) Spacer(Modifier.weight(1f - cursor))
    }
}

internal object SeriesBars : StaticComponentRenderer {
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val items = data(node, context, "items", "series")
        val model = chartModel(node, items)
        if (model == null) {
            ChartFallback(node, modifier)
            return
        }
        val colors = LocalLittlePressColors.current
        val variant = if (node.props.text("variant") == "stacked") BarVariant.Stacked else BarVariant.Grouped
        val named = node.props.strings("seriesLabels").isNotEmpty()
        val unit = node.props.text("unit")
        val labelLayout = rowLabelLayout(model.labels)
        val sideways = node.props.text("orientation") == "horizontal"
        val plot = barChartModel(model, variant)
        val rows = barRows(plot, variant)

        // The whole card is one accessible element: the heading names it, the legend names the
        // series, and the plot carries the complete table — the equivalent of the Web renderer's
        // visually hidden table, which multi-series values always need.
        Column(modifier.fillMaxWidth().semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Heading(node.props)
            if (showsLegend(model, named)) SeriesLegend(model, unit, stroke = false)
            BoxWithConstraints(
                // The drawing is replaced by the table, the way the Web renderer hides the plot
                // and offers a visually hidden table instead.
                Modifier.fillMaxWidth().clearAndSetSemantics {
                    contentDescription = chartTableSpeech(model, unit, node.props.text("summary"))
                },
            ) {
                // The labels decide the layout: one whose own word cannot fit its column, or
                // that needs a third line, turns the chart sideways, where each category has a row.
                val horizontal = sideways || labelLayout == RowLabelLayout.Horizontal
                val layout = BarLayout(variant, horizontal, named)
                val direct = showsValueLabels(model, layout)
                val axis = showsValueAxis(model, layout)
                if (horizontal) HorizontalBars(model, plot, rows, variant, direct, axis, unit)
                else VerticalBars(model, plot, rows, variant, direct, axis, unit)
            }
            Caption(node.props)
        }
    }
}

/**
 * Horizontal layout: one row per category, one 8dp track per series.
 *
 * Every row and the scale share one set of columns, the way the Web grid and the SwiftUI `Grid`
 * do, so every track has the same length and a bar's length depends on its value alone. The texts
 * after the tracks are measured whole first and the value column takes the widest of them; see
 * [barColumns] for the bar this used to draw wrong.
 */
@Composable
private fun HorizontalBars(
    model: SeriesChartModel,
    plot: SeriesChartModel,
    rows: List<BarRow>,
    variant: BarVariant,
    direct: Boolean,
    axis: Boolean,
    unit: String?,
) {
    val colors = LocalLittlePressColors.current
    SubcomposeLayout(Modifier.fillMaxWidth()) { constraints ->
        // The same composables the rows draw, measured without a width limit: never drawn.
        val valueWidths = subcompose(HorizontalSlot.Values) {
            if (direct) rows.forEach { row -> row.segments.forEach { Meta(it.text, bold = true) } }
            if (axis) unit?.let { LpText(it, sizeSp = TICK_SIZE, color = colors.secondaryText) }
        }.map { it.measure(Constraints()).width.toFloat() }
        // The label column follows the text instead of a fixed share of the row: a weighted
        // column breaks a long category name inside the word, and a category name is never
        // broken. The cap keeps the bars readable when every name is long.
        val cap = constraints.maxWidth.toDp().value * 0.42f
        val labelColumn = rowLabelColumnWidth(model.labels, cap).coerceIn(58f, cap).dp
        // Worked out in whole pixels, so the columns add up to the row exactly and rounding can
        // never take a pixel from a number.
        val columns = barColumns(
            constraints.maxWidth.toFloat(),
            labelColumn.roundToPx().toFloat(),
            valueWidths,
            BAR_COLUMN_GAP.dp.roundToPx().toFloat(),
        )
        val body = subcompose(HorizontalSlot.Rows) {
            HorizontalRows(model, plot, rows, variant, direct, axis, unit, labelColumn, columns.track.toDp(), columns.value.toDp())
        }.map { it.measure(constraints) }
        layout(constraints.maxWidth, body.maxOfOrNull { it.height } ?: 0) {
            body.forEach { it.place(0, 0) }
        }
    }
}

private enum class HorizontalSlot { Values, Rows }

@Composable
private fun HorizontalRows(
    model: SeriesChartModel,
    plot: SeriesChartModel,
    rows: List<BarRow>,
    variant: BarVariant,
    direct: Boolean,
    axis: Boolean,
    unit: String?,
    labelColumn: Dp,
    track: Dp,
    valueColumn: Dp,
) {
    val colors = LocalLittlePressColors.current
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        rows.forEach { row ->
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(BAR_COLUMN_GAP.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.width(labelColumn)) {
                    (labelLines(row.label, labelColumn.value) ?: listOf(row.label)).forEach { line ->
                        Meta(line)
                    }
                }
                Column(Modifier.width(track), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                    if (variant == BarVariant.Stacked) {
                        SeriesLane(row.segments)
                    } else {
                        model.series.forEach { entry ->
                            SeriesLane(row.segments.filter { it.seriesIndex == entry.index })
                        }
                    }
                }
                if (direct) {
                    // Numbers line up on their last digit, the way the Web column does.
                    Column(Modifier.width(valueColumn), horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(7.dp)) {
                        model.series.forEach { entry ->
                            val segment = row.segments.firstOrNull { it.seriesIndex == entry.index }
                            // The lane rhythm keeps the numbers beside their own bars, but the
                            // number itself is measured whole so it is never cut.
                            Meta(
                                segment?.text ?: "",
                                Modifier.height(LANE_HEIGHT).wrapContentHeight(Alignment.CenterVertically, unbounded = true),
                                bold = true,
                            )
                        }
                    }
                }
            }
        }
        if (axis) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(BAR_COLUMN_GAP.dp)) {
                Spacer(Modifier.width(labelColumn))
                Row(Modifier.width(track), horizontalArrangement = Arrangement.SpaceBetween) {
                    edgeTicks(plot).forEach { tick -> LpText(formatValue(tick), sizeSp = TICK_SIZE, color = colors.secondaryText) }
                }
                unit?.let { LpText(it, Modifier.width(valueColumn), sizeSp = TICK_SIZE, color = colors.secondaryText) }
            }
        }
    }
}

/** Columns growing from the zero line, square there and rounded only on the free end. */
@Composable
private fun VerticalBars(
    model: SeriesChartModel,
    plot: SeriesChartModel,
    rows: List<BarRow>,
    variant: BarVariant,
    direct: Boolean,
    axis: Boolean,
    unit: String?,
) {
    val colors = LocalLittlePressColors.current
    val density = LocalDensity.current
    // Room above the tallest column for its own value, measured in scalable type so a larger
    // font scale reserves more space instead of clipping the number.
    val labelRoom = if (direct) with(density) { (TICK_SIZE * 1.34f).sp.toDp() + 3.dp } else 0.dp
    val tickHalf = with(density) { (TICK_SIZE * 1.34f).sp.toDp() / 2 }
    val slotWidth = if (variant == BarVariant.Stacked) STACKED_SLOT_WIDTH else SLOT_WIDTH

    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (!axis) unit?.let { LpText(it, Modifier.fillMaxWidth().wrapContentWidth(Alignment.End), sizeSp = TICK_SIZE, color = colors.secondaryText) }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            if (axis) {
                Box(Modifier.height(labelRoom + BAR_PLOT_HEIGHT)) {
                    plot.ticks.forEach { tick ->
                        LpText(
                            formatValue(tick),
                            Modifier.align(Alignment.BottomEnd).offset(y = tickHalf - BAR_PLOT_HEIGHT * axisFraction(plot, tick)),
                            sizeSp = TICK_SIZE, color = colors.secondaryText,
                        )
                    }
                }
            }
            // The labels share this column with the bands, so every label sits over its own
            // category whether or not the value axis is taking room on the left.
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Box(Modifier.fillMaxWidth().height(labelRoom + BAR_PLOT_HEIGHT)) {
                    Canvas(Modifier.align(Alignment.BottomStart).fillMaxWidth().height(BAR_PLOT_HEIGHT)) {
                        plot.ticks.forEach { tick ->
                            val y = size.height - axisFraction(plot, tick) * size.height
                            drawLine(
                                if (tick == 0.0) colors.secondaryText else colors.border,
                                Offset(0f, y), Offset(size.width, y), strokeWidth = 1.dp.toPx(),
                            )
                        }
                    }
                    Row(Modifier.fillMaxSize()) {
                        rows.forEach { row ->
                            Row(
                                Modifier.weight(1f).fillMaxHeight().padding(horizontal = 5.dp),
                                horizontalArrangement = Arrangement.spacedBy(if (direct) 16.dp else 4.dp, Alignment.CenterHorizontally),
                                verticalAlignment = Alignment.Bottom,
                            ) {
                                if (variant == BarVariant.Stacked) StackedColumn(row, slotWidth)
                                else model.series.forEach { entry ->
                                    GroupedColumn(row, row.segments.firstOrNull { it.seriesIndex == entry.index }, slotWidth, direct)
                                }
                            }
                        }
                    }
                }
                RowLabels(model.labels)
            }
        }
    }
}

/** The corners of one column: only the free end `roundedBarEnd` names is rounded. */
private fun columnShape(end: BarEnd?): Shape = when (end) {
    BarEnd.Top -> RoundedCornerShape(topStart = BAR_RADIUS, topEnd = BAR_RADIUS)
    BarEnd.Bottom -> RoundedCornerShape(bottomStart = BAR_RADIUS, bottomEnd = BAR_RADIUS)
    null -> RectangleShape
}

private val BAR_RADIUS = 3.dp

/** A grouped column: square where it meets the zero line, rounded on its free end. */
@Composable
private fun GroupedColumn(row: BarRow, segment: BarSegment?, slotWidth: Dp, direct: Boolean) {
    Column(Modifier.width(slotWidth), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Bottom) {
        if (segment == null) return@Column
        // The number is centred on the column but measured without its width, so a value wider
        // than its own bar sits beside it instead of breaking across lines.
        if (direct) Meta(segment.text, Modifier.wrapContentWidth(Alignment.CenterHorizontally, unbounded = true), bold = true, sizeSp = TICK_SIZE)
        Box(
            Modifier.fillMaxWidth()
                .padding(bottom = BAR_PLOT_HEIGHT * segment.start)
                .height(BAR_PLOT_HEIGHT * segment.size)
                .background(seriesColor(segment.seriesIndex), columnShape(roundedBarEnd(row, segment, BarVariant.Grouped))),
        )
    }
}

/** A stack: flat everywhere, rounded only on the free end of its outermost segment each side of zero. */
@Composable
private fun StackedColumn(row: BarRow, slotWidth: Dp) {
    val colors = LocalLittlePressColors.current
    Box(Modifier.width(slotWidth).fillMaxHeight()) {
        row.segments.forEachIndexed { index, segment ->
            Box(
                Modifier.align(Alignment.BottomStart).fillMaxWidth()
                    .padding(bottom = BAR_PLOT_HEIGHT * segment.start)
                    .height(BAR_PLOT_HEIGHT * segment.size)
                    .background(seriesColor(segment.seriesIndex), columnShape(roundedBarEnd(row, segment, BarVariant.Stacked))),
            ) {
                // A surface-coloured hairline keeps two adjacent segments apart without colour.
                if (index > 0) Box(Modifier.fillMaxWidth().height(1.dp).background(colors.surface))
            }
        }
    }
}

/**
 * Category labels: one equal column each, every label centred in its own so it stays over the bars
 * it names. A label too wide for its column wraps at a space, or between two CJK characters, onto a
 * second line; the rows stay top-aligned so the axis reads as one line. Nothing is ever truncated,
 * broken inside a word or rotated - a label that needs more than that turned the chart sideways.
 */
@Composable
private fun RowLabels(labels: List<String>) {
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        // The lines come from the shared model, not from Compose's own wrapping, so both
        // renderers break a label in the same place; the column measured here is the real
        // one this card gives, which is why a wide card keeps more labels on one line.
        val column = maxWidth.value / labels.size - LABEL_CELL_PADDING.value * 2
        Row(Modifier.fillMaxWidth()) {
            labels.forEach { label ->
                Column(
                    Modifier.weight(1f).padding(horizontal = LABEL_CELL_PADDING),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    (labelLines(label, column) ?: listOf(label)).forEach { line ->
                        Meta(line, sizeSp = TICK_SIZE)
                    }
                }
            }
        }
    }
}

/** Breathing room on each side of a label's own column. */
private val LABEL_CELL_PADDING = 2.dp

internal object SeriesLines : StaticComponentRenderer {
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val items = data(node, context, "items", "series")
        val base = chartModel(node, items)
        val model = base?.takeIf { it.labels.size >= 2 }?.let(::lineChartModel)
        if (model == null) {
            ChartFallback(node, modifier)
            return
        }
        val colors = LocalLittlePressColors.current
        val named = node.props.strings("seriesLabels").isNotEmpty()
        val unit = node.props.text("unit")
        val single = model.series.size == 1
        // Resolved before the canvas: a draw scope is not a composable scope.
        val tints = model.series.map { if (single) colors.accent else seriesColor(it.index) }
        val everyMarker = showsPointMarkers(model)
        Column(modifier.fillMaxWidth().semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Heading(node.props)
            if (showsLegend(model, named)) SeriesLegend(model, unit, stroke = true)
            // Three hairline rules, a 2dp stroke, enlarged endpoints.
            Canvas(
                Modifier.fillMaxWidth().height(144.dp)
                    .semantics { contentDescription = chartTableSpeech(model, unit, node.props.text("summary")) },
            ) {
                val inset = 10.dp.toPx()
                repeat(3) { line ->
                    val y = inset + line * (size.height - 2 * inset) / 2
                    drawLine(colors.border, Offset(inset, y), Offset(size.width - inset, y), strokeWidth = 1.dp.toPx())
                }
                val lastIndex = (model.labels.size - 1).coerceAtLeast(1)
                // A run of points breaks wherever a row has no number, so a gap reads as a gap.
                val runs = model.series.map { entry ->
                    val shape = mutableListOf<MutableList<Offset>>(mutableListOf())
                    entry.values.forEachIndexed { rowIndex, value ->
                        if (value == null) {
                            shape += mutableListOf<Offset>()
                            return@forEachIndexed
                        }
                        shape.last() += Offset(
                            inset + rowIndex.toFloat() / lastIndex * (size.width - 2 * inset),
                            size.height - inset - axisFraction(model, value) * (size.height - 2 * inset),
                        )
                    }
                    shape.filter { it.isNotEmpty() }
                }
                // Every underlay first: a later series must not rub out an earlier line.
                runs.flatten().forEach { run ->
                    run.zipWithNext().forEach { (start, end) ->
                        drawLine(colors.surface, start, end, strokeWidth = 6.dp.toPx(), cap = StrokeCap.Round)
                    }
                }
                model.series.forEachIndexed { position, entry ->
                    val tint = tints[position]
                    val pattern = if (single) null else SERIES_DASH[entry.index % SERIES_DASH.size]
                    runs[position].forEach { run ->
                        run.zipWithNext().forEach { (start, end) ->
                            drawLine(
                                tint, start, end, strokeWidth = 2.dp.toPx(), cap = StrokeCap.Round,
                                pathEffect = pattern?.let { PathEffect.dashPathEffect(it.map { step -> step.dp.toPx() }.toFloatArray()) },
                            )
                        }
                    }
                    val points = runs[position].flatten()
                    // A month of daily points would draw a chain of touching beads over the
                    // line, so past the readable spacing only the two ends keep a marker.
                    // Nothing leaves the line or the text alternative.
                    points.forEachIndexed { index, point ->
                        val last = index == points.lastIndex
                        if (!everyMarker && index != 0 && !last) return@forEachIndexed
                        val fill = if (single) (if (last) colors.accent else colors.secondaryText) else tint
                        drawCircle(colors.surface, if (last) 5.dp.toPx() else 3.75f.dp.toPx(), point)
                        drawCircle(fill, if (last) 4.dp.toPx() else 2.75f.dp.toPx(), point)
                    }
                }
            }
            // The end values repeat what the table already carries, so they stay visual only.
            Box(Modifier.fillMaxWidth().clearAndSetSemantics {}) { SeriesEndpoints(model, single) }
            Caption(node.props)
        }
    }
}

/**
 * First and last values, called out under the line. One series needs no attribution; more than
 * one must say which line the number belongs to.
 */
@Composable
internal fun SeriesEndpoints(model: SeriesChartModel, single: Boolean) {
    val colors = LocalLittlePressColors.current
    val shown = endpointSeries(model)
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        listOf(false, true).forEach { end ->
            Column(Modifier.weight(1f), horizontalAlignment = if (end) Alignment.End else Alignment.Start) {
                shown.forEach { entry ->
                    val at = if (end) entry.texts.lastIndex else 0
                    val value = entry.texts.getOrNull(at) ?: entry.values.getOrNull(at)?.let(::formatValue) ?: "—"
                    if (single) {
                        LpText(value, sizeSp = 16, weight = FontWeight.Bold)
                    } else {
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.Bottom) {
                            LpText(value, sizeSp = 16, weight = FontWeight.Bold, color = seriesColor(entry.index))
                            LpText(entry.label, sizeSp = META_SIZE, color = colors.secondaryText)
                        }
                    }
                }
                val label = if (end) model.labels.lastOrNull() else model.labels.firstOrNull()
                label?.let { LpText(it, sizeSp = META_SIZE, color = colors.secondaryText) }
            }
        }
    }
}

/* ----------------------------------------------------------- scatter chart */

/** Plot height of a scatter chart, matching the Web `.lp-series-chart-scatter` height. */
private val SCATTER_CHART_HEIGHT = 160.dp

/** Points and x ticks keep half a marker clear of each end of the rules (Web `inset: 0 6px`). */
private val SCATTER_CHART_INSET = 6.dp

/**
 * One scatter marker centred on [at]: its series' shape, filled with [tint] over a 1dp ring of
 * [ring] (the surface), so two overlapping points still read as two. [scale] shrinks the 12dp box
 * for a legend swatch.
 */
internal fun DrawScope.drawScatterMark(mark: ScatterMark, at: Offset, tint: Color, ring: Color?, scale: Float = 1f) {
    val unit = 1.dp.toPx() * scale
    if (mark == ScatterMark.Circle) {
        ring?.let { drawCircle(it, (SCATTER_CIRCLE_RADIUS + 1f) * unit, at) }
        drawCircle(tint, SCATTER_CIRCLE_RADIUS * unit, at)
        return
    }
    val path = Path().apply {
        scatterMarkOutline(mark).forEachIndexed { index, corner ->
            val x = at.x + corner.x * unit
            val y = at.y + corner.y * unit
            if (index == 0) moveTo(x, y) else lineTo(x, y)
        }
        close()
    }
    // A 2dp stroke centred on the edge, under the fill, leaves 1dp of it outside: Web's
    // `paint-order: stroke`.
    ring?.let { drawPath(path, it, style = Stroke(width = 2 * unit, join = StrokeJoin.Round)) }
    drawPath(path, tint)
}

/**
 * The scatter chart (S47): two value axes, the bar chart's hairline rules across the plot, and one
 * marker per row and series. One unnamed series draws accent circles with no legend; several
 * series each take a series colour and their own marker shape, so colour is never the only
 * difference. The Web twin is `renderScatterChart` in `charts.tsx`.
 */
internal object ScatterChart : StaticComponentRenderer {
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val items = data(node, context, "items", "series")
        val model = readScatterChart(
            items,
            node.props.text("labelField"),
            node.props.strings("seriesFields"),
            node.props.strings("seriesLabels"),
        )
        if (model == null) {
            ChartFallback(node, modifier)
            return
        }
        val colors = LocalLittlePressColors.current
        val density = LocalDensity.current
        val named = node.props.strings("seriesLabels").isNotEmpty()
        val legend = model.series.size > 1 || named
        val single = model.series.size == 1 && !named
        val unit = node.props.text("unit")
        val xName = node.props.text("xAxisLabel")?.takeIf { it.isNotEmpty() }
        val tableName = xName ?: node.props.text("labelField")?.takeIf { it.isNotEmpty() } ?: "label"
        // Resolved before the canvas: a draw scope is not a composable scope.
        val tints = model.series.map { if (single) colors.accent else seriesColor(it.index) }
        val tickHalf = with(density) { (TICK_SIZE * 1.34f).sp.toDp() / 2 }
        // The title already names the card; an author's own label, or a card with no title,
        // names it here instead.
        val explicit = (node.props["accessibility"] as? JsonObject)?.text("label")?.takeIf { it.isNotEmpty() }
        val name = scatterChartLabel(node.props).takeIf { explicit != null || headingText(node.props) == null }

        Column(
            modifier.fillMaxWidth().semantics(mergeDescendants = true) { name?.let { contentDescription = it } },
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Heading(node.props)
            if (legend) SeriesLegend(model.series, unit, stroke = false, marks = true)
            Column(
                // The drawing is replaced by the table, the way the Web renderer hides the plot
                // and offers a visually hidden table instead.
                Modifier.fillMaxWidth().clearAndSetSemantics {
                    contentDescription = scatterTableSpeech(model, tableName, unit, node.props.text("summary"))
                },
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                // Without a legend the unit names the y axis; with one it rides on the names.
                if (!legend) unit?.let { LpText(it, Modifier.fillMaxWidth().wrapContentWidth(Alignment.End), sizeSp = TICK_SIZE, color = colors.secondaryText) }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Box(Modifier.height(SCATTER_CHART_HEIGHT)) {
                        model.y.ticks.forEach { tick ->
                            LpText(
                                formatValue(tick),
                                Modifier.align(Alignment.BottomEnd).offset(y = tickHalf - SCATTER_CHART_HEIGHT * (scatterAxisPercent(model.y, tick) / 100f)),
                                sizeSp = TICK_SIZE, color = colors.secondaryText,
                            )
                        }
                    }
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Canvas(Modifier.fillMaxWidth().height(SCATTER_CHART_HEIGHT)) {
                            model.y.ticks.forEach { tick ->
                                val y = size.height - scatterAxisPercent(model.y, tick) / 100f * size.height
                                drawLine(
                                    if (tick == 0.0) colors.secondaryText else colors.border,
                                    Offset(0f, y), Offset(size.width, y), strokeWidth = 1.dp.toPx(),
                                )
                            }
                            val inset = SCATTER_CHART_INSET.toPx()
                            model.points.forEach { point ->
                                val at = Offset(
                                    inset + point.left / 100f * (size.width - 2 * inset),
                                    size.height - point.bottom / 100f * size.height,
                                )
                                drawScatterMark(scatterMark(point.seriesIndex), at, tints[point.seriesIndex], colors.surface)
                            }
                        }
                        ScatterXTicks(model.x)
                        xName?.let { LpText(it, Modifier.fillMaxWidth().wrapContentWidth(Alignment.End), sizeSp = TICK_SIZE, color = colors.secondaryText) }
                    }
                }
            }
            Caption(node.props)
        }
    }
}

/**
 * The labelled x ticks under the plot, each at its own value and aligned as [scatterXTicks] says:
 * the first starts there and the last ends there, so neither hangs past the plot, and the rest
 * (or a lone tick) are centred (Web `.lp-scatter-x-ticks`).
 */
@Composable
private fun ScatterXTicks(axis: ValueAxis) {
    val colors = LocalLittlePressColors.current
    val ticks = scatterXTicks(axis)
    Layout(
        content = { ticks.forEach { LpText(it.label, sizeSp = TICK_SIZE, color = colors.secondaryText) } },
        modifier = Modifier.fillMaxWidth().padding(horizontal = SCATTER_CHART_INSET),
    ) { measurables, constraints ->
        val placeables = measurables.map { it.measure(Constraints()) }
        val width = constraints.maxWidth
        layout(width, placeables.maxOfOrNull { it.height } ?: 0) {
            placeables.forEachIndexed { index, placeable ->
                val at = scatterAxisPercent(axis, ticks[index].value) / 100f * width
                val x = when (ticks[index].align) {
                    ScatterTickAlign.Start -> at
                    ScatterTickAlign.End -> at - placeable.width
                    ScatterTickAlign.Center -> at - placeable.width / 2f
                }
                placeable.place(x.roundToInt(), 0)
            }
        }
    }
}
