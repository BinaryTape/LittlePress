@file:OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
package ai.littlepress.preview

import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import ai.littlepress.sdk.compose.a2ui.StaticA2uiSurface
import ai.littlepress.sdk.compose.a2ui.WidgetThemeMode
import ai.littlepress.sdk.export.ActionOutcome
import ai.littlepress.sdk.export.WidgetAction
import ai.littlepress.sdk.export.WidgetActionHandler
import ai.littlepress.sdk.export.WidgetActionInvocation
import androidx.compose.ui.input.pointer.PointerButton
import androidx.compose.ui.input.pointer.PointerEventType
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import ai.littlepress.sdk.runtime.*
import androidx.compose.ui.ImageComposeScene
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import org.jetbrains.skia.Bitmap
import java.awt.EventQueue
import kotlin.math.abs
import kotlin.test.*
import kotlinx.serialization.json.*

/**
 * Typeset formulas drawn by the Compose renderer through the public surface: ink in the text
 * colour of the theme, TeX as what TalkBack reads, an inline formula's baseline on the text's at
 * 100% and 200% text size, and a formula wider than the line kept inside it.
 */
class MathPreviewTest {
    // `x`: a filled box, so every drawn pixel of it is ink in the formula's colour.
    private val glyphs = buildJsonObject { put("Math-Italic.78", "f M 0 -0.43 L 0.57 -0.43 L 0.57 0 L 0 0 Z") }
    private fun geometry(width: Double = 0.57, height: Double = 0.43, depth: Double = 0.0, paths: String = "g Math-Italic.78 0 $height") = buildJsonObject {
        put("width", width); put("height", height); put("depth", depth); put("paths", paths)
        put("glyphs", buildJsonObject { put("path", "/answer/glyphs") })
    }
    private val tall = geometry(width = 2.0, height = 1.01, depth = 0.345, paths = "f M 0 0 L 2 0 L 2 1.355 L 0 1.355 Z")

    private fun decode(components: List<JsonObject>, mode: String = "light", withGlyphs: Boolean = true): StaticSurface =
        StaticSurfaceDecoder.decode(bundle(components, mode, withGlyphs))

    private fun bundle(components: List<JsonObject>, mode: String = "light", withGlyphs: Boolean = true): String = buildJsonObject {
        put("surface_id", "math"); put("catalog", buildJsonObject { put("id", "base") })
        put("protocol", buildJsonObject {
            put("version", "v1.0"); put("schema", "agent_to_renderer")
            put("schema_commit", "05437cb7283a5f6e09eec4c4cd627d3f88072e48"); put("media_type", "application/a2ui+json")
        })
        put("messages", buildJsonArray { add(buildJsonObject {
            put("version", "v1.0"); put("createSurface", buildJsonObject {
                put("surfaceId", "math"); put("catalogId", "base")
                put("metadata", buildJsonObject { put("extensions", buildJsonObject { put("littlepress", buildJsonObject { put("mode", mode) }) }) })
                put("components", JsonArray(listOf(buildJsonObject {
                    put("id", "root"); put("component", "LPStack_Default"); put("axis", "vertical")
                    put("children", JsonArray(components.map { JsonPrimitive(it.getValue("id").jsonPrimitive.content) }))
                }) + components))
                put("dataModel", if (withGlyphs) buildJsonObject { put("answer", buildJsonObject { put("glyphs", glyphs) }) } else buildJsonObject {})
            })
        }) })
    }.toString()

    private fun block(tex: String, geometry: JsonObject) = buildJsonObject {
        put("id", "m"); put("component", "LPMath_Default"); put("tex", tex); put("geometry", geometry)
    }
    private fun paragraph(vararg spans: JsonObject) = buildJsonObject {
        put("id", "p"); put("component", "LPRichText_Default"); put("role", "body"); put("content", JsonArray(spans.toList()))
    }
    private fun text(value: String) = buildJsonObject { put("text", value) }
    private fun math(tex: String, geometry: JsonObject) = buildJsonObject {
        put("text", "$$tex$"); put("math", buildJsonObject { put("tex", tex); put("geometry", geometry) })
    }

    private class Shot(val colours: Set<Int>, val nodes: List<SemanticsNode>)

    private fun shoot(surface: StaticSurface, density: Density = Density(2f), width: Int = 640): Shot {
        lateinit var shot: Shot
        EventQueue.invokeAndWait {
            val scene = ImageComposeScene(width, 800, density) { StaticA2uiSurface(surface) }
            try {
                scene.render(0L).close()
                val image = scene.render(16_000_000L)
                val bitmap = Bitmap.makeFromImage(image)
                val colours = buildSet { for (y in 0 until bitmap.height) for (x in 0 until bitmap.width) add(bitmap.getColor(x, y) and 0xFFFFFF) }
                image.close()
                fun descendants(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::descendants)
                shot = Shot(colours, scene.semanticsOwners.flatMap { descendants(it.rootSemanticsNode) })
            } finally { scene.close() }
        }
        return shot
    }

    private fun layouts(shot: Shot): List<TextLayoutResult> = shot.nodes.filter { it.config.contains(SemanticsActions.GetTextLayoutResult) }.flatMap { node ->
        mutableListOf<TextLayoutResult>().also { node.config[SemanticsActions.GetTextLayoutResult].action?.invoke(it) }
    }

    @Test fun aBlockFormulaIsInkInTheTextColourAndReadsAsItsTex() {
        for ((mode, ink, other) in listOf(Triple("light", 0x171717, 0xF2F2F3), Triple("dark", 0xF2F2F3, 0x171717))) {
            val shot = shoot(decode(listOf(block("x", geometry())), mode))
            assertTrue(ink in shot.colours, "$mode: the formula is drawn in the primary text colour")
            assertFalse(other in shot.colours, "$mode: no ink in the other theme's colour")
            val labels = shot.nodes.flatMap { it.config.getOrElse(SemanticsProperties.ContentDescription) { emptyList() } }
            assertTrue("x" in labels, "$mode: TalkBack reads the TeX ($labels)")
        }
        // Without its glyph dictionary the formula shows its TeX source as text.
        val bare = shoot(decode(listOf(block("x", geometry())), withGlyphs = false))
        assertTrue(layouts(bare).any { it.layoutInput.text.text == "x" })
    }

    @Test fun anInlineFormulaIsInkInTheParagraphColour() {
        for ((mode, ink) in listOf("light" to 0x444444, "dark" to 0xC7C7CC)) {
            val shot = shoot(decode(listOf(paragraph(math("x", geometry()))), mode))
            assertTrue(ink in shot.colours, "$mode: the inline formula is drawn in the paragraph's colour")
        }
    }

    @Test fun anInlineFormulaSitsOnTheBaselineAtEveryTextSize() {
        for (fontScale in listOf(1f, 2f)) {
            val surface = decode(listOf(paragraph(text("H "), math("t", tall), text(" H, and the next line wraps under it all the same"))))
            val layout = layouts(shoot(surface, Density(2f, fontScale), width = 400)).single()
            assertTrue(layout.layoutInput.text.text.startsWith("H t"), "the text reads the TeX: ${layout.layoutInput.text.text}")
            val box = layout.placeholderRects.first()!!
            val baseline = layout.getLineBaseline(0)
            assertTrue(abs(box.bottom - baseline) < 0.01f, "$fontScale: placeholder bottom ${box.bottom} on baseline $baseline")
            // The formula's line reaches under its depth (0.345 em + 0.12 em room, at 1.21 x), and the
            // line below starts where it ends. Skia rounds each line's top and bottom to whole pixels on
            // its own, so with some host fonts (DejaVu Sans on Linux) the next top reads 1 px higher.
            val fontPx = 15f * 2f * fontScale
            val depthPx = (0.345f + 0.12f) * 1.21f * fontPx
            assertTrue(layout.lineCount > 1)
            assertTrue(layout.getLineBottom(0) >= baseline + depthPx - 0.5f, "$fontScale: line bottom ${layout.getLineBottom(0)} under ${baseline + depthPx}")
            assertTrue(layout.getLineTop(1) >= layout.getLineBottom(0) - 1f, "$fontScale: next line ${layout.getLineTop(1)} after ${layout.getLineBottom(0)}")
        }
    }

    @Test fun aFormulaWiderThanTheLineStaysInsideIt() {
        val wide = geometry(width = 30.0, paths = List(40) { "g Math-Italic.78 ${it * 0.7} 0.43" }.joinToString("|"))
        val layout = layouts(shoot(decode(listOf(paragraph(text("A "), math("w", wide), text(" B")))), width = 400)).single()
        assertTrue(layout.placeholderRects.first()!!.width <= layout.size.width + 0.5f, "${layout.placeholderRects.first()} in ${layout.size}")
    }

    private fun link(span: JsonObject) = JsonObject(span + ("action" to buildJsonObject {
        put("functionCall", buildJsonObject { put("call", "openUrl"); put("args", buildJsonObject { put("url", "https://example.test/reference") }) })
    }))

    @Test fun aTapOnAFormulaInALinkOpensTheLink() {
        // `[$x$](url)` alone, and `[公式 $x$](url)` with words: a tap on the formula opens the link,
        // once. `y_i^2` (as the compiler typesets it: 0.926 em wide, 0.259 em deep) reaches below the
        // text's descent, so a strut follows it, and its TeX is longer than one character, which
        // Skia's link area for the placeholder misses: a tap on its middle or on its depth opens it.
        val deep = geometry(width = 0.926, height = 0.814, depth = 0.259, paths = "g Math-Italic.78 0 0.814|f M 0.5 0.814 L 0.9 0.814 L 0.9 1.07 L 0.5 1.07 Z")
        val cases = listOf(
            listOf(text("see "), link(math("x", geometry(width = 3.0)))) to "x",
            listOf(link(text("公式 ")), link(math("x", geometry(width = 3.0)))) to "x",
            listOf(text(", or try "), link(math("y_i^2", deep))) to "y_i^2",
            listOf(link(text("formula ")), link(math("x^2", geometry(width = 0.972, height = 0.814))), text(", or try "), link(math("y_i^2", deep))) to "y_i^2",
            listOf(link(text("公式 ")), link(math("y_i^2", deep)), text(" after")) to "y_i^2",
        )
        for ((spans, tex) in cases) for (where in listOf("middle", "depth")) {
            val received = mutableListOf<WidgetAction>()
            val handler = object : WidgetActionHandler {
                override fun canHandle(action: WidgetAction): Boolean = true
                override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> {
                    received += invocation.action
                    return CompletableFuture.completedFuture(ActionOutcome.Succeeded("Opened."))
                }
            }
            EventQueue.invokeAndWait {
                val scene = ImageComposeScene(400, 400, Density(1f)) {
                    LittlePressWidgetSurface(bundle(listOf(paragraph(*spans.toTypedArray()))), themeMode = WidgetThemeMode.Light, actionHandler = handler)
                }
                try {
                    repeat(6) { scene.render((it + 1) * 50_000_000L).close() }
                    fun descendants(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::descendants)
                    val node = scene.semanticsOwners.flatMap { descendants(it.rootSemanticsNode) }.first { it.config.contains(SemanticsActions.GetTextLayoutResult) }
                    val layout = mutableListOf<TextLayoutResult>().also { node.config[SemanticsActions.GetTextLayoutResult].action?.invoke(it) }.single()
                    val text = layout.layoutInput.text
                    // The last link's text is the formula's TeX, so TalkBack reads it.
                    val link = text.getLinkAnnotations(0, text.length).last()
                    assertTrue(text.text.substring(link.start, link.end).trimEnd('\u2060').endsWith(tex), text.text)
                    // The last formula's box (not a zero-width strut).
                    val box = layout.placeholderRects.filterNotNull().last { it.width > 0.5f }
                    val depthPx = if (tex == "y_i^2") 0.259f * 1.21f * 15f else 0f
                    val point = if (where == "middle") box.center else androidx.compose.ui.geometry.Offset(box.center.x, box.bottom + depthPx * 0.6f)
                    val at = node.boundsInRoot.topLeft + point
                    scene.sendPointerEvent(PointerEventType.Move, at)
                    scene.sendPointerEvent(PointerEventType.Press, at, button = PointerButton.Primary)
                    scene.sendPointerEvent(PointerEventType.Release, at, button = PointerButton.Primary)
                    scene.render(1_000_000_000L).close()
                } finally { scene.close() }
            }
            if (where == "depth" && tex == "x") continue
            assertEquals(listOf("openUrl"), received.map { it.name }, "$spans at $where")
            assertEquals("https://example.test/reference", received.single().payload["url"]?.jsonPrimitive?.content)
        }
    }

    @Test fun aTableColumnTakesTheWidthAFormulaIsDrawnAt() {
        // `w` is one letter of TeX but 6 em wide drawn: the column fits the drawn formula on one line.
        val formula = math("w", geometry(width = 6.0, paths = List(8) { "g Math-Italic.78 ${it * 0.7} 0.43" }.joinToString("|")))
        val table = buildJsonObject {
            put("id", "t"); put("component", "LPTable_Default")
            put("columns", buildJsonArray { add(buildJsonObject { put("align", "start") }); add(buildJsonObject { put("align", "start") }) })
            put("rows", buildJsonArray { add(buildJsonArray {
                add(buildJsonObject { put("content", buildJsonArray { add(formula) }) })
                add(buildJsonObject { put("content", buildJsonArray { add(text("A long description that wraps onto more than one line in a narrow table")) }) })
            }) })
        }
        val layout = layouts(shoot(decode(listOf(table)), width = 640)).first { it.placeholderRects.isNotEmpty() }
        assertEquals("w", layout.layoutInput.text.text)
        assertEquals(1, layout.lineCount)
        assertTrue(layout.placeholderRects.single()!!.right <= layout.size.width + 0.5f, "${layout.placeholderRects.single()} in ${layout.size}")
    }

    @Test fun aFormulaWiderThanItsCellScrollsInsideItToItsEnd() {
        // 40 em of formula in the middle of three columns at 300 dp: the column stops at its cap and
        // the formula scrolls inside the cell, all the way to its last term.
        val wide = geometry(width = 40.0, paths = List(66) { "g Math-Italic.78 ${it * 0.6} 0.43" }.joinToString("|"))
        val cell = { spans: List<JsonObject> -> buildJsonObject { put("content", JsonArray(spans)) } }
        val table = buildJsonObject {
            put("id", "t"); put("component", "LPTable_Default")
            put("columns", buildJsonArray { repeat(3) { add(buildJsonObject { put("align", "start") }) } })
            put("rows", buildJsonArray { add(buildJsonArray {
                add(cell(listOf(text("和")))); add(cell(listOf(math("s", wide)))); add(cell(listOf(text("21 项"))))
            }) })
        }
        lateinit var range: androidx.compose.ui.semantics.ScrollAxisRange
        var viewport = 0f
        var end = 0f
        EventQueue.invokeAndWait {
            val scene = ImageComposeScene(300, 600, Density(1f)) { StaticA2uiSurface(decode(listOf(table))) }
            try {
                scene.render(0L).close(); scene.render(16_000_000L).close()
                fun descendants(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::descendants)
                val nodes = scene.semanticsOwners.flatMap { descendants(it.rootSemanticsNode) }
                val layout = layouts(Shot(emptySet(), nodes)).first { it.placeholderRects.isNotEmpty() }
                // The scroll region is the formula's placeholder: as wide as the cell's text (a 280 dp
                // column less its padding), not the formula.
                viewport = layout.placeholderRects.single()!!.width
                assertTrue(viewport <= layout.size.width + 0.5f && viewport <= 256.5f, "the formula keeps inside its cell ($viewport)")
                // The innermost horizontal scroller: the formula's, inside the table's.
                val scroller = nodes.filter { it.config.contains(SemanticsProperties.HorizontalScrollAxisRange) }
                    .minBy { it.boundsInRoot.width }
                range = scroller.config[SemanticsProperties.HorizontalScrollAxisRange]
                assertTrue(scroller.config[SemanticsActions.ScrollBy].action!!.invoke(10_000f, 0f))
                repeat(10) { scene.render((it + 2) * 16_000_000L).close() }
                end = range.value()
            } finally { scene.close() }
        }
        val formulaPx = (40 + 2 * 0.15f) * 1.21f * 14f
        assertTrue(range.maxValue() + viewport >= formulaPx - 1f, "scrolls ${range.maxValue()} + $viewport over $formulaPx")
        assertEquals(range.maxValue(), end, "scrolled to the formula's last term")
    }

    @Test fun aFormulaInALinkIsUnderlinedBelowItsInk() {
        // A filled box from the formula's top to its baseline: its ink stops at the baseline, so the
        // gap above the underline is clear and the underline is the only ink below it.
        val box = { depth: Double -> geometry(width = 3.0, height = 0.43, depth = depth, paths = "f M 0 0 L 3 0 L 3 0.43 L 0 0.43 Z") }
        for (depth in listOf(0.0, 0.259)) for (linked in listOf(true, false)) {
            val formula = math("x", box(depth)).let { if (linked) link(it) else it }
            lateinit var bitmap: Bitmap
            lateinit var layout: TextLayoutResult
            var origin = androidx.compose.ui.geometry.Offset.Zero
            EventQueue.invokeAndWait {
                val scene = ImageComposeScene(400, 300, Density(2f)) { StaticA2uiSurface(decode(listOf(paragraph(text("see "), formula, text(" here"))))) }
                try {
                    scene.render(0L).close()
                    val image = scene.render(16_000_000L)
                    bitmap = Bitmap.makeFromImage(image)
                    image.close()
                    fun descendants(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::descendants)
                    val node = scene.semanticsOwners.flatMap { descendants(it.rootSemanticsNode) }.first { it.config.contains(SemanticsActions.GetTextLayoutResult) }
                    layout = mutableListOf<TextLayoutResult>().also { node.config[SemanticsActions.GetTextLayoutResult].action?.invoke(it) }.single()
                    origin = node.boundsInRoot.topLeft
                } finally { scene.close() }
            }
            val rect = layout.placeholderRects.first()!!
            val em = 15f * 2f * 1.21f
            val baseline = origin.y + rect.bottom
            val bar = baseline + ((maxOf(depth.toFloat(), 0.2f / 1.21f) + 0.06f) * em)
            fun inked(y: Float) = (0 until (rect.width.toInt() - 4)).count { x ->
                val colour = bitmap.getColor((origin.x + rect.left).toInt() + 2 + x, y.toInt())
                (colour and 0xFF) < 0x80
            }
            val width = rect.width.toInt() - 4
            if (linked) {
                assertTrue(inked(bar + 0.06f / 1.21f * em / 2) >= width * 0.9, "depth $depth: underline across the formula")
            } else {
                assertEquals(0, inked(bar + 0.06f / 1.21f * em / 2), "depth $depth: no underline outside a link")
            }
            // The gap between the ink (ending at the baseline here) and the underline is clear.
            assertEquals(0, inked(baseline + 2f + ((bar - baseline - 2f) / 2f)), "depth $depth linked $linked: a gap above the underline")
        }
    }
}
