package ai.littlepress.sdk.compose.atlas

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.round
import kotlin.math.sin
import kotlinx.serialization.json.*

/**
 * Geometry and text for the bar and line charts (S42, S43) and for the area, share, ring, radar
 * and scatter charts (S44, S45, S46, S16, S17).
 *
 * This is the Kotlin twin of the Web renderer's `seriesCharts.ts`: the renderer only ever
 * receives records plus the field names to read, and it never reshapes, pads or truncates the
 * data. Everything that can be decided without a Composable lives here so it stays testable and
 * so the chart Composables keep no numbers of their own. Colour is chosen by series index, so this
 * file returns indices, never colours.
 */

/** How many series one chart may draw; the compiler rejects more upstream. */
internal const val MAX_SERIES = 4

/** Dash patterns per series index, so a line is identifiable without colour. In dp, on/off. */
internal val SERIES_DASH: List<FloatArray?> = listOf(
    null,
    floatArrayOf(7f, 4f),
    floatArrayOf(2f, 4f),
    floatArrayOf(10f, 4f, 2f, 4f),
)

internal data class ChartSeries(
    /** Record field this series reads. */
    val field: String,
    /** Legend text: the author's label when given, otherwise the field name. */
    val label: String,
    /** 0-based; picks the colour and the dash pattern. */
    val index: Int,
    /** One entry per row, in row order. `null` means the row had no number. */
    val values: List<Double?>,
    /** The bound values with every digit as written, grouped for display ([displayNumber]). */
    val texts: List<String?>,
)

internal data class SeriesChartModel(
    val labels: List<String>,
    val series: List<ChartSeries>,
    /** Lower end of the drawn value axis (never above zero for bars). */
    val min: Double,
    /** Upper end of the drawn value axis. */
    val max: Double,
    val ticks: List<Double>,
)

internal data class ValueAxis(val min: Double, val max: Double, val ticks: List<Double>)

private fun JsonObject.finite(field: String): Double? =
    (this[field] as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull?.takeIf { it.isFinite() }

private fun JsonObject.raw(field: String): String? =
    (this[field] as? JsonPrimitive)?.takeIf { !it.isString }?.takeIf { it.doubleOrNull?.isFinite() == true }?.content

internal fun JsonObject.strings(key: String): List<String> =
    (this[key] as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }
        .filter { it.isNotEmpty() }

/**
 * Prints a bound number as plain digits, no unit, padding, rounding or grouping, exactly as
 * ECMAScript's Number::toString does, so every renderer prints the same text: the shortest digits
 * that read back as the same double ("5e-324", not the JVM's "4.9E-324"; "0.30000000000000004"),
 * written out in full from 1e-6 up to below 1e21 ("1700000000000000000", "0.000001") and in
 * exponent form outside it ("1e-7", "1e+21"). -0 prints "0".
 */
internal fun plainNumber(value: Double): String {
    if (value.isNaN()) return "NaN"
    if (value.isInfinite()) return if (value < 0) "-Infinity" else "Infinity"
    if (value == 0.0) return "0"
    if (value == value.toLong().toDouble() && abs(value) < 1e15) return value.toLong().toString()
    val (digits, point) = shortestDigits(abs(value))
    // As in ECMAScript: the value is 0.<digits> x 10^point.
    val body = when {
        point in digits.length..21 -> digits + "0".repeat(point - digits.length)
        point in 1..21 -> digits.substring(0, point) + "." + digits.substring(point)
        point in -5..0 -> "0." + "0".repeat(-point) + digits
        else -> {
            val exponent = point - 1
            val mantissa = if (digits.length == 1) digits else digits[0] + "." + digits.substring(1)
            mantissa + "e" + (if (exponent < 0) "-" else "+") + abs(exponent)
        }
    }
    return if (value < 0) "-$body" else body
}

/**
 * The digits ECMAScript's Number::toString prints for [value] (positive and finite), and where the
 * point goes: [value] is 0.<digits> x 10^point. They are the fewest digits that read back as
 * [value]; of the (at most two) candidates with that many digits, the one closest to its exact
 * value, ties to even. Worked out from the exact value in common code, never from the platform's
 * `toString()`: before JDK 19 (JDK-4511638) that is not always shortest or closest, so a JVM
 * printed 2035934177315848400 as "2035934177315848500", and Android may still.
 */
private fun shortestDigits(value: Double): Pair<String, Int> {
    val (exact, point) = exactDigits(value)
    for (count in 1 until exact.length) {
        val down = exact.substring(0, count)
        val (up, upPoint) = incrementDigits(down, point)
        val downFits = readsBack(down, point, value)
        val upFits = readsBack(up, upPoint, value)
        if (!downFits && !upFits) continue
        val chosenUp = when {
            !downFits -> true
            !upFits -> false
            else -> {
                // Both read back: the closer to the exact value, ties to an even last digit.
                val rest = exact.substring(count)
                val half = "5".padEnd(rest.length, '0')
                if (rest != half) rest > half else (down.last() - '0') % 2 == 1
            }
        }
        return if (chosenUp) up.trimEnd('0').ifEmpty { "0" } to upPoint else down.trimEnd('0').ifEmpty { "0" } to point
    }
    return exact to point
}

private fun readsBack(digits: String, point: Int, value: Double): Boolean = "0.${digits}e$point".toDouble() == value

/** [digits] plus one in its last place; one more place before the point when it carries. */
private fun incrementDigits(digits: String, point: Int): Pair<String, Int> {
    val chars = digits.toCharArray()
    var at = chars.lastIndex
    while (at >= 0 && chars[at] == '9') { chars[at] = '0'; at -= 1 }
    if (at < 0) return "1" to point + 1
    chars[at] = chars[at] + 1
    return chars.concatToString() to point
}

private const val LIMB = 1_000_000_000L

/**
 * Every decimal digit of [value] (positive and finite), without leading or trailing zeros, and
 * where the point goes: [value] is 0.<digits> x 10^point. A double is m x 2^e, so it is m x 2^e
 * when e >= 0 and m x 5^-e x 10^e otherwise; the product is built in base-1e9 limbs.
 */
private fun exactDigits(value: Double): Pair<String, Int> {
    val bits = value.toRawBits()
    val biased = ((bits ushr 52) and 0x7ff).toInt()
    val fraction = bits and ((1L shl 52) - 1)
    val mantissa = if (biased == 0) fraction else fraction or (1L shl 52)
    val exponent = if (biased == 0) -1074 else biased - 1075
    val limbs = mutableListOf(mantissa % LIMB, mantissa / LIMB % LIMB, mantissa / LIMB / LIMB)
    fun multiply(factor: Long) {
        var carry = 0L
        for (index in limbs.indices) {
            val product = limbs[index] * factor + carry
            limbs[index] = product % LIMB
            carry = product / LIMB
        }
        while (carry > 0) { limbs += carry % LIMB; carry /= LIMB }
    }
    // 2^29 and 5^13 keep every product below 2^63.
    var left = if (exponent >= 0) exponent else -exponent
    val (unit, batch, batchSize) = if (exponent >= 0) Triple(2L, 1L shl 29, 29) else Triple(5L, 1_220_703_125L, 13)
    while (left >= batchSize) { multiply(batch); left -= batchSize }
    while (left > 0) { multiply(unit); left -= 1 }
    while (limbs.size > 1 && limbs.last() == 0L) limbs.removeAt(limbs.lastIndex)
    val text = buildString {
        append(limbs.last())
        for (index in limbs.lastIndex - 1 downTo 0) append(limbs[index].toString().padStart(9, '0'))
    }
    val point = if (exponent >= 0) text.length else text.length + exponent
    return text.trimEnd('0') to point
}

/** U+2212, the minus sign report text is written with ("−620"), not the hyphen `toString()` prints. */
internal const val MINUS_SIGN = "\u2212"

private val PLAIN_DIGITS = Regex("""(\d+)(\.\d+)?""")

/**
 * A number as a chart prints it on the card, on its axis and in its spoken table (Web
 * `formatChartNumber`): the integer digits grouped in threes with a comma and a true minus sign,
 * so `2320` reads "2,320" and `-620` reads "−620", the way a report's tables write numbers.
 * Nothing is rounded: every digit of [number] is kept. Exponent forms keep their shape apart
 * from the sign.
 */
internal fun displayNumber(number: String): String {
    val negative = number.startsWith("-")
    val digits = if (negative) number.drop(1) else number
    val match = PLAIN_DIGITS.matchEntire(digits)
    val body = if (match == null) digits
    else match.groupValues[1].reversed().chunked(3).joinToString(",").reversed() + match.groupValues[2]
    // -0 prints as "0" on Web, so it does here too.
    return if (negative && digits.any { it in '1'..'9' }) "$MINUS_SIGN$body" else body
}

/** A chart value as printed; see [displayNumber]. Category names use [plainNumber] instead. */
internal fun formatValue(value: Double): String = displayNumber(plainNumber(value))

/**
 * A record field printed as a value (a metric, a table cell): a JSON number goes through
 * [displayNumber], text and anything else is shown as sent.
 */
internal fun JsonObject.chartValueText(field: String = "value"): String? {
    val value = this[field] as? JsonPrimitive ?: return null
    if (value is JsonNull) return null
    if (!value.isString && value.doubleOrNull?.isFinite() == true) return displayNumber(value.content)
    return value.content
}

private fun readLabel(row: JsonObject, field: String, index: Int): String {
    val value = row[field] as? JsonPrimitive
    if (value != null && value.isString && value.content.isNotEmpty()) return value.content
    val number = row.finite(field)
    // A category that is a number (a year, say) is a name, so it is not grouped.
    if (number != null) return plainNumber(number)
    return "Row ${index + 1}"
}

private fun niceStep(rough: Double): Double {
    if (rough <= 0) return 1.0
    val magnitude = 10.0.pow(floor(log10(rough)))
    val fraction = rough / magnitude
    val step = if (fraction <= 1) 1.0 else if (fraction <= 2) 2.0 else if (fraction <= 5) 5.0 else 10.0
    return step * magnitude
}

/**
 * Rounded axis bounds and tick values. A bar axis always contains zero so bar lengths stay
 * proportional to the numbers they show.
 */
internal fun valueAxis(values: List<Double>, targetTicks: Int = 4, includeZero: Boolean = true): ValueAxis {
    if (values.isEmpty()) return ValueAxis(0.0, 1.0, listOf(0.0, 1.0))
    val rawMin = if (includeZero) minOf(0.0, values.min()) else values.min()
    val rawMax = if (includeZero) maxOf(0.0, values.max()) else values.max()
    val span = rawMax - rawMin
    if (span == 0.0) return ValueAxis(0.0, 1.0, listOf(0.0, 1.0))
    val step = niceStep(span / maxOf(1, targetTicks))
    val min = floor(rawMin / step) * step
    val max = ceil(rawMax / step) * step
    val ticks = mutableListOf<Double>()
    // Integer arithmetic on the step index avoids float drift on tick labels.
    var index = 0
    while (min + index * step <= max + step / 1000) {
        ticks += roundTick(min + index * step)
        index += 1
    }
    return ValueAxis(min, max, ticks)
}

/** Twelve significant digits, matching the Web renderer's `toPrecision(12)` on tick labels. */
private fun roundTick(value: Double): Double {
    if (value == 0.0 || !value.isFinite()) return 0.0
    val digits = ceil(log10(abs(value))).toInt()
    val factor = 10.0.pow((12 - digits).toDouble())
    return round(value * factor) / factor
}

/**
 * Normalizes the bound rows into a drawable model, or `null` when there is nothing honest to
 * draw. `null` is what sends the component to its catalog fallback; the renderer never draws
 * half a chart.
 *
 * `seriesFields` is required. Without it there is no chart: JSON object key order is not
 * reliable across platforms and storage, so working the series out from the rows would order
 * and colour them differently on each client.
 */
internal fun readSeriesChart(
    rows: List<JsonObject>,
    labelField: String?,
    seriesFields: List<String>,
    seriesLabels: List<String>,
): SeriesChartModel? {
    if (rows.isEmpty()) return null
    val key = labelField?.takeIf { it.isNotEmpty() } ?: "label"
    val fields = seriesFields.filter { it.isNotEmpty() }.take(MAX_SERIES)
    if (fields.isEmpty()) return null

    val names = seriesLabels.filter { it.isNotEmpty() }
    val series = fields.mapIndexed { index, field ->
        ChartSeries(
            field = field,
            // Labels only apply when the author gave one per field; a partial list would
            // silently rename the wrong series.
            label = if (names.size == fields.size) names[index] else field,
            index = index,
            values = rows.map { it.finite(field) },
            texts = rows.map { it.raw(field)?.let(::displayNumber) },
        )
    }
    if (series.all { entry -> entry.values.all { it == null } }) return null

    val axis = valueAxis(series.flatMap { entry -> entry.values.filterNotNull() })
    return SeriesChartModel(
        labels = rows.mapIndexed { index, row -> readLabel(row, key, index) },
        series = series,
        min = axis.min,
        max = axis.max,
        ticks = axis.ticks,
    )
}

/**
 * A line is read for its shape, so it fills the plot between its own extremes instead of being
 * pinned to zero.
 */
internal fun lineChartModel(model: SeriesChartModel): SeriesChartModel {
    val values = model.series.flatMap { entry -> entry.values.filterNotNull() }
    if (values.isEmpty()) return model
    val axis = valueAxis(values, 3, includeZero = false)
    return model.copy(min = axis.min, max = axis.max, ticks = axis.ticks)
}

/** Where a value sits on the axis, as a fraction (0-1) from the axis minimum. */
internal fun axisFraction(model: SeriesChartModel, value: Double): Float {
    val span = model.max - model.min
    if (span <= 0) return 0f
    return ((value - model.min) / span).toFloat()
}

internal data class BarSegment(
    val seriesIndex: Int,
    /** Fraction of the axis this segment covers. */
    val size: Float,
    /** Fraction from the axis minimum to where the segment begins. */
    val start: Float,
    val value: Double,
    val text: String,
)

internal data class BarRow(val label: String, val segments: List<BarSegment>)

internal enum class BarVariant { Grouped, Stacked }

/**
 * A stacked chart is measured against its row totals, not its single values; scaling it like a
 * grouped chart would push the top of every stack off the plot.
 */
internal fun barChartModel(model: SeriesChartModel, variant: BarVariant): SeriesChartModel {
    if (variant != BarVariant.Stacked) return model
    val totals = model.labels.indices.flatMap { rowIndex ->
        var positive = 0.0
        var negative = 0.0
        model.series.forEach { entry ->
            val value = entry.values[rowIndex] ?: return@forEach
            if (value < 0) negative += value else positive += value
        }
        listOf(positive, negative)
    }
    val axis = valueAxis(totals)
    return model.copy(min = axis.min, max = axis.max, ticks = axis.ticks)
}

/**
 * Bar rectangles per row. Grouped bars all grow from the zero line; stacked bars sit on top of
 * each other in series order. Rows with a missing value simply have one fewer segment — nothing
 * is padded to zero.
 */
internal fun barRows(model: SeriesChartModel, variant: BarVariant): List<BarRow> {
    val zero = axisFraction(model, 0.0)
    return model.labels.mapIndexed { rowIndex, label ->
        val segments = mutableListOf<BarSegment>()
        var stackTop = zero
        var stackBottom = zero
        model.series.forEach { entry ->
            val value = entry.values[rowIndex] ?: return@forEach
            val point = axisFraction(model, value)
            val text = entry.texts[rowIndex] ?: formatValue(value)
            if (variant == BarVariant.Stacked) {
                val size = abs(point - zero)
                // Negative stacked values grow downwards from the same baseline; the compiler
                // rejects them, but the renderer must not overlap if one slips through.
                val start = if (value < 0) stackBottom - size else stackTop
                if (value < 0) stackBottom -= size else stackTop += size
                segments += BarSegment(entry.index, size, start, value, text)
            } else {
                segments += BarSegment(entry.index, abs(point - zero), minOf(point, zero), value, text)
            }
        }
        BarRow(label, segments)
    }
}

/** The end of an upright column that is rounded. */
internal enum class BarEnd { Top, Bottom }

/**
 * The end on the zero line is always square and only the free end, away from zero, is rounded:
 * the top of a positive column, the bottom of a negative one. In a stack only the outermost
 * segment on each side of zero has a free end; every other segment touches a neighbour at both
 * ends. A segment with no length draws nothing, so it has no end to round. Horizontal rows are
 * 8dp tracks that stay square at both ends, so they never ask. Web `roundedBarEnd`.
 */
internal fun roundedBarEnd(row: BarRow, segment: BarSegment, variant: BarVariant): BarEnd? {
    if (segment.size <= 0f || segment.value == 0.0) return null
    val positive = segment.value > 0
    if (variant == BarVariant.Stacked) {
        // Series stack in order, so the last one on a side is the one furthest from zero.
        val outermost = row.segments.lastOrNull { it.size > 0f && it.value != 0.0 && (it.value > 0) == positive }
        if (outermost?.seriesIndex != segment.seriesIndex) return null
    }
    return if (positive) BarEnd.Top else BarEnd.Bottom
}

internal data class BarLayout(
    val variant: BarVariant,
    val horizontal: Boolean,
    /** Author-supplied series names; an unnamed single series needs no legend. */
    val named: Boolean,
)

/**
 * Whether every bar can carry its own value, printed beside or above it. Horizontal rows
 * always have room beside the track; a vertical group only has room while the labels stay wider
 * apart than they are long, which is eight bars across a 390dp card. Stacked segments never do:
 * their end is a running total the renderer is not allowed to compute.
 */
internal fun showsValueLabels(model: SeriesChartModel, layout: BarLayout): Boolean {
    if (layout.variant == BarVariant.Stacked) return false
    if (layout.horizontal) return true
    return model.series.size <= 2 && model.labels.size * model.series.size <= 8
}

/** A value axis only appears when the bars could not be labelled directly. */
internal fun showsValueAxis(model: SeriesChartModel, layout: BarLayout): Boolean = !showsValueLabels(model, layout)

/**
 * One unnamed series has nothing to tell apart, so it draws without a legend; a named series or
 * more than one series gets one.
 */
internal fun showsLegend(model: SeriesChartModel, named: Boolean): Boolean = model.series.size > 1 || named

/**
 * Which series get their first and last value called out under a line chart.
 * Three or more sets of endpoint labels collide at 390dp, so past two only the lead series is
 * labelled; the rest stay in the legend and in the text alternative.
 */
internal fun endpointSeries(model: SeriesChartModel): List<ChartSeries> =
    if (model.series.size <= 2) model.series else model.series.take(1)

/** Inline size of the line plot inside the narrowest card (310dp x 284/320). */
private const val NARROW_PLOT_WIDTH = 275f

/** Smallest gap between two markers that still reads as two points, in dp. */
private const val MARKER_MIN_GAP = 16f

/**
 * Whether every point on a line gets its own marker.
 *
 * A month of daily points is 31 markers across 275dp: 9dp apart, drawn 5.5dp wide, which turns the
 * line into a chain of beads and hides the shape the chart exists to show. Past that only the two
 * endpoints keep a marker, because those are the points the endpoint values name. Nothing is
 * dropped from the data or the text alternative, and a chart inside the old twelve-point limit is
 * unchanged. The numbers match `seriesCharts.ts` so both renderers thin the same chart.
 */
internal fun showsPointMarkers(model: SeriesChartModel): Boolean {
    if (model.labels.size < 2) return true
    return NARROW_PLOT_WIDTH / (model.labels.size - 1) >= MARKER_MIN_GAP
}

/**
 * Ticks a narrow horizontal scale can label without crowding: the ends, plus the middle one only
 * when the tick count actually has a middle.
 */
internal fun edgeTicks(model: SeriesChartModel): List<Double> {
    val ticks = model.ticks
    if (ticks.size <= 3) return ticks
    val ends = listOf(ticks.first(), ticks.last())
    return if (ticks.size % 2 == 1) listOf(ends[0], ticks[(ticks.size - 1) / 2], ends[1]) else ends
}

/** Space between the label, track and value columns of a sideways bar chart, in dp (Web `gap: 8px`). */
internal const val BAR_COLUMN_GAP = 8f

/**
 * The three columns of a sideways bar chart, in the units the caller lays out in. `value` is 0
 * when nothing is printed after the tracks.
 */
internal data class BarColumns(val label: Float, val track: Float, val value: Float)

/**
 * The columns every row of a sideways bar chart shares, and the scale under the rows too.
 *
 * The value column is as wide as the widest text printed in it anywhere in the chart: every value,
 * and the unit at the end of the scale. Every row therefore gets a track of the same length, and a
 * bar's length depends on its value alone. When each row sized that column for its own number, a
 * short "83" left its row a longer track than "84.1" did and the 83 bar was drawn longer than the
 * 84.1 bar; the unit likewise shortened the scale, so its ticks stopped lining up with the bars.
 * The Web gets this from one grid with an `auto` value column and `subgrid` rows, SwiftUI from a
 * `Grid`; Compose has to measure the texts and work the columns out.
 *
 * [valueWidths] holds the measured width of every text in the value column. Empty means nothing
 * follows the tracks, and they run to the end of the row. A track never goes below zero; a number
 * is never squeezed to make room for one.
 */
internal fun barColumns(width: Float, label: Float, valueWidths: List<Float>, gap: Float): BarColumns {
    val value = valueWidths.maxOrNull() ?: return BarColumns(label, maxOf(0f, width - label - gap), 0f)
    return BarColumns(label, maxOf(0f, width - label - value - 2 * gap), value)
}

/** A rectangle inside a chart's drawing surface, in the units the caller draws in. */
internal data class PlotRect(val x: Float, val y: Float, val width: Float, val height: Float)

/** A point inside a plot, in the same units. */
internal data class PlotPoint(val x: Float, val y: Float)

/** The size of a plot box, in the same units. */
internal data class PlotSize(val width: Float, val height: Float)

/* ------------------------------------------------------------------ areas */

internal enum class AreaVariant { Overlay, Stacked }

/** One unbroken run of an area: its top edge, and the floor the fill closes on. */
internal data class AreaRun(val top: List<PlotPoint>, val floor: List<PlotPoint>)

internal data class AreaBand(
    val seriesIndex: Int,
    /** Filled shapes, one per unbroken run of values; the top edge is also the 2dp stroke. */
    val runs: List<AreaRun>,
    /** Every drawn vertex in row order, gaps left out: what the shape's outline passes through. */
    val points: List<PlotPoint>,
)

/**
 * Stacked areas are measured against row totals, the way stacked bars are; an overlay keeps the
 * shared axis so the two shapes can be compared directly. Either way the axis contains zero,
 * because an area is read from its baseline. The twin of `areaChartModel()` in `seriesCharts.ts`.
 */
internal fun areaChartModel(model: SeriesChartModel, variant: AreaVariant): SeriesChartModel {
    if (variant != AreaVariant.Stacked) return model
    val totals = model.labels.indices.map { rowIndex ->
        model.series.sumOf { entry -> entry.values[rowIndex] ?: 0.0 }
    }
    val axis = valueAxis(totals)
    return model.copy(min = axis.min, max = axis.max, ticks = axis.ticks)
}

/**
 * The filled shapes and their top edges. A row with no number ends the run, so a gap in the data is
 * a gap in the area rather than a silent zero; the shape always closes on the baseline, never on a
 * rounded cap. A run of one point is no shape at all, so it is not filled either. The twin of
 * `areaBands()` in `seriesCharts.ts`.
 */
internal fun areaBands(model: SeriesChartModel, variant: AreaVariant, plot: PlotRect): List<AreaBand> {
    val lastIndex = maxOf(1, model.labels.size - 1)
    fun atX(rowIndex: Int) = plot.x + rowIndex.toFloat() / lastIndex * plot.width
    fun atY(value: Double) = plot.y + plot.height - axisFraction(model, value) * plot.height
    val base = DoubleArray(model.labels.size)
    return model.series.map { entry ->
        val runs = mutableListOf<AreaRun>()
        val points = mutableListOf<PlotPoint>()
        var run = mutableListOf<Triple<Int, Double, Double>>()
        fun close() {
            if (run.size >= 2) {
                runs += AreaRun(
                    top = run.map { PlotPoint(atX(it.first), atY(it.second)) },
                    floor = run.map { PlotPoint(atX(it.first), atY(it.third)) },
                )
            }
            run = mutableListOf()
        }
        entry.values.forEachIndexed { rowIndex, value ->
            if (value == null) {
                close()
                return@forEachIndexed
            }
            val floor = if (variant == AreaVariant.Stacked) base[rowIndex] else model.min
            val top = if (variant == AreaVariant.Stacked) floor + value else value
            if (variant == AreaVariant.Stacked) base[rowIndex] = top
            run += Triple(rowIndex, top, floor)
            points += PlotPoint(atX(rowIndex), atY(top))
        }
        close()
        AreaBand(entry.index, runs, points)
    }
}

/* ----------------------------------------------------------------- slices */

/**
 * One slice, as an angle rather than a path.
 *
 * The Web twin returns an SVG path because a single arc command whose ends round to the same point
 * draws nothing, so it halves every arc; a Canvas arc has no such degeneracy, and the angles here
 * are the same numbers that path is built from. Angles are degrees clockwise from twelve o'clock;
 * radii are in the model's own 100-unit box, which the renderer scales to the size it draws at.
 */
internal data class PieSlice(
    val label: String,
    val value: Double,
    /** The bound value exactly as it was written, for the list beside the ring. */
    val text: String,
    /** 0-based slice order; picks the colour, cycling past four. */
    val index: Int,
    val startAngle: Float,
    val sweepAngle: Float,
    val outerRadius: Float,
    val innerRadius: Float,
)

/** Radius of the hole, as a share of the outer radius. A pie has none.
 *  0.618 is the ratio Swift Charts uses in its own donut example. */
internal const val DONUT_HOLE = 0.618f

/**
 * Slices in the order the rows arrived, sized by their share of the total.
 *
 * The share is geometry, not a number the card shows: the renderer never writes a percentage or a
 * total, because neither is a value the author bound. Rows with no number, or a total of zero,
 * produce nothing so the fallback runs. The twin of `pieSlices()` in `seriesCharts.ts`.
 */
internal fun pieSlices(model: SeriesChartModel, donut: Boolean, size: Float = 100f): List<PieSlice> {
    val entry = model.series.firstOrNull() ?: return emptyList()
    val values = entry.values.map { value -> if (value != null && value > 0) value else 0.0 }
    val total = values.sum()
    if (total <= 0) return emptyList()
    val centre = size / 2
    val outer = centre * 0.84f
    val inner = if (donut) outer * DONUT_HOLE else 0f
    var start = 0f
    return model.labels.mapIndexed { rowIndex, label ->
        val sweep = (values[rowIndex] / total * 360.0).toFloat()
        val slice = PieSlice(
            label = label,
            value = values[rowIndex],
            text = entry.texts[rowIndex] ?: formatValue(values[rowIndex]),
            index = rowIndex,
            startAngle = start,
            sweepAngle = sweep,
            outerRadius = outer,
            innerRadius = inner,
        )
        start += sweep
        slice
    }
}

/** Colour token and opacity for an ordered shape; `series` is 1-based, like the Web token names. */
internal data class OrderedTone(val series: Int, val dim: Boolean)

/**
 * Colour token for an ordered shape. There are four series colours, so a fifth or sixth slice
 * reuses the first two at a lower opacity; the name and value next to every slice are what actually
 * tells them apart. The twin of `orderedTone()` in `seriesCharts.ts`.
 */
internal fun orderedTone(index: Int): OrderedTone = OrderedTone((index % MAX_SERIES) + 1, index >= MAX_SERIES)

/* ------------------------------------------------------------------ rings */

internal data class RadialTrack(
    val label: String,
    val value: Double,
    /** The bound value exactly as it was written, for the list beside the rings. */
    val text: String,
    /** 0-based track order, outside in; picks the colour. */
    val index: Int,
    /** Radius in the model's own 100-unit box. */
    val radius: Float,
    /** Degrees clockwise from twelve o'clock. */
    val sweep: Float,
)

/** Outermost track radius, the widest step inwards, and the smallest track, in the 100-unit box. */
internal const val RADIAL_OUTER = 44f
private const val RADIAL_STEP = 12f
private const val RADIAL_INNERMOST = 14f

/**
 * One track per row, outside in, scaled against the largest value in the set.
 *
 * The scale is the renderer's own reading of the bound numbers, the way a bar chart sizes its
 * bars; the card still shows only the values the author bound, never a share or a
 * total. The twin of `radialTracks()` in `seriesCharts.ts`.
 */
internal fun radialTracks(model: SeriesChartModel): List<RadialTrack> {
    val entry = model.series.firstOrNull() ?: return emptyList()
    val values = entry.values.map { value -> if (value != null && value > 0) value else 0.0 }
    val top = values.maxOrNull() ?: 0.0
    if (top <= 0) return emptyList()
    // Four tracks need a tighter step, or the innermost ring would be narrower than its own groove.
    val step = minOf(RADIAL_STEP, (RADIAL_OUTER - RADIAL_INNERMOST) / maxOf(1, model.labels.size - 1))
    return model.labels.mapIndexed { rowIndex, label ->
        RadialTrack(
            label = label,
            value = values[rowIndex],
            text = entry.texts[rowIndex] ?: formatValue(values[rowIndex]),
            index = rowIndex,
            radius = RADIAL_OUTER - rowIndex * step,
            // A full turn stops a thousandth short of closing, so the ends stay apart.
            sweep = minOf((values[rowIndex] / top * 360.0).toFloat(), 359.999f),
        )
    }
}

/* ---------------------------------------------------------------- scatter */

internal data class ScatterPoint(
    val label: String,
    val index: Int,
    /** Plot coordinates, in the units of the `PlotRect` passed in. */
    val x: Float,
    val y: Float,
    /** Marker radius in dp; constant unless a third field carries a weight. */
    val radius: Float,
    /** Bound values in series order, for the text alternative and the labels. */
    val values: List<Double>,
)

/** Point radius range, in dp. The small end still clears a 24dp target with its label. */
private const val POINT_MIN_RADIUS = 4f
private const val POINT_MAX_RADIUS = 11f

/** Points drawn with their names beside them; past this only the table names them. */
internal const val SCATTER_LABEL_LIMIT = 8

private fun span(values: List<Double?>): Pair<Double, Double> {
    val finite = values.filterNotNull()
    val low = finite.min()
    val high = finite.max()
    // A flat axis would divide by zero; centring it keeps the point on the plot.
    return if (high > low) low to high else (low - 1) to (high + 1)
}

/**
 * Points placed inside `plot` from the first two named fields, with an optional third read as the
 * marker weight. Each axis is scaled against its own range, so the cloud fills the plot instead of
 * hugging a corner. A row missing either coordinate is dropped rather than placed at a guessed
 * zero. The twin of `scatterPoints()` in `seriesCharts.ts`.
 */
internal fun scatterPoints(model: SeriesChartModel, plot: PlotRect): List<ScatterPoint> {
    val across = model.series.getOrNull(0) ?: return emptyList()
    val up = model.series.getOrNull(1) ?: return emptyList()
    val weight = model.series.getOrNull(2)
    if (across.values.filterNotNull().isEmpty() || up.values.filterNotNull().isEmpty()) return emptyList()
    val horizontal = span(across.values)
    val vertical = span(up.values)
    val weights = weight?.takeIf { it.values.filterNotNull().isNotEmpty() }?.let { span(it.values) }
    val points = mutableListOf<ScatterPoint>()
    model.labels.forEachIndexed { rowIndex, label ->
        val x = across.values[rowIndex] ?: return@forEachIndexed
        val y = up.values[rowIndex] ?: return@forEachIndexed
        val size = weight?.values?.get(rowIndex)
        val ratio = if (weights != null && size != null) {
            (size - weights.first) / (weights.second - weights.first)
        } else {
            null
        }
        points += ScatterPoint(
            label = label,
            index = rowIndex,
            x = plot.x + ((x - horizontal.first) / (horizontal.second - horizontal.first)).toFloat() * plot.width,
            y = plot.y + plot.height - ((y - vertical.first) / (vertical.second - vertical.first)).toFloat() * plot.height,
            radius = if (ratio == null) {
                POINT_MIN_RADIUS + 1
            } else {
                POINT_MIN_RADIUS + ratio.toFloat() * (POINT_MAX_RADIUS - POINT_MIN_RADIUS)
            },
            values = model.series.mapNotNull { it.values[rowIndex] },
        )
    }
    return points
}

/** How the name lines up with its point when an edge is in the way. */
internal enum class ScatterAlign { Center, Start, End }

internal data class ScatterLabel(
    val index: Int,
    val label: String,
    /** The name sits under its point instead of above it. */
    val below: Boolean,
    val align: ScatterAlign,
    /** Clearance between the point's centre and the near edge of the name, in dp. */
    val gap: Float,
)

/**
 * The plot box point names are placed in: the narrowest card the Widget supports. The plot's height
 * is fixed, and a wider card only spreads the points further apart, so a placement that works here
 * works everywhere.
 */
internal val SCATTER_LABEL_BOX = PlotSize(270f, 176f)

/** One line of the label type role, and the clearance past the marker's edge. */
private const val SCATTER_LABEL_LINE = 14f
private const val SCATTER_LABEL_CLEARANCE = 4f

private data class LabelRect(val left: Float, val top: Float, val right: Float, val bottom: Float)

private fun overlaps(one: LabelRect, other: LabelRect): Boolean =
    one.left < other.right && other.left < one.right && one.top < other.bottom && other.top < one.bottom

/**
 * Where each point's name goes, or nothing when it cannot go anywhere.
 *
 * A name is never cut and never hangs outside the plot: it starts above its point and flips below,
 * then to one side, until it fits the box without touching a name already placed. A point that
 * still has nowhere to put its name keeps it in the text alternative only — dropping the label is
 * honest, a clipped or overlapping one is not. The twin of `scatterLabels()` in `seriesCharts.ts`.
 */
internal fun scatterLabels(
    points: List<ScatterPoint>,
    box: PlotSize = SCATTER_LABEL_BOX,
): List<ScatterLabel> {
    val placed = mutableListOf<LabelRect>()
    val names = mutableListOf<ScatterLabel>()
    for (point in points) {
        val width = labelWidth(point.label)
        val x = point.x / 100f * box.width
        val y = point.y / 100f * box.height
        val gap = point.radius + SCATTER_LABEL_CLEARANCE
        var chosen: Pair<ScatterLabel, LabelRect>? = null
        for (below in listOf(false, true)) {
            for (align in listOf(ScatterAlign.Center, ScatterAlign.Start, ScatterAlign.End)) {
                val left = when (align) {
                    ScatterAlign.Center -> x - width / 2
                    ScatterAlign.Start -> x
                    ScatterAlign.End -> x - width
                }
                val top = if (below) y + gap else y - gap - SCATTER_LABEL_LINE
                val rect = LabelRect(left, top, left + width, top + SCATTER_LABEL_LINE)
                if (rect.left < 0 || rect.right > box.width || rect.top < 0 || rect.bottom > box.height) continue
                if (placed.any { overlaps(rect, it) }) continue
                chosen = ScatterLabel(point.index, point.label, below, align, gap) to rect
                break
            }
            if (chosen != null) break
        }
        val (name, rect) = chosen ?: continue
        placed += rect
        names += name
    }
    return names
}

/* ------------------------------------------------------------- row labels */

/**
 * How the category labels under a vertical bar chart are laid out. A label is never cut, never
 * broken inside a word and never rotated, so the layout follows the text instead of the number of
 * categories: a label that fits its own column keeps one line, a longer one wraps onto at most two
 * lines, each centred under its own category, and a label that even two lines cannot hold turns the
 * whole chart on its side, where every category has a row of its own. Every label stays over the
 * bars it names; the previous rule staggered alternate labels onto a second row, which moved them
 * away from their own category.
 */
internal enum class RowLabelLayout { Flat, Wrapped, Horizontal }

/** Lines a wrapped label may take before the chart is turned sideways instead. */
internal const val MAX_LABEL_LINES = 2

/**
 * Categories an upright bar chart can hold before it turns sideways whatever its labels say. The
 * label rule alone is not enough once a report binds sixteen channels: short names such as
 * "W1".."W16" fit their own column, but that column is 17dp wide and four grouped bars inside it
 * are 4dp each. Eight is the width this chart was measured at, so nothing drawn today changes.
 */
internal const val MAX_UPRIGHT_CATEGORIES = 8

/**
 * Width of one label character. The labels use the Web `--meta` role: 11-12sp with per-pack
 * tracking, which is 8dp per Latin character in the widest of the five packs. A full-width
 * character takes its own em. The numbers match `seriesCharts.ts` so both renderers turn the same
 * chart sideways for the same labels.
 */
private const val LABEL_CHAR_WIDTH = 8f
private const val LABEL_WIDE_CHAR_WIDTH = 12f

/** Breathing room kept between two neighbouring labels. */
private const val LABEL_GAP = 6f

/** Inline size of the chart inside the narrowest card the Widget supports, in dp. */
private const val NARROW_CHART_WIDTH = 310f

/** Room the value axis and its gap take out of the chart's inline size, in dp. */
private const val AXIS_GUTTER_WIDTH = 40f

/**
 * CJK, kana and other full-width characters, which take about one em each. The second range runs
 * to U+A4CF, not U+4DBF: the CJK ideographs themselves start at U+4E00, so the shorter range
 * measured every Chinese label as if it were Latin and matched `seriesCharts.ts` only for kana.
 */
private val WIDE_CHARACTER = Regex("[\\u1100-\\u115F\\u2E80-\\uA4CF\\uA960-\\uA97F\\uAC00-\\uD7A3\\uF900-\\uFAFF\\uFE30-\\uFE4F\\uFF00-\\uFF60\\uFFE0-\\uFFE6]")

private fun labelWidth(label: String): Float {
    var width = LABEL_GAP
    label.forEach { character ->
        width += if (WIDE_CHARACTER.matches(character.toString())) LABEL_WIDE_CHAR_WIDTH else LABEL_CHAR_WIDTH
    }
    return width
}

private fun widestLabel(labels: List<String>): Float = labels.fold(0f) { widest, label -> maxOf(widest, labelWidth(label)) }

/**
 * The pieces of a label that may not be broken. A run of Latin letters, digits or punctuation stays
 * whole. A full-width character is a piece of its own, because CJK writes no spaces: without a break
 * between two characters, a multi-character CJK label could never wrap onto a second line.
 */
private fun labelSegments(label: String): List<String> {
    val segments = mutableListOf<String>()
    val word = StringBuilder()
    label.forEach { character ->
        when {
            character.isWhitespace() -> {
                if (word.isNotEmpty()) segments.add(word.toString())
                word.clear()
            }
            WIDE_CHARACTER.matches(character.toString()) -> {
                if (word.isNotEmpty()) segments.add(word.toString())
                word.clear()
                segments.add(character.toString())
            }
            else -> word.append(character)
        }
    }
    if (word.isNotEmpty()) segments.add(word.toString())
    return segments
}

/** A space is written back only between two Latin runs; CJK runs together. */
private fun joinsWithSpace(line: String, segment: String): Boolean =
    !WIDE_CHARACTER.matches(line.takeLast(1)) && !WIDE_CHARACTER.matches(segment.take(1))

/**
 * The lines a label takes in a column this wide, greedily filled the way a renderer wraps it, or
 * `null` when one of its unbreakable runs is wider than the column and the label can only be drawn
 * on a sideways chart. The numbers match `seriesCharts.ts` so both renderers make the same choice.
 */
internal fun labelLines(label: String, column: Float): List<String>? {
    val lines = mutableListOf<String>()
    var line = ""
    labelSegments(label).forEach { segment ->
        if (labelWidth(segment) > column) return null
        if (line.isEmpty()) {
            line = segment
            return@forEach
        }
        val joined = line + (if (joinsWithSpace(line, segment)) " " else "") + segment
        if (labelWidth(joined) > column) {
            lines.add(line)
            line = segment
        } else {
            line = joined
        }
    }
    lines.add(line)
    return lines
}

/**
 * Width the sideways chart's label column needs, in dp: the whole label when the cap allows
 * it, otherwise the longest run inside it that may not be broken.
 *
 * Only Compose needs this. The Web lays the sideways labels out in a `max-content` column and
 * SwiftUI in a `Grid` column, so both already take their width from the text; Compose shares the
 * row out by weight, and a weighted column breaks "MARKETPLACE" into "MARKETPLAC" and "E".
 */
internal fun rowLabelColumnWidth(labels: List<String>, cap: Float): Float {
    if (labels.isEmpty()) return 0f
    val whole = widestLabel(labels)
    if (whole <= cap) return whole
    return labels.maxOf { label -> labelSegments(label).maxOfOrNull(::labelWidth) ?: 0f }
}

/** The layout the labels need at the narrowest width the chart has to survive. */
internal fun rowLabelLayout(labels: List<String>): RowLabelLayout {
    if (labels.isEmpty()) return RowLabelLayout.Flat
    if (labels.size > MAX_UPRIGHT_CATEGORIES) return RowLabelLayout.Horizontal
    val column = (NARROW_CHART_WIDTH - AXIS_GUTTER_WIDTH) / labels.size
    // Step 1 measures the whole label, step 2 the longest run inside it.
    if (widestLabel(labels) <= column) return RowLabelLayout.Flat
    val wraps = labels.all { label ->
        val lines = labelLines(label, column)
        lines != null && lines.size <= MAX_LABEL_LINES
    }
    return if (wraps) RowLabelLayout.Wrapped else RowLabelLayout.Horizontal
}

/* ------------------------------------------------------------------ radar */

/**
 * Where a radar axis name goes, and how big the polygon has to be to leave room for it.
 *
 * The drawing is a fixed box, laid out once for the narrowest card the Widget supports, exactly
 * the way the share and ring charts keep one drawn size at every width: a radar is read for the
 * shape of its polygon, and the shape does not get clearer by being stretched across a wide card.
 * Everything here is the Kotlin twin of the radar block in `seriesCharts.ts`, so both renderers
 * place the same name on the same side at the same radius.
 */

/** How a name lines up with the point it is anchored to, across and down. */
internal enum class RadarAnchor { Start, Middle, End }

internal enum class RadarRise { Above, Middle, Below }

internal data class RadarAxisLabel(
    /** Axis index, clockwise from twelve o'clock. */
    val index: Int,
    /** One or two lines from `labelLines`: never cut, never broken inside a word. */
    val lines: List<String>,
    /** Horizontal alignment of the text block at `x`. */
    val anchor: RadarAnchor,
    /** Which side of its vertex the block sits on; `Middle` centres it on the vertex. */
    val rise: RadarRise,
    /** The anchor point, in the radar box. */
    val x: Float,
    /** Top edge of the text block, in the radar box. */
    val top: Float,
)

internal data class RadarLayout(
    val width: Float,
    val height: Float,
    val centre: PlotPoint,
    /** Radius the outermost ring and a 1.0 score reach. */
    val radius: Float,
    /** Placed names in axis order; empty when `row` is true. */
    val labels: List<RadarAxisLabel>,
    /** True when no radius could hold every name and they all drop to one row under the chart. */
    val row: Boolean,
)

internal data class RadarGrid(val rings: List<List<PlotPoint>>, val spokes: List<PlotPoint>)

/** The radar box is as wide as the chart inside the narrowest card, in dp. */
internal const val RADAR_BOX_WIDTH = NARROW_CHART_WIDTH

/**
 * The polygon's natural radius, the smallest it may shrink to, and the step it shrinks by. The
 * natural radius is the size S16 already drew at (38 of a 100-unit box scaled to 180dp), so a
 * radar whose names fit is not made smaller by this change.
 */
internal const val RADAR_RADIUS = 68f
private const val RADAR_MIN_RADIUS = 44f
private const val RADAR_RADIUS_STEP = 4f

/** Clearance from a vertex to the near edge of its name, and one line of the name, in dp. */
private const val RADAR_LABEL_GAP = 8f
internal const val RADAR_LABEL_LINE = 14f

/** Breathing room kept inside the box's own edges. */
private const val RADAR_EDGE_PAD = 2f

/**
 * How far off the centre line a vertex has to sit before it counts as being on that side. A vertex
 * on the vertical gets a centred name, one on the horizontal gets a name centred on its own line.
 */
private const val RADAR_SIDE = 0.15

/**
 * Guide rings, as fractions of the declared 0-1 range. Two is what the reading needs — "past
 * halfway" and "at the top" — and the spokes already say how many axes there are; a quarter ring
 * is 22dp across at the narrowest card and only adds clutter at the centre, where every polygon is
 * at its busiest.
 */
internal val RADAR_RINGS = listOf(0.5f, 1f)

/**
 * Height of the box at a given radius: the polygon plus the tallest name it can carry, on both
 * sides. The room is always reserved for the tallest name a rule allows, so the vertical always
 * fits and the fit test below only ever has to measure width — and a polygon that shrank to make
 * room takes a shorter box with it instead of leaving a band of nothing.
 */
internal fun radarBoxHeight(radius: Float): Float =
    2 * (radius + RADAR_LABEL_GAP + MAX_LABEL_LINES * RADAR_LABEL_LINE)

/** Angle of one axis in radians, starting at twelve o'clock and running clockwise. */
internal fun radarAngle(index: Int, count: Int): Double =
    -PI / 2 + index * PI * 2 / maxOf(count, 3)

/**
 * Vertex coordinates of one radar face. Values outside 0-1 are clamped, because an axis only
 * reaches the outer ring; a row with no number sits at the centre rather than breaking the closed
 * shape. The twin of `radarPoints()` in `seriesCharts.ts`.
 */
internal fun radarPoints(values: List<Double?>, radius: Float, centre: PlotPoint): List<PlotPoint> =
    values.mapIndexed { index, raw ->
        val angle = radarAngle(index, values.size)
        val value = (raw ?: 0.0).coerceIn(0.0, 1.0)
        PlotPoint(
            (centre.x + cos(angle) * radius * value).toFloat(),
            (centre.y + sin(angle) * radius * value).toFloat(),
        )
    }

/**
 * The grid behind the faces: one hairline polygon per ring and one spoke from the centre to each
 * vertex.
 *
 * The rings are polygons, not circles, because the data is a polygon: a circle only touches the
 * axes it happens to cross, so it cannot tell a reader where "half" is on the axis they are
 * looking at. The spokes are what tie a vertex to the name printed outside it. The twin of
 * `radarGrid()` in `seriesCharts.ts`.
 */
internal fun radarGrid(count: Int, radius: Float, centre: PlotPoint): RadarGrid {
    val axes = maxOf(count, 3)
    val full = List<Double?>(axes) { 1.0 }
    return RadarGrid(
        rings = RADAR_RINGS.map { fraction -> radarPoints(full, radius * fraction, centre) },
        spokes = radarPoints(full, radius, centre),
    )
}

/** Width a name may take at `x`, given how it lines up there. */
private fun radarColumn(x: Float, anchor: RadarAnchor, width: Float): Float = when (anchor) {
    RadarAnchor.Start -> width - x - RADAR_EDGE_PAD
    RadarAnchor.End -> x - RADAR_EDGE_PAD
    RadarAnchor.Middle -> 2 * minOf(x - RADAR_EDGE_PAD, width - x - RADAR_EDGE_PAD)
}

/** Every name placed at this radius, or `null` as soon as one of them cannot fit. */
private fun radarNames(
    labels: List<String>,
    radius: Float,
    centre: PlotPoint,
    width: Float,
): List<RadarAxisLabel>? {
    val placed = mutableListOf<RadarAxisLabel>()
    labels.forEachIndexed { index, label ->
        val angle = radarAngle(index, labels.size)
        val across = cos(angle)
        val down = sin(angle)
        // The anchor sits straight out from the vertex, so the name clears the polygon on the
        // diagonals as well as on the axes.
        val x = (centre.x + (radius + RADAR_LABEL_GAP) * across).toFloat()
        val y = (centre.y + (radius + RADAR_LABEL_GAP) * down).toFloat()
        val anchor = when {
            across > RADAR_SIDE -> RadarAnchor.Start
            across < -RADAR_SIDE -> RadarAnchor.End
            else -> RadarAnchor.Middle
        }
        val rise = when {
            down < -RADAR_SIDE -> RadarRise.Above
            down > RADAR_SIDE -> RadarRise.Below
            else -> RadarRise.Middle
        }
        val lines = labelLines(label, radarColumn(x, anchor, width))
        if (lines == null || lines.size > MAX_LABEL_LINES) return null
        val block = lines.size * RADAR_LABEL_LINE
        val top = when (rise) {
            RadarRise.Above -> y - block
            RadarRise.Below -> y
            RadarRise.Middle -> y - block / 2
        }
        placed += RadarAxisLabel(index, lines, anchor, rise, x, top)
    }
    return placed
}

/**
 * Where every axis name goes, and how large the polygon may be.
 *
 * Each name sits outside its own vertex, lined up by the side of the chart it is on: a vertex on
 * the right starts its name there and runs outwards, one on the left ends it there, and one
 * straight above or below the centre gets a centred name. Nothing is rotated and nothing is cut. A
 * name that does not fit on one line wraps onto a second with the same `labelLines` rule the bar
 * chart uses, and if two lines still do not fit, the polygon shrinks — a smaller polygon moves its
 * side vertices inwards, which is exactly the room a side name needs. Only when the smallest
 * polygon still cannot hold every name do all the names drop to one row under the chart, the way
 * S16 drew them before. It is all or nothing: half the names beside their vertices and half in a
 * row below would be read as two different things. The twin of `radarLayout()` in
 * `seriesCharts.ts`.
 */
internal fun radarLayout(labels: List<String>, width: Float = RADAR_BOX_WIDTH): RadarLayout {
    var radius = RADAR_RADIUS
    while (radius >= RADAR_MIN_RADIUS) {
        val height = radarBoxHeight(radius)
        val centre = PlotPoint(width / 2, height / 2)
        val placed = radarNames(labels, radius, centre, width)
        if (placed != null) {
            // The box reserved room for the tallest name the rule allows; now that every name is
            // placed, it is trimmed to the one that actually reaches furthest, so a chart whose
            // names all fit on one line does not carry a band of nothing.
            val first = placed.minOf { it.top }
            val last = placed.maxOf { it.top + it.lines.size * RADAR_LABEL_LINE }
            return RadarLayout(
                width = width,
                height = last - first,
                centre = PlotPoint(centre.x, centre.y - first),
                radius = radius,
                labels = placed.map { it.copy(top = it.top - first) },
                row = false,
            )
        }
        radius -= RADAR_RADIUS_STEP
    }
    // No name is drawn beside the polygon, so the box keeps only the drawing.
    val height = 2 * (RADAR_RADIUS + RADAR_LABEL_GAP)
    return RadarLayout(width, height, PlotPoint(width / 2, height / 2), RADAR_RADIUS, emptyList(), row = true)
}

internal data class ChartTable(
    /** Row-label column header first, then one header per series. */
    val columns: List<String>,
    val rows: List<Pair<String, List<String>>>,
)

/**
 * The text alternative. It carries every row and every series, and the unit rides in the column
 * header instead of being glued onto each number.
 */
internal fun chartTable(model: SeriesChartModel, unit: String?): ChartTable {
    val suffix = if (unit.isNullOrEmpty()) "" else " ($unit)"
    return ChartTable(
        columns = listOf("") + model.series.map { "${it.label}$suffix" },
        rows = model.labels.mapIndexed { rowIndex, label ->
            label to model.series.map { entry -> entry.texts[rowIndex] ?: entry.values[rowIndex]?.let(::formatValue) ?: "—" }
        },
    )
}

/**
 * The table spoken as one string, because a Compose chart is one accessible element. It repeats
 * every row and every series, which is what the Web renderer's visually hidden table carries.
 */
internal fun chartTableSpeech(model: SeriesChartModel, unit: String?, summary: String?): String {
    val table = chartTable(model, unit)
    val head = table.columns.drop(1)
    val body = table.rows.joinToString("; ") { (label, cells) ->
        "$label: " + cells.mapIndexed { index, cell -> "${head.getOrElse(index) { "" }} $cell".trim() }.joinToString(", ")
    }
    return listOfNotNull(summary?.takeIf { it.isNotEmpty() }, body).joinToString(". ")
}

/**
 * Width one value column under a radar needs, in dp.
 *
 * The column has to hold a 0-1 score and, when there are two series, the series name over it. A
 * fixed column wrapped "Northwind" into "North"/"wind", and a name broken in the middle is exactly
 * what this chart's label rules forbid. Past the cap the head wraps instead of eating the room the
 * axis names need on the other side of the row. The twin of `radarValueColumn()` in
 * `seriesCharts.ts`.
 */
private const val RADAR_VALUE_COLUMN_MIN = 38f
private const val RADAR_VALUE_COLUMN_MAX = 96f

internal fun radarValueColumn(model: SeriesChartModel): Float {
    val table = chartTable(model, null)
    val texts = (if (model.series.size > 1) model.series.map { it.label } else emptyList()) +
        table.rows.flatMap { it.second }
    val widest = texts.maxOfOrNull(::labelWidth) ?: RADAR_VALUE_COLUMN_MIN
    return minOf(RADAR_VALUE_COLUMN_MAX, maxOf(RADAR_VALUE_COLUMN_MIN, widest))
}

/* ----------------------------------------------------------- scatter chart */

/*
 * The scatter chart (S47) reads its rows the way the line chart does — one `labelField` and up
 * to four `seriesFields` — except that the label field holds a number: each row is one x value,
 * and each series a y value drawn as a point at it. A row with no number for a series has no
 * point for it, so two groups measured at different x values share one list of rows. The twin of
 * `readScatterChart()` and its helpers in `seriesCharts.ts`.
 */

/** Marker shape per series index, so a series is identifiable without colour. */
internal enum class ScatterMark { Circle, Square, Triangle, Diamond }

internal fun scatterMark(seriesIndex: Int): ScatterMark = ScatterMark.entries[seriesIndex % ScatterMark.entries.size]

/** Radius of the circle marker, in dp. */
internal const val SCATTER_CIRCLE_RADIUS = 4f

/**
 * Corners of the other markers around (0, 0), in dp: the same outlines as the Web
 * `SCATTER_MARK_PATHS`. Each covers about the area of the 8dp circle, so no series looks heavier
 * than another.
 */
internal fun scatterMarkOutline(mark: ScatterMark): List<PlotPoint> = when (mark) {
    ScatterMark.Circle -> emptyList()
    ScatterMark.Square -> listOf(PlotPoint(-3.5f, -3.5f), PlotPoint(3.5f, -3.5f), PlotPoint(3.5f, 3.5f), PlotPoint(-3.5f, 3.5f))
    ScatterMark.Triangle -> listOf(PlotPoint(0f, -5f), PlotPoint(4.8f, 3.4f), PlotPoint(-4.8f, 3.4f))
    ScatterMark.Diamond -> listOf(PlotPoint(0f, -4.8f), PlotPoint(4.8f, 0f), PlotPoint(0f, 4.8f), PlotPoint(-4.8f, 0f))
}

/** Half the side of the box every marker is drawn in; the 1dp surface ring fits inside it. */
internal const val SCATTER_MARK_BOX = 6f

internal data class ScatterChartPoint(
    val seriesIndex: Int,
    val rowIndex: Int,
    /** The bound values. */
    val x: Double,
    val y: Double,
    /** Where the point sits, as percentages from the plot's left and bottom edges. */
    val left: Float,
    val bottom: Float,
)

internal data class ScatterChartModel(
    /** One entry per row: its x value, or `null` when the row has none. */
    val xs: List<Double?>,
    /** The x values as printed, with every digit as written. */
    val xTexts: List<String?>,
    val series: List<ChartSeries>,
    val x: ValueAxis,
    val y: ValueAxis,
    /** Every drawable point, series by series in row order. */
    val points: List<ScatterChartPoint>,
)

/** Ticks per axis the plot aims for, before rounding to a readable step. */
private const val SCATTER_TARGET_TICKS = 4

/** How far a flat axis reaches either side of its one value: a tenth of it, and at least 1. */
private const val SCATTER_FLAT_REACH = 0.1

/**
 * The largest magnitude a scatter value may have (Web `SCATTER_MAX_MAGNITUDE`). Below it every
 * span, step, tick and bound the axes are built from is finite; -1e308 and 1e308 are each finite,
 * but the span between them is not. The LP-MDX compiler refuses such rows; a renderer given them
 * anyway draws the fallback.
 */
internal const val SCATTER_MAX_MAGNITUDE = 1e300

/** The most steps an axis is built from; four are aimed for, so more means a broken step. */
private const val SCATTER_MAX_STEPS = 10

/** Past this many steps from zero a tick is already a whole number of them, so is kept as is. */
private const val SCATTER_EXACT_STEPS = 1e15

/**
 * 10^[exponent] as the double nearest it, read from its decimal text rather than from `pow`: the
 * JVM's `Math.pow(10.0, -5.0)` is 9.999999999999999e-6, one unit off, and it moved the ticks away
 * from Web's. Every scatter step is computed with the same operations in the same order as Web's
 * `decimalPower`, `decimalExponent`, `scatterStep` and `roundTick`.
 */
private fun decimalPower(exponent: Int): Double = "1e$exponent".toDouble()

/** The largest e with `decimalPower(e) <= value`, for a positive finite value; `log10` is only a guess. */
private fun decimalExponent(value: Double): Int {
    val guess = floor(log10(value)).toInt()
    if (decimalPower(guess) > value) return guess - 1
    return if (decimalPower(guess + 1) <= value) guess + 1 else guess
}

/** A readable step (1, 2 or 5 times a power of ten) at least [rough]. */
private fun scatterStep(rough: Double): Double {
    val magnitude = decimalPower(decimalExponent(rough))
    val fraction = rough / magnitude
    val factor = if (fraction <= 1) 1.0 else if (fraction <= 2) 2.0 else if (fraction <= 5) 5.0 else 10.0
    return factor * magnitude
}

/**
 * [value] rounded (half up) one decimal place finer than [step], read back from its decimal
 * digits so it carries no float noise at any magnitude: 3 x 0.2 reads 0.6, and 3 x 1e-25 reads
 * 3e-25. A value too far from zero for that, or a place that cannot be represented, is kept.
 * Nothing non-finite is ever turned into an integer.
 */
private fun roundTick(value: Double, step: Double): Double {
    if (value == 0.0 || !value.isFinite()) return value
    val place = decimalExponent(step) - 1
    val scale = decimalPower(abs(place))
    if (!scale.isFinite() || scale == 0.0) return value
    val scaled = if (place >= 0) value / scale else value * scale
    if (!scaled.isFinite() || abs(scaled) >= SCATTER_EXACT_STEPS) return value
    val rounded = "${floor(scaled + 0.5).toLong()}e$place".toDouble()
    return if (rounded.isFinite()) rounded else value
}

/**
 * Rounded bounds and ticks for one axis, hugging the data like the line chart's value axis
 * (Web `scatterAxis`). The step comes from the span, never from the size of the values, so
 * millisecond timestamps 12 ms apart get ticks 5 ms apart. The ticks are counted before they are
 * built and there are never more than `SCATTER_MAX_STEPS + 1`, so no loop runs on a float
 * counter. When the step cannot be told apart from the values (it underflows, adding it changes
 * nothing, or its ticks are not strictly increasing and around the data), the axis is just the
 * two true endpoints. A flat axis keeps its one value as its only tick, in the middle of a reach
 * of a tenth of it either side (at least 1).
 */
internal fun scatterAxis(values: List<Double>): ValueAxis {
    val low = values.min()
    val high = values.max()
    if (low == high) {
        val reach = maxOf(abs(low) * SCATTER_FLAT_REACH, 1.0)
        return ValueAxis(low - reach, low + reach, listOf(low))
    }
    val endpoints = ValueAxis(low, high, listOf(low, high))
    val rough = (high - low) / SCATTER_TARGET_TICKS
    if (!(rough > 0) || !rough.isFinite()) return endpoints
    val step = scatterStep(rough)
    if (!(step > 0) || !step.isFinite() || low + step == low || high - step == high) return endpoints
    val start = floor(low / step) * step
    val count = ceil((high - start) / step)
    if (!start.isFinite() || !count.isFinite() || count < 1 || count > SCATTER_MAX_STEPS) return endpoints
    val ticks = (0..count.toInt()).map { roundTick(start + it * step, step) }
    val ordered = ticks.withIndex().all { (index, tick) -> tick.isFinite() && (index == 0 || tick > ticks[index - 1]) }
    if (!ordered || ticks.first() > low || ticks.last() < high) return endpoints
    return ValueAxis(ticks.first(), ticks.last(), ticks)
}

/** Where [value] sits on [axis], as a percentage from its minimum. */
internal fun scatterAxisPercent(axis: ValueAxis, value: Double): Float {
    val span = axis.max - axis.min
    return if (span > 0) ((value - axis.min) / span * 100).toFloat() else 50f
}

/**
 * The drawable scatter, or `null` when there is no point to draw. As for the other charts,
 * `seriesFields` is required and `labelField` defaults to `"label"`; a row whose x is not a
 * number has no point in any series.
 */
internal fun readScatterChart(
    rows: List<JsonObject>,
    labelField: String?,
    seriesFields: List<String>,
    seriesLabels: List<String>,
): ScatterChartModel? {
    val base = readSeriesChart(rows, labelField, seriesFields, seriesLabels) ?: return null
    val key = labelField?.takeIf { it.isNotEmpty() } ?: "label"
    val xs = rows.map { it.finite(key) }
    val pairs = base.series.flatMap { entry ->
        entry.values.mapIndexedNotNull { rowIndex, y ->
            val x = xs[rowIndex]
            if (x == null || y == null) null else Triple(entry.index, rowIndex, x to y)
        }
    }
    if (pairs.isEmpty()) return null
    if (pairs.any { abs(it.third.first) >= SCATTER_MAX_MAGNITUDE || abs(it.third.second) >= SCATTER_MAX_MAGNITUDE }) return null
    val x = scatterAxis(pairs.map { it.third.first })
    val y = scatterAxis(pairs.map { it.third.second })
    return ScatterChartModel(
        xs = xs,
        xTexts = rows.map { it.raw(key)?.let(::displayNumber) },
        series = base.series,
        x = x,
        y = y,
        points = pairs.map { (seriesIndex, rowIndex, value) ->
            ScatterChartPoint(
                seriesIndex, rowIndex, value.first, value.second,
                scatterAxisPercent(x, value.first), scatterAxisPercent(y, value.second),
            )
        },
    )
}

/** Inline size the x labels share in the narrowest card, after the y axis gutter. */
private const val SCATTER_X_LABEL_WIDTH = NARROW_CHART_WIDTH - AXIS_GUTTER_WIDTH

internal enum class ScatterTickAlign { Start, Center, End }

internal data class ScatterTick(val value: Double, val label: String, val align: ScatterTickAlign)

/**
 * The x ticks that are labelled, and how (Web `scatterXTicks`). Every tick while the labels fit
 * side by side in the narrowest card; past that, the ends and the middle tick. When even those do
 * not fit — large values a short span apart, such as timestamps — the first keeps its full value
 * and the others are written as offsets from it ("+5"). The first label starts at its tick and
 * the last ends at its tick; a lone tick is centred.
 */
internal fun scatterXTicks(axis: ValueAxis): List<ScatterTick> {
    val ticks = axis.ticks
    fun labelled(values: List<Double>, labels: List<String>) = values.mapIndexed { index, value ->
        val align = when {
            values.size == 1 -> ScatterTickAlign.Center
            index == 0 -> ScatterTickAlign.Start
            index == values.lastIndex -> ScatterTickAlign.End
            else -> ScatterTickAlign.Center
        }
        ScatterTick(value, labels[index], align)
    }
    val full = ticks.map(::formatValue)
    if (widestLabel(full) * ticks.size <= SCATTER_X_LABEL_WIDTH) return labelled(ticks, full)
    val thinned = if (ticks.size % 2 == 1) listOf(ticks.first(), ticks[(ticks.size - 1) / 2], ticks.last())
    else listOf(ticks.first(), ticks.last())
    val thinnedFull = thinned.map(::formatValue)
    if (widestLabel(thinnedFull) * thinned.size <= SCATTER_X_LABEL_WIDTH) return labelled(thinned, thinnedFull)
    val offsets = thinned.mapIndexed { index, value ->
        if (index == 0) thinnedFull[0] else "+" + formatValue(roundTick(value - thinned[0], ticks[1] - ticks[0]))
    }
    if (offsets.sumOf { labelWidth(it).toDouble() } <= SCATTER_X_LABEL_WIDTH) return labelled(thinned, offsets)
    val ends = listOf(ticks.first(), ticks.last())
    return labelled(ends, ends.map(::formatValue))
}

/**
 * The text alternative: one row per record, its x value first and then every series, so each
 * point is read with both of its numbers.
 */
internal fun scatterTable(model: ScatterChartModel, xName: String, unit: String?): ChartTable {
    val suffix = if (unit.isNullOrEmpty()) "" else " ($unit)"
    return ChartTable(
        columns = listOf(xName) + model.series.map { "${it.label}$suffix" },
        rows = model.xs.mapIndexed { rowIndex, x ->
            (model.xTexts[rowIndex] ?: x?.let(::formatValue) ?: "—") to
                model.series.map { entry -> entry.texts[rowIndex] ?: entry.values[rowIndex]?.let(::formatValue) ?: "—" }
        },
    )
}

/** The table spoken as one string, as [chartTableSpeech] does for the other charts. */
internal fun scatterTableSpeech(model: ScatterChartModel, xName: String, unit: String?, summary: String?): String {
    val table = scatterTable(model, xName, unit)
    val head = table.columns.drop(1)
    val body = table.rows.joinToString("; ") { (x, cells) ->
        "${table.columns[0]} $x: " + cells.mapIndexed { index, cell -> "${head.getOrElse(index) { "" }} $cell".trim() }.joinToString(", ")
    }
    return listOfNotNull(summary?.takeIf { it.isNotEmpty() }, body).joinToString(". ")
}

/** The chart's accessible name: the author's label, else its title, else what it is. */
internal fun scatterChartLabel(props: JsonObject): String =
    (props["accessibility"] as? JsonObject)?.let { (it["label"] as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }?.takeIf { it.isNotEmpty() }
        ?: (props["title"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotEmpty() }
        ?: (props["heading"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotEmpty() }
        ?: "Scatter chart"
