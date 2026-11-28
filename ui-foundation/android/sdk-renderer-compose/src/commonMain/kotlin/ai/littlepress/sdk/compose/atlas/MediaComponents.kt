package ai.littlepress.sdk.compose.atlas

import ai.littlepress.sdk.compose.LocalLittlePressColors
import ai.littlepress.sdk.compose.ThemeRadius
import ai.littlepress.sdk.compose.TypeRole
import ai.littlepress.sdk.compose.a2ui.StaticComponentRenderer
import ai.littlepress.sdk.compose.a2ui.StaticRenderContext
import ai.littlepress.sdk.compose.appearanceMinTouch
import ai.littlepress.sdk.compose.appearanceRadius
import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.records
import ai.littlepress.sdk.runtime.text
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject

private fun JsonObject.mediaText(key: String): String? = text(key)?.takeIf { it.isNotEmpty() }

internal data class AtlasFigure(val media: AtlasMediaSpec?, val caption: String?, val credit: String? = null)

internal fun featureFigure(props: JsonObject): AtlasFigure {
    val media = readAtlasMediaValue(props["media"].takeUnless { it == JsonNull } ?: props["src"])
    val caption = props.mediaText("caption") ?: media?.caption
    val alt = media?.alt ?: props.mediaText("alt") ?: caption
    return AtlasFigure(media?.copy(alt = alt), caption, props.mediaText("credit") ?: media?.credit)
}

internal fun galleryFigures(props: JsonObject): List<AtlasFigure> =
    props.records("items").ifEmpty { props.records("images") }.ifEmpty { props.records("media") }.map { item ->
        val raw = listOfNotNull(item["media"], item["image"], item["src"]).firstOrNull { it != JsonNull } ?: item
        val media = readAtlasMediaValue(raw)
        val caption = item.mediaText("caption") ?: media?.caption
        val alt = media?.alt ?: item.mediaText("alt") ?: caption
        AtlasFigure(media?.copy(alt = alt), caption, media?.credit)
    }

@Composable
private fun FigureContent(figure: AtlasFigure, context: StaticRenderContext, ratio: Float = 1.5f) {
    val colors = LocalLittlePressColors.current
    figure.media?.let { media ->
        if (media.url != null || media.alt != figure.caption) {
            val modifier = Modifier.fillMaxWidth()
            AtlasMediaFrame(
                media,
                ratio,
                context,
                if (media.alt == null) modifier.clearAndSetSemantics {} else modifier,
            )
        }
    }
    figure.caption?.let { AtlasText(it, sizeSp = 12, color = colors.secondaryText) }
    figure.credit?.let { AtlasText(it, sizeSp = 12, color = colors.secondaryText, weight = FontWeight.Medium) }
}

internal object PageHero : StaticComponentRenderer {
    @OptIn(ExperimentalLayoutApi::class)
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val props = node.props
        val title = props.mediaText("title")
        if (title == null) {
            AtlasFallbackContent(node, modifier, context, "Page hero requires a title")
            return
        }
        val colors = LocalLittlePressColors.current
        val accessibleLabel = (props["accessibility"] as? JsonObject)?.mediaText("label")
        val masthead = node.component == "PageHero_ArticleHeader"
        val cover = node.component == "PageHero_StoryCover"
        val raw = if (cover) props["art"].takeUnless { it == JsonNull } ?: props["media"] else props["media"]
        val media = readAtlasMediaValue(raw)
        val figure = AtlasFigure(media?.copy(alt = media.alt ?: media.caption ?: title), media?.caption, media?.credit)
        val subtitle = props.mediaText("dek")
        val shape = RoundedCornerShape(appearanceRadius(ThemeRadius.Surface, 12.dp))
        val action = when {
            masthead -> context.resolveActionKey(node, "playAction")
            cover -> context.resolveActionKey(node, "startAction", "primaryAction", "action")
            else -> null
        }
        val share = context.resolveActionKey(node, "shareAction")
        val label = if (cover) props.mediaText("cta") ?: "Start reading" else "Play episode"

        Column(
            modifier.fillMaxWidth().semantics { accessibleLabel?.let { contentDescription = it } }
                .clip(shape).background(colors.surface).border(1.dp, colors.border, shape)
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (cover) FigureContent(figure, context, 0.8f)
            props.mediaText("kicker")?.let { AtlasText(it, role = TypeRole.LabelSmall, sizeSp = 12) }
            if (masthead) Box(Modifier.fillMaxWidth().height(2.dp).background(colors.border))
            AtlasText(title, Modifier.semantics { heading() }, sizeSp = 30, weight = FontWeight.Bold)
            subtitle?.let { AtlasText(it, sizeSp = 16, color = colors.secondaryText) }
            if (masthead) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    props.mediaText("byline")?.let { AtlasText(it, sizeSp = 12, color = colors.secondaryText) }
                    props.mediaText("audioLabel")?.let { AtlasPill(it) }
                }
                FigureContent(figure, context)
            }
            if (action != null || share != null) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    action?.let { AtlasActionButton(label, node, it, context, fullWidth = cover) }
                    share?.let { AtlasActionButton("Share", node, it, context, intent = if (cover && action == null) "accent" else "ghost") }
                }
            }
        }
    }
}

internal object FeatureImage : StaticComponentRenderer {
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val figure = featureFigure(node.props)
        if (figure.media == null) {
            AtlasFallbackContent(node, modifier, context, "Feature image requires media")
            return
        }
        Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            FigureContent(figure, context)
        }
    }
}

internal object MediaGallery : StaticComponentRenderer {
    @OptIn(ExperimentalLayoutApi::class)
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val figures = galleryFigures(node.props)
        if (figures.isEmpty()) {
            AtlasFallbackContent(node, modifier, context, "Media gallery requires an image")
            return
        }
        var page by remember(node.id) { mutableIntStateOf(0) }
        val index = page.coerceIn(0, figures.lastIndex)
        val colors = LocalLittlePressColors.current
        val label = (node.props["accessibility"] as? JsonObject)?.mediaText("label")
        Column(
            modifier.fillMaxWidth().semantics { label?.let { contentDescription = it } },
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            FigureContent(figures[index], context)
            if (figures.size > 1) {
                AtlasText(
                    "${index + 1} / ${figures.size}",
                    Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    sizeSp = 12,
                    color = colors.secondaryText,
                )
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    GalleryControl("Previous image", index > 0) { page = index - 1 }
                    GalleryControl("Next image", index < figures.lastIndex) { page = index + 1 }
                }
            }
        }
    }
}

@Composable
private fun GalleryControl(label: String, enabled: Boolean, activate: () -> Unit) {
    val colors = LocalLittlePressColors.current
    val shape = RoundedCornerShape(appearanceRadius(ThemeRadius.Control, 7.dp))
    val minTouch = appearanceMinTouch()
    Row(
        Modifier.defaultMinSize(minWidth = minTouch, minHeight = minTouch)
            .clip(shape).border(1.dp, colors.border, shape)
            .clickable(enabled = enabled, role = Role.Button, onClick = activate)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        AtlasText(label, sizeSp = 14, color = if (enabled) colors.primaryText else colors.secondaryText)
    }
}
