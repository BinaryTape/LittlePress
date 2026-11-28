package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.compose.atlas.atlasStaticRenderers
import ai.littlepress.sdk.compose.atlas.readScatterChart
import ai.littlepress.sdk.compose.atlas.scatterChartLabel
import ai.littlepress.sdk.compose.atlas.scatterTable
import ai.littlepress.sdk.compose.atlas.strings
import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.records
import ai.littlepress.sdk.runtime.WidgetSurfaceDecoder
import ai.littlepress.sdk.runtime.string
import ai.littlepress.sdk.runtime.text
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.double
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * The shared whole-answer cases from `ui-foundation/surface/contracts/fixtures/renderer/answer-blocks.json`,
 * synced here by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`: what each rich-text block
 * draws and with which marks, the list markers, and the link bindings. The Web renderer and SwiftUI
 * (`AnswerBlocksConformanceTests.swift`) assert the same cases.
 */
class AnswerBlocksConformanceTest {
    private val fixture = Json.parseToJsonElement(
        checkNotNull(javaClass.classLoader.getResourceAsStream("answer-blocks.json")) {
            "Missing synced Foundation fixture answer-blocks.json"
        }.bufferedReader().use { it.readText() },
    ).jsonObject
    private val expect = fixture.getValue("expect").jsonObject
    private val root = WidgetSurfaceDecoder.decode(artifact(fixture.getValue("messages").jsonArray)).surface.root

    @Test
    fun theRootHoldsTheBlocksInOrder() {
        assertEquals(expect.getValue("rootChildren").jsonArray.map { it.jsonPrimitive.content }, root.children.map { it.sourceId })
        val charts = expect.getValue("charts").jsonObject.keys
        root.children.forEach { child ->
            canonicalStaticName(child.component).let { name ->
                if (child.sourceId in charts) assertTrue(name in atlasStaticComponents, name)
                else assertTrue(name in answerBlockComponents || name in answerTableCodeComponents || name == "lp.divider", name)
            }
        }
    }

    @Test
    fun richTextDrawsTheSpansWithTheirMarks() {
        for ((id, value) in expect.getValue("richText").jsonObject) {
            val want = value.jsonObject
            val node = checkNotNull(root.find(id)) { "No block $id" }
            assertEquals("rich-text", answerBlockComponents[canonicalStaticName(node.component)], id)
            assertEquals(want.string("role"), node.props.string("role"), id)
            val level = want["headingLevel"]?.takeIf { it !is JsonNull }?.jsonPrimitive?.int
            assertEquals(level, node.props["headingLevel"]?.jsonPrimitive?.int, id)
            assertEquals(level != null, answerTextStyle(node.props.string("role")).heading, "$id: heading semantics")
            val drawn = answerAnnotatedString(node.props["content"] as JsonArray, codeBackground, linkColor)
            assertEquals(want.text("text"), drawn.text, id)
            var offset = 0
            for (span in want.getValue("spans").jsonArray.map { it.jsonObject }) {
                val text = span.getValue("text").jsonPrimitive.content
                val marks = (span["marks"] as? JsonArray).orEmpty().map { it.jsonPrimitive.content }.toSet()
                assertMarks(drawn, offset, offset + text.length, marks, linked = span["action"] != null, "$id '$text'")
                offset += text.length
            }
        }
    }

    @Test
    fun listsDrawTheMarkersForTheirDepth() {
        for ((id, value) in expect.getValue("lists").jsonObject) {
            val want = value.jsonObject
            val node = checkNotNull(root.find(id)) { "No list $id" }
            val ordered = want.getValue("ordered").jsonPrimitive.content.toBoolean()
            val start = node.props["start"]?.jsonPrimitive?.int ?: 1
            // The fixture counts depth from 1 at the outermost list.
            val depth = want.getValue("depth").jsonPrimitive.int - 1
            assertEquals(
                want.getValue("markers").jsonArray.map { it.jsonPrimitive.content },
                node.children.indices.map { answerListMarker(ordered, start + it, depth) },
                id,
            )
            want["checked"]?.jsonArray?.let { checked ->
                assertEquals(checked.map { it.jsonPrimitive.booleanOrNull }, node.children.map { it.props["checked"]?.jsonPrimitive?.booleanOrNull }, id)
            }
        }
    }

    @Test
    fun eachLinkIsItsOwnBindingKeyedByItsSpanPath() {
        for (link in expect.getValue("links").jsonArray.map { it.jsonObject }) {
            val node = checkNotNull(root.find(link.string("component")!!))
            val key = answerSpanActionKey("content/${link.getValue("span").jsonPrimitive.int}")
            val binding = assertNotNull(node.actions[key], "${node.sourceId}: no binding for $key")
            assertEquals("openUrl", binding.name)
            assertEquals(link.text("url"), binding.payload.text("url"))
            val span = (node.props["content"] as JsonArray)[link.getValue("span").jsonPrimitive.int].jsonObject
            assertEquals(link.text("text"), span.text("text"))
        }
        // Two links in one paragraph do not share a binding.
        val b11 = checkNotNull(root.find("b11"))
        assertEquals(setOf("content/1", "content/3"), b11.actions.keys)
    }

    @Test
    fun tablesKeepTheirCellsSpansAndAlignment() {
        for ((id, value) in expect.getValue("tables").jsonObject) {
            val want = value.jsonObject
            val node = checkNotNull(root.find(id))
            assertEquals("table", answerTableCodeComponents[canonicalStaticName(node.component)], id)
            assertEquals(want.getValue("columns").jsonPrimitive.int, (node.props["columns"] as JsonArray).size, id)
            assertEquals(want.getValue("align").jsonArray.map { it.jsonPrimitive.content },
                (node.props["columns"] as JsonArray).map { it.jsonObject.string("align") }, id)
            val rows = answerTableRows(node.props)
            fun texts(section: String) = rows.filter { it.section == section }.map { row ->
                row.cells.map { answerAnnotatedString(it["content"] as? JsonArray, codeBackground, linkColor).text }
            }
            assertEquals(want.getValue("header").jsonArray.map { r -> r.jsonArray.map { it.jsonPrimitive.content } }, texts("header"), id)
            assertEquals(want.getValue("rows").jsonArray.map { r -> r.jsonArray.map { it.jsonPrimitive.content } }, texts("rows"), id)
            // `colSpans` lists the body rows.
            assertEquals(want.getValue("colSpans").jsonArray.map { r -> r.jsonArray.map { it.jsonPrimitive.int } },
                rows.filter { it.section == "rows" }.map { row -> row.cells.map(::answerCellSpan) }, id)
            want["rowSpans"]?.let { spans ->
                assertEquals(spans.jsonArray.map { r -> r.jsonArray.map { it.jsonPrimitive.int } },
                    rows.filter { it.section == "rows" }.map { row -> row.cells.map(::answerCellRowSpan) }, id)
            }
            val sections = want["sectionRows"]?.jsonArray?.map { it.jsonPrimitive.int }.orEmpty()
            val footer = want["footerRows"]?.jsonPrimitive?.int ?: 0
            assertEquals(sections.toSet(), answerTableSectionRows(node.props), id)
            assertEquals(footer, answerTableFooterRows(node.props), id)
            // Each body row is drawn as a section title, a footer row or an ordinary row.
            val body = rows.filter { it.section == "rows" }
            assertEquals(body.indices.map { index ->
                when {
                    index >= body.size - footer -> AnswerTableRowKind.Footer
                    index in sections -> AnswerTableRowKind.Section
                    else -> AnswerTableRowKind.Body
                }
            }, body.map { it.kind }, id)
            want["placed"]?.let { placed ->
                assertEquals(placed.jsonArray.map { cell -> cell.jsonArray.map { it.jsonPrimitive.int } },
                    answerTablePlacement(node.props).map { listOf(it.row, it.column, it.rowSpan, it.colSpan) }, id)
            }
        }
    }

    @Test
    fun codeBlocksDrawTheTokensAndCopyTheFullCode() {
        for ((id, value) in expect.getValue("code").jsonObject) {
            val want = value.jsonObject
            val node = checkNotNull(root.find(id))
            assertEquals(want.text("language"), node.props.string("language"), id)
            val tokens = node.props["tokens"] as JsonArray
            assertEquals(want.getValue("tokenCount").jsonPrimitive.int, tokens.size, id)
            val drawn = answerCodeText(node.props.string("code")!!, tokens) { androidx.compose.ui.text.SpanStyle() }
            assertEquals(want.text("text"), drawn.text, id)
            assertEquals(want.text("copyText"), node.props.string("code"), id)
            // Tokens that do not spell the code are not trusted: the code is drawn as plain text.
            assertEquals(want.text("text"), answerCodeText(node.props.string("code")!!, JsonArray(tokens.drop(1))) { androidx.compose.ui.text.SpanStyle() }.text)
        }
        for ((id, value) in expect.getValue("math").jsonObject) {
            assertEquals(value.jsonObject.text("tex"), checkNotNull(root.find(id)).props.string("tex"), id)
        }
    }

    @Test
    fun aLinkAfterASpanningCellIsFoundByItsCellIndex() {
        val messages = Json.parseToJsonElement("""[{"version":"v1.0","createSurface":{"surfaceId":"s","catalogId":"base","components":[
            {"id":"root","component":"LPStack_Default","children":["t"]},
            {"id":"t","component":"LPTable_Default","columns":[{"align":"start"},{"align":"start"},{"align":"start"}],
             "rows":[[{"content":[{"text":"Wide"}],"colSpan":2},{"content":[{"text":"Terms","action":{"functionCall":{"call":"openUrl","args":{"url":"https://example.com/terms"}}}}]}]]}
        ]}}]""").jsonArray
        val table = checkNotNull(WidgetSurfaceDecoder.decode(artifact(messages)).surface.root.find("t"))
        val row = answerTableRows(table.props).single()
        // The cell sits at index 1 of its row but starts in layout column 2.
        val path = answerCellContentPath(row, 1)
        val asked = mutableListOf<String>()
        answerAnnotatedString(row.cells[1]["content"] as JsonArray, codeBackground, linkColor, path) { asked += it; null }
        assertEquals(listOf("rows/0/1/content/0"), asked)
        assertEquals(setOf("rows/0/1/content/0"), table.actions.keys)
    }

    @Test
    fun aLinkGoesToTheHostThatTakesItAndOtherwiseOpensItself() = kotlinx.coroutines.runBlocking {
        val b11 = checkNotNull(root.find("b11"))
        val opened = mutableListOf<String>()
        // No Host handler: the renderer opens the URL itself.
        StaticRenderContext(surfaceId = "surface.answer-blocks", interactive = true).also { it.actionSession = WidgetActionSession(this) { null } }
            .openLink(b11, "content/1") { opened += it }
        assertEquals(listOf("https://example.com/bill"), opened)
        // A Host that takes it gets the action, and nothing opens.
        val calls = mutableListOf<String>()
        val context = StaticRenderContext(surfaceId = "surface.answer-blocks", interactive = true)
        context.actionSession = WidgetActionSession(this) {
            object : ai.littlepress.sdk.export.WidgetActionHandler {
                override fun canHandle(action: ai.littlepress.sdk.export.WidgetAction) = true
                override fun execute(invocation: ai.littlepress.sdk.export.WidgetActionInvocation): java.util.concurrent.CompletionStage<ai.littlepress.sdk.export.ActionOutcome> {
                    calls += invocation.action.payload.text("url")!!
                    return java.util.concurrent.CompletableFuture.completedFuture(ai.littlepress.sdk.export.ActionOutcome.Succeeded("Opened."))
                }
            }
        }
        context.openLink(b11, "content/3") { opened += it }
        kotlinx.coroutines.yield()
        assertEquals(listOf("https://example.com/help"), calls)
        assertEquals(listOf("https://example.com/bill"), opened)
        // Only http(s) and mailto open by themselves.
        assertEquals(null, answerLinkUrl(buildJsonObject { put("url", "javascript:alert(1)") }))
        assertEquals(null, answerLinkUrl(buildJsonObject { put("url", "intent://scan") }))
        assertEquals(null, answerLinkUrl(buildJsonObject { put("url", "https://") }))
        assertEquals("https://example.com/a", answerLinkUrl(buildJsonObject { put("url", " https://example.com/a ") }))
        assertEquals("mailto:help@example.com", answerLinkUrl(buildJsonObject { put("url", "mailto:help@example.com") }))
    }

    @Test
    fun aLinkThePlatformCannotOpenShowsAFailureInsteadOfCrashing() = kotlinx.coroutines.runBlocking {
        val b11 = checkNotNull(root.find("b11"))
        val context = StaticRenderContext(surfaceId = "surface.answer-blocks", interactive = true).also { it.actionSession = WidgetActionSession(this) { null } }
        context.openLink(b11, "content/1") { throw IllegalArgumentException("No Activity found to handle Intent") }
        val record = checkNotNull(context.actionSession!!.records.values.single())
        assertEquals("b11", record.feedbackScope)
        assertEquals("link_unavailable", (record.outcome as ai.littlepress.sdk.export.ActionOutcome.Failed).code)
        // A failed link can be tried again, and the other link is untouched.
        assertTrue(!context.actionBlocked(b11, "content/1") && !context.actionBlocked(b11, "content/3"))
        // The other link fails too; then the first opens after all: only its own failure goes.
        context.openLink(b11, "content/3") { throw IllegalArgumentException("No Activity found to handle Intent") }
        context.openLink(b11, "content/1") {}
        assertEquals(listOf("b11#content/3"), context.actionSession!!.records.values.map { it.nodeId })
    }

    @Test
    fun aPendingLinkDoesNotBlockTheOtherLinkInTheSameParagraph() = kotlinx.coroutines.runBlocking {
        val b11 = checkNotNull(root.find("b11"))
        val first = java.util.concurrent.CompletableFuture<ai.littlepress.sdk.export.ActionOutcome>()
        val context = StaticRenderContext(surfaceId = "surface.answer-blocks", interactive = true)
        context.actionSession = WidgetActionSession(this) {
            object : ai.littlepress.sdk.export.WidgetActionHandler {
                override fun canHandle(action: ai.littlepress.sdk.export.WidgetAction) = true
                override fun execute(invocation: ai.littlepress.sdk.export.WidgetActionInvocation) = first
            }
        }
        context.dispatchAction(b11, "content/1")
        assertTrue(context.actionRunning(b11, "content/1"))
        assertTrue(!context.actionBlocked(b11, "content/3"), "帮助中心 must stay available while 账单说明 is pending")
        first.complete(ai.littlepress.sdk.export.ActionOutcome.Failed("declined", "Declined.", false)); kotlinx.coroutines.yield()
        assertTrue(context.actionBlocked(b11, "content/1"))
        assertTrue(!context.actionBlocked(b11, "content/3"), "帮助中心 must stay available after 账单说明 failed")
    }

    @Test
    fun theScatterChartDrawsEveryPointOnTheAxesItNames() {
        for ((id, value) in expect.getValue("charts").jsonObject) {
            val want = value.jsonObject
            val node = checkNotNull(root.find(id)) { "No chart $id" }
            assertEquals(want.string("component"), node.component, id)
            assertTrue(node.component in atlasStaticRenderers, id)
            assertEquals(want.string("accessibilityLabel"), scatterChartLabel(node.props), id)
            val model = assertNotNull(
                readScatterChart(node.props.records("items"), node.props.text("labelField"), node.props.strings("seriesFields"), node.props.strings("seriesLabels")),
                id,
            )
            assertEquals(want.getValue("series").jsonArray.map { it.jsonPrimitive.content }, model.series.map { it.label }, id)
            assertEquals(want.getValue("points").jsonPrimitive.int, model.points.size, id)
            assertEquals(want.getValue("xTicks").jsonArray.map { it.jsonPrimitive.double }, model.x.ticks, id)
            assertEquals(want.getValue("yTicks").jsonArray.map { it.jsonPrimitive.double }, model.y.ticks, id)
            val table = scatterTable(model, node.props.text("xAxisLabel")!!, node.props.text("unit"))
            assertEquals(want.getValue("tableColumns").jsonArray.map { it.jsonPrimitive.content }, table.columns, id)
            assertEquals(
                want.getValue("tableRows").jsonArray.map { row -> row.jsonArray.map { it.jsonPrimitive.content } },
                table.rows.map { (x, cells) -> listOf(x) + cells },
                id,
            )
        }
    }

    private val codeBackground = Color(0xFFF7F7F7)
    private val linkColor = Color(0xFFE31C2D)

    private fun assertMarks(drawn: AnnotatedString, start: Int, end: Int, marks: Set<String>, linked: Boolean, label: String) {
        val styles = drawn.spanStyles.filter { it.start <= start && it.end >= end }.map { it.item }
        fun any(check: (androidx.compose.ui.text.SpanStyle) -> Boolean) = styles.any(check)
        assertEquals("bold" in marks, any { it.fontWeight == FontWeight.Bold }, "$label bold")
        assertEquals("italic" in marks, any { it.fontStyle == FontStyle.Italic }, "$label italic")
        assertEquals("code" in marks, any { it.fontFamily == FontFamily.Monospace && it.background == codeBackground }, "$label code")
        assertEquals("strikethrough" in marks, any { it.textDecoration?.contains(TextDecoration.LineThrough) == true }, "$label strikethrough")
        // A link is underlined too, so underline is only checked for unlinked spans.
        if (!linked) assertEquals("underline" in marks, any { it.textDecoration?.contains(TextDecoration.Underline) == true }, "$label underline")
        else assertTrue(any { it.color == linkColor }, "$label link style")
    }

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

    private fun StaticNode.find(sourceId: String): StaticNode? =
        if (this.sourceId == sourceId) this else children.firstNotNullOfOrNull { it.find(sourceId) }
}
