package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.string

/**
 * Web `renderer.css` "Section headings": a section boundary separates more strongly than
 * anything inside a section.
 *
 * Inside a vertical `lp.stack` at the default rhythm (gap `md` or no gap, rhythm neither
 * `tight` nor `loose`), a child that opens a new section sits [SECTION_GAP_DP] below the
 * child before it. A child opens a section when it is an `lp.text` with role `title` or
 * `headline`, or a vertical stack whose first child opens one, checked two nested stacks
 * deep like the Web selector. The first child is never pushed down, a heading right after a
 * kicker stays with it, and a stack the author tightened or loosened keeps its own gap.
 * SwiftUI's `StaticSectionRhythm` makes the same decision.
 */
internal object StaticSectionRhythm {
    /** Total distance above a section heading: Web's `--lp-section-gap` for the neutral pack. */
    const val SECTION_GAP_DP = 36

    /** The only gap the rule applies to: `md`, which is also the default. */
    private const val DEFAULT_GAP_DP = 16
    private const val NESTED_STACKS = 2
    private val headingRoles = setOf("title", "headline")

    /** Space, in dp, to add above child [index] of [stack] on top of the stack's own gap. */
    fun extraSpaceAboveDp(stack: StaticNode, index: Int, sectionGapDp: Int = SECTION_GAP_DP): Int {
        if (index <= 0 || index >= stack.children.size || !isDefaultVerticalStack(stack)) return 0
        if (canonicalStaticName(stack.children[index - 1].component) == "lp.kicker") return 0
        // A theme may set `blockGap + xs` below the stack's own gap; padding can't be negative.
        return if (opensSection(stack.children[index], NESTED_STACKS)) (sectionGapDp - DEFAULT_GAP_DP).coerceAtLeast(0) else 0
    }

    private fun isDefaultVerticalStack(node: StaticNode): Boolean {
        val p = node.props
        return canonicalStaticName(node.component) == "lp.stack" &&
            p.string("axis") != "horizontal" &&
            (p.string("gap") ?: "md") == "md" &&
            p.string("rhythm") != "tight" && p.string("rhythm") != "loose"
    }

    private fun opensSection(node: StaticNode, stacksLeft: Int): Boolean = when (canonicalStaticName(node.component)) {
        "lp.text" -> node.props.string("role") in headingRoles
        "lp.stack" -> stacksLeft > 0 && node.props.string("axis") != "horizontal" &&
            node.children.firstOrNull()?.let { opensSection(it, stacksLeft - 1) } == true
        else -> false
    }
}
