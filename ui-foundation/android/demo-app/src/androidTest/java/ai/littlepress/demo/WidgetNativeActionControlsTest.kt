package ai.littlepress.demo

import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import ai.littlepress.sdk.export.*
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.TextLayoutResult
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.InputMode
import androidx.compose.ui.input.InputModeManager
import androidx.compose.ui.platform.LocalInputModeManager
import androidx.test.ext.junit.runners.AndroidJUnit4
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class WidgetNativeActionControlsTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private fun bundle(root: String) = """{"surface_id":"test","catalog":{"id":"base"},
      "protocol":{"version":"v1.0","schema":"agent_to_renderer","schema_commit":"05437cb7283a5f6e09eec4c4cd627d3f88072e48","media_type":"application/a2ui+json"},
      "messages":[{"version":"v1.0","createSurface":{"surfaceId":"test","catalogId":"base","components":$root,"dataModel":{"data":{"note":"Draft"}}}}]}"""
    private val action = """{"event":{"name":"ticket.create","context":{"note":{"path":"/data/note"}}}}"""

    @Test fun inputSurvivesPendingAndKeyboardQueryFocusMovesToResult() {
        val completion = CompletableFuture<ActionOutcome>()
        val query = CompletableFuture<ActionOutcome>()
        var calls = 0
        lateinit var inputModes: InputModeManager
        val bundle = bundle("""[{"id":"root","component":"lp.stack","children":["note","send"]},
          {"id":"note","component":"lp.input-field","label":"Note","valuePath":"/data/note"},
          {"id":"send","component":"lp.button","label":"Send","tapAction":$action}]""")
        rule.setContent {
            inputModes = LocalInputModeManager.current
            LittlePressWidgetSurface(bundleJson = bundle, actionHandler = object : WidgetActionHandler {
                override fun canHandle(action: WidgetAction) = true
                override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> { calls++; return completion }
                override fun canQuery(invocation: WidgetActionInvocation) = true
                override fun query(invocation: WidgetActionInvocation) = query
            })
        }
        rule.onNodeWithText("Send").performClick()
        rule.onNodeWithText("Working…").assertExists()
        rule.onNode(hasSetTextAction()).performTextReplacement("Changed during execution")
        rule.runOnIdle { completion.complete(ActionOutcome.Unknown) }
        val check = rule.onNodeWithText("Check result")
        rule.runOnIdle { inputModes.requestInputMode(InputMode.Keyboard) }
        check.performSemanticsAction(SemanticsActions.RequestFocus) { it() }
        check.assertIsFocused()
        check.performKeyInput { pressKey(Key.Enter) }
        rule.onNodeWithText("Checking the original operation…").assertExists()
        rule.runOnIdle { query.complete(ActionOutcome.Succeeded("Saved original draft")) }
        rule.onNodeWithText("Saved original draft").assertIsFocused()
        rule.onNode(hasSetTextAction()).assertTextContains("Changed during execution")
        rule.runOnIdle { assertEquals(1, calls) }
    }

    @Test fun listAndFormUseTheSameRecoveryWithoutClearingInputs() {
        var calls = 0
        val bundle = bundle("""[{"id":"root","component":"lp.stack","children":["row","form"]},
          {"id":"row","component":"lp.list-row","title":"Open item","tapAction":$action},
          {"id":"form","component":"lp.form","submitLabel":"Submit note","children":["note"],"submitAction":$action},
          {"id":"note","component":"lp.input-field","label":"Note","valuePath":"/data/note"}]""")
        rule.setContent { LittlePressWidgetSurface(bundleJson = bundle, actionHandler = object : WidgetActionHandler {
            override fun canHandle(action: WidgetAction) = true
            override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> { calls++; return CompletableFuture.completedFuture(ActionOutcome.Unknown) }
            override fun canQuery(invocation: WidgetActionInvocation) = true
            override fun query(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> = CompletableFuture.completedFuture(ActionOutcome.Succeeded("Confirmed"))
        }) }
        rule.onNodeWithText("Open item").performClick()
        rule.onNodeWithText("Open item").assertIsNotEnabled()
        rule.onNodeWithText("Check result").performClick()
        rule.onNodeWithText("Open item").assertIsEnabled()
        rule.onNode(hasSetTextAction()).performTextReplacement("Keep this note")
        rule.onNodeWithText("Submit note").performClick()
        rule.onNode(hasSetTextAction()).assertTextContains("Keep this note")
        rule.onNodeWithText("Check result").performClick()
        rule.onAllNodesWithText("Confirmed").assertCountEquals(2)
        rule.runOnIdle { assertEquals(2, calls) }
    }

    @Test fun longCjkAndGermanFeedbackReflowsWithoutClipping() {
        val chinese = "记录已经保存。原来的备注和行程保持不变，您可以继续查看其他内容。".repeat(3)
        val german = "Die Änderung wurde nicht gespeichert. Bitte prüfen Sie die Berechtigung für diesen Datensatz und versuchen Sie es später erneut."
        val bundle = bundle("""[{"id":"root","component":"lp.stack","children":["save","reserve"]},
          {"id":"save","component":"lp.button","label":"保存记录","tapAction":$action},
          {"id":"reserve","component":"lp.button","label":"予約を確認","tapAction":$action}]""")
        rule.setContent {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                LittlePressWidgetSurface(bundleJson = bundle, actionHandler = object : WidgetActionHandler {
                    override fun canHandle(action: WidgetAction) = true
                    override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> =
                        CompletableFuture.completedFuture(if (invocation.action.componentId == "save") ActionOutcome.Succeeded(chinese)
                        else ActionOutcome.Failed("denied", german, false))
                })
            }
        }
        rule.onNodeWithText("保存记录").performScrollTo().performClick()
        rule.onNodeWithText("予約を確認").performScrollTo().assertIsEnabled().performClick()
        for (message in listOf(chinese, german)) {
            val result = rule.onNodeWithText(message).performScrollTo().assertIsDisplayed()
            val layouts = mutableListOf<TextLayoutResult>()
            result.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layouts) }
            assertTrue("The full feedback must expose its text layout", layouts.isNotEmpty())
            layouts.forEach { assertFalse("Feedback must wrap without ellipsis or clipping", it.hasVisualOverflow) }
        }
        rule.onNodeWithText("予約を確認").assertIsNotEnabled()
    }

    @Test fun newFeedbackModePreservesNaturalWidthOfHorizontalButtons() {
        val bundle = bundle("""[{"id":"root","component":"lp.action-row","wrap":true,"children":["one","two"]},
          {"id":"one","component":"lp.button","label":"One","tapAction":$action},
          {"id":"two","component":"lp.button","label":"Two","tapAction":$action}]""")
        rule.setContent { LittlePressWidgetSurface(bundleJson = bundle, actionHandler = object : WidgetActionHandler {
            override fun canHandle(action: WidgetAction) = false
            override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> = CompletableFuture.completedFuture(ActionOutcome.Unknown)
        }) }
        val one = rule.onNodeWithText("One").fetchSemanticsNode().boundsInRoot
        val two = rule.onNodeWithText("Two").fetchSemanticsNode().boundsInRoot
        assertEquals(one.top, two.top, 1f)
    }
}
