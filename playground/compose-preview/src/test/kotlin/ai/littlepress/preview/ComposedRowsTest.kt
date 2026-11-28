package ai.littlepress.preview

import ai.littlepress.sdk.compose.a2ui.StaticA2uiSurface
import ai.littlepress.sdk.runtime.*
import androidx.compose.ui.ImageComposeScene
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import java.awt.EventQueue
import java.awt.image.BufferedImage
import java.io.ByteArrayInputStream
import javax.imageio.ImageIO
import kotlin.math.abs
import kotlin.test.*
import kotlinx.serialization.json.*

/**
 * Composed list rows (a repeat template that is not `lp.list-row`): R1 thumbnails, R2 widths,
 * R3 no per-row column switch, R4 dividers, R6 button descriptions and R8 title-row stats, each
 * beside the same content outside a composed row, which must keep today's layout.
 */
class ComposedRowsTest {
    /** One merged semantics node, read while its scene is still open (bounds and text layout go with it). */
    private class Node(val config: androidx.compose.ui.semantics.SemanticsConfiguration, val bounds: Rect, val layouts: List<TextLayoutResult>)

    /** [nodes] is the merged tree a screen reader walks; [parts] the unmerged one, every text with its own bounds. */
    private class Rendered(val nodes: List<Node>, val parts: List<Node>, val image: BufferedImage, val png: ByteArray) {
        fun described(text: String) = nodes.filter { node ->
            node.config.getOrNull(SemanticsProperties.ContentDescription)?.contains(text) == true
        }
        fun texts(): Map<String, Pair<Rect, TextLayoutResult>> = buildMap {
            nodes.forEach { node -> node.layouts.forEach { put(it.layoutInput.text.text, node.bounds to it) } }
        }
        fun partTexts(): Map<String, Pair<Rect, TextLayoutResult>> = buildMap {
            parts.forEach { node -> node.layouts.forEach { put(it.layoutInput.text.text, node.bounds to it) } }
        }
        /** Every drawn text, repeated ones included, with its own bounds. */
        fun partList(): List<Triple<String, Rect, TextLayoutResult>> =
            parts.flatMap { node -> node.layouts.map { Triple(it.layoutInput.text.text, node.bounds, it) } }
        fun allText() = nodes.flatMap { it.config.getOrNull(SemanticsProperties.Text).orEmpty() }.map { it.text }
    }

    private fun surface(components: String, data: String, itemDividers: String? = null): StaticSurface {
        val hints = itemDividers?.let { ""","metadata":{"extensions":{"littlepress":{"itemDividers":"$it"}}}""" }.orEmpty()
        return StaticSurfaceDecoder.decode("""
            {"surface_id":"rows","catalog":{"id":"base"},
             "protocol":{"version":"v1.0","schema":"agent_to_renderer","schema_commit":"05437cb7283a5f6e09eec4c4cd627d3f88072e48","media_type":"application/a2ui+json"},
             "messages":[{"version":"v1.0","createSurface":{"surfaceId":"rows","catalogId":"base"$hints,
               "components":$components,"dataModel":{"data":$data}}}]}
        """.trimIndent())
    }

    @OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
    private fun render(surface: StaticSurface, width: Int = 390, density: Float = 1f, fontScale: Float = 1f): Rendered {
        lateinit var rendered: Rendered
        EventQueue.invokeAndWait {
            val scene = ImageComposeScene((width * density).toInt(), (1400 * density).toInt(), Density(density, fontScale)) { StaticA2uiSurface(surface) }
            try {
                val png = scene.render().use { image ->
                    image.encodeToData(org.jetbrains.skia.EncodedImageFormat.PNG)!!.use { it.bytes }
                }
                fun descendants(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::descendants)
                fun read(node: SemanticsNode): Node {
                    val layouts = mutableListOf<TextLayoutResult>()
                    node.config.getOrNull(SemanticsActions.GetTextLayoutResult)?.action?.invoke(layouts)
                    return Node(node.config, node.boundsInRoot, layouts)
                }
                val nodes = scene.semanticsOwners.flatMap { descendants(it.rootSemanticsNode) }.map(::read)
                val parts = scene.semanticsOwners.flatMap { descendants(it.unmergedRootSemanticsNode) }.map(::read)
                rendered = Rendered(nodes, parts, ImageIO.read(ByteArrayInputStream(png)), png)
            } finally { scene.close() }
        }
        return rendered
    }

    /** The same row twice: repeated by a stack template (composed) and as static children (not composed). */
    private val rowComponents = """[
        {"id":"root","component":"LPStack_Default","axis":"vertical","gap":"lg","children":["list","plain"]},
        {"id":"list","component":"LPStack_Default","axis":"vertical","gap":"md","children":{"componentId":"row","path":"/data/items"}},
        {"id":"plain","component":"LPStack_Default","axis":"vertical","children":["plain_row"]},
        {"id":"row","component":"LPStack_Default","axis":"horizontal","gap":"md","align":"center","justify":"between","children":["thumb","info","price"]},
        {"id":"plain_row","component":"LPStack_Default","axis":"horizontal","gap":"md","align":"center","justify":"between","children":["plain_thumb","plain_info","plain_price"]},
        {"id":"thumb","component":"LPImage_Default","source":{"path":"image"},"alt":{"path":"alt"},"caption":"Caption text","accessibility":{"label":"thumb"}},
        {"id":"plain_thumb","component":"LPImage_Default","source":"https://example.com/p.webp","alt":"Plain photo","accessibility":{"label":"plain thumb"}},
        {"id":"info","component":"LPStack_Default","axis":"vertical","gap":"xs","children":["name","cabin"]},
        {"id":"plain_info","component":"LPStack_Default","axis":"vertical","gap":"xs","children":["plain_name"]},
        {"id":"name","component":"LPText_Default","role":"body","text":{"path":"name"}},
        {"id":"plain_name","component":"LPText_Default","role":"body","text":"Plain row"},
        {"id":"cabin","component":"LPChip_Default","label":{"path":"cabin"}},
        {"id":"price","component":"LPStat_Default","value":{"path":"price"},"label":"total"},
        {"id":"plain_price","component":"LPStat_Default","value":"$2,000","label":"total"}
    ]"""
    private val rowData = """{"items":[
        {"name":"Aurora ANC Over-Ear Headphones with a deliberately long product title that wraps","cabin":"Premium economy","price":"$1,295",
         "image":"https://example.com/a.webp","alt":"Black headphones"},
        {"name":"Short","cabin":"Economy","price":"$98","image":"https://example.com/b.webp","alt":"Cream headphones"}]}"""

    @Test fun anImageBesideTextInAComposedRowIsAFixedSquareThumbnail() {
        for (width in listOf(390, 800)) {
            val rendered = render(surface(rowComponents, rowData), width)
            val thumbs = rendered.described("thumb").map { it.bounds }
            assertEquals(2, thumbs.size)
            thumbs.forEach { assertEquals(56f, it.width, "$width: $it"); assertEquals(56f, it.height, "$width: $it") }
            // The alt stays the accessibility label; no caption and no placeholder text are drawn.
            assertEquals(1, rendered.described("Black headphones").size)
            assertFalse(rendered.allText().any { it.startsWith("Image unavailable") && "headphones" in it }, rendered.allText().toString())
            assertFalse("Caption text" in rendered.allText())
            // The same image outside a composed row keeps today's placeholder and width.
            val plain = rendered.described("plain thumb").single().bounds
            assertTrue(plain.width > 80f, "$width: $plain")
            assertTrue(rendered.allText().any { it == "Image unavailable: Plain photo" })
        }
    }

    @Test fun anImageInACardOrVerticalStackOfAComposedRowKeepsItsWidth() {
        val rendered = render(surface("""[
            {"id":"root","component":"LPStack_Default","axis":"vertical","children":{"componentId":"card","path":"/data/items"}},
            {"id":"card","component":"LPCard_Default","children":["photo","column"]},
            {"id":"photo","component":"LPImage_Default","source":{"path":"image"},"alt":"photo","accessibility":{"label":"card photo"}},
            {"id":"column","component":"LPStack_Default","axis":"horizontal","children":["stack","badge"]},
            {"id":"stack","component":"LPStack_Default","axis":"vertical","children":["nested"]},
            {"id":"nested","component":"LPImage_Default","source":{"path":"image"},"alt":"nested","accessibility":{"label":"nested photo"}},
            {"id":"badge","component":"LPChip_Default","label":"New"}
        ]""", """{"items":[{"image":"https://example.com/a.webp"}]}"""))
        assertTrue(rendered.described("card photo").single().bounds.width > 300f)
        // The chip keeps the row an R2 split row (R2b would give the stack only its natural width):
        // the nested image fills the stack's share instead of becoming a 56 dp thumbnail.
        assertTrue(rendered.described("nested photo").single().bounds.width > 200f)
    }

    @Test fun aLongTitleWrapsWhileStatsAndChipsKeepTheirWholeWidth() {
        for (width in listOf(320, 390, 800)) {
            val rendered = render(surface(rowComponents, rowData), width)
            java.io.File(System.getProperty("preview.evidence"), "composed-rows/widths-$width.png").apply { parentFile.mkdirs() }.writeBytes(rendered.png)
            val texts = rendered.texts()
            val (titleBounds, title) = texts.getValue("Aurora ANC Over-Ear Headphones with a deliberately long product title that wraps")
            val (statBounds, stat) = texts.getValue("$1,295")
            assertEquals(1, stat.lineCount, "$width: stat")
            assertFalse(stat.hasVisualOverflow, "$width: stat")
            // The stat keeps its whole width inside the surface, right of the title when the thumbnail,
            // the text column at its narrowest (the chip and the longest word) and the stat fit on one line,
            // and on the next line otherwise (R2 wraps instead of squeezing the text). At 320 whether they
            // fit depends on the platform's fonts; at 390 and 800 they always do.
            val beside = statBounds.left >= titleBounds.right
            val below = statBounds.top >= titleBounds.bottom
            assertTrue(beside || (width == 320 && below), "$width: $titleBounds / $statBounds")
            assertTrue(statBounds.right <= width - 16f + 0.5f, "$width: $statBounds")
            if (width < 800) assertTrue(title.lineCount > 1, "$width")
        }
    }

    @Test fun aChipAndAStatInTheRowKeepTheirNaturalWidthBesideTheText() {
        val components = """[
            {"id":"root","component":"LPStack_Default","axis":"vertical","children":{"componentId":"row","path":"/data/items"}},
            {"id":"row","component":"LPStack_Default","axis":"horizontal","gap":"md","align":"center","justify":"start","children":["info","cabin","price"]},
            {"id":"info","component":"LPStack_Default","axis":"vertical","gap":"xs","children":["times","detail"]},
            {"id":"times","component":"LPText_Default","role":"body","text":{"path":"times"}},
            {"id":"detail","component":"LPText_Default","role":"caption","text":{"path":"detail"}},
            {"id":"cabin","component":"LPChip_Default","label":{"path":"cabin"}},
            {"id":"price","component":"LPStat_Default","value":{"path":"price"},"label":"per person"}
        ]"""
        val data = """{"items":[{"times":"09:05 → 12:50","detail":"1 stop in Osaka with a long layover in the terminal","cabin":"Premium economy","price":"$1,214"}]}"""
        for (width in listOf(390, 800)) {
            val texts = render(surface(components, data), width).texts()
            val (info, detail) = texts.getValue("1 stop in Osaka with a long layover in the terminal")
            val (chipBounds, chip) = texts.getValue("Premium economy")
            val (statBounds, stat) = texts.getValue("$1,214")
            assertEquals(1, chip.lineCount, "$width: chip")
            assertEquals(1, stat.lineCount, "$width: stat")
            if (width == 390) assertTrue(detail.lineCount > 1, "$width: the text side wraps")
            // `justify: start` no longer packs the chip into an equal third: the text takes the rest.
            assertTrue(info.right <= chipBounds.left && chipBounds.right <= statBounds.left, "$width: $info / $chipBounds / $statBounds")
            assertEquals(width - 16f, statBounds.right, 2f, "$width: the stat ends at the row's end")
        }
    }

    @Test fun aRowOfTextPartsOnlyWrapsToANewLineInsteadOfSplittingTheWidth() {
        // R2b: a place and a rating side by side in the text column of a card row (no fixed child).
        val components = """[
            {"id":"root","component":"LPStack_Default","axis":"vertical","gap":"md","children":{"componentId":"card","path":"/data/items"}},
            {"id":"card","component":"LPCard_Default","padding":"compact","children":["head"]},
            {"id":"head","component":"LPStack_Default","axis":"horizontal","gap":"sm","align":"start","children":["info","price"]},
            {"id":"info","component":"LPStack_Default","axis":"vertical","gap":"xs","children":["name","place"]},
            {"id":"name","component":"LPText_Default","role":"heading","text":{"path":"name"}},
            {"id":"place","component":"LPStack_Default","axis":"horizontal","gap":"sm","align":"center","children":["area","rating"]},
            {"id":"area","component":"LPMetaRow_Default","leadingIcon":"map-pin","text":{"path":"area"}},
            {"id":"rating","component":"LPMetaRow_Default","leadingIcon":"star","text":{"path":"rating"}},
            {"id":"price","component":"LPStat_Default","value":{"path":"price"},"label":"per night"}
        ]"""
        val data = """{"items":[{"name":"Hanami Machiya Inn","area":"Gion · Higashiyama ward","rating":"4.6 · 1,240 reviews","price":"$212"}]}"""
        for (width in listOf(390, 800)) {
            val rendered = render(surface(components, data), width)
            java.io.File(System.getProperty("preview.evidence"), "composed-rows/text-row-$width.png").apply { parentFile.mkdirs() }.writeBytes(rendered.png)
            val texts = rendered.texts()
            val (areaBounds, area) = texts.getValue("GION · HIGASHIYAMA WARD")
            val (ratingBounds, rating) = texts.getValue("4.6 · 1,240 REVIEWS")
            // Each part keeps its natural width: no word is cut, nothing shrinks to half the row.
            assertEquals(1, area.lineCount, "$width: area")
            assertEquals(1, rating.lineCount, "$width: rating")
            if (width == 390) {
                // Out of room: the rating moves to the next line, at the start of the row.
                assertTrue(ratingBounds.top >= areaBounds.bottom, "$width: $areaBounds / $ratingBounds")
                assertEquals(areaBounds.left, ratingBounds.left, 1f, "$width")
            } else {
                assertEquals(areaBounds.top, ratingBounds.top, 1f, "$width")
                assertTrue(ratingBounds.left > areaBounds.right, "$width: $areaBounds / $ratingBounds")
            }
            // The row that holds the stat still splits by kind: the stat stays whole at the row's end.
            val (statBounds, stat) = texts.getValue("$212")
            assertEquals(1, stat.lineCount)
            assertTrue(statBounds.left >= maxOf(areaBounds.right, ratingBounds.right), "$width: $statBounds")
        }
    }

    /** Every line of [layout] but the last ends at a space: no word was cut in half. */
    private fun assertBreaksBetweenWords(layout: TextLayoutResult, message: String) {
        val text = layout.layoutInput.text.text
        for (line in 0 until layout.lineCount - 1) {
            val end = layout.getLineEnd(line)
            assertTrue(text[end - 1].isWhitespace() || text.getOrNull(end)?.isWhitespace() == true,
                "$message: line ${line + 1} of \"$text\" ends inside a word at $end")
        }
    }

    @Test fun aSplitRowWrapsInsteadOfCuttingTheTextColumnBelowItsLongestWord() {
        // The live hotel card: a thumbnail, a text column whose area is one long word, and a price + button column.
        val components = """[
            {"id":"root","component":"LPStack_Default","axis":"vertical","gap":"md","children":{"componentId":"card","path":"/data/items"}},
            {"id":"card","component":"LPCard_Default","children":["row"]},
            {"id":"row","component":"LPStack_Default","axis":"horizontal","gap":"md","align":"start","children":["thumb","info","side"]},
            {"id":"thumb","component":"LPImage_Default","source":{"path":"image"},"alt":{"path":"name"}},
            {"id":"info","component":"LPStack_Default","axis":"vertical","gap":"xs","children":["name","area","rating"]},
            {"id":"name","component":"LPText_Default","role":"heading","text":{"path":"name"}},
            {"id":"area","component":"LPMetaRow_Default","leadingIcon":"map-pin","text":{"path":"area"}},
            {"id":"rating","component":"LPMetaRow_Default","leadingIcon":"star","text":{"path":"rating"}},
            {"id":"side","component":"LPStack_Default","axis":"vertical","gap":"sm","align":"end","children":["price","view"]},
            {"id":"price","component":"LPStat_Default","value":{"path":"price"},"unit":"USD","label":"per night"},
            {"id":"view","component":"LPButton_Default","label":"View","intent":"ghost"}
        ]"""
        val data = """{"items":[{"name":"Hotel Resol Trinity Kyoto","area":"Kawaramachi","rating":"4.4 · 812 reviews","price":"$1,295",
            "image":"https://example.com/h.webp"}]}"""
        for (width in listOf(390, 320, 800)) {
            val rendered = render(surface(components, data), width)
            java.io.File(System.getProperty("preview.evidence"), "composed-rows/long-word-$width.png").apply { parentFile.mkdirs() }.writeBytes(rendered.png)
            val texts = rendered.texts()
            val (areaBounds, area) = texts.getValue("KAWARAMACHI")
            // The text column is at least as wide as its longest word: the area stays one whole line.
            assertEquals(1, area.lineCount, "$width: area")
            assertFalse(area.hasVisualOverflow, "$width: area")
            texts.forEach { (text, entry) -> assertBreaksBetweenWords(entry.second, "$width: $text") }
            val (statBounds, stat) = texts.getValue("$1,295 USD")
            assertEquals(1, stat.lineCount, "$width: stat")
            assertTrue(statBounds.right <= width - 16f - 16f + 0.5f, "$width: $statBounds")
            if (width == 800) {
                // With room to spare it is still one row, the price beside the text column.
                assertTrue(statBounds.left >= areaBounds.right && statBounds.top < areaBounds.bottom, "$width: $areaBounds / $statBounds")
            }
        }
    }

    @Test fun aTitleInAWrappingRowOfTheTextColumnIsNotCutAtNarrowWidths() {
        // The hotels-with-photos preset: thumbnail, a text column whose first line wraps the title
        // and the price, and a View button; at narrow widths "Glasshouse Central" broke as "Glasshous / e".
        val components = """[
            {"id":"root","component":"LPStack_Default","axis":"vertical","gap":"sm","align":"stretch","children":{"componentId":"card","path":"/data/stays"}},
            {"id":"card","component":"LPCard_Default","tone":"default","padding":"compact","children":["row"]},
            {"id":"row","component":"LPStack_Default","axis":"horizontal","gap":"md","align":"center","justify":"start","wrap":false,"children":["image","column","view"]},
            {"id":"image","component":"LPImage_Default","source":{"path":"image"},"alt":{"path":"name"},"ratio":"square"},
            {"id":"column","component":"LPStack_Default","axis":"vertical","gap":"xs","align":"stretch","children":["head","meta","cancellation"]},
            {"id":"head","component":"LPStack_Default","axis":"horizontal","gap":"md","align":"start","justify":"between","wrap":true,"children":["title","price"]},
            {"id":"title","component":"LPText_Default","role":"heading","text":{"path":"name"}},
            {"id":"price","component":"LPStat_Default","value":{"path":"price"},"label":"Nightly","unit":"USD"},
            {"id":"meta","component":"LPStack_Default","axis":"horizontal","gap":"sm","align":"center","wrap":true,"children":["area","rating"]},
            {"id":"area","component":"LPMetaRow_Default","leadingIcon":"map-pin","text":{"path":"area"}},
            {"id":"rating","component":"LPMetaRow_Default","leadingIcon":"star","text":{"path":"rating"}},
            {"id":"cancellation","component":"LPText_Default","role":"caption","text":{"path":"cancellation"}},
            {"id":"view","component":"LPButton_Default","label":"View","intent":"ghost"}
        ]"""
        val data = """{"stays":[
            {"name":"Glasshouse Central","price":126,"area":"Station District","rating":"4.5 / 5","cancellation":"Free cancellation until the day before arrival","image":"https://example.com/g.webp"},
            {"name":"Cedar Lantern House","price":148,"area":"Old Quarter","rating":"4.8 / 5","cancellation":"Free cancellation until 18:00 two days before arrival","image":"https://example.com/c.webp"}]}"""
        for (width in listOf(300, 320, 360, 390)) {
            val rendered = render(surface(components, data), width)
            java.io.File(System.getProperty("preview.evidence"), "composed-rows/title-$width.png").apply { parentFile.mkdirs() }.writeBytes(rendered.png)
            val texts = rendered.texts()
            texts.forEach { (text, entry) -> assertBreaksBetweenWords(entry.second, "$width: $text") }
            val (titleBounds, title) = texts.getValue("Glasshouse Central")
            assertFalse(title.hasVisualOverflow, "$width: title")
            listOf("126 USD", "148 USD").forEach { assertEquals(1, texts.getValue(it).second.lineCount, "$width: $it") }
            // Nothing is pushed out of the card.
            texts.values.forEach { (bounds, _) -> assertTrue(bounds.right <= width - 16f - 12f + 0.5f, "$width: $bounds") }
            assertTrue(titleBounds.left > 56f, "$width: the title stays beside the thumbnail")
        }
    }

    @Test fun aWordWiderThanTheWholeRowBreaksInsideTheCard() {
        // A 40-character order code and a long German compound are wider than a 320 card: the text column is
        // capped at the row's width, so only those words break; nothing is pushed out of the card.
        val code = "LPX7Q2M9K4R8T1V6W3Y5Z0A2B4C6D8E1F3G5H7J9"
        val compound = "Rindfleischetikettierungsueberwachung"
        val components = """[
            {"id":"root","component":"LPStack_Default","axis":"vertical","gap":"md","children":{"componentId":"row","path":"/data/items"}},
            {"id":"row","component":"LPStack_Default","axis":"horizontal","gap":"md","align":"center","justify":"between","wrap":false,"children":["thumb","info","side"]},
            {"id":"thumb","component":"LPImage_Default","source":{"path":"image"},"alt":{"path":"name"}},
            {"id":"info","component":"LPStack_Default","axis":"vertical","gap":"xs","children":["name","meta","terms"]},
            {"id":"name","component":"LPText_Default","role":"heading","text":{"path":"name"}},
            {"id":"meta","component":"LPStack_Default","axis":"horizontal","gap":"sm","align":"center","wrap":false,"children":["area","rating"]},
            {"id":"area","component":"LPMetaRow_Default","leadingIcon":"map-pin","text":{"path":"area"}},
            {"id":"rating","component":"LPMetaRow_Default","leadingIcon":"star","text":{"path":"rating"}},
            {"id":"terms","component":"LPText_Default","role":"caption","text":{"path":"terms"}},
            {"id":"side","component":"LPStack_Default","axis":"vertical","gap":"xs","align":"end","children":["price"]},
            {"id":"price","component":"LPStat_Default","value":{"path":"price"},"unit":"USD","label":"per night"}
        ]"""
        val data = """{"items":[
            {"name":"Kamo Riverside House","area":"Kawaramachi","rating":"4.5","terms":"Non-refundable","price":241,"image":"https://example.com/k.webp"},
            {"name":"$code","area":"$compound","rating":"4.3","terms":"Pay at hotel","price":168,"image":"https://example.com/o.webp"}]}"""
        val width = 320
        val rendered = render(surface(components, data), width)
        java.io.File(System.getProperty("preview.evidence"), "composed-rows/word-wider-than-row-$width.png").apply { parentFile.mkdirs() }.writeBytes(rendered.png)
        val texts = rendered.texts()
        texts.forEach { (text, entry) -> assertTrue(entry.first.right <= width - 16f + 0.5f, "$text sticks out of the card: ${entry.first}") }
        // The words wider than the row break onto more lines inside their box; an ordinary word stays whole on one line.
        listOf(code, compound.uppercase()).forEach { word ->
            val layout = texts.getValue(word).second
            assertFalse(layout.hasVisualOverflow, "$word overflows its box")
            assertTrue(layout.lineCount >= 2, "$word breaks")
        }
        assertEquals(1, texts.getValue("KAWARAMACHI").second.lineCount)
    }

    /**
     * The live hotel card (R8): a thumbnail, a text column whose first line is a title row (the name and the
     * nightly price, wrapping), and a View button. [role] is the name's text role.
     */
    private fun hotelCards(role: String = "heading") = """[
        {"id":"root","component":"LPStack_Default","axis":"vertical","gap":"sm","align":"stretch","children":{"componentId":"card","path":"/data/stays"}},
        {"id":"card","component":"LPCard_Default","tone":"default","padding":"compact","children":["row"]},
        {"id":"row","component":"LPStack_Default","axis":"horizontal","gap":"md","align":"center","justify":"start","wrap":false,"children":["image","column","view"]},
        {"id":"image","component":"LPImage_Default","source":{"path":"image"},"alt":{"path":"name"},"ratio":"square"},
        {"id":"column","component":"LPStack_Default","axis":"vertical","gap":"xs","align":"stretch","children":["head","meta"]},
        {"id":"head","component":"LPStack_Default","axis":"horizontal","gap":"md","align":"start","justify":"between","wrap":true,"children":["title","price"]},
        {"id":"title","component":"LPText_Default","role":"$role","text":{"path":"name"}},
        {"id":"price","component":"LPStat_Default","value":{"path":"price"},"label":"Nightly","unit":"USD"},
        {"id":"meta","component":"LPStack_Default","axis":"horizontal","gap":"sm","align":"center","wrap":true,"children":["area","rating"]},
        {"id":"area","component":"LPMetaRow_Default","leadingIcon":"map-pin","text":{"path":"area"}},
        {"id":"rating","component":"LPMetaRow_Default","leadingIcon":"star","text":{"path":"rating"}},
        {"id":"view","component":"LPButton_Default","label":"View","intent":"ghost"}
    ]"""
    private val hotelData = """{"stays":[
        {"name":"Glasshouse Central","price":"126","area":"Station District","rating":"4.5 / 5","image":"https://example.com/g.webp"},
        {"name":"Cedar Lantern House","price":"$1,295","area":"Old Quarter","rating":"4.8 / 5","image":"https://example.com/c.webp"}]}"""

    /**
     * The baseline of the text drawn in [box], read from the image: the lowest row with ink. [box] must hold no
     * descender (a `g`, a comma), so narrow it to a letter that has none. For a plain string, the layout the
     * semantics tree hands out is laid out again on request and its `firstBaseline` is not where the text is
     * drawn (about 2 dp higher for an 18sp heading); the pixels are.
     */
    private fun BufferedImage.baseline(box: Rect): Float {
        for (y in box.bottom.toInt() - 1 downTo box.top.toInt()) for (x in box.left.toInt() until box.right.toInt()) {
            val rgb = getRGB(x, y)
            if (((rgb shr 16 and 0xFF) + (rgb shr 8 and 0xFF) + (rgb and 0xFF)) / 3 < 128) return y.toFloat()
        }
        error("No ink in $box")
    }

    /** The first [width] of [box]: the label's first letter, "N" of "Nightly", which has no descender. */
    private fun firstLetter(box: Rect, width: Float) = Rect(box.left, box.top, box.left + width, box.bottom)

    @Test fun aStatBesideTheTitleIsOneLineAtTheTitlesSize() {
        for (width in listOf(390, 800)) {
            val rendered = render(surface(hotelCards(), hotelData), width)
            java.io.File(System.getProperty("preview.evidence"), "composed-rows/title-row-stat-$width.png").apply { parentFile.mkdirs() }.writeBytes(rendered.png)
            val parts = rendered.partTexts()
            val (titleBounds, title) = parts.getValue("Glasshouse Central")
            val (amountBounds, amount) = parts.getValue("126 USD")
            // The first card's label (both cards say "Nightly").
            val (_, labelBounds, label) = rendered.partList().first { it.first == "Nightly" }
            // The value is set like the title (the `heading` role), not at the display size; the unit after
            // one space at body size; the label stays today's caption.
            assertEquals(title.layoutInput.style.fontSize, amount.layoutInput.style.fontSize, "$width")
            assertEquals(18f, amount.layoutInput.style.fontSize.value, "$width")
            assertEquals(title.layoutInput.style.fontWeight, amount.layoutInput.style.fontWeight, "$width")
            val unit = amount.layoutInput.text.spanStyles.single()
            assertEquals(" USD", amount.layoutInput.text.text.substring(unit.start, unit.end))
            assertEquals(15f, unit.item.fontSize.value)
            assertEquals(12f, label.layoutInput.style.fontSize.value)
            // One line: the label follows the unit about 6 dp later, on the same baseline.
            assertEquals(1, amount.lineCount, "$width")
            assertEquals(1, label.lineCount, "$width")
            assertEquals(6f, labelBounds.left - amountBounds.right, 1f, "$width: $amountBounds / $labelBounds")
            assertEquals(rendered.image.baseline(amountBounds), rendered.image.baseline(firstLetter(labelBounds, 6f)), 1f, "$width")
            val stat = rendered.nodes.single { it.config.getOrNull(SemanticsProperties.Text)?.firstOrNull()?.text == "126 USD" }.bounds
            assertEquals(amountBounds.height, stat.height, 0.5f, "$width: the stat is one line tall")
            if (width == 800) {
                // With room, the name and the price share one line and one baseline; the price ends the row.
                assertTrue(amountBounds.left > titleBounds.right, "$width: $titleBounds / $amountBounds")
                assertEquals(rendered.image.baseline(titleBounds), rendered.image.baseline(amountBounds), 1f, "$width")
            } else {
                // On a phone the row wraps as before: the whole stat moves under the name, still one line.
                assertTrue(amountBounds.top >= titleBounds.bottom, "$width: $titleBounds / $amountBounds")
                assertEquals(titleBounds.left, amountBounds.left, 0.5f, "$width")
            }
            // The wider value keeps its whole width on one line too.
            assertEquals(1, parts.getValue("$1,295 USD").second.lineCount, "$width")
        }
    }

    @Test fun everyOtherStatKeepsTheDisplayValueWithTheLabelBelow() {
        val components = """[
            {"id":"root","component":"LPStack_Default","axis":"vertical","gap":"lg","children":["list","plain"]},
            {"id":"list","component":"LPStack_Default","axis":"vertical","gap":"md","children":{"componentId":"item","path":"/data/items"}},
            {"id":"item","component":"LPStack_Default","axis":"vertical","gap":"sm","children":["stacked","body_row","nested_row"]},
            {"id":"stacked","component":"LPStack_Default","axis":"vertical","gap":"xs","children":["stacked_title","stacked_stat"]},
            {"id":"stacked_title","component":"LPText_Default","role":"heading","text":"In a column"},
            {"id":"stacked_stat","component":"LPStat_Default","value":"$101","label":"vertical"},
            {"id":"body_row","component":"LPStack_Default","axis":"horizontal","justify":"between","wrap":true,"children":["body_text","body_stat"]},
            {"id":"body_text","component":"LPText_Default","role":"body","text":"Beside body text"},
            {"id":"body_stat","component":"LPStat_Default","value":"$102","label":"no title"},
            {"id":"nested_row","component":"LPStack_Default","axis":"horizontal","justify":"between","wrap":true,"children":["nested_column","nested_stat"]},
            {"id":"nested_column","component":"LPStack_Default","axis":"vertical","children":["nested_title"]},
            {"id":"nested_title","component":"LPText_Default","role":"heading","text":"Title in a column"},
            {"id":"nested_stat","component":"LPStat_Default","value":"$103","label":"nested title"},
            {"id":"plain","component":"LPStack_Default","axis":"horizontal","justify":"between","wrap":true,"children":["plain_title","plain_stat"]},
            {"id":"plain_title","component":"LPText_Default","role":"heading","text":"Outside a composed row"},
            {"id":"plain_stat","component":"LPStat_Default","value":"$104","label":"plain"}
        ]"""
        for (width in listOf(390, 800)) {
            val parts = render(surface(components, """{"items":[{"id":"a"}]}"""), width).partTexts()
            listOf("$101" to "vertical", "$102" to "no title", "$103" to "nested title", "$104" to "plain").forEach { (value, caption) ->
                val (valueBounds, layout) = parts.getValue(value)
                assertEquals(32f, layout.layoutInput.style.fontSize.value, "$width: $value")
                assertTrue(parts.getValue(caption).first.top >= valueBounds.bottom, "$width: $value")
            }
        }
    }

    @Test fun aStatReadsTheSameWhenItIsDrawnCompactly() {
        // The same cards with the name as body text: no title row, so today's stat. Screen readers walk the
        // merged nodes; both trees hold the same texts in the same order, and no stat gets a new label.
        fun spoken(role: String) = render(surface(hotelCards(role), hotelData)).nodes
            .mapNotNull { node -> node.config.getOrNull(SemanticsProperties.Text)?.map { it.text }?.takeIf { it.isNotEmpty() } }
        val compact = spoken("heading")
        assertEquals(spoken("body"), compact)
        // Name, then value and unit, then label: the stat is one stop after the name, before the details.
        val name = compact.indexOf(listOf("Glasshouse Central"))
        assertEquals(listOf("126 USD", "Nightly"), compact[name + 1])
        assertEquals(listOf("STATION DISTRICT"), compact[name + 2])
        val stats = render(surface(hotelCards(), hotelData)).nodes.filter { node ->
            node.config.getOrNull(SemanticsProperties.Text)?.firstOrNull()?.text?.endsWith("USD") == true
        }
        assertEquals(2, stats.size)
        stats.forEach { assertNull(it.config.getOrNull(SemanticsProperties.ContentDescription)) }
        // The name stays a heading.
        assertTrue(render(surface(hotelCards(), hotelData)).nodes.single { node ->
            node.config.getOrNull(SemanticsProperties.Text)?.map { it.text } == listOf("Glasshouse Central")
        }.config.contains(SemanticsProperties.Heading))
    }

    @Test fun atTwiceTheFontSizeTheCompactStatWrapsAndNothingIsCutOrEllipsized() {
        for (width in listOf(390, 800)) {
            val rendered = render(surface(hotelCards(), hotelData), width, fontScale = 2f)
            java.io.File(System.getProperty("preview.evidence"), "composed-rows/title-row-stat-font-2x-$width.png").apply { parentFile.mkdirs() }.writeBytes(rendered.png)
            val parts = rendered.partTexts()
            val drawn = rendered.partList()
            // Every text stays inside the card's padding (16 of surface and 12 of card on each side), is never
            // ellipsized, and nothing is drawn over anything else.
            drawn.forEach { (text, bounds, layout) ->
                (0 until layout.lineCount).forEach { assertFalse(layout.isLineEllipsized(it), "$width: \"$text\" is ellipsized") }
                assertTrue(bounds.left >= 28f - 0.5f && bounds.right <= width - 28f + 0.5f, "$width: \"$text\" leaves the card: $bounds")
            }
            for (i in drawn.indices) for (j in i + 1 until drawn.size) {
                val (a, b) = drawn[i] to drawn[j]
                assertFalse(a.second.intersect(b.second).let { it.width > 0.5f && it.height > 0.5f },
                    "$width: \"${a.first}\" ${a.second} overlaps \"${b.first}\" ${b.second}")
            }
            // The title row's texts are not clipped and break only between words. (A plain string's layout in the
            // semantics tree is laid out again on request and can break differently from the drawn text, as the
            // meta row's "OLD QUARTER" does at this size, so only the geometry above is checked for the rest.)
            val titleRow = drawn.filter { it.first in setOf("Glasshouse Central", "Cedar Lantern House", "126 USD", "$1,295 USD", "Nightly") }
            assertEquals(6, titleRow.size, "$width")
            titleRow.forEach { (text, _, layout) ->
                assertFalse(layout.hasVisualOverflow, "$width: \"$text\" is clipped")
                assertBreaksBetweenWords(layout, "$width: $text")
            }
            val labels = drawn.filter { it.first == "Nightly" }
            listOf("126 USD", "$1,295 USD").zip(labels).forEach { (value, label) ->
                val (amountBounds, amount) = parts.getValue(value)
                // The value grows with the text size: a line at least twice the title's 18sp line of 1.34.
                assertTrue(amount.getLineBottom(0) - amount.getLineTop(0) >= 18f * 1.34f * 2f - 1f, "$width: $value")
                // The label follows on the same baseline when the line has room, else starts the next line.
                // ("$" reaches below the baseline, so the baseline is read on "126 USD" only.)
                if (label.second.left >= amountBounds.right) {
                    if (value == "126 USD") assertEquals(rendered.image.baseline(amountBounds), rendered.image.baseline(firstLetter(label.second, 12f)), 1f, "$width: $value")
                } else assertTrue(label.second.top >= amountBounds.bottom - 0.5f && abs(label.second.left - amountBounds.left) < 0.5f, "$width: $amountBounds / ${label.second}")
            }
            if (width == 390) {
                // The long price on a phone: it moves under the name, its value and unit wrap at the space between
                // them, and the label goes under both.
                val (amountBounds, amount) = parts.getValue("$1,295 USD")
                assertTrue(amountBounds.top >= parts.getValue("Cedar Lantern House").first.bottom, "$width")
                assertEquals(listOf("$1,295 ", "USD"), (0 until amount.lineCount).map { amount.layoutInput.text.text.substring(amount.getLineStart(it), amount.getLineEnd(it)) })
                assertTrue(labels[1].second.top >= amountBounds.bottom - 0.5f, "$width")
            }
        }
    }

    @Test fun aStatUnitIsSpacedUnlessItStartsWithASign() {
        // Value–unit space on every stat, compact or not: "148 USD", but "45%" and "30°C".
        val components = """[
            {"id":"root","component":"LPStack_Default","axis":"vertical","gap":"lg","children":["list","share","heat"]},
            {"id":"list","component":"LPStack_Default","axis":"vertical","children":{"componentId":"row","path":"/data/items"}},
            {"id":"row","component":"LPStack_Default","axis":"horizontal","justify":"between","wrap":true,"children":["name","rate"]},
            {"id":"name","component":"LPText_Default","role":"heading","text":{"path":"name"}},
            {"id":"rate","component":"LPStat_Default","value":{"path":"rate"},"unit":{"path":"unit"},"label":"occupancy"},
            {"id":"share","component":"LPStat_Default","value":"45","unit":"%","label":"share"},
            {"id":"heat","component":"LPStat_Default","value":"30","unit":"°C","label":"high"}
        ]"""
        val rendered = render(surface(components, """{"items":[{"name":"Kamo","rate":"92","unit":"%"},{"name":"Gion","rate":"148","unit":"USD"}]}"""))
        val parts = rendered.partTexts()
        listOf("92%", "148 USD", "45%", "30°C").forEach { assertTrue(it in parts, "$it in ${parts.keys}") }
        // The compact one keeps its unit at body size, with nothing in front of the sign.
        val compact = parts.getValue("92%").second.layoutInput.text
        assertEquals("%", compact.text.substring(compact.spanStyles.single().start, compact.spanStyles.single().end))
    }

    private val statRows = """[
        {"id":"root","component":"LPStack_Default","axis":"vertical","gap":"lg","children":["list","plain","plain_stats"]},
        {"id":"list","component":"LPStack_Default","axis":"vertical","children":{"componentId":"row","path":"/data/items"}},
        {"id":"row","component":"LPStack_Default","axis":"horizontal","children":["a","b","c"]},
        {"id":"plain","component":"LPStack_Default","axis":"vertical","children":{"componentId":"row_stats","path":"/data/items"}},
        {"id":"row_stats","component":"LPStack_Default","axis":"horizontal","children":["sa","sb","sc"]},
        {"id":"plain_stats","component":"LPStack_Default","axis":"horizontal","children":["pa","pb","pc"]},
        {"id":"a","component":"LPText_Default","text":{"path":"label"}},
        {"id":"b","component":"LPStat_Default","value":{"path":"one"}},
        {"id":"c","component":"LPStat_Default","value":{"path":"two"}},
        {"id":"sa","component":"LPStat_Default","value":{"path":"three"}},
        {"id":"sb","component":"LPStat_Default","value":{"path":"four"}},
        {"id":"sc","component":"LPStat_Default","value":{"path":"five"}},
        {"id":"pa","component":"LPStat_Default","value":"$1,111,111,111.11"},
        {"id":"pb","component":"LPStat_Default","value":"$2,222,222,222.22"},
        {"id":"pc","component":"LPStat_Default","value":"$3,333,333,333.33"}
    ]"""

    @Test fun composedRowsNeverSwitchToAColumnButOrdinaryRowsStillDo() {
        val rendered = render(surface(statRows, """{"items":[{"label":"Quarter","one":"$4,237,923,456.78","two":"$987,654,321.09",
            "three":"$4,111,111,111.11","four":"$4,222,222,222.22","five":"$4,333,333,333.33"}]}"""), 320)
        val texts = rendered.texts()
        fun tops(vararg values: String) = values.map { texts.getValue(it).first.top }.distinct()
        // Without a flexible child (today's widths) the row stays one row.
        assertEquals(1, tops("$4,111,111,111.11", "$4,222,222,222.22", "$4,333,333,333.33").size)
        // With one (R2), numbers too wide to sit beside the text's longest word wrap onto the next line
        // instead of being squeezed; each stays whole on one line and inside the row.
        listOf("$4,237,923,456.78", "$987,654,321.09").forEach { value ->
            val (bounds, layout) = texts.getValue(value)
            assertEquals(1, layout.lineCount, value)
            assertTrue(bounds.right <= 320f - 16f + 0.5f, "$value: $bounds")
        }
        assertEquals(1, texts.getValue("Quarter").second.lineCount)
        assertTrue(texts.getValue("Quarter").first.bottom <= texts.getValue("$4,237,923,456.78").first.top)
        // The same three stats outside a composed row still fall back to a column at this width.
        assertEquals(3, tops("$1,111,111,111.11", "$2,222,222,222.22", "$3,333,333,333.33").size)
    }

    private fun listSurface(template: String, itemDividers: String?) = surface("""[
        {"id":"root","component":"LPStack_Default","axis":"vertical","gap":"md","children":{"componentId":"$template","path":"/data/items"}},
        {"id":"stack_row","component":"LPStack_Default","axis":"horizontal","children":["name"]},
        {"id":"card_row","component":"LPCard_Default","children":["name"]},
        {"id":"name","component":"LPText_Default","role":"body","text":{"path":"name"}}
    ]""", """{"items":[{"name":"First"},{"name":"Second"},{"name":"Third"}]}""", itemDividers)

    @Test fun stackTemplatesGetFullWidthDividersButCardsAndNoneDoNot() {
        val density = 2f
        val shown = render(listSurface("stack_row", null), density = density)
        // Absent, inset and full all draw the same full-width rule; `none` draws nothing.
        assertContentEquals(shown.png, render(listSurface("stack_row", "inset"), density = density).png)
        assertContentEquals(shown.png, render(listSurface("stack_row", "full"), density = density).png)
        val none = render(listSurface("stack_row", "none"), density = density)
        assertFalse(shown.png.contentEquals(none.png))
        // The rule sits in the middle of the gap between two rows, across the whole row width.
        val texts = shown.texts()
        val (first, _) = texts.getValue("First")
        val (second, _) = texts.getValue("Second")
        val y = ((first.bottom + second.top) / 2f).toInt()
        val border = 0xFFE4E4E4.toInt()
        assertEquals(border, shown.image.getRGB((20 * density).toInt(), y), "rule at y=$y")
        assertEquals(border, shown.image.getRGB(shown.image.width - (20 * density).toInt(), y))
        assertEquals(0xFFFFFFFF.toInt(), none.image.getRGB((20 * density).toInt(), y))
        // Only between rows: nothing under the last one.
        val (third, _) = texts.getValue("Third")
        assertEquals(0xFFFFFFFF.toInt(), shown.image.getRGB((20 * density).toInt(), (third.bottom + 8 * density).toInt()))
        // Card templates are framed already: the hint changes nothing.
        assertContentEquals(render(listSurface("card_row", null), density = density).png, render(listSurface("card_row", "none"), density = density).png)
    }

    @Test fun aRowButtonReadsItsDescriptionAfterItsName() {
        val rendered = render(surface("""[
            {"id":"root","component":"LPStack_Default","axis":"vertical","children":["list","plain"]},
            {"id":"list","component":"LPStack_Default","axis":"vertical","children":{"componentId":"row","path":"/data/items"}},
            {"id":"row","component":"LPStack_Default","axis":"horizontal","children":["name","view","reserve"]},
            {"id":"name","component":"LPText_Default","text":{"path":"name"}},
            {"id":"view","component":"LPButton_Default","label":"View","accessibility":{"description":{"path":"name"}}},
            {"id":"reserve","component":"LPButton_Default","label":"Book","accessibility":{"label":"Reserve","description":{"path":"name"}}},
            {"id":"plain","component":"LPButton_Default","label":"Open","accessibility":{"description":"Not in a row"}}
        ]""", """{"items":[{"name":"Hanami Machiya Inn"},{"name":"Kamo River Hotel"}]}"""))
        val buttons = rendered.nodes.filter { it.config.getOrNull(SemanticsProperties.Role) == Role.Button }
        fun spoken(node: Node) = node.config.getOrNull(SemanticsProperties.ContentDescription)
        val described = buttons.mapNotNull(::spoken).flatten()
        assertEquals(listOf("View, Hanami Machiya Inn", "Reserve, Hanami Machiya Inn", "View, Kamo River Hotel", "Reserve, Kamo River Hotel"), described)
        // The visible label is unchanged.
        assertEquals(2, rendered.allText().count { it == "View" })
        // Outside a composed row a description changes nothing.
        val plain = buttons.single { node -> node.config.getOrNull(SemanticsProperties.Text)?.any { it.text == "Open" } == true }
        assertNull(spoken(plain))
    }
}
