package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.WidgetActionBinding
import kotlinx.serialization.json.*
import kotlin.test.*

class StaticComposedRowsTest {
    private fun node(component: String, composed: Boolean = true, template: String? = null, children: List<StaticNode> = emptyList(),
        root: Boolean = false, actions: Map<String, WidgetActionBinding> = emptyMap(), props: JsonObjectBuilder.() -> Unit = {}) =
        StaticNode(component, component, buildJsonObject(props), children, actions = actions, composedRow = composed,
            composedTemplate = template, composedRowRoot = root)

    private fun row(vararg children: StaticNode, composed: Boolean = true, wrap: Boolean = false, axis: String = "horizontal") =
        node("LPStack_Default", composed, children = children.toList()) { put("axis", axis); put("wrap", wrap) }

    @Test fun flexibleChildrenAreStacksAndTextRoles() {
        listOf("LPStack_Default", "lp.stack", "LPText_Default", "LPMetaRow_Default", "LPKicker_Default", "LPProgress_Default")
            .forEach { assertTrue(StaticComposedRows.isFlexible(node(it)), it) }
        listOf("LPChip_Default", "LPStat_Default", "LPIcon_Default", "LPAvatar_Default", "LPImage_Default", "LPButton_Default",
            "lp.action-row", "LPCard_Default").forEach { assertFalse(StaticComposedRows.isFlexible(node(it)), it) }
    }

    @Test fun onlyAnImageDirectlyInAComposedHorizontalStackIsAThumbnail() {
        val image = node("LPImage_Default")
        assertTrue(StaticComposedRows.isThumbnail(row(image), image))
        assertTrue(StaticComposedRows.isThumbnail(row(image, wrap = true), image))
        assertFalse(StaticComposedRows.isThumbnail(row(image, composed = false), image))
        assertFalse(StaticComposedRows.isThumbnail(row(image, axis = "vertical"), image))
        val avatar = node("LPAvatar_Default")
        assertFalse(StaticComposedRows.isThumbnail(row(avatar), avatar))
        val actionRow = node("lp.action-row", children = listOf(image)) { put("axis", "horizontal") }
        assertFalse(StaticComposedRows.isThumbnail(actionRow, image))
    }

    @Test fun widthIsDistributedOnlyInComposedNonWrappingRowsWithAFlexibleChild() {
        val text = node("LPText_Default")
        val chip = node("LPChip_Default")
        assertTrue(StaticComposedRows.distributesWidth(row(node("LPImage_Default"), text, chip)))
        assertFalse(StaticComposedRows.distributesWidth(row(chip, node("LPStat_Default"))))
        assertFalse(StaticComposedRows.distributesWidth(row(text, chip, wrap = true)))
        assertFalse(StaticComposedRows.distributesWidth(row(text, chip, composed = false)))
        assertFalse(StaticComposedRows.distributesWidth(row(text, chip, axis = "vertical")))
    }

    @Test fun aRowOfFlexibleChildrenOnlyFlowsLikeTextInsteadOfSplitting() {
        val place = node("LPMetaRow_Default")
        val rating = node("LPMetaRow_Default")
        listOf(row(place, rating), row(node("LPText_Default"), node("LPStack_Default")), row(node("LPKicker_Default"), node("LPProgress_Default"))).forEach {
            assertTrue(StaticComposedRows.flowsAsText(it))
            assertFalse(StaticComposedRows.distributesWidth(it))
        }
        // One fixed child keeps R2's split; wrapping, vertical, empty and non-composed rows are not affected.
        assertFalse(StaticComposedRows.flowsAsText(row(place, node("LPChip_Default"))))
        assertTrue(StaticComposedRows.distributesWidth(row(place, node("LPChip_Default"))))
        assertFalse(StaticComposedRows.flowsAsText(row(place, rating, wrap = true)))
        assertFalse(StaticComposedRows.flowsAsText(row(place, rating, axis = "vertical")))
        assertFalse(StaticComposedRows.flowsAsText(row()))
        assertFalse(StaticComposedRows.flowsAsText(row(place, rating, composed = false)))
    }

    @Test fun dividersFollowStackTemplatesAndTheSurfaceHint() {
        val stackList = node("LPStack_Default", composed = false, template = "LPStack_Default")
        listOf(null, "inset", "full").forEach { assertTrue(StaticComposedRows.dividesRows(stackList, it), it.toString()) }
        assertFalse(StaticComposedRows.dividesRows(stackList, "none"))
        assertTrue(StaticComposedRows.dividesRows(node("lp.stack", composed = false, template = "lp.stack"), null))
        assertFalse(StaticComposedRows.dividesRows(node("LPStack_Default", composed = false, template = "LPCard_Default"), null))
        // A list-row template never sets composedTemplate, and neither does a static stack.
        assertFalse(StaticComposedRows.dividesRows(node("LPStack_Default", composed = false), null))
    }

    @Test fun onlyAComposedRowRootStackOrCardWithATapActionIsTappable() {
        val tap = mapOf("tapAction" to WidgetActionBinding("row.open", buildJsonObject { put("id", "a") }))
        listOf("LPStack_Default", "lp.stack", "LPCard_Default", "lp.card").forEach {
            assertTrue(StaticComposedRows.isTappable(node(it, root = true, actions = tap)), it)
        }
        // Not a nested stack, not outside a composed row, not without the action or under another key.
        assertFalse(StaticComposedRows.isTappable(node("LPStack_Default", root = false, actions = tap)))
        assertFalse(StaticComposedRows.isTappable(node("LPStack_Default", composed = false, root = false, actions = tap)))
        assertFalse(StaticComposedRows.isTappable(node("LPStack_Default", root = true)))
        assertFalse(StaticComposedRows.isTappable(node("LPStack_Default", root = true,
            actions = mapOf("action" to WidgetActionBinding("row.open", JsonObject(emptyMap()))))))
        // Only stacks and cards: other roots, the action row and the ad container keep their own behaviour.
        listOf("LPText_Default", "lp.action-row", "lp.ad-container", "LPListRow_Default").forEach {
            assertFalse(StaticComposedRows.isTappable(node(it, root = true, actions = tap)), it)
        }
    }

    @Test fun onlyAStatBesideAHeadingOrTitleInAComposedHorizontalRowIsATitleRowStat() {
        fun text(role: String?) = node("LPText_Default") { role?.let { put("role", it) } }
        val stat = node("LPStat_Default")
        listOf("heading", "title").forEach { assertTrue(StaticComposedRows.isTitleRowStat(row(text(it), stat), stat), it) }
        // Whatever the row's wrap, and under either name of either component.
        assertTrue(StaticComposedRows.isTitleRowStat(row(text("heading"), stat, wrap = true), stat))
        val canonical = node("lp.stat")
        val canonicalRow = node("lp.stack", children = listOf(node("lp.text") { put("role", "title") }, canonical)) { put("axis", "horizontal") }
        assertTrue(StaticComposedRows.isTitleRowStat(canonicalRow, canonical))
        // Not outside a composed row, not in a vertical stack, not beside other text roles or no text at all.
        assertFalse(StaticComposedRows.isTitleRowStat(row(text("heading"), stat, composed = false), stat))
        assertFalse(StaticComposedRows.isTitleRowStat(row(text("heading"), stat, axis = "vertical"), stat))
        listOf("body", "caption", "display", "headline", "dek", null).forEach {
            assertFalse(StaticComposedRows.isTitleRowStat(row(text(it), stat), stat), it.toString())
        }
        assertFalse(StaticComposedRows.isTitleRowStat(row(node("LPChip_Default"), stat), stat))
        assertFalse(StaticComposedRows.isTitleRowStat(row(stat), stat))
        // The title must be directly in the row: one inside a nested column does not count.
        val column = node("LPStack_Default", children = listOf(text("heading"))) { put("axis", "vertical") }
        assertFalse(StaticComposedRows.isTitleRowStat(row(column, stat), stat))
        // Only the stat: the title, a chip or a kicker with a heading role beside it are not affected.
        val heading = text("heading")
        assertFalse(StaticComposedRows.isTitleRowStat(row(heading, stat), heading))
        val kicker = node("LPKicker_Default") { put("role", "heading") }
        assertFalse(StaticComposedRows.isTitleRowStat(row(kicker, stat), stat))
        assertFalse(StaticComposedRows.isTitleRowStat(node("lp.action-row", children = listOf(heading, stat)) { put("axis", "horizontal") }, stat))
    }

    @Test fun flexiblePartsShareEquallyButNeverGoBelowTheirLongestWord() {
        // Equal shares when every minimum fits, the leftover pixel to the first part.
        assertEquals(listOf(51, 50), shareWithMinimums(101, listOf(10, 20)))
        // A part whose longest word is wider keeps it; the others share the rest.
        assertEquals(listOf(140, 60), shareWithMinimums(200, listOf(140, 20)))
        assertEquals(listOf(120, 40, 40), shareWithMinimums(200, listOf(120, 30, 10)))
        assertEquals(listOf(0, 0), shareWithMinimums(-5, listOf(0, 0)))
    }
}
