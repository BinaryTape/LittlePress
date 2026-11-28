package ai.littlepress.sdk.compose

import ai.littlepress.sdk.export.SurfaceTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import kotlinx.serialization.json.JsonPrimitive

@Immutable
data class LittlePressColors(
    val background: Color,
    val surface: Color,
    val mutedSurface: Color,
    val primaryText: Color,
    val secondaryText: Color,
    val accent: Color,
    val border: Color,
    val actionBackground: Color,
    val actionText: Color,
)

val LocalLittlePressColors = staticCompositionLocalOf {
    LittlePressColors(
        background = Color(0xFFFFFFFF),
        surface = Color(0xFFFFFFFF),
        mutedSurface = Color(0xFFF7F7F7),
        primaryText = Color(0xFF222222),
        secondaryText = Color(0xFF717171),
        accent = Color(0xFFE31C2D),
        border = Color(0xFFE6E6E6),
        actionBackground = Color(0xFFE31C2D),
        actionText = Color(0xFFFFFFFF),
    )
}

/**
 * Whether the theme in effect is dark (`SurfaceTheme.mode == "dark"`). The tone colour of words
 * and icons drawn straight on the surface follows it; see `staticToneTextColor`.
 */
internal val LocalLittlePressDarkTheme = staticCompositionLocalOf { false }

@Composable
fun LittlePressTheme(
    theme: SurfaceTheme,
    content: @Composable () -> Unit,
) {
    val colors = LittlePressColors(
        background = theme.colorToken("color.background", Color(0xFFFFFFFF)),
        surface = theme.colorToken("color.surface", Color(0xFFFFFFFF)),
        mutedSurface = theme.colorToken(
            name = "color.mutedSurface",
            fallbackName = "color.surface.muted",
            fallback = Color(0xFFF7F7F7),
        ),
        primaryText = theme.colorToken("color.text.primary", Color(0xFF222222)),
        secondaryText = theme.colorToken("color.text.secondary", Color(0xFF717171)),
        accent = theme.colorToken("color.accent", Color(0xFFE31C2D)),
        border = theme.colorToken("color.border", Color(0xFFE6E6E6)),
        actionBackground = theme.colorToken("color.action.background", theme.colorToken("color.accent", Color(0xFFE31C2D))),
        actionText = theme.colorToken("color.action.text", Color(0xFFFFFFFF)),
    )
    androidx.compose.runtime.CompositionLocalProvider(
        LocalLittlePressColors provides colors,
        LocalLittlePressDarkTheme provides (theme.mode == "dark"),
    ) {
        content()
    }
}

private fun SurfaceTheme.colorToken(
    name: String,
    fallback: Color,
    fallbackName: String? = null,
): Color {
    val raw = (tokens[name] as? JsonPrimitive)?.content
        ?: fallbackName?.let { tokens[it] as? JsonPrimitive }?.content
        ?: return fallback
    return parseHexColor(raw) ?: fallback
}

private fun parseHexColor(raw: String): Color? {
    val clean = raw.removePrefix("#")
    val argb = when (clean.length) {
        6 -> "FF$clean"
        8 -> clean
        else -> return null
    }
    return argb.toLongOrNull(16)?.let { Color(it) }
}
