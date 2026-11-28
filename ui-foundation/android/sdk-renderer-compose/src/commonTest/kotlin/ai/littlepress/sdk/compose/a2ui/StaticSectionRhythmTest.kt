package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.StaticNode
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertEquals

// The same decisions are asserted in
// ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/StaticSectionRhythmTests.swift, and
// measured in a browser by playground/web/tests/e2e/section-rhythm.spec.ts.
class StaticSectionRhythmTest {
    private val lead = StaticSectionRhythm.SECTION_GAP_DP - 16

    private fun text(id: String, role: String) = StaticNode(id, "LPText_Default", buildJsonObject { put("role", role); put("text", id) }, emptyList())
    private fun kicker(id: String) = StaticNode(id, "LPKicker_Default", buildJsonObject { put("text", id) }, emptyList())
    private fun chart(id: String) = StaticNode(id, "InsightChart_BarChart", JsonObject(emptyMap()), emptyList())
    private fun stack(id: String, vararg children: StaticNode, gap: String? = "md", axis: String = "vertical", rhythm: String? = null) =
        StaticNode(id, "LPStack_Default", buildJsonObject {
            put("axis", axis)
            if (gap != null) put("gap", gap)
            if (rhythm != null) put("rhythm", rhythm)
        }, children.toList())

    @Test
    fun aSectionHeadingAfterAChartSitsFurtherAwayThanTheChartDoes() {
        // The reported report: two section columns, the second opening with its heading.
        val first = stack("first", text("h1", "title"), text("p1", "body"), chart("chart"), text("cap", "caption"))
        val second = stack("second", text("h2", "title"), text("p2", "body"))
        val root = stack("root", first, second)
        assertEquals(lead, StaticSectionRhythm.extraSpaceAboveDp(root, 1))
        assertEquals(20, lead)
        // A heading written straight after the caption, in the same column, gets the same space.
        val flat = stack("flat", text("p", "body"), chart("c"), text("cap", "caption"), text("h", "title"), text("p2", "body"))
        assertEquals(lead, StaticSectionRhythm.extraSpaceAboveDp(flat, 3))
        // Text after text and text after a heading keep the stack gap.
        assertEquals(0, StaticSectionRhythm.extraSpaceAboveDp(flat, 4))
        assertEquals(0, StaticSectionRhythm.extraSpaceAboveDp(first, 1))
    }

    @Test
    fun aThemeWithASmallerSectionGapThanTheStackGapAddsNothingInsteadOfANegativePadding() {
        // A valid theme may set `blockGap + xs` under 16; Compose padding throws on negatives.
        val root = stack("root", text("p", "body"), text("h", "title"))
        assertEquals(0, StaticSectionRhythm.extraSpaceAboveDp(root, 1, sectionGapDp = 10))
        assertEquals(0, StaticSectionRhythm.extraSpaceAboveDp(root, 1, sectionGapDp = 16))
        assertEquals(4, StaticSectionRhythm.extraSpaceAboveDp(root, 1, sectionGapDp = 20))
    }

    @Test
    fun theFirstChildIsNeverPushedDown() {
        // A card or surface that starts with its title, directly or through a column, is unchanged.
        val root = stack("root", stack("first", text("h1", "title"), text("p1", "body")), stack("second", text("h2", "title")))
        assertEquals(0, StaticSectionRhythm.extraSpaceAboveDp(root, 0))
        assertEquals(0, StaticSectionRhythm.extraSpaceAboveDp(root.children[0], 0))
        assertEquals(0, StaticSectionRhythm.extraSpaceAboveDp(root, 5))
    }

    @Test
    fun anAuthorSetGapIsNotStackedAndRowsAreUntouched() {
        for (gap in listOf("xs", "sm", "lg", "none")) {
            assertEquals(0, StaticSectionRhythm.extraSpaceAboveDp(stack("s", text("p", "body"), text("h", "title"), gap = gap), 1), gap)
        }
        for (rhythm in listOf("tight", "loose")) {
            assertEquals(0, StaticSectionRhythm.extraSpaceAboveDp(stack("s", text("p", "body"), text("h", "title"), rhythm = rhythm), 1), rhythm)
        }
        // No gap at all is the default rhythm.
        assertEquals(lead, StaticSectionRhythm.extraSpaceAboveDp(stack("s", text("p", "body"), text("h", "title"), gap = null), 1))
        assertEquals(0, StaticSectionRhythm.extraSpaceAboveDp(stack("row", text("p", "body"), text("h", "title"), axis = "horizontal"), 1))
        // A horizontal header row is not a section column.
        val headerRow = stack("row", text("h", "title"), chart("c"), axis = "horizontal")
        assertEquals(0, StaticSectionRhythm.extraSpaceAboveDp(stack("s", text("p", "body"), headerRow), 1))
    }

    @Test
    fun onlyTitlesAndHeadlinesOpenASectionAndAKickerKeepsItsHeading() {
        for (role in listOf("heading", "body", "caption", "display")) {
            assertEquals(0, StaticSectionRhythm.extraSpaceAboveDp(stack("s", chart("c"), text("t", role)), 1), role)
        }
        assertEquals(lead, StaticSectionRhythm.extraSpaceAboveDp(stack("s", chart("c"), text("t", "headline")), 1))
        assertEquals(0, StaticSectionRhythm.extraSpaceAboveDp(stack("s", text("p", "body"), kicker("k"), text("h", "title")), 2))
    }

    @Test
    fun aColumnOpensASectionThroughTwoNestedStacksAtMost() {
        val twoDeep = stack("outer", stack("inner", text("h", "title"), text("p", "body")))
        assertEquals(lead, StaticSectionRhythm.extraSpaceAboveDp(stack("root", chart("c"), twoDeep), 1))
        val threeDeep = stack("outer", stack("middle", stack("inner", text("h", "title"))))
        assertEquals(0, StaticSectionRhythm.extraSpaceAboveDp(stack("root", chart("c"), threeDeep), 1))
        // The heading has to be the column's first child.
        val late = stack("late", text("p", "body"), text("h", "title"))
        assertEquals(0, StaticSectionRhythm.extraSpaceAboveDp(stack("root", chart("c"), late), 1))
    }
}
