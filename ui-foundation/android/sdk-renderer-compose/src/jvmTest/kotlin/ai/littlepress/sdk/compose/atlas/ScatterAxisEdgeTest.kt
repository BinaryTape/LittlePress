package ai.littlepress.sdk.compose.atlas

import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import kotlin.test.*
import kotlinx.serialization.json.*

/**
 * Scatter axes for values a step cannot be built from (Web `series-charts.test.mjs`). A broken
 * step used to loop forever on a float counter, so every case runs under a timeout.
 */
class ScatterAxisEdgeTest {
    private fun withTimeout(block: () -> Unit) {
        val executor = Executors.newSingleThreadExecutor { Thread(it).apply { isDaemon = true } }
        try {
            executor.submit(block).get(2, TimeUnit.SECONDS)
        } catch (timeout: TimeoutException) {
            fail("the axis did not finish within 2 seconds")
        } catch (failure: java.util.concurrent.ExecutionException) {
            throw failure.cause ?: failure
        } finally {
            executor.shutdownNow()
        }
    }

    private fun scatterOf(vararg xs: Double): ScatterChartModel? =
        readScatterChart(xs.mapIndexed { index, x -> buildJsonObject { put("t", x); put("v", index) } }, "t", listOf("v"), emptyList())

    /** Every axis invariant the plot relies on: finite, ordered, and holding every value. */
    private fun assertHonest(axis: ValueAxis, vararg values: Double) {
        assertTrue((listOf(axis.min, axis.max) + axis.ticks).all { it.isFinite() }, "$axis")
        assertTrue(axis.ticks.zipWithNext().all { (a, b) -> b > a }, "$axis")
        assertTrue(axis.ticks.all { it in axis.min..axis.max }, "$axis")
        assertTrue(values.all { it in axis.min..axis.max }, "$axis")
        assertTrue(axis.ticks.size <= 11, "$axis")
    }

    @Test fun adjacentDoublesNear1e17GetTheirTwoTrueEndpointsAsTicks() = withTimeout {
        val low = 1e17
        val high = 1e17 + 16 // the next double up
        assertNotEquals(low, high)
        val model = assertNotNull(scatterOf(low, high))
        assertHonest(model.x, low, high)
        assertEquals(listOf(low, high), model.x.ticks)
        assertEquals(listOf(0f, 100f), model.points.map { it.left })
        assertEquals(listOf("100,000,000,000,000,000", "+16"), scatterXTicks(model.x).map { it.label })
    }

    @Test fun neighboursAtThe1e300LimitAreDrawnOnFiniteOrderedTicks() = withTimeout {
        val below = 9.999999999999999e299
        for ((a, b) in listOf(below to 9.999999999999998e299, -below to -9.999999999999998e299, -below to below)) {
            val model = assertNotNull(scatterOf(a, b), "$a $b")
            assertHonest(model.x, a, b)
        }
    }

    @Test fun aStepThatUnderflowsFallsBackToTheEndpoints() = withTimeout {
        for ((a, b) in listOf(1e-300 to 2e-300, 0.0 to 5e-324, 0.0 to 1e-320, -5e-324 to 5e-324)) {
            val model = assertNotNull(scatterOf(a, b), "$a $b")
            assertHonest(model.x, a, b)
            assertTrue(scatterXTicks(model.x).all { it.label.isNotEmpty() && "NaN" !in it.label })
        }
        assertEquals(listOf(1e-300, 1.5e-300, 2e-300), assertNotNull(scatterOf(1e-300, 2e-300)).x.ticks)
        assertEquals(listOf(0.0, 5e-324), assertNotNull(scatterOf(0.0, 5e-324)).x.ticks)
    }

    @Test fun valuesAround1eMinus24KeepTheirOwnTicks() = withTimeout {
        val model = assertNotNull(scatterOf(1.2e-24, 3.4e-24))
        assertHonest(model.x, 1.2e-24, 3.4e-24)
        assertEquals(listOf(1e-24, 2e-24, 3e-24, 4e-24), model.x.ticks)
        assertEquals(listOf("1e-24", "2e-24", "3e-24", "4e-24"), scatterXTicks(model.x).map { it.label })
        val fine = assertNotNull(scatterOf(1.2e-24, 1.4e-24))
        assertHonest(fine.x, 1.2e-24, 1.4e-24)
        assertTrue(0.0 !in fine.x.ticks, "${fine.x}")
    }
}
