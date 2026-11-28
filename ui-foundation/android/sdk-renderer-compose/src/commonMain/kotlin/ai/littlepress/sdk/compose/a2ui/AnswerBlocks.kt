package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.compose.appearanceSp
import ai.littlepress.sdk.compose.TypeRole
import ai.littlepress.sdk.compose.roleTextStyle

import ai.littlepress.sdk.compose.LocalLittlePressColors
import ai.littlepress.sdk.compose.LocalLittlePressDarkTheme
import ai.littlepress.sdk.compose.ThemeRadius
import ai.littlepress.sdk.compose.appearanceRadius
import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.flag
import ai.littlepress.sdk.runtime.string
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import kotlin.math.floor
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull

/**
 * The blocks of a whole answer (`LPRichText_Default`, `LPList_Default`, `LPListItem_Default`,
 * `LPBlockquote_Default`), drawn from the structured spans the compiler sends. Nothing here
 * parses Markdown: a span's `marks` are the only formatting. The shared cases are
 * `ui-foundation/surface/contracts/fixtures/renderer/answer-blocks.json` and `answer-streaming.json`.
 *
 * A block with `"streaming": true` is still being written: its text may change on the next
 * update, so it gets no heading semantics and its links do not run until it is complete.
 */
/** By canonical name (`canonicalStaticName`, so `LPRichText_Default` is `lp.rich-text`). */
internal val answerBlockComponents: Map<String, String> = mapOf(
    "lp.rich-text" to "rich-text",
    "lp.list" to "list",
    "lp.list-item" to "list-item",
    "lp.blockquote" to "blockquote",
)

/** Unordered markers by nesting depth (0-based); ordered items are always `N.`. */
internal val answerUnorderedMarkers = listOf("•", "◦", "▪")

internal fun answerListMarker(ordered: Boolean, number: Int, depth: Int): String =
    if (ordered) "$number." else answerUnorderedMarkers[depth.coerceIn(0, answerUnorderedMarkers.lastIndex)]

/** The URL a link may open by itself: http(s) with a host, `mailto:`, or `tel:`; never `javascript:` or app schemes. */
internal fun answerLinkUrl(payload: JsonObject): String? {
    val raw = (payload["url"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null
    val safe = validLinkUrl(raw) ?: return null
    return if (isDefaultOpenableLinkUrl(safe)) safe else null
}

/** The action key a span's link is bound under: its path inside the component's props. */
internal fun answerSpanActionKey(path: String) = path

private val LocalAnswerListDepth = compositionLocalOf { -1 }

internal fun StaticNode.answerStreaming(): Boolean = props.flag("streaming") == true

/** Font size and weight of a text role, the scale `lp.text` uses (Web neutral pack). */
internal data class AnswerTextStyle(val sizeSp: Int, val weight: FontWeight, val heading: Boolean, val themeRole: TypeRole? = null)

internal fun answerTextStyle(role: String?): AnswerTextStyle = when (role) {
    "display" -> AnswerTextStyle(24, FontWeight.Medium, heading = true)
    "title", "headline" -> AnswerTextStyle(21, FontWeight.Medium, heading = true)
    "heading" -> AnswerTextStyle(18, FontWeight.Medium, heading = true, themeRole = TypeRole.TitleSmall)
    "caption" -> AnswerTextStyle(13, FontWeight.Medium, heading = false)
    else -> AnswerTextStyle(15, FontWeight.Normal, heading = false, themeRole = TypeRole.BodyMedium)
}

internal enum class AnswerCiteSourceKind { Web, Code, File }

internal data class AnswerCiteSource(
    val id: String,
    val kind: AnswerCiteSourceKind = AnswerCiteSourceKind.Web,
    val index: Int,
    val title: String,
    val url: String?,
    val site: String?,
    val faviconUrl: String?,
    val excerpt: String?,
    val path: String? = null,
    val lineStart: Int? = null,
    val lineEnd: Int? = null,
    val preview: String? = null,
    val previewStartLine: Int? = null,
    val fileName: String? = null,
) {
    val pillLabel: String
        get() = when (kind) {
            AnswerCiteSourceKind.Code -> formatCodeLocation(path ?: title, lineStart ?: 1, lineEnd)
            AnswerCiteSourceKind.File -> fileName ?: title
            AnswerCiteSourceKind.Web -> site ?: title
        }
}

private const val MAX_SOURCE_LINE_NUMBER = 1_000_000
private const val MAX_SOURCE_PREVIEW_LENGTH = 4_000
private const val MAX_SOURCE_PREVIEW_LINES = 40

internal fun splitCodePreviewLines(preview: String): List<String> {
    val normalized = preview.replace("\r\n", "\n").replace("\r", "\n")
    val trimmed = if (normalized.endsWith("\n")) normalized.dropLast(1) else normalized
    return trimmed.split("\n")
}

internal fun formatCodeLocation(path: String, lineStart: Int, lineEnd: Int?): String =
    if (lineEnd != null && lineEnd > lineStart) "$path:$lineStart-$lineEnd" else "$path:$lineStart"

private fun JsonObject.positiveLineNumber(vararg keys: String): Int? {
    for (key in keys) {
        val primitive = this[key] as? JsonPrimitive ?: continue
        if (primitive.isString || primitive.booleanOrNull != null) return null
        val number = primitive.doubleOrNull ?: return null
        if (!number.isFinite() || floor(number) != number) return null
        if (number < 1.0 || number > MAX_SOURCE_LINE_NUMBER.toDouble()) return null
        return number.toInt()
    }
    return null
}

internal fun parseCiteSourceItem(item: JsonObject, fallbackIndex: Int = 1): AnswerCiteSource? {
    val sourceId = item.string("id")?.takeIf { it.isNotBlank() } ?: return null
    val kind = when (val rawKind = item.string("kind")) {
        null, "web" -> AnswerCiteSourceKind.Web
        "code" -> AnswerCiteSourceKind.Code
        "file" -> AnswerCiteSourceKind.File
        else -> return null
    }
    val title = validDisplayText(item.string("title"), 200) ?: return null
    val url = validLinkUrl(item.string("url"))
    val site = validDisplayText(item.string("site"), 120)
    val faviconUrl = validImageUrl(item.string("faviconUrl") ?: item.string("favicon_url"))
    val excerpt = validDisplayText(item.string("excerpt"), 500)
    val index = item.positiveLineNumber("index") ?: fallbackIndex

    return when (kind) {
        AnswerCiteSourceKind.Web -> {
            if (url == null) return null
            AnswerCiteSource(
                id = sourceId,
                kind = kind,
                index = index,
                title = title,
                url = url,
                site = site ?: title,
                faviconUrl = faviconUrl,
                excerpt = excerpt,
            )
        }
        AnswerCiteSourceKind.Code -> {
            val path = validDisplayText(item.string("path"), 400) ?: return null
            val lineStart = item.positiveLineNumber("lineStart", "line_start") ?: return null
            val hasLineEnd = item.containsKey("lineEnd") && item["lineEnd"] !is kotlinx.serialization.json.JsonNull ||
                item.containsKey("line_end") && item["line_end"] !is kotlinx.serialization.json.JsonNull
            val lineEnd = if (hasLineEnd) {
                item.positiveLineNumber("lineEnd", "line_end")?.takeIf { it >= lineStart } ?: return null
            } else null
            var preview: String? = null
            var previewStartLine: Int? = null
            val rawPreview = item.string("preview")
            if (rawPreview != null) {
                val validPreview = validDisplayText(rawPreview, MAX_SOURCE_PREVIEW_LENGTH)
                val validStart = item.positiveLineNumber("previewStartLine", "preview_start_line")
                if (validPreview != null && validStart != null && splitCodePreviewLines(validPreview).size <= MAX_SOURCE_PREVIEW_LINES) {
                    preview = validPreview
                    previewStartLine = validStart
                }
            }
            AnswerCiteSource(
                id = sourceId,
                kind = kind,
                index = index,
                title = title,
                url = url,
                site = site,
                faviconUrl = faviconUrl,
                excerpt = excerpt,
                path = path,
                lineStart = lineStart,
                lineEnd = lineEnd,
                preview = preview,
                previewStartLine = previewStartLine,
            )
        }
        AnswerCiteSourceKind.File -> {
            val fileName = validDisplayText(item.string("fileName") ?: item.string("file_name"), 200) ?: return null
            val path = validDisplayText(item.string("path"), 400)
            AnswerCiteSource(
                id = sourceId,
                kind = kind,
                index = index,
                title = title,
                url = url,
                site = site,
                faviconUrl = faviconUrl,
                excerpt = excerpt,
                path = path,
                fileName = fileName,
            )
        }
    }
}

internal data class AnswerEntityField(
    val label: String,
    val value: String,
)

internal data class AnswerEntityInfo(
    val id: String,
    val name: String,
    val category: String,
    val imageUrl: String?,
    val subtitle: String?,
    val fields: List<AnswerEntityField>,
    val url: String?,
)

internal fun safeHttpsUrl(raw: String?): String? = validHttpsUrl(raw)

internal fun answerMonogramInitial(label: String): String {
    val trimmed = label.trim()
    if (trimmed.isEmpty()) return "•"
    return if (trimmed.length >= 2 && trimmed[0].isHighSurrogate() && trimmed[1].isLowSurrogate()) {
        trimmed.substring(0, 2)
    } else {
        trimmed.substring(0, 1).uppercase()
    }
}

internal fun resolveCiteSource(span: JsonObject): AnswerCiteSource? {
    val cite = span["cite"] as? JsonObject ?: return null
    val sourceId = cite.string("sourceId") ?: return null
    val sources = cite["sources"] as? JsonArray ?: return null
    val citeIndex = (cite["index"] as? JsonPrimitive)?.intOrNull ?: 1
    for (element in sources) {
        val item = element as? JsonObject ?: continue
        if (item.string("id") != sourceId) continue
        return parseCiteSourceItem(item, citeIndex)
    }
    return null
}

internal fun resolveEntityInfo(span: JsonObject): AnswerEntityInfo? {
    val entityRef = span["entity"] as? JsonObject ?: return null
    val entityId = entityRef.string("entityId") ?: return null
    val entities = entityRef["entities"] as? JsonObject ?: return null
    val item = entities[entityId] as? JsonObject ?: return null
    val name = item.string("name")?.takeIf { it.isNotBlank() } ?: return null
    val category = item.string("category")?.takeIf { it.isNotBlank() } ?: return null
    val fields = (item["fields"] as? JsonArray).orEmpty().mapNotNull { entry ->
        val obj = entry as? JsonObject ?: return@mapNotNull null
        val label = obj.string("label") ?: return@mapNotNull null
        val value = obj.string("value") ?: return@mapNotNull null
        AnswerEntityField(label, value)
    }
    return AnswerEntityInfo(
        id = entityId,
        name = name,
        category = category,
        imageUrl = validImageUrl(item.string("imageUrl") ?: item.string("image_url")),
        subtitle = item.string("subtitle")?.takeIf { it.isNotBlank() },
        fields = fields,
        url = validLinkUrl(item.string("url")),
    )
}

internal fun entityDetailPayload(entity: AnswerEntityInfo): JsonObject = JsonObject(
    buildMap<String, JsonElement> {
        put("entityId", JsonPrimitive(entity.id))
        put("name", JsonPrimitive(entity.name))
        put("category", JsonPrimitive(entity.category))
        entity.subtitle?.let { put("subtitle", JsonPrimitive(it)) }
        entity.url?.let { put("url", JsonPrimitive(it)) }
        entity.imageUrl?.let { put("imageUrl", JsonPrimitive(it)) }
        if (entity.fields.isNotEmpty()) {
            put(
                "fields",
                JsonArray(
                    entity.fields.map { field ->
                        JsonObject(
                            mapOf(
                                "label" to JsonPrimitive(field.label),
                                "value" to JsonPrimitive(field.value),
                            )
                        )
                    }
                )
            )
        }
    }
)

@Composable
internal fun AnswerCiteSourceIcon(
    source: AnswerCiteSource,
    sizeDp: Dp,
    context: StaticRenderContext,
    modifier: Modifier = Modifier,
) {
    val colors = LocalLittlePressColors.current
    when (source.kind) {
        AnswerCiteSourceKind.Code -> {
            val icon = foundationIcon("file-code")
            Box(modifier = modifier.size(sizeDp), contentAlignment = Alignment.Center) {
                if (icon != null) {
                    Icon(icon, contentDescription = null, tint = colors.secondaryText, modifier = Modifier.size(sizeDp))
                } else {
                    Text("</>", color = colors.secondaryText, fontSize = (sizeDp.value * 0.5f).sp)
                }
            }
        }
        AnswerCiteSourceKind.File -> {
            val icon = foundationIcon("file-text")
            Box(modifier = modifier.size(sizeDp), contentAlignment = Alignment.Center) {
                if (icon != null) {
                    Icon(icon, contentDescription = null, tint = colors.secondaryText, modifier = Modifier.size(sizeDp))
                } else {
                    Text("F", color = colors.secondaryText, fontSize = (sizeDp.value * 0.56f).sp)
                }
            }
        }
        AnswerCiteSourceKind.Web -> {
            AnswerBadgeImage(
                url = source.faviconUrl,
                fallbackLabel = source.site ?: source.title,
                sizeDp = sizeDp,
                context = context,
                modifier = modifier,
            )
        }
    }
}

/**
 * Displays a preloaded or asynchronously loaded HTTPS image (favicon or entity thumbnail), falling
 * back to a crisp 1-letter monogram initial when absent, not loaded, or in non-interactive replay.
 * Never infers or fetches a favicon from a source page URL.
 */
@Composable
internal fun AnswerBadgeImage(
    url: String?,
    fallbackLabel: String,
    sizeDp: Dp,
    context: StaticRenderContext,
    modifier: Modifier = Modifier,
    cornerRadiusDp: Dp? = null,
) {
    val colors = LocalLittlePressColors.current
    val trimmed = url?.trim()?.takeIf { it.isNotEmpty() }
    val supplied = trimmed?.takeIf { !isExecutableUrl(it) }?.let { context.images[it] }
    val safeUrl = validImageUrl(trimmed)
    val loader = context.imageLoader.takeIf { !context.answerStreaming }
    val px = with(LocalDensity.current) { sizeDp.roundToPx().coerceAtLeast(1) }
    var loaded by remember(safeUrl, loader) { mutableStateOf<ImageBitmap?>(null) }
    LaunchedEffect(safeUrl, loader, supplied, px) {
        if (supplied == null && loader != null && safeUrl != null) {
            val next = try {
                loader.load(safeUrl, px, px)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                null
            }
            currentCoroutineContext().ensureActive()
            loaded = next
        }
    }
    val shape = if (cornerRadiusDp != null) RoundedCornerShape(cornerRadiusDp) else CircleShape
    val bitmap = supplied ?: loaded
    Box(
        modifier = modifier
            .size(sizeDp)
            .clip(shape)
            .background(colors.mutedSurface)
            .border(0.75.dp, colors.border, shape),
        contentAlignment = Alignment.Center,
    ) {
        if (bitmap != null) {
            Image(
                bitmap = bitmap,
                contentDescription = null,
                modifier = Modifier.size(sizeDp),
                contentScale = ContentScale.Crop,
            )
        } else {
            val fontSize = (sizeDp.value * 0.56f).coerceIn(8f, 16f).sp
            Text(
                text = answerMonogramInitial(fallbackLabel),
                color = colors.secondaryText,
                fontSize = fontSize,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                softWrap = false,
            )
        }
    }
}

/**
 * The spans as one annotated string. `linkFor` returns the click handler for a span's action key,
 * or null when the span cannot run (no action, or the block is still streaming). Neighbouring spans
 * of one link (`[Formula $x^2$](url)` is a text span and a formula span with the same action) are one
 * link, run by the first span's key. A span in [formulas] (see [answerInlineFormulas]) is inline
 * content named [answerFormulaContentId] whose text, what TalkBack reads and a copy takes, is its
 * TeX, followed by its strut when it has one; inside a link it is part of the link. Any other
 * formula span shows its text, the TeX source.
 */
internal fun answerAnnotatedString(
    content: JsonArray?,
    codeBackground: Color,
    linkColor: Color,
    pathPrefix: String = "content",
    formulas: AnswerInlineFormulas = AnswerInlineFormulas(emptyMap()),
    citeFor: (String, AnswerCiteSource) -> (() -> Unit)? = { _, _ -> null },
    entityFor: (String, AnswerEntityInfo) -> (() -> Unit)? = { _, _ -> null },
    citeIconPlaceholder: ((String, AnswerCiteSource) -> String)? = null,
    linkFor: (String) -> (() -> Unit)? = { null },
): AnnotatedString = buildAnnotatedString {
    val spans = content.orEmpty()
    fun span(index: Int): JsonObject? = (spans[index] as? JsonObject)?.takeIf {
        resolveCiteSource(it) == null && resolveEntityInfo(it) == null && (it["text"] as? JsonPrimitive)?.isString == true
    }
    fun key(index: Int) = answerSpanActionKey("$pathPrefix/$index")
    fun appendSpan(index: Int, span: JsonObject, linkStyled: Boolean) {
        formulas.byIndex[index]?.let { formula ->
            val id = answerFormulaContentId("$pathPrefix/$index")
            appendInlineContent(id, formula.tex)
            if (formulas.strut(index) != null) {
                append(ANSWER_WORD_JOINER)
                appendInlineContent("$id:depth", ANSWER_WORD_JOINER)
            }
            return
        }
        val text = (span["text"] as JsonPrimitive).content
        val marks = (span["marks"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.content }.toSet()
        val decorations = buildList {
            if ("underline" in marks) add(TextDecoration.Underline)
            if ("strikethrough" in marks) add(TextDecoration.LineThrough)
        }
        val style = SpanStyle(
            // Bold, not semibold: CJK fonts often have no semibold face, so the mark would vanish there.
            fontWeight = if ("bold" in marks) FontWeight.Bold else null,
            fontStyle = if ("italic" in marks) FontStyle.Italic else null,
            textDecoration = if (decorations.isEmpty()) null else TextDecoration.combine(decorations),
            fontFamily = if ("code" in marks) FontFamily.Monospace else null,
            // Inline code: a background only, no padding (Web and SwiftUI draw the same).
            background = if ("code" in marks) codeBackground else Color.Unspecified,
        )
        // A link that cannot run here (a read-only snapshot, or a block still streaming) keeps its look.
        withStyle(if (linkStyled) style.merge(SpanStyle(color = linkColor, textDecoration = TextDecoration.Underline)) else style) { append(text) }
    }
    var index = 0
    while (index < spans.size) {
        val raw = spans[index] as? JsonObject
        if (raw == null) { index++; continue }
        val spanPath = "$pathPrefix/$index"
        val cite = resolveCiteSource(raw)
        if (cite != null) {
            val pillStyle = SpanStyle(
                color = linkColor,
                background = codeBackground,
                fontWeight = FontWeight.Medium,
                fontFamily = if (cite.kind == AnswerCiteSourceKind.Code) FontFamily.Monospace else null,
            )
            val onCiteClick = citeFor(spanPath, cite)
            val iconId = citeIconPlaceholder?.invoke(spanPath, cite)
            if (iconId != null) {
                appendInlineContent(iconId, alternateText = "\uFFFD")
            }
            val labelText = "\u00A0${cite.pillLabel}\u00A0"
            if (onCiteClick != null) {
                val link = LinkAnnotation.Clickable(
                    tag = "cite:$spanPath:${cite.id}",
                    styles = TextLinkStyles(pillStyle),
                    linkInteractionListener = { onCiteClick() },
                )
                withLink(link) { append(labelText) }
            } else {
                withStyle(pillStyle) { append(labelText) }
            }
            index++
            continue
        }
        val entity = resolveEntityInfo(raw)
        if (entity != null) {
            val entityStyle = SpanStyle(
                color = linkColor,
                background = codeBackground,
                fontWeight = FontWeight.Medium,
                textDecoration = TextDecoration.Underline,
            )
            val onEntityClick = entityFor(spanPath, entity)
            if (onEntityClick != null) {
                val link = LinkAnnotation.Clickable(
                    tag = "entity:$spanPath:${entity.id}",
                    styles = TextLinkStyles(entityStyle),
                    linkInteractionListener = { onEntityClick() },
                )
                withLink(link) { append(entity.name) }
            } else {
                withStyle(entityStyle) { append(entity.name) }
            }
            index++
            continue
        }
        val first = span(index)
        if (first == null) { index++; continue }
        val onClick = linkFor(key(index))
        if (onClick == null) {
            val actionObj = first["action"] as? JsonObject
            val funcCall = actionObj?.get("functionCall") as? JsonObject
            val openUrl = if (funcCall?.string("call") == "openUrl") {
                (funcCall["args"] as? JsonObject)?.string("url")
            } else null
            val hasValidLinkStyle = actionObj != null && (funcCall?.string("call") != "openUrl" || validLinkUrl(openUrl) != null)
            appendSpan(index, first, linkStyled = hasValidLinkStyle)
            index++
            continue
        }
        var end = index + 1
        while (end < spans.size && span(end)?.get("action") == first["action"] && linkFor(key(end)) != null) end++
        val link = LinkAnnotation.Clickable(
            tag = spanPath,
            styles = TextLinkStyles(SpanStyle(color = linkColor, textDecoration = TextDecoration.Underline)),
            linkInteractionListener = { onClick() },
        )
        withLink(link) { for (member in index until end) appendSpan(member, span(member)!!, linkStyled = false) }
        index = end
    }
}

@Composable
internal fun AnswerBlock(kind: String, node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
    when (kind) {
        "rich-text" -> AnswerRichText(node, modifier, context)
        "list" -> AnswerList(node, modifier, context)
        "list-item" -> AnswerListItem(node, modifier, context, marker = null)
        "blockquote" -> AnswerBlockquote(node, modifier, context)
    }
}

@Composable
private fun AnswerRichText(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
    val colors = LocalLittlePressColors.current
    val dark = LocalLittlePressDarkTheme.current
    val style = answerTextStyle(node.props.string("role"))
    val streaming = node.answerStreaming()
    val isStreaming = streaming || context.answerStreaming
    val uriHandler = androidx.compose.ui.platform.LocalUriHandler.current
    val zh = isChineseLanguage(staticSurfaceLanguage(context.rendererHints))
    var activeCite by remember(node.id) { mutableStateOf<Pair<String, AnswerCiteSource>?>(null) }
    var activeEntity by remember(node.id) { mutableStateOf<Pair<String, AnswerEntityInfo>?>(null) }
    LaunchedEffect(isStreaming) {
        if (isStreaming) {
            activeCite = null
            activeEntity = null
        }
    }
    val canInteract = !isStreaming && context.interactive

    fun activateCite(path: String, source: AnswerCiteSource) {
        activeEntity = null
        activeCite = if (activeCite?.first == path) null else (path to source)
    }

    fun activateEntity(path: String, entity: AnswerEntityInfo) {
        activeCite = null
        if (context.dispatchEntityDetailIfHandled(node, "$path/entity", entityDetailPayload(entity))) {
            activeEntity = null
            return
        }
        activeEntity = if (activeEntity?.first == path) null else (path to entity)
    }

    // Display, title and caption are fixed in chat widgets on Web; heading and body follow the theme.
    val shown = style.themeRole?.let { roleTextStyle(it, style.sizeSp, style.weight, 1.45) }
        ?: TextStyle(fontSize = appearanceSp(style.sizeSp), fontWeight = style.weight, lineHeight = (appearanceSp(style.sizeSp).value * 1.45f).sp)
    val content = node.props["content"] as? JsonArray
    val metrics = rememberAnswerTextMetrics(shown.fontSize, shown.fontWeight)
    val glyphs = LocalAnswerMathGlyphs.current
    val fontPx = with(androidx.compose.ui.platform.LocalDensity.current) { shown.fontSize.toPx() }
    val color = when (val tone = node.props.string("tone")) {
        "muted" -> colors.secondaryText
        "accent" -> colors.accent
        "info", "positive", "warning", "danger" -> staticToneTextColor(tone, dark)
        else -> if (style.heading) colors.primaryText else colors.secondaryText
    }
    val textAlign = when (node.props.string("align")) {
        "center" -> TextAlign.Center
        "end" -> TextAlign.End
        else -> TextAlign.Start
    }
    // A formula is never wider than the line: a wider one scrolls inside its own box, as on Web.
    // The line's width is known once the text is laid out (no subcomposition, so a quote's
    // intrinsic height still measures it); until then the window's width bounds it.
    var lineWidthPx by remember { mutableIntStateOf(Int.MAX_VALUE) }
    val windowWidthPx = androidx.compose.ui.platform.LocalWindowInfo.current.containerSize.width.takeIf { it > 0 } ?: Int.MAX_VALUE
    val lineWidth = minOf(lineWidthPx, windowWidthPx)
    val formulas = answerInlineFormulas(content, glyphs, metrics, if (lineWidth == Int.MAX_VALUE) Float.MAX_VALUE else lineWidth / fontPx)
    val citeInlineContent = mutableMapOf<String, InlineTextContent>()
    val accessibilityActions = mutableListOf<CustomAccessibilityAction>()
    val text = answerAnnotatedString(
        content = content,
        codeBackground = colors.mutedSurface,
        linkColor = colors.accent,
        formulas = formulas,
        citeFor = { path, source ->
            if (canInteract) {
                accessibilityActions += CustomAccessibilityAction("${source.pillLabel}: ${source.title}") {
                    activateCite(path, source)
                    true
                }
                val onTap: () -> Unit = { activateCite(path, source) }
                onTap
            } else null
        },
        entityFor = { path, entity ->
            if (canInteract) {
                accessibilityActions += CustomAccessibilityAction(entity.name) {
                    activateEntity(path, entity)
                    true
                }
                val onTap: () -> Unit = { activateEntity(path, entity) }
                onTap
            } else null
        },
        citeIconPlaceholder = { path, source ->
            val iconId = "cite-icon-$path-${source.id}"
            citeInlineContent[iconId] = InlineTextContent(
                Placeholder(width = 16.sp, height = 16.sp, placeholderVerticalAlign = PlaceholderVerticalAlign.TextCenter)
            ) {
                val clickMod = if (canInteract) {
                    Modifier.clickable(role = Role.Button) { activateCite(path, source) }
                        .semantics { contentDescription = "${source.pillLabel}: ${source.title}" }
                } else Modifier
                AnswerCiteSourceIcon(
                    source = source,
                    sizeDp = 14.dp,
                    context = context,
                    modifier = clickMod,
                )
            }
            iconId
        },
    ) { key ->
        val bound = node.actions[key]
        val openable = bound != null && (bound.name != "openUrl" || validLinkUrl(bound.payload.string("url")) != null)
        if (canInteract && openable) { { context.openLink(node, key) { uriHandler.openUri(it) } } } else null
    }
    val inlineContent = answerFormulaInlineContent(content, formulas, "content", color, colors.accent, shown.fontSize) + citeInlineContent
    var textLayout by remember { mutableStateOf<TextLayoutResult?>(null) }
    val formulaTaps = formulas.byIndex.keys.mapNotNull { index ->
        val key = answerSpanActionKey("content/$index")
        val bound = node.actions[key]
        val openable = bound != null && (bound.name != "openUrl" || validLinkUrl(bound.payload.string("url")) != null)
        if (canInteract && openable) index to { context.openLink(node, key) { uriHandler.openUri(it) } } else null
    }.toMap()
    Box(modifier) {
        SelectionContainer {
            Text(
                text = text,
                modifier = Modifier.fillMaxWidth()
                    .then(if (formulas.byIndex.isEmpty()) Modifier else Modifier.onSizeChanged { lineWidthPx = it.width })
                    .answerFormulaTaps(formulas, formulaTaps, fontPx) { textLayout }
                    .semantics {
                        if (style.heading && !streaming) heading()
                        if (accessibilityActions.isNotEmpty()) customActions = accessibilityActions
                    },
                color = color,
                fontSize = shown.fontSize,
                fontWeight = shown.fontWeight,
                lineHeight = answerFormulaLineHeight(formulas, shown.lineHeight),
                textAlign = textAlign,
                // A line holding a formula grows to fit it instead of keeping every line the same height.
                style = if (formulas.byIndex.isEmpty()) LocalTextStyle.current else LocalTextStyle.current.copy(lineHeightStyle = answerFormulaLineHeightStyle),
                inlineContent = inlineContent,
                onTextLayout = { textLayout = it },
            )
        }
        activeCite?.let { (path, source) ->
            AnswerCitePopover(
                node = node,
                path = path,
                source = source,
                context = context,
                zh = zh,
                onDismiss = { activeCite = null },
                onOpen = { url -> context.openUrlDirect(node, "$path/open", url, { uriHandler.openUri(it) }) },
                onOpenSource = { sourceId -> context.dispatchOpenSourceIfHandled(node, "$path/open", sourceId) },
            )
        }
        activeEntity?.let { (path, entity) ->
            AnswerEntityPopover(
                node = node,
                path = path,
                entity = entity,
                context = context,
                zh = zh,
                onDismiss = { activeEntity = null },
                onOpen = { url -> context.openUrlDirect(node, "$path/open", url, { uriHandler.openUri(it) }) },
            )
        }
    }
}

@Composable
internal fun AnswerCitePopover(
    node: StaticNode,
    path: String,
    source: AnswerCiteSource,
    context: StaticRenderContext,
    zh: Boolean,
    onDismiss: () -> Unit,
    onOpen: (String) -> Unit,
    onOpenSource: (String) -> Unit = { sourceId -> context.dispatchOpenSourceIfHandled(node, "$path/open", sourceId) },
) {
    val colors = LocalLittlePressColors.current
    val hostAcceptsSource = source.url == null && context.hostAcceptsOpenSource(node, source.id)
    val previewLines = if (source.kind == AnswerCiteSourceKind.Code && source.preview != null && source.previewStartLine != null) {
        splitCodePreviewLines(source.preview)
    } else null
    val highlightStart = source.lineStart ?: 1
    val highlightEnd = maxOf(highlightStart, source.lineEnd ?: highlightStart)
    AnswerInlinePopover(
        onDismiss = onDismiss,
        closeLabel = if (zh) "关闭" else "Close",
        header = {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                AnswerCiteSourceIcon(source, 16.dp, context)
                Text(
                    text = source.pillLabel,
                    color = colors.secondaryText,
                    fontSize = appearanceSp(12),
                    fontWeight = FontWeight.Medium,
                    fontFamily = if (source.kind == AnswerCiteSourceKind.Code) FontFamily.Monospace else null,
                )
            }
        },
    ) {
        Text(
            text = source.title,
            color = colors.primaryText,
            fontSize = appearanceSp(14),
            fontWeight = FontWeight.SemiBold,
        )
        if (source.kind == AnswerCiteSourceKind.File && source.path != null && source.path != source.fileName) {
            Text(
                text = source.path,
                color = colors.secondaryText,
                fontSize = appearanceSp(12),
                fontFamily = FontFamily.Monospace,
            )
        }
        source.excerpt?.let { excerpt ->
            Text(
                text = excerpt,
                color = colors.secondaryText,
                fontSize = appearanceSp(13),
            )
        }
        if (previewLines != null && source.previewStartLine != null) {
            val previewShape = RoundedCornerShape(8.dp)
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(previewShape)
                    .background(colors.mutedSurface)
                    .border(1.dp, colors.border, previewShape)
                    .horizontalScroll(rememberScrollState())
                    .padding(vertical = 6.dp),
            ) {
                Column(modifier = Modifier.width(IntrinsicSize.Max)) {
                    val lastLineDigits = (source.previewStartLine + previewLines.size - 1).toString().length.coerceAtLeast(2)
                    previewLines.forEachIndexed { idx, line ->
                        val lineNo = source.previewStartLine + idx
                        val highlighted = lineNo in highlightStart..highlightEnd
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .background(if (highlighted) colors.accent.copy(alpha = 0.12f) else Color.Transparent)
                                .padding(end = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Box(
                                modifier = Modifier
                                    .width(2.dp)
                                    .height(18.dp)
                                    .background(if (highlighted) colors.accent else Color.Transparent),
                            )
                            Text(
                                text = lineNo.toString().padStart(lastLineDigits, ' '),
                                color = colors.secondaryText,
                                fontSize = appearanceSp(11),
                                fontFamily = FontFamily.Monospace,
                                softWrap = false,
                                maxLines = 1,
                                modifier = Modifier.padding(start = 6.dp, end = 10.dp),
                            )
                            Text(
                                text = if (line.isEmpty()) " " else line,
                                color = colors.primaryText,
                                fontSize = appearanceSp(11),
                                fontFamily = FontFamily.Monospace,
                                softWrap = false,
                                maxLines = 1,
                            )
                        }
                    }
                }
            }
        }
        val url = source.url
        if (url != null) {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                Text(
                    text = if (zh) "打开" else "Open",
                    color = colors.accent,
                    fontSize = appearanceSp(13),
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier
                        .clip(RoundedCornerShape(6.dp))
                        .clickable(role = Role.Button) { onOpen(url) }
                        .padding(horizontal = 8.dp, vertical = 4.dp),
                )
            }
        } else if (hostAcceptsSource) {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                Text(
                    text = if (zh) "打开" else "Open",
                    color = colors.accent,
                    fontSize = appearanceSp(13),
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier
                        .clip(RoundedCornerShape(6.dp))
                        .clickable(role = Role.Button) { onOpenSource(source.id) }
                        .padding(horizontal = 8.dp, vertical = 4.dp),
                )
            }
        }
    }
}

@Composable
internal fun AnswerEntityPopover(
    node: StaticNode,
    path: String,
    entity: AnswerEntityInfo,
    context: StaticRenderContext,
    zh: Boolean,
    onDismiss: () -> Unit,
    onOpen: (String) -> Unit,
) {
    val colors = LocalLittlePressColors.current
    AnswerInlinePopover(
        onDismiss = onDismiss,
        closeLabel = if (zh) "关闭" else "Close",
        header = {
            Text(
                text = entity.category,
                color = colors.secondaryText,
                fontSize = appearanceSp(12),
                fontWeight = FontWeight.Medium,
            )
        },
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            AnswerBadgeImage(entity.imageUrl, entity.name, 36.dp, context, cornerRadiusDp = 8.dp)
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = entity.name,
                    color = colors.primaryText,
                    fontSize = appearanceSp(14),
                    fontWeight = FontWeight.SemiBold,
                )
                entity.subtitle?.let { subtitle ->
                    Text(
                        text = subtitle,
                        color = colors.secondaryText,
                        fontSize = appearanceSp(12),
                    )
                }
            }
        }
        if (entity.fields.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                entity.fields.forEach { field ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = field.label,
                            color = colors.secondaryText,
                            fontSize = appearanceSp(12),
                            modifier = Modifier.weight(1f),
                        )
                        Text(
                            text = field.value,
                            color = colors.primaryText,
                            fontSize = appearanceSp(12),
                            fontWeight = FontWeight.Medium,
                        )
                    }
                }
            }
        }
        entity.url?.let { url ->
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                Text(
                    text = if (zh) "打开" else "Open",
                    color = colors.accent,
                    fontSize = appearanceSp(13),
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier
                        .clip(RoundedCornerShape(6.dp))
                        .clickable(role = Role.Button) { onOpen(url) }
                        .padding(horizontal = 8.dp, vertical = 4.dp),
                )
            }
        }
    }
}

@Composable
internal fun AnswerInlinePopover(
    onDismiss: () -> Unit,
    closeLabel: String,
    header: @Composable () -> Unit,
    body: @Composable () -> Unit,
) {
    val colors = LocalLittlePressColors.current
    val shape = RoundedCornerShape(appearanceRadius(ThemeRadius.Surface, 10.dp))
    val density = LocalDensity.current
    val gapPx = with(density) { 6.dp.roundToPx() }
    val marginPx = with(density) { 8.dp.roundToPx() }
    val positionProvider = remember(gapPx, marginPx) {
        object : PopupPositionProvider {
            override fun calculatePosition(
                anchorBounds: IntRect,
                windowSize: IntSize,
                layoutDirection: LayoutDirection,
                popupContentSize: IntSize,
            ): IntOffset {
                val belowY = anchorBounds.bottom + gapPx
                val aboveY = anchorBounds.top - gapPx - popupContentSize.height
                val fitsBelow = belowY + popupContentSize.height <= windowSize.height - marginPx
                val y = (if (fitsBelow || aboveY < marginPx) belowY else aboveY)
                    .coerceIn(marginPx, (windowSize.height - popupContentSize.height - marginPx).coerceAtLeast(marginPx))
                val x = anchorBounds.left
                    .coerceIn(marginPx, (windowSize.width - popupContentSize.width - marginPx).coerceAtLeast(marginPx))
                return IntOffset(x, y)
            }
        }
    }
    Popup(
        popupPositionProvider = positionProvider,
        onDismissRequest = onDismiss,
        properties = PopupProperties(focusable = true),
    ) {
        Column(
            modifier = Modifier
                .widthIn(min = 220.dp, max = 320.dp)
                .heightIn(max = 320.dp)
                .shadow(6.dp, shape)
                .clip(shape)
                .background(colors.surface)
                .border(1.dp, colors.border, shape)
                .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Box(Modifier.weight(1f)) { header() }
                Spacer(Modifier.width(8.dp))
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(6.dp))
                        .clickable(role = Role.Button, onClick = onDismiss)
                        .semantics { contentDescription = closeLabel }
                        .padding(4.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    val closeIcon = foundationIcon("x")
                    if (closeIcon != null) {
                        Icon(closeIcon, contentDescription = null, tint = colors.secondaryText, modifier = Modifier.size(14.dp))
                    } else {
                        Text("×", color = colors.secondaryText, fontSize = appearanceSp(14))
                    }
                }
            }
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                body()
            }
        }
    }
}

@Composable
private fun AnswerList(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
    val ordered = node.props.flag("ordered") == true
    val start = (node.props["start"] as? JsonPrimitive)?.content?.toIntOrNull() ?: 1
    val depth = LocalAnswerListDepth.current + 1
    // Every marker of an ordered list takes the width of the widest one, so the text lines up.
    val digits = if (ordered) (start + node.children.size - 1).coerceAtLeast(1).toString().length else 0
    val markerWidth = if (ordered) (9 * digits + 10).dp else 18.dp
    CompositionLocalProvider(LocalAnswerListDepth provides depth) {
        Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            node.children.forEachIndexed { index, item ->
                key(item.id) {
                    AnswerListItem(item, Modifier.fillMaxWidth(), context,
                        marker = answerListMarker(ordered, start + index, depth), markerWidth = markerWidth.value)
                }
            }
        }
    }
}

@Composable
private fun AnswerListItem(node: StaticNode, modifier: Modifier, context: StaticRenderContext, marker: String?, markerWidth: Float = 18f) {
    val colors = LocalLittlePressColors.current
    // The task mark and the marker column grow with the text, so `10.` never wraps at large font scales.
    val fontScale = androidx.compose.ui.platform.LocalDensity.current.fontScale
    // A task-list item has `checked`; any other item has none.
    val checked = (node.props["checked"] as? JsonPrimitive)?.booleanOrNull
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        // The marker shares the first line's size and line height, so it sits on that line.
        Box(Modifier.widthIn(min = (markerWidth * fontScale).dp).padding(top = if (checked != null) 4.dp else 0.dp), contentAlignment = Alignment.TopStart) {
            if (checked != null) {
                // A task-list mark: read-only in this phase, so not a control.
                Box(
                    Modifier.size((16 * fontScale).dp)
                        .border(1.5.dp, if (checked) colors.accent else colors.border, RoundedCornerShape(4.dp))
                        .background(if (checked) colors.accent else Color.Transparent, RoundedCornerShape(4.dp))
                        .semantics { stateDescription = if (checked) "Done" else "Not done" },
                    contentAlignment = Alignment.Center,
                ) {
                    if (checked) foundationIcon("check")?.let { Icon(it, contentDescription = null, tint = colors.actionText, modifier = Modifier.size(12.dp)) }
                }
            } else if (marker != null) {
                val body = roleTextStyle(TypeRole.BodyMedium, 15, FontWeight.Normal, 1.45)
                Text(marker, color = colors.secondaryText, fontSize = body.fontSize, lineHeight = body.lineHeight, softWrap = false, maxLines = 1)
            }
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            node.children.forEach { child -> key(child.id) { context.RenderNode(child, Modifier.fillMaxWidth()) } }
        }
    }
}

@Composable
private fun AnswerBlockquote(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
    val colors = LocalLittlePressColors.current
    Row(modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(Modifier.width(3.dp).fillMaxHeight().background(colors.border, RoundedCornerShape(2.dp)))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            node.children.forEach { child -> key(child.id) { context.RenderNode(child, Modifier.fillMaxWidth()) } }
        }
    }
}
