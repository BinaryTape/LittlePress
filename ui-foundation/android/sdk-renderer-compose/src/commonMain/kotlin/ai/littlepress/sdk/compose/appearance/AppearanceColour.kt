package ai.littlepress.sdk.compose.appearance

import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/**
 * Colour maths for the appearance contract, step for step the same as the Web renderer's
 * `src/appearance/colour.ts`, so both reach the same hex values for
 * `ui-foundation/surface/contracts/fixtures/renderer/appearance.json`. Channels are 8-bit sRGB; rounding is
 * half up, as JavaScript's `Math.round` does for these non-negative values.
 */
internal object AppearanceColour {
    private val hex = Regex("^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$")

    fun isHex(value: String?): Boolean = value != null && Regex("^#[0-9a-fA-F]{6}$").matches(value)
    fun isHexAlpha(value: String?): Boolean = value != null && hex.matches(value)

    /** Red, green, blue in 0..255 and alpha in 0..1. */
    fun parse(value: String): DoubleArray {
        val match = hex.matchEntire(value) ?: error("not a colour: $value")
        val n = match.groupValues[1].toInt(16)
        val alpha = match.groupValues[2].takeIf { it.isNotEmpty() }?.let { it.toInt(16) / 255.0 } ?: 1.0
        return doubleArrayOf(((n shr 16) and 255).toDouble(), ((n shr 8) and 255).toDouble(), (n and 255).toDouble(), alpha)
    }

    private fun roundHalfUp(x: Double): Int = floor(x + 0.5).toInt()
    private fun channel(x: Double): String = roundHalfUp(max(0.0, min(255.0, x))).toString(16).padStart(2, '0').uppercase()

    fun toHex(c: DoubleArray): String {
        val rgb = "#${channel(c[0])}${channel(c[1])}${channel(c[2])}"
        return if (c[3] >= 0.9995) rgb else rgb + channel(c[3] * 255)
    }

    /** `amount` of `top` over `base`: CSS `color-mix(in srgb, top amount%, base)`. */
    fun mix(top: String, base: String, amount: Double): String {
        val a = parse(top)
        val b = parse(base)
        return toHex(doubleArrayOf(a[0] * amount + b[0] * (1 - amount), a[1] * amount + b[1] * (1 - amount), a[2] * amount + b[2] * (1 - amount), 1.0))
    }

    /** `top` painted over the opaque `base`, as a browser composites a translucent colour. */
    fun over(top: String, base: String): String {
        val a = parse(top)
        val b = parse(base)
        return toHex(doubleArrayOf(a[0] * a[3] + b[0] * (1 - a[3]), a[1] * a[3] + b[1] * (1 - a[3]), a[2] * a[3] + b[2] * (1 - a[3]), 1.0))
    }

    fun withAlpha(colour: String, alpha: Double): String {
        val c = parse(colour)
        return toHex(doubleArrayOf(c[0], c[1], c[2], alpha))
    }

    private fun luminance(colour: String): Double {
        val c = parse(colour)
        val linear = (0..2).map { i ->
            val x = c[i] / 255
            if (x <= 0.03928) x / 12.92 else ((x + 0.055) / 1.055).pow(2.4)
        }
        return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
    }

    fun contrastRatio(a: String, b: String): Double {
        val x = luminance(a)
        val y = luminance(b)
        return (max(x, y) + 0.05) / (min(x, y) + 0.05)
    }

    private fun toHsl(colour: String): DoubleArray {
        val c = parse(colour)
        val r = c[0] / 255
        val g = c[1] / 255
        val b = c[2] / 255
        val mx = max(r, max(g, b))
        val mn = min(r, min(g, b))
        val l = (mx + mn) / 2
        if (mx == mn) return doubleArrayOf(0.0, 0.0, l)
        val d = mx - mn
        val s = if (l > 0.5) d / (2 - mx - mn) else d / (mx + mn)
        val h = when (mx) {
            r -> (g - b) / d + (if (g < b) 6 else 0)
            g -> (b - r) / d + 2
            else -> (r - g) / d + 4
        }
        return doubleArrayOf(h / 6, s, l)
    }

    private fun fromHsl(h: Double, s: Double, l: Double): String {
        if (s == 0.0) return toHex(doubleArrayOf(l * 255, l * 255, l * 255, 1.0))
        val q = if (l < 0.5) l * (1 + s) else l + s - l * s
        val p = 2 * l - q
        fun hue(t: Double): Double {
            val u = if (t < 0) t + 1 else if (t > 1) t - 1 else t
            return when {
                u < 1.0 / 6 -> p + (q - p) * 6 * u
                u < 1.0 / 2 -> q
                u < 2.0 / 3 -> p + (q - p) * (2.0 / 3 - u) * 6
                else -> p
            }
        }
        return toHex(doubleArrayOf(hue(h + 1.0 / 3) * 255, hue(h) * 255, hue(h - 1.0 / 3) * 255, 1.0))
    }

    /** Darken (-1) or lighten (+1) in HSL lightness steps of 0.01 until `minimum` against every colour in `against`. */
    fun adjustForContrast(colour: String, against: List<String>, minimum: Double, direction: Int): String {
        val (h, s, l) = toHsl(colour).let { Triple(it[0], it[1], it[2]) }
        var candidate = colour
        for (step in 0..100) {
            val lightness = max(0.0, min(1.0, l + direction * step * 0.01))
            candidate = if (step == 0) colour else fromHsl(h, s, lightness)
            if (against.all { contrastRatio(candidate, it) >= minimum }) return candidate
            if (lightness == 0.0 || lightness == 1.0) break
        }
        return candidate
    }

    /** Round to two decimals, half up. */
    fun round2(x: Double): Double = floor(x * 100 + 0.5) / 100
}
