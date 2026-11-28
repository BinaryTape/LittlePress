package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.compose.appearanceRadius
import ai.littlepress.sdk.compose.ThemeRadius
import ai.littlepress.sdk.compose.appearanceSp
import ai.littlepress.sdk.compose.TypeRole
import ai.littlepress.sdk.compose.roleTextStyle

import ai.littlepress.sdk.compose.LocalLittlePressColors
import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.string
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.semantics.CollectionInfo
import androidx.compose.ui.semantics.CollectionItemInfo
import androidx.compose.ui.semantics.collectionInfo
import androidx.compose.ui.semantics.collectionItemInfo
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.unit.Constraints
import kotlin.math.roundToInt
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * `LPTable_Default`, `LPCodeBlock_Default` and `LPMath_Default` of a whole answer. The table's
 * column widths come from [answerTableLayout], measured with this platform's fonts, so it wraps
 * and scrolls the way Web and SwiftUI do. Its cells are placed by [answerTablePlacement] (row
 * spans included) and each row is as tall as [answerTableRowHeights] says. Section rows
 * (`sectionRows`) draw as bold group titles and footer rows (`footerRows`) as a bold summary under
 * a heavier line. TalkBack reads each cell's row and column from its `collectionItemInfo`, and
 * header and section cells as headings. The code block colours the compiler's tokens and never
 * tokenizes the code itself. The formula draws the outlines the server typeset (`AnswerMath.kt`), or
 * its TeX source when it has none.
 */
/** By canonical name (`canonicalStaticName`, so `LPTable_Default` is `lp.table`). */
internal val answerTableCodeComponents: Map<String, String> = mapOf(
    "lp.table" to "table",
    "lp.code-block" to "code-block",
    "lp.math" to "math",
)

/** Horizontal padding of a table cell on each side; part of a cell's measured width. */
internal val answerTableCellPadding = 12.dp

/** How a layout row is drawn: a header row, an ordinary body row, a section title or a footer (summary) row. */
internal enum class AnswerTableRowKind { Header, Body, Section, Footer }

/** The cells of the header rows followed by the body rows, as the layout rule reads them. */
internal data class AnswerTableRow(
    val section: String,
    val index: Int,
    val cells: List<JsonObject>,
    val kind: AnswerTableRowKind = if (section == "header") AnswerTableRowKind.Header else AnswerTableRowKind.Body,
)

internal fun answerTableRows(props: JsonObject): List<AnswerTableRow> {
    val sections = answerTableSectionRows(props)
    val footerStart = answerTableBodyRowCount(props) - answerTableFooterRows(props)
    return listOf("header", "rows").flatMap { section ->
        (props[section] as? JsonArray).orEmpty().mapIndexed { index, row ->
            val kind = when {
                section == "header" -> AnswerTableRowKind.Header
                index >= footerStart -> AnswerTableRowKind.Footer
                index in sections -> AnswerTableRowKind.Section
                else -> AnswerTableRowKind.Body
            }
            AnswerTableRow(section, index, (row as? JsonArray).orEmpty().mapNotNull { it as? JsonObject }, kind)
        }
    }
}

private fun answerTableBodyRowCount(props: JsonObject): Int = (props["rows"] as? JsonArray)?.size ?: 0

/** How many of the last body rows are footer rows: `footerRows`, at most every body row. */
internal fun answerTableFooterRows(props: JsonObject): Int =
    ((props["footerRows"] as? JsonPrimitive)?.content?.toIntOrNull() ?: 0).coerceIn(0, answerTableBodyRowCount(props))

/** The body rows that head a section (`sectionRows`), leaving out any index past the rows or inside the footer. */
internal fun answerTableSectionRows(props: JsonObject): Set<Int> {
    val footerStart = answerTableBodyRowCount(props) - answerTableFooterRows(props)
    return (props["sectionRows"] as? JsonArray).orEmpty()
        .mapNotNull { (it as? JsonPrimitive)?.content?.toIntOrNull() }
        .filter { it in 0 until footerStart }.toSet()
}

/** Layout rows where a group starts, so a rowSpan never leaves its header, section or footer. */
internal fun answerTableGroupStarts(props: JsonObject): List<Int> {
    val header = (props["header"] as? JsonArray)?.size ?: 0
    val body = answerTableBodyRowCount(props)
    if (body == 0) return emptyList()
    val footer = answerTableFooterRows(props)
    return buildList {
        if (header > 0) add(header)
        answerTableSectionRows(props).forEach { add(header + it) }
        if (footer > 0) add(header + body - footer)
    }.distinct().sorted()
}

/** Where every cell of the table is drawn, in placement order (header rows first). */
internal fun answerTablePlacement(props: JsonObject): List<AnswerTablePlaced> {
    val columns = (props["columns"] as? JsonArray)?.size?.coerceAtLeast(1) ?: 1
    val rows = answerTableRows(props)
    return answerTablePlacement(columns, rows.map { row -> row.cells.map { answerCellSpan(it) to answerCellRowSpan(it) } }, answerTableGroupStarts(props))
}

/**
 * Where a cell's spans live in the props: by the cell's place in its row array, as the decoder
 * keys a linked span, never by the layout column it starts in (those differ after a colSpan).
 */
internal fun answerCellContentPath(row: AnswerTableRow, cellIndex: Int) = "${row.section}/${row.index}/$cellIndex/content"

internal fun answerCellRowSpan(cell: JsonObject): Int = (cell["rowSpan"] as? JsonPrimitive)?.content?.toIntOrNull()?.coerceAtLeast(1) ?: 1

internal fun answerCellSpan(cell: JsonObject): Int = (cell["colSpan"] as? JsonPrimitive)?.content?.toIntOrNull()?.coerceAtLeast(1) ?: 1

/** Token colours: a style pack has no code palette yet, so these follow the pack's text colours. */
internal fun answerCodeTokenStyle(kind: String?, primary: Color, secondary: Color, accent: Color): SpanStyle = when (kind) {
    "keyword" -> SpanStyle(color = accent, fontWeight = FontWeight.Medium)
    "comment" -> SpanStyle(color = secondary, fontStyle = FontStyle.Italic)
    "punctuation", "operator" -> SpanStyle(color = secondary)
    else -> SpanStyle(color = primary)
}

/** The code as drawn: the tokens when they spell the code exactly, otherwise the code as plain text. */
internal fun answerCodeText(code: String, tokens: JsonArray?, style: (String?) -> SpanStyle): AnnotatedString {
    val parts = tokens.orEmpty().mapNotNull { token ->
        val value = token as? JsonObject ?: return@mapNotNull null
        val text = (value["text"] as? JsonPrimitive)?.content ?: return@mapNotNull null
        text to (value["kind"] as? JsonPrimitive)?.content
    }
    return buildAnnotatedString {
        if (parts.isNotEmpty() && parts.joinToString("") { it.first } == code) {
            parts.forEach { (text, kind) -> withStyle(style(kind)) { append(text) } }
        } else withStyle(style("plain")) { append(code) }
    }
}

@Composable
internal fun AnswerTableCodeBlock(kind: String, node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
    when (kind) {
        "table" -> AnswerTable(node, modifier, context)
        "code-block" -> AnswerCodeBlock(node, modifier)
        "math" -> {
            val formula = answerFormula(node.props.string("tex"), node.props["geometry"], LocalAnswerMathGlyphs.current)
            if (formula != null) {
                // Web draws a block formula at its `--body` size in `--ink`.
                val body = roleTextStyle(TypeRole.BodyMedium, 15, FontWeight.Normal, 1.45)
                AnswerFormulaBlock(formula, LocalLittlePressColors.current.primaryText, body.fontSize, modifier)
            } else AnswerMath(node, modifier)
        }
    }
}

@Composable
private fun AnswerTable(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
    val colors = LocalLittlePressColors.current
    val density = LocalDensity.current
    val measurer = rememberTextMeasurer()
    val streaming = node.answerStreaming()
    val isStreaming = streaming || context.answerStreaming
    val canInteract = !isStreaming && context.interactive
    val zh = isChineseLanguage(staticSurfaceLanguage(context.rendererHints))
    val columns = (node.props["columns"] as? JsonArray).orEmpty()
    val aligns = columns.map { (it as? JsonObject)?.string("align") }
    val rows = answerTableRows(node.props)
    val columnCount = columns.size.coerceAtLeast(1)
    val groupStarts = answerTableGroupStarts(node.props)
    val footerStart = rows.indexOfFirst { it.kind == AnswerTableRowKind.Footer }
    val sizeSp = 14
    // Web cells read `--body`; without an appearance Compose keeps its 14sp.
    val cellStyle = roleTextStyle(TypeRole.BodyMedium, sizeSp, FontWeight.Normal, 1.45)
    val uriHandler = androidx.compose.ui.platform.LocalUriHandler.current
    val glyphs = LocalAnswerMathGlyphs.current
    val metrics = rememberAnswerTextMetrics(cellStyle.fontSize, FontWeight.Normal)
    var activeCite by remember(node.id) { mutableStateOf<Pair<String, AnswerCiteSource>?>(null) }
    var activeEntity by remember(node.id) { mutableStateOf<Pair<String, AnswerEntityInfo>?>(null) }
    LaunchedEffect(isStreaming) {
        if (isStreaming) {
            activeCite = null
            activeEntity = null
        }
    }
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
    // Measured at their full width, so a column grows for a formula up to its cap; drawn at most as
    // wide as the cell's text, a wider one scrolling inside the cell, as on Web.
    fun cellFormulas(cell: JsonObject, lineWidth: Float = Float.MAX_VALUE) = answerInlineFormulas(cell["content"] as? JsonArray, glyphs, metrics, lineWidth)
    val cellFontPx = with(density) { cellStyle.fontSize.toPx() }
    fun measureCellText(row: AnswerTableRow, cellIndex: Int, cell: JsonObject): AnnotatedString =
        answerAnnotatedString(cell["content"] as? JsonArray, colors.mutedSurface, colors.accent, answerCellContentPath(row, cellIndex), cellFormulas(cell)) { null }
    // Header, section and footer cells are drawn in the header weight and ink; body cells in the body's.
    fun emphasised(row: AnswerTableRow) = row.kind != AnswerTableRowKind.Body
    Box(modifier.fillMaxWidth()) {
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val container = maxWidth.value
            val measured = rows.map { row ->
                row.cells.mapIndexed { cellIndex, cell ->
                    val text = measureCellText(row, cellIndex, cell)
                    val citeCount = (cell["content"] as? JsonArray).orEmpty().count { (it as? JsonObject)?.let(::resolveCiteSource) != null }
                    val style = TextStyle(fontSize = cellStyle.fontSize, fontWeight = if (emphasised(row)) FontWeight.Medium else FontWeight.Normal)
                    val placeholders = answerFormulaRanges(cell["content"] as? JsonArray, cellFormulas(cell))
                    val width = with(density) { measurer.measure(text, style, softWrap = false, placeholders = placeholders).size.width.toDp() } + answerTableCellPadding * 2 + (citeCount * 18).dp
                    AnswerTableCell(width.value + 1f, answerCellSpan(cell), answerCellRowSpan(cell))
                }
            }
            val layout = answerTableLayout(columnCount, measured, container, groupStarts)
            val scroll = rememberScrollState()
            val shape = RoundedCornerShape(appearanceRadius(ThemeRadius.SurfaceLarge, 8.dp))
            val widthsPx = with(density) { layout.columnWidths.map { it.dp.toPx() } }
            val divider = with(density) { 1.dp.toPx() }
            Layout(
                content = {
                    for (place in layout.placed) {
                        val row = rows[place.row]
                        val cell = row.cells[place.index]
                        val resolvedAlign = cell.string("align") ?: if (place.colSpan > 1) null else aligns.getOrNull(place.column)
                        val align = when (resolvedAlign) {
                            "end" -> TextAlign.End
                            "center" -> TextAlign.Center
                            else -> TextAlign.Start
                        }
                        val end = place.row + place.rowSpan
                        // A line under every cell but the last row's, so no line crosses a row-spanning
                        // cell; the line above the footer is twice as heavy.
                        val line = when {
                            end >= rows.size -> 0f
                            end == footerStart -> divider * 2
                            else -> divider
                        }
                        val heading = row.kind == AnswerTableRowKind.Header || row.kind == AnswerTableRowKind.Section
                        val textColor = if (emphasised(row)) colors.primaryText else colors.secondaryText
                        // The cell's text is as wide as its columns less the padding; a wider formula scrolls inside it.
                        val width = layout.columnWidths.subList(place.column, (place.column + place.colSpan).coerceAtMost(layout.columnWidths.size)).sum()
                        val formulas = cellFormulas(cell, with(density) { (width.dp - answerTableCellPadding * 2).toPx() } / cellFontPx)
                        val path = answerCellContentPath(row, place.index)
                        val citeInlineContent = mutableMapOf<String, InlineTextContent>()
                        val cellActions = mutableListOf<CustomAccessibilityAction>()
                        val text = answerAnnotatedString(
                            content = cell["content"] as? JsonArray,
                            codeBackground = colors.mutedSurface,
                            linkColor = colors.accent,
                            pathPrefix = path,
                            formulas = formulas,
                            citeFor = { spanPath, source ->
                                if (canInteract) {
                                    cellActions += CustomAccessibilityAction("${source.pillLabel}: ${source.title}") {
                                        activateCite(spanPath, source)
                                        true
                                    }
                                    val onTap: () -> Unit = { activateCite(spanPath, source) }
                                    onTap
                                } else null
                            },
                            entityFor = { spanPath, entity ->
                                if (canInteract) {
                                    cellActions += CustomAccessibilityAction(entity.name) {
                                        activateEntity(spanPath, entity)
                                        true
                                    }
                                    val onTap: () -> Unit = { activateEntity(spanPath, entity) }
                                    onTap
                                } else null
                            },
                            citeIconPlaceholder = { spanPath, source ->
                                val iconId = "cell-cite-$spanPath-${source.id}"
                                citeInlineContent[iconId] = InlineTextContent(
                                    Placeholder(width = 16.sp, height = 16.sp, placeholderVerticalAlign = PlaceholderVerticalAlign.TextCenter)
                                ) {
                                    val clickMod = if (canInteract) {
                                        Modifier.clickable(role = Role.Button) { activateCite(spanPath, source) }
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
                            if (canInteract && node.actions.containsKey(key)) { { context.openLink(node, key) { uriHandler.openUri(it) } } } else null
                        }
                        val inlineContent = answerFormulaInlineContent(cell["content"] as? JsonArray, formulas, path, textColor, colors.accent, cellStyle.fontSize) + citeInlineContent
                        var cellLayout by remember { mutableStateOf<TextLayoutResult?>(null) }
                        val formulaTaps = formulas.byIndex.keys.mapNotNull { index ->
                            val key = answerSpanActionKey("$path/$index")
                            if (canInteract && node.actions.containsKey(key)) index to { context.openLink(node, key) { uriHandler.openUri(it) } } else null
                        }.toMap()
                        Box(
                            Modifier
                                .then(if (row.kind == AnswerTableRowKind.Header) Modifier.background(colors.mutedSurface) else Modifier)
                                .drawBehind {
                                    if (line > 0f) drawRect(colors.border, topLeft = Offset(0f, size.height - line), size = Size(size.width, line))
                                }
                                .padding(horizontal = answerTableCellPadding, vertical = 9.dp),
                        ) {
                            SelectionContainer {
                                Text(
                                    text = text,
                                    modifier = Modifier.fillMaxWidth().semantics {
                                        // Its place in the table, so TalkBack can say the row and column.
                                        collectionItemInfo = CollectionItemInfo(place.row, place.rowSpan, place.column, place.colSpan)
                                        if (heading) heading()
                                        if (cellActions.isNotEmpty()) customActions = cellActions
                                    }.answerFormulaTaps(formulas, formulaTaps, cellFontPx) { cellLayout },
                                    onTextLayout = { cellLayout = it },
                                    color = textColor,
                                    fontSize = cellStyle.fontSize,
                                    fontWeight = if (emphasised(row)) FontWeight.Medium else FontWeight.Normal,
                                    lineHeight = answerFormulaLineHeight(formulas, cellStyle.lineHeight),
                                    textAlign = align,
                                    inlineContent = inlineContent,
                                    style = if (formulas.byIndex.isEmpty()) LocalTextStyle.current else LocalTextStyle.current.copy(lineHeightStyle = answerFormulaLineHeightStyle),
                                )
                            }
                        }
                    }
                },
                modifier = Modifier.then(if (layout.scroll) Modifier.horizontalScroll(scroll) else Modifier)
                    .clip(shape)
                    .border(1.dp, colors.border, shape)
                    .semantics {
                        collectionInfo = CollectionInfo(rows.size, columnCount)
                        isTraversalGroup = true
                    },
            ) { measurables, _ ->
                val xs = FloatArray(widthsPx.size + 1).also { for (i in widthsPx.indices) it[i + 1] = it[i] + widthsPx[i] }
                fun x(column: Int) = xs[column.coerceIn(0, widthsPx.size)].roundToInt()
                val placed = layout.placed
                val heights = measurables.mapIndexed { index, measurable ->
                    val place = placed[index]
                    measurable.minIntrinsicHeight(x(place.column + place.colSpan) - x(place.column)).toFloat()
                }
                val rowHeights = answerTableRowHeights(rows.size, placed, heights)
                val ys = FloatArray(rows.size + 1).also { for (i in rowHeights.indices) it[i + 1] = it[i] + rowHeights[i] }
                fun y(row: Int) = ys[row.coerceIn(0, rows.size)].roundToInt()
                val placeables = measurables.mapIndexed { index, measurable ->
                    val place = placed[index]
                    measurable.measure(Constraints.fixed(
                        x(place.column + place.colSpan) - x(place.column),
                        y(place.row + place.rowSpan) - y(place.row),
                    ))
                }
                layout(x(widthsPx.size), y(rows.size)) {
                    placeables.forEachIndexed { index, placeable ->
                        placeable.place(x(placed[index].column), y(placed[index].row))
                    }
                }
            }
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
private fun AnswerCodeBlock(node: StaticNode, modifier: Modifier) {
    val colors = LocalLittlePressColors.current
    val code = node.props.string("code") ?: ""
    val language = node.props.string("language")
    val clipboard = LocalClipboardManager.current
    var copied by remember { mutableStateOf(false) }
    LaunchedEffect(copied) { if (copied) { delay(2000); copied = false } }
    // The code's closing newline is not drawn as an empty last line; copying still takes all of `code`.
    val text = answerCodeText(code, node.props["tokens"] as? JsonArray) {
        answerCodeTokenStyle(it, colors.primaryText, colors.secondaryText, colors.accent)
    }.let { if (it.text.endsWith("\n")) it.subSequence(0, it.length - 1) else it }
    Column(modifier.fillMaxWidth().background(colors.mutedSurface, RoundedCornerShape(appearanceRadius(ThemeRadius.SurfaceLarge, 8.dp)))) {
        Row(Modifier.fillMaxWidth().padding(start = 14.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(language.orEmpty(), Modifier.weight(1f), color = colors.secondaryText, fontSize = appearanceSp(12))
            // Copies `code`, the full source, without involving the Host.
            IconButton(onClick = { clipboard.setText(AnnotatedString(code)); copied = true },
                modifier = Modifier.semantics { contentDescription = if (copied) "Copied" else "Copy code" }) {
                foundationIcon(if (copied) "check" else "copy")?.let { Icon(it, contentDescription = null, tint = colors.secondaryText, modifier = Modifier.size(16.dp)) }
            }
        }
        // Wide code scrolls sideways; it never wraps.
        SelectionContainer {
            Text(text, Modifier.horizontalScroll(rememberScrollState()).padding(start = 14.dp, end = 14.dp, bottom = 12.dp),
                fontFamily = FontFamily.Monospace, fontSize = appearanceSp(13), lineHeight = (appearanceSp(13).value * 1.5f).sp, softWrap = false)
        }
    }
}

@Composable
private fun AnswerMath(node: StaticNode, modifier: Modifier) {
    val colors = LocalLittlePressColors.current
    val tex = node.props.string("tex") ?: ""
    // A formula the server did not typeset, or whose outlines cannot be drawn, shows its TeX source;
    // it is also what a screen reader reads.
    Box(modifier.fillMaxWidth().background(colors.mutedSurface, RoundedCornerShape(appearanceRadius(ThemeRadius.SurfaceLarge, 8.dp))).padding(horizontal = 14.dp, vertical = 10.dp)
        .semantics { contentDescription = tex }) {
        Text(tex, Modifier.horizontalScroll(rememberScrollState()), color = colors.primaryText,
            fontFamily = FontFamily.Monospace, fontSize = appearanceSp(14), softWrap = false)
    }
}
