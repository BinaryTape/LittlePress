package ai.littlepress.sdk.aegis

import ai.littlepress.sdk.export.aegis.AegisUiRuntimeDecoder
import android.util.DisplayMetrics
import android.util.TypedValue
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.floatOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.math.roundToInt

/**
 * `aegis-quickjs-ui` only. How the program area looks: the Host's colours, text sizes, corners,
 * gaps and control sizes, as values the runtime uses directly. Sizes are CSS px (1 CSS px is 1 dp);
 * turn the Host's `sp` text sizes into CSS px with [spToCssPx], so the user's font size setting is
 * already in them. With an appearance the WebView's `textZoom` stays at 100.
 *
 * A field out of range makes the program fail with `invalid_environment`. Colours whose text
 * contrast is below 4.5:1 (text on `bg` and on `surface`, `muted` on `bg`, `accentText` on
 * `accent`) make the runtime use its built-in look instead. See
 * docs/architecture/surface-pipeline.md.
 */
data class AegisAppearance(
    val colors: Colors,
    val text: Text,
    val boldText: Boolean = false,
    /** 16–128. Buttons and inputs are at least this tall. */
    val minTouchTarget: Float = 48f,
    /** 16–128. */
    val controlHeight: Float = 40f,
    val radius: Radius = Radius(),
    val space: Space = Space(),
) {
    /** Each `#RRGGBB` or `#RRGGBBAA`, already chosen for light or dark. */
    data class Colors(
        val bg: String, val surface: String, val border: String, val text: String, val muted: String,
        val accent: String, val accentText: String, val positive: String, val danger: String,
        val warning: String, val track: String,
    )

    /** Final font sizes in CSS px, 8–96 each. */
    data class Text(val body: Float, val title: Float, val heading: Float, val caption: Float)

    /** Corners in CSS px, 0–999: buttons and inputs, cards, badges. */
    data class Radius(val control: Float = 8f, val card: Float = 12f, val pill: Float = 999f)

    /** Gaps in CSS px, 0–64: between items, inside a card, between a card's items. */
    data class Space(val gap: Float = 12f, val cardPadding: Float = 14f, val cardGap: Float = 10f)

    companion object {
        /**
         * An appearance from its wire form (`environment.appearance`), for example the one the
         * Compose renderer builds from the Host's resolved appearance
         * (`ResolvedAppearance.aegisAppearanceJson`), so program and cards share one appearance.
         * Throws [IllegalArgumentException] when a field is missing or has the wrong type.
         */
        @JvmStatic fun fromJson(json: JsonObject): AegisAppearance {
            fun obj(o: JsonObject, key: String) = requireNotNull(o[key] as? JsonObject) { "appearance.$key" }
            // A number or a boolean written as a string ("48", "false") is the wrong type and is refused.
            fun num(o: JsonObject, key: String) = requireNotNull((o[key] as? JsonPrimitive)?.takeUnless { it.isString }?.floatOrNull) { "appearance.$key" }
            fun str(o: JsonObject, key: String) = requireNotNull((o[key] as? JsonPrimitive)?.takeIf { it.isString }?.content) { "appearance.color.$key" }
            val c = obj(json, "color"); val t = obj(json, "text"); val r = obj(json, "radius"); val s = obj(json, "space")
            return AegisAppearance(
                colors = Colors(
                    bg = str(c, "bg"), surface = str(c, "surface"), border = str(c, "border"), text = str(c, "text"), muted = str(c, "muted"),
                    accent = str(c, "accent"), accentText = str(c, "accentText"), positive = str(c, "positive"), danger = str(c, "danger"),
                    warning = str(c, "warning"), track = str(c, "track"),
                ),
                text = Text(body = num(t, "body"), title = num(t, "title"), heading = num(t, "heading"), caption = num(t, "caption")),
                boldText = requireNotNull((json["boldText"] as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull) { "appearance.boldText" },
                minTouchTarget = num(json, "minTouchTarget"),
                controlHeight = num(json, "controlHeight"),
                radius = Radius(control = num(r, "control"), card = num(r, "card"), pill = num(r, "pill")),
                space = Space(gap = num(s, "gap"), cardPadding = num(s, "cardPadding"), cardGap = num(s, "cardGap")),
            )
        }

        /**
         * A text size in `sp` as CSS px for [Text], with the user's font size setting applied the
         * way Android applies it to native text (non-linearly from Android 14).
         */
        @JvmStatic fun spToCssPx(metrics: DisplayMetrics, sp: Float): Float =
            cssPx(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, sp, metrics), metrics.density)
    }
}

internal fun cssPx(px: Float, density: Float): Float = if (density > 0f && density.isFinite()) px / density else px

/** The environment as the runtime receives it, at launch and in an `environment` message. */
internal fun environmentJson(environment: AegisEnvironment): JsonObject = buildJsonObject {
    put("theme", if (environment.theme == "dark") "dark" else "light")
    put("locale", environment.locale.take(80))
    put("reducedMotion", environment.reducedMotion)
    environment.appearance?.let { put("appearance", appearanceJson(it)) }
}

internal fun appearanceJson(appearance: AegisAppearance): JsonObject = buildJsonObject {
    val c = appearance.colors
    put("color", buildJsonObject {
        put("bg", c.bg); put("surface", c.surface); put("border", c.border); put("text", c.text); put("muted", c.muted)
        put("accent", c.accent); put("accentText", c.accentText); put("positive", c.positive); put("danger", c.danger)
        put("warning", c.warning); put("track", c.track)
    })
    put("text", buildJsonObject {
        put("body", appearance.text.body); put("title", appearance.text.title)
        put("heading", appearance.text.heading); put("caption", appearance.text.caption)
    })
    put("boldText", appearance.boldText)
    put("minTouchTarget", appearance.minTouchTarget)
    put("controlHeight", appearance.controlHeight)
    put("radius", buildJsonObject { put("control", appearance.radius.control); put("card", appearance.radius.card); put("pill", appearance.radius.pill) })
    put("space", buildJsonObject { put("gap", appearance.space.gap); put("cardPadding", appearance.space.cardPadding); put("cardGap", appearance.space.cardGap) })
}

/** Whether [appearance] has every field in range, by the contract's schema. Contrast is the runtime's check. */
internal fun appearanceValid(appearance: AegisAppearance): Boolean = runCatching {
    val probe = buildJsonObject { put("theme", "light"); put("locale", "en"); put("reducedMotion", false); put("appearance", appearanceJson(appearance)) }
    AegisUiRuntimeDecoder.decodeEnvironment(probe.toString().toByteArray(Charsets.UTF_8))
}.isSuccess

/**
 * Whether a kept `aegis-quickjs-ui` program can take [next] without starting over: an `environment`
 * message changes it in place. The appearance may change; while both have an appearance the
 * light/dark theme may change too, since the appearance carries the colours (a Host following the
 * system into dark mode keeps the running program). A different locale or reduced motion, or a
 * theme change without an appearance, restarts.
 */
internal fun reusableWith(current: AegisEnvironment, next: AegisEnvironment): Boolean {
    val themeFree = current.appearance != null && next.appearance != null
    fun key(environment: AegisEnvironment) = environment.copy(appearance = null, theme = if (themeFree) "" else environment.theme)
    return key(current) == key(next)
}

/**
 * The WebView's text zoom. Without an appearance it follows the system font size; with one it is
 * 100, because the appearance's text sizes already include that setting.
 */
internal fun programTextZoom(fontScale: Float, appearance: AegisAppearance? = null): Int =
    if (appearance != null || !fontScale.isFinite() || fontScale <= 0f) 100
    else (fontScale * 100f).roundToInt().coerceIn(1, 1000)

/** `#RRGGBB` or `#RRGGBBAA` as an Android ARGB colour, or null. */
internal fun cssColorToArgb(value: String): Int? {
    if (!Regex("^#(?:[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$").matches(value)) return null
    val rgb = value.substring(1, 7).toLong(16)
    val alpha = if (value.length == 9) value.substring(7, 9).toLong(16) else 0xFF
    return ((alpha shl 24) or rgb).toInt()
}
