package ai.littlepress.demo

import ai.littlepress.demo.live.HangUpRed
import ai.littlepress.sdk.aegis.AegisAppearance
import ai.littlepress.sdk.compose.appearance.SystemAppearance
import ai.littlepress.sdk.compose.appearance.ThemePresets
import ai.littlepress.sdk.compose.appearance.checkTheme
import ai.littlepress.sdk.export.aegis.AegisUiRuntimeDecoder
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

class DemoAppearanceTest {
    private val sameSize: (Double) -> Double = { it }

    @Test
    fun theDefaultGivesTheProgramTheAppsOwnBackground() {
        for (dark in listOf(false, true)) {
            assertEquals(shellColorScheme(dark).background, cssColour(program(null, 1f, dark, sameSize).colors.bg))
        }
    }

    @Test
    fun theAppStaysBlackAndWhiteInEveryPart() {
        // Colour belongs to what is generated; only the accent and the error colours have a hue.
        for (dark in listOf(false, true)) for (contrast in listOf(false, true)) {
            val s = shellColorScheme(dark, contrast)
            val parts = mapOf(
                "primary" to s.primary, "onPrimary" to s.onPrimary, "primaryContainer" to s.primaryContainer, "secondary" to s.secondary,
                "secondaryContainer" to s.secondaryContainer, "background" to s.background, "surface" to s.surface, "surfaceVariant" to s.surfaceVariant,
                "surfaceContainerLow (sheet)" to s.surfaceContainerLow, "surfaceContainer (menus)" to s.surfaceContainer,
                "surfaceContainerHigh" to s.surfaceContainerHigh, "surfaceContainerHighest" to s.surfaceContainerHighest,
                "onSurface" to s.onSurface, "onSurfaceVariant" to s.onSurfaceVariant, "outline" to s.outline, "outlineVariant" to s.outlineVariant,
            )
            for ((name, colour) in parts) {
                assertEquals("$name is opaque (dark=$dark)", 1f, colour.alpha)
                val spread = maxOf(colour.red, colour.green, colour.blue) - minOf(colour.red, colour.green, colour.blue)
                assertTrue("$name has a hue (dark=$dark)", spread <= 0.03f)
            }
        }
    }

    @Test
    fun theAppsTextMeetsAaOnEveryBackgroundItIsDrawnOn() {
        for (dark in listOf(false, true)) for (high in listOf(false, true)) {
            val s = shellColorScheme(dark, high)
            val pairs = mapOf(
                "onSurface on background (page, top bar)" to (s.onSurface to s.background),
                "onSurfaceVariant on background (details, notes)" to (s.onSurfaceVariant to s.background),
                "onSurface on surfaceVariant (composer, rows, voice bar)" to (s.onSurface to s.surfaceVariant),
                "onSurfaceVariant on surfaceVariant (placeholder)" to (s.onSurfaceVariant to s.surfaceVariant),
                "onSurfaceVariant on primaryContainer (the chosen section's description)" to (s.onSurfaceVariant to s.primaryContainer),
                "onPrimaryContainer on primaryContainer (your messages)" to (s.onPrimaryContainer to s.primaryContainer),
                "onSurface on surfaceContainerLow (settings sheet)" to (s.onSurface to s.surfaceContainerLow),
                "onSurfaceVariant on surfaceContainerLow (settings notes)" to (s.onSurfaceVariant to s.surfaceContainerLow),
                "error on surfaceContainerLow (settings errors)" to (s.error to s.surfaceContainerLow),
                "error on background (problem lines)" to (s.error to s.background),
                "onSurface on surfaceContainer (menus)" to (s.onSurface to s.surfaceContainer),
                "onPrimary on primary (buttons)" to (s.onPrimary to s.primary),
                "inverseOnSurface on inverseSurface (snackbar)" to (s.inverseOnSurface to s.inverseSurface),
                "onErrorContainer on errorContainer (problem card)" to (s.onErrorContainer to s.errorContainer),
                "white on HangUpRed (hang-up button)" to (Color.White to HangUpRed),
            )
            for ((name, pair) in pairs) {
                val ratio = contrast(pair.first, pair.second)
                assertTrue("$name is $ratio:1 (dark=$dark high=$high)", ratio >= 4.5)
            }
            assertTrue("control edges (dark=$dark)", contrast(s.outline, s.background) >= 3.0)
            assertTrue("control edges in a sheet (dark=$dark)", contrast(s.outline, s.surfaceContainerLow) >= 3.0)
        }
    }

    @Test
    fun theDefaultColoursPassTheRuntimesContrastCheck() {
        // Below 4.5:1 the runtime ignores the colours and draws its own white look instead.
        for (dark in listOf(false, true)) {
            val c = program(null, 1f, dark, sameSize).colors
            for ((fg, bg) in listOf(c.text to c.bg, c.text to c.surface, c.muted to c.bg, c.accentText to c.accent)) {
                assertTrue("$fg on $bg (dark=$dark)", contrast(fg, bg) >= 4.5)
            }
        }
    }

    @Test
    fun everyOfferedChoiceIsAnEnvironmentTheRuntimeAccepts() {
        // AegisView.updateEnvironment refuses (invalid_environment) what the runtime's schema rejects.
        // From the system's default font size up to its largest (200 %), every theme and text size.
        for (systemScale in listOf(1.0, 2.0)) {
            for (id in listOf<String?>(null) + CONTENT_THEME_IDS) {
                if (id != null) assertNotNull("$id is a preset", ThemePresets.all[id])
                for (dark in listOf(false, true)) {
                    for (scale in TEXT_SCALES) {
                        val appearance = program(id, scale, dark) { it * systemScale }
                        val environment = environmentBytes(appearance, dark)
                        val accepted = runCatching { AegisUiRuntimeDecoder.decodeEnvironment(environment) }
                        assertTrue(
                            "theme=$id dark=$dark scale=$scale system=$systemScale: ${accepted.exceptionOrNull()?.message}",
                            accepted.isSuccess,
                        )
                    }
                }
            }
        }
    }

    @Test
    fun theRuntimeRefusesATextSizeOutOfRange() {
        // Keeps the check above meaningful: the decoder does check the appearance's ranges.
        val normal = program(null, 1f, false, sameSize)
        val tooLarge = normal.copy(text = normal.text.copy(body = 200f))
        assertTrue(runCatching { AegisUiRuntimeDecoder.decodeEnvironment(environmentBytes(normal, false)) }.isSuccess)
        assertTrue(runCatching { AegisUiRuntimeDecoder.decodeEnvironment(environmentBytes(tooLarge, false)) }.isFailure)
    }

    @Test
    fun theDefaultPaletteIsAThemeTheSdkAccepts() {
        // A refused theme would fall back to the SDK's neutral one on the screen but not in this test.
        assertEquals(emptyList<Any>(), checkTheme(DefaultContentTheme))
        assertSame(DefaultContentTheme, contentTheme(null))
        assertSame(ThemePresets.system, contentTheme("system"))
    }

    @Test
    fun theDefaultProgramTonesBordersAndTrackStandOutFromItsBackground() {
        for (dark in listOf(false, true)) {
            val c = program(null, 1f, dark, sameSize).colors
            for ((name, tone) in listOf("positive" to c.positive, "warning" to c.warning, "danger" to c.danger)) {
                assertTrue("$name on bg (dark=$dark)", contrast(tone, c.bg) >= 4.5)
                assertTrue("$name on surface (dark=$dark)", contrast(tone, c.surface) >= 4.5)
            }
            // Non-text contrast (WCAG 1.4.11): card borders, dividers and the switch track.
            for ((name, mark) in listOf("border" to c.border, "track" to c.track)) {
                assertTrue("$name on bg (dark=$dark)", contrast(mark, c.bg) >= 3.0)
                assertTrue("$name on surface (dark=$dark)", contrast(mark, c.surface) >= 3.0)
            }
        }
    }

    @Test
    fun theSystemsBoldTextContrastAndMotionReachTheProgram() {
        val plain = look(null, false)
        assertFalse(plain.appearance.boldText)
        assertFalse(plain.reducedMotion)
        for (id in listOf<String?>(null) + CONTENT_THEME_IDS) {
            assertTrue("theme=$id", look(id, false, system = SystemAppearance(boldText = true)).appearance.boldText)
        }
        assertTrue(look(null, false, system = SystemAppearance(reducedMotion = true)).reducedMotion)
        // High contrast: the SDK's stronger colours reach the program and the screen alike.
        for (id in listOf<String?>(null) + CONTENT_THEME_IDS) {
            for (dark in listOf(false, true)) {
                val standard = look(id, dark)
                val high = look(id, dark, system = SystemAppearance(highContrast = true))
                val expected = resolvedContentAppearance(id, dark, SystemAppearance(highContrast = true)).color.getValue("textVariant")
                assertEquals("theme=$id dark=$dark", expected, high.appearance.colors.muted)
                if (standard.appearance.colors.muted != high.appearance.colors.muted) {
                    assertNotEquals("dark=$dark", shellColorScheme(dark).onSurfaceVariant, shellColorScheme(dark, highContrast = true).onSurfaceVariant)
                }
            }
        }
    }

    @Test
    fun theRuntimeAcceptsTheProgramWithBoldText() {
        val bold = look(null, false, system = SystemAppearance(boldText = true)).appearance
        val environment = AegisUiRuntimeDecoder.decodeEnvironment(environmentBytes(bold, false))
        assertTrue(environment.getValue("appearance").jsonObject.getValue("boldText").jsonPrimitive.boolean)
    }

    @Test
    fun hexColoursKeepTheirAlphaAndAnythingElseIsRefused() {
        assertEquals(Color(0xFF2E5A45), cssColour("#2E5A45"))
        assertEquals(Color(0x0B000000), cssColour("#0000000B"))
        assertEquals(Color(0xB3FFFFFF), cssColour("#ffffffb3"))
        for (bad in listOf("#FFF", "#FFFF", "#FFFFF", "#FFFFFFF", "#FFFFFFFFF", "FFFFFF", "#GGGGGG", "rgba(0, 0, 0, 0.5)", "red", "", "#")) {
            assertNull(bad, cssColour(bad))
        }
    }

    @Test
    fun aTranslucentColourHasNoContrastRatioHere() {
        // Keeps the contrast checks honest: a program colour like neutral's #000000E8 text is not read as opaque.
        assertThrows(AssertionError::class.java) { contrast("#000000E8", "#FFFFFF") }
        assertThrows(AssertionError::class.java) { contrast("#FFFFFF", "#0000000B") }
        assertEquals(21.0, contrast("#000000", "#FFFFFF"), 0.01)
    }

    @Test
    fun oneTimesIsTheSystemsOwnDensity() {
        val system = Density(2f, 1.3f)
        assertSame(system, textScaledDensity(system, 1f))
        assertTrue(textScaledDensity(system, 2f) is CurvedTextDensity)
    }

    @Test
    fun aLargerTextSizeMakesLargerProgramText() {
        val normal = program("editorial", 1f, false, sameSize)
        val larger = program("editorial", 1.6f, false, sameSize)
        assertTrue(larger.text.body > normal.text.body)
        // Without a theme the text size still reaches the program.
        val plain = program(null, 1f, false, sameSize)
        assertTrue(program(null, 1.3f, false, sameSize).text.body > plain.text.body)
    }

    @Test
    fun darkPicksTheThemesDarkColours() {
        val light = program("editorial", 1f, false, sameSize)
        val dark = program("editorial", 1f, true, sameSize)
        assertNotEquals(light.colors.bg, dark.colors.bg)
    }

    @Test
    fun fontSizesGoThroughTheScreensConversion() {
        val single = program("neutral", 1f, false, sameSize)
        val doubled = program("neutral", 1f, false, { it * 2 })
        assertEquals(single.text.body * 2, doubled.text.body, 0.01f)
    }

    @Test
    fun theInAppTextSizeKeepsTheSystemsNonLinearCurve() {
        val doubled = CurvedTextDensity(nonLinearSystem, 2f)
        with(doubled) {
            assertEquals(2f, density)
            // 14sp is 26sp on the 2x curve, then the system's flatter curve above 14: 21 + 12.
            assertEquals(33f, 14.sp.toDp().value, 0.001f)
            // 30sp is 38sp on the 2x curve: 21 + 24, not 30 * 2 * 1.5.
            assertEquals(45f, 30.sp.toDp().value, 0.001f)
            // Back again, to within the curve's 0.01sp rounding (a 0.01 step is about 0.03sp at 30sp).
            assertEquals(30f, 45.dp.toSp().value, 0.03f)
            assertEquals(14f, 33.dp.toSp().value, 0.03f)
        }
    }

    @Test
    fun aSizeGrowsTheSameOnTheScreenAndInTheProgram() {
        // The program's text sizes and the screen's sp both go through the SDK's curve, then the
        // system's conversion: with the same system, the same size comes out the same on both sides.
        for (system in listOf(Density(1f, 1f), nonLinearSystem)) {
            val cssPx: (Double) -> Double = { sp -> with(system) { sp.toFloat().sp.toDp().value.toDouble() } }
            for (id in listOf<String?>(null) + CONTENT_THEME_IDS) {
                val type = resolvedContentAppearance(id, false).type
                for (scale in TEXT_SCALES) {
                    val program = program(id, scale, false, cssPx).text
                    val screen = textScaledDensity(system, scale)
                    for ((role, size) in listOf("titleLarge" to program.title, "bodyMedium" to program.body, "titleSmall" to program.heading, "labelSmall" to program.caption)) {
                        val onScreen = with(screen) { type.getValue(role).size.toFloat().sp.toDp().value }
                        assertEquals("$role theme=$id scale=$scale", size, onScreen, 0.011f)
                    }
                }
            }
        }
        // At 2x a 24sp title grows 1.5x and 14sp body text about 1.86x, on both sides alike.
        with(textScaledDensity(Density(1f, 1f), 2f)) {
            assertEquals(36f, 24.sp.toDp().value, 0.001f)
            assertEquals(26f, 14.sp.toDp().value, 0.001f)
        }
    }

    /** A system density whose large text grows less than its small text, as on Android 14. */
    private val nonLinearSystem = object : Density {
        override val density = 2f
        override val fontScale = 1.5f
        override fun TextUnit.toDp(): Dp = if (value <= 14f) (value * 1.5f).dp else (21f + (value - 14f)).dp
        override fun Dp.toSp(): TextUnit = if (value <= 21f) (value / 1.5f).sp else (14f + (value - 21f)).sp
    }

    private fun look(id: String?, dark: Boolean, scale: Float = 1f, system: SystemAppearance = SystemAppearance(), cssPx: (Double) -> Double = sameSize): ProgramLook =
        programLook(resolvedContentAppearance(id, dark, system), scale, cssPx)

    private fun program(id: String?, scale: Float, dark: Boolean, cssPx: (Double) -> Double = sameSize): AegisAppearance =
        look(id, dark, scale, cssPx = cssPx).appearance

    private fun contrast(a: String, b: String): Double = contrast(parse(a), parse(b))

    /** Keeps the alpha, so a translucent colour fails the opacity check below instead of passing as opaque. */
    private fun parse(hex: String): Color = cssColour(hex) ?: throw AssertionError("not a hex colour: $hex")

    private fun contrast(a: Color, b: Color): Double {
        assertEquals("only opaque colours have a contrast ratio", 1f, a.alpha * b.alpha)
        val (x, y) = a.luminance().toDouble() to b.luminance().toDouble()
        return (maxOf(x, y) + 0.05) / (minOf(x, y) + 0.05)
    }

    /** The environment as AegisView sends it, with every appearance field the schema checks. */
    private fun environmentBytes(a: AegisAppearance, dark: Boolean): ByteArray = buildJsonObject {
        put("theme", if (dark) "dark" else "light")
        put("locale", "en")
        put("reducedMotion", false)
        put("appearance", buildJsonObject {
            val c = a.colors
            put("color", buildJsonObject {
                put("bg", c.bg); put("surface", c.surface); put("border", c.border); put("text", c.text); put("muted", c.muted)
                put("accent", c.accent); put("accentText", c.accentText); put("positive", c.positive); put("danger", c.danger)
                put("warning", c.warning); put("track", c.track)
            })
            put("text", buildJsonObject {
                put("body", a.text.body); put("title", a.text.title); put("heading", a.text.heading); put("caption", a.text.caption)
            })
            put("boldText", a.boldText)
            put("minTouchTarget", a.minTouchTarget)
            put("controlHeight", a.controlHeight)
            put("radius", buildJsonObject { put("control", a.radius.control); put("card", a.radius.card); put("pill", a.radius.pill) })
            put("space", buildJsonObject { put("gap", a.space.gap); put("cardPadding", a.space.cardPadding); put("cardGap", a.space.cardGap) })
        })
    }.toString().toByteArray(Charsets.UTF_8)
}
