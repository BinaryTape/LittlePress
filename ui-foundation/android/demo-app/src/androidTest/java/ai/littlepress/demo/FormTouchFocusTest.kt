package ai.littlepress.demo

import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import ai.littlepress.sdk.compose.a2ui.StaticA2uiSurface
import ai.littlepress.sdk.compose.a2ui.StaticRenderContext
import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.StaticSurface
import ai.littlepress.sdk.runtime.WidgetActionBinding
import androidx.activity.ComponentActivity
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.InputMode
import androidx.compose.ui.platform.LocalInputModeManager
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A refused submit made with a finger must move focus, and with it TalkBack, to the first
 * failing field. In touch mode `clickable`, `toggleable` and `selectable` controls are not
 * focusable by default, which Compose Desktop cannot reproduce, so this runs on a device.
 */
@RunWith(AndroidJUnit4::class)
class FormTouchFocusTest {
    @get:Rule
    val composeRule = createAndroidComposeRule<ComponentActivity>()

    private val options = buildJsonArray {
        add(buildJsonObject { put("value", "one"); put("label", "One") })
        add(buildJsonObject { put("value", "two"); put("label", "Two") })
    }

    private fun control(component: String, label: String, extra: JsonObjectBuilder.() -> Unit) =
        StaticNode(component, component, buildJsonObject { put("label", label); put("required", true); extra() },
            emptyList(), valuePath = "/$component")

    private fun form(vararg children: StaticNode) = StaticNode("form", "lp.form", buildJsonObject { put("submitLabel", "Register") },
        children.toList(), actions = mapOf("submitAction" to WidgetActionBinding("register", JsonObject(emptyMap()))))

    private fun filled() = control("lp.input-field", "Nickname") {
        put("inputType", "text"); put("validation", "none"); put("value", "Mina")
    }

    @Test
    fun aTouchSubmitFocusesTheFirstFailingControlOfEveryType() {
        val cases = listOf(
            control("lp.input-field", "Display name") { put("inputType", "text"); put("validation", "none"); put("value", "") } to "Display name, required",
            control("lp.select", "Session") { put("options", options); put("value", "") } to "Session, required",
            control("lp.checkbox", "I agree to the terms") { put("value", false) } to "I agree to the terms, required",
            control("lp.choice-group", "Format") { put("options", options); put("value", "") } to "One",
            control("lp.choice-group", "Topics") { put("options", options); put("multiple", true); put("value", buildJsonArray {}) } to "One",
            control("lp.slider", "Seats") { put("min", 0); put("max", 10); put("step", 2); put("value", 3) } to "Seats, required",
        )
        var index by mutableStateOf(0)
        var mode: InputMode? = null
        composeRule.setContent {
            val current = LocalInputModeManager.current.inputMode
            SideEffect { mode = current }
            // A fresh form per case, so no refused submit carries over.
            key(index) {
                StaticA2uiSurface(
                    StaticSurface(form(filled(), cases[index].first), emptyList()),
                    Modifier.verticalScroll(rememberScrollState()),
                    context = StaticRenderContext(surfaceId = "s", interactive = true),
                )
            }
        }
        cases.forEachIndexed { caseIndex, (failing, name) ->
            composeRule.runOnIdle { index = caseIndex }
            composeRule.waitForIdle()
            composeRule.onNodeWithText("Register").performClick()
            composeRule.waitForIdle()
            // performClick injects a touch, so this is the case a finger produces.
            assertEquals(failing.component, InputMode.Touch, mode)
            val focused = composeRule.onAllNodes(SemanticsMatcher.expectValue(SemanticsProperties.Focused, true))
                .fetchSemanticsNodes()
            assertEquals(failing.component, 1, focused.size)
            val spoken = focused.single().config.let { config ->
                config.getOrNull(SemanticsProperties.ContentDescription).orEmpty() +
                    config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text }
            }
            assertTrue("${failing.component}: $spoken", name in spoken)
        }
    }

    @Test
    fun aTouchSubmitOpensTheWorkshopPreferencesTabAndFocusesTheConsentCheckbox() {
        val assets = InstrumentationRegistry.getInstrumentation().targetContext.assets
        val bundle = assets.open("presets/workshop-registration.json").bufferedReader().use { it.readText() }
        composeRule.setContent {
            LittlePressWidgetSurface(bundleJson = bundle, modifier = Modifier.verticalScroll(rememberScrollState()))
        }
        composeRule.onNodeWithText("Submit registration").performClick()
        composeRule.waitForIdle()
        composeRule.onNode(hasContentDescription("I agree to receive workshop updates, required")).assertIsFocused()
    }
}
