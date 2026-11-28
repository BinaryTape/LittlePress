package ai.littlepress.sdk.compose

import ai.littlepress.sdk.compose.appearance.Appearance
import ai.littlepress.sdk.compose.appearance.AppearanceProblem
import ai.littlepress.sdk.compose.appearance.ColorMode
import ai.littlepress.sdk.compose.appearance.Contrast
import ai.littlepress.sdk.compose.appearance.ResolvedAppearance
import ai.littlepress.sdk.compose.appearance.SystemAppearance
import ai.littlepress.sdk.compose.appearance.TextScaleCurve
import ai.littlepress.sdk.compose.appearance.Theme
import ai.littlepress.sdk.compose.appearance.resolveAppearance
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.max
import kotlin.math.min

/**
 * The appearance set by the nearest [LittlePressAppearance], with display settings applied; `null`
 * when the Host set none. Host screens read colours, text styles and sizes from here so they match
 * the cards (docs/architecture/host-appearance.md §6).
 */
val LocalLittlePressAppearance = compositionLocalOf<ResolvedAppearance?> { null }

/** What the Host set, merged through nested [LittlePressAppearance]s ([nestedSettings]). */
internal val LocalAppearanceSettings = compositionLocalOf<Appearance?> { null }

/** The theme the nearest provider actually draws with: the Host's, or the last one that passed when it was refused. */
internal val LocalAcceptedTheme = compositionLocalOf<Theme?> { null }

/** The nearest provider's `onProblems`; an inner provider without its own reports here, as Web does. */
internal val LocalAppearanceProblemHandler = compositionLocalOf<((List<AppearanceProblem>) -> Unit)?> { null }

/** Reads the platform's dark mode, contrast, bold text and reduced motion settings. */
@Composable
internal expect fun rememberSystemAppearance(): SystemAppearance

/**
 * Sets how every LittlePress surface inside it looks. Nest it to change part of a screen; an inner
 * one only needs the settings it changes. Changing any setting redraws in place.
 *
 * A theme that fails the check is not used: the theme in use before stays and [onProblems] receives
 * every reason (the `appearance_rejected` diagnostic). Without [onProblems] the nearest outer
 * provider's receives them, and without any the problems are printed.
 *
 * An inner provider draws with the theme the outer one draws with unless it sets its own, so a theme
 * the outer one refused is not checked or reported again inside it. Each provider reports only the
 * settings it sets itself.
 *
 * Text scale multiplies the system font size, which `sp` already applies; body text grows most and
 * large figures least.
 */
@Composable
fun LittlePressAppearance(
    theme: Theme? = null,
    colorMode: ColorMode? = null,
    textScale: Float? = null,
    contrast: Contrast? = null,
    boldText: Boolean? = null,
    reducedMotion: Boolean? = null,
    minTouchTarget: Float? = null,
    onProblems: ((List<AppearanceProblem>) -> Unit)? = null,
    content: @Composable () -> Unit,
) {
    val own = Appearance(theme, colorMode, textScale, contrast, boldText, reducedMotion, minTouchTarget)
    val settings = nestedSettings(own, LocalAppearanceSettings.current, LocalAcceptedTheme.current)
    val report = onProblems ?: LocalAppearanceProblemHandler.current
    val system = rememberSystemAppearance()
    val lastTheme = remember { arrayOfNulls<Theme>(1) }
    val result = remember(settings, system) { resolveAppearance(settings, system, fallbackTheme = lastTheme[0]) }
    lastTheme[0] = result.theme
    val problems = ownProblems(result.problems, own)
    val reportNow = rememberUpdatedState(report)
    LaunchedEffect(problems) {
        if (problems.isNotEmpty()) reportNow.value?.invoke(problems) ?: println("LittlePress appearance_rejected $problems")
    }
    CompositionLocalProvider(
        LocalAppearanceSettings provides settings,
        LocalAcceptedTheme provides result.theme,
        LocalAppearanceProblemHandler provides report,
    ) {
        ProvideResolvedAppearance(result.resolved, content)
    }
}

/**
 * The settings a provider resolves: its own ([own]) over the outer provider's ([outer]). A theme it
 * does not set is the one the outer provider draws with ([outerTheme]), so a theme the outer one
 * refused is neither checked again nor swapped for the default here (host-appearance.md §6, §7).
 */
internal fun nestedSettings(own: Appearance, outer: Appearance?, outerTheme: Theme?): Appearance {
    val inherited = outer ?: Appearance()
    return Appearance(
        theme = own.theme ?: inherited.theme?.let { outerTheme ?: it },
        colorMode = own.colorMode ?: inherited.colorMode,
        textScale = own.textScale ?: inherited.textScale,
        contrast = own.contrast ?: inherited.contrast,
        boldText = own.boldText ?: inherited.boldText,
        reducedMotion = own.reducedMotion ?: inherited.reducedMotion,
        minTouchTarget = own.minTouchTarget ?: inherited.minTouchTarget,
    )
}

/** The problems a provider reports: those of the settings it sets ([own]). An inherited one was reported where it was set. */
internal fun ownProblems(problems: List<AppearanceProblem>, own: Appearance): List<AppearanceProblem> = problems.filter {
    when (it.path.substringBefore('.')) {
        "theme" -> own.theme != null
        "textScale" -> own.textScale != null
        "minTouchTarget" -> own.minTouchTarget != null
        else -> true
    }
}

/** Provide a resolved appearance and the colours, dark flag and text sizes derived from it. */
@Composable
internal fun ProvideResolvedAppearance(resolved: ResolvedAppearance, content: @Composable () -> Unit) {
    CompositionLocalProvider(
        LocalLittlePressAppearance provides resolved,
        LocalLittlePressColors provides resolved.littlePressColors(),
        LocalLittlePressDarkTheme provides resolved.dark,
        content = content,
    )
}

/**
 * Inside a surface: the Host's appearance with the surface's own colour mode, when the Host set an
 * appearance; otherwise `null` and the surface keeps its built-in neutral colours.
 */
@Composable
internal fun rememberSurfaceAppearance(dark: Boolean?): ResolvedAppearance? {
    val settings = LocalAppearanceSettings.current ?: return null
    val system = rememberSystemAppearance()
    val accepted = LocalAcceptedTheme.current
    return remember(settings, dark, system, accepted) { surfaceAppearance(settings, dark, system, accepted) }
}

/**
 * A surface's appearance: the Host's settings in the surface's own colour mode. A theme the Host's
 * provider refused falls back to [accepted], the one the provider kept, so the surface and the
 * Host's own screens never show two different themes.
 */
internal fun surfaceAppearance(settings: Appearance, dark: Boolean?, system: SystemAppearance, accepted: Theme?): ResolvedAppearance {
    val override = when (dark) { null -> settings; true -> settings.copy(colorMode = ColorMode.Dark); false -> settings.copy(colorMode = ColorMode.Light) }
    return resolveAppearance(override, system, fallbackTheme = accepted).resolved
}

internal fun hexColor(value: String): Color {
    val clean = value.removePrefix("#")
    val argb = if (clean.length == 8) clean.substring(6) + clean.substring(0, 6) else "FF$clean"
    return Color(argb.toLong(16))
}

/** Map a resolved appearance onto the nine colours Compose components draw with. */
internal fun ResolvedAppearance.littlePressColors(): LittlePressColors = LittlePressColors(
    background = hexColor(color.getValue("surface")),
    surface = hexColor(color.getValue("surface")),
    mutedSurface = hexColor(color.getValue("surfaceVariant")),
    primaryText = hexColor(color.getValue("text")),
    secondaryText = hexColor(color.getValue("textVariant")),
    accent = hexColor(color.getValue("accent")),
    border = hexColor(color.getValue("outline")),
    // Web's default button is `background: var(--ink); color: var(--bg)`.
    actionBackground = hexColor(color.getValue("text")),
    actionText = hexColor(color.getValue("background")),
)

/**
 * Text and marks on an accent fill (the `accent` button, the current step): Web's `--accent-ink`, the
 * theme's `onAccent`, which the theme check holds to 4.5:1 against the accent. Without an
 * appearance, [colors]' `actionText`, which the built-in palettes pair with their accent.
 */
internal fun onAccentFor(colors: LittlePressColors, appearance: ResolvedAppearance?): Color =
    appearance?.color?.get("onAccent")?.let(::hexColor) ?: colors.actionText

@Composable
@ReadOnlyComposable
internal fun appearanceOnAccent(): Color = onAccentFor(LocalLittlePressColors.current, LocalLittlePressAppearance.current)

/** The text roles a theme defines (`type` in appearance.json). */
internal enum class TypeRole(val key: String) {
    Display("display"), Headline("headline"), TitleLarge("titleLarge"), TitleSmall("titleSmall"),
    BodyLarge("bodyLarge"), BodyMedium("bodyMedium"), BodySmall("bodySmall"), LabelLarge("labelLarge"), LabelSmall("labelSmall"),
}

/**
 * A size Web keeps fixed in chat widgets (display 24, title 21, captions 13, field labels 14, code):
 * with an appearance it grows only by [textZoom], as Web's `calc(Npx * var(--lp-text-zoom))` does.
 * Without an appearance it is unchanged.
 */
@Composable
@ReadOnlyComposable
internal fun appearanceSp(size: Number): TextUnit = textSizeFor(size.toDouble(), LocalLittlePressAppearance.current).toFloat().sp

internal fun textSizeFor(size: Double, appearance: ResolvedAppearance?): Double =
    if (appearance == null) size else size * textZoom(appearance)

/** How much body text grows under the text scale; text-sized parts grow by the same ratio (Web `--lp-text-zoom`). */
internal fun textZoom(appearance: ResolvedAppearance): Double {
    val body = appearance.type.getValue(TypeRole.BodyMedium.key).size
    return TextScaleCurve.scale(body, appearance.textScale) / body
}

/** A role's size: the theme's, through the text scale curve; without an appearance, [fallback]. */
internal fun roleSizeFor(role: TypeRole, fallback: Double, appearance: ResolvedAppearance?): Double =
    if (appearance == null) fallback else TextScaleCurve.scale(appearance.type.getValue(role.key).size, appearance.textScale)

/** A role's weight: the theme's, which the resolved appearance already made bolder for bold text; without an appearance, [fallback]. */
internal fun roleWeightFor(role: TypeRole, fallback: Int, appearance: ResolvedAppearance?): Int =
    appearance?.type?.getValue(role.key)?.weight ?: fallback

/** A role's line height as a multiple of its size; without an appearance, [fallback]. */
internal fun roleLineHeightFor(role: TypeRole, fallback: Double, appearance: ResolvedAppearance?): Double =
    appearance?.type?.getValue(role.key)?.lineHeight ?: fallback

/**
 * The text style of a theme role where Web reads that role (headings, body, kicker, chips, buttons,
 * field values). Without an appearance it is [sizeSp], [weight] and [lineHeight] as drawn today.
 */
@Composable
@ReadOnlyComposable
internal fun roleTextStyle(role: TypeRole, sizeSp: Number, weight: FontWeight, lineHeight: Double = 1.34): TextStyle {
    val appearance = LocalLittlePressAppearance.current
    val size = roleSizeFor(role, sizeSp.toDouble(), appearance)
    return TextStyle(
        fontSize = size.toFloat().sp,
        fontWeight = FontWeight(if (appearance == null) weight.weight else roleWeightFor(role, weight.weight, appearance)),
        lineHeight = (size * roleLineHeightFor(role, lineHeight, appearance)).toFloat().sp,
    )
}

/** The corner radii a theme defines (`radius` in appearance.json). */
internal enum class ThemeRadius(val key: String) { Control("control"), Surface("surface"), SurfaceLarge("surfaceLarge"), Pill("pill") }

/**
 * A corner where Web reads a theme radius: media (`--radius-media`), tables and code (`--radius-card`),
 * chips and tone badges (`--radius-pill`). Without an appearance, [fallback].
 */
@Composable
@ReadOnlyComposable
internal fun appearanceRadius(radius: ThemeRadius, fallback: Dp): Dp = radiusFor(radius, fallback.value, LocalLittlePressAppearance.current).dp

internal fun radiusFor(radius: ThemeRadius, fallback: Float, appearance: ResolvedAppearance?): Float =
    appearance?.radius?.getValue(radius.key)?.toFloat() ?: fallback

/**
 * A chip's corner: Web's `min(var(--radius-pill), 0.5lh + 6px)`, half a line of its label plus padding
 * and border, so a wrapped label keeps round ends instead of growing into a taller capsule.
 */
internal fun chipRadiusFor(fallback: Float, appearance: ResolvedAppearance?): Float {
    if (appearance == null) return fallback
    val line = roleSizeFor(TypeRole.LabelSmall, 12.0, appearance) * roleLineHeightFor(TypeRole.LabelSmall, 1.34, appearance)
    return min(radiusFor(ThemeRadius.Pill, fallback, appearance).toDouble(), line / 2 + 6).toFloat()
}

/** Web's `--lp-section-gap`, `blockGap + space.xs`, above a heading that opens a section; without an appearance, [fallback]. */
internal fun sectionGapFor(fallback: Int, appearance: ResolvedAppearance?): Int =
    if (appearance == null) fallback else kotlin.math.round(appearance.space.getValue("blockGap") + appearance.space.getValue("xs")).toInt()

/** The theme's `accentContainer` (accent chips, current steps, highlighted cells); without an appearance, accent at 6%. */
@Composable
@ReadOnlyComposable
internal fun appearanceAccentContainer(): Color =
    LocalLittlePressAppearance.current?.color?.get("accentContainer")?.let(::hexColor) ?: LocalLittlePressColors.current.accent.copy(alpha = 0.06f)

/** Chart series [index] from the theme's `series1`…`series4`, or null without an appearance. */
internal fun seriesColorFor(index: Int, appearance: ResolvedAppearance?): Color? =
    appearance?.color?.get("series${index.mod(4) + 1}")?.let(::hexColor)

/** A text weight with bold text applied: 300 heavier, at most 800. */
@Composable
@ReadOnlyComposable
internal fun appearanceWeight(weight: FontWeight): FontWeight = FontWeight(weightFor(weight.weight, LocalLittlePressAppearance.current))

internal fun weightFor(weight: Int, appearance: ResolvedAppearance?): Int =
    if (appearance == null || !appearance.boldText) weight else min(800, weight + 300)

/** The smallest tappable size: the platform's 48dp, or more when the Host raised it. */
@Composable
@ReadOnlyComposable
internal fun appearanceMinTouch(floor: Dp = 48.dp): Dp = minTouchFor(floor.value, LocalLittlePressAppearance.current).dp

internal fun minTouchFor(floor: Float, appearance: ResolvedAppearance?): Float =
    if (appearance == null) floor else max(floor, appearance.minTouchTarget.toFloat())
