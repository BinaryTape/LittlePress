package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.WidgetSurfaceDecoder
import ai.littlepress.sdk.runtime.string
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * A grid and a pager that repeat over bound arrays, from
 * `ui-foundation/surface/contracts/fixtures/renderer/repeated-items.json`, synced here by
 * `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`. Web and SwiftUI
 * (`RepeatedItemsConformanceTests.swift`) test the same file.
 */
class RepeatedItemsConformanceTest {
    private val fixture = Json.parseToJsonElement(
        checkNotNull(javaClass.classLoader.getResourceAsStream("repeated-items.json")) {
            "Missing synced Foundation fixture repeated-items.json"
        }.bufferedReader().use { it.readText() },
    ).jsonObject
    private val root = WidgetSurfaceDecoder.decode(artifact()).surface.root

    private fun expected(key: String) = fixture.getValue("expect").jsonObject.getValue(key).jsonObject
    private fun JsonObject.names() = getValue("names").jsonArray.map { it.jsonPrimitive.content }
    private fun node(id: String) = root.children.single { it.sourceId == id }
    private fun title(card: StaticNode) = card.children.first().props.string("text")

    @Test
    fun aGridDrawsOneCellPerRowAndSpanIIsForRowI() {
        val want = expected("grid")
        val grid = node(want.getValue("id").jsonPrimitive.content)
        val spans = want.getValue("spans").jsonArray.map { span -> span.jsonArray.let { it[0].jsonPrimitive.int to it[1].jsonPrimitive.int } }
        assertEquals(spans, StaticGridPlacement.spans(grid.props, grid.children.size))
        // `visible` is read per row, so the hidden city takes no cell.
        assertEquals(want.names(), grid.children.filterNot(::isHiddenNode).map(::title))
    }

    @Test
    fun aPagerDrawsEveryRowAlsoPastTwelve() {
        val want = expected("pager")
        val items = carouselItems(node(want.getValue("id").jsonPrimitive.content))
        assertEquals(want.names(), items.map(::title))
        assertTrue(items.size > 12)
        assertEquals(items.size, items.map { it.id }.toSet().size)
    }

    private fun artifact(): String {
        val messages = fixture.getValue("messages").jsonArray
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
            put("messages", messages)
        }.toString()
    }
}
