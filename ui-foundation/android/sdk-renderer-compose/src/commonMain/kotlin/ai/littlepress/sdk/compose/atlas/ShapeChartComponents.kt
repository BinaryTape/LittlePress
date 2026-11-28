package ai.littlepress.sdk.compose.atlas

import ai.littlepress.sdk.compose.LocalLittlePressColors
import ai.littlepress.sdk.compose.a2ui.*
import ai.littlepress.sdk.compose.foundation.LpText
import ai.littlepress.sdk.runtime.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt

/*
 * The area, share, ring, radar and scatter charts (S44, S45, S46, S16 and S17's scatter form).
 *
 * They reuse the bar and line charts' parts instead of a second chart language: the area is the
 * line chart's canvas with the space beneath each line filled, the ring is the bar chart's 8dp
 * track bent into a circle, and every one of them names its own values in text beside the
 * drawing rather than computing a share or a total. Geometry lives in `SeriesChartModel.kt`, shared with the tests
 * and kept in step with the Web renderer's `seriesCharts.ts`; nothing here holds a number of its
 * own that the model could hold instead.
 */

/** The line plot's height and inset, the way `SeriesLines` draws its own canvas. */
private val LINE_PLOT_HEIGHT = 144.dp
private val PLOT_INSET = 10.dp

/** Stroke weights: the 2dp chart line, and the surface-coloured seam under a stacked edge. */
private val LINE_STROKE = 2.dp
private val SEAM_STROKE = 4.dp

/** Fill opacity of an area band. An overlay stays lighter so two bands can be read through. */
private const val AREA_OVERLAY_ALPHA = 0.2f
private const val AREA_STACKED_ALPHA = 0.28f

/** The ring's drawn size and the track weight, matching the Web `min(100%, 148px)` and 8px groove. */
private val RING_SIZE = 148.dp
private val RING_STROKE = 8.dp

/** Card width at which the ring and its list sit side by side (Web `@container (min-width: 380px)`). */
private val RING_SIDE_BY_SIDE = 380.dp

/** The list beside a ring stays a readable column instead of stretching a wide card. */
private val LIST_MAX_WIDTH = 320.dp

/** Hairline weight, and the opacity a fifth or sixth ordered shape is drawn at. */
private val HAIRLINE = 1.dp
private const val DIM_ALPHA = 0.55f

/** Fill opacity of a radar face; the second series is lighter so two faces stay separable. */
private const val RADAR_FILL_ALPHA = 0.26f
private const val RADAR_SECOND_FILL_ALPHA = 0.12f

/** The scatter plot box: the Web's 176px minimum height, with the same trailing room. */
private val SCATTER_HEIGHT = 176.dp
private val SCATTER_TRAILING = 16.dp

/** The scatter plot in percentages: the markers are placed over the box, not drawn inside it. */
private val SCATTER_PLOT = PlotRect(6f, 6f, 88f, 88f)

/** The 100-unit box every ring, slice and radar face is laid out in before it is scaled. */
private const val SHAPE_BOX = 100f

/* ------------------------------------------------------------------ areas */

/**
 * The area chart (S44): the line chart with the space beneath each line filled.
 *
 * A flat low-opacity fill of the same ordered colour — no gradient, no shadow — closed on the
 * baseline, so the shape sits flat the way a bar does. Every edge carries a surface-coloured seam,
 * so two stacked bands never meet colour to colour. The Web draws no point markers here, and
 * neither does this: the shape and the first and last values are what an area is read for.
 */
internal object Areas : StaticComponentRenderer {
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val items = data(node, context, "items", "series")
        val variant = if (node.props.text("variant") == "stacked") AreaVariant.Stacked else AreaVariant.Overlay
        val model = chartModel(node, items)?.takeIf { it.labels.size >= 2 }?.let { areaChartModel(it, variant) }
        if (model == null) {
            ChartFallback(node, modifier)
            return
        }
        val colors = LocalLittlePressColors.current
        val named = node.props.strings("seriesLabels").isNotEmpty()
        val unit = node.props.text("unit")
        val single = model.series.size == 1
        // Resolved before the canvas: a draw scope is not a composable scope.
        val tints = model.series.map { seriesColor(it.index) }
        val fillAlpha = if (variant == AreaVariant.Stacked) AREA_STACKED_ALPHA else AREA_OVERLAY_ALPHA

        Column(modifier.fillMaxWidth().semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Heading(node.props)
            if (showsLegend(model, named)) SeriesLegend(model, unit, stroke = true)
            Canvas(
                Modifier.fillMaxWidth().height(LINE_PLOT_HEIGHT)
                    .semantics { contentDescription = chartTableSpeech(model, unit, node.props.text("summary")) },
            ) {
                val inset = PLOT_INSET.toPx()
                repeat(3) { line ->
                    val y = inset + line * (size.height - 2 * inset) / 2
                    drawLine(colors.border, Offset(inset, y), Offset(size.width - inset, y), strokeWidth = HAIRLINE.toPx())
                }
                val plot = PlotRect(inset, inset, size.width - 2 * inset, size.height - 2 * inset)
                val bands = areaBands(model, variant, plot)
                // Fills first, then every seam, then every edge: a later band must not rub out the
                // stroke of an earlier one, which is the order the Web renderer paints in too.
                bands.forEach { band ->
                    band.runs.forEach { run -> drawPath(areaShape(run), tints[band.seriesIndex], alpha = fillAlpha) }
                }
                bands.forEach { band ->
                    band.runs.forEach { run -> drawEdge(run.top, colors.surface, SEAM_STROKE.toPx(), null) }
                }
                bands.forEach { band ->
                    val pattern = SERIES_DASH[band.seriesIndex % SERIES_DASH.size]
                        ?.let { PathEffect.dashPathEffect(it.map { step -> step.dp.toPx() }.toFloatArray()) }
                    band.runs.forEach { run -> drawEdge(run.top, tints[band.seriesIndex], LINE_STROKE.toPx(), pattern) }
                }
            }
            // The end values repeat what the table already carries, so they stay visual only.
            Box(Modifier.fillMaxWidth().clearAndSetSemantics {}) { SeriesEndpoints(model, single) }
            Caption(node.props)
        }
    }
}

/** The filled shape of one run: its top edge, then its floor read back the other way. */
private fun areaShape(run: AreaRun): Path {
    val path = Path()
    run.top.forEachIndexed { index, point -> if (index == 0) path.moveTo(point.x, point.y) else path.lineTo(point.x, point.y) }
    run.floor.reversed().forEach { point -> path.lineTo(point.x, point.y) }
    path.close()
    return path
}

private fun DrawScope.drawEdge(points: List<PlotPoint>, color: Color, width: Float, pattern: PathEffect?) {
    val path = Path()
    points.forEachIndexed { index, point -> if (index == 0) path.moveTo(point.x, point.y) else path.lineTo(point.x, point.y) }
    drawPath(path, color, style = Stroke(width = width, cap = StrokeCap.Round, pathEffect = pattern))
}

/* ------------------------------------------------------- shares and rings */

/**
 * The share chart (S45): a pie or a donut, with every slice named and valued in the list beside it.
 *
 * The renderer never writes a percentage or a total, because neither is a value the author bound;
 * the geometry is the only place a share appears. A donut's hole stays empty for the same reason.
 */
internal object Shares : StaticComponentRenderer {
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val items = data(node, context, "items", "series")
        val model = chartModel(node, items)
        val donut = node.props.text("variant") == "donut"
        val slices = model?.let { pieSlices(it, donut, SHAPE_BOX) }.orEmpty()
        if (model == null || slices.isEmpty()) {
            ChartFallback(node, modifier)
            return
        }
        val colors = LocalLittlePressColors.current
        val unit = node.props.text("unit")
        val tones = slices.map { orderedTone(it.index) }
        val tints = tones.map { seriesColor(it.series - 1) }

        RingBody(
            node = node,
            modifier = modifier,
            speech = chartTableSpeech(model, unit, node.props.text("summary")),
            unit = unit,
            entries = slices.mapIndexed { index, slice ->
                RingEntry(slice.label, slice.text, tints[index], tones[index].dim)
            },
            plot = { plotModifier ->
                Canvas(plotModifier) {
                    val scale = size.minDimension / SHAPE_BOX
                    val centre = Offset(size.width / 2, size.height / 2)
                    slices.forEachIndexed { index, slice ->
                        val shape = wedge(slice, centre, scale)
                        drawPath(shape, tints[index], alpha = if (tones[index].dim) DIM_ALPHA else 1f)
                        // Slices touch, so each one carries a surface-coloured hairline of its own.
                        drawPath(shape, colors.surface, style = Stroke(width = 1.5.dp.toPx()))
                    }
                }
            },
        )
    }
}

/** The wedge of one slice, with the hole already cut for a donut. */
private fun wedge(slice: PieSlice, centre: Offset, scale: Float): Path {
    val path = Path()
    val outer = slice.outerRadius * scale
    // A Canvas arc measures from three o'clock; the model measures from twelve, like the Web.
    val start = slice.startAngle - 90f
    val outerBox = Rect(centre.x - outer, centre.y - outer, centre.x + outer, centre.y + outer)
    if (slice.innerRadius <= 0f) {
        path.moveTo(centre.x, centre.y)
        path.arcTo(outerBox, start, slice.sweepAngle, false)
    } else {
        val inner = slice.innerRadius * scale
        val innerBox = Rect(centre.x - inner, centre.y - inner, centre.x + inner, centre.y + inner)
        path.arcTo(outerBox, start, slice.sweepAngle, true)
        // The inner edge runs back the other way, so it is drawn from the end angle.
        path.arcTo(innerBox, start + slice.sweepAngle, -slice.sweepAngle, false)
    }
    path.close()
    return path
}

/**
 * The radial progress chart (S46): one to four concentric tracks, read against the largest value.
 *
 * The groove is the bar chart's 8dp track bent into a circle — same weight, same muted
 * surface, square ends — and the proportion is the renderer's reading of the bound numbers, never a
 * share the card prints. One set of tracks carries one unit, which rides on the list header.
 */
internal object Rings : StaticComponentRenderer {
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val items = data(node, context, "items", "series")
        val model = chartModel(node, items)
        val tracks = model?.let { radialTracks(it) }.orEmpty()
        if (model == null || tracks.isEmpty()) {
            ChartFallback(node, modifier)
            return
        }
        val colors = LocalLittlePressColors.current
        val unit = node.props.text("unit")
        val tints = tracks.map { seriesColor(orderedTone(it.index).series - 1) }

        RingBody(
            node = node,
            modifier = modifier,
            speech = chartTableSpeech(model, unit, node.props.text("summary")),
            unit = unit,
            entries = tracks.mapIndexed { index, track -> RingEntry(track.label, track.text, tints[index], dim = false) },
            plot = { plotModifier ->
                Canvas(plotModifier) {
                    val scale = size.minDimension / SHAPE_BOX
                    val stroke = RING_STROKE.toPx()
                    tracks.forEach { track ->
                        drawCircle(colors.mutedSurface, track.radius * scale, center, style = Stroke(stroke))
                    }
                    tracks.forEachIndexed { index, track ->
                        val radius = track.radius * scale
                        drawArc(
                            color = tints[index],
                            startAngle = -90f,
                            sweepAngle = track.sweep,
                            useCenter = false,
                            topLeft = Offset(center.x - radius, center.y - radius),
                            size = Size(radius * 2, radius * 2),
                            // A rounded cap would read as more value than the number carries.
                            style = Stroke(width = stroke, cap = StrokeCap.Butt),
                        )
                    }
                }
            },
        )
    }
}

/** One line of the list beside a ring: a colour chip, the name, and the bound value. */
private data class RingEntry(val label: String, val value: String, val tint: Color, val dim: Boolean)

/**
 * The shared body of the two circular charts: the drawing, and a list that names and values every
 * shape in it. The list is what carries the meaning, so the drawing is replaced by the data table
 * for assistive technology rather than read twice.
 */
@Composable
private fun RingBody(
    node: StaticNode,
    modifier: Modifier,
    speech: String,
    unit: String?,
    entries: List<RingEntry>,
    plot: @Composable (Modifier) -> Unit,
) {
    Column(modifier.fillMaxWidth().semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Heading(node.props)
        BoxWithConstraints(Modifier.fillMaxWidth().clearAndSetSemantics { contentDescription = speech }) {
            val ring = minOf(maxWidth, RING_SIZE)
            // The list stays a readable column and keeps its leading edge: on a wide card a value
            // must not drift a card-width away from the name it belongs to. `widthIn` has to come
            // before `fillMaxWidth`, or the exact width the row already handed down wins.
            val list = Modifier.widthIn(max = LIST_MAX_WIDTH).fillMaxWidth()
            if (maxWidth >= RING_SIDE_BY_SIDE) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(16.dp), verticalAlignment = Alignment.CenterVertically) {
                    plot(Modifier.size(RING_SIZE))
                    Box(Modifier.weight(1f)) { RingList(unit, entries, list) }
                }
            } else {
                Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    plot(Modifier.align(Alignment.CenterHorizontally).size(ring))
                    RingList(unit, entries, list)
                }
            }
        }
        Caption(node.props)
    }
}

@Composable
private fun RingList(unit: String?, entries: List<RingEntry>, modifier: Modifier) {
    val colors = LocalLittlePressColors.current
    Column(modifier, verticalArrangement = Arrangement.spacedBy(5.dp)) {
        // The unit heads the list, so it never gets glued onto one of the numbers under it.
        if (!unit.isNullOrEmpty()) {
            LpText(
                unit, Modifier.fillMaxWidth().wrapContentWidth(Alignment.End),
                sizeSp = META_SIZE, weight = FontWeight.Medium, color = colors.secondaryText,
            )
        }
        entries.forEach { entry ->
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(7.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(8.dp).background(entry.tint.copy(alpha = if (entry.dim) DIM_ALPHA else 1f)))
                LpText(entry.label, Modifier.weight(1f), sizeSp = META_SIZE, weight = FontWeight.Medium, color = colors.secondaryText)
                LpText(entry.value, sizeSp = META_SIZE, weight = FontWeight.Medium)
            }
        }
    }
}

/* ------------------------------------------------------------------ radar */

/**
 * The radar chart (S16) in its record-plus-field-name form: every axis is a row, every series a
 * named field. A second series is told apart by its dash pattern and a lighter fill, not by colour.
 *
 * Every axis is named outside its own vertex, placed by `radarLayout` so the name is never
 * rotated, never cut and never broken inside a word; a hairline grid of two rings and one spoke
 * per axis stands behind the faces, and the list under the drawing gives every axis its score the
 * way the share and ring charts name every slice and track.
 */
internal object Radar : StaticComponentRenderer {
    @OptIn(ExperimentalLayoutApi::class)
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val items = data(node, context, "items", "series")
        val model = chartModel(node, items)?.takeIf { it.labels.size >= 3 }
        if (model == null) {
            ChartFallback(node, modifier)
            return
        }
        val colors = LocalLittlePressColors.current
        val density = LocalDensity.current
        val named = node.props.strings("seriesLabels").isNotEmpty()
        val unit = node.props.text("unit")
        val tints = model.series.map { seriesColor(it.index) }
        val legend = showsLegend(model, named)
        val layout = radarLayout(model.labels)
        val grid = radarGrid(model.labels.size, layout.radius, layout.centre)

        Column(modifier.fillMaxWidth().semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Heading(node.props)
            if (legend) SeriesLegend(model, unit, stroke = true)
            Column(
                Modifier.fillMaxWidth().clearAndSetSemantics {
                    contentDescription = chartTableSpeech(model, unit, node.props.text("summary"))
                },
                verticalArrangement = Arrangement.spacedBy(8.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                // One drawn size at every card width, the way the share and ring charts keep
                // theirs: the box is a dp per model unit, so the names render at the size the
                // placement model measured them at instead of growing with the card.
                Box(Modifier.width(layout.width.dp).height(layout.height.dp)) {
                    Canvas(Modifier.fillMaxSize()) {
                        val hairline = HAIRLINE.toPx()
                        grid.rings.forEach { ring -> drawPath(polygon(ring), colors.border, style = Stroke(width = hairline)) }
                        grid.spokes.forEach { spoke ->
                            drawLine(
                                colors.border,
                                Offset(layout.centre.x.dp.toPx(), layout.centre.y.dp.toPx()),
                                Offset(spoke.x.dp.toPx(), spoke.y.dp.toPx()),
                                strokeWidth = hairline,
                            )
                        }
                        // Later faces are drawn first so the lead series is never covered.
                        model.series.reversed().forEach { entry ->
                            val face = polygon(radarPoints(entry.values, layout.radius, layout.centre))
                            val tint = tints[entry.index]
                            drawPath(
                                face, tint,
                                alpha = if (entry.index == 1) RADAR_SECOND_FILL_ALPHA else RADAR_FILL_ALPHA,
                            )
                            val pattern = SERIES_DASH[entry.index % SERIES_DASH.size]
                                ?.let { PathEffect.dashPathEffect(it.map { step -> step.dp.toPx() }.toFloatArray()) }
                            drawPath(face, tint, style = Stroke(width = LINE_STROKE.toPx(), pathEffect = pattern))
                        }
                    }
                    layout.labels.forEach { label ->
                        // `.lp-chart-legend` is the meta size in muted ink, but not the uppercase
                        // `.lp-meta` role, so an axis name keeps the case the author wrote it in.
                        LpText(
                            label.lines.joinToString("\n"),
                            Modifier.radarName(label, density),
                            sizeSp = META_SIZE,
                            weight = FontWeight.Medium,
                            color = colors.secondaryText,
                        )
                    }
                }
                // All or nothing: when one name could not be placed beside its vertex, every name
                // falls back to this row, clockwise from twelve.
                if (layout.row) {
                    FlowRow(
                        Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.CenterHorizontally),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        model.labels.forEach { label ->
                            LpText(label, sizeSp = META_SIZE, weight = FontWeight.Medium, color = colors.secondaryText)
                        }
                    }
                }
                RadarValues(model, if (legend) null else unit, Modifier.widthIn(max = LIST_MAX_WIDTH).fillMaxWidth())
            }
            Caption(node.props)
        }
    }
}

/** A closed path through the points the radar model placed, in dp. */
private fun DrawScope.polygon(points: List<PlotPoint>): Path {
    val path = Path()
    points.forEachIndexed { index, point ->
        val x = point.x.dp.toPx()
        val y = point.y.dp.toPx()
        if (index == 0) path.moveTo(x, y) else path.lineTo(x, y)
    }
    path.close()
    return path
}

/**
 * Places an axis name outside its vertex without taking any room in the drawing. The side comes
 * from `radarLayout`, which already proved the name fits there; the name is measured whole, so it
 * is never cut to make it fit.
 */
private fun Modifier.radarName(label: RadarAxisLabel, density: Density): Modifier =
    layout { measurable, _ ->
        val placeable = measurable.measure(Constraints())
        layout(0, 0) {
            val anchor = with(density) { label.x.dp.toPx() }
            val x = when (label.anchor) {
                RadarAnchor.Start -> anchor
                RadarAnchor.Middle -> anchor - placeable.width / 2f
                RadarAnchor.End -> anchor - placeable.width
            }
            placeable.place(x.roundToInt(), with(density) { label.top.dp.toPx() }.roundToInt())
        }
    }

/**
 * Every axis named with its own score, the way the share and ring charts name every slice and
 * track.
 *
 * A radar's numbers are its vertices, and a vertex carries no number a reader can read off the
 * drawing: six axes across two series is twelve values that used to live only in the spoken data
 * table. The column heads repeat the series names in the legend's order, because two bare columns
 * of numbers cannot say which vendor they belong to, and the numbers stay in ink — the series
 * colours are drawn to clear a 3:1 shape contrast, not the 4.5:1 that text needs.
 */
@Composable
private fun RadarValues(model: SeriesChartModel, unit: String?, modifier: Modifier) {
    val colors = LocalLittlePressColors.current
    val table = chartTable(model, null)
    // The column is as wide as the widest thing in it, so a series name is never broken.
    val column = radarValueColumn(model).dp
    Column(modifier, verticalArrangement = Arrangement.spacedBy(5.dp)) {
        // The unit heads the list, so it never gets glued onto one of the numbers under it.
        if (!unit.isNullOrEmpty()) {
            LpText(
                unit, Modifier.fillMaxWidth().wrapContentWidth(Alignment.End),
                sizeSp = META_SIZE, weight = FontWeight.Medium, color = colors.secondaryText,
            )
        }
        if (model.series.size > 1) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Spacer(Modifier.weight(1f))
                model.series.forEach { entry ->
                    LpText(
                        entry.label, Modifier.width(column).wrapContentWidth(Alignment.End),
                        sizeSp = META_SIZE, weight = FontWeight.Medium, color = colors.secondaryText,
                    )
                }
            }
        }
        table.rows.forEach { (label, cells) ->
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                LpText(label, Modifier.weight(1f), sizeSp = META_SIZE, weight = FontWeight.Medium, color = colors.secondaryText)
                cells.forEach { cell ->
                    LpText(
                        cell, Modifier.width(column).wrapContentWidth(Alignment.End),
                        sizeSp = META_SIZE, weight = FontWeight.Medium,
                    )
                }
            }
        }
    }
}

/* ---------------------------------------------------------------- scatter */

/**
 * The scatter form of the quadrant map (S17): the same plot, sized from the two named fields with
 * an optional third read as the marker weight.
 *
 * The two axes measure two different things, so one `unit` cannot name both: the axis names are the
 * series names and nothing else. Up to eight points are named on the plot itself, and the data
 * table names every point either way — nothing hides behind a hover a touch screen cannot produce.
 */
internal object Scatter : StaticComponentRenderer {
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val items = data(node, context, "items", "series")
        val model = chartModel(node, items)
        val points = model?.let { scatterPoints(it, SCATTER_PLOT) }.orEmpty()
        if (model == null || points.isEmpty()) {
            ChartFallback(node, modifier)
            return
        }
        val colors = LocalLittlePressColors.current
        val density = LocalDensity.current
        val quadrant = node.props.text("variant") == "quadrant"
        val unit = node.props.text("unit")
        val tint = seriesColor(0)
        // Past the limit the plot stops naming points at all; under it, a name is drawn only where
        // it fits, and the data table names every point either way.
        val names = if (points.size <= SCATTER_LABEL_LIMIT) scatterLabels(points) else emptyList()
        val across = model.series.getOrNull(0)?.label ?: "X axis"
        val up = model.series.getOrNull(1)?.label ?: "Y axis"

        Column(modifier.fillMaxWidth().semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Heading(node.props)
            Column(
                Modifier.fillMaxWidth().clearAndSetSemantics {
                    contentDescription = chartTableSpeech(model, unit, node.props.text("summary"))
                },
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                // The Web turns this name on its side in a gutter beside the plot. Neither native
                // toolkit can lay out rotated text without clipping a long name, and this module
                // never rotates text, so the name takes a line of its own above the plot instead.
                LpText(up, sizeSp = META_SIZE, weight = FontWeight.Medium, color = colors.secondaryText)
                Box(Modifier.fillMaxWidth().padding(end = SCATTER_TRAILING).height(SCATTER_HEIGHT)) {
                    Canvas(Modifier.fillMaxSize()) {
                        val hairline = HAIRLINE.toPx()
                        drawLine(colors.secondaryText, Offset(0f, 0f), Offset(0f, size.height), strokeWidth = hairline)
                        drawLine(colors.secondaryText, Offset(0f, size.height), Offset(size.width, size.height), strokeWidth = hairline)
                        // The quadrant tint belongs to variant="quadrant"; a scatter is a bare plot.
                        if (quadrant) {
                            drawLine(colors.border, Offset(size.width / 2, 0f), Offset(size.width / 2, size.height), strokeWidth = hairline)
                            drawLine(colors.border, Offset(0f, size.height / 2), Offset(size.width, size.height / 2), strokeWidth = hairline)
                        }
                    }
                    BoxWithConstraints(Modifier.fillMaxSize()) {
                        val width = maxWidth
                        val height = maxHeight
                        points.forEach { point ->
                            val radius = point.radius.dp
                            Box(
                                Modifier
                                    .offset(
                                        width * (point.x / 100f) - radius - HAIRLINE,
                                        height * (point.y / 100f) - radius - HAIRLINE,
                                    )
                                    // A surface-coloured hairline around the marker keeps two
                                    // overlapping points reading as two.
                                    .size(radius * 2 + HAIRLINE * 2)
                                    .background(colors.surface, CircleShape)
                                    .padding(HAIRLINE)
                                    .background(tint, CircleShape),
                            )
                        }
                        names.forEach { name ->
                            val point = points.first { it.index == name.index }
                            Meta(
                                name.label,
                                Modifier.scatterName(
                                    centreX = with(density) { (width * (point.x / 100f)).toPx() },
                                    centreY = with(density) { (height * (point.y / 100f)).toPx() },
                                    gap = with(density) { name.gap.dp.toPx() },
                                    name = name,
                                ),
                                sizeSp = TICK_SIZE,
                            )
                        }
                    }
                }
                LpText(
                    across, Modifier.fillMaxWidth().wrapContentWidth(Alignment.End),
                    sizeSp = META_SIZE, weight = FontWeight.Medium, color = colors.secondaryText,
                )
            }
            Caption(node.props)
        }
    }
}

/**
 * Places a point's name beside its marker without taking any room in the plot. The side comes from
 * `scatterLabels`, which already proved the name fits there; the name is measured whole, so it is
 * never cut to make it fit.
 */
private fun Modifier.scatterName(centreX: Float, centreY: Float, gap: Float, name: ScatterLabel): Modifier =
    layout { measurable, _ ->
        val placeable = measurable.measure(Constraints())
        layout(0, 0) {
            val x = when (name.align) {
                ScatterAlign.Center -> centreX - placeable.width / 2f
                ScatterAlign.Start -> centreX
                ScatterAlign.End -> centreX - placeable.width
            }
            val y = if (name.below) centreY + gap else centreY - gap - placeable.height
            placeable.place(x.roundToInt(), y.roundToInt())
        }
    }
