package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.flag
import ai.littlepress.sdk.runtime.string
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.unit.dp

/**
 * Layout rules for composed list rows: a repeat template that is not `lp.list-row`, such as
 * the card or stack a Widget `ui-list` compiles to. The decoder marks such nodes
 * ([StaticNode.composedRow], [StaticNode.composedTemplate]); nothing here touches a node
 * outside a composed row or a list-row template. Web and SwiftUI follow the same rules.
 */
internal object StaticComposedRows {
    /** R1: an image directly in a horizontal row is a fixed square thumbnail. */
    val thumbnailSize = 56.dp

    /** R2: these share a row's remaining width; every other child keeps its natural width. */
    private val flexibleComponents = setOf("lp.stack", "lp.text", "lp.meta-row", "lp.kicker", "lp.progress")

    fun isFlexible(child: StaticNode): Boolean = canonicalStaticName(child.component) in flexibleComponents

    /** A horizontal `lp.stack` inside a composed row (`lp.action-row` keeps its own layout). */
    fun isHorizontalStack(node: StaticNode): Boolean =
        node.composedRow && canonicalStaticName(node.component) == "lp.stack" && node.props.string("axis") == "horizontal"

    /** R1: [child] of [row] draws as a 56 x 56 thumbnail. */
    fun isThumbnail(row: StaticNode, child: StaticNode): Boolean =
        isHorizontalStack(row) && canonicalStaticName(child.component) == "lp.image"

    /**
     * R2: a non-wrapping horizontal row that holds both a flexible child and a fixed one distributes
     * width by kind. A row of flexible children only flows like text instead ([flowsAsText]).
     */
    fun distributesWidth(row: StaticNode): Boolean =
        isHorizontalStack(row) && !row.props.flag("wrap") && row.children.any(::isFlexible) && !row.children.all(::isFlexible)

    /**
     * R2b: a non-wrapping horizontal row whose children are all flexible (such as a place and a rating
     * beside each other in a text column) is laid out as if it wrapped: each child keeps its natural width
     * and moves to the next line when the row runs out of room, so no word is cut in half.
     */
    fun flowsAsText(row: StaticNode): Boolean =
        isHorizontalStack(row) && !row.props.flag("wrap") && row.children.isNotEmpty() && row.children.all(::isFlexible)

    /**
     * R4: a stack repeating an `lp.stack` template draws a full-width divider between rows unless the
     * surface asks for none. There is no leading slot to inset from, and a card template is framed already.
     */
    fun dividesRows(stack: StaticNode, itemDividers: String?): Boolean =
        stack.composedTemplate?.let(::canonicalStaticName) == "lp.stack" && itemDividers != "none"

    /**
     * R7: only the root of a composed row, when it is a stack or a card, honours a `tapAction`. The same
     * action on any other stack or card (outside a composed row, or nested inside one) is ignored.
     */
    fun isTappable(node: StaticNode): Boolean =
        node.composedRowRoot && canonicalStaticName(node.component) in tappableComponents && "tapAction" in node.actions

    private val tappableComponents = setOf("lp.stack", "lp.card")

    /** R7: the trailing chevron (and the spinner that replaces it), the gap before it, and the running row's opacity. */
    val tapMarkSize = 16.dp
    val tapMarkGap = 12.dp
    const val runningAlpha = 0.6f

    /**
     * R8: [child] of [row] is a title-row stat: an `lp.stat` in a horizontal row of a composed row that also
     * holds the item's title (an `lp.text` directly in the row whose role is `heading` or `title`), such as
     * "Cedar Lantern House ...... 148 USD". It draws on one line at the title's size, so the row stays one line
     * tall. Every other stat (in a vertical stack, in a row without a title, outside a composed row) is unchanged.
     */
    fun isTitleRowStat(row: StaticNode, child: StaticNode): Boolean =
        isHorizontalStack(row) && canonicalStaticName(child.component) == "lp.stat" && row.children.any(::isTitle)

    private fun isTitle(node: StaticNode): Boolean =
        canonicalStaticName(node.component) == "lp.text" && node.props.string("role") in titleRoles

    private val titleRoles = setOf("heading", "title")

    /** R8: the space between a title-row stat's value and unit and its label, when they share a line. */
    val titleRowStatLabelGap = 6.dp
}

/**
 * True inside a tappable composed row (R7). The row is one merged button, so nothing inside it opens a
 * semantics node of its own (`lp.stat`) or announces itself as a heading.
 */
internal val LocalStaticTappableRow = compositionLocalOf { false }

/** The id of the image the enclosing composed row draws as a thumbnail (R1), if any. */
internal val LocalStaticThumbnail = compositionLocalOf<String?> { null }

/** The id of the stat the enclosing title row draws compactly (R8), if any. */
internal val LocalStaticTitleRowStat = compositionLocalOf<String?> { null }
