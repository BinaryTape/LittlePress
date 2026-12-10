package ai.littlepress.sdk.compose.atlas

import ai.littlepress.sdk.compose.LocalLittlePressAppearance
import ai.littlepress.sdk.compose.LocalLittlePressColors
import ai.littlepress.sdk.compose.ThemeRadius
import ai.littlepress.sdk.compose.TypeRole
import ai.littlepress.sdk.compose.appearanceAccentContainer
import ai.littlepress.sdk.compose.appearanceMinTouch
import ai.littlepress.sdk.compose.appearanceOnAccent
import ai.littlepress.sdk.compose.appearanceRadius
import ai.littlepress.sdk.compose.appearanceSp
import ai.littlepress.sdk.compose.appearanceWeight
import ai.littlepress.sdk.compose.chipRadiusFor
import ai.littlepress.sdk.compose.roleTextStyle
import ai.littlepress.sdk.compose.a2ui.StaticComponentRenderer
import ai.littlepress.sdk.compose.a2ui.StaticRenderContext
import ai.littlepress.sdk.compose.a2ui.WidgetMediaImage
import ai.littlepress.sdk.compose.a2ui.isLargeText
import ai.littlepress.sdk.compose.foundation.LpRoleText
import ai.littlepress.sdk.compose.foundation.LpText
import ai.littlepress.sdk.runtime.PreviewDiagnostic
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
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToLong
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull

/** Maximum rows drawn by a diverging bar chart, matching Web `renderDivergingBarChart`. */
internal const val DIVERGING_MAX_PAIRS = 6

internal data class DivergingBarRow(
    val label: String,
    val left: Double,
    val right: Double,
    val leftFraction: Float,
    val rightFraction: Float,
)

internal data class DivergingBarModel(
    val leftPole: String,
    val rightPole: String,
    val maximum: Double,
    val rows: List<DivergingBarRow>,
)

internal data class AtlasMediaSpec(
    val url: String?,
    val alt: String?,
    val caption: String?,
    val credit: String?,
)

private fun JsonObject.finiteNumber(vararg keys: String): Double? =
    keys.firstNotNullOfOrNull { key ->
        (this[key] as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull?.takeIf { it.isFinite() }
    }

private fun JsonObject.firstText(vararg keys: String): String? =
    keys.firstNotNullOfOrNull { key -> text(key)?.takeIf { it.isNotEmpty() } }

internal fun readAtlasMedia(props: JsonObject): AtlasMediaSpec? =
    readAtlasMediaValue(props["cover"] ?: props["media"] ?: props["image"])

internal fun readAtlasMediaValue(raw: JsonElement?): AtlasMediaSpec? {
    if (raw is JsonPrimitive && raw.isString) {
        return raw.content.takeIf { it.isNotEmpty() }?.let { AtlasMediaSpec(it, null, null, null) }
    }
    val obj = raw as? JsonObject ?: return null
    val url = obj.firstText("url", "src")
    val alt = obj.firstText("alt")
    val caption = obj.firstText("caption")
    val credit = obj.firstText("credit")
    if (url == null && alt == null && caption == null) return null
    return AtlasMediaSpec(url, alt, caption, credit)
}

internal fun readDivergingBarModel(props: JsonObject): DivergingBarModel? {
    val rawPairs = props.records("items").ifEmpty { props.records("pairs") }.take(DIVERGING_MAX_PAIRS)
    if (rawPairs.isEmpty()) return null
    val poles = props["poles"] as? JsonObject
    val leftPole = poles?.firstText("left", "negative") ?: "Left"
    val rightPole = poles?.firstText("right", "positive") ?: "Right"
    val parsed = rawPairs.mapIndexed { index, pair ->
        val label = pair.firstText("label", "name") ?: "Pair ${index + 1}"
        val left = pair.finiteNumber("left") ?: 0.0
        val right = pair.finiteNumber("right") ?: 0.0
        Triple(label, left, right)
    }
    val maximum = max(1.0, parsed.maxOf { max(it.second, it.third) })
    val rows = parsed.map { (label, left, right) ->
        DivergingBarRow(
            label = label,
            left = left,
            right = right,
            leftFraction = (left / maximum).coerceIn(0.0, 1.0).toFloat(),
            rightFraction = (right / maximum).coerceIn(0.0, 1.0).toFloat(),
        )
    }
    return DivergingBarModel(leftPole, rightPole, maximum, rows)
}

@Composable
internal fun AtlasText(
    text: String,
    modifier: Modifier = Modifier,
    sizeSp: Int = 15,
    weight: FontWeight = FontWeight.Normal,
    color: Color = LocalLittlePressColors.current.primaryText,
    role: TypeRole? = null,
    textAlign: TextAlign? = null,
    textDecoration: TextDecoration? = null,
    fontFamily: FontFamily? = null,
) {
    if (role != null) {
        val style = roleTextStyle(role, sizeSp, weight)
        Text(
            text = text,
            modifier = modifier,
            color = color,
            fontSize = style.fontSize,
            fontWeight = style.fontWeight,
            lineHeight = style.lineHeight,
            textAlign = textAlign,
            textDecoration = textDecoration,
            fontFamily = fontFamily,
        )
    } else {
        val sp = appearanceSp(sizeSp)
        Text(
            text = text,
            modifier = modifier,
            color = color,
            fontSize = sp,
            fontWeight = appearanceWeight(weight),
            lineHeight = (sp.value * 1.34f).sp,
            textAlign = textAlign,
            textDecoration = textDecoration,
            fontFamily = fontFamily,
        )
    }
}

/**
 * Honors the catalog's inlined `fallback` when an Atlas component's required content is missing.
 * Mirrors Web `withFallback` in `component-support.tsx`.
 */
@Composable
internal fun AtlasFallbackContent(
    node: StaticNode,
    modifier: Modifier,
    context: StaticRenderContext,
    message: String = "No bound content",
    degraded: (@Composable () -> Unit)? = null,
    reportMissing: Boolean = true,
) {
    if (reportMissing) context.report(PreviewDiagnostic("missing_content", node.id, message))
    val fallback = node.props["fallback"] as? JsonObject
    when (fallback?.string("strategy")) {
        "hide" -> return
        "replace_with_text" -> {
            val colors = LocalLittlePressColors.current
            Row(modifier.fillMaxWidth()) {
                Box(Modifier.width(2.dp).height(20.dp).background(colors.border))
                Spacer(Modifier.width(12.dp))
                LpRoleText(
                    fallback.text("text") ?: "Content unavailable.",
                    TypeRole.BodyMedium,
                    15,
                    color = colors.secondaryText,
                )
            }
        }
        "render_degraded" -> if (degraded != null) degraded() else AtlasEmptyBox(node, modifier)
        else -> AtlasEmptyBox(node, modifier)
    }
}

@Composable
private fun AtlasEmptyBox(node: StaticNode, modifier: Modifier) {
    val colors = LocalLittlePressColors.current
    val shape = RoundedCornerShape(appearanceRadius(ThemeRadius.Surface, 8.dp))
    Column(
        modifier.fillMaxWidth().clip(shape).background(colors.mutedSurface).border(1.dp, colors.border, shape).padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        LpRoleText("NO BOUND CONTENT", TypeRole.LabelSmall, 12, color = colors.secondaryText, weight = FontWeight.Medium)
        LpText("${node.component} \u00B7 ${node.id}", sizeSp = 12, color = colors.secondaryText)
    }
}

@Composable
internal fun AtlasActionButton(
    label: String,
    node: StaticNode,
    actionKey: String?,
    context: StaticRenderContext,
    intent: String = "accent",
    fullWidth: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val colors = LocalLittlePressColors.current
    val outlined = intent == "ghost" || intent == "danger"
    val background = when {
        outlined -> Color.Transparent
        intent == "accent" -> colors.accent
        else -> colors.actionBackground
    }
    val foreground = when (intent) {
        "ghost" -> colors.primaryText
        "accent" -> appearanceOnAccent()
        else -> colors.actionText
    }
    val outline = if (intent == "ghost") colors.border else background
    val enabled = context.interactive && actionKey != null && context.actionAvailable(node, actionKey) && !context.actionBlocked(node, actionKey)
    val radius = appearanceRadius(ThemeRadius.Control, 7.dp)
    val shape = RoundedCornerShape(radius)
    Row(
        modifier
            .then(if (fullWidth) Modifier.fillMaxWidth() else Modifier)
            .defaultMinSize(minHeight = appearanceMinTouch())
            .clip(shape)
            .background(background)
            .border(1.dp, outline, shape)
            .then(
                if (context.interactive && actionKey != null) {
                    Modifier.clickable(enabled = enabled, role = Role.Button) {
                        context.dispatchAction(node, actionKey)
                    }
                } else Modifier,
            )
            .semantics(mergeDescendants = true) {
                role = Role.Button
                if (!enabled) disabled()
                if (!context.interactive) stateDescription = "Read only preview"
            }
            .padding(horizontal = if (outlined) 16.dp else 17.dp, vertical = if (outlined) 10.dp else 11.dp),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        LpRoleText(label, TypeRole.LabelLarge, 14, color = foreground, weight = FontWeight.Medium)
    }
}

@Composable
internal fun AtlasPill(
    text: String,
    accent: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val colors = LocalLittlePressColors.current
    val radius = chipRadiusFor(14f, LocalLittlePressAppearance.current).dp
    val shape = RoundedCornerShape(radius)
    val bg = if (accent) appearanceAccentContainer() else Color.Transparent
    val border = if (accent) Color.Transparent else colors.border
    val fg = if (accent) colors.accent else colors.secondaryText
    Box(
        modifier.clip(shape).background(bg).border(1.dp, border, shape).padding(horizontal = 9.dp, vertical = 5.dp),
        contentAlignment = Alignment.Center,
    ) {
        AtlasText(
            text = text,
            role = TypeRole.LabelSmall,
            sizeSp = 12,
            color = fg,
            weight = FontWeight.Medium,
        )
    }
}

@Composable
internal fun AtlasMediaFrame(
    media: AtlasMediaSpec,
    ratio: Float,
    context: StaticRenderContext,
    modifier: Modifier = Modifier,
) {
    val colors = LocalLittlePressColors.current
    val shape = RoundedCornerShape(appearanceRadius(ThemeRadius.Surface, 8.dp))
    val frameModifier = modifier.aspectRatio(ratio).clip(shape)
    WidgetMediaImage(media.url, media.alt, frameModifier, context) {
        Box(
            Modifier
                .fillMaxWidth()
                .aspectRatio(ratio)
                .background(colors.mutedSurface)
                .border(1.dp, colors.border, shape)
                .padding(10.dp)
                .semantics {
                    role = Role.Image
                    contentDescription = media.alt ?: "Media"
                },
            contentAlignment = Alignment.BottomStart,
        ) {
            AtlasText(
                text = media.alt ?: "Media placeholder",
                sizeSp = 12,
                weight = FontWeight.Medium,
                color = colors.secondaryText,
            )
        }
    }
}

private fun Modifier.atlasAccessibility(node: StaticNode, defaultLabel: String? = null): Modifier {
    val explicit = (node.props["accessibility"] as? JsonObject)?.text("label")?.takeIf { it.isNotEmpty() }
    val label = explicit ?: defaultLabel ?: return this
    return semantics { contentDescription = label }
}

internal object DivergingBars : StaticComponentRenderer {
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val model = readDivergingBarModel(node.props)
        if (model == null) {
            AtlasFallbackContent(node, modifier, context, "No diverging bar chart pairs")
            return
        }
        val colors = LocalLittlePressColors.current
        Column(
            modifier.fillMaxWidth().atlasAccessibility(node, "Diverging bar chart"),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Kicker(node.props)
            headingText(node.props)?.let {
                LpText(it, Modifier.semantics { heading() }, sizeSp = 21, weight = FontWeight.Medium)
            }
            UnitLine(node.props)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                AtlasText(
                    text = model.leftPole,
                    modifier = Modifier.weight(1f, fill = false),
                    sizeSp = 12,
                    weight = FontWeight.Medium,
                    color = colors.secondaryText,
                )
                Spacer(Modifier.width(12.dp))
                AtlasText(
                    text = model.rightPole,
                    modifier = Modifier.weight(1f, fill = false),
                    sizeSp = 12,
                    weight = FontWeight.Medium,
                    color = colors.secondaryText,
                    textAlign = TextAlign.End,
                )
            }
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                model.rows.forEach { row ->
                    val leftText = formatValue(row.left)
                    val rightText = formatValue(row.right)
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .semantics(mergeDescendants = true) {
                                contentDescription = "${row.label}: ${model.leftPole} $leftText, ${model.rightPole} $rightText"
                            },
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(7.dp),
                    ) {
                        Row(
                            Modifier.weight(1f),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp, Alignment.End),
                        ) {
                            Box(Modifier.weight(1f), contentAlignment = Alignment.CenterEnd) {
                                if (row.leftFraction > 0f) {
                                    Box(
                                        Modifier
                                            .fillMaxWidth(row.leftFraction)
                                            .height(8.dp)
                                            .background(colors.secondaryText),
                                    )
                                }
                            }
                            AtlasText(leftText, sizeSp = 12, weight = FontWeight.Bold, color = colors.primaryText)
                        }
                        Box(Modifier.widthIn(min = 54.dp, max = 96.dp), contentAlignment = Alignment.Center) {
                            AtlasText(
                                text = row.label.uppercase(),
                                sizeSp = 12,
                                weight = FontWeight.Medium,
                                color = colors.secondaryText,
                                textAlign = TextAlign.Center,
                            )
                        }
                        BoxWithConstraints(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                            val labelReserve = 30.dp
                            val barMax = (maxWidth - labelReserve).coerceAtLeast(16.dp)
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                if (row.rightFraction > 0f) {
                                    Box(
                                        Modifier
                                            .width((barMax * row.rightFraction).coerceAtLeast(2.dp))
                                            .height(8.dp)
                                            .background(colors.accent),
                                    )
                                }
                                AtlasText(rightText, sizeSp = 12, weight = FontWeight.Bold, color = colors.primaryText)
                            }
                        }
                    }
                }
            }
            Caption(node.props)
        }
    }
}
