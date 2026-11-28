package ai.littlepress.sdk.compose.atlas

import kotlin.math.pow
import kotlin.test.*
import kotlinx.serialization.json.*

/** The scatter chart (S47) on the same rules as the Web renderer's `readScatterChart()`. */
class ScatterChartModelTest {
    private fun row(km: Any?, bike: Number? = null, car: Number? = null) = buildJsonObject {
        when (km) {
            is Number -> put("km", km)
            is String -> put("km", km)
        }
        bike?.let { put("bike", it) }
        car?.let { put("car", it) }
    }

    private val deliveries = listOf(
        row(1.2, bike = 14),
        row(2.5, bike = 19, car = 12),
        row(4, bike = 27),
        row(6.8, car = 24),
        row(8.5, car = 29),
    )

    private fun read(rows: List<JsonObject> = deliveries, fields: List<String> = listOf("bike", "car")) =
        readScatterChart(rows, "km", fields, listOf("Bike", "Car"))

    @Test fun drawsOnePointPerRowAndSeriesOnTwoValueAxesOfItsOwn() {
        val model = assertNotNull(read())
        // A row with no number for a series has no point for it; nothing is placed at zero.
        assertEquals(
            listOf(Triple(0, 1.2, 14.0), Triple(0, 2.5, 19.0), Triple(0, 4.0, 27.0), Triple(1, 2.5, 12.0), Triple(1, 6.8, 24.0), Triple(1, 8.5, 29.0)),
            model.points.map { Triple(it.seriesIndex, it.x, it.y) },
        )
        // Both axes hug the data the way the line chart's value axis does, rounded outwards.
        assertEquals(ValueAxis(0.0, 10.0, listOf(0.0, 2.0, 4.0, 6.0, 8.0, 10.0)), model.x)
        assertEquals(ValueAxis(10.0, 30.0, listOf(10.0, 15.0, 20.0, 25.0, 30.0)), model.y)
        assertEquals(85f, model.points.last().left, 0.0001f)
        assertEquals(95f, model.points.last().bottom, 0.0001f)
        assertEquals(listOf("Bike", "Car"), model.series.map { it.label })
    }

    @Test fun aRowWithoutANumericXHasNoPointAtAll() {
        val model = assertNotNull(read(deliveries + row("far", bike = 40) + row(null, bike = 41)))
        assertEquals(6, model.points.size)
        assertTrue(model.points.all { it.y < 40 })
        // The table keeps the rows, with the missing x marked like a missing value.
        assertEquals(
            listOf("—" to listOf("40", "—"), "—" to listOf("41", "—")),
            scatterTable(model, "Distance", null).rows.takeLast(2),
        )
    }

    @Test fun nothingToPlaceFallsBackInsteadOfDrawingAnEmptyPlot() {
        assertNull(read(emptyList()))
        assertNull(read(fields = emptyList()))
        assertNull(read(listOf(row("a", bike = 1), row("b", bike = 2))))
        assertNull(read(listOf(row(1), row(2))))
    }

    @Test fun aSinglePointSitsInTheMiddleOfAPlotThatSpansAroundIt() {
        val one = listOf(buildJsonObject { put("x", 5); put("y", 7) }, buildJsonObject { put("x", 5); put("y", 7) })
        val model = assertNotNull(readScatterChart(one, "x", listOf("y"), emptyList()))
        assertEquals(50f to 50f, model.points[0].left to model.points[0].bottom)
        assertEquals(ValueAxis(4.0, 6.0, listOf(5.0)), model.x)
        assertEquals(listOf(ScatterTick(5.0, "5", ScatterTickAlign.Center)), scatterXTicks(model.x))
    }

    private fun pair(x: Double, y: Double) = buildJsonObject { put("t", x); put("v", y) }

    @Test fun aFlatAxisOfHugeValuesKeepsItsRealValueInTheMiddleOfThePlot() {
        // Two points at the same nanosecond timestamp used to get a 0-1 axis and land off the plot.
        val at = 1.7e18
        val model = assertNotNull(readScatterChart(listOf(pair(at, 3.0), pair(at, 4.0)), "t", listOf("v"), emptyList()))
        assertEquals(listOf(at), model.x.ticks)
        assertTrue(model.x.min < at && at < model.x.max)
        model.points.forEach { assertEquals(50f, it.left, 0.5f) }
        assertEquals(listOf(ScatterTick(at, "1,700,000,000,000,000,000", ScatterTickAlign.Center)), scatterXTicks(model.x))
        // The same holds for y.
        val flat = assertNotNull(readScatterChart(listOf(pair(1.0, at), pair(2.0, at)), "t", listOf("v"), emptyList()))
        assertEquals(listOf(at), flat.y.ticks)
        flat.points.forEach { assertEquals(50f, it.bottom, 0.5f) }
    }

    @Test fun aShortSpanOfHugeValuesGetsDistinctTicksInsideTheAxis() {
        // Millisecond timestamps 12 ms apart: twelve significant digits merged two ticks into one
        // label and put the last one past the axis.
        val base = 1_700_000_000_000.0
        val expected = listOf(base, base + 5, base + 10, base + 15)
        val onX = assertNotNull(readScatterChart(listOf(pair(base + 1, 2.0), pair(base + 13, 9.0)), "t", listOf("v"), emptyList()))
        val onY = assertNotNull(readScatterChart(listOf(pair(2.0, base + 1), pair(9.0, base + 13)), "t", listOf("v"), emptyList()))
        for (axis in listOf(onX.x, onY.y)) {
            assertEquals(ValueAxis(base, base + 15, expected), axis)
            assertEquals(axis.ticks.size, axis.ticks.map(::formatValue).toSet().size)
        }
        assertTrue(onX.points.all { it.left in 0f..100f } && onY.points.all { it.bottom in 0f..100f })
        // Too wide to label in full, so the x labels after the first are offsets from it.
        assertEquals(
            listOf(ScatterTick(base, "1,700,000,000,000", ScatterTickAlign.Start), ScatterTick(base + 15, "+15", ScatterTickAlign.End)),
            scatterXTicks(onX.x),
        )
    }

    @Test fun valuesWhoseSpanIsNotFiniteDrawTheFallbackNeverAPlot() {
        // -1e308 and 1e308 are finite, but 1e308 - -1e308 is Infinity: both points used to land at 50%.
        fun read(a: Pair<Double, Double>, b: Pair<Double, Double>) =
            readScatterChart(listOf(pair(a.first, a.second), pair(b.first, b.second)), "t", listOf("v"), emptyList())
        assertNull(read(-1e308 to 1.0, 1e308 to 2.0))
        assertNull(read(1.0 to -1e308, 2.0 to 1e308))
        assertNull(read(1.0 to 1e300, 2.0 to 1e300))
        // Just below the limit the axes, their ticks and every point are finite and on the plot.
        val edge = assertNotNull(read(-9.9e299 to 1.0, 9.9e299 to 2.0))
        assertTrue((listOf(edge.x.min, edge.x.max) + edge.x.ticks).all { it.isFinite() })
        assertTrue(edge.points.all { it.left in 0f..100f })
    }

    @Test fun fractionalStepsPrintAsTheStepWritesThem() {
        val model = assertNotNull(readScatterChart(listOf(pair(0.1, 1.0), pair(0.7, 2.0)), "t", listOf("v"), emptyList()))
        // 3 * 0.2 is 0.6000000000000001 in floating point.
        assertEquals(listOf(0.0, 0.2, 0.4, 0.6, 0.8), model.x.ticks)
    }

    @Test fun everySeriesHasItsOwnMarkerShape() {
        assertEquals(
            listOf(ScatterMark.Circle, ScatterMark.Square, ScatterMark.Triangle, ScatterMark.Diamond),
            (0 until MAX_SERIES).map(::scatterMark),
        )
        // Every outline fits the 12dp box with room for the 1dp ring.
        ScatterMark.entries.flatMap(::scatterMarkOutline).forEach { corner ->
            assertTrue(kotlin.math.abs(corner.x) <= SCATTER_MARK_BOX - 1 && kotlin.math.abs(corner.y) <= SCATTER_MARK_BOX - 1, "$corner")
        }
    }

    @Test fun xTicksAreAllLabelledWhileTheyFitAndThinnedWhenNot() {
        val ten = scatterXTicks(ValueAxis(0.0, 10.0, listOf(0.0, 2.0, 4.0, 6.0, 8.0, 10.0)))
        assertEquals(listOf("0", "2", "4", "6", "8", "10"), ten.map { it.label })
        assertEquals(listOf(ScatterTickAlign.Start) + List(4) { ScatterTickAlign.Center } + ScatterTickAlign.End, ten.map { it.align })
        val wide = (0..6).map { 1_000_000.0 + it * 100_000.0 }
        assertEquals(listOf("1,000,000", "1,300,000", "1,600,000"), scatterXTicks(ValueAxis(wide.first(), wide.last(), wide)).map { it.label })
    }

    @Test fun aLargeValuePrintsItsDigitsInFullLikeWeb() {
        assertEquals("1700000000000000000", plainNumber(1.7e18))
        assertEquals("1500000000000000.5", plainNumber(1.5000000000000005e15))
        // The numbers every renderer prints alike (Web `formatChartNumber`, SwiftUI `formatValue`):
        // ECMAScript's Number::toString, exponent form below 1e-6 and from 1e21, grouped digits.
        assertEquals(
            listOf(
                "1e-7", "0.000001", "1e+21", "1,700,000,000,000,000,000", "123.45", "−0.0000015", "1.5e-24",
                "5e-324", "2.2250738585072014e-308", "0.30000000000000004", "1e+23",
            ),
            listOf(1e-7, 1e-6, 1e21, 1.7e18, 123.45, -1.5e-6, 1.5e-24, 5e-324, 2.2250738585072014e-308, 0.1 + 0.2, 1e23)
                .map(::formatValue),
        )
        // The shortest digits closest to the exact value, never the platform's toString(): before
        // JDK 19 (JDK-4511638) it printed these with a farther digit. Powers of two have a narrower
        // rounding interval below them, so 2^-24 takes the upper 16-digit neighbour.
        assertEquals(
            listOf("734,405,834,131,835,600", "2,035,934,177,315,848,400", "7,049,690,547,024,106,000", "5.960464477539063e-8", "5e-324", "2.2250738585072014e-308", "9,007,199,254,740,992", "8.98846567431158e+307"),
            listOf(
                Double.fromBits(0x43a462446e20ce16), Double.fromBits(0x43bc411758f0fd01), Double.fromBits(0x43d875620ce7f345),
                2.0.pow(-24), 2.0.pow(-1074), 2.0.pow(-1022), 2.0.pow(53), 2.0.pow(1023),
            ).map(::formatValue),
        )
        // Outside 1e-6..1e21 it is ECMAScript's exponent form, as on Web.
        assertEquals("1e+21", plainNumber(1e21))
        assertEquals("1.5e-24", plainNumber(1.5e-24))
        assertEquals("-1e-24", plainNumber(-1e-24))
    }

    @Test fun theTextAlternativeReadsEachRowsXWithEverySeriesValue() {
        val model = assertNotNull(read())
        val table = scatterTable(model, "Distance (km)", "min")
        assertEquals(listOf("Distance (km)", "Bike (min)", "Car (min)"), table.columns)
        assertEquals("2.5" to listOf("19", "12"), table.rows[1])
        assertEquals("6.8" to listOf("—", "24"), table.rows[3])
        val speech = scatterTableSpeech(model, "Distance (km)", "min", "Bikes win short trips")
        assertTrue(speech.startsWith("Bikes win short trips. Distance (km) 1.2: Bike (min) 14, Car (min) —"), speech)
    }

    @Test fun theChartIsNamedByItsLabelThenItsTitle() {
        assertEquals("Label", scatterChartLabel(buildJsonObject { put("title", "Title"); putJsonObject("accessibility") { put("label", "Label") } }))
        assertEquals("Title", scatterChartLabel(buildJsonObject { put("title", "Title") }))
        assertEquals("Scatter chart", scatterChartLabel(buildJsonObject { }))
    }
}
