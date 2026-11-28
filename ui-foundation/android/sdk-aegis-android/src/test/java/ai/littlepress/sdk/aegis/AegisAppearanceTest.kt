package ai.littlepress.sdk.aegis

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AegisAppearanceTest {
    companion object {
        val appearance = AegisAppearance(
            colors = AegisAppearance.Colors(
                bg = "#111821", surface = "#1b2430", border = "#334052", text = "#f2f6fa", muted = "#a0b1c5",
                accent = "#78baff", accentText = "#0b1622", positive = "#7bdca4", danger = "#ffaaa5",
                warning = "#ffcf7a", track = "#2a354680",
            ),
            text = AegisAppearance.Text(body = 20f, title = 25f, heading = 21f, caption = 17f),
            boldText = true,
        )
    }

    @Test fun anAppearanceOnlyChangeKeepsTheProgramAndOtherChangesRestartIt() {
        val base = AegisEnvironment(theme = "dark", locale = "en")
        assertTrue(reusableWith(base, base))
        assertTrue(reusableWith(base, base.copy(appearance = appearance)))
        assertTrue(reusableWith(base.copy(appearance = appearance), base.copy(appearance = appearance.copy(boldText = false))))
        assertTrue(reusableWith(base.copy(appearance = appearance), base))
        assertFalse(reusableWith(base, base.copy(theme = "light")))
        val dark = if (base.theme == "dark") "light" else "dark"
        assertTrue("dark mode with an appearance redraws in place", reusableWith(base.copy(appearance = appearance), base.copy(theme = dark, appearance = appearance.copy(boldText = false))))
        assertFalse("dropping the appearance while switching theme restarts", reusableWith(base.copy(appearance = appearance), base.copy(theme = dark)))
        assertFalse(reusableWith(base.copy(appearance = appearance), base.copy(locale = "zh-CN", appearance = appearance)))
        assertFalse(reusableWith(base, base.copy(reducedMotion = true)))
    }

    @Test fun theLaunchEnvironmentCarriesTheAppearanceOnlyWhenThereIsOne() {
        val plain = environmentJson(AegisEnvironment())
        assertEquals("""{"theme":"light","locale":"en","reducedMotion":false}""", plain.toString())
        val styled = environmentJson(AegisEnvironment(theme = "dark", appearance = appearance))
        val sent = styled["appearance"]!!.jsonObject
        assertEquals("#111821", sent["color"]!!.jsonObject["bg"]!!.jsonPrimitive.content)
        assertEquals(20.0, sent["text"]!!.jsonObject["body"]!!.jsonPrimitive.content.toDouble(), 0.0)
        assertEquals(48.0, sent["minTouchTarget"]!!.jsonPrimitive.content.toDouble(), 0.0)
        assertEquals(setOf("color", "text", "boldText", "minTouchTarget", "controlHeight", "radius", "space"), sent.keys)
    }

    @Test fun anAppearanceIsCheckedAgainstTheContract() {
        assertTrue(appearanceValid(appearance))
        assertFalse(appearanceValid(appearance.copy(colors = appearance.colors.copy(bg = "white"))))
        assertFalse(appearanceValid(appearance.copy(colors = appearance.colors.copy(text = "#fff"))))
        assertFalse(appearanceValid(appearance.copy(text = appearance.text.copy(body = 200f))))
        assertFalse(appearanceValid(appearance.copy(minTouchTarget = 4f)))
        assertFalse(appearanceValid(appearance.copy(space = AegisAppearance.Space(gap = 80f))))
    }

    @Test fun theBackgroundColourIsParsedForTheWebView() {
        assertEquals(0xFF111821.toInt(), cssColorToArgb("#111821"))
        assertEquals(0x80FFFFFF.toInt(), cssColorToArgb("#FFFFFF80"))
        assertNull(cssColorToArgb("white"))
        assertNull(cssColorToArgb("#fff"))
    }

    @Test fun theWireFormReadsBackToTheSameAppearance() {
        assertEquals(appearance, AegisAppearance.fromJson(appearanceJson(appearance)))
    }

    @Test fun aNumberOrBooleanWrittenAsTextIsRefused() {
        val wire = appearanceJson(appearance)
        for ((key, text) in listOf("controlHeight" to "48", "boldText" to "false")) {
            val wrong = JsonObject(wire + (key to JsonPrimitive(text)))
            assertTrue(key, runCatching { AegisAppearance.fromJson(wrong) }.isFailure)
        }
    }
}
