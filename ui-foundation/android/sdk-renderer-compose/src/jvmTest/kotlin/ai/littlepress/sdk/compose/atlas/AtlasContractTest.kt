package ai.littlepress.sdk.compose.atlas

import ai.littlepress.sdk.compose.LittlePressColors
import ai.littlepress.sdk.compose.a2ui.StaticComponentRenderer
import ai.littlepress.sdk.compose.a2ui.StaticRenderContext
import ai.littlepress.sdk.compose.a2ui.StaticRendererExtension
import ai.littlepress.sdk.compose.a2ui.atlasStaticComponents
import ai.littlepress.sdk.compose.a2ui.builtInStaticComponents
import ai.littlepress.sdk.compose.a2ui.foundationStaticComponents
import ai.littlepress.sdk.compose.a2ui.mergeStaticExtensions
import ai.littlepress.sdk.runtime.StaticNode
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextAlign
import kotlin.test.*
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.io.File

class AtlasContractTest {
    private class CatalogEntry(val wireName: String, val foundation: Boolean, val platforms: Set<String>)

    /** Foundation's generated component definitions; the Gradle test task passes its path. */
    private fun catalog(): List<CatalogEntry> =
        Json.parseToJsonElement(File(System.getProperty("component.definitions")).readText()).jsonObject["components"]!!.jsonArray
            .map { it.jsonObject }
            .map { entry ->
                CatalogEntry(
                    entry["a2uiComponent"]!!.jsonPrimitive.content,
                    entry["roleKey"]?.jsonPrimitive?.content == "foundation",
                    entry["platforms"]!!.jsonArray.map { it.jsonPrimitive.content }.toSet(),
                )
            }

    private fun listedOnCompose(foundation: Boolean): Set<String> =
        catalog().filter { it.foundation == foundation && "compose" in it.platforms }.map { it.wireName }.toSet()

    @Test fun builtInRegistryIsExactlyTheCatalogComposeList() {
        // The generated name list is checked against the catalog's `platforms`, and the renderer
        // table against the generated list, so none of the three can drift.
        assertEquals(listedOnCompose(foundation = false), atlasStaticComponents)
        assertEquals(atlasStaticComponents, atlasStaticRenderers.keys)
        assertTrue(atlasStaticComponents.intersect(foundationStaticComponents).isEmpty())
        assertEquals(foundationStaticComponents + atlasStaticComponents, builtInStaticComponents)
        assertTrue(atlasStaticComponents.size >= 16)
    }

    @Test fun aHostExtensionCannotReplaceABuiltInAtlasComponent() {
        val renderer = object : StaticComponentRenderer {
            @Composable override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {}
        }
        fun extension(name: String) = object : StaticRendererExtension {
            override val components = mapOf(name to renderer)
        }
        atlasStaticComponents.forEach { name ->
            val error = assertFailsWith<IllegalArgumentException> { mergeStaticExtensions(listOf(extension(name))) }
            assertEquals("Extension cannot replace built-in component $name", error.message)
        }
        // The Host extension capability stays for names outside the built-in set.
        assertEquals(setOf("host.card"), mergeStaticExtensions(listOf(extension("host.card"))).components.keys)
    }

    @Test fun foundationRecordsListComposeExactlyWhenFoundationRegistersThem() {
        // Foundation registers canonical names (`lp.chip`); the catalog uses wire names
        // (`LPChip_Default`). Foundation's published catalog maps one to the other.
        val canonical = Json.parseToJsonElement(File(System.getProperty("foundation.catalog")).readText()).jsonObject["components"]!!.jsonArray
            .map { it.jsonObject }
            .associate { it["wire_name"]!!.jsonPrimitive.content to it["name"]!!.jsonPrimitive.content }
        val records = catalog().filter { it.foundation }.map { it.wireName }
        assertTrue(records.all { it in canonical }, "Every Foundation record names a Foundation component")
        assertEquals(listedOnCompose(foundation = true), records.filter { canonical[it] in foundationStaticComponents }.toSet())
    }

    @Test fun chartsPreferTitleOverHeading() {
        val both = buildJsonObject { put("title", "Title"); put("heading", "Heading") }
        assertEquals("Title", headingText(both))
        assertEquals("Heading", headingText(both, headingFirst = true))
        assertEquals("Heading", headingText(buildJsonObject { put("heading", "Heading") }))
    }

    @Test fun stepFlowReadsRenamedItemFields() {
        val item = buildJsonObject { put("event", "Escalated"); put("at", "10:15"); put("phase", "done"); put("title", "Ignored") }
        val renamed = StepFields(buildJsonObject { put("titleField", "event"); put("detailField", "at"); put("stateField", "phase") })
        assertEquals(listOf("Escalated", "10:15", "done"), listOf(renamed.title(item), renamed.detail(item), renamed.state(item)))
        val defaults = StepFields(buildJsonObject {})
        assertEquals("Ignored", defaults.title(item))
        assertEquals(null, defaults.state(item))
        assertEquals(10, STEP_FLOW_MAX_STEPS)
    }

    @Test fun comparisonColumnIsNumericOnlyWhenEveryValueIsANumber() {
        val rows = Json.parseToJsonElement("""[
            {"label": "Search", "cells": [{"value": 12.4, "previous": 11.8}, {"value": "High"}, {"value": 310}, {"value": "3.1%"}, {"value": true}]},
            {"label": "Social", "cells": [{"value": 8.9}, {"value": "Low"}, {}, {"value": 2}]},
            {"label": "Email", "cells": [0, {"value": "Mid"}]}
        ]""").jsonArray.map { it.jsonObject }
        // A missing cell or value does not make a column textual; a numeric-looking string or a boolean does.
        assertEquals(listOf(true, false, true, false, false, false), numericColumns(rows, 6))
        assertEquals(listOf(false), numericColumns(emptyList(), 1))
    }

    @Test fun comparisonHeaderLinesUpWithTheValuesUnderIt() {
        // The Flow Report sample writes its amounts as text ("4,200", "−620"), so none of its
        // columns is numeric: the values are centred, and the header used to sit at the start.
        val rows = Json.parseToJsonElement("""[
            {"label": "Organic", "cells": [{"value": "4,200", "previous": "4,000"}, {"value": 2320}, {"value": "High"}]},
            {"label": "Paid ads", "cells": [{"value": "5,800"}, {"value": -620}, {"value": "Low"}]}
        ]""").jsonArray.map { it.jsonObject }
        val numeric = numericColumns(rows, 3)
        assertEquals(listOf(false, true, false), numeric)
        // One answer per column, used for the header and for every cell of that column.
        assertEquals(listOf(ColumnAlignment.Center, ColumnAlignment.End, ColumnAlignment.Center), (0..2).map { columnAlignment(numeric, it) })
        assertEquals(ColumnAlignment.Center, columnAlignment(numeric, 5))
        // End, not Right: Compose mirrors it in a right-to-left layout.
        assertEquals(Alignment.CenterEnd, ColumnAlignment.End.box)
        assertEquals(TextAlign.End, ColumnAlignment.End.text)
        assertEquals(TextAlign.Center, ColumnAlignment.Center.text)
    }

    @Test fun comparisonRowIsReadWithItsLabelAndPreviousValues() {
        val cells = Json.parseToJsonElement("""[{"value": 12400, "previous": 11800}, {"value": "High", "highlight": true}]""").jsonArray
        assertEquals("12,400", cellText(cells[0], "value"))
        assertEquals("11,800", cellText(cells[0], "previous"))
        assertNull(cellText(cells[1], "previous"))
        assertEquals("Search. Orders: 12,400, previous: 11,800. Fit: High", comparisonRowDescription("Search", listOf("Orders", "Fit"), cells))
    }

    @Test fun comparisonCellPrintsNumbersLikeAChartAndTextAsWritten() {
        val cells = Json.parseToJsonElement("""[-620, {"value": 1234.5678}, {"value": "12000"}, {"value": "3.1%"}, {"value": true}, {"value": ""}, 0]""").jsonArray
        assertEquals(listOf("\u2212620", "1,234.5678", "12000", "3.1%", "true", null, "0"), cells.map { cellText(it, "value") })
        // A bare scalar cell has no previous value.
        assertNull(cellText(cells[0], "previous"))
    }

    @Test fun comparisonCellTakesOneOfTheSixChipTones() {
        assertEquals(listOf("default", "accent", "info", "positive", "warning", "danger"), CELL_TONES)
        val cells = Json.parseToJsonElement("""[
            {"value": "Submitted", "tone": "positive"}, {"value": "Missing", "tone": "danger", "highlight": true},
            {"value": "Planned", "tone": "default"}, {"value": "Exited", "tone": "success"}, {"value": "Paused", "tone": "neutral"},
            {"value": "Forecast", "tone": 3}, {"value": "Actual"}, "Plain"
        ]""").jsonArray
        // An unknown tone (the old `neutral` too), a bare scalar cell and a cell without one are drawn without a tone.
        assertEquals(listOf("positive", "danger", "default", null, null, null, null, null), cells.map { cellTone(it) })
        // The words stay the cell's text, so the row read to TalkBack still names the state.
        assertEquals("Harbor. Data: Submitted. Status: Missing", comparisonRowDescription("Harbor", listOf("Data", "Status"), JsonArray(cells.take(2))))
        val colors = LittlePressColors(Color.White, Color.White, Color.White, Color.Black, Color.Gray, Color.Red, Color.LightGray, Color.Red, Color.White)
        // The chip tone tokens from the visual contract; default is the outlined, muted chip.
        assertEquals(Color(0xFF175B37), cellToneColors("positive", colors).foreground)
        assertEquals(Color(0xFFFFF0EE), cellToneColors("danger", colors).background)
        assertEquals(Color(0xFF174A91), cellToneColors("info", colors).foreground)
        assertEquals(Color(0xFF754006), cellToneColors("warning", colors).foreground)
        assertEquals(Color.Red, cellToneColors("accent", colors).foreground)
        assertEquals(Color.Gray, cellToneColors("default", colors).foreground)
        assertEquals(Color.LightGray, cellToneColors("default", colors).border)
    }

    @Test fun comparisonColumnUnitIsDrawnUnderTheLabelAndReadWithIt() {
        val columns = Json.parseToJsonElement("""[{"label": "Revenue", "unit": "SGD"}, {"label": "Status"}, {"label": "Margin", "unit": ""}, {"label": "Days", "unit": 3}]""")
            .jsonArray.map { it.jsonObject }
        assertEquals(listOf("SGD", null, null, null), columns.map { columnUnit(it) })
        assertEquals("Revenue (SGD)", columnHeaderText("Revenue", "SGD"))
        assertEquals("Status", columnHeaderText("Status", null))
        val cells = Json.parseToJsonElement("""[{"value": 12400, "previous": 11800}, {"value": "Missing", "tone": "danger"}]""").jsonArray
        assertEquals(
            "Harbor. Revenue (SGD): 12,400, previous: 11,800. Status: Missing",
            comparisonRowDescription("Harbor", listOf(columnHeaderText("Revenue", "SGD"), "Status"), cells),
        )
    }

    @Test fun metricValuePrintsNumbersLikeAChartAndTextAsWritten() {
        val items = Json.parseToJsonElement("""[{"value": 1284}, {"value": -98}, {"value": "$48.2k"}, {"value": "0.03%"}, {}]""").jsonArray.map { it.jsonObject }
        assertEquals(listOf("1,284", "\u221298", "$48.2k", "0.03%", "-"), items.map { metricValue(it) })
    }

    @Test fun noAutomaticDiscoveryResource() {
        assertNull(javaClass.classLoader.getResource("META-INF/services/ai.littlepress.sdk.compose.a2ui.StaticRendererExtension"))
    }
}
