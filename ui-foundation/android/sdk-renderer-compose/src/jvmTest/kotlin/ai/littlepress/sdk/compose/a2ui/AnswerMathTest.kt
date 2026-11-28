package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.WidgetSurfaceDecoder
import ai.littlepress.sdk.runtime.string
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.PathNode
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.unit.em
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * Typeset formulas (`AnswerMath.kt`): the geometry is checked as strictly as Web's `math.tsx`, a
 * glyph outline is parsed once, a formula that cannot be drawn falls back to its TeX source, and
 * the TeX is what TalkBack reads. The fixture is the shared `answer-blocks.json`.
 */
class AnswerMathTest {
    private val fixture = Json.parseToJsonElement(
        checkNotNull(javaClass.classLoader.getResourceAsStream("answer-blocks.json")).bufferedReader().use { it.readText() },
    ).jsonObject
    private val surface = WidgetSurfaceDecoder.decode(artifact(fixture.getValue("messages").jsonArray)).surface
    private val glyphs = surface.mathGlyphs
    private val dictionary = glyphs.getValue("/answer/glyphs")

    private fun geometry(paths: String, width: Double = 2.0, height: Double = 0.8, depth: Double = 0.2) = buildJsonObject {
        put("width", width); put("height", height); put("depth", depth); put("paths", paths)
        putJsonObject("glyphs") { put("path", "/answer/glyphs") }
    }

    @Test
    fun aFilledPathIsReadInEmAndAGlyphIsPlacedAndScaled() {
        val formula = assertNotNull(answerFormula("x", geometry("f M 0 0 L 1 0 C 1 0.5 0.5 1 0 1 Z|g Math-Italic.6e 0.5 0.75 0.7"), glyphs))
        assertEquals(2, formula.elements.size)
        val fill = formula.elements[0]
        assertEquals(listOf(PathNode.MoveTo(0f, 0f), PathNode.LineTo(1f, 0f), PathNode.CurveTo(1f, 0.5f, 0.5f, 1f, 0f, 1f), PathNode.Close), fill.nodes)
        assertEquals(Triple(0f, 0f, 1f), Triple(fill.x, fill.y, fill.scale))
        val glyph = formula.elements[1]
        assertEquals(Triple(0.5f, 0.75f, 0.7f), Triple(glyph.x, glyph.y, glyph.scale))
        assertEquals(answerMathFill(dictionary.string("Math-Italic.6e")!!), glyph.nodes)
        // Without a scale the glyph is drawn at 1.
        assertEquals(1f, answerFormula("x", geometry("g Math-Italic.6e 0 0.43"), glyphs)!!.elements.single().scale)
    }

    @Test
    fun eachGlyphOutlineIsParsedOnce() {
        val before = AnswerMathOutlines.parsed
        val paths = List(20) { "g Main-Regular.31 ${it * 0.5} 0.7" }.joinToString("|")
        repeat(3) { assertNotNull(answerFormula("1", geometry(paths), glyphs)) }
        assertTrue(AnswerMathOutlines.parsed - before <= 1, "parsed ${AnswerMathOutlines.parsed - before} times")
    }

    @Test
    fun anythingMalformedOrMissingDrawsNothing() {
        val good = "g Math-Italic.6e 0 0.43"
        for ((label, value) in listOf(
            "no geometry" to null,
            "a quadratic command" to geometry("f M 0 0 L 1 0 Q 1 1 0 1 Z"),
            "markup" to geometry("<path d=\"M0 0\"/>"),
            "a number in exponent form" to geometry("f M 1e2 0 L 1 0 L 1 1 Z"),
            "a missing coordinate" to geometry("f M 0 0 L 1 Z"),
            "an unknown glyph id" to geometry("g Math-Italic.7a 0 0.43"),
            "a malformed glyph id" to geometry("g ../etc 0 0.43"),
            "extra arguments" to geometry("g Math-Italic.6e 0 0.43 1 2"),
            "no paths" to geometry(""),
            "a box wider than 200 em" to geometry(good, width = 201.0),
            "no height" to geometry(good, height = 0.0, depth = 0.0),
        )) assertNull(answerFormula("n", value, glyphs), label)
        assertNull(answerFormula("n", geometry(good), emptyMap()), "no glyph dictionary")
        assertNull(answerFormula("", geometry(good), glyphs), "no TeX")
        val nan = JsonObject(geometry(good) + ("width" to JsonPrimitive(Double.NaN)))
        assertNull(answerFormula("n", nan, glyphs), "NaN width")
        val text = JsonObject(geometry(good) + ("width" to JsonPrimitive("2")))
        assertNull(answerFormula("n", text, glyphs), "width as a string")
    }

    @Test
    fun theFixtureFormulasAreDrawnAndReadAsTheirTex() {
        val expect = fixture.getValue("expect").jsonObject
        for ((id, value) in expect.getValue("math").jsonObject) {
            val node = checkNotNull(surface.root.find(id))
            val formula = assertNotNull(answerFormula(node.props.string("tex"), node.props["geometry"], glyphs), id)
            assertEquals(value.jsonObject.getValue("accessibilityLabel").jsonPrimitive.content, formula.tex)
        }
        for ((id, value) in expect.getValue("inlineMath").jsonObject) {
            val content = checkNotNull(surface.root.find(id)).props["content"] as JsonArray
            val formulas = answerInlineFormulas(content, glyphs)
            val texts = value.jsonArray.map { it.jsonPrimitive.content }
            assertEquals(texts, formulas.byIndex.values.map { it.tex })
            // The text holds each formula's TeX (what TalkBack reads and a copy takes) in its placeholder.
            val drawn = answerAnnotatedString(content, Color.Gray, Color.Red, formulas = formulas)
            assertEquals("月利率 r = 0.031 / 12，n 是还款月数。", drawn.text)
            // Without the glyph dictionary the spans show their source as written.
            assertEquals(fixture.getValue("expect").jsonObject.getValue("richText").jsonObject.getValue(id).jsonObject.getValue("text").jsonPrimitive.content,
                answerAnnotatedString(content, Color.Gray, Color.Red, formulas = answerInlineFormulas(content, emptyMap())).text)
        }
    }

    @Test
    fun anInlineFormulaStandsOnTheBaselineAndKeepsRoomForItsDepth() {
        val content = surface.root.find("b12")!!.props["content"] as JsonArray
        val formula = answerInlineFormulas(content, glyphs).byIndex.getValue(1)
        // Text with a 0.25 em descent: r = 0.031 / 12 reaches (0.25 + 0.12) x 1.21 below the baseline.
        val formulas = answerInlineFormulas(content, glyphs, AnswerTextMetrics(ascent = 0.9f, descent = 0.25f))
        val placeholder = formulas.placeholder(formula)
        assertEquals(PlaceholderVerticalAlign.AboveBaseline, placeholder.placeholderVerticalAlign)
        assertEquals((0.75f + ANSWER_MATH_INK_ALLOWANCE_EM) * ANSWER_MATH_SCALE, placeholder.height.value, 1e-5f)
        assertEquals(formula.width * ANSWER_MATH_SCALE, placeholder.width.value, 1e-5f)
        val strut = assertNotNull(formulas.strut(1))
        assertEquals(PlaceholderVerticalAlign.TextTop, strut.placeholderVerticalAlign)
        assertEquals(0.9f + (0.25f + ANSWER_MATH_INK_ALLOWANCE_EM) * ANSWER_MATH_SCALE, strut.height.value, 1e-5f)
        assertEquals(0f.em, strut.width)
        // `n` has no depth: the text's own descent holds the room below it.
        assertNull(formulas.strut(3))
        // The placeholders sit where the text puts the formulas, the strut right after its formula.
        val text = answerAnnotatedString(content, Color.Gray, Color.Red, formulas = formulas)
        val ranges = answerFormulaRanges(content, formulas)
        assertEquals(listOf("r = 0.031 / 12", ANSWER_WORD_JOINER, "n"), ranges.map { text.text.substring(it.start, it.end) })
        // A formula wider than the line takes the line's width and scrolls inside it.
        val narrow = answerInlineFormulas(content, glyphs, lineWidth = 3f)
        assertTrue(narrow.scrolls(formula))
        assertEquals(3f, narrow.placeholder(formula).width.value)
        assertTrue(!narrow.scrolls(narrow.byIndex.getValue(3)))
    }

    @Test
    fun aFormulaInALinkIsPartOfTheLink() {
        val url = buildJsonObject { putJsonObject("functionCall") { put("call", "openUrl"); putJsonObject("args") { put("url", "https://example.test/reference") } } }
        val other = buildJsonObject { putJsonObject("functionCall") { put("call", "openUrl"); putJsonObject("args") { put("url", "https://example.test/other") } } }
        fun math(action: JsonObject?) = buildJsonObject {
            put("text", "\$n\$"); action?.let { put("action", it) }
            putJsonObject("math") { put("tex", "n"); put("geometry", geometry("g Math-Italic.6e 0 0.43", width = 0.6, height = 0.431, depth = 0.0)) }
        }
        fun text(value: String, action: JsonObject? = null) = buildJsonObject { put("text", value); action?.let { put("action", it) } }
        val opened = mutableListOf<String>()
        // As the surface binds them: a key runs when its span declares an action.
        fun runs(content: JsonArray, key: String) = (content[key.substringAfter('/').toInt()] as JsonObject)["action"] is JsonObject
        fun links(content: JsonArray, runnable: Boolean = true): List<Pair<String, String>> {
            val drawn = answerAnnotatedString(content, Color.Gray, Color.Red, formulas = answerInlineFormulas(content, glyphs)) { key ->
                if (runnable && runs(content, key)) { { opened += key } } else null
            }
            return drawn.getLinkAnnotations(0, drawn.length).map { (it.item as androidx.compose.ui.text.LinkAnnotation.Clickable).tag to drawn.text.substring(it.start, it.end) }
        }
        // `[$n$](url)`: the formula alone is the link; its text is its TeX.
        assertEquals(listOf("content/1" to "n"), links(JsonArray(listOf(text("see "), math(url)))))
        // `[公式 $n$](url)`: the words and the formula are one link.
        assertEquals(listOf("content/0" to "公式 n"), links(JsonArray(listOf(text("公式 ", url), math(url), text("。")))))
        // Two links next to each other stay two.
        assertEquals(listOf("content/0" to "a", "content/1" to "n"), links(JsonArray(listOf(text("a", other), math(url)))))
        // A link that cannot run is not one; the formula is still drawn.
        assertEquals(emptyList(), links(JsonArray(listOf(math(url))), runnable = false))
        val content = JsonArray(listOf(text("公式 ", url), math(url)))
        val drawn = answerAnnotatedString(content, Color.Gray, Color.Red, formulas = answerInlineFormulas(content, glyphs)) { key ->
            if (runs(content, key)) { { opened += key } } else null
        }
        (drawn.getLinkAnnotations(0, drawn.length).single().item as androidx.compose.ui.text.LinkAnnotation.Clickable).linkInteractionListener!!.onClick(
            drawn.getLinkAnnotations(0, drawn.length).single().item)
        assertEquals(listOf("content/0"), opened)
    }

    @Test
    fun aFormulaInALinkKeepsRoomForItsUnderlineBelowItsInk() {
        val url = buildJsonObject { putJsonObject("functionCall") { put("call", "openUrl"); putJsonObject("args") { put("url", "https://example.test/reference") } } }
        fun math(depth: Double, action: JsonObject?) = buildJsonObject {
            put("text", "\$n\$"); action?.let { put("action", it) }
            putJsonObject("math") { put("tex", "n"); put("geometry", geometry("g Math-Italic.6e 0 0.43", width = 0.6, height = 0.431, depth = depth)) }
        }
        val content = JsonArray(listOf(math(0.0, url), math(0.259, url), math(0.259, null)))
        val formulas = answerInlineFormulas(content, glyphs, AnswerTextMetrics(ascent = 0.9f, descent = 0.25f))
        assertEquals(setOf(0, 1), formulas.linked)
        for (index in 0..1) {
            val depth = formulas.byIndex.getValue(index).depth
            val underline = answerMathLinkUnderline(depth)
            // Below the ink's depth and the text's descent, with a gap.
            assertTrue(underline >= depth + ANSWER_MATH_LINK_UNDERLINE_GAP_EM - 1e-6f)
            assertTrue(underline >= ANSWER_MATH_LINK_UNDERLINE_DESCENT_EM + ANSWER_MATH_LINK_UNDERLINE_GAP_EM - 1e-6f)
            // The line keeps room for it: the formula reaches below to the underline's bottom edge.
            assertEquals(maxOf(depth + ANSWER_MATH_INK_ALLOWANCE_EM, underline + ANSWER_MATH_LINK_UNDERLINE_THICKNESS_EM), formulas.below(index), 1e-6f)
        }
        // A short linked formula needs a strut for its underline; the same formula outside a link does not.
        assertNotNull(formulas.strut(0))
        assertNull(answerInlineFormulas(JsonArray(listOf(math(0.0, null))), glyphs, AnswerTextMetrics(0.9f, 0.25f)).strut(0))
        assertEquals((0.259f + ANSWER_MATH_INK_ALLOWANCE_EM), formulas.below(2), 1e-6f)
        // As thick as a text underline: 1/15 of the text's size.
        assertEquals(1f / 15f, ANSWER_MATH_LINK_UNDERLINE_THICKNESS_EM * ANSWER_MATH_SCALE, 1e-6f)
    }

    @Test
    fun inkPastTheBoxIsMeasuredSoNothingClipsIt() {
        val formula = assertNotNull(answerFormula("x", geometry("f M -0.1 -0.3 L 2.2 -0.3 L 2.2 1.4 L -0.1 1.4 Z"), glyphs))
        assertEquals(-0.1f, formula.inkLeft, 1e-6f)
        assertEquals(-0.3f, formula.inkTop, 1e-6f)
        assertEquals(2.2f, formula.inkRight, 1e-6f)
        assertEquals(1.4f, formula.inkBottom, 1e-6f)
    }

    private fun ai.littlepress.sdk.runtime.StaticNode.find(id: String): ai.littlepress.sdk.runtime.StaticNode? =
        if (sourceId == id) this else children.firstNotNullOfOrNull { it.find(id) }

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
}
