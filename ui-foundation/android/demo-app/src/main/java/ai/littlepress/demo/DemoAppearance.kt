package ai.littlepress.demo

import ai.littlepress.sdk.aegis.AegisAppearance
import ai.littlepress.sdk.aegis.AegisEnvironment
import ai.littlepress.sdk.compose.LittlePressAppearance
import ai.littlepress.sdk.compose.LocalLittlePressAppearance
import ai.littlepress.sdk.compose.appearance.Appearance
import ai.littlepress.sdk.compose.appearance.ColorMode
import ai.littlepress.sdk.compose.appearance.ResolvedAppearance
import ai.littlepress.sdk.compose.appearance.SystemAppearance
import ai.littlepress.sdk.compose.appearance.TextScaleCurve
import ai.littlepress.sdk.compose.appearance.Theme
import ai.littlepress.sdk.compose.appearance.ThemePresets
import ai.littlepress.sdk.compose.appearance.aegisAppearanceJson
import ai.littlepress.sdk.compose.appearance.resolveAppearance
import android.content.Context
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.sp
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject

/** Theme presets offered in the settings: every preset the SDK ships, so a renamed one cannot go missing. */
internal val CONTENT_THEME_IDS: List<String> = ThemePresets.all.keys.toList()

/** Text sizes offered in the settings, multiplied with the system font size. */
internal val TEXT_SCALES = listOf(1f, 1.3f, 1.6f, 2f)

/**
 * What answers, programs and examples draw with when no theme is chosen: the app's own black, white
 * and grey ([shellColorScheme]) with a red accent, on the `neutral` preset's sizes and shapes. The
 * red is the brand's `#E31C2D` moved just far enough to reach 4.5:1 on `surfaceVariant`: the SDK
 * replaces a theme that misses it with `neutral`. It is a real [Theme], so the SDK's [LittlePressAppearance] and a program's
 * `environment.appearance` come from it the way they come from a preset.
 *
 * `outline` is the hairline around a card. A program also draws the edge of its controls with it,
 * so [programLook] gives programs [CONTROL_EDGE_LIGHT] or [CONTROL_EDGE_DARK] instead, which meets 3:1.
 */
internal val DefaultContentTheme: Theme = run {
    val light = mapOf(
        "background" to "#FFFFFF", "surface" to "#FFFFFF", "surfaceVariant" to "#F3F3F4",
        "text" to "#151515", "textVariant" to "#5F6064", "accent" to "#D91B2B", "onAccent" to "#FFFFFF",
        "outline" to "#E4E4E6", "positive" to "#1B7A43", "warning" to "#8A5300", "danger" to "#B3261E",
        "info" to "#1F5FAE", "series1" to "#D91B2B", "series2" to "#2A78D6", "series3" to "#B36B00",
        "series4" to "#7A4E9E", "accentContainer" to "#FCE8EA",
    )
    val dark = mapOf(
        "background" to "#111112", "surface" to "#111112", "surfaceVariant" to "#1D1D1F",
        "text" to "#F3F3F4", "textVariant" to "#A3A4A9", "accent" to "#E65158", "onAccent" to "#140203",
        "outline" to "#2E2E31", "positive" to "#6FD39A", "warning" to "#F0B45A", "danger" to "#FF9A92",
        "info" to "#8FB8F0", "series1" to "#E65158", "series2" to "#3987E5", "series3" to "#C98500",
        "series4" to "#A67BD0", "accentContainer" to "#3A1619",
    )
    val base = ThemePresets.neutral.json
    fun mode(name: String, colours: Map<String, String>): JsonObject =
        JsonObject(base.getValue(name).jsonObject + ("color" to JsonObject(colours.mapValues { JsonPrimitive(it.value) })))
    Theme.fromJson(
        JsonObject(base + mapOf("id" to JsonPrimitive("demo-default"), "light" to mode("light", light), "dark" to mode("dark", dark))).toString(),
    )
}

/** The edge of a program's controls and cards with [DefaultContentTheme], in light and dark mode. */
private const val CONTROL_EDGE_LIGHT = "#85868B"
private const val CONTROL_EDGE_DARK = "#74757B"

/** The theme the settings ask for: a preset, or [DefaultContentTheme] when none is chosen. */
internal fun contentTheme(themeId: String?): Theme = themeId?.let { ThemePresets.all[it] } ?: DefaultContentTheme

/**
 * The theme and colour mode the settings ask for with the system's own settings ([system]: bold
 * text, contrast, reduced motion), resolved by the SDK. It is what the [LittlePressAppearance] in
 * [DemoTheme] resolves, so tests can build the same result. Text size is left at 1 here: the app
 * applies it with [ScaledText] and a program gets it in [programLook].
 */
internal fun resolvedContentAppearance(themeId: String?, dark: Boolean, system: SystemAppearance = SystemAppearance()): ResolvedAppearance =
    resolveAppearance(
        Appearance(theme = contentTheme(themeId), colorMode = if (dark) ColorMode.Dark else ColorMode.Light),
        system,
    ).resolved

/** What a program draws with: its `environment.appearance`, whether motion is off, and the colour mode. */
internal class ProgramLook(val appearance: AegisAppearance, val reducedMotion: Boolean, val dark: Boolean) {
    fun environment(locale: String) = AegisEnvironment(
        theme = if (dark) "dark" else "light", locale = locale, reducedMotion = reducedMotion, appearance = appearance,
    )
}

/**
 * [resolved] at the in-app [textScale] as a program draws it: the theme's colours, sizes and shapes,
 * bold text and contrast through the SDK's own mapping. [cssPx] turns a font size in sp into the
 * program's CSS px (`AegisAppearance.spToCssPx` with the screen's metrics). The SDK resolves a text
 * size as the Host's multiplier times the system's, which is 1 on Android (`sp` already has the
 * system's), so [textScale] is the resolved text size as it is.
 */
internal fun programLook(resolved: ResolvedAppearance, textScale: Float, cssPx: (Double) -> Double): ProgramLook {
    val appearance = AegisAppearance.fromJson(resolved.copy(textScale = textScale.toDouble()).aegisAppearanceJson(cssPx))
    if (resolved.themeId != DefaultContentTheme.id) return ProgramLook(appearance, resolved.reducedMotion, resolved.dark)
    val edge = if (resolved.dark) CONTROL_EDGE_DARK else CONTROL_EDGE_LIGHT
    return ProgramLook(
        appearance.copy(colors = appearance.colors.copy(border = edge, track = edge)), resolved.reducedMotion, resolved.dark,
    )
}

/**
 * The app's own colours: black, white and grey in every theme, so the only colour on a screen is
 * what was generated or packaged. `primary` (buttons) is the ink itself, `surfaceVariant` the fill
 * of fields and rows, `primaryContainer` the fill of a chosen or spoken thing, `outlineVariant` a
 * hairline and `outline` the edge of a control (3:1). [highContrast] darkens secondary text and
 * both lines. `DemoAppearanceTest` holds the contrasts.
 */
internal fun shellColorScheme(dark: Boolean, highContrast: Boolean = false): ColorScheme {
    fun pick(light: Long, darkColour: Long) = Color(if (dark) darkColour else light)
    val page = pick(0xFFFFFFFF, 0xFF111112)
    val ink = pick(0xFF151515, 0xFFF3F3F4)
    val quiet = if (highContrast) pick(0xFF3A3B3E, 0xFFDADBDF) else pick(0xFF626367, 0xFFA3A4A9)
    val fill = pick(0xFFF3F3F4, 0xFF1D1D1F)
    val strongFill = pick(0xFFE9E9EB, 0xFF2A2A2D)
    val edge = if (highContrast) pick(0xFF5A5B60, 0xFFA3A4A9) else pick(0xFF85868B, 0xFF74757B)
    val line = if (highContrast) edge else pick(0xFFE4E4E6, 0xFF2E2E31)
    val raised = pick(0xFFFFFFFF, 0xFF1B1B1D)
    val base = if (dark) darkColorScheme() else lightColorScheme()
    return base.copy(
        primary = ink, onPrimary = page, primaryContainer = strongFill, onPrimaryContainer = ink, inversePrimary = page,
        secondary = quiet, onSecondary = page, secondaryContainer = strongFill, onSecondaryContainer = ink,
        tertiary = pick(0xFFD91B2B, 0xFFE65158), onTertiary = pick(0xFFFFFFFF, 0xFF140203),
        tertiaryContainer = strongFill, onTertiaryContainer = ink,
        background = page, onBackground = ink, surface = page, onSurface = ink,
        surfaceVariant = fill, onSurfaceVariant = quiet, surfaceTint = page,
        surfaceBright = raised, surfaceDim = fill, surfaceContainerLowest = page, surfaceContainerLow = raised,
        surfaceContainer = raised, surfaceContainerHigh = raised, surfaceContainerHighest = fill,
        inverseSurface = ink, inverseOnSurface = page,
        outline = edge, outlineVariant = line,
        error = pick(0xFFB81A27, 0xFFFF9A92), onError = page,
        errorContainer = pick(0xFFFBE9EA, 0xFF3A1619), onErrorContainer = pick(0xFF8E1420, 0xFFFFC4BF),
    )
}

private val CSS_HEX_COLOUR = Regex("^#([0-9A-Fa-f]{6})([0-9A-Fa-f]{2})?$")

/**
 * `#RRGGBB` or `#RRGGBBAA`, as themes and the program write colours; `null` for anything else
 * (`#FFF`, `rgba(...)`, a name), so a colour the SDK did not catch cannot stop the screen drawing.
 */
internal fun cssColour(value: String): Color? {
    val match = CSS_HEX_COLOUR.matchEntire(value) ?: return null
    val rgb = match.groupValues[1].toLong(16)
    val alpha = match.groupValues[2].ifEmpty { "FF" }.toLong(16)
    return Color((alpha shl 24) or rgb)
}

/**
 * The text size in effect, which a new window (a menu, a sheet) applies again with
 * [WindowTextScale]: a window starts from the system's density, not the app's.
 */
internal val LocalTextScale = staticCompositionLocalOf { 1f }

/** What a program shown here draws with, or null outside [DemoTheme]. */
internal val LocalProgramLook = staticCompositionLocalOf<ProgramLook?> { null }

/** How the app looks: light or dark, the theme of what it shows, and the text size. */
internal data class DemoLook(val mode: ThemeMode = ThemeMode.SYSTEM, val themeId: String? = null, val textScale: Float = 1f)

/** Keeps the look and the developer switches in this app's private preferences. */
internal class DemoPreferences(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("demo_look", Context.MODE_PRIVATE)

    var look: DemoLook
        get() = DemoLook(
            mode = ThemeMode.entries.firstOrNull { it.name == prefs.getString("mode", null) } ?: ThemeMode.SYSTEM,
            themeId = prefs.getString("theme", null)?.takeIf { it in CONTENT_THEME_IDS },
            textScale = prefs.getFloat("text", 1f).takeIf { it in TEXT_SCALES } ?: 1f,
        )
        set(value) = prefs.edit().putString("mode", value.mode.name).putString("theme", value.themeId).putFloat("text", value.textScale).apply()

    /** Whether an answer shows its revision, length and state under it. */
    var showDetails: Boolean
        get() = prefs.getBoolean("details", false)
        set(value) = prefs.edit().putBoolean("details", value).apply()
}

/**
 * The whole app in the chosen [look]: the app's own parts in [shellColorScheme], and answers,
 * programs and examples in the chosen theme through the SDK's [LittlePressAppearance]. The text size
 * grows every `sp` along the same curve as a program's text. The provider resolves the theme with
 * the system's bold text, contrast and reduced motion once; [LocalProgramLook] hands that result to
 * the programs, so they draw with the same settings as the screen around them.
 *
 * The same providers wrap [content] whatever is chosen, so picking a theme or a size redraws the
 * screen in place instead of rebuilding it (scroll positions, typed text and open sheets stay).
 */
@Composable
internal fun DemoTheme(look: DemoLook, dark: Boolean, content: @Composable () -> Unit) {
    // Text size goes through ScaledText, so the provider only sets the theme and colour mode.
    LittlePressAppearance(
        theme = contentTheme(look.themeId),
        colorMode = if (dark) ColorMode.Dark else ColorMode.Light,
    ) {
        val resolved = checkNotNull(LocalLittlePressAppearance.current) { "LittlePressAppearance provides the resolved appearance" }
        val context = LocalContext.current
        val configuration = LocalConfiguration.current
        val programs = remember(resolved, look.textScale, configuration.fontScale, configuration.densityDpi) {
            programLook(resolved, look.textScale) { sp -> AegisAppearance.spToCssPx(context.resources.displayMetrics, sp.toFloat()).toDouble() }
        }
        MaterialTheme(colorScheme = remember(dark, resolved.highContrast) { shellColorScheme(dark, resolved.highContrast) }) {
            CompositionLocalProvider(LocalTextScale provides look.textScale, LocalProgramLook provides programs) {
                ScaledText(look.textScale, content)
            }
        }
    }
}

/** Inside a menu or sheet, which is its own window with the system's density: the app's text size again. */
@Composable
internal fun WindowTextScale(content: @Composable () -> Unit) = ScaledText(LocalTextScale.current, content)

/**
 * Every `sp` inside at the size [textScale] gives it on the SDK's text scale curve
 * ([TextScaleCurve], the one the program's text sizes go through), so a title on the screen and a
 * title in the program grow alike. A sheet or dialog is its own window with the system's density
 * again, so the screen's scale is applied once more inside it, not twice.
 *
 * [content] is always placed under the same provider, so moving to or from 1x keeps everything it
 * remembers (open sheets, scroll positions, typed text). At 1x the provided density is the one
 * around it, unchanged.
 */
@Composable
internal fun ScaledText(textScale: Float, content: @Composable () -> Unit) {
    val base = LocalDensity.current
    val density = remember(base, textScale) { textScaledDensity(base, textScale) }
    CompositionLocalProvider(LocalDensity provides density, content = content)
}

/** [base] itself at 1x, so the system's own font curve is used untouched; otherwise [CurvedTextDensity]. */
internal fun textScaledDensity(base: Density, textScale: Float): Density =
    if (textScale == 1f) base else CurvedTextDensity(base, textScale)

/**
 * [base] with every `sp` size first moved along [TextScaleCurve] for [textScale] (body text grows
 * the most, large titles less), exactly as `aegisAppearanceJson` sizes the program's text, then
 * converted by [base], so Android 14's non-linear font scaling stays as the system set it.
 */
internal class CurvedTextDensity(val base: Density, private val textScale: Float) : Density {
    override val density: Float get() = base.density

    /** Nominal only: every size goes through [toDp] below, never through this factor. */
    override val fontScale: Float get() = base.fontScale * textScale

    override fun TextUnit.toDp(): Dp {
        if (!isSp) return base.run { this@toDp.toDp() }
        val scaled = curve(value).sp
        return base.run { scaled.toDp() }
    }

    override fun Dp.toSp(): TextUnit {
        val target = base.run { this@toSp.toSp() }.value
        if (textScale <= 1f) return (target / textScale).sp
        // The curve only grows a size at scales above 1, so the size before it lies between 0 and target.
        var low = minOf(0f, target)
        var high = maxOf(0f, target)
        repeat(40) {
            val middle = (low + high) / 2
            if (curve(middle) < target) low = middle else high = middle
        }
        return ((low + high) / 2).sp
    }

    private fun curve(size: Float): Float = TextScaleCurve.scale(size.toDouble(), textScale.toDouble()).toFloat()
}
