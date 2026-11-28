package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.compose.LittlePressRendererCapabilities
import ai.littlepress.sdk.runtime.CalculationFailure
import ai.littlepress.sdk.runtime.CalculationSession
import ai.littlepress.sdk.runtime.CalculationSpec
import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.WidgetSurfaceDecoder
import ai.littlepress.sdk.runtime.WidgetSurfaceState
import ai.littlepress.sdk.runtime.WidgetSurfaceUpdate
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * The shared local-calculation cases from `ui-foundation/surface/contracts/fixtures/renderer/local-calculation.json`,
 * synced here with `interactive-quote.json` by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`. Web
 * (`renderer-web/test/local-calculation-fixture.test.mjs`) and SwiftUI (`LocalCalculationConformanceTests.swift`)
 * assert the same file.
 */
class LocalCalculationConformanceTest {
    private fun resource(name: String): String =
        checkNotNull(javaClass.classLoader.getResourceAsStream(name)) { "Missing synced Foundation fixture $name" }
            .bufferedReader().use { it.readText() }

    private val fixture = Json.parseToJsonElement(resource("local-calculation.json")).jsonObject

    /** What a renderer shows: `{"value": …}` or `{"error": code}`, as the fixture writes it. */
    private fun shown(result: JsonElement): JsonObject = CalculationFailure.from(result)
        ?.let { buildJsonObject { put("error", it.code) } }
        ?: buildJsonObject { put("value", result) }

    /** JSON numbers compare by value: the fixture's `128` and a resolved `128` are the same amount. */
    private fun assertShown(expected: JsonElement, actual: JsonObject, message: String) {
        val wanted = expected.jsonObject
        val number = (wanted["value"] as? JsonPrimitive)?.takeIf { !it.isString }?.content?.toDouble()
        if (number != null) assertEquals(number, (actual["value"] as? JsonPrimitive)?.takeIf { !it.isString }?.content?.toDouble(), message)
        else assertEquals(wanted, actual, message)
    }

    @Test
    fun sharedCalculationCasesHoldOnCompose() {
        val cases = fixture.getValue("cases").jsonArray.map { it.jsonObject }
        assertTrue(cases.size > 90)
        val model = fixture.getValue("model").jsonObject
        for (entry in cases) {
            val id = entry.getValue("id").jsonPrimitive.content
            val data = entry["data"]?.jsonObject.orEmpty()
            val caseModel = entry["model"] ?: JsonObject(model + ("data" to JsonObject(model.getValue("data").jsonObject + data)))
            val invalid = entry["invalid"]?.jsonArray.orEmpty().associate { it.jsonPrimitive.content to "refused" }
            val item = (entry["item"] as? JsonPrimitive)?.content
            val result = CalculationSession.over(caseModel, invalid).resolve(entry.getValue("expression"), item)
            assertShown(entry.getValue("expected"), shown(result), id)
        }
    }

    @Test
    fun sharedReasonsAndWordsHoldOnCompose() {
        for ((locale, reasons) in fixture.getValue("messages").jsonObject) {
            for ((code, text) in reasons.jsonObject) {
                assertEquals(text.jsonPrimitive.content, staticCalculationMessage(CalculationFailure(code), locale), "$locale $code")
            }
        }
        assertEquals("Quantity: Enter a whole number.",
            staticCalculationMessage(CalculationFailure("invalid_input", "Quantity: Enter a whole number."), "zh-CN"))
        for ((locale, words) in fixture.getValue("copy").jsonObject) {
            assertEquals(words.jsonObject.getValue("unavailable").jsonPrimitive.content, staticFieldCopy(locale).unavailable, locale)
            assertEquals(words.jsonObject.getValue("amountsUnavailable").jsonPrimitive.content, staticFieldCopy(locale).unavailableLong, locale)
        }
    }

    @Test
    fun aRefusedFieldGivesTheSharedMessage() {
        for (entry in fixture.getValue("fieldMessages").jsonArray.map { it.jsonObject }) {
            val id = entry.getValue("id").jsonPrimitive.content
            val props = JsonObject(entry.getValue("props").jsonObject + ("value" to entry.getValue("value")))
            val node = StaticNode("field", entry.getValue("component").jsonPrimitive.content, props, emptyList(), valuePath = "/data/field")
            val expected = (entry["expected"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            assertEquals(expected, StaticCalculationFieldCheck.invalidMessage(node, entry.getValue("hints").jsonObject), id)
        }
    }

    @Test
    fun theInteractiveQuoteFollowsTheSharedSteps() {
        val quote = fixture.getValue("quote").jsonObject
        val reads = quote.getValue("reads").jsonObject
        var widget = WidgetSurfaceDecoder.decode(resource(quote.getValue("artifact").jsonPrimitive.content), StaticCalculationFieldCheck)
        var revision = 0L
        for (step in quote.getValue("steps").jsonArray.map { it.jsonObject }) {
            val id = step.getValue("id").jsonPrimitive.content
            step["edit"]?.jsonObject?.let { widget = widget.update(it.getValue("path").jsonPrimitive.content, it.getValue("value")) }
            step["hostUpdate"]?.jsonObject?.let { change ->
                widget = widget.apply(WidgetSurfaceUpdate.decode(hostUpdate(widget.surfaceId, revision, change).toString()))
                revision++
            }
            val nodes = nodesBySource(widget.surface.root)
            for ((component, key) in reads) {
                val value = nodes.getValue(component).props[key.jsonPrimitive.content] ?: JsonNull
                assertShown(step.getValue("expect").jsonObject.getValue(component), shown(value), "$id $component")
            }
            assertEquals(step.getValue("fieldErrors").jsonObject.mapValues { it.value.jsonPrimitive.content }, fieldErrors(widget), id)
        }
    }

    @Test
    fun theCapabilityIsTheContractsAndIsDeclared() {
        assertEquals("local-calculation-v1", CalculationSpec.CAPABILITY)
        assertTrue(CalculationSpec.CAPABILITY in LittlePressRendererCapabilities.all)
    }

    private fun hostUpdate(surfaceId: String, base: Long, change: JsonObject) = buildJsonObject {
        put("contract_version", "1.0")
        put("surface_id", surfaceId)
        put("base_revision", base)
        put("revision", base + 1)
        put("messages", buildJsonArray {
            add(buildJsonObject {
                put("version", "v1.0")
                put("updateDataModel", buildJsonObject {
                    put("surfaceId", surfaceId)
                    put("path", change.getValue("path"))
                    put("value", change.getValue("value"))
                })
            })
        })
    }

    private fun nodesBySource(root: StaticNode): Map<String, StaticNode> = buildMap {
        fun visit(node: StaticNode) { put(node.sourceId, node); node.children.forEach(::visit) }
        visit(root)
    }

    /** The message each field a calculation reads gives it now, by path. */
    private fun fieldErrors(widget: WidgetSurfaceState): Map<String, String> = buildMap {
        fun visit(node: StaticNode) {
            node.valuePath?.takeIf { it in widget.surface.calculationInputs }?.let { path ->
                StaticCalculationFieldCheck.invalidMessage(node, widget.surface.rendererHints)?.let { put(path, it) }
            }
            node.children.forEach(::visit)
        }
        visit(widget.surface.root)
    }
}
