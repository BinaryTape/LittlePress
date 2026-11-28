package ai.littlepress.sdk.compose.a2ui

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.float
import kotlinx.serialization.json.int
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * The shared grid and flow placement cases from `ui-foundation/surface/contracts/fixtures/renderer/grid-flow-layout.json`,
 * synced here by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`. Web draws them with CSS Grid and
 * multi-column layout, and SwiftUI asserts the same cases (`GridFlowLayoutConformanceTests.swift`).
 */
class GridFlowLayoutConformanceTest {
    private val fixture = Json.parseToJsonElement(
        checkNotNull(javaClass.classLoader.getResourceAsStream("grid-flow-layout.json")) {
            "Missing synced Foundation fixture grid-flow-layout.json"
        }.bufferedReader().use { it.readText() },
    ).jsonObject

    private fun JsonObject.int(key: String, default: Int = 1) = this[key]?.jsonPrimitive?.intOrNull ?: default
    private fun JsonObject.float(key: String) = getValue(key).jsonPrimitive.float

    @Test
    fun sharedGridCasesHoldOnCompose() {
        for (case in fixture.getValue("grid").jsonObject.getValue("cases").jsonArray.map { it.jsonObject }) {
            val id = case.getValue("id").jsonPrimitive.content
            val items = case.getValue("items").jsonArray.map { it.jsonObject }
            val expect = case.getValue("expect").jsonObject
            val tracks = StaticGridPlacement.tracks(case.float("width"), case.int("columns"), case.float("gap"), case.float("minItemWidth"))
            assertEquals(expect.getValue("tracks").jsonPrimitive.int, tracks, id)
            val cells = StaticGridPlacement.place(tracks, items.map { it.int("columns") to it.int("rows") })
            val expected = expect.getValue("cells").jsonArray.map { it.jsonObject }.map {
                StaticGridCell(it.int("column"), it.int("row"), it.int("columnSpan"), it.int("rowSpan"))
            }
            assertEquals(expected, cells, id)
            val rows = StaticGridPlacement.rowHeights(cells, items.map { it.float("height") }, case.float("gap"))
            val heights = expect.getValue("rowHeights").jsonArray.map { it.jsonPrimitive.float }
            assertEquals(heights.size, rows.size, id)
            heights.zip(rows).forEach { (want, got) -> assertTrue(abs(want - got) < 0.01f, "$id: row height $got, expected $want") }
        }
    }

    @Test
    fun sharedFlowCasesHoldOnCompose() {
        for (case in fixture.getValue("flow").jsonObject.getValue("cases").jsonArray.map { it.jsonObject }) {
            val id = case.getValue("id").jsonPrimitive.content
            val items = case.getValue("items").jsonArray.map { it.jsonObject }
            val expect = case.getValue("expect").jsonObject
            val width = case.float("width")
            val gap = case.float("gap")
            val tracks = StaticGridPlacement.tracks(width, case.int("columns"), gap, case.float("minItemWidth"))
            assertEquals(expect.getValue("tracks").jsonPrimitive.int, tracks, id)
            val column = (width - (tracks - 1) * gap) / tracks
            val full = items.map { it["fullWidth"]?.jsonPrimitive?.content == "true" }
            val heights = items.mapIndexed { index, item ->
                maxOf(item.float("height"), StaticFlowPlacement.minimumHeight(if (full[index]) width else column, item["aspectRatio"]?.jsonPrimitive?.content))
            }
            val (placed, height) = StaticFlowPlacement.place(width, tracks, gap, heights, full)
            val wanted = expect.getValue("items").jsonArray.map { it.jsonObject }
            assertEquals(wanted.size, placed.size, id)
            wanted.zip(placed).forEachIndexed { index, (want, got) ->
                assertEquals(want.int("column", 0), got.column, "$id item $index column")
                for ((name, value) in listOf("y" to got.y, "width" to got.width, "height" to got.height)) {
                    assertTrue(abs(want.float(name) - value) < 0.01f, "$id item $index $name: $value, expected ${want.float(name)}")
                }
            }
            assertTrue(abs(expect.float("height") - height) < 0.01f, "$id: height $height")
        }
    }
}
