package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.WidgetSurfaceDecoder
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * The shared streaming steps from `ui-foundation/surface/contracts/fixtures/renderer/answer-streaming.json`,
 * synced here by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`: after `create` and each
 * step, which blocks are still streaming and what they draw. Every bundle keeps one surface
 * identity until the answer is complete. SwiftUI (`AnswerStreamingConformanceTests.swift`) asserts
 * the same steps.
 */
class AnswerStreamingConformanceTest {
    private val fixture = Json.parseToJsonElement(
        checkNotNull(javaClass.classLoader.getResourceAsStream("answer-streaming.json")) {
            "Missing synced Foundation fixture answer-streaming.json"
        }.bufferedReader().use { it.readText() },
    ).jsonObject

    @Test
    fun eachStepDrawsWhatTheFixtureExpects() {
        val messages = mutableListOf(fixture.getValue("create"))
        var identity: WidgetIdentity? = null
        val keys = mutableSetOf<String>()
        fixture.getValue("steps").jsonArray.forEachIndexed { index, value ->
            val step = value.jsonObject
            messages += step.getValue("message")
            val bundle = artifact(messages)
            val widget = WidgetSurfaceDecoder.decode(bundle)
            identity = widgetSurfaceIdentity(identity, bundle, widget).also { keys += it.key }
            val root = widget.surface.root
            val expect = step.getValue("expect").jsonObject
            val label = "step $index"
            assertEquals(expect["answerState"]?.jsonPrimitive?.content, widget.answerState, "$label answerState")
            expect["rootChildren"]?.let { children ->
                assertEquals(children.jsonArray.map { it.jsonPrimitive.content }, root.children.map { it.sourceId }, label)
            }
            expect["streaming"]?.let { ids ->
                assertEquals(ids.jsonArray.map { it.jsonPrimitive.content }.toSet(), streamingIds(root), "$label streaming")
            }
            expect["text"]?.jsonObject?.forEach { (id, text) ->
                assertEquals(text.jsonPrimitive.content, drawn(checkNotNull(root.find(id)) { "$label: no $id" }).text, "$label $id")
            }
            expect["boldSpans"]?.jsonObject?.forEach { (id, spans) ->
                val drawn = drawn(checkNotNull(root.find(id)))
                val bold = drawn.spanStyles.filter { it.item.fontWeight == FontWeight.Bold }.map { drawn.text.substring(it.start, it.end) }
                assertEquals(spans.jsonArray.map { it.jsonPrimitive.content }, bold, "$label $id bold")
            }
            expect["listMarkers"]?.jsonObject?.forEach { (id, markers) ->
                val list = checkNotNull(root.find(id))
                val start = list.props["start"]?.jsonPrimitive?.int ?: 1
                val ordered = list.props["ordered"]?.jsonPrimitive?.content == "true"
                assertEquals(markers.jsonArray.map { it.jsonPrimitive.content }, list.children.indices.map { answerListMarker(ordered, start + it, 0) }, "$label $id")
            }
            expect["tableRows"]?.jsonObject?.forEach { (id, count) ->
                assertEquals(count.jsonPrimitive.int, answerTableRows(checkNotNull(root.find(id)).props).count { it.section == "rows" }, "$label $id rows")
            }
            expect["codeTokens"]?.jsonObject?.forEach { (id, count) ->
                val code = checkNotNull(root.find(id))
                val tokens = code.props["tokens"] as? JsonArray
                assertEquals(count.jsonPrimitive.int, tokens?.size ?: 0, "$label $id tokens")
                // With no tokens yet, the code is drawn as plain code.
                assertEquals(code.props["code"]?.jsonPrimitive?.content, answerCodeText(code.props["code"]!!.jsonPrimitive.content, tokens) { androidx.compose.ui.text.SpanStyle() }.text)
            }
        }
        assertEquals(1, keys.size, "one answer keeps one surface identity from create to done")
        // Once it is done, the next bundle of the same surface is a new Widget again.
        val done = artifact(messages)
        assertEquals(false, identity!!.streaming)
        assertEquals(done, widgetSurfaceIdentity(identity, done, WidgetSurfaceDecoder.decode(done)).key)
    }

    private fun drawn(node: StaticNode) = answerAnnotatedString(node.props["content"] as? JsonArray, Color.LightGray, Color.Red)

    private fun streamingIds(node: StaticNode): Set<String> =
        (if (node.answerStreaming()) setOf(node.sourceId) else emptySet()) + node.children.flatMap(::streamingIds)

    private fun artifact(messages: List<JsonElement>): String {
        val create = messages.first().jsonObject.getValue("createSurface").jsonObject
        return buildJsonObject {
            put("surface_id", create.getValue("surfaceId"))
            putJsonObject("catalog") { put("id", create.getValue("catalogId")) }
            putJsonObject("protocol") {
                put("version", "v1.0")
                put("schema", "agent_to_renderer")
                put("schema_commit", "05437cb7283a5f6e09eec4c4cd627d3f88072e48")
                put("media_type", "application/a2ui+json")
            }
            put("messages", JsonArray(messages))
        }.toString()
    }

    private fun StaticNode.find(sourceId: String): StaticNode? =
        if (this.sourceId == sourceId) this else children.firstNotNullOfOrNull { it.find(sourceId) }
}
