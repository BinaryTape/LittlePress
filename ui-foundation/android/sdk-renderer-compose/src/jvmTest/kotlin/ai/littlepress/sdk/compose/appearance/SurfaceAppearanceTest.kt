package ai.littlepress.sdk.compose.appearance

import ai.littlepress.sdk.compose.surfaceAppearance
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** A surface inside a Host provider follows the theme the provider actually draws with. */
class SurfaceAppearanceTest {
    /** Companion with light text the same colour as the background: fails the contrast check. */
    private val unreadable: Theme = run {
        val json = ThemePresets.companion.json
        val light = json.getValue("light").jsonObject
        val color = light.getValue("color").jsonObject
        val broken = JsonObject(color + ("text" to color.getValue("background")))
        Theme(JsonObject(json + ("light" to JsonObject(light + ("color" to broken))) + ("id" to JsonPrimitive("broken"))))
    }

    @Test
    fun aRefusedThemeKeepsTheProvidersThemeInsideSurfaces() {
        val host = resolveAppearance(Appearance(theme = unreadable), fallbackTheme = ThemePresets.companion)
        assertTrue(host.problems.isNotEmpty(), "the broken theme is refused")
        assertEquals("companion", host.resolved.themeId)
        for (dark in listOf(null, false, true)) {
            val surface = surfaceAppearance(Appearance(theme = unreadable), dark, SystemAppearance(), accepted = host.theme)
            assertEquals("companion", surface.themeId, "surface dark=$dark")
        }
    }

    @Test
    fun aSurfaceInItsOwnColourModeUsesTheHostTheme() {
        val surface = surfaceAppearance(Appearance(theme = ThemePresets.companion), true, SystemAppearance(), accepted = ThemePresets.companion)
        assertEquals("companion", surface.themeId)
        assertTrue(surface.dark)
    }
}
