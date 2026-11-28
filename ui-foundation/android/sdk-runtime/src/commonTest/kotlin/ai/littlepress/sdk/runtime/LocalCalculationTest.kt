package ai.littlepress.sdk.runtime

import kotlin.test.*
import kotlinx.serialization.json.*

/**
 * The runtime half of `local-calculation-v1`. The shared value cases run in the renderer's
 * `LocalCalculationConformanceTest`; these cover what one snapshot shares and how `prepare`
 * resolves a surface.
 */
class LocalCalculationTest {
    private fun call(name: String, vararg args: Pair<String, JsonElement>) =
        buildJsonObject { put("call", name); put("args", JsonObject(args.toMap())) }
    private fun ref(path: String) = buildJsonObject { put("path", path) }
    private fun integer(value: JsonElement) = call("parseInteger", "value" to value)
    private fun add(left: JsonElement, right: JsonElement) = call("add", "left" to left, "right" to right)

    @Test fun aSnapshotSharesItsCallBudgetAndCache() {
        val model = buildJsonObject {
            put("data", buildJsonObject {
                put("one", 1)
                put("n", "1")
                put("budget", JsonArray((0 until 1024).map { JsonPrimitive(it) }))
            })
        }
        val session = CalculationSession.over(model)
        // A repeated expression is evaluated once per snapshot.
        repeat(1100) { assertEquals(JsonPrimitive(1L), session.resolve(integer(ref("/data/n")))) }
        repeat(1023) { assertEquals(JsonPrimitive(it + 1L), session.resolve(add(ref("/data/budget/$it"), ref("/data/one")))) }
        assertEquals("calculation_budget", CalculationFailure.from(session.resolve(add(ref("/data/budget/1023"), ref("/data/one"))))?.code)
        // A new snapshot has its own budget.
        assertEquals(JsonPrimitive(1024L), CalculationSession.over(model).resolve(add(ref("/data/budget/1023"), ref("/data/one"))))
    }

    @Test fun aCachedFailureNeverBecomesAValue() {
        val session = CalculationSession.over(buildJsonObject { put("data", buildJsonObject { put("q", "") }) })
        repeat(2) { assertEquals("invalid_integer", CalculationFailure.from(session.resolve(integer(ref("/data/q"))))?.code) }
    }

    private fun artifact(components: String, data: String) = """
        {"surface_id":"test","catalog":{"id":"base"},
         "protocol":{"version":"v1.0","schema":"agent_to_renderer","schema_commit":"05437cb7283a5f6e09eec4c4cd627d3f88072e48","media_type":"application/a2ui+json"},
         "messages":[{"version":"v1.0","createSurface":{"surfaceId":"test","catalogId":"base","components":$components,"dataModel":$data}}]}
    """.trimIndent()

    private val quote = artifact("""[
        {"id":"root","component":"lp.stack","children":["quantity","total","duration","rows"]},
        {"id":"quantity","component":"lp.input-field","valuePath":"/data/quantity","label":"Quantity","validation":"integer"},
        {"id":"total","component":"lp.stat","label":"Total","value":{"call":"formatMoney","args":{
            "minor":{"call":"multiply","args":{"left":{"path":"/data/price"},"right":{"call":"parseInteger","args":{"value":{"path":"/data/quantity"}}}}},
            "currency":{"path":"/data/currency"}}}},
        {"id":"duration","component":"lp.text","text":{"call":"formatDuration","args":{"ms":{"path":"/data/price"}}}},
        {"id":"rows","component":"lp.stack","children":{"componentId":"row","path":"/data/rows"}},
        {"id":"row","component":"lp.text","text":{"call":"parseInteger","args":{"value":{"path":"n"}}}}
    ]""", """{"data":{"price":2900,"currency":"CNY","quantity":"10","rows":[{"n":"3"},{"n":"4"}]}}""")

    private fun StaticNode.find(id: String): StaticNode =
        if (sourceId == id) this else children.firstNotNullOf { runCatching { it.find(id) }.getOrNull() }

    @Test fun prepareEvaluatesCalculationsAndOnlyThem() {
        val surface = StaticSurfaceDecoder.decode(quote)
        assertEquals("CNY 290.00", surface.root.find("total").props.text("value"))
        assertEquals(listOf("3", "4"), surface.root.find("rows").children.map { it.props.text("text") })
        assertEquals(setOf("/data/price", "/data/quantity", "/data/currency", "/data/rows/0/n", "/data/rows/1/n"), surface.calculationInputs)
        // Other functions still never run in a snapshot.
        assertEquals(JsonNull, surface.root.find("duration").props["text"])
        assertTrue(surface.diagnostics.any { it.code == "unsupported_function" && it.componentId == "duration" })
    }

    @Test fun anEditRecalculatesAndAFieldTheRendererRefusesFailsItsReaders() {
        val check = CalculationFieldCheck { node, _ -> if (node.props.text("value") == "0") "Quantity: at least 1" else null }
        val widget = WidgetSurfaceDecoder.decode(quote, check)
        assertEquals("CNY 580.00", widget.update("/data/quantity", JsonPrimitive("20")).surface.root.find("total").props.text("value"))
        val refused = widget.update("/data/quantity", JsonPrimitive("0")).surface.root.find("total").props["value"]
        assertEquals(CalculationFailure("invalid_input", "Quantity: at least 1"), CalculationFailure.from(refused))
        // Without a check, the runtime computes from whatever the field holds.
        assertEquals("CNY 0.00", WidgetSurfaceDecoder.decode(quote).update("/data/quantity", JsonPrimitive("0")).surface.root.find("total").props.text("value"))
        // An unfinished edit is a failure, never zero or the previous amount.
        val unfinished = widget.update("/data/quantity", JsonPrimitive("")).surface.root.find("total").props["value"]
        assertEquals("invalid_integer", CalculationFailure.from(unfinished)?.code)
    }
}
