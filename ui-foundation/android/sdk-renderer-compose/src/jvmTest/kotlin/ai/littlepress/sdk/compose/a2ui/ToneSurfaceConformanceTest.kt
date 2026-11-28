package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.compose.LittlePressColors
import ai.littlepress.sdk.compose.hexColor
import androidx.compose.ui.graphics.Color
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.float
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.math.roundToInt
import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * The shared tinted-surface cases from `ui-foundation/surface/contracts/fixtures/renderer/tone-surfaces.json`,
 * synced here by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`. Web mixes the same colours with
 * `color-mix` and SwiftUI asserts the same cases (`ToneSurfaceConformanceTests.swift`).
 */
class ToneSurfaceConformanceTest {
    private val fixture = Json.parseToJsonElement(
        checkNotNull(javaClass.classLoader.getResourceAsStream("tone-surfaces.json")) {
            "Missing synced Foundation fixture tone-surfaces.json"
        }.bufferedReader().use { it.readText() },
    ).jsonObject

    private fun hex(color: Color, alpha: Boolean = false): String {
        fun channel(value: Float) = "%02X".format((value * 255).roundToInt())
        return "#" + channel(color.red) + channel(color.green) + channel(color.blue) + if (alpha) channel(color.alpha) else ""
    }

    @Test
    fun theMixIsTheRendererOne() {
        assertEquals(TONE_SURFACE_MIX, fixture.getValue("mix").jsonPrimitive.float)
        assertEquals(TONE_EDGE_ALPHA, fixture.getValue("edgeAlpha").jsonPrimitive.float)
    }

    @Test
    fun sharedToneSurfacesHoldOnCompose() {
        for (case in fixture.getValue("toneSurfaces").jsonArray.map { it.jsonObject }) {
            val id = listOf("theme", "mode", "tone").joinToString("/") { case.getValue(it).jsonPrimitive.content }
            val surface = staticToneSurface(hexColor(case.getValue("base").jsonPrimitive.content), hexColor(case.getValue("surface").jsonPrimitive.content))
            val expect = case.getValue("expect").jsonObject
            assertEquals(expect.getValue("background").jsonPrimitive.content, hex(surface.background), id)
            assertEquals(expect.getValue("border").jsonPrimitive.content, hex(surface.border, alpha = true), id)
        }
    }

    @Test
    fun aTintedCardDrawsItsToneSurfaceWithoutAStripe() {
        val colors = LittlePressColors(Color.White, Color.White, Color.LightGray, Color.Black, Color.DarkGray, Color.Black, Color.Gray, Color.Black, Color.White)
        val toned = staticToneSurface(staticToneBase("warning", dark = false), colors.surface)
        assertEquals(StaticCardStyle(toned.background, toned.border, hasAccentStripe = false), staticCardStyle("warning", colors, toned))
        assertEquals(StaticCardStyle(colors.surface, colors.border, hasAccentStripe = false), staticCardStyle("danger", colors))
    }
}
