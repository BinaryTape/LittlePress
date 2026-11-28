package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.compose.LocalLittlePressColors
import ai.littlepress.sdk.compose.appearance.ResolvedAppearance
import ai.littlepress.sdk.compose.appearance.ShadowLayer
import ai.littlepress.sdk.compose.appearanceMinTouch
import ai.littlepress.sdk.compose.appearanceSp
import ai.littlepress.sdk.compose.hexColor
import ai.littlepress.sdk.compose.textZoom
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.dropShadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * The control shapes a theme picks (`controls` in appearance.json), drawn as Web draws them under
 * `data-tabs`, `data-tabs-full` and `data-fields` (semantic-widget-shell.css). Without an appearance,
 * or with neutral's underline tabs and standard fields, the default controls in StaticA2uiSurface draw.
 */

/** A theme's CSS-style shadow layers, drawn behind [shape]. */
internal fun Modifier.themeShadow(layers: List<ShadowLayer>, shape: Shape): Modifier =
    layers.fold(this) { modifier, layer ->
        modifier.dropShadow(shape, Shadow(radius = layer.blur.dp, color = hexColor(layer.color), spread = layer.spread.dp,
            offset = DpOffset(layer.x.dp, layer.y.dp)))
    }

/** A control colour of the resolved appearance (`controlColor` is always complete there). */
internal fun ResolvedAppearance.control(name: String): Color = hexColor(controlColor.getValue(name))

/** One tab's touch target and its semantics, shared by every tab shape. */
@Composable
internal fun Modifier.tabTarget(label: String, selected: Boolean, interactive: Boolean, onSelect: () -> Unit): Modifier =
    then(if (interactive) Modifier.selectable(selected = selected, role = Role.Tab, onClick = onSelect)
    else Modifier.clearAndSetSemantics {
        contentDescription = label
        stateDescription = if (selected) "Selected, read only preview" else "Read only preview"
    })

/** Web's tab label: 14px times the text zoom, line height 20px times the zoom. */
@Composable
private fun TabLabel(label: String, color: Color, weight: Int) {
    val size = appearanceSp(14)
    Text(label, color = color, fontSize = size, fontWeight = FontWeight(weight), lineHeight = (size.value * 20f / 14f).sp,
        textAlign = TextAlign.Center, maxLines = 1)
}

/**
 * Segmented tabs: a track in `tabSurface` with one raised segment in `tabActiveSurface` and the
 * `controlTab` shadow. The track is the touch height (48dp, or the Host's larger minimum); with
 * `tabsFullWidth` the segments share the full width.
 */
@Composable
internal fun SegmentedTabRow(
    appearance: ResolvedAppearance,
    labels: List<String>,
    selectedIndex: Int,
    interactive: Boolean,
    onSelect: (Int) -> Unit,
) {
    val controls = appearance.controls
    val full = controls.tabsFullWidth
    val pad = controls.tabTrackPadding.dp
    val track = RoundedCornerShape(controls.tabRadius.dp)
    val segment = RoundedCornerShape(controls.tabSegmentRadius.dp)
    val height = appearanceMinTouch()
    Row(
        Modifier.then(if (full) Modifier.fillMaxWidth() else Modifier.horizontalScroll(rememberScrollState()))
            .background(appearance.control("tabSurface"), track)
            .padding(pad)
            .then(if (interactive) Modifier.selectableGroup() else Modifier),
        horizontalArrangement = Arrangement.spacedBy(controls.tabGap.dp),
    ) {
        labels.forEachIndexed { index, label ->
            val selected = index == selectedIndex
            Box(
                Modifier.then(if (full) Modifier.weight(1f) else Modifier)
                    .heightIn(min = height - pad * 2)
                    .then(if (selected) Modifier.themeShadow(appearance.shadowControlTab, segment).background(appearance.control("tabActiveSurface"), segment) else Modifier)
                    .tabTarget(label, selected, interactive) { onSelect(index) }
                    .padding(horizontal = controls.tabPaddingX.dp),
                contentAlignment = Alignment.Center,
            ) {
                TabLabel(label, appearance.control(if (selected) "tabActiveText" else "tabText"), themedTabWeight(appearance, selected))
            }
        }
    }
}

/**
 * Material 3 secondary tabs (underline with `tabsFullWidth`): the tabs share the width, a 1dp outline
 * runs under all of them and the selected one carries a 2dp `tabIndicator` line. The labels are 500
 * whether selected or not ([themedTabWeight]).
 */
@Composable
internal fun FullWidthUnderlineTabRow(
    appearance: ResolvedAppearance,
    labels: List<String>,
    selectedIndex: Int,
    interactive: Boolean,
    onSelect: (Int) -> Unit,
) {
    val outline = LocalLittlePressColors.current.border
    val indicator = appearance.control("tabIndicator")
    Row(
        Modifier.fillMaxWidth()
            .drawBehind { drawRect(outline, topLeft = Offset(0f, size.height - 1.dp.toPx()), size = Size(size.width, 1.dp.toPx())) }
            .then(if (interactive) Modifier.selectableGroup() else Modifier),
    ) {
        labels.forEachIndexed { index, label ->
            val selected = index == selectedIndex
            Box(
                Modifier.weight(1f).height(maxOf(StaticTabMetrics.height, appearanceMinTouch())).widthIn(min = StaticTabMetrics.minWidth)
                    .tabTarget(label, selected, interactive) { onSelect(index) }
                    .drawBehind {
                        if (!selected) return@drawBehind
                        val line = 2.dp.toPx()
                        drawRect(indicator, topLeft = Offset(0f, size.height - line), size = Size(size.width, line))
                    }
                    .padding(horizontal = appearance.controls.tabPaddingX.dp),
                contentAlignment = Alignment.Center,
            ) {
                TabLabel(label, appearance.control(if (selected) "tabActiveText" else "tabText"), themedTabWeight(appearance, selected))
            }
        }
    }
}

/**
 * A themed tab's label weight, as Web draws it: segmented tabs use the theme's `tabWeight`, and
 * `tabActiveWeight` when selected; full-width underline tabs are 500 either way (Web's `font: 500`
 * under `[data-tabs="underline"][data-tabs-full="true"]`). Bold text does not add to either, as on Web.
 */
internal fun themedTabWeight(appearance: ResolvedAppearance, selected: Boolean): Int {
    val controls = appearance.controls
    if (controls.tabs != "segmented") return 500
    return if (selected) controls.tabActiveWeight else controls.tabWeight
}

/** Whether [appearance] asks for a tab shape other than the default underline tabs. */
internal fun ResolvedAppearance?.themedTabs(): Boolean =
    this != null && (controls.tabs == "segmented" || controls.tabsFullWidth)

/** Whether [this] asks for filled fields (Web `data-fields="filled"`). */
internal fun ResolvedAppearance?.filledFields(): Boolean = this != null && controls.fields == "filled"

/** A filled field's height: the theme's control size grown with the text, never under the touch minimum. */
@Composable
internal fun filledControlHeight(appearance: ResolvedAppearance): androidx.compose.ui.unit.Dp =
    maxOf((appearance.size.getValue("control") * textZoom(appearance)).dp, appearanceMinTouch())

/**
 * A filled field's check mark (Web `.lp-check-option input` under `data-fields="filled"`): a box with
 * `markRadius` corners, or a circle for a radio; `controlStroke` around `surface`, and once checked a
 * `controlActive` fill with an `onActive` tick, or a `controlActive` dot inside a 4dp surface ring.
 */
@Composable
internal fun FilledMark(appearance: ResolvedAppearance, checked: Boolean, radio: Boolean, modifier: Modifier = Modifier) {
    val surface = LocalLittlePressColors.current.surface
    val active = appearance.control("active")
    val stroke = appearance.control("stroke")
    val tick = appearance.control("onActive")
    val corner = appearance.controls.markRadius.toFloat()
    androidx.compose.foundation.Canvas(modifier.size(FILLED_MARK)) {
        val radius = if (radio) size.minDimension / 2 else corner.dp.toPx().coerceAtMost(size.minDimension / 2)
        val line = 1.dp.toPx()
        val round = androidx.compose.ui.geometry.CornerRadius(radius)
        drawRoundRect(if (checked) active else surface, cornerRadius = round)
        drawRoundRect(if (checked) active else stroke, cornerRadius = round,
            topLeft = Offset(line / 2, line / 2), size = Size(size.width - line, size.height - line),
            style = androidx.compose.ui.graphics.drawscope.Stroke(line))
        if (!checked) return@Canvas
        if (radio) {
            drawCircle(surface, radius = size.minDimension / 2 - line)
            drawCircle(active, radius = size.minDimension / 2 - line - 4.dp.toPx())
        } else {
            // Web's tick: the right and bottom borders of a small box turned 45°.
            val path = androidx.compose.ui.graphics.Path().apply {
                moveTo(size.width * 0.27f, size.height * 0.52f)
                lineTo(size.width * 0.44f, size.height * 0.68f)
                lineTo(size.width * 0.74f, size.height * 0.34f)
            }
            drawPath(path, tick, style = androidx.compose.ui.graphics.drawscope.Stroke(2.dp.toPx(),
                cap = androidx.compose.ui.graphics.StrokeCap.Square, join = androidx.compose.ui.graphics.StrokeJoin.Miter))
        }
    }
}

private val FILLED_MARK = 18.dp

/** The filled slider's thumb: `thumbWidth` × `thumbHeight` grown with the text, `thumbRadius`, `thumbFill`, the tab shadow. */
@Composable
internal fun FilledSliderThumb(appearance: ResolvedAppearance) {
    val controls = appearance.controls
    val zoom = textZoom(appearance)
    val shape = RoundedCornerShape(controls.thumbRadius.dp)
    Box(Modifier.size((controls.thumbWidth * zoom).dp, (controls.thumbHeight * zoom).dp)
        .themeShadow(appearance.shadowControlTab, shape).background(appearance.control("thumbFill"), shape))
}

/** The filled slider's track: `trackHeight` tall and fully rounded, `controlActive` up to the value, outline after it. */
@Composable
internal fun FilledSliderTrack(appearance: ResolvedAppearance, fraction: Float) {
    val active = appearance.control("active")
    val rest = LocalLittlePressColors.current.border
    val height = appearance.controls.trackHeight.dp
    androidx.compose.foundation.Canvas(Modifier.fillMaxWidth().height(height)) {
        val round = androidx.compose.ui.geometry.CornerRadius(size.height / 2)
        drawRoundRect(rest, cornerRadius = round)
        drawRoundRect(active, cornerRadius = round, size = Size(size.width * fraction.coerceIn(0f, 1f), size.height))
    }
}
