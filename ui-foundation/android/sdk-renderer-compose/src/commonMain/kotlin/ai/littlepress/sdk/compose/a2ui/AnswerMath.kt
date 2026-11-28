package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.string
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.material3.LocalTextStyle
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.vector.PathNode
import androidx.compose.ui.graphics.vector.toPath
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.em
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull

/*
 * A formula the server typeset (`LPMath_Default.geometry`, a span's `math.geometry`), drawn the way
 * the Web renderer draws it (`renderer-web/src/answer/math.tsx`): a box in em with its baseline at
 * `height`, and `paths`, `|`-separated elements:
 *   f M x y L x y C x1 y1 x2 y2 x y Z   a filled path, absolute em, origin top left, y down
 *   g <glyph id> x y [scale]            the glyph outline the surface's glyph dictionary holds for
 *                                       the id, origin at (x, y)
 * Everything is parsed and re-checked here, as strictly as Web does; anything malformed draws
 * nothing and the caller shows the TeX source instead. Unlike the generated Lucide table, which
 * `LittlePressLucideIcons.parse` replays as trusted, these outlines come from the server.
 */

/** Room kept above and below a formula for ink past its box (CJK glyphs, overshoot), in its em. */
internal const val ANSWER_MATH_INK_ALLOWANCE_EM = 0.12f

/** Formulas are drawn this much larger than the text around them, as KaTeX and Web do. */
internal const val ANSWER_MATH_SCALE = 1.21f

/**
 * A formula that is (part of) a link is underlined like the link's words, so the link does not rely
 * on colour alone: a bar as thick as a text underline (1/15 of the text size), below the formula's
 * depth or the text's descent, whichever is lower, with a small gap. All in the formula's em, as on
 * Web (`MATH_LINK_UNDERLINE_*`).
 */
internal const val ANSWER_MATH_LINK_UNDERLINE_DESCENT_EM = 0.2f / ANSWER_MATH_SCALE
internal const val ANSWER_MATH_LINK_UNDERLINE_GAP_EM = 0.06f
internal const val ANSWER_MATH_LINK_UNDERLINE_THICKNESS_EM = 1f / 15f / ANSWER_MATH_SCALE

/** Where a linked formula's underline starts below its baseline, in its em. */
internal fun answerMathLinkUnderline(depth: Float): Float = maxOf(depth, ANSWER_MATH_LINK_UNDERLINE_DESCENT_EM) + ANSWER_MATH_LINK_UNDERLINE_GAP_EM

/** Room kept left and right of a formula that scrolls, for ink past its box (italic overhang), in its em. */
internal const val ANSWER_MATH_SIDE_ALLOWANCE_EM = 0.15f

/** The glyph dictionaries of the surface being drawn, by pointer ([ai.littlepress.sdk.runtime.StaticSurface.mathGlyphs]). */
internal val LocalAnswerMathGlyphs = staticCompositionLocalOf<Map<String, JsonObject>> { emptyMap() }

/** One element placed in the formula's em box: [nodes] in their own coordinates, moved to ([x], [y]) and scaled. */
internal class AnswerMathElement(val nodes: List<PathNode>, val x: Float, val y: Float, val scale: Float)

/**
 * A formula ready to draw. [inkLeft]..[inkBottom] bound every point its outlines pass through
 * (control points included), in em from the box's top left, so a view can keep room for ink
 * that reaches past the box.
 */
internal class AnswerFormula(
    val tex: String,
    val width: Float,
    val height: Float,
    val depth: Float,
    val elements: List<AnswerMathElement>,
) {
    val inkLeft: Float
    val inkTop: Float
    val inkRight: Float
    val inkBottom: Float

    init {
        var left = 0f; var top = 0f; var right = width; var bottom = height + depth
        elements.forEach { element ->
            element.nodes.forEach { node ->
                answerMathPoints(node) { px, py ->
                    val x = element.x + px * element.scale
                    val y = element.y + py * element.scale
                    if (x < left) left = x
                    if (x > right) right = x
                    if (y < top) top = y
                    if (y > bottom) bottom = y
                }
            }
        }
        inkLeft = left; inkTop = top; inkRight = right; inkBottom = bottom
    }

    /** Each element as a path in pixels at [emPx] pixels per em, its box's top left at ([left], [top]). */
    fun paths(emPx: Float, left: Float = 0f, top: Float = 0f): List<Path> = elements.map { element ->
        val scale = element.scale * emPx
        val dx = left + element.x * emPx
        val dy = top + element.y * emPx
        element.nodes.map { node ->
            when (node) {
                is PathNode.MoveTo -> PathNode.MoveTo(dx + node.x * scale, dy + node.y * scale)
                is PathNode.LineTo -> PathNode.LineTo(dx + node.x * scale, dy + node.y * scale)
                is PathNode.CurveTo -> PathNode.CurveTo(
                    dx + node.x1 * scale, dy + node.y1 * scale,
                    dx + node.x2 * scale, dy + node.y2 * scale,
                    dx + node.x3 * scale, dy + node.y3 * scale,
                )
                else -> node
            }
        }.toPath()
    }
}

private inline fun answerMathPoints(node: PathNode, point: (Float, Float) -> Unit) {
    when (node) {
        is PathNode.MoveTo -> point(node.x, node.y)
        is PathNode.LineTo -> point(node.x, node.y)
        is PathNode.CurveTo -> { point(node.x1, node.y1); point(node.x2, node.y2); point(node.x3, node.y3) }
        else -> Unit
    }
}

private val NUMBER = Regex("-?\\d+(?:\\.\\d+)?")
private val GLYPH_ID = Regex("[A-Za-z0-9]+-[A-Za-z]+\\.[0-9a-f]{1,6}")
private val ARITY = mapOf("M" to 2, "L" to 2, "C" to 6, "Z" to 0)

/** The commands of one `f` element, or null when it is not exactly M/L/C/Z with numbers (Web's `fillPath`). */
internal fun answerMathFill(element: String): List<PathNode>? {
    val tokens = element.split(' ')
    if (tokens[0] != "f" || tokens.size < 4) return null
    val nodes = ArrayList<PathNode>(tokens.size / 3)
    var index = 1
    while (index < tokens.size) {
        val arity = ARITY[tokens[index]] ?: return null
        val values = FloatArray(arity)
        for (k in 0 until arity) {
            val token = tokens.getOrNull(index + 1 + k) ?: return null
            if (!NUMBER.matches(token)) return null
            values[k] = token.toFloat()
        }
        nodes += when (tokens[index]) {
            "M" -> PathNode.MoveTo(values[0], values[1])
            "L" -> PathNode.LineTo(values[0], values[1])
            "C" -> PathNode.CurveTo(values[0], values[1], values[2], values[3], values[4], values[5])
            else -> PathNode.Close
        }
        index += arity + 1
    }
    return nodes
}

/**
 * Parsed glyph outlines by id, shared by every formula and answer: an answer names each glyph
 * many times and each outline is parsed once. An entry remembers its source text, so an id whose
 * outline changed (another typesetter version) is parsed again rather than drawn stale.
 * Read and written on the composition thread only.
 */
internal object AnswerMathOutlines {
    private const val MAX_CACHED = 4096
    private class Entry(val source: String, val nodes: List<PathNode>?)
    private val cache = HashMap<String, Entry>()

    /** How many outlines were parsed; tests read it to check each is parsed once. */
    var parsed: Int = 0
        private set

    fun outline(id: String, source: String): List<PathNode>? {
        cache[id]?.takeIf { it.source === source || it.source == source }?.let { return it.nodes }
        parsed++
        val nodes = answerMathFill(source)
        if (cache.size >= MAX_CACHED) cache.clear()
        cache[id] = Entry(source, nodes)
        return nodes
    }
}

private fun JsonObject.finite(key: String, low: Double, high: Double): Float? =
    (get(key) as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull?.takeIf { it.isFinite() && it >= low && it <= high }?.toFloat()

/**
 * The formula ready to draw, or null when the TeX is empty, or the geometry or a glyph it names
 * is missing or malformed. [glyphs] are the surface's dictionaries by pointer.
 */
internal fun answerFormula(tex: String?, geometry: JsonElement?, glyphs: Map<String, JsonObject>): AnswerFormula? {
    if (tex.isNullOrEmpty() || geometry !is JsonObject) return null
    val paths = (geometry["paths"] as? JsonPrimitive)?.takeIf { it.isString }?.content
    if (paths.isNullOrEmpty()) return null
    val width = geometry.finite("width", 0.0, 200.0) ?: return null
    val height = geometry.finite("height", -50.0, 50.0) ?: return null
    val depth = geometry.finite("depth", -50.0, 50.0) ?: return null
    if (height + depth <= 0f) return null
    val dictionary = (geometry["glyphs"] as? JsonObject)?.string("path")?.let(glyphs::get)
    val elements = paths.split('|').map { element ->
        if (element.startsWith("f ")) return@map AnswerMathElement(answerMathFill(element) ?: return null, 0f, 0f, 1f)
        val parts = element.split(' ')
        if (parts.size !in 4..5 || parts[0] != "g" || !GLYPH_ID.matches(parts[1])) return null
        val numbers = parts.drop(2)
        if (!numbers.all(NUMBER::matches)) return null
        val source = (dictionary?.get(parts[1]) as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null
        val nodes = AnswerMathOutlines.outline(parts[1], source) ?: return null
        AnswerMathElement(nodes, numbers[0].toFloat(), numbers[1].toFloat(), numbers.getOrNull(2)?.toFloat() ?: 1f)
    }
    return AnswerFormula(tex, width, height, depth, elements)
}

/**
 * The formulas among some spans that can be drawn, by span index, and the [ascent] and [descent]
 * of the text around them in its em ([rememberAnswerTextMetrics]). A placeholder only reaches up
 * from the baseline, so where a formula's depth reaches below the text's descent a strut keeps
 * that room under the line too: a zero-width placeholder hanging from the text's ascent.
 */
internal class AnswerInlineFormulas(
    val byIndex: Map<Int, AnswerFormula>,
    val ascent: Float = 0f,
    val descent: Float = Float.MAX_VALUE,
    /** The width of the line, in em of the text: a wider formula scrolls inside a box this wide. */
    val lineWidth: Float = Float.MAX_VALUE,
    /** The span indexes of formulas that are (part of) a link: they are underlined. */
    val linked: Set<Int> = emptySet(),
) {
    /** How far below the baseline the formula at [index] reaches, its underline included, in its em. */
    fun below(index: Int): Float {
        val formula = byIndex.getValue(index)
        val ink = formula.depth + ANSWER_MATH_INK_ALLOWANCE_EM
        return if (index in linked) maxOf(ink, answerMathLinkUnderline(formula.depth) + ANSWER_MATH_LINK_UNDERLINE_THICKNESS_EM) else ink
    }

    /** The placeholder [formula] takes: as wide as the formula, at most the line. */
    fun placeholder(formula: AnswerFormula): Placeholder = Placeholder(
        width = minOf(formula.width * ANSWER_MATH_SCALE, lineWidth).em,
        height = ((formula.height + ANSWER_MATH_INK_ALLOWANCE_EM) * ANSWER_MATH_SCALE).em,
        placeholderVerticalAlign = PlaceholderVerticalAlign.AboveBaseline,
    )

    /** Wider than the line: drawn in a box as wide as the line that scrolls sideways, as on Web. */
    fun scrolls(formula: AnswerFormula): Boolean = formula.width * ANSWER_MATH_SCALE > lineWidth

    /** The strut under the formula at [index], or null when the text's own descent holds its depth (and underline). */
    fun strut(index: Int): Placeholder? {
        val below = below(index) * ANSWER_MATH_SCALE
        return if (below <= descent) null else Placeholder(0.em, (ascent + below).em, PlaceholderVerticalAlign.TextTop)
    }
}

/** The formulas among some spans that can be drawn, by span index. */
internal fun answerInlineFormulas(
    content: JsonArray?,
    glyphs: Map<String, JsonObject>,
    metrics: AnswerTextMetrics = AnswerTextMetrics.None,
    lineWidth: Float = Float.MAX_VALUE,
): AnswerInlineFormulas = AnswerInlineFormulas(
    buildMap {
        content.orEmpty().forEachIndexed { index, element ->
            val math = (element as? JsonObject)?.get("math") as? JsonObject ?: return@forEachIndexed
            answerFormula(math.string("tex"), math["geometry"], glyphs)?.let { put(index, it) }
        }
    },
    metrics.ascent, metrics.descent, lineWidth,
    content.orEmpty().indices.filterTo(mutableSetOf()) { ((content!![it] as? JsonObject)?.get("action")) is JsonObject },
)

/** A font's ascent and descent in its em, as a line of it is laid out without a line height. */
internal class AnswerTextMetrics(val ascent: Float, val descent: Float) {
    companion object { val None = AnswerTextMetrics(0f, Float.MAX_VALUE) }
}

/** The metrics of the text `Text(fontSize = [fontSize], fontWeight = [fontWeight])` draws here. */
@Composable
internal fun rememberAnswerTextMetrics(fontSize: TextUnit, fontWeight: FontWeight?): AnswerTextMetrics {
    val measurer = rememberTextMeasurer(cacheSize = 4)
    val style = LocalTextStyle.current.merge(TextStyle(fontSize = fontSize, fontWeight = fontWeight)).copy(lineHeight = TextUnit.Unspecified)
    val fontPx = with(LocalDensity.current) { fontSize.toPx() }
    return remember(style, fontPx, measurer) {
        val line = measurer.measure("H", style, softWrap = false)
        AnswerTextMetrics(line.firstBaseline / fontPx, (line.size.height - line.firstBaseline) / fontPx)
    }
}

/**
 * Whether a line under a line height grows to fit a taller placeholder (a formula, a strut). Where
 * it does not (Android), text holding a formula drops its line height ([answerFormulaLineHeight]).
 */
internal expect val answerFormulaLinesGrowWithLineHeight: Boolean

/** Text holding a formula: a line grows to fit a taller placeholder instead of keeping the line height. */
internal val answerFormulaLineHeightStyle = LineHeightStyle.Default.copy(mode = LineHeightStyle.Mode.Minimum)

/** The line height of text: [lineHeight], or none where a line holding a formula could not grow to fit it. */
internal fun answerFormulaLineHeight(formulas: AnswerInlineFormulas, lineHeight: TextUnit): TextUnit =
    if (formulas.byIndex.isEmpty() || answerFormulaLinesGrowWithLineHeight) lineHeight else TextUnit.Unspecified

/** The inline content id of the formula drawn for the span at [path] (`content/3`). */
internal fun answerFormulaContentId(path: String) = "lp-math:$path"

/** Keeps the line from breaking between a formula and its strut. */
internal const val ANSWER_WORD_JOINER = "\u2060"

/**
 * Inline content for the [formulas] of [content], keyed as [answerAnnotatedString] names them; a
 * formula that is (part of) a link is drawn in [linkColor], as Web's link colour reaches its SVG.
 */
internal fun answerFormulaInlineContent(
    content: JsonArray?,
    formulas: AnswerInlineFormulas,
    pathPrefix: String,
    color: Color,
    linkColor: Color,
    fontSize: TextUnit,
): Map<String, InlineTextContent> = buildMap {
    formulas.byIndex.forEach { (index, formula) ->
        val id = answerFormulaContentId("$pathPrefix/$index")
        val ink = if ((content?.getOrNull(index) as? JsonObject)?.get("action") is JsonObject) linkColor else color
        put(id, InlineTextContent(formulas.placeholder(formula)) {
            AnswerFormulaInline(formula, ink, fontSize, formulas.scrolls(formula), underlined = index in formulas.linked)
        })
        formulas.strut(index)?.let { put("$id:depth", InlineTextContent(it) {}) }
    }
}

/**
 * An inline formula's ink, filling its placeholder: the placeholder's bottom is the baseline and
 * the formula's top sits [ANSWER_MATH_INK_ALLOWANCE_EM] below its top; the depth is drawn below
 * the placeholder, never clipped. A formula wider than the line [scrolls] sideways inside its
 * placeholder, with room at its sides for ink past its box. The text reads the TeX (the
 * placeholder's alternate text); this is only ink.
 */
@Composable
private fun AnswerFormulaInline(formula: AnswerFormula, color: Color, fontSize: TextUnit, scrolls: Boolean, underlined: Boolean) {
    val density = LocalDensity.current
    val emPx = with(density) { fontSize.toPx() } * ANSWER_MATH_SCALE
    val side = if (scrolls) ANSWER_MATH_SIDE_ALLOWANCE_EM * emPx else 0f
    val top = ANSWER_MATH_INK_ALLOWANCE_EM * emPx
    val paths = remember(formula, emPx, side) { formula.paths(emPx, side, top) }
    // A linked formula's underline: as wide as the formula, below its depth and the text's descent.
    fun DrawScope.ink() {
        paths.forEach { drawPath(it, color) }
        if (underlined) drawRect(
            color,
            topLeft = Offset(side, top + (formula.height + answerMathLinkUnderline(formula.depth)) * emPx),
            size = Size(formula.width * emPx, ANSWER_MATH_LINK_UNDERLINE_THICKNESS_EM * emPx),
        )
    }
    if (!scrolls) {
        Spacer(Modifier.fillMaxSize().drawBehind { ink() })
        return
    }
    Box(Modifier.fillMaxSize().horizontalScroll(rememberScrollState())) {
        val width = with(density) { (formula.width * emPx + 2 * side).toDp() }
        Spacer(Modifier.width(width).fillMaxHeight().drawBehind { ink() })
    }
}

/**
 * A block formula: centred on its own line at the body size times [ANSWER_MATH_SCALE], scrolling
 * sideways when wider than the line, as Web's `overflow-x: auto`. Room is kept around the box for
 * every point of ink outside it, so the scroll container clips none. TalkBack reads the TeX.
 */
@Composable
internal fun AnswerFormulaBlock(formula: AnswerFormula, color: Color, bodySize: TextUnit, modifier: Modifier = Modifier) {
    val density = LocalDensity.current
    val bodyPx = with(density) { bodySize.toPx() }
    val emPx = bodyPx * ANSWER_MATH_SCALE
    val total = formula.height + formula.depth
    val left = maxOf(0f, -formula.inkLeft)
    val right = maxOf(0f, formula.inkRight - formula.width)
    val top = maxOf(ANSWER_MATH_INK_ALLOWANCE_EM, -formula.inkTop)
    val bottom = maxOf(ANSWER_MATH_INK_ALLOWANCE_EM, formula.inkBottom - total)
    val paths = remember(formula, emPx) { formula.paths(emPx, left * emPx, top * emPx) }
    val size = with(density) { DpSize(((left + formula.width + right) * emPx).toDp(), ((top + total + bottom) * emPx).toDp()) }
    // The scroll region is as wide as the formula, at most the line, and centred in the line.
    Box(
        modifier.fillMaxWidth()
            .clearAndSetSemantics { contentDescription = formula.tex; role = Role.Image }
            .padding(vertical = with(density) { (bodyPx * 0.5f).toDp() }),
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.horizontalScroll(rememberScrollState())) {
            Spacer(Modifier.size(size).drawBehind { paths.forEach { drawPath(it, color) } })
        }
    }
}

/** Where [answerAnnotatedString] puts the [formulas] of some spans, for measuring the text without composing it. */
internal fun answerFormulaRanges(content: JsonArray?, formulas: AnswerInlineFormulas): List<AnnotatedString.Range<Placeholder>> {
    if (formulas.byIndex.isEmpty()) return emptyList()
    var offset = 0
    return buildList {
        content.orEmpty().forEachIndexed { index, element ->
            val text = ((element as? JsonObject)?.get("text") as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return@forEachIndexed
            val formula = formulas.byIndex[index]
            if (formula == null) { offset += text.length; return@forEachIndexed }
            add(AnnotatedString.Range(formulas.placeholder(formula), offset, offset + formula.tex.length))
            offset += formula.tex.length
            formulas.strut(index)?.let { strut ->
                offset += ANSWER_WORD_JOINER.length
                add(AnnotatedString.Range(strut, offset, offset + ANSWER_WORD_JOINER.length))
                offset += ANSWER_WORD_JOINER.length
            }
        }
    }
}

/**
 * Opens the link a formula is part of on a tap anywhere on the formula's ink: its placeholder and
 * the depth below it. The text's own link area cannot be relied on to cover a placeholder (on Skia
 * it misses one whose TeX is longer than a character), nor reaches below one. [taps] are the
 * handlers by span index of formulas whose link can run; [layout] is the text's latest layout.
 * A tap a link of the text has already taken is left to it.
 */
internal fun Modifier.answerFormulaTaps(
    formulas: AnswerInlineFormulas,
    taps: Map<Int, () -> Unit>,
    fontSizePx: Float,
    layout: () -> TextLayoutResult?,
): Modifier = if (taps.isEmpty()) this else pointerInput(formulas, taps, fontSizePx) {
    // Placeholders in the order the text holds them: each formula, then its strut if it has one.
    val order = buildList {
        formulas.byIndex.keys.sorted().forEach { index ->
            add(index)
            if (formulas.strut(index) != null) add(null)
        }
    }
    detectTapGestures { position ->
        val rects = layout()?.placeholderRects ?: return@detectTapGestures
        for ((placeholder, index) in order.withIndex()) {
            val tap = index?.let(taps::get) ?: continue
            val rect = rects.getOrNull(placeholder) ?: continue
            val bottom = rect.bottom + formulas.below(index).coerceAtLeast(0f) * ANSWER_MATH_SCALE * fontSizePx
            if (position.x in rect.left..rect.right && position.y in rect.top..bottom) {
                tap()
                return@detectTapGestures
            }
        }
    }
}
