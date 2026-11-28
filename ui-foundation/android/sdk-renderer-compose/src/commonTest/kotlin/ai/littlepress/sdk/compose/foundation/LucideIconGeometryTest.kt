package ai.littlepress.sdk.compose.foundation

import androidx.compose.ui.graphics.vector.PathNode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * The table is generated from the pinned lucide-react package, the same run that
 * writes the Web, SwiftUI and catalog copies. These checks cover every icon, so a
 * malformed command string or a broken alias fails here rather than as one missing
 * glyph in a preview. They mirror `LucideIconTests.swift`.
 */
class LucideIconGeometryTest {
    @Test
    fun everyBundledIconParsesIntoDrawableGeometry() {
        assertEquals("1.33.0", LittlePressLucideIcons.lucideVersion)
        assertEquals(1_776, LittlePressLucideIcons.encoded.size)
        // Endpoints stay inside the viewBox; cubic control points may sit outside it.
        fun inside(x: Float, y: Float) = x in -0.5f..24.5f && y in -0.5f..24.5f
        LittlePressLucideIcons.encoded.forEach { (name, encoded) ->
            val elements = LittlePressLucideIcons.parse(encoded)
            assertEquals(encoded.split('|').size, elements.size, "$name dropped an element while parsing")
            elements.forEach { element ->
                assertTrue(element.path.isNotEmpty(), "$name has an empty path")
                element.path.forEach { node ->
                    when (node) {
                        is PathNode.MoveTo -> assertTrue(inside(node.x, node.y), "$name moves outside the box")
                        is PathNode.LineTo -> assertTrue(inside(node.x, node.y), "$name draws outside the box")
                        is PathNode.CurveTo -> assertTrue(inside(node.x3, node.y3), "$name curves outside the box")
                        PathNode.Close -> Unit
                        else -> error("$name produced an unexpected command $node")
                    }
                }
            }
        }
    }

    @Test
    fun everyNameTheCatalogAcceptsResolves() {
        // lp.icon accepts every canonical name plus every alias: 1,776 + 258 = 2,034.
        assertEquals(2_034, LittlePressLucideIcons.encoded.size + LucideIconGeometry.aliases.size)
        LucideIconGeometry.aliases.forEach { (alias, canonical) ->
            assertNotEquals(alias, canonical)
            assertNotNull(LittlePressLucideIcons.encoded[canonical], "$alias points at missing $canonical")
            assertNull(LittlePressLucideIcons.encoded[alias], "$alias is both alias and canonical")
        }
        assertEquals("house", LittlePressLucideIcons.canonicalName("home"))
        assertEquals("funnel", LittlePressLucideIcons.canonicalName("filter"))
        assertNull(LittlePressLucideIcons.canonicalName("not-a-lucide-icon"))
        // Names Compose used to miss because only 31 were registered.
        listOf("hospital", "ticket", "badge-check", "chart-scatter", "house").forEach {
            assertNotNull(LittlePressLucideIcons.vector(it), "$it does not draw")
        }
    }

    @Test
    fun filledElementsAreTheUpstreamDots() {
        val filled = LittlePressLucideIcons.encoded.values.flatMap { it.split('|') }.count { it.startsWith("f ") }
        assertEquals(19, filled)
        assertTrue(LittlePressLucideIcons.elements("chart-scatter")!!.any { it.filled })
        assertFalse(LittlePressLucideIcons.elements("hospital")!!.any { it.filled })
    }
}
