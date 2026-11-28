package ai.littlepress.sdk.compose.appearance

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToLong

private fun clamp(value: Double, low: Double, high: Double): Double =
    if (value.isFinite()) (min(high, max(low, value)) * 100).roundToLong() / 100.0 else low

/**
 * This appearance as an `aegis-quickjs-ui` program's `environment.appearance`, in the runtime's wire
 * shape (the same values as Web's `aegisAppearance`), so programs draw with the cards' colours,
 * sizes and shapes. Every number is kept inside the runtime's range: a very large text scale gives
 * the largest control the runtime accepts instead of a program that cannot start.
 *
 * On Android pass the result to `AegisAppearance.fromJson`, with [cssPx] doing the `sp` conversion
 * (`AegisAppearance.spToCssPx`), which adds the system font size.
 *
 * @param cssPx Turns a text size already through the text scale curve into CSS px.
 */
fun ResolvedAppearance.aegisAppearanceJson(cssPx: (Double) -> Double = { it }): JsonObject {
    fun colour(role: String) = color.getValue(role)
    fun text(role: String) = clamp(cssPx(TextScaleCurve.scale(type.getValue(role).size, textScale)), 8.0, 96.0)
    val body = type.getValue("bodyMedium").size
    // Text-sized parts grow by the ratio body text grows by, as the cards' controls do.
    val grow = TextScaleCurve.scale(body, textScale) / body
    return buildJsonObject {
        // The program sits on a card, so its background is the card surface as it shows: painted over the
        // page background (a theme may make the card see-through), never a translucent colour the
        // runtime would put on white.
        put("color", buildJsonObject {
            put("bg", AppearanceColour.over(colour("surface"), colour("background"))); put("surface", colour("surfaceVariant")); put("border", colour("outline"))
            put("text", colour("text")); put("muted", colour("textVariant")); put("accent", colour("accent"))
            put("accentText", colour("onAccent")); put("positive", colour("positive")); put("danger", colour("danger"))
            put("warning", colour("warning")); put("track", colour("surfaceVariant"))
        })
        put("text", buildJsonObject {
            put("body", text("bodyMedium")); put("title", text("titleLarge")); put("heading", text("titleSmall")); put("caption", text("labelSmall"))
        })
        put("boldText", boldText)
        put("minTouchTarget", clamp(minTouchTarget, 16.0, 128.0))
        put("controlHeight", clamp(size.getValue("control") * grow, 16.0, 128.0))
        put("radius", buildJsonObject {
            put("control", clamp(radius.getValue("control"), 0.0, 999.0)); put("card", clamp(radius.getValue("surfaceLarge"), 0.0, 999.0))
            put("pill", clamp(radius.getValue("pill"), 0.0, 999.0))
        })
        put("space", buildJsonObject {
            put("gap", clamp(space.getValue("sm"), 0.0, 64.0)); put("cardPadding", clamp(space.getValue("md"), 0.0, 64.0))
            put("cardGap", clamp(space.getValue("xs"), 0.0, 64.0))
        })
    }
}
