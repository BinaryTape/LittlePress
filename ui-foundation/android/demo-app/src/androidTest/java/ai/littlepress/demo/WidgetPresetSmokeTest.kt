package ai.littlepress.demo

import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import ai.littlepress.sdk.export.ActionOutcome
import ai.littlepress.sdk.export.WidgetActionHandler
import ai.littlepress.sdk.export.WidgetActionInvocation
import ai.littlepress.sdk.export.WidgetAction
import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Exercises owner-exported bundles through the public Android Widget SDK's default registry. */
@RunWith(AndroidJUnit4::class)
class WidgetPresetSmokeTest {
    @get:Rule
    val composeRule = createAndroidComposeRule<ComponentActivity>()

    private val assets = InstrumentationRegistry.getInstrumentation().targetContext.assets
    private val json = Json { ignoreUnknownKeys = false }
    private val catalog = json.parseToJsonElement(readAsset("presets/index.json")).jsonObject
    private val entries = catalog.getValue("entries").jsonArray.map { it.jsonObject }

    @Test
    fun everyBakedPresetRendersWithoutAnUnsupportedFallback() {
        var selectedIndex by mutableStateOf(0)
        composeRule.setContent {
            LittlePressWidgetSurface(
                bundleJson = bundleAt(selectedIndex),
            )
        }

        entries.indices.forEach { index ->
            composeRule.runOnIdle { selectedIndex = index }
            composeRule.waitForIdle()
            composeRule.onNodeWithText("Unsupported component:", substring = true).assertDoesNotExist()
            composeRule.onNodeWithText("Not implemented in this renderer batch", substring = true).assertDoesNotExist()
            composeRule.onNodeWithText("Icon unavailable", substring = true).assertDoesNotExist()
            composeRule.onNodeWithText("Content unavailable", substring = true).assertDoesNotExist()
        }
    }

    @Test
    fun flightActionIsReturnedToTheHost() {
        var received: WidgetAction? = null
        composeRule.setContent {
            LittlePressWidgetSurface(
                bundleJson = bundleFor("flight-status"),
                actionHandler = object : WidgetActionHandler {
                    override fun canHandle(action: WidgetAction) = true
                    override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> {
                        received = invocation.action
                        return CompletableFuture.completedFuture(ActionOutcome.Succeeded("The Host received the action."))
                    }
                },
            )
        }

        composeRule.onNodeWithText("Open boarding pass").performClick()
        composeRule.waitUntil(timeoutMillis = 5_000) { received != null }

        assertNotNull(received)
        assertEquals("flight.open_pass", received?.name)
        assertEquals(JsonObject(emptyMap()), received?.payload)
        assertEquals("flight-status", received?.metadata?.get("benchmarkId")?.jsonPrimitive?.content)
    }

    @Test
    fun workshopControlsUpdateAndSwitchingBundlesResetsLocalInput() {
        var selectedBundle by mutableStateOf(bundleFor("workshop-registration"))
        var received: WidgetAction? = null
        composeRule.setContent {
            LittlePressWidgetSurface(
                bundleJson = selectedBundle,
                actionHandler = object : WidgetActionHandler {
                    override fun canHandle(action: WidgetAction) = true
                    override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> {
                        received = invocation.action
                        return CompletableFuture.completedFuture(ActionOutcome.Succeeded("The Host received the action."))
                    }
                },
            )
        }

        val inputs = composeRule.onAllNodes(hasSetTextAction())
        inputs[0].performTextInput("Native Compose")
        inputs[0].assertTextEquals("Native Compose")

        composeRule.onNodeWithText("Preferences").performClick()
        composeRule.onAllNodes(role(Role.RadioButton))[0].performClick()
        composeRule.onNode(SemanticsMatcher.keyIsDefined(SemanticsActions.SetProgress)).performSemanticsAction(SemanticsActions.SetProgress) { set ->
            set(5f)
        }
        composeRule.onNode(
            // The drawn label ends in a red `*`; the spoken name says "required" instead.
            role(Role.Checkbox) and hasContentDescription("I agree to receive workshop updates, required"),
        ).performClick()
        composeRule.onNodeWithText("Submit registration").performClick()
        composeRule.waitUntil(timeoutMillis = 5_000) { received != null }
        assertEquals("workshop.register", received?.name)
        assertEquals("\"Native Compose\"", received?.payload?.get("note").toString())
        assertEquals("true", received?.payload?.get("consent").toString())
        assertEquals("5.0", received?.payload?.get("experience").toString())
        // Exactly the fields the preset's partner schema binds, so a HostBridge accepts it unchanged.
        assertEquals(
            setOf("note", "date", "time", "language", "attendance", "topics", "experience", "consent"),
            received?.payload?.keys,
        )

        composeRule.runOnIdle { selectedBundle = bundleFor("flight-status") }
        composeRule.waitForIdle()
        composeRule.runOnIdle { selectedBundle = bundleFor("workshop-registration") }
        composeRule.waitForIdle()
        composeRule.onAllNodes(hasSetTextAction())[0].assert(
            SemanticsMatcher.expectValue(androidx.compose.ui.semantics.SemanticsProperties.EditableText, androidx.compose.ui.text.AnnotatedString("")),
        )
    }

    @Test
    fun interactiveQuoteRecalculatesAsTheQuantityAndDiscountChange() {
        composeRule.setContent { LittlePressWidgetSurface(bundleJson = bundleFor("interactive-quote")) }
        // The original price and the total; the saving starts at CNY 0.00.
        composeRule.onAllNodesWithText("CNY 290.00").assertCountEquals(2)
        val quantity = composeRule.onNode(hasSetTextAction() and hasContentDescription("数量, required"))
        quantity.performTextReplacement("20")
        composeRule.onAllNodesWithText("CNY 580.00").assertCountEquals(2)

        composeRule.onNodeWithContentDescription("折扣, required").performClick()
        composeRule.onNodeWithText("九折").performClick()
        composeRule.onNodeWithText("CNY 58.00").assertExists()
        composeRule.onNodeWithText("CNY 522.00").assertExists()

        // An out-of-range quantity says why at the field once; each dependent amount is unavailable.
        quantity.performTextReplacement("0")
        composeRule.onNodeWithText("请输入 1 到 9999 之间的整数。").assertExists()
        composeRule.onAllNodesWithContentDescription("不可用").assertCountEquals(3)
        composeRule.onNodeWithText("CNY 29.00").assertExists()

        quantity.performTextReplacement("20")
        composeRule.onNodeWithText("CNY 522.00").assertExists()
        composeRule.onAllNodesWithContentDescription("不可用").assertCountEquals(0)
    }

    private fun bundleAt(index: Int): String {
        val assetPath = entries[index].getValue("assetPath").toString().trim('"')
        return readAsset(assetPath)
    }

    private fun bundleFor(id: String): String {
        val index = entries.indexOfFirst { it.getValue("id").toString().trim('"') == id }
        check(index >= 0) { "Missing preset $id" }
        return bundleAt(index)
    }

    private fun readAsset(path: String): String = assets.open(path).bufferedReader().use { it.readText() }

    private fun role(role: Role): SemanticsMatcher = SemanticsMatcher.expectValue(
        androidx.compose.ui.semantics.SemanticsProperties.Role,
        role,
    )
}
