package ai.littlepress.sdk.compose.foundation

import ai.littlepress.sdk.compose.LocalLittlePressAppearance
import ai.littlepress.sdk.compose.TypeRole
import ai.littlepress.sdk.compose.roleWeightFor
import ai.littlepress.sdk.compose.textSizeFor
import ai.littlepress.sdk.compose.appearance.ResolvedAppearance
import ai.littlepress.sdk.compose.appearance.TextScaleCurve

import ai.littlepress.sdk.compose.LocalLittlePressColors
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material3.LocalTextStyle
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp

/**
 * Web draws `.lp-stat strong` with the `--stat` token, which the neutral pack aliases to
 * `--display`: 32px at weight 500, line height 1.15. Compose drew 26sp Bold instead.
 */
private const val STAT_MAX_SIZE = 32f
private const val STAT_MIN_SIZE = 18f
private val statWeight = FontWeight.Medium

/** Parent grids use this width to move a whole value onto a wider row first. */
@Composable
fun statValueMinWidth(value: String): Dp {
    val measured = rememberTextMeasurer().measure(value,
        style = LocalTextStyle.current.copy(fontSize = statFontSizes(LocalLittlePressAppearance.current).first.sp,
            fontWeight = appearanceStatWeight(), letterSpacing = 0.sp),
        softWrap = false, maxLines = 1)
    return with(LocalDensity.current) { (measured.size.width + 1).toDp() }
}

/** Currency and metric values are atomic text, never a wrapped decimal suffix. */
@Composable
fun LpStatValue(value: String, modifier: Modifier = Modifier) {
    val (min, max) = statFontSizes(LocalLittlePressAppearance.current)
    BasicText(value, modifier,
        style = LocalTextStyle.current.copy(color = LocalLittlePressColors.current.primaryText,
            fontSize = max.sp, fontWeight = appearanceStatWeight(), lineHeight = 1.34.em, letterSpacing = 0.sp),
        softWrap = false, maxLines = 1,
        autoSize = TextAutoSize.StepBased(minFontSize = min.sp, maxFontSize = max.sp, stepSize = 0.5.sp))
}

/**
 * A stat's smallest and largest font size in sp. The largest is 32, or with an appearance the theme's
 * display size through the text scale curve; the smallest is 18 grown with the text, but never above
 * the largest, so a theme with a small display size never makes a stat grow (SwiftUI's `min(1, …)`).
 */
internal fun statFontSizes(appearance: ResolvedAppearance?): Pair<Float, Float> {
    if (appearance == null) return STAT_MIN_SIZE to STAT_MAX_SIZE
    val max = TextScaleCurve.scale(appearance.type.getValue("display").size, appearance.textScale).toFloat()
    return minOf(textSizeFor(STAT_MIN_SIZE.toDouble(), appearance).toFloat(), max) to max
}

/** Web `--stat` is the display role: its weight with bold text applied. */
@Composable
private fun appearanceStatWeight(): FontWeight =
    FontWeight(roleWeightFor(TypeRole.Display, statWeight.weight, LocalLittlePressAppearance.current))
