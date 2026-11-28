package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.compose.LittlePressColors
import androidx.compose.ui.graphics.Color
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlin.math.floor

/**
 * `lp.image` frame ratios, width over height, as Web's `CoreMedia` draws them:
 * wide 16:9, feature 3:2, square 1:1, portrait 4:5. A missing ratio falls back to
 * `feature`, Web's default.
 */
internal fun staticImageAspectRatio(ratio: String?): Float = when (ratio) {
    "wide" -> 16f / 9f
    "square" -> 1f
    "portrait" -> 4f / 5f
    else -> 3f / 2f
}

/** The visible and spoken name of `lp.progress`; Web and SwiftUI use the same fallback. */
internal fun staticProgressLabel(label: String?): String = label ?: "Progress"

/**
 * Whole percent drawn beside `lp.progress`, as Web's `progressPercent`: the value is clamped
 * to 0..total (a total below 1 counts as 1) and rounded down, so an unfinished task never
 * reads 100%. Multiplying before dividing keeps 29 of 100 at 29; the epsilon absorbs the
 * same floating-point error for fractional values.
 */
internal fun staticProgressPercent(value: Double, total: Double): Int {
    val maximum = total.coerceAtLeast(1.0)
    return floor(value.coerceIn(0.0, maximum) * 100.0 / maximum + 1e-9).toInt()
}

/** The tones the base catalog gives `lp.chip`. */
private val chipTones = setOf("default", "accent", "info", "positive", "warning", "danger")

/**
 * The tone an `lp.chip` draws. A bound tone resolves to whatever the data holds, so a value
 * outside the catalog's six (another word, `success`, the old `neutral`, a different case, a
 * number, or null for a missing field) draws `default` rather than failing, as on Web and SwiftUI.
 */
internal fun staticChipTone(tone: JsonElement?): String =
    (tone as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it in chipTones } ?: "default"

/**
 * The icon before an `lp.chip` label. The author's `leadingIcon` always wins; otherwise the
 * drawn tone brings its own, so a refreshed tone changes the icon along with the colour.
 */
internal fun staticChipIcon(tone: String, leadingIcon: String?): String? = leadingIcon ?: when (tone) {
    "info" -> "info"
    "positive" -> "circle-check"
    "warning" -> "triangle-alert"
    "danger" -> "circle-x"
    else -> null
}

/** The tones the base catalog gives `lp.icon`: the chip's six plus `muted`. */
private val iconTones = setOf("default", "muted", "accent", "info", "positive", "warning", "danger")

/** The tone an `lp.icon` draws: one of the catalog's seven values, else `default`. */
internal fun staticIconTone(tone: JsonElement?): String =
    (tone as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it in iconTones } ?: "default"

/**
 * Web `--tone-*-text`: the colour of words and icons drawn straight on the surface in `info`,
 * `positive`, `warning` or `danger` (icons, the danger button, field errors, the required mark).
 * A dark theme gets light tints, each at least 8.6:1 on its background and muted surface; a chip
 * (or an extension's status pill) is a light pill in every mode and keeps its own colours. SwiftUI's
 * `staticToneTextHex` holds the same table.
 */
internal fun staticToneTextColor(tone: String, dark: Boolean): Color = Color(when (tone) {
    "info" -> if (dark) 0xFFA8C7FA else 0xFF174A91
    "positive" -> if (dark) 0xFF8FD6B0 else 0xFF175B37
    "warning" -> if (dark) 0xFFF6BD72 else 0xFF754006
    else -> if (dark) 0xFFFFB4AB else 0xFF8F1B13 // danger
})

/** A surface tinted by a status, as Web's `--tone-*-surface` and `--tone-*-edge` draw it. */
internal data class StaticToneSurface(val background: Color, val border: Color)

/** The statuses a card or a stack can be tinted with. */
internal val staticToneSurfaceTones = setOf("info", "positive", "warning", "danger")

/** How much of the status colour a tinted surface holds, and how opaque its border is. */
internal const val TONE_SURFACE_MIX = 0.10f
internal const val TONE_EDGE_ALPHA = 0.40f

/** A status colour without a Host appearance: the neutral theme's, which only lightens `info` in dark mode. */
internal fun staticToneBase(tone: String, dark: Boolean): Color = Color(when (tone) {
    "info" -> if (dark) 0xFF6F9BE8 else 0xFF3B6FD4
    "positive" -> 0xFF2E7D4F
    "warning" -> 0xFFB45309
    else -> 0xFFD92D20 // danger
})

/**
 * The status colour [base] mixed into the opaque [surface] in sRGB ([TONE_SURFACE_MIX] of it), and a
 * border of [base] at [TONE_EDGE_ALPHA]: light on a light theme, dark on a dark one, so the surface's
 * own text stays readable. The shared cases are `ui-foundation/surface/contracts/fixtures/renderer/tone-surfaces.json`.
 */
internal fun staticToneSurface(base: Color, surface: Color): StaticToneSurface {
    fun mix(a: Float, b: Float) = a * TONE_SURFACE_MIX + b * (1 - TONE_SURFACE_MIX)
    return StaticToneSurface(
        Color(mix(base.red, surface.red), mix(base.green, surface.green), mix(base.blue, surface.blue)),
        base.copy(alpha = TONE_EDGE_ALPHA),
    )
}

/**
 * `lp.icon` tone colour, for a tone from [staticIconTone]. `default` follows the surrounding
 * ink, as Web's `color: inherit` does inside a stack; `muted` is the muted text colour; the
 * rest use their [staticToneTextColor].
 */
internal fun staticIconToneColor(tone: String?, colors: LittlePressColors, dark: Boolean): Color = when (tone) {
    "muted" -> colors.secondaryText
    "accent" -> colors.accent
    "info", "positive", "warning", "danger" -> staticToneTextColor(tone, dark)
    else -> colors.primaryText
}

/** Signs written against the number they follow: no space goes between a value and a unit starting with one. */
private val attachedUnitSigns = setOf('%', '‰', '°', '×', '′', '″')

/**
 * What goes between an `lp.stat` value and its unit: one normal space ("148 USD", "240 g"), or nothing when
 * the unit starts with a sign written against the number ("45%", "30°C", "2×"). Web and SwiftUI follow the same rule.
 */
internal fun staticStatUnitSeparator(unit: String): String = if (unit.firstOrNull() in attachedUnitSigns) "" else " "
