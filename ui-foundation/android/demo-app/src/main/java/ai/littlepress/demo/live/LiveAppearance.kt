package ai.littlepress.demo.live

import ai.littlepress.sdk.aegis.AegisAppearance
import ai.littlepress.sdk.compose.LittlePressAppearance
import ai.littlepress.sdk.compose.LocalLittlePressAppearance
import ai.littlepress.sdk.compose.appearance.Appearance
import ai.littlepress.sdk.compose.appearance.ColorMode
import ai.littlepress.sdk.compose.appearance.ResolvedAppearance
import ai.littlepress.sdk.compose.appearance.TextScaleCurve
import ai.littlepress.sdk.compose.appearance.SystemAppearance
import ai.littlepress.sdk.compose.appearance.Theme
import ai.littlepress.sdk.compose.appearance.ThemePresets
import ai.littlepress.sdk.compose.appearance.aegisAppearanceJson
import ai.littlepress.sdk.compose.appearance.resolveAppearance
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.sp
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject

/** Theme presets offered in the settings: every preset the SDK ships, so a renamed one cannot go missing. */
internal val LIVE_THEME_IDS: List<String> = ThemePresets.all.keys.toList()

/** Text sizes offered in the settings, multiplied with the system font size. */
internal val LIVE_TEXT_SCALES = listOf(1f, 1.3f, 1.6f, 2f)

/**
 * The screen's own palette, used when no theme is chosen: warm paper with a forest-green accent in
 * light mode, charcoal with a mint accent in dark mode. It is a real [Theme] (the `neutral` preset's
 * sizes and shapes with these colours), so the screen's Material colours, the SDK's
 * [LittlePressAppearance] and the program's `environment.appearance` all come from this one
 * definition, the same way they come from a preset.
 *
 * `background` and `surface` are the same page colour, so the program (whose background is the
 * surface over the background) sits on the page instead of in a box. `surfaceVariant` is the raised
 * colour of the composer, menus, the settings sheet and the program's cards. `outline` meets 3:1
 * against both, and every text colour, including `positive`, `warning` and `danger`, meets 4.5:1
 * (checked in `LiveAppearanceTest`).
 */
internal val LiveDefaultTheme: Theme = run {
    val light = mapOf(
        "background" to "#F5F1EA", "surface" to "#F5F1EA", "surfaceVariant" to "#FFFDF9",
        "text" to "#1F2420", "textVariant" to "#5F6862", "accent" to "#2E5A45", "onAccent" to "#FFFFFF",
        "outline" to "#8A8174", "positive" to "#2E6B47", "warning" to "#8A5300", "danger" to "#B3261E",
        "info" to "#2F5F9E", "series1" to "#2E5A45", "series2" to "#2F5F9E", "series3" to "#8A5300",
        "series4" to "#7A4E9E", "accentContainer" to "#DDE8D8",
    )
    val dark = mapOf(
        "background" to "#12181A", "surface" to "#12181A", "surfaceVariant" to "#1A2225",
        "text" to "#E5ECE8", "textVariant" to "#A3AFA9", "accent" to "#8FD9B8", "onAccent" to "#0B2A1E",
        "outline" to "#6B7775", "positive" to "#7BDCA4", "warning" to "#F0B45A", "danger" to "#FF9A92",
        "info" to "#8FB8F0", "series1" to "#8FD9B8", "series2" to "#8FB8F0", "series3" to "#F0B45A",
        "series4" to "#C7A3E8", "accentContainer" to "#284A3D",
    )
    val base = ThemePresets.neutral.json
    fun mode(name: String, colours: Map<String, String>): JsonObject =
        JsonObject(base.getValue(name).jsonObject + ("color" to JsonObject(colours.mapValues { JsonPrimitive(it.value) })))
    Theme.fromJson(
        JsonObject(base + mapOf("id" to JsonPrimitive("live-default"), "light" to mode("light", light), "dark" to mode("dark", dark))).toString(),
    )
}

/** The theme the settings ask for: a preset, or [LiveDefaultTheme] when none is chosen. */
internal fun liveTheme(themeId: String?): Theme = themeId?.let { ThemePresets.all[it] } ?: LiveDefaultTheme

/**
 * The theme and colour mode the settings ask for with the system's own settings ([system]: bold
 * text, contrast, reduced motion), resolved by the SDK. It is what the screen's
 * [LittlePressAppearance] in [LiveScreenTheme] resolves, so tests can build the same result.
 * Text size is left at 1 here: the screen applies it with [LiveTextScale] and the program gets it in
 * [liveLook].
 */
internal fun liveResolvedAppearance(themeId: String?, dark: Boolean, system: SystemAppearance = SystemAppearance()): ResolvedAppearance =
    resolveAppearance(
        Appearance(theme = liveTheme(themeId), colorMode = if (dark) ColorMode.Dark else ColorMode.Light),
        system,
    ).resolved

/**
 * Everything the screen and the program draw with, from one resolved appearance: the program's
 * `environment.appearance` ([program]), whether motion is off ([reducedMotion]) and the screen's
 * Material colours ([colorScheme]).
 */
internal class LiveLook(val program: AegisAppearance, val reducedMotion: Boolean, val colorScheme: ColorScheme)

/**
 * [resolved] at the in-app [textScale] as a [LiveLook]. [cssPx] turns a font size in sp into the
 * program's CSS px (`AegisAppearance.spToCssPx` with the screen's metrics). The page is the
 * background the program is given, read from [program][LiveLook.program], so the program and the
 * page around it are one colour.
 */
internal fun liveLook(resolved: ResolvedAppearance, textScale: Float, cssPx: (Double) -> Double): LiveLook {
    val program = liveProgramAppearance(resolved, textScale, cssPx)
    return LiveLook(program, resolved.reducedMotion, liveColorScheme(resolved, program.colors.bg))
}

/**
 * The program's `environment.appearance`: the theme's colours, sizes and shapes, bold text and
 * contrast through the SDK's own mapping. The SDK resolves a text size as the Host's multiplier
 * times the system's, which is 1 on Android (`sp` already has the system's), so [textScale] is the
 * resolved text size as it is.
 *
 * The SDK gives the program a theme's `surfaceVariant` as its switch track. In [LiveDefaultTheme]
 * that is the raised card colour, too faint to show a switch's shape, so with no theme the track is
 * the theme's `outline`, which meets 3:1 against the page.
 */
private fun liveProgramAppearance(resolved: ResolvedAppearance, textScale: Float, cssPx: (Double) -> Double): AegisAppearance {
    val appearance = AegisAppearance.fromJson(resolved.copy(textScale = textScale.toDouble()).aegisAppearanceJson(cssPx))
    return if (resolved.themeId != LiveDefaultTheme.id) appearance else appearance.copy(colors = appearance.colors.copy(track = appearance.colors.border))
}

/**
 * The live screen's Material colours for [resolved], on a page of [pageHex] (the program's
 * background). Every colour is opaque: a theme may give translucent surfaces and text (the
 * `neutral` preset's `surfaceVariant` is `#0000000B`, the `editorial` preset's light `surface` is
 * `#FFFFFFB3`), which would let menus and the settings sheet show the screen through them, so each
 * is painted over the page first.
 *
 * Raised parts (the composer, menus, the settings sheet, the dark voice bar) take the theme's
 * `surfaceVariant`, which the theme check holds to 4.5:1 against its text; buttons and the voice
 * bar in light mode take its `accent` and `onAccent`.
 */
internal fun liveColorScheme(resolved: ResolvedAppearance, pageHex: String): ColorScheme {
    val c = resolved.color
    val base = if (resolved.dark) darkColorScheme() else lightColorScheme()
    val page = cssColour(pageHex)?.compositeOver(base.background) ?: base.background
    // A colour that is missing or not a hex colour falls back to Material's own for that part.
    fun on(role: String, fallback: Color, under: Color = page): Color =
        (c[role]?.let(::cssColour) ?: fallback).compositeOver(under)
    val raised = on("surfaceVariant", base.surfaceContainer)
    val accent = on("accent", base.primary)
    val text = on("text", base.onSurface)
    val textVariant = on("textVariant", base.onSurfaceVariant)
    val outline = on("outline", base.outline)
    val onAccent = on("onAccent", base.onPrimary, accent)
    return base.copy(
        primary = accent,
        onPrimary = onAccent,
        primaryContainer = on("accentContainer", base.primaryContainer),
        onPrimaryContainer = text,
        inversePrimary = accent,
        secondary = textVariant,
        onSecondary = page,
        secondaryContainer = raised,
        onSecondaryContainer = text,
        tertiary = accent,
        onTertiary = onAccent,
        tertiaryContainer = raised,
        onTertiaryContainer = text,
        background = page,
        onBackground = text,
        surface = raised,
        onSurface = text,
        surfaceVariant = raised,
        onSurfaceVariant = textVariant,
        // Tonal elevation tints a surface with this; the surface itself keeps it unchanged.
        surfaceTint = raised,
        surfaceBright = raised,
        surfaceDim = page,
        surfaceContainerLowest = raised,
        surfaceContainerLow = raised,
        surfaceContainer = raised,
        surfaceContainerHigh = raised,
        surfaceContainerHighest = raised,
        outline = outline,
        outlineVariant = outline,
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
 * The text size in effect on the screen, which a new window (a menu, a sheet) applies again with
 * [LiveWindowTextScale]: a window starts from the system's density, not the screen's.
 */
internal val LocalLiveTextScale = staticCompositionLocalOf { 1f }

/**
 * The live screen's own UI in the chosen appearance: the theme ([liveTheme]) recolours it through
 * the SDK's [LittlePressAppearance] and [liveColorScheme], and a text size grows every `sp` on the
 * screen along the same curve as the program's text. The provider resolves the theme with the system's bold text, contrast and reduced
 * motion once; [content] receives that result as a [LiveLook], so the program it shows draws with
 * the same settings as the screen around it.
 *
 * The same providers wrap [content] whatever is chosen, so picking a theme or a size redraws the
 * screen in place instead of rebuilding it (scroll positions, typed text and open sheets stay).
 */
@Composable
internal fun LiveScreenTheme(themeId: String?, textScale: Float, dark: Boolean, content: @Composable (LiveLook) -> Unit) {
    // Text size goes through LiveTextScale, so the provider only sets the theme and colour mode.
    LittlePressAppearance(
        theme = liveTheme(themeId),
        colorMode = if (dark) ColorMode.Dark else ColorMode.Light,
    ) {
        val resolved = checkNotNull(LocalLittlePressAppearance.current) { "LittlePressAppearance provides the resolved appearance" }
        val context = LocalContext.current
        val configuration = LocalConfiguration.current
        val look = remember(resolved, textScale, configuration.fontScale, configuration.densityDpi) {
            liveLook(resolved, textScale) { sp -> AegisAppearance.spToCssPx(context.resources.displayMetrics, sp.toFloat()).toDouble() }
        }
        MaterialTheme(colorScheme = look.colorScheme) {
            CompositionLocalProvider(LocalLiveTextScale provides textScale) {
                LiveTextScale(textScale) { content(look) }
            }
        }
    }
}

/** Inside a menu or sheet, which is its own window with the system's density: the screen's text size again. */
@Composable
internal fun LiveWindowTextScale(content: @Composable () -> Unit) = LiveTextScale(LocalLiveTextScale.current, content)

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
internal fun LiveTextScale(textScale: Float, content: @Composable () -> Unit) {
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

/**
 * Every `sp` inside [factor] times the size around it, after whatever conversion that applies:
 * the top bar's cut ([topBarTextScale]) on top of the screen's text size.
 */
@Composable
internal fun LiveTextShrink(factor: Float, content: @Composable () -> Unit) {
    val base = LocalDensity.current
    val density = remember(base, factor) { if (factor == 1f) base else ScaledTextDensity(base, factor) }
    CompositionLocalProvider(LocalDensity provides density, content = content)
}

/** [base] with its text [factor] times its size, after [base]'s own conversion. */
internal class ScaledTextDensity(private val base: Density, private val factor: Float) : Density {
    override val density: Float get() = base.density
    override val fontScale: Float get() = base.fontScale * factor

    override fun TextUnit.toDp(): Dp {
        val size = this
        return base.run { size.toDp() } * factor
    }

    override fun Dp.toSp(): TextUnit {
        val length = this / factor
        return base.run { length.toSp() }
    }
}

/**
 * The text size the top bar applies on top of the screen's: all of it until the title's line is
 * [maxLineDp] tall, then only what fits, so the title and the scenario chip stay inside the bar's
 * fixed height. [titleLineDp] is the title's line height with the system font size and the screen's
 * text size both applied, [systemLineDp] with the system font size alone. The system's own size is
 * never undone: at most the in-app growth is taken back.
 */
internal fun topBarTextScale(titleLineDp: Float, systemLineDp: Float, maxLineDp: Float): Float {
    val floor = minOf(1f, systemLineDp / titleLineDp)
    return (maxLineDp / titleLineDp).coerceIn(floor, 1f)
}
