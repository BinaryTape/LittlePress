package ai.littlepress.demo

import ai.littlepress.sdk.compose.a2ui.StaticCalculationFieldCheck
import ai.littlepress.sdk.runtime.CalculationFailure
import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.WidgetSurfaceDecoder
import ai.littlepress.sdk.runtime.WidgetSurfaceState
import ai.littlepress.sdk.runtime.text
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.security.MessageDigest

/**
 * The packaged `interactive-quote` preset through the same decoder `LittlePressWidgetSurface` uses:
 * the quantity and discount the user edits change the original price, saving and total on the
 * device. `WidgetPresetSmokeTest` (instrumented) types into the drawn field.
 */
class InteractiveQuotePresetTest {
    private val presets = File("src/main/assets/presets")
    private val index = Json.parseToJsonElement(File(presets, "index.json").readText()).jsonObject
    private val entries = index.getValue("entries").jsonArray.map { it.jsonObject }

    private fun quote(): WidgetSurfaceState {
        val entry = entries.single { it.getValue("id").jsonPrimitive.content == "interactive-quote" }
        val bytes = File(presets, entry.getValue("assetPath").jsonPrimitive.content.removePrefix("presets/")).readBytes()
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
        assertEquals(entry.getValue("sha256").jsonPrimitive.content, digest)
        return WidgetSurfaceDecoder.decode(bytes.decodeToString(), StaticCalculationFieldCheck)
    }

    private fun WidgetSurfaceState.amounts(): List<String?> {
        val nodes = mutableMapOf<String, StaticNode>()
        fun visit(node: StaticNode) { nodes[node.sourceId] = node; node.children.forEach(::visit) }
        visit(surface.root)
        return listOf("stat_08", "stat_09", "stat_10").map { id ->
            val value = nodes.getValue(id).props["value"]
            CalculationFailure.from(value)?.let { "— ${it.code}" } ?: nodes.getValue(id).props.text("value")
        }
    }

    @Test fun theSampleShipsEveryWebPresetIncludingTheQuote() {
        assertEquals(46, entries.size)
        assertTrue(entries.any { it.getValue("id").jsonPrimitive.content == "interactive-quote" })
    }

    @Test fun editingTheQuantityAndDiscountRecalculatesTheQuote() {
        var quote = quote()
        assertEquals(listOf("CNY 290.00", "CNY 0.00", "CNY 290.00"), quote.amounts())
        quote = quote.update("/data/v2", JsonPrimitive("20"))
        assertEquals(listOf("CNY 580.00", "CNY 0.00", "CNY 580.00"), quote.amounts())
        quote = quote.update("/data/v3", JsonPrimitive("9000"))
        assertEquals(listOf("CNY 580.00", "CNY 58.00", "CNY 522.00"), quote.amounts())
    }

    @Test fun anInvalidQuantityMakesEveryDependentAmountUnavailableUntilItIsFixed() {
        var quote = quote().update("/data/v2", JsonPrimitive("0"))
        assertEquals(List(3) { "— invalid_input" }, quote.amounts())
        quote = quote.update("/data/v2", JsonPrimitive("20"))
        assertEquals(listOf("CNY 580.00", "CNY 0.00", "CNY 580.00"), quote.amounts())
    }
}
