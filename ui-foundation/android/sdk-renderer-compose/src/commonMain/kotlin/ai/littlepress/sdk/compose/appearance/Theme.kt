package ai.littlepress.sdk.compose.appearance

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * A theme: explicit values a Host gives the SDK (docs/architecture/host-appearance.md §4). The shape
 * is `ui-foundation/surface/contracts/schema/appearance.json`; the rules are the Web renderer's
 * `src/appearance/theme.ts`, checked against the shared `appearance.json` cases.
 *
 * A theme keeps its JSON so a Host can load one it stored (`Theme.fromJson`) and check exactly what it
 * would send. Use a preset from [ThemePresets] as it is, or change colours with [withColours].
 */
class Theme internal constructor(val json: JsonObject) {
    /** The `id` the Host chose; only used in logs and diagnostics. */
    val id: String get() = (json["id"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: "custom"

    /** A copy with some colours replaced, for example `light = mapOf("accent" to "#A94C2A")`. */
    fun withColours(light: Map<String, String> = emptyMap(), dark: Map<String, String> = emptyMap()): Theme {
        fun mode(name: String, colours: Map<String, String>): JsonElement {
            val values = json[name]?.jsonObject ?: return JsonObject(emptyMap())
            val color = values["color"]?.jsonObject ?: JsonObject(emptyMap())
            return JsonObject(values + ("color" to JsonObject(color + colours.mapValues { JsonPrimitive(it.value) })))
        }
        return Theme(JsonObject(json + mapOf("light" to mode("light", light), "dark" to mode("dark", dark))))
    }

    override fun equals(other: Any?): Boolean = other is Theme && other.json == json
    override fun hashCode(): Int = json.hashCode()
    override fun toString(): String = "Theme(${id})"

    companion object {
        /** Read a theme from JSON. The theme is checked when it is set on [LittlePressAppearance]. */
        fun fromJson(text: String): Theme = Theme(Json.parseToJsonElement(text).jsonObject)
    }
}

/** One reason a theme or setting was refused; reported as the `appearance_rejected` diagnostic. */
data class AppearanceProblem(
    val path: String,
    val code: String,
    val against: String? = null,
    val ratio: Double? = null,
    val minimum: Double? = null,
)

internal object ThemeRules {
    const val SCHEMA = "littlepress.theme/1"
    val requiredColours = listOf(
        "background", "surface", "surfaceVariant", "text", "textVariant", "accent", "onAccent", "outline",
        "positive", "warning", "danger", "info", "series1", "series2", "series3", "series4",
    )
    val optionalColours = listOf("highlight", "surfaceDisabled", "textDisabled", "onAccentVariant", "hover", "accentContainer")
    val controlColours = listOf(
        "fill", "stroke", "active", "onActive", "tabSurface", "tabActiveSurface", "tabText", "tabActiveText", "tabIndicator", "thumbFill",
    )
    val typeRoles = listOf("display", "headline", "titleLarge", "titleSmall", "bodyLarge", "bodyMedium", "bodySmall", "labelLarge", "labelSmall")
    val contrastPairs = listOf(
        "text" to "background", "text" to "surface", "text" to "surfaceVariant",
        "textVariant" to "surface", "textVariant" to "surfaceVariant",
        "accent" to "surface", "accent" to "surfaceVariant",
        "onAccent" to "accent",
    )
    const val MINIMUM_CONTRAST = 4.5
    const val MINIMUM_HIGH_CONTRAST = 7.0
}

private typealias Rule = (JsonElement, String, MutableList<AppearanceProblem>) -> Unit

private fun join(path: String, key: String) = if (path.isEmpty()) key else "$path.$key"

private fun number(min: Double, max: Double, integer: Boolean = false): Rule = { value, path, problems ->
    val n = (value as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull
    if (n == null || !n.isFinite() || (integer && n != kotlin.math.floor(n))) problems += AppearanceProblem(path, "type")
    else if (n < min || n > max) problems += AppearanceProblem(path, "range")
}

private fun oneOf(vararg values: String): Rule = { value, path, problems ->
    val text = (value as? JsonPrimitive)?.takeIf { it.isString }?.content
    if (text == null || text !in values) problems += AppearanceProblem(path, "format")
}

private val hex: Rule = { value, path, problems ->
    if (!AppearanceColour.isHex((value as? JsonPrimitive)?.takeIf { it.isString }?.content)) problems += AppearanceProblem(path, "format")
}
private val hexAlpha: Rule = { value, path, problems ->
    if (!AppearanceColour.isHexAlpha((value as? JsonPrimitive)?.takeIf { it.isString }?.content)) problems += AppearanceProblem(path, "format")
}
private fun text(max: Int): Rule = { value, path, problems ->
    val content = (value as? JsonPrimitive)?.takeIf { it.isString }?.content
    if (content == null || content.isEmpty() || content.length > max) problems += AppearanceProblem(path, "format")
}
private val boolean: Rule = { value, path, problems ->
    if ((value as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull == null) problems += AppearanceProblem(path, "type")
}

private fun obj(fields: Map<String, Rule>, required: List<String> = emptyList()): Rule = { value, path, problems ->
    if (value !is JsonObject) {
        problems += AppearanceProblem(path, "type")
    } else {
        for (key in required) if (key !in value) problems += AppearanceProblem(join(path, key), "missing")
        for ((key, item) in value) {
            val rule = fields[key]
            if (rule == null) problems += AppearanceProblem(join(path, key), "unknown") else rule(item, join(path, key), problems)
        }
    }
}

private fun each(keys: List<String>, rule: Rule): Map<String, Rule> = keys.associateWith { rule }

private val shadow: Rule = { value, path, problems ->
    if (value !is JsonArray || value.size > 3) {
        problems += AppearanceProblem(path, "type")
    } else {
        val layer = obj(
            mapOf("x" to number(-16.0, 16.0), "y" to number(-16.0, 16.0), "blur" to number(0.0, 48.0), "spread" to number(-16.0, 16.0), "color" to hexAlpha),
            listOf("x", "y", "blur", "spread", "color"),
        )
        value.forEachIndexed { index, item -> layer(item, "$path.$index", problems) }
    }
}

private val modeValues = obj(
    mapOf(
        "color" to obj(each(ThemeRules.requiredColours, hexAlpha) + ("background" to hex) + each(ThemeRules.optionalColours, hexAlpha), ThemeRules.requiredColours),
        "highContrastColor" to obj(each(listOf("textVariant", "accent", "onAccent", "outline"), hex)),
        "controlColor" to obj(each(ThemeRules.controlColours, hexAlpha)),
        "shadow" to obj(mapOf("card" to shadow, "controlTab" to shadow)),
    ),
    listOf("color"),
)

private val themeShape = obj(
    mapOf(
        "schema" to oneOf(ThemeRules.SCHEMA),
        "id" to text(80),
        "light" to modeValues,
        "dark" to modeValues,
        "font" to obj(each(listOf("display", "text"), obj(mapOf("name" to text(80), "generic" to oneOf("sans-serif", "serif")), listOf("generic")))),
        "type" to obj(each(ThemeRules.typeRoles, obj(
            mapOf("size" to number(10.0, 72.0), "lineHeight" to number(1.0, 2.0), "weight" to number(300.0, 800.0, true), "font" to oneOf("display", "text")),
            listOf("size", "lineHeight", "weight"),
        ))),
        "tracking" to obj(each(listOf("overline", "meta"), number(0.0, 0.3))),
        "space" to obj(each(listOf("2xs", "xs", "sm", "md", "lg", "xl", "2xl", "blockGap"), number(0.0, 64.0))),
        "size" to obj(mapOf(
            "control" to number(32.0, 96.0), "row" to number(32.0, 120.0), "avatar" to number(16.0, 96.0), "icon" to number(12.0, 48.0),
            "minTouchTarget" to number(0.0, 160.0),
        )),
        "radius" to obj(each(listOf("control", "surface", "surfaceLarge", "pill"), number(0.0, 999.0))),
        "controls" to obj(mapOf(
            "tabs" to oneOf("underline", "segmented"), "tabsFullWidth" to boolean, "fields" to oneOf("standard", "filled"),
            "markRadius" to number(0.0, 999.0), "trackHeight" to number(1.0, 16.0), "thumbWidth" to number(4.0, 40.0),
            "thumbHeight" to number(4.0, 40.0), "thumbRadius" to number(0.0, 999.0), "tabRadius" to number(0.0, 999.0),
            "tabTrackPadding" to number(0.0, 8.0), "tabSegmentRadius" to number(0.0, 999.0), "tabPaddingX" to number(0.0, 32.0),
            "tabGap" to number(0.0, 16.0), "tabWeight" to number(300.0, 800.0, true), "tabActiveWeight" to number(300.0, 800.0, true),
        )),
    ),
    listOf("schema", "light", "dark"),
)

internal fun JsonObject.colours(): Map<String, String> = entries.associate { it.key to it.value.jsonPrimitive.content }

/**
 * The required colours as the screen shows them: the surface over the page background, the variant
 * surface over the surface, the accent over the surface, button text over the accent, and every other
 * colour over the surface.
 */
internal fun solidColours(color: Map<String, String>): Map<String, String> {
    val background = color.getValue("background")
    val surface = AppearanceColour.over(color.getValue("surface"), background)
    val accent = AppearanceColour.over(color.getValue("accent"), surface)
    val solid = linkedMapOf(
        "background" to background, "surface" to surface,
        "surfaceVariant" to AppearanceColour.over(color.getValue("surfaceVariant"), surface),
        "accent" to accent, "onAccent" to AppearanceColour.over(color.getValue("onAccent"), accent),
    )
    for (name in ThemeRules.requiredColours) if (name !in solid) solid[name] = AppearanceColour.over(color.getValue(name), surface)
    return solid
}

private fun shown(solid: Map<String, String>, raw: Map<String, String>, foreground: String, background: String): String =
    if (foreground == "onAccent") solid.getValue("onAccent") else AppearanceColour.over(raw.getValue(foreground), solid.getValue(background))

private fun contrastProblems(theme: JsonObject): List<AppearanceProblem> {
    val problems = mutableListOf<AppearanceProblem>()
    for (mode in listOf("light", "dark")) {
        val values = theme.getValue(mode).jsonObject
        val raw = values.getValue("color").jsonObject.colours()
        val solid = solidColours(raw)
        for ((foreground, background) in ThemeRules.contrastPairs) {
            val ratio = AppearanceColour.contrastRatio(shown(solid, raw, foreground, background), solid.getValue(background))
            if (ratio < ThemeRules.MINIMUM_CONTRAST) {
                problems += AppearanceProblem("$mode.color.$foreground", "contrast", "$mode.color.$background", AppearanceColour.round2(ratio), ThemeRules.MINIMUM_CONTRAST)
            }
        }
        val high = values["highContrastColor"]?.jsonObject?.colours() ?: continue
        val merged = raw + high
        val resolved = solidColours(merged)
        for ((foreground, background) in ThemeRules.contrastPairs) {
            if (foreground !in high && background !in high) continue
            val ratio = AppearanceColour.contrastRatio(shown(resolved, merged, foreground, background), resolved.getValue(background))
            if (ratio < ThemeRules.MINIMUM_HIGH_CONTRAST) {
                val (own, other) = if (foreground in high) foreground to background else background to foreground
                problems += AppearanceProblem(
                    "$mode.highContrastColor.$own", "contrast",
                    "$mode.${if (other in high) "highContrastColor" else "color"}.$other",
                    AppearanceColour.round2(ratio), ThemeRules.MINIMUM_HIGH_CONTRAST,
                )
            }
        }
    }
    return problems
}

/**
 * Every problem with `value` as a theme; an empty list means it is clean. `unknown` (a field this
 * version does not know, for example a token a newer version added) does not stop the theme from
 * being used: Hosts ignore the field and report it as a warning. Every other code refuses the
 * theme. Tools that write themes treat any problem, `unknown` included, as an error.
 */
fun checkTheme(value: JsonElement): List<AppearanceProblem> {
    val problems = mutableListOf<AppearanceProblem>()
    themeShape(value, "", problems)
    return if (problems.any(::refusesTheme)) problems else problems + contrastProblems(value.jsonObject)
}

/** Every problem with `theme`; see the other overload. */
fun checkTheme(theme: Theme): List<AppearanceProblem> = checkTheme(theme.json)

/** Whether a problem stops the theme from being used. Only `unknown` does not. */
fun refusesTheme(problem: AppearanceProblem): Boolean = problem.code != "unknown"

/** [theme] without the fields [checkTheme] reported as `unknown`, so nothing unknown reaches drawing. */
internal fun withoutUnknownFields(theme: Theme, problems: List<AppearanceProblem>): Theme {
    val unknown = problems.filter { it.code == "unknown" }.map { it.path }
    if (unknown.isEmpty()) return theme
    var json: JsonElement = theme.json
    for (path in unknown) json = removeAt(json, path) ?: json
    return Theme(json.jsonObject)
}

/**
 * [element] without the field [path] names, following its own keys level by level: a key that itself
 * contains dots (`"radius.control"` at the top) is that one key, not the nested `radius.control`.
 * Null when there is no such field.
 */
private fun removeAt(element: JsonElement, path: String): JsonElement? = when (element) {
    is JsonObject -> if (path in element) {
        JsonObject(element - path)
    } else {
        element.entries.firstNotNullOfOrNull { (key, value) ->
            if (path.startsWith("$key.")) removeAt(value, path.removePrefix("$key."))?.let { JsonObject(element + (key to it)) } else null
        }
    }
    is JsonArray -> element.withIndex().firstNotNullOfOrNull { (index, value) ->
        if (path.startsWith("$index.")) removeAt(value, path.removePrefix("$index."))?.let { JsonArray(element.toMutableList().also { list -> list[index] = it }) } else null
    }
    else -> null
}

internal fun emptyJson() = buildJsonObject { }
