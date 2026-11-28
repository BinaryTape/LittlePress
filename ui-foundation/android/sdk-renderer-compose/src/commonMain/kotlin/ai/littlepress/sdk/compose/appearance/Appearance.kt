package ai.littlepress.sdk.compose.appearance

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.double
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.math.max
import kotlin.math.min

/** What a Host sets. A `null` setting follows the system (docs/architecture/host-appearance.md §3). */
data class Appearance(
    val theme: Theme? = null,
    val colorMode: ColorMode? = null,
    /** Multiplied with the system font scale; clamped to 0.85–3. */
    val textScale: Float? = null,
    val contrast: Contrast? = null,
    val boldText: Boolean? = null,
    /** `true` turns motion off. A Host cannot turn motion back on once the system has turned it off. */
    val reducedMotion: Boolean? = null,
    /** Smallest tappable size in dp; never below 48. */
    val minTouchTarget: Float? = null,
)

enum class ColorMode { Light, Dark, System }
enum class Contrast { Standard, High, System }

/** What the platform reports. */
data class SystemAppearance(
    val dark: Boolean = false,
    /** System text size as a multiplier; on Android `sp` already applies it, so the SDK passes 1. */
    val textScale: Double = 1.0,
    val highContrast: Boolean = false,
    val boldText: Boolean = false,
    val reducedMotion: Boolean = false,
)

data class ShadowLayer(val x: Double, val y: Double, val blur: Double, val spread: Double, val color: String)
data class TypeStyle(val size: Double, val lineHeight: Double, val weight: Int, val font: String)
data class ThemeFont(val name: String?, val generic: String)

data class ThemeControls(
    val tabs: String, val tabsFullWidth: Boolean, val fields: String,
    val markRadius: Double, val trackHeight: Double, val thumbWidth: Double, val thumbHeight: Double, val thumbRadius: Double,
    val tabRadius: Double, val tabTrackPadding: Double, val tabSegmentRadius: Double, val tabPaddingX: Double, val tabGap: Double,
    val tabWeight: Int, val tabActiveWeight: Int,
)

/** One colour mode with every optional value filled in. */
data class CompleteModeValues(
    val color: Map<String, String>,
    val highContrastColor: Map<String, String>,
    val controlColor: Map<String, String>,
    val shadowCard: List<ShadowLayer>,
    val shadowControlTab: List<ShadowLayer>,
)

/** A theme with every optional value filled in. */
data class CompleteTheme(
    val id: String,
    val light: CompleteModeValues,
    val dark: CompleteModeValues,
    val fontDisplay: ThemeFont,
    val fontText: ThemeFont,
    val type: Map<String, TypeStyle>,
    val tracking: Map<String, Double>,
    val space: Map<String, Double>,
    val size: Map<String, Double>,
    val radius: Map<String, Double>,
    val controls: ThemeControls,
)

/** Everything a renderer needs, with the display settings already applied. */
data class ResolvedAppearance(
    val themeId: String,
    val dark: Boolean,
    val highContrast: Boolean,
    /** Colours for the current mode, after high contrast; `#RRGGBB` or `#RRGGBBAA`. */
    val color: Map<String, String>,
    val controlColor: Map<String, String>,
    val shadowCard: List<ShadowLayer>,
    /** The raised segment of segmented tabs and the filled slider's thumb. */
    val shadowControlTab: List<ShadowLayer> = emptyList(),
    val fontDisplay: ThemeFont,
    val fontText: ThemeFont,
    /** Text styles at text scale 1 with bold text applied. */
    val type: Map<String, TypeStyle>,
    val space: Map<String, Double>,
    val size: Map<String, Double>,
    val radius: Map<String, Double>,
    val controls: ThemeControls,
    /** Host multiplier × system text size. */
    val textScale: Double,
    val boldText: Boolean,
    val reducedMotion: Boolean,
    val minTouchTarget: Double,
)

data class AppearanceResult(val resolved: ResolvedAppearance, val theme: Theme, val problems: List<AppearanceProblem>)

enum class AppearancePlatform(val touchFloor: Double) { Web(44.0), Android(48.0), Ios(44.0) }

internal const val BOLD_WEIGHT_INCREASE = 300
internal const val BOLD_WEIGHT_CAP = 800

private val defaultControls = ThemeControls(
    tabs = "underline", tabsFullWidth = false, fields = "standard",
    markRadius = 4.0, trackHeight = 4.0, thumbWidth = 18.0, thumbHeight = 18.0, thumbRadius = 999.0, tabRadius = 8.0,
    tabTrackPadding = 1.0, tabSegmentRadius = 7.0, tabPaddingX = 12.0, tabGap = 0.0, tabWeight = 400, tabActiveWeight = 600,
)

private fun JsonObject.obj(key: String): JsonObject? = this[key] as? JsonObject
private fun JsonObject.num(key: String): Double? = (this[key] as? JsonPrimitive)?.takeIf { !it.isString }?.double
private fun JsonObject.str(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

private fun shadowOf(value: JsonArray): List<ShadowLayer> = value.map {
    val o = it.jsonObject
    ShadowLayer(o.num("x")!!, o.num("y")!!, o.num("blur")!!, o.num("spread")!!, o.str("color")!!)
}

private fun completeMode(values: JsonObject, dark: Boolean, controls: ThemeControls): CompleteModeValues {
    val c = values.getValue("color").jsonObject.colours()
    val solid = solidColours(c)
    val color = LinkedHashMap(c)
    color["highlight"] = c["highlight"] ?: c.getValue("series4")
    color["surfaceDisabled"] = c["surfaceDisabled"] ?: AppearanceColour.mix(solid.getValue("text"), solid.getValue("surface"), 0.08)
    color["textDisabled"] = c["textDisabled"] ?: AppearanceColour.mix(solid.getValue("text"), solid.getValue("surface"), 0.45)
    color["onAccentVariant"] = c["onAccentVariant"] ?: AppearanceColour.mix(solid.getValue("onAccent"), solid.getValue("accent"), 0.75)
    color["hover"] = c["hover"] ?: AppearanceColour.withAlpha(solid.getValue("text"), 0.06)
    color["accentContainer"] = c["accentContainer"] ?: AppearanceColour.withAlpha(solid.getValue("accent"), if (dark) 0.16 else 0.12)
    val given = values.obj("controlColor")?.colours() ?: emptyMap()
    val active = given["active"] ?: c.getValue("accent")
    val control = linkedMapOf(
        "fill" to (given["fill"] ?: c.getValue("surface")),
        "stroke" to (given["stroke"] ?: c.getValue("textVariant")),
        "active" to active,
        "onActive" to (given["onActive"] ?: c.getValue("onAccent")),
        "tabSurface" to (given["tabSurface"] ?: AppearanceColour.withAlpha(solid.getValue("text"), if (dark) 0.06 else 0.05)),
        "tabActiveSurface" to (given["tabActiveSurface"] ?: if (dark) AppearanceColour.mix(solid.getValue("text"), solid.getValue("surface"), 0.14) else c.getValue("surface")),
        "tabText" to (given["tabText"] ?: c.getValue("textVariant")),
        "tabActiveText" to (given["tabActiveText"] ?: c.getValue("text")),
        "tabIndicator" to (given["tabIndicator"] ?: if (controls.tabs == "underline") c.getValue("accent") else "#00000000"),
        "thumbFill" to (given["thumbFill"] ?: active),
    )
    val shadow = values.obj("shadow")
    return CompleteModeValues(
        color = color,
        highContrastColor = values.obj("highContrastColor")?.colours() ?: emptyMap(),
        controlColor = control,
        shadowCard = (shadow?.get("card") as? JsonArray)?.let(::shadowOf)
            ?: if (dark) emptyList() else listOf(ShadowLayer(0.0, 1.0, 2.0, 0.0, "#0000000A")),
        shadowControlTab = (shadow?.get("controlTab") as? JsonArray)?.let(::shadowOf)
            ?: listOf(ShadowLayer(0.0, 0.0, 0.0, 1.0, c.getValue("outline"))),
    )
}

private fun fontOf(value: JsonObject?): ThemeFont? = value?.let { ThemeFont(it.str("name"), it.str("generic") ?: "sans-serif") }

/** Fill every optional value of a checked theme from the default theme or the fixed formulas. */
fun completeTheme(theme: Theme): CompleteTheme {
    val t = theme.json
    val base = ThemePresets.neutral.json
    val c = t.obj("controls")
    val controls = ThemeControls(
        tabs = c?.str("tabs") ?: defaultControls.tabs,
        tabsFullWidth = (c?.get("tabsFullWidth") as? JsonPrimitive)?.booleanOrNull ?: defaultControls.tabsFullWidth,
        fields = c?.str("fields") ?: defaultControls.fields,
        markRadius = c?.num("markRadius") ?: defaultControls.markRadius,
        trackHeight = c?.num("trackHeight") ?: defaultControls.trackHeight,
        thumbWidth = c?.num("thumbWidth") ?: defaultControls.thumbWidth,
        thumbHeight = c?.num("thumbHeight") ?: defaultControls.thumbHeight,
        thumbRadius = c?.num("thumbRadius") ?: defaultControls.thumbRadius,
        tabRadius = c?.num("tabRadius") ?: defaultControls.tabRadius,
        tabTrackPadding = c?.num("tabTrackPadding") ?: defaultControls.tabTrackPadding,
        tabSegmentRadius = c?.num("tabSegmentRadius") ?: defaultControls.tabSegmentRadius,
        tabPaddingX = c?.num("tabPaddingX") ?: defaultControls.tabPaddingX,
        tabGap = c?.num("tabGap") ?: defaultControls.tabGap,
        tabWeight = c?.num("tabWeight")?.toInt() ?: defaultControls.tabWeight,
        tabActiveWeight = c?.num("tabActiveWeight")?.toInt() ?: defaultControls.tabActiveWeight,
    )
    val type = ThemeRules.typeRoles.associateWith { role ->
        val o = t.obj("type")?.obj(role) ?: base.getValue("type").jsonObject.getValue(role).jsonObject
        TypeStyle(o.num("size")!!, o.num("lineHeight")!!, o.getValue("weight").jsonPrimitive.int, o.str("font") ?: "display")
    }
    fun numbers(key: String): Map<String, Double> {
        val merged = LinkedHashMap<String, Double>()
        base.obj(key)?.forEach { (k, v) -> merged[k] = v.jsonPrimitive.double }
        t.obj(key)?.forEach { (k, v) -> merged[k] = v.jsonPrimitive.double }
        return merged
    }
    val size = numbers("size").toMutableMap().apply { if ("minTouchTarget" !in this) put("minTouchTarget", 0.0) }
    return CompleteTheme(
        id = theme.id,
        light = completeMode(t.getValue("light").jsonObject, false, controls),
        dark = completeMode(t.getValue("dark").jsonObject, true, controls),
        fontDisplay = fontOf(t.obj("font")?.obj("display")) ?: fontOf(base.obj("font")?.obj("display"))!!,
        fontText = fontOf(t.obj("font")?.obj("text")) ?: fontOf(base.obj("font")?.obj("text"))!!,
        type = type,
        tracking = numbers("tracking"),
        space = numbers("space"),
        size = size,
        radius = numbers("radius"),
        controls = controls,
    )
}

/** High contrast (§5.3): secondary text takes the text colour, accent and button text reach 7:1, outlines 4.5:1. */
internal fun highContrastColours(values: CompleteModeValues, dark: Boolean): CompleteModeValues {
    val c = values.color
    val solid = solidColours(c)
    val given = values.highContrastColor
    val direction = if (dark) 1 else -1
    val textVariant = given["textVariant"] ?: c.getValue("text")
    val accent = given["accent"] ?: AppearanceColour.adjustForContrast(
        solid.getValue("accent"), listOf(solid.getValue("surface"), solid.getValue("surfaceVariant"), solid.getValue("onAccent")),
        ThemeRules.MINIMUM_HIGH_CONTRAST, direction,
    )
    var onAccent = given["onAccent"] ?: c.getValue("onAccent")
    if (given["onAccent"] == null && AppearanceColour.contrastRatio(AppearanceColour.over(onAccent, accent), accent) < ThemeRules.MINIMUM_HIGH_CONTRAST) {
        onAccent = if (AppearanceColour.contrastRatio("#FFFFFF", accent) >= AppearanceColour.contrastRatio("#000000", accent)) "#FFFFFF" else "#000000"
    }
    val outline = given["outline"] ?: AppearanceColour.adjustForContrast(solid.getValue("outline"), listOf(solid.getValue("surface")), ThemeRules.MINIMUM_CONTRAST, direction)
    val control = values.controlColor
    return values.copy(
        color = LinkedHashMap(c).apply { put("textVariant", textVariant); put("accent", accent); put("onAccent", onAccent); put("outline", outline) },
        controlColor = LinkedHashMap(control).apply {
            put("stroke", textVariant); put("tabText", textVariant); put("active", accent); put("onActive", onAccent)
            put("thumbFill", if (control["thumbFill"] == control["active"]) accent else control.getValue("thumbFill"))
            put("tabIndicator", if (control["tabIndicator"] == c["accent"]) accent else control.getValue("tabIndicator"))
        },
    )
}

/** Combine the Host's appearance with the system settings. Never throws; refused values are in `problems`. */
fun resolveAppearance(
    appearance: Appearance = Appearance(),
    system: SystemAppearance = SystemAppearance(),
    platform: AppearancePlatform = AppearancePlatform.Android,
    fallbackTheme: Theme? = null,
): AppearanceResult {
    val problems = mutableListOf<AppearanceProblem>()
    // No theme given (never set, or taken away) means the default; the theme kept from before stands
    // in only for a theme that was given and refused.
    var theme = ThemePresets.neutral
    appearance.theme?.let { given ->
        theme = fallbackTheme ?: theme
        val checked = checkTheme(given)
        // An unknown field (a token from a newer version) is ignored with a warning; anything else refuses the theme.
        if (checked.none(::refusesTheme)) theme = withoutUnknownFields(given, checked)
        problems += checked.map {
            it.copy(path = if (it.path.isEmpty()) "theme" else "theme.${it.path}", against = it.against?.let { a -> "theme.$a" })
        }
    }
    val dark = when (appearance.colorMode) {
        ColorMode.Light -> false
        ColorMode.Dark -> true
        else -> system.dark
    }
    val high = when (appearance.contrast) {
        Contrast.Standard -> false
        Contrast.High -> true
        else -> system.highContrast
    }
    var hostScale = 1.0
    appearance.textScale?.let { given ->
        if (!given.isFinite()) problems += AppearanceProblem("textScale", "type")
        else {
            hostScale = min(3.0, max(0.85, given.toDouble()))
            if (hostScale != given.toDouble()) problems += AppearanceProblem("textScale", "range")
        }
    }
    var hostTouch = 0.0
    appearance.minTouchTarget?.let { given ->
        if (!given.isFinite()) problems += AppearanceProblem("minTouchTarget", "type")
        else {
            hostTouch = min(160.0, max(0.0, given.toDouble()))
            if (hostTouch != given.toDouble()) problems += AppearanceProblem("minTouchTarget", "range")
        }
    }
    val complete = completeTheme(theme)
    val standard = if (dark) complete.dark else complete.light
    val values = if (high) highContrastColours(standard, dark) else standard
    val bold = appearance.boldText ?: system.boldText
    val touch = maxOf(hostTouch, complete.size.getValue("minTouchTarget"), platform.touchFloor)
    val type = if (!bold) complete.type else complete.type.mapValues { (_, s) -> s.copy(weight = min(BOLD_WEIGHT_CAP, s.weight + BOLD_WEIGHT_INCREASE)) }
    return AppearanceResult(
        resolved = ResolvedAppearance(
            themeId = complete.id, dark = dark, highContrast = high,
            color = values.color, controlColor = values.controlColor, shadowCard = values.shadowCard, shadowControlTab = values.shadowControlTab,
            fontDisplay = complete.fontDisplay, fontText = complete.fontText, type = type,
            space = complete.space, size = complete.size + ("minTouchTarget" to touch), radius = complete.radius,
            controls = complete.controls, textScale = min(3.0, max(0.85, hostScale * system.textScale)), boldText = bold,
            reducedMotion = appearance.reducedMotion == true || system.reducedMotion, minTouchTarget = touch,
        ),
        theme = theme,
        problems = problems,
    )
}
