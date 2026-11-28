package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.compose.LittlePressColors
import ai.littlepress.sdk.runtime.StaticNode
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

class StaticA2uiSurfaceTest {
    @Test
    fun gridCapsTheContractAtFourColumnsBeforeResponsiveShrinking() {
        assertEquals(4, responsiveGridColumns(requested = 5, availableWidth = 640.dp, gap = 16.dp, minimumItemWidth = 80.dp))
        assertEquals(4, responsiveGridColumns(requested = 4, availableWidth = 640.dp, gap = 16.dp, minimumItemWidth = 80.dp))
        assertEquals(3, responsiveGridColumns(requested = 4, availableWidth = 300.dp, gap = 16.dp, minimumItemWidth = 80.dp))
        assertEquals(2, responsiveGridColumns(requested = 3, availableWidth = 260.dp, gap = 16.dp, minimumItemWidth = 80.dp))
        assertEquals(1, responsiveGridColumns(requested = 3, availableWidth = 320.dp, gap = 16.dp, minimumItemWidth = 240.dp))
    }

    @Test
    fun cardTonesUseTheNeutralPaletteAndOnlyAccentAddsAStripe() {
        val colors = LittlePressColors(
            background = Color.White,
            surface = Color(0xFFFFFFFF),
            mutedSurface = Color(0xFFF4F4F5),
            primaryText = Color(0xFF171717),
            secondaryText = Color(0xFF444444),
            accent = Color(0xFF171717),
            border = Color(0xFFE4E4E4),
            actionBackground = Color(0xFF171717),
            actionText = Color.White,
        )

        val accent = staticCardStyle("accent", colors)
        assertEquals(colors.surface, accent.background)
        assertEquals(colors.border, accent.outline)
        assertTrue(accent.hasAccentStripe)

        val tonal = staticCardStyle("tonal", colors)
        assertEquals(colors.mutedSurface, tonal.background)
        assertEquals(Color.Transparent, tonal.outline)
        assertFalse(tonal.hasAccentStripe)
    }

    @Test
    fun arrowDownResolvesWhileAnUnknownNameDoesNot() {
        assertNotNull(foundationIcon("arrow-down"))
        assertEquals(null, foundationIcon("not-registered"))
    }

    @Test
    fun controlValuesPreserveSelectionTypesAndEveryOption() {
        assertEquals("42", staticStringValue(buildJsonObject { put("value", 42) }))
        assertEquals("", staticStringValue(buildJsonObject { put("value", true) }))
        val props = buildJsonObject {
            put("value", buildJsonArray { add(JsonPrimitive("long")); add(JsonPrimitive("compact")) })
            put("options", buildJsonArray {
                add(buildJsonObject { put("value", "long"); put("label", "A long option that must wrap"); put("disabled", true) })
                add(buildJsonObject { put("value", "compact"); put("label", "Compact") })
            })
        }
        assertEquals(setOf("long", "compact"), staticStringValues(props))
        assertEquals(
            listOf(
                StaticControlOption("long", "A long option that must wrap", true),
                StaticControlOption("compact", "Compact", false),
            ),
            staticControlOptions(props),
        )
    }

    @Test
    fun tabsUseTheNeutralWebMetrics() {
        with(StaticTabMetrics) {
            assertEquals(listOf(48.dp, 44.dp, 2.dp, 24.dp, 16.dp, 2.dp, 1.dp), listOf(height, minWidth, horizontalPadding, gap, panelGap, indicator, divider))
            assertEquals(14, labelSizeSp)
        }
    }

    @Test
    fun tabsUseAReadablePanelFallbackWithoutDroppingLabels() {
        val props = buildJsonObject {
            put("initialIndex", 99)
            put("labels", buildJsonArray { add(JsonPrimitive("Overview")); add(JsonPrimitive("A very long details label")) })
        }
        assertEquals(listOf("Overview", "A very long details label"), staticTabLabels(props))
        assertEquals(0, staticInitialTabIndex(props, childCount = 2))
        assertEquals(0, staticInitialTabIndex(props, childCount = 0))
    }

    @Test
    fun generatedRegistryRecognizesAllSixControlComponentsAndAliases() {
        val controls = setOf("lp.select", "lp.checkbox", "lp.choice-group", "lp.slider", "lp.form", "lp.tabs")
        assertEquals(43, foundationStaticComponents.size)
        assertTrue(foundationStaticComponents.containsAll(controls))
        assertTrue("lp.aegis-block" in foundationStaticComponents)
        assertEquals("lp.download", canonicalStaticName("LPDownload_Default"))
        assertTrue("lp.popover" in foundationStaticComponents)
        assertTrue("lp.map" in foundationStaticComponents)
        assertEquals("lp.map", canonicalStaticName("LPMap_Default"))
        assertEquals("lp.aegis-block", canonicalStaticName("LPAegisBlock_Default"))
        assertEquals("lp.popover", canonicalStaticName("LPPopover_Default"))
        assertEquals("lp.select", canonicalStaticName("LPSelect_Default"))
        assertEquals("lp.tabs", canonicalStaticName("LPTabs_Default"))
    }

    @Test
    fun popoverAndSegmentedVariantsResolveCleanlyInStaticTrees() {
        val popover = StaticNode(
            id = "pop",
            component = "LPPopover_Default",
            props = buildJsonObject {
                put("placement", "bottom")
                put("label", "Fee breakdown")
                put("closeLabel", "Dismiss")
                put("triggerVariant", "outline")
            },
            children = listOf(
                StaticNode("trig", "LPRichText_Default", JsonObject(emptyMap()), emptyList()),
                StaticNode("body", "LPRichText_Default", JsonObject(emptyMap()), emptyList()),
            ),
        )
        assertEquals("lp.popover", canonicalStaticName(popover.component))
        assertEquals(2, popover.children.size)
        assertTrue(popover.containsNode("body"))

        val segTabs = buildJsonObject {
            put("variant", "segmented")
            put("initialIndex", 1)
            put("labels", buildJsonArray { add(JsonPrimitive("Monthly")); add(JsonPrimitive("Yearly")) })
        }
        assertEquals(listOf("Monthly", "Yearly"), staticTabLabels(segTabs))
        assertEquals(1, staticInitialTabIndex(segTabs, childCount = 2))

        val colors = LittlePressColors(
            background = Color.White,
            surface = Color.White,
            mutedSurface = Color(0xFFF4F4F5),
            primaryText = Color(0xFF171717),
            secondaryText = Color(0xFF444444),
            accent = Color(0xFF0A66C2),
            border = Color(0xFFE4E4E4),
            actionBackground = Color(0xFF171717),
            actionText = Color.White,
        )
        val dangerLg = staticPopoverTriggerStyle(null, "danger", "lg", colors, dark = false, onAccent = Color.White)
        assertEquals("danger", dangerLg.intent)
        assertEquals(Color.Transparent, dangerLg.background)
        assertEquals(staticToneTextColor("danger", false), dangerLg.foreground)
        assertNotNull(dangerLg.border)
        assertEquals(48.dp, dangerLg.minHeight)
        assertEquals(20.dp, dangerLg.horizontalPadding)

        val accentSm = staticPopoverTriggerStyle(null, "accent", "sm", colors, dark = false, onAccent = Color.White)
        assertEquals("solid", accentSm.variant)
        assertEquals(colors.accent, accentSm.background)
        assertEquals(Color.White, accentSm.foreground)
        assertEquals(36.dp, accentSm.minHeight)
    }

    @Test
    fun formValidationHandlesRequiredAndIsoDateTimeValues() {
        fun props(type: String, value: String) = buildJsonObject {
            put("inputType", type)
            put("value", value)
            put("required", true)
        }
        assertTrue(inputValueIsValid(props("date", "2024-02-29")))
        assertFalse(inputValueIsValid(props("date", "2025-02-29")))
        assertTrue(inputValueIsValid(props("time", "23:59")))
        assertFalse(inputValueIsValid(props("time", "24:00")))
        assertTrue(inputValueIsValid(props("datetime-local", "2026-09-12T09:30")))
        assertFalse(inputValueIsValid(props("datetime-local", "2026-09-31T09:30")))
        assertFalse(inputValueIsValid(props("text", "")))
    }

    // The same table is asserted in
    // ui-foundation/surface/typescript/packages/renderer-web/test/control-state.test.mjs and
    // ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/StaticControlValuesTests.swift.
    // A renderer that greys the control out on an invalid form fails here first.
    @Test
    fun formSubmitStaysPressableUntilTheHostDisablesIt() {
        assertTrue(formSubmitIsEnabled(interactive = true, disabled = false, hasSubmitAction = true))
        assertFalse(formSubmitIsEnabled(interactive = true, disabled = true, hasSubmitAction = true))
        assertFalse(formSubmitIsEnabled(interactive = true, disabled = false, hasSubmitAction = false))
        assertFalse(formSubmitIsEnabled(interactive = false, disabled = false, hasSubmitAction = true))

        // An empty required field leaves the control pressable; the press is what refuses.
        fun field(value: String) = StaticNode("field", "lp.input-field", buildJsonObject {
            put("inputType", "text"); put("value", value); put("required", true)
        }, emptyList())
        val invalid = StaticNode("form", "lp.form", JsonObject(emptyMap()), listOf(field("")))
        assertTrue(formSubmitIsEnabled(interactive = true, disabled = false, hasSubmitAction = true))
        assertFalse(formValuesAreValid(invalid))
        assertTrue(formValuesAreValid(StaticNode("form", "lp.form", JsonObject(emptyMap()), listOf(field("Mina Chen")))))
    }

    @Test
    fun aRefusedSubmitNamesTheFirstFailingFieldInReadingOrderAndSkipsDisabledOnes() {
        fun field(id: String, value: String, disabled: Boolean = false) = StaticNode(id, "LPInputField_Default", buildJsonObject {
            put("inputType", "email"); put("validation", "email"); put("value", value); put("required", true); put("disabled", disabled)
        }, emptyList())
        fun tabs(vararg panels: StaticNode) = StaticNode("tabs", "lp.tabs", JsonObject(emptyMap()), panels.toList())
        fun panel(id: String, vararg children: StaticNode) = StaticNode(id, "lp.stack", JsonObject(emptyMap()), children.toList())
        val form = StaticNode("form", "lp.form", JsonObject(emptyMap()), listOf(
            field("locked", "", disabled = true),
            tabs(panel("details", field("ok", "mina@example.com")), panel("contact", field("email", "mina@localhost"))),
        ))
        assertEquals("email", firstInvalidField(form)?.id)
        assertFalse(formValuesAreValid(form))
        // The tab reveal walks the same tree to find the panel that holds the field.
        assertEquals(1, form.children[1].children.indexOfFirst { it.containsNode("email") })
        assertEquals("invalid_email", staticFieldValidationError("lp.input-field", form.children[1].children[1].children[0].props)?.code)
    }

    @Test
    fun theHostErrorIsShownButNeverBlocksASubmit() {
        val props = buildJsonObject {
            put("inputType", "text"); put("validation", "host"); put("value", "mina"); put("required", true)
            put("error", "This name is taken.")
        }
        assertTrue(inputValueIsValid(props))
    }

    // The same classification is asserted in
    // ui-foundation/surface/typescript/packages/renderer-web/test/control-state.test.mjs and
    // ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/StaticControlValuesTests.swift.
    @Test
    fun theKeyboardFollowsWhatTheFieldAcceptsBeforeItsInputType() {
        assertEquals(StaticInputEntry.Phone, staticInputEntry("text", "phone-sg"))
        assertEquals(StaticInputEntry.Phone, staticInputEntry("tel", "none"))
        assertEquals(StaticInputEntry.Email, staticInputEntry("text", "email"))
        assertEquals(StaticInputEntry.Url, staticInputEntry("url", null))
        assertEquals(StaticInputEntry.Number, staticInputEntry("text", "number"))
        assertEquals(StaticInputEntry.Date, staticInputEntry("text", "iso-date"))
        assertEquals(StaticInputEntry.Time, staticInputEntry("time", "none"))
        assertEquals(StaticInputEntry.DateTime, staticInputEntry("datetime-local", "host"))
        assertEquals(StaticInputEntry.Multiline, staticInputEntry("textarea", "email"))
        assertEquals(StaticInputEntry.Text, staticInputEntry(null, null))
        // A password stays a password whatever it is validated as.
        assertEquals(StaticInputEntry.Password, staticInputEntry("password", "none"))
        assertEquals(StaticInputEntry.Password, staticInputEntry("password", "email"))

        val phone = staticKeyboardOptions(buildJsonObject { put("inputType", "tel"); put("validation", "phone-sg") })
        assertEquals(KeyboardType.Phone, phone.keyboardType)
        assertEquals(false, phone.autoCorrectEnabled)
        assertEquals(ImeAction.Next, phone.imeAction)
        val email = staticKeyboardOptions(StaticInputEntry.Email)
        assertEquals(KeyboardType.Email, email.keyboardType)
        assertEquals(KeyboardCapitalization.None, email.capitalization)
        assertEquals(false, email.autoCorrectEnabled)
        assertEquals(KeyboardType.Uri, staticKeyboardOptions(StaticInputEntry.Url).keyboardType)
        assertEquals(KeyboardType.Decimal, staticKeyboardOptions(StaticInputEntry.Number).keyboardType)
        // The number pad carries `-` for ISO dates; no pad carries `:`, so a time gets ASCII.
        assertEquals(KeyboardType.Number, staticKeyboardOptions(StaticInputEntry.Date).keyboardType)
        assertEquals(KeyboardType.Ascii, staticKeyboardOptions(StaticInputEntry.Time).keyboardType)
        assertEquals(KeyboardCapitalization.Characters, staticKeyboardOptions(StaticInputEntry.DateTime).capitalization)
        val password = staticKeyboardOptions(buildJsonObject { put("inputType", "password"); put("validation", "none") })
        assertEquals(KeyboardType.Password, password.keyboardType)
        assertEquals(KeyboardCapitalization.None, password.capitalization)
        assertEquals(false, password.autoCorrectEnabled)
        assertEquals(ImeAction.Next, password.imeAction)
        val prose = staticKeyboardOptions(StaticInputEntry.Text)
        assertEquals(KeyboardCapitalization.Sentences, prose.capitalization)
        assertTrue(prose.autoCorrectEnabled != false)
        assertEquals(ImeAction.Default, staticKeyboardOptions(StaticInputEntry.Multiline).imeAction)
    }

    @Test
    fun aControlIsNamedByItsLabelAndSaysRequiredInsteadOfTheStar() {
        assertEquals("Display name", staticFieldAccessibleName("Display name", required = false))
        assertEquals("Display name, required", staticFieldAccessibleName("Display name", required = true))
        assertEquals("Field", staticFieldAccessibleName(" ", required = false))
    }

    @Test
    fun theRequiredStarCannotWrapAwayFromTheLabel() {
        // A plain space is a line-break opportunity; U+00A0 is not.
        val red = Color(0xFF8F1B13)
        val marked = requiredMarkedLabel("I agree to receive workshop updates", required = true, markColor = red)
        assertEquals("I agree to receive workshop updates\u00A0*", marked.text)
        assertEquals(listOf(red), marked.spanStyles.map { it.item.color })
        assertEquals("Topics", requiredMarkedLabel("Topics", required = false, markColor = red).text)
    }

    @Test
    fun extensionRegistryRejectsFoundationOverridesAndDuplicateNames() {
        val renderer = object : StaticComponentRenderer {
            @Composable override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) = Unit
        }
        fun extension(name: String) = object : StaticRendererExtension {
            override val components = mapOf(name to renderer)
        }
        kotlin.test.assertFailsWith<IllegalArgumentException> { mergeStaticExtensions(listOf(extension("lp.text"))) }
        kotlin.test.assertFailsWith<IllegalArgumentException> {
            mergeStaticExtensions(listOf(extension("atlas.card"), extension("atlas.card")))
        }
    }
}
