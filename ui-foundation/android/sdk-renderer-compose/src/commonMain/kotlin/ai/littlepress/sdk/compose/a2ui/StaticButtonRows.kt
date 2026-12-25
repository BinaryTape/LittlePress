package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.string
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.JsonObject

/**
 * Rows of buttons in a narrow widget: they stack at full width where the widget's content is at most
 * [narrowWidth] wide, as Web's `lp-surface` container query and SwiftUI (`StaticButtonRows.swift`) do.
 */
internal object StaticButtonRows {
    val narrowWidth = 340.dp

    private val buttons = setOf("lp.button", "lp.download")

    /**
     * A horizontal `lp.stack` whose visible children are all buttons. A composed list row keeps one
     * layout at every width.
     */
    fun isButtonRow(node: StaticNode): Boolean {
        if (canonicalStaticName(node.component) != "lp.stack" || node.props.string("axis") != "horizontal" || node.composedRow) return false
        val shown = node.children.filterNot(::isHiddenNode)
        return shown.isNotEmpty() && shown.all { canonicalStaticName(it.component) in buttons }
    }

    /**
     * Whether a surface with [hints] and [width] inside its frame's padding stacks its button rows.
     * Only a widget does: a whole answer has no such rule on any platform. A card's 1 dp border is
     * drawn over the padding here but takes room on Web, so it is taken off: a card 390 wide holds 340.
     */
    fun isNarrow(width: Dp, hints: JsonObject): Boolean {
        val border = if (hints.string("frame") == "card") 2.dp else 0.dp
        return hints.string("surfaceType") == "chat_widget" && width - border <= narrowWidth
    }
}

/**
 * True in a narrow widget. A horizontal stack turns it off for what it holds, so buttons inside
 * another row leave that row as it is.
 */
internal val LocalStaticNarrowWidget = compositionLocalOf { false }
