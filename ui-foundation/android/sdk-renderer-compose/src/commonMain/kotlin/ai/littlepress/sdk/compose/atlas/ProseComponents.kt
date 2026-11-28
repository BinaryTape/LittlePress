package ai.littlepress.sdk.compose.atlas

import ai.littlepress.sdk.compose.LocalLittlePressAppearance
import ai.littlepress.sdk.compose.LocalLittlePressColors
import ai.littlepress.sdk.compose.ThemeRadius
import ai.littlepress.sdk.compose.TypeRole
import ai.littlepress.sdk.compose.appearanceMinTouch
import ai.littlepress.sdk.compose.appearanceRadius
import ai.littlepress.sdk.compose.appearanceSp
import ai.littlepress.sdk.compose.appearanceWeight
import ai.littlepress.sdk.compose.a2ui.StaticComponentRenderer
import ai.littlepress.sdk.compose.a2ui.StaticRenderContext
import ai.littlepress.sdk.compose.a2ui.isLargeText
import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.records
import ai.littlepress.sdk.runtime.string
import ai.littlepress.sdk.runtime.text
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull

private fun JsonObject.proseText(vararg keys: String): String? =
    keys.firstNotNullOfOrNull { key -> text(key)?.takeIf { it.isNotEmpty() } }

private fun JsonObject.proseStrings(key: String): List<String> =
    (this[key] as? JsonArray).orEmpty().mapNotNull {
        (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content?.takeIf { s -> s.isNotEmpty() }
    }

private fun JsonObject.proseFlag(key: String): Boolean? =
    (this[key] as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull

private fun JsonObject.proseNumber(key: String): Double? =
    (this[key] as? JsonPrimitive)?.takeUnless { it.isString }?.doubleOrNull?.takeIf { it.isFinite() }

private fun Modifier.proseAccessibilityLabel(props: JsonObject): Modifier {
    val label = (props["accessibility"] as? JsonObject)?.proseText("label")
    return if (label == null) this else semantics { contentDescription = label }
}

internal expect fun isUnicodeLetter(codePoint: Int): Boolean

private fun firstCodePoint(value: String): Int {
    val first = value[0]
    if (first.isHighSurrogate() && value.length > 1 && value[1].isLowSurrogate()) {
        return 0x10000 + ((first.code - 0xD800) shl 10) + (value[1].code - 0xDC00)
    }
    return first.code
}

/**
 * Matches Web `renderLede`: a drop cap only applies when the leading Unicode code point is a letter
 * (including BMP and supplementary-plane CJK ideographs like U+20BB7 "𠮷"), never a digit, emoji, or punctuation.
 */
internal fun isDropcapWorthy(value: String): Boolean {
    if (value.isEmpty()) return false
    return isUnicodeLetter(firstCodePoint(value))
}

internal fun splitDropcap(value: String): Pair<String, String> {
    if (value.isEmpty()) return "" to ""
    val end = if (value[0].isHighSurrogate() && value.length > 1 && value[1].isLowSurrogate()) 2 else 1
    return value.substring(0, end) to value.substring(end)
}

internal fun readBodyProseBlocks(props: JsonObject): List<String> {
    val paragraphs = props.proseStrings("paragraphs")
    if (paragraphs.isNotEmpty()) return paragraphs
    val single = props.proseText("text", "body")
    return if (single != null) listOf(single) else emptyList()
}

internal fun indexedActionNode(node: StaticNode, actionKey: String, index: Int): StaticNode {
    val binding = node.actions[actionKey] ?: return node
    val payload = JsonObject(binding.payload + ("index" to JsonPrimitive(index)))
    return node.copy(actions = node.actions + (actionKey to binding.copy(payload = payload)))
}

internal object EditorialLede : StaticComponentRenderer {
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val value = node.props.proseText("text")
        if (value == null) {
            AtlasFallbackContent(node, modifier, context, "EditorialLede requires text")
            return
        }
        val colors = LocalLittlePressColors.current
        val dropcap = node.props.proseFlag("dropcap") == true && isDropcapWorthy(value)
        val dekSp = appearanceSp(18)
        if (dropcap) {
            val (lead, rest) = splitDropcap(value)
            val dropSp = appearanceSp(34)
            val annotated = buildAnnotatedString {
                withStyle(SpanStyle(color = colors.accent, fontSize = dropSp, fontWeight = appearanceWeight(FontWeight.SemiBold))) {
                    append(lead)
                }
                append(rest)
            }
            Text(
                text = annotated,
                modifier = modifier.fillMaxWidth().proseAccessibilityLabel(node.props),
                color = colors.primaryText,
                fontSize = dekSp,
                fontWeight = appearanceWeight(FontWeight.Normal),
                lineHeight = (dekSp.value * 1.45f).sp,
            )
        } else {
            AtlasText(
                text = value,
                modifier = modifier.fillMaxWidth().proseAccessibilityLabel(node.props),
                sizeSp = 18,
                color = colors.primaryText,
            )
        }
    }
}

internal object BodyProse : StaticComponentRenderer {
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val blocks = readBodyProseBlocks(node.props)
        if (blocks.isEmpty()) {
            AtlasFallbackContent(node, modifier, context, "BodyProse requires paragraphs or text")
            return
        }
        val heading = node.props.proseText("crosshead", "heading", "title")
        val colors = LocalLittlePressColors.current
        Column(
            modifier = modifier.fillMaxWidth().proseAccessibilityLabel(node.props),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            heading?.let { crosshead ->
                Row(
                    modifier = Modifier.fillMaxWidth().semantics { heading() },
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    AtlasText(
                        text = crosshead.uppercase(),
                        role = TypeRole.LabelSmall,
                        sizeSp = 12,
                        weight = FontWeight.Medium,
                        color = colors.accent,
                    )
                    Box(Modifier.weight(1f).height(1.dp).background(colors.border))
                }
            }
            blocks.forEach { paragraph ->
                AtlasText(
                    text = paragraph,
                    role = TypeRole.BodyMedium,
                    sizeSp = 15,
                    color = colors.primaryText,
                )
            }
        }
    }
}

internal object NumberedSection : StaticComponentRenderer {
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val title = node.props.proseText("title")
        val body = node.props.proseText("body")
        if (title == null && body == null) {
            AtlasFallbackContent(node, modifier, context, "NumberedSection requires title or body")
            return
        }
        val number = node.props.proseText("number")
        val kicker = node.props.proseText("kicker")
        val colors = LocalLittlePressColors.current
        val largeText = isLargeText(LocalLittlePressAppearance.current?.textScale ?: 1.0, LocalDensity.current.fontScale)

        Column(
            modifier = modifier.fillMaxWidth().proseAccessibilityLabel(node.props),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (number != null || kicker != null || title != null) {
                @Composable
                fun TitleBlock(blockModifier: Modifier) {
                    Column(blockModifier, verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        kicker?.let {
                            AtlasText(
                                text = it.uppercase(),
                                role = TypeRole.LabelSmall,
                                sizeSp = 12,
                                weight = FontWeight.Medium,
                                color = colors.accent,
                            )
                        }
                        title?.let {
                            AtlasText(
                                text = it,
                                modifier = Modifier.semantics { heading() },
                                sizeSp = 21,
                                weight = FontWeight.Medium,
                                color = colors.primaryText,
                            )
                        }
                    }
                }

                if (largeText && number != null) {
                    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        AtlasText(text = number, sizeSp = 28, weight = FontWeight.Bold, color = colors.accent)
                        TitleBlock(Modifier.fillMaxWidth())
                    }
                } else {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        number?.let {
                            AtlasText(text = it, sizeSp = 28, weight = FontWeight.Bold, color = colors.accent)
                        }
                        TitleBlock(Modifier.weight(1f))
                    }
                }
            }
            body?.let {
                AtlasText(text = it, role = TypeRole.BodyMedium, sizeSp = 15, color = colors.primaryText)
            }
        }
    }
}

internal object PullQuote : StaticComponentRenderer {
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val quote = node.props.proseText("text")
        if (quote == null) {
            AtlasFallbackContent(node, modifier, context, "PullQuote requires text")
            return
        }
        val attribution = node.props.proseText("attribution")
        val shareKey = context.resolveActionKey(node, "shareAction")
        val colors = LocalLittlePressColors.current
        val quoteSp = appearanceSp(21)

        Row(
            modifier = modifier
                .fillMaxWidth()
                .height(IntrinsicSize.Min)
                .proseAccessibilityLabel(node.props),
            horizontalArrangement = Arrangement.spacedBy(18.dp),
        ) {
            Box(Modifier.width(3.dp).fillMaxHeight().background(colors.accent))
            Column(
                modifier = Modifier.weight(1f).padding(vertical = 6.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text(
                    text = quote,
                    color = colors.primaryText,
                    fontSize = quoteSp,
                    fontWeight = appearanceWeight(FontWeight.Medium),
                    fontStyle = FontStyle.Italic,
                    lineHeight = (quoteSp.value * 1.35f).sp,
                )
                attribution?.let {
                    AtlasText(
                        text = it.uppercase(),
                        sizeSp = 12,
                        weight = FontWeight.Medium,
                        color = colors.secondaryText,
                    )
                }
                shareKey?.let { key ->
                    AtlasActionButton("Share quote", node, key, context, intent = "ghost")
                }
            }
        }
    }
}

@Composable
private fun ProseTimestampLink(
    label: String,
    node: StaticNode,
    actionKey: String?,
    index: Int,
    context: StaticRenderContext,
) {
    val colors = LocalLittlePressColors.current
    val actionNode = if (actionKey != null) indexedActionNode(node, actionKey, index) else node
    val enabled = context.interactive
        && actionKey != null
        && context.actionAvailable(actionNode, actionKey)
        && !context.actionBlocked(actionNode, actionKey)
    Box(
        modifier = Modifier
            .defaultMinSize(minWidth = appearanceMinTouch(), minHeight = appearanceMinTouch())
            .then(
                if (context.interactive && actionKey != null) {
                    Modifier.clickable(enabled = enabled, role = Role.Button) {
                        context.dispatchAction(actionNode, actionKey)
                    }
                } else Modifier,
            )
            .semantics(mergeDescendants = true) {
                role = Role.Button
                if (!enabled) disabled()
                if (!context.interactive) stateDescription = "Read only preview"
            },
        contentAlignment = Alignment.CenterStart,
    ) {
        AtlasText(
            text = label,
            sizeSp = 12,
            weight = FontWeight.Medium,
            color = colors.accent,
            textDecoration = TextDecoration.Underline,
        )
    }
}

internal object QuoteWall : StaticComponentRenderer {
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val items = node.props.records("items").ifEmpty { node.props.records("quotes") }
        if (items.isEmpty()) {
            AtlasFallbackContent(node, modifier, context, "QuoteWall requires at least one quote")
            return
        }
        val colors = LocalLittlePressColors.current
        val shape = RoundedCornerShape(appearanceRadius(ThemeRadius.Surface, 8.dp))
        val actionKey = context.resolveActionKey(node, "itemAction", "playAction")
        val largeText = isLargeText(LocalLittlePressAppearance.current?.textScale ?: 1.0, LocalDensity.current.fontScale)

        @Composable
        fun QuoteTile(item: JsonObject, index: Int, tileModifier: Modifier) {
            val quote = item.proseText("text", "quote")
            val source = item.proseText("source", "attribution", "speaker")
            val timestamp = item.proseText("timestamp")
            Column(
                modifier = tileModifier
                    .clip(shape)
                    .background(colors.surface)
                    .border(1.dp, colors.border, shape)
                    .padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                quote?.let {
                    AtlasText(
                        text = it,
                        role = TypeRole.TitleSmall,
                        sizeSp = 18,
                        weight = FontWeight.Medium,
                        color = colors.primaryText,
                    )
                }
                if (source != null || timestamp != null) {
                    if (largeText) {
                        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            source?.let {
                                AtlasText(text = it, sizeSp = 12, weight = FontWeight.Medium, color = colors.secondaryText)
                            }
                            timestamp?.let { ts -> ProseTimestampLink(ts, node, actionKey, index, context) }
                        }
                    } else {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            if (source != null) {
                                AtlasText(
                                    text = source,
                                    modifier = Modifier.weight(1f).padding(end = 8.dp),
                                    sizeSp = 12,
                                    weight = FontWeight.Medium,
                                    color = colors.secondaryText,
                                )
                            }
                            timestamp?.let { ts -> ProseTimestampLink(ts, node, actionKey, index, context) }
                        }
                    }
                }
            }
        }

        BoxWithConstraints(modifier.fillMaxWidth().proseAccessibilityLabel(node.props)) {
            // Mirrors Web `@media (max-width: 480px)`: 1 column on narrow screens or large text, 2 columns wider.
            val columns = if (largeText || maxWidth <= 480.dp) 1 else 2
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                items.chunked(columns).forEachIndexed { rowIdx, rowItems ->
                    if (columns == 1) {
                        QuoteTile(rowItems[0], rowIdx, Modifier.fillMaxWidth())
                    } else {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            rowItems.forEachIndexed { colIdx, item ->
                                QuoteTile(item, rowIdx * columns + colIdx, Modifier.weight(1f))
                            }
                            repeat(columns - rowItems.size) { Spacer(Modifier.weight(1f)) }
                        }
                    }
                }
            }
        }
    }
}

internal object TranscriptExcerpt : StaticComponentRenderer {
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val turns = node.props.records("items").ifEmpty { node.props.records("turns") }
        if (turns.isEmpty()) {
            AtlasFallbackContent(node, modifier, context, "TranscriptExcerpt requires at least one turn")
            return
        }
        val colors = LocalLittlePressColors.current
        val actionKey = context.resolveActionKey(node, "itemAction", "playAction")
        val largeText = isLargeText(LocalLittlePressAppearance.current?.textScale ?: 1.0, LocalDensity.current.fontScale)

        Column(modifier = modifier.fillMaxWidth().proseAccessibilityLabel(node.props)) {
            Box(Modifier.fillMaxWidth().height(1.dp).background(colors.border))
            turns.forEachIndexed { index, turn ->
                val timestamp = turn.proseText("timestamp", "time")
                val speaker = turn.proseText("speaker", "author")
                val body = turn.proseText("text", "body")
                Column(
                    modifier = Modifier.fillMaxWidth().padding(vertical = 9.dp),
                    verticalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    if (timestamp != null || speaker != null) {
                        if (largeText) {
                            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                timestamp?.let { ts -> ProseTimestampLink(ts, node, actionKey, index, context) }
                                speaker?.let {
                                    AtlasText(text = it, role = TypeRole.TitleSmall, sizeSp = 18, weight = FontWeight.Medium, color = colors.primaryText)
                                }
                            }
                        } else {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                timestamp?.let { ts -> ProseTimestampLink(ts, node, actionKey, index, context) }
                                speaker?.let {
                                    AtlasText(
                                        text = it,
                                        modifier = Modifier.weight(1f),
                                        role = TypeRole.TitleSmall,
                                        sizeSp = 18,
                                        weight = FontWeight.Medium,
                                        color = colors.primaryText,
                                    )
                                }
                            }
                        }
                    }
                    body?.let {
                        AtlasText(text = it, role = TypeRole.BodyMedium, sizeSp = 15, color = colors.primaryText)
                    }
                }
                Box(Modifier.fillMaxWidth().height(1.dp).background(colors.border))
            }
        }
    }
}
