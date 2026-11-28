package ai.littlepress.sdk.compose.atlas

import ai.littlepress.sdk.compose.appearanceAccentContainer
import ai.littlepress.sdk.compose.appearanceOnAccent
import ai.littlepress.sdk.compose.LocalLittlePressAppearance
import ai.littlepress.sdk.compose.appearanceRadius
import ai.littlepress.sdk.compose.ThemeRadius
import ai.littlepress.sdk.compose.appearanceSp

import ai.littlepress.sdk.compose.LittlePressColors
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
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.serialization.json.*
import kotlin.math.roundToInt

/**
 * Cells one row of the metric strip holds before it wraps; a narrow card halves it. A marketing
 * daily carries six to ten KPIs, and twelve tracks on one line would be unreadable at any width.
 * Four or fewer cells still take a track each, so nothing drawn today changes.
 */
internal const val METRIC_ROW_CELLS = 4

/** A metric value as drawn: a number the way a chart prints it ("1,284"), text as written. Web `metricValue`. */
internal fun metricValue(item: JsonObject): String = item.chartValueText("value")?.takeIf { it.isNotEmpty() } ?: "-"

internal object Metrics : StaticComponentRenderer {
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val items = data(node, context, "items")
        Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Heading(node.props, headingFirst = true)
            UnitLine(node.props)
            BoxWithConstraints(Modifier.fillMaxWidth()) {
                val requested = if ((maxWidth <= 340.dp && items.size > 2) || (maxWidth <= 430.dp && items.size >= 4)) 2 else items.size.coerceIn(1, METRIC_ROW_CELLS)
                val minimums = items.map { statValueMinWidth(metricValue(it)) }
                val available = maxWidth - 24.dp
                val columns = (requested downTo 1).first { count ->
                    items.indices.chunked(count).all { row ->
                        val totalWeight = row.sumOf { if (items[it].string("emphasis") == "primary") 1.22 else 1.0 } + count - row.size
                        val contentWidth = available - 21.dp * (row.size - 1)
                        row.all { minimums[it] <= contentWidth * ((if (items[it].string("emphasis") == "primary") 1.22 else 1.0) / totalWeight).toFloat() }
                    } || count == 1
                }
                val colors = LocalLittlePressColors.current
                Column(Modifier.fillMaxWidth().background(colors.mutedSurface, RoundedCornerShape(7.dp))
                    .border(1.dp, colors.border, RoundedCornerShape(7.dp)).padding(12.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    items.chunked(columns).forEach { row ->
                        val hasIcons = row.any { it.text("icon") != null }
                        Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            row.forEachIndexed { index, item ->
                                if (index > 0) Box(Modifier.width(1.dp).fillMaxHeight().background(colors.border))
                                val value = metricValue(item)
                                Column(Modifier.weight(if (item.string("emphasis") == "primary") 1.22f else 1f).semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(5.dp)) {
                                    if (hasIcons) Box(Modifier.height(16.dp)) {
                                        item.text("icon")?.let { name ->
                                            context.RenderNode(StaticNode("${node.id}/icon/$name", "lp.icon", buildJsonObject {
                                                put("name", name); put("size", "sm"); put("decorative", true)
                                            }, emptyList()))
                                        }
                                    }
                                    LpStatValue(value)
                                    LpText(item.text("label") ?: "Metric", sizeSp = 12, color = LocalLittlePressColors.current.secondaryText)
                                }
                            }
                            repeat(columns - row.size) { Spacer(Modifier.weight(1f)) }
                        }
                    }
                }
            }
            Caption(node.props)
        }
    }
}

/** Foundation's bundled Lucide `check`, the same geometry the Web and SwiftUI renderers draw. */
private val StepDoneIcon by lazy { checkNotNull(foundationIcon("check")) }

/** Atlas rule: 2-10 steps; longer records belong in a list. */
internal const val STEP_FLOW_MAX_STEPS = 10

/** Item fields a StepFlow reads, optionally renamed by titleField / detailField / stateField. */
internal class StepFields(props: JsonObject) {
    private val title = props.string("titleField")?.takeIf { it.isNotEmpty() }
    private val detail = props.string("detailField")?.takeIf { it.isNotEmpty() }
    private val state = props.string("stateField")?.takeIf { it.isNotEmpty() } ?: "state"
    fun title(item: JsonObject): String? = if (title != null) item.text(title) else item.text("label") ?: item.text("title") ?: item.text("name")
    fun detail(item: JsonObject): String? = if (detail != null) item.text(detail) else item.text("detail") ?: item.text("body") ?: item.text("description")
    fun state(item: JsonObject): String? = stepFlowState(item.string(state))
}

/**
 * The state a step is drawn with. The renderers draw `done`, `current`, `pending` and `error`; any
 * other value keeps the plain marker. Until 2026-09-23 the component description called a step
 * not yet started `upcoming` while every renderer read `pending`, so a hand-written surface may
 * still carry `upcoming`: it is read as `pending`. Mirrors Web's `stepFlowState`.
 */
internal fun stepFlowState(raw: String?): String? = if (raw == "upcoming") "pending" else raw

internal object Steps : StaticComponentRenderer {
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val items = data(node, context, "items", "steps").take(STEP_FLOW_MAX_STEPS)
        val fields = StepFields(node.props)
        val stateCurrent = items.indexOfFirst { fields.state(it) == "current" }
        val current = (node.props.number("current")?.toInt() ?: stateCurrent.takeIf { it >= 0 }
            ?: items.count { fields.state(it) == "done" }).coerceIn(0, (items.size - 1).coerceAtLeast(0))
        val colors = LocalLittlePressColors.current
        // Web `.lp-step-flow`: uppercase meta progress line, 25dp ring markers on a 1dp hairline rail,
        // heading-sized labels; done = accent ring on accent-soft, current = filled accent, pending = muted.
        Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            // The optional header lines, in the contract's kicker, title and body roles.
            Kicker(node.props)
            node.props.text("headline")?.let { LpText(it, Modifier.semantics { heading() }, sizeSp = 21, weight = FontWeight.Medium) }
            node.props.text("body")?.let { LpText(it, sizeSp = 15, color = colors.secondaryText) }
            LpText("STEP ${minOf(current + 1, items.size)} OF ${items.size}", sizeSp = 12, weight = FontWeight.Medium, color = colors.secondaryText)
            Column(Modifier.fillMaxWidth()) {
                items.forEachIndexed { index, item ->
                    val state = fields.state(item) ?: if (index < current) "done" else if (index == current) "current" else "pending"
                    val ink = when (state) { "current" -> colors.accent; "pending" -> colors.secondaryText; else -> colors.primaryText }
                    Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min).semantics(mergeDescendants = true) { stateDescription = state },
                        horizontalArrangement = Arrangement.spacedBy(9.dp)) {
                        Column(Modifier.width(25.dp).fillMaxHeight(), horizontalAlignment = Alignment.CenterHorizontally) {
                            Box(Modifier.width(1.dp).height(7.dp).background(if (index > 0) colors.border else Color.Transparent))
                            // Web: an accent ring for done, current and error; the hairline ring otherwise.
                            val ring = when (state) { "done", "current", "error" -> colors.accent; else -> colors.border }
                            val fill = when (state) { "current" -> colors.accent; "done" -> appearanceAccentContainer(); else -> Color.Transparent }
                            Box(Modifier.size(25.dp).background(fill, CircleShape).border(1.dp, ring, CircleShape), contentAlignment = Alignment.Center) {
                                when (state) {
                                    "done" -> Icon(StepDoneIcon, null, Modifier.size(12.dp), tint = colors.accent)
                                    "error" -> LpText("!", sizeSp = 12, weight = FontWeight.Bold, color = colors.accent)
                                    else -> LpText("${index + 1}", sizeSp = 10, weight = FontWeight.Bold, color = if (state == "current") appearanceOnAccent() else colors.secondaryText)
                                }
                            }
                            Box(Modifier.width(1.dp).weight(1f).background(if (index < items.lastIndex) colors.border else Color.Transparent))
                        }
                        Column(Modifier.weight(1f).padding(vertical = 7.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            LpText(fields.title(item) ?: "Step ${index + 1}", sizeSp = 18, weight = FontWeight.Medium, color = ink)
                            fields.detail(item)?.let { LpText(it, sizeSp = 12, weight = FontWeight.Medium, color = colors.secondaryText) }
                        }
                    }
                }
            }
            Caption(node.props)
        }
    }
}

/**
 * Which value columns hold numbers: at least one value, and every value present is a JSON
 * number. Text such as "12,000" and booleans do not count; a missing cell does not count
 * against the column. Mirrors Web's `numericColumns` and SwiftUI's `numericColumns`.
 */
internal fun numericColumns(rows: List<JsonObject>, count: Int): List<Boolean> = List(count) { index ->
    var seen = false
    for (row in rows) {
        val cell = (row["cells"] as? JsonArray)?.getOrNull(index) ?: continue
        val value = if (cell is JsonObject) cell["value"] else cell
        if (value == null || value is JsonNull) continue
        val primitive = value as? JsonPrimitive
        if (primitive == null || primitive.isString || primitive.booleanOrNull != null ||
            primitive.doubleOrNull?.isFinite() != true) return@List false
        seen = true
    }
    seen
}

/** Where a value column's text sits in its box: at the line's end for numbers, centred otherwise. */
internal enum class ColumnAlignment(val box: Alignment, val column: Alignment.Horizontal, val text: TextAlign) {
    End(Alignment.CenterEnd, Alignment.End, TextAlign.End),
    Center(Alignment.Center, Alignment.CenterHorizontally, TextAlign.Center),
}

/**
 * How one value column lines up. The header and every cell of the column use the same answer, so
 * a header always sits over its values: a numeric column puts both at the end of the line (Compose
 * mirrors `End` in right-to-left layouts), a text column centres both. The pinned row-label
 * column is not a value column; it stays at the start. Mirrors Web's and SwiftUI's `columnAlignment`.
 */
internal fun columnAlignment(numeric: List<Boolean>, index: Int): ColumnAlignment =
    if (numeric.getOrElse(index) { false }) ColumnAlignment.End else ColumnAlignment.Center

/**
 * A cell field as drawn, or null when there is nothing to draw. A JSON number is printed the way a
 * chart prints it ([displayNumber]: "12,400", "−620", no rounding); text and booleans are drawn as
 * sent. A bare scalar cell is its own value. Mirrors Web's `cellText` and SwiftUI's `comparisonCellText`.
 */
internal fun cellText(cell: JsonElement?, key: String): String? =
    (if (cell is JsonObject) cell.chartValueText(key) else if (key == "value" && cell != null) JsonObject(mapOf("value" to cell)).chartValueText()
    else null)?.takeIf { it.isNotEmpty() }

/** The status tones a cell may carry: the chip tone set (`ui-chip`, `LPChip_Default`). */
internal val CELL_TONES = listOf("default", "accent", "info", "positive", "warning", "danger")

/**
 * A cell's status tone, or null when it has none. The server refuses any other value; an older or
 * hand-written surface that still carries one (the old `neutral` too) is drawn without a tone. The
 * tone only colours the cell: its text names the state, so nothing is lost without colour. Mirrors
 * Web's `cellTone`.
 */
internal fun cellTone(cell: JsonElement?): String? = (cell as? JsonObject)?.string("tone")?.takeIf { it in CELL_TONES }

/** A status badge's colours: Web `.lp-comparison-tone`, the chip tone tokens of the neutral pack. */
internal class ToneColors(val foreground: Color, val background: Color, val border: Color)

internal fun cellToneColors(tone: String, colors: LittlePressColors, accentContainer: Color = colors.accent.copy(alpha = 0.06f)): ToneColors = when (tone) {
    "accent" -> ToneColors(colors.accent, accentContainer, Color.Transparent)
    "info" -> ToneColors(Color(0xFF174A91), Color(0xFFEAF1FC), Color(0xFF9CB9E5))
    "positive" -> ToneColors(Color(0xFF175B37), Color(0xFFE9F5EE), Color(0xFF91C7A6))
    "warning" -> ToneColors(Color(0xFF754006), Color(0xFFFFF3DF), Color(0xFFD8AA68))
    "danger" -> ToneColors(Color(0xFF8F1B13), Color(0xFFFFF0EE), Color(0xFFDF9A94))
    else -> ToneColors(colors.secondaryText, Color.Transparent, colors.border)
}

/**
 * A column's unit ("SGD", "%", "days"), or null when it has none. It is display only: whether the
 * column lines up at the end still depends only on its values. Mirrors Web's `columnUnit`.
 */
internal fun columnUnit(column: JsonObject): String? = column.string("unit")?.takeIf { it.isNotBlank() }

/**
 * A column header as TalkBack hears it with each value: "Sales (SGD)". The unit is drawn as its own
 * smaller line under the label, so the brackets are spoken only; Web reads the same name.
 */
internal fun columnHeaderText(label: String, unit: String?): String = if (unit != null) "$label ($unit)" else label

/** What a screen reader hears for one row, since the pinned label column is read with it. */
internal fun comparisonRowDescription(label: String, columns: List<String>, cells: JsonArray): String =
    listOf(label).plus(cells.mapIndexed { index, cell ->
        val value = cellText(cell, "value") ?: (cell as? JsonObject)?.let { cellText(it, "label") } ?: ""
        val previous = cellText(cell, "previous")?.let { ", previous: $it" } ?: ""
        "${columns.getOrNull(index) ?: "Value"}: $value$previous"
    }).joinToString(". ")

@Composable
private fun TableText(text: String, weight: FontWeight, color: Color, align: TextAlign, numeric: Boolean, sizeSp: Int = 12) {
    // LpText's size and line height, plus tabular figures in a numeric column.
    val style = LocalTextStyle.current
    Text(text, color = color, fontSize = appearanceSp(sizeSp), fontWeight = weight, lineHeight = (appearanceSp(sizeSp).value * 1.34f).sp, textAlign = align,
        style = if (numeric) style.copy(fontFeatureSettings = "tnum") else style)
}

internal object Comparison : StaticComponentRenderer {
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val columns = node.props.records("columns").ifEmpty { node.props.records("cols") }
        val rows = data(node, context, "items", "rows")
        val colors = LocalLittlePressColors.current
        val names = columns.map { it.text("label") ?: it.text("title") ?: it.text("name") ?: "" }
        val units = columns.map { columnUnit(it) }
        val spokenNames = names.mapIndexed { index, name -> columnHeaderText(name, units[index]) }
        val cellRows = rows.map { (it["cells"] as? JsonArray) ?: JsonArray(emptyList()) }
        val valueColumns = maxOf(columns.size, cellRows.maxOfOrNull { it.size } ?: 0)
        val numeric = numericColumns(rows, valueColumns)
        // Web `.lp-comparison-table`: caption-sized cells, bold headers, start-aligned row labels,
        // each value column's header and values centred (at the end with tabular figures in a
        // numeric column, `columnAlignment`), a hairline under
        // every row, highlight = bold accent on accent-soft, `previous` as a smaller secondary line.
        // Columns never drop below 120dp (label) / 110dp (value); a narrower host scrolls the value
        // columns sideways beside a pinned label column, with a drawn scroll bar underneath.
        // `label` is the table's name for screen readers only, as on Web; it is never drawn.
        val name = node.props.text("label")?.takeIf { it.isNotEmpty() }
        Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Kicker(node.props)
            BoxWithConstraints(Modifier.fillMaxWidth().then(if (name != null) Modifier.semantics { contentDescription = name } else Modifier)) {
                val needed = 120.dp + 110.dp * valueColumns
                val scrolls = needed > maxWidth
                val labelWidth = if (scrolls) 120.dp else maxWidth * (120f / needed.value)
                val cellWidth = if (scrolls) 110.dp else maxWidth * (110f / needed.value)
                val valuesWidth = cellWidth * valueColumns
                val viewport = maxWidth - labelWidth
                val scroll = rememberScrollState()
                val header: @Composable () -> Unit = {
                    Row {
                        names.forEachIndexed { index, name ->
                            val align = columnAlignment(numeric, index)
                            Box(Modifier.width(cellWidth).padding(horizontal = 6.dp, vertical = 7.dp)) {
                                Box(Modifier.fillMaxWidth(), contentAlignment = align.box) {
                                    Column(horizontalAlignment = align.column) {
                                        TableText(name, FontWeight.Bold, colors.primaryText, align.text, align == ColumnAlignment.End)
                                        // The unit: a smaller secondary line under the label, like `previous`.
                                        units[index]?.let { TableText(it, FontWeight.Normal, colors.secondaryText, align.text, false, sizeSp = 11) }
                                    }
                                }
                            }
                        }
                    }
                }
                val values: @Composable (Int) -> Unit = { rowIndex ->
                    Row(Modifier.fillMaxHeight()) {
                        cellRows[rowIndex].forEachIndexed { cellIndex, cell ->
                            val highlight = (cell as? JsonObject)?.flag("highlight") == true
                            val align = columnAlignment(numeric, cellIndex)
                            val end = align == ColumnAlignment.End
                            val value = cellText(cell, "value") ?: (cell as? JsonObject)?.let { cellText(it, "label") } ?: ""
                            Box(Modifier.width(cellWidth).fillMaxHeight().background(if (highlight) appearanceAccentContainer() else Color.Transparent)
                                .padding(horizontal = 6.dp, vertical = 7.dp), contentAlignment = align.box) {
                                Column(horizontalAlignment = align.column) {
                                    val weight = if (highlight) FontWeight.Bold else FontWeight.Medium
                                    val tone = cellTone(cell)?.let { cellToneColors(it, colors, appearanceAccentContainer()) }
                                    if (tone == null) {
                                        TableText(value, weight, if (highlight) colors.accent else colors.primaryText, align.text, end)
                                    } else {
                                        // Web `.lp-comparison-tone`: the value as a chip-coloured badge. Its
                                        // words name the state, so colour is never the only signal. The
                                        // corner is `--radius-pill`; a shape clamps it to half the height.
                                        val toneShape = if (LocalLittlePressAppearance.current == null) RoundedCornerShape(50)
                                            else RoundedCornerShape(appearanceRadius(ThemeRadius.Pill, 0.dp))
                                        Box(Modifier.background(tone.background, toneShape)
                                            .border(1.dp, tone.border, toneShape).padding(horizontal = 7.dp, vertical = 1.dp)) {
                                            TableText(value, weight, tone.foreground, align.text, end)
                                        }
                                    }
                                    cellText(cell, "previous")?.let {
                                        TableText(it, FontWeight.Normal, colors.secondaryText, align.text, end, sizeSp = 11)
                                    }
                                }
                            }
                        }
                    }
                }
                val label: @Composable (Int) -> Unit = { rowIndex ->
                    Box(Modifier.width(labelWidth).fillMaxHeight().padding(horizontal = 6.dp, vertical = 7.dp), contentAlignment = Alignment.CenterStart) {
                        TableText(rows[rowIndex].text("label") ?: rows[rowIndex].text("title") ?: "", FontWeight.Bold, colors.primaryText, TextAlign.Start, false)
                    }
                }
                // Each side of a row carries an invisible copy of the other side, so both take the
                // taller of the two heights without a second layout pass and the rows stay level.
                val hairline = Modifier.drawBehind {
                    drawLine(colors.border, Offset(0f, size.height - 0.5.dp.toPx()), Offset(size.width, size.height - 0.5.dp.toPx()), 1.dp.toPx())
                }
                val hidden = Modifier.alpha(0f).clearAndSetSemantics {}
                Column {
                    Row {
                        // Pinned label column. TalkBack reads each row's label with its values instead.
                        Column(Modifier.width(labelWidth).clearAndSetSemantics {}) {
                            if (columns.isNotEmpty()) Box(Modifier.width(labelWidth).height(IntrinsicSize.Min).clipToBounds().then(hairline)) {
                                Box(hidden.requiredWidth(valuesWidth)) { header() }
                            }
                            rows.indices.forEach { rowIndex ->
                                Box(Modifier.width(labelWidth).height(IntrinsicSize.Min).clipToBounds().then(hairline)) {
                                    Box(hidden.requiredWidth(valuesWidth)) { values(rowIndex) }
                                    label(rowIndex)
                                }
                            }
                        }
                        Column(Modifier.weight(1f).then(if (scrolls) Modifier.horizontalScroll(scroll) else Modifier)) {
                            if (columns.isNotEmpty()) Box(Modifier.width(valuesWidth).height(IntrinsicSize.Min).then(hairline).clearAndSetSemantics {}) { header() }
                            rows.indices.forEach { rowIndex ->
                                val description = comparisonRowDescription(rows[rowIndex].text("label") ?: rows[rowIndex].text("title") ?: "", spokenNames, cellRows[rowIndex])
                                Box(Modifier.width(valuesWidth).height(IntrinsicSize.Min).then(hairline).clearAndSetSemantics { contentDescription = description }) {
                                    Box(hidden.requiredWidth(labelWidth).fillMaxHeight()) { label(rowIndex) }
                                    values(rowIndex)
                                }
                            }
                        }
                    }
                    if (scrolls) {
                        // Web's drawn scrollbar: a 6dp surface-2 track under the value columns with an
                        // ink-2 thumb, visible before anything has scrolled.
                        val thumb = viewport * (if (valuesWidth > 0.dp) (viewport / valuesWidth).coerceAtMost(1f) else 1f)
                        Box(Modifier.padding(start = labelWidth, top = 6.dp).width(viewport).height(6.dp)
                            .background(colors.mutedSurface, RoundedCornerShape(3.dp)).clearAndSetSemantics {}) {
                            Box(Modifier.offset {
                                val fraction = if (scroll.maxValue in 1 until Int.MAX_VALUE) scroll.value.toFloat() / scroll.maxValue else 0f
                                IntOffset(((viewport - thumb).toPx() * fraction).roundToInt(), 0)
                            }.width(thumb).fillMaxHeight().background(colors.secondaryText, RoundedCornerShape(3.dp)))
                        }
                    }
                }
            }
            Caption(node.props)
        }
    }
}
