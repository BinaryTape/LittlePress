package ai.littlepress.sdk.compose.a2ui

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.float
import kotlinx.serialization.json.int
import kotlinx.serialization.json.boolean
import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * The shared `LPTable_Default` placement, column-width and row-height cases from `ui-foundation/surface/contracts/fixtures/renderer/`,
 * synced here by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`. The Web renderer and
 * SwiftUI (`AnswerTableLayoutConformanceTests.swift`) assert the same cases.
 */
class AnswerTableLayoutConformanceTest {
    private val fixture = Json.parseToJsonElement(
        checkNotNull(javaClass.classLoader.getResourceAsStream("table-layout.json")) {
            "Missing synced Foundation fixture table-layout.json"
        }.bufferedReader().use { it.readText() },
    ).jsonObject

    @Test
    fun theLimitsAreTheOnesTheRendererUses() {
        val limits = fixture.getValue("limits").jsonObject
        assertEquals(answerTableMinColumn, limits.getValue("minColumnWidth").jsonPrimitive.float)
        assertEquals(answerTableMaxColumn, limits.getValue("maxColumnWidth").jsonPrimitive.float)
    }

    private fun spans(cell: kotlinx.serialization.json.JsonObject) =
        (cell["colSpan"]?.jsonPrimitive?.int ?: 1) to (cell["rowSpan"]?.jsonPrimitive?.int ?: 1)

    private fun groupStarts(case: kotlinx.serialization.json.JsonObject) =
        case["groupStarts"]?.jsonArray?.map { it.jsonPrimitive.int }.orEmpty()

    private fun placed(layout: List<AnswerTablePlaced>) = layout.map { listOf(it.row, it.column, it.rowSpan, it.colSpan) }

    private fun expectedPlaced(expect: kotlinx.serialization.json.JsonObject) =
        expect["placed"]?.jsonArray?.map { cell -> cell.jsonArray.map { it.jsonPrimitive.int } }

    @Test
    fun sharedColumnWidthCasesHoldOnCompose() {
        for (case in fixture.getValue("cases").jsonArray.map { it.jsonObject }) {
            val id = case.getValue("id").jsonPrimitive.content
            val rows = case.getValue("rows").jsonArray.map { row ->
                row.jsonArray.map { cell ->
                    val value = cell.jsonObject
                    val (colSpan, rowSpan) = spans(value)
                    AnswerTableCell(value.getValue("width").jsonPrimitive.float, colSpan, rowSpan)
                }
            }
            val layout = answerTableLayout(case.getValue("columns").jsonPrimitive.int, rows, case.getValue("containerWidth").jsonPrimitive.float, groupStarts(case))
            val expect = case.getValue("expect").jsonObject
            val widths = expect.getValue("columnWidths").jsonArray.map { it.jsonPrimitive.float }
            assertEquals(widths.size, layout.columnWidths.size, id)
            widths.zip(layout.columnWidths).forEach { (expected, actual) ->
                assertTrue(abs(expected - actual) < 0.01f, "$id: column width $actual, expected $expected")
            }
            assertEquals(expect.getValue("scroll").jsonPrimitive.boolean, layout.scroll, id)
            val wrapped = expect.getValue("wrapped").jsonArray.map { pair ->
                pair.jsonArray.let { it[0].jsonPrimitive.int to it[1].jsonPrimitive.int }
            }
            assertEquals(wrapped, layout.wrapped, id)
            expectedPlaced(expect)?.let { assertEquals(it, placed(layout.placed), id) }
        }
    }

    @Test
    fun sharedRowHeightCasesHoldOnCompose() {
        val cases = fixture.getValue("rowCases").jsonArray.map { it.jsonObject }
        assertTrue(cases.isNotEmpty())
        for (case in cases) {
            val id = case.getValue("id").jsonPrimitive.content
            val cells = case.getValue("rows").jsonArray.map { row -> row.jsonArray.map { it.jsonObject } }
            val placement = answerTablePlacement(case.getValue("columns").jsonPrimitive.int, cells.map { row -> row.map(::spans) }, groupStarts(case))
            val expect = case.getValue("expect").jsonObject
            assertEquals(expectedPlaced(expect), placed(placement), id)
            val heights = placement.map { cells[it.row][it.index].getValue("height").jsonPrimitive.float }
            val got = answerTableRowHeights(cells.size, placement, heights)
            val want = expect.getValue("rowHeights").jsonArray.map { it.jsonPrimitive.float }
            assertEquals(want.size, got.size, id)
            want.zip(got).forEach { (expected, actual) -> assertTrue(abs(expected - actual) < 0.01f, "$id: row height $actual, expected $expected") }
        }
    }
}
