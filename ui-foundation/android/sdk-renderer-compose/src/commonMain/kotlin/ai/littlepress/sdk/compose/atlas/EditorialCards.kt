package ai.littlepress.sdk.compose.atlas

import ai.littlepress.sdk.compose.LocalLittlePressColors
import ai.littlepress.sdk.compose.LocalLittlePressDarkTheme
import ai.littlepress.sdk.compose.ThemeRadius
import ai.littlepress.sdk.compose.TypeRole
import ai.littlepress.sdk.compose.a2ui.AnswerBadgeImage
import ai.littlepress.sdk.compose.a2ui.StaticComponentRenderer
import ai.littlepress.sdk.compose.a2ui.StaticRenderContext
import ai.littlepress.sdk.compose.a2ui.isChineseLanguage
import ai.littlepress.sdk.compose.a2ui.staticSurfaceLanguage
import ai.littlepress.sdk.compose.a2ui.staticToneTextColor
import ai.littlepress.sdk.compose.a2ui.validImageUrl
import ai.littlepress.sdk.compose.a2ui.validLinkUrl
import ai.littlepress.sdk.compose.appearanceMinTouch
import ai.littlepress.sdk.compose.appearanceRadius
import ai.littlepress.sdk.compose.foundation.LpRoleText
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
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlin.math.floor

private fun JsonObject.display(key: String): String? = text(key)?.takeIf(String::isNotEmpty)

private fun JsonObject.firstString(vararg keys: String): String? =
    keys.firstNotNullOfOrNull { string(it)?.takeIf(String::isNotEmpty) }

private fun JsonObject.editorialStrings(key: String): List<String> =
    (this[key] as? JsonArray).orEmpty().mapNotNull {
        (it as? JsonPrimitive)?.takeIf(JsonPrimitive::isString)?.content
    }

private fun JsonObject.flag(key: String): Boolean? =
    (this[key] as? JsonPrimitive)?.takeUnless(JsonPrimitive::isString)?.booleanOrNull

private fun JsonObject.finite(key: String): Double? =
    (this[key] as? JsonPrimitive)?.takeUnless(JsonPrimitive::isString)?.doubleOrNull?.takeIf(Double::isFinite)

@Composable
private fun EditorialTitle(title: String?, large: Boolean = false) {
    title?.let {
        LpRoleText(
            it, if (large) TypeRole.TitleLarge else TypeRole.TitleSmall, if (large) 22 else 18,
            Modifier.semantics { heading() }, weight = FontWeight.Medium,
        )
    }
}

@Composable
private fun EditorialBody(text: String?, modifier: Modifier = Modifier) {
    text?.let { LpRoleText(it, TypeRole.BodyMedium, 15, modifier) }
}

@Composable
private fun EditorialCaption(text: String?, modifier: Modifier = Modifier) {
    text?.let { LpRoleText(it, TypeRole.LabelSmall, 12, modifier, color = LocalLittlePressColors.current.secondaryText) }
}

@Composable
private fun EditorialPanel(
    modifier: Modifier,
    tonal: Boolean = false,
    marker: Color? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val colors = LocalLittlePressColors.current
    val shape = RoundedCornerShape(appearanceRadius(ThemeRadius.Surface, 8.dp))
    Column(
        modifier.fillMaxWidth().clip(shape)
            .background(if (tonal) colors.mutedSurface else colors.surface)
            .border(1.dp, colors.border, shape)
            .drawWithContent {
                drawContent()
                if (marker != null) drawRect(marker, size = Size(3.dp.toPx(), size.height))
            }
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
        content = content,
    )
}

private fun Modifier.editorialLabel(node: StaticNode): Modifier {
    val label = (node.props["accessibility"] as? JsonObject)?.display("label")
    return if (label == null) this else semantics { contentDescription = label }
}

internal object ChecklistCard : StaticComponentRenderer {
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val props = node.props
        val rows = props.records("items")
        val items = if (rows.isNotEmpty()) rows.mapIndexed { index, row ->
            (row.string("label") ?: "Check ${index + 1}") to row.firstString("owner")
        } else props.editorialStrings("items").map { it to null }
        if (items.isEmpty()) {
            AtlasFallbackContent(node, modifier, context)
        } else {
            EditorialPanel(modifier) {
                EditorialTitle(props.display("heading"))
                items.forEach { (label, owner) -> EditorialListItem(label, owner, marker = "✓") }
                EditorialCaption(props.display("summary"))
            }
        }
    }
}

@Composable
private fun EditorialListItem(label: String, detail: String?, marker: String) {
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        // The marker is drawn, while the list text supplies the accessible name.
        LpRoleText(marker, TypeRole.BodyMedium, 15, Modifier.clearAndSetSemantics {}, color = LocalLittlePressColors.current.accent)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            EditorialBody(label)
            EditorialCaption(detail)
        }
    }
}

internal object TermDeck : StaticComponentRenderer {
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val items = node.props.records("items")
        if (items.isEmpty()) {
            AtlasFallbackContent(node, modifier, context)
        } else {
            Column(modifier.fillMaxWidth().editorialLabel(node), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Kicker(node.props)
                EditorialTitle(node.props.display("heading"), large = true)
                BoxWithConstraints(Modifier.fillMaxWidth()) {
                    val trackWidth = 140.dp * LocalDensity.current.fontScale
                    val columns = ((maxWidth + 10.dp) / (trackWidth + 10.dp)).toInt().coerceIn(1, items.size)
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        items.chunked(columns).forEach { row ->
                            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                row.forEach { term ->
                                    EditorialPanel(Modifier.weight(1f)) {
                                        EditorialTitle(term.string("title") ?: term.string("term"))
                                        EditorialCaption(term.string("body") ?: term.string("detail"))
                                    }
                                }
                                repeat(columns - row.size) { Spacer(Modifier.weight(1f)) }
                            }
                        }
                    }
                }
            }
        }
    }
}

internal object InsightCard : StaticComponentRenderer {
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val props = node.props
        val title = props.display("heading") ?: props.display("title") ?: props.display("headline")
        val body = props.display("body") ?: props.display("text")
        val variant = props.string("variant") ?: "finding"
        if (title == null && body == null) {
            AtlasFallbackContent(node, modifier, context)
        } else {
            val kicker = props.display("kicker") ?: when (variant) {
                "finding" -> "Finding"
                "tension" -> "Tension"
                "takeaway" -> "Takeaway"
                "opportunity" -> "Opportunity"
                "warning" -> "Watch"
                else -> variant
            }
            val colors = LocalLittlePressColors.current
            val marker = if (variant == "tension" || variant == "warning") {
                staticToneTextColor("warning", LocalLittlePressDarkTheme.current)
            } else colors.accent
            EditorialPanel(modifier.editorialLabel(node), marker = marker) {
                Kicker(JsonObject(mapOf("kicker" to JsonPrimitive(kicker))))
                EditorialTitle(title, large = true)
                EditorialBody(body)
            }
        }
    }
}

internal object SourcesPanel : StaticComponentRenderer {
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val items = node.props.records("items")
        if (items.isEmpty()) {
            AtlasFallbackContent(node, modifier, context)
        } else {
            val zh = isChineseLanguage(staticSurfaceLanguage(context.rendererHints))
            val heading = node.props.display("heading") ?: if (zh) "来源" else "Sources"
            val streaming = context.answerStreaming
            val uriHandler = androidx.compose.ui.platform.LocalUriHandler.current
            EditorialPanel(modifier, tonal = true) {
                EditorialTitle(heading)
                items.forEachIndexed { index, item ->
                    val parsed = ai.littlepress.sdk.compose.a2ui.parseCiteSourceItem(item, index + 1)
                    val rawKind = item.string("kind")
                    val isCodeOrFile = parsed?.kind == ai.littlepress.sdk.compose.a2ui.AnswerCiteSourceKind.Code ||
                        parsed?.kind == ai.littlepress.sdk.compose.a2ui.AnswerCiteSourceKind.File ||
                        rawKind == "code" || rawKind == "file"
                    val title = parsed?.title ?: item.string("title")?.takeIf { it.isNotBlank() } ?: "Source ${index + 1}"
                    val rawUrl = item.string("url")?.trim()?.takeIf { it.isNotEmpty() }
                    val openableUrl = validLinkUrl(rawUrl)
                    val site = parsed?.site ?: item.string("site")?.trim()?.takeIf { it.isNotEmpty() }
                    val excerpt = parsed?.excerpt ?: item.string("excerpt")?.trim()?.takeIf { it.isNotEmpty() }
                    val faviconUrl = parsed?.faviconUrl ?: validImageUrl(item.string("faviconUrl") ?: item.string("favicon_url"))
                    val sourceId = item.string("id")?.trim()?.takeIf { it.isNotEmpty() }
                    val meta = when {
                        parsed?.kind == ai.littlepress.sdk.compose.a2ui.AnswerCiteSourceKind.Code &&
                            parsed.path != null && parsed.lineStart != null -> {
                            val loc = ai.littlepress.sdk.compose.a2ui.formatCodeLocation(parsed.path, parsed.lineStart, parsed.lineEnd)
                            if (site != null) "$loc · $site" else loc
                        }
                        parsed?.kind == ai.littlepress.sdk.compose.a2ui.AnswerCiteSourceKind.File &&
                            parsed.fileName != null -> {
                            val loc = parsed.path?.takeIf { it != parsed.fileName } ?: parsed.fileName
                            if (site != null) "$loc · $site" else loc
                        }
                        site != null && rawUrl != null -> "$site · $rawUrl"
                        site != null -> site
                        else -> rawUrl
                    }
                    val canOpenSource = context.interactive && !streaming && openableUrl == null &&
                        isCodeOrFile && sourceId != null && context.hostAcceptsOpenSource(node, sourceId)
                    val clickMod = when {
                        context.interactive && !streaming && openableUrl != null -> {
                            Modifier.clickable(role = Role.Button) {
                                context.openUrlDirect(
                                    node = node,
                                    actionKey = "items/$index/open",
                                    url = openableUrl,
                                    open = { uriHandler.openUri(it) },
                                    extraPayload = mapOf("index" to JsonPrimitive(index)),
                                )
                            }
                        }
                        canOpenSource -> {
                            Modifier.clickable(role = Role.Button) {
                                context.dispatchOpenSourceIfHandled(
                                    node = node,
                                    actionKey = "items/$index/open",
                                    sourceId = sourceId,
                                )
                            }
                        }
                        else -> Modifier
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = appearanceMinTouch())
                            .then(clickMod)
                            .padding(vertical = 4.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        if (parsed != null) {
                            ai.littlepress.sdk.compose.a2ui.AnswerCiteSourceIcon(
                                source = parsed,
                                sizeDp = 18.dp,
                                context = context,
                                modifier = Modifier.padding(top = 3.dp),
                            )
                        } else {
                            AnswerBadgeImage(
                                url = faviconUrl,
                                fallbackLabel = site ?: title,
                                sizeDp = 18.dp,
                                context = context,
                                modifier = Modifier.padding(top = 3.dp),
                            )
                        }
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            EditorialBody(title)
                            EditorialCaption(meta)
                            EditorialCaption(excerpt)
                        }
                    }
                }
            }
        }
    }
}

internal data class TimelineChapter(val title: String, val time: String, val id: String?, val played: Boolean)

internal fun timelineChapters(props: JsonObject): List<TimelineChapter> {
    val position = props.finite("progressPosition")
    return props.records("items").mapIndexed { index, item ->
        val start = item.finite("startMs")
        TimelineChapter(
            item.string("title") ?: "Chapter ${index + 1}",
            start?.takeIf { it >= 0 }?.let(::chapterTimestamp) ?: item.firstString("time") ?: "--:--",
            item.string("id"),
            position != null && start != null && position >= start,
        )
    }
}

private fun chapterTimestamp(ms: Double): String {
    val seconds = floor(ms / 1000)
    val minutes = floor(seconds / 60)
    val minuteText = if (minutes < Long.MAX_VALUE.toDouble()) minutes.toLong().toString() else minutes.toString()
    return "$minuteText:${(seconds % 60).toInt().toString().padStart(2, '0')}"
}

internal fun chapterActionNode(node: StaticNode, index: Int, chapter: TimelineChapter): StaticNode {
    val binding = node.actions["itemAction"] ?: return node
    val payload = (binding.payload - "chapterId") + ("index" to JsonPrimitive(index)) +
        listOfNotNull(chapter.id?.let { "chapterId" to JsonPrimitive(it) })
    return node.copy(actions = mapOf("itemAction" to binding.copy(payload = JsonObject(payload))))
}

internal object ChapterTimeline : StaticComponentRenderer {
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val chapters = timelineChapters(node.props)
        if (chapters.isEmpty()) {
            AtlasFallbackContent(node, modifier, context)
        } else {
            val showTimestamps = node.props.flag("showTimestamps") != false
            val showProgress = node.props.flag("showProgress") == true
            Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                chapters.forEachIndexed { index, chapter ->
                    val row = chapterActionNode(node, index, chapter)
                    val action = context.resolveActionKey(row, "itemAction")
                    val enabled = context.interactive && action != null && context.actionAvailable(row, action) &&
                        !context.actionBlocked(row, action)
                    val click = if (action != null) Modifier.clickable(enabled, role = Role.Button) {
                        context.dispatchAction(row, action)
                    } else Modifier
                    Row(
                        Modifier.fillMaxWidth().defaultMinSize(minHeight = appearanceMinTouch())
                            .then(click).padding(vertical = 8.dp)
                            .semantics {
                                if (showProgress) stateDescription = if (chapter.played) "Played" else "Not played"
                            },
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (showTimestamps) EditorialCaption(chapter.time, Modifier.widthIn(max = 88.dp))
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            EditorialBody(chapter.title)
                            if (showProgress) {
                                val colors = LocalLittlePressColors.current
                                val track = Modifier.fillMaxWidth().height(3.dp)
                                Box(if (chapter.played) track.background(colors.accent) else track.border(1.dp, colors.border))
                            }
                        }
                    }
                }
            }
        }
    }
}
