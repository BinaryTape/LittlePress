package ai.littlepress.sdk.compose.atlas

import ai.littlepress.sdk.compose.TypeRole
import ai.littlepress.sdk.compose.foundation.LpRoleText
import ai.littlepress.sdk.compose.LocalLittlePressColors
import ai.littlepress.sdk.compose.a2ui.*
import ai.littlepress.sdk.compose.foundation.LpText
import ai.littlepress.sdk.compose.foundation.LpStatValue
import ai.littlepress.sdk.compose.foundation.statValueMinWidth
import ai.littlepress.sdk.runtime.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.*

@Composable
internal fun Caption(props: JsonObject) {
    props.text("caption")?.let { LpText(it, sizeSp = 12, weight = FontWeight.Medium, color = LocalLittlePressColors.current.secondaryText) }
}
/** Web `.lp-kicker`: the overline above a title, 12/500 uppercase in accent. */
@Composable
internal fun Kicker(props: JsonObject) {
    props.text("kicker")?.let { LpRoleText(it.uppercase(), TypeRole.LabelSmall, 12, color = LocalLittlePressColors.current.accent, weight = FontWeight.Medium) }
}
/**
 * The heading text. Charts follow Web: `title` wins over `heading`. The metric strip keeps
 * `heading` first, because Web reads only `heading` there.
 */
internal fun headingText(props: JsonObject, headingFirst: Boolean = false): String? =
    if (headingFirst) props.text("heading") ?: props.text("title") else props.text("title") ?: props.text("heading")
@Composable
internal fun Heading(props: JsonObject, headingFirst: Boolean = false) {
    Kicker(props)
    // Web `.lp-heading`: 18/500 in ink.
    headingText(props, headingFirst)?.let { LpRoleText(it, TypeRole.TitleSmall, 18, Modifier.semantics { heading() }, weight = FontWeight.Medium) }
}
/**
 * Web `.lp-series-unit`: one unit for every value, in the caption role, heading the values from
 * the right. It is never glued onto a number.
 */
@Composable
internal fun UnitLine(props: JsonObject) {
    props.text("unit")?.let { unit ->
        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
            LpText(unit, sizeSp = 12, weight = FontWeight.Medium, color = LocalLittlePressColors.current.secondaryText)
        }
    }
}
internal fun data(node: StaticNode, context: StaticRenderContext, vararg keys: String): List<JsonObject> {
    val rows = keys.firstNotNullOfOrNull { key -> node.props.records(key).takeIf { it.isNotEmpty() } }.orEmpty()
    if (rows.isEmpty()) context.report(PreviewDiagnostic("missing_content", node.id, "No chart or list data"))
    return rows
}
