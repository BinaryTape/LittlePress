package ai.littlepress.sdk.compose.atlas

import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.test.*
import kotlinx.serialization.json.*

/**
 * The shared scatter axis cases (`scatter-axes.json`, generated from the Web renderer): every
 * tick, bound and x label must match exactly, and every point position up to the Float the plot
 * draws with.
 */
class ScatterAxisFixtureTest {
    private val fixture = Json.parseToJsonElement(
        checkNotNull(javaClass.classLoader.getResource("scatter-axes.json")).readText(),
    ).jsonObject

    @Test fun everySharedCaseDrawsTheTicksBoundsPositionsAndLabelsItLists() {
        // A broken step used to loop forever, so the whole set runs under a timeout.
        val executor = Executors.newSingleThreadExecutor { Thread(it).apply { isDaemon = true } }
        try {
            executor.submit(::checkEveryCase).get(10, TimeUnit.SECONDS)
        } catch (failure: java.util.concurrent.ExecutionException) {
            throw failure.cause ?: failure
        } finally {
            executor.shutdownNow()
        }
    }

    private fun checkEveryCase() {
        val cases = fixture.getValue("cases").jsonArray.map { it.jsonObject }
        assertTrue(cases.size > 1000)
        val mismatches = mutableListOf<String>()
        for (case in cases) {
            val values = case.getValue("values").jsonArray.map { it.jsonPrimitive.double }
            val rows = values.mapIndexed { index, x -> buildJsonObject { put("t", x); put("v", index) } }
            val model = readScatterChart(rows, "t", listOf("v"), emptyList())
            val where = values.joinToString(",", "[", "]")
            if (case["fallback"]?.jsonPrimitive?.boolean == true) {
                if (model != null) mismatches += "$where should fall back"
                continue
            }
            if (model == null) { mismatches += "$where fell back"; continue }
            val numbers = { key: String -> case.getValue(key).jsonArray.map { it.jsonPrimitive.double } }
            if (listOf(model.x.min, model.x.max) != listOf(case.getValue("min").jsonPrimitive.double, case.getValue("max").jsonPrimitive.double)) {
                mismatches += "$where bounds ${model.x.min}..${model.x.max}"
            }
            if (model.x.ticks != numbers("ticks")) mismatches += "$where ticks ${model.x.ticks}"
            if (model.points.map { it.left } != numbers("positions").map { it.toFloat() }) {
                mismatches += "$where positions ${model.points.map { it.left }}"
            }
            val labels = case.getValue("labels").jsonArray.map { it.jsonPrimitive.content }
            if (scatterXTicks(model.x).map { it.label } != labels) mismatches += "$where labels ${scatterXTicks(model.x).map { it.label }}"
        }
        assertEquals(emptyList(), mismatches.take(20), "${mismatches.size} of ${cases.size} cases differ")
    }
}
