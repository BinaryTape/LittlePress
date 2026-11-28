package ai.littlepress.sdk.compose.atlas

import ai.littlepress.sdk.compose.LocalLittlePressColors
import ai.littlepress.sdk.compose.ThemeRadius
import ai.littlepress.sdk.compose.TypeRole
import ai.littlepress.sdk.compose.appearanceRadius
import ai.littlepress.sdk.compose.a2ui.StaticComponentRenderer
import ai.littlepress.sdk.compose.a2ui.StaticRenderContext
import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.string
import ai.littlepress.sdk.runtime.text
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.JsonObject

private fun JsonObject.firstNonEmpty(vararg keys: String): String? =
    keys.firstNotNullOfOrNull { key -> text(key)?.takeIf { it.isNotEmpty() } }

private fun Modifier.atlasAccessibilityLabel(props: JsonObject): Modifier {
    val label = (props["accessibility"] as? JsonObject)?.firstNonEmpty("label")
    return if (label == null) this else semantics { contentDescription = label }
}

internal object StoryEndCard : StaticComponentRenderer {
    @OptIn(ExperimentalLayoutApi::class)
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val headline = node.props.firstNonEmpty("headline")
        val result = node.props.firstNonEmpty("result")
        val body = node.props.firstNonEmpty("body")
        if (headline == null && result == null && body == null) {
            AtlasFallbackContent(node, modifier, context, "StoryEndCard requires headline, result or body")
            return
        }
        val label = node.props.firstNonEmpty("label") ?: "Share"
        val intent = node.props.string("intent") ?: "accent"
        val shareKey = context.resolveActionKey(node, "shareAction")
        val replayKey = context.resolveActionKey(node, "replayAction")
        val colors = LocalLittlePressColors.current
        val shape = RoundedCornerShape(appearanceRadius(ThemeRadius.Surface, 8.dp))

        Column(
            modifier = modifier
                .fillMaxWidth()
                .atlasAccessibilityLabel(node.props)
                .clip(shape)
                .background(colors.surface)
                .border(1.dp, colors.border, shape)
                .padding(horizontal = 20.dp, vertical = 24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            headline?.let {
                AtlasText(
                    text = it,
                    modifier = Modifier.semantics { heading() },
                    sizeSp = 21,
                    weight = FontWeight.Medium,
                    color = colors.primaryText,
                    textAlign = TextAlign.Center,
                )
            }
            result?.let {
                AtlasText(
                    text = it,
                    sizeSp = 28,
                    weight = FontWeight.Bold,
                    color = colors.accent,
                    textAlign = TextAlign.Center,
                )
            }
            body?.let {
                AtlasText(
                    text = it,
                    role = TypeRole.BodyMedium,
                    sizeSp = 15,
                    color = colors.primaryText,
                    textAlign = TextAlign.Center,
                )
            }
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                AtlasActionButton(label, node, shareKey, context, intent = intent)
                replayKey?.let { key ->
                    AtlasActionButton("Read again", node, key, context, intent = "ghost")
                }
            }
        }
    }
}

internal object ShareCta : StaticComponentRenderer {
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val kicker = node.props.firstNonEmpty("kicker")
        val title = node.props.firstNonEmpty("title", "headline")
        val note = node.props.firstNonEmpty("note", "body", "caption")
        val label = node.props.firstNonEmpty("label") ?: "Share"
        val intent = node.props.string("intent") ?: "accent"
        val shareKey = context.resolveActionKey(node, "shareAction")
        if (title == null && shareKey == null) {
            AtlasFallbackContent(node, modifier, context, "ShareCta requires title or shareAction")
            return
        }
        val colors = LocalLittlePressColors.current
        val shape = RoundedCornerShape(appearanceRadius(ThemeRadius.Surface, 8.dp))

        Column(
            modifier = modifier
                .fillMaxWidth()
                .atlasAccessibilityLabel(node.props)
                .clip(shape)
                .background(colors.surface)
                .border(1.dp, colors.border, shape)
                .padding(horizontal = 20.dp, vertical = 24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            kicker?.let {
                AtlasText(
                    text = it.uppercase(),
                    role = TypeRole.LabelSmall,
                    sizeSp = 12,
                    weight = FontWeight.Medium,
                    color = colors.accent,
                    textAlign = TextAlign.Center,
                )
            }
            title?.let {
                AtlasText(
                    text = it,
                    modifier = Modifier.semantics { heading() },
                    sizeSp = 21,
                    weight = FontWeight.Medium,
                    color = colors.primaryText,
                    textAlign = TextAlign.Center,
                )
            }
            note?.let {
                AtlasText(
                    text = it,
                    sizeSp = 12,
                    color = colors.secondaryText,
                    textAlign = TextAlign.Center,
                )
            }
            AtlasActionButton(label, node, shareKey, context, intent = intent)
        }
    }
}
