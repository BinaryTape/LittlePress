package ai.littlepress.demo

import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import android.graphics.Bitmap
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/** Exercises the normal packaged preset, Compose semantics and the demo Host receipt. */
@RunWith(AndroidJUnit4::class)
class WidgetActionFeedbackTest {
    @get:Rule val composeRule = createAndroidComposeRule<MainActivity>()

    @Test fun lostResponseQueriesReceiptWithoutExecutingAnotherAction() {
        composeRule.onNodeWithContentDescription("Open Flight status").performClick()
        composeRule.onNodeWithText("Simulate a lost action response")
            .assertExists().performScrollTo().performClick()
        val trigger = composeRule.onNodeWithText("Open boarding pass")
        trigger.performScrollTo().performClick()
        composeRule.onNodeWithText("Done").performClick()
        composeRule.waitUntil(5000) { composeRule.onAllNodesWithText("Check result").fetchSemanticsNodes().isNotEmpty() }
        val query = composeRule.onNodeWithText("Check result")
        query.performScrollTo()
        trigger.assertIsNotEnabled()
        query.assertHeightIsAtLeast(48.dp)
        capture("android-unknown.png")
        query.performClick()
        composeRule.waitUntil(5000) { composeRule.onAllNodesWithText("The demo Host recorded this action.").fetchSemanticsNodes().isNotEmpty() }
        composeRule.onNodeWithText("Check result").assertDoesNotExist()
        trigger.assertIsEnabled()
        composeRule.onNodeWithText("Done").assertDoesNotExist()
        capture("android-recovered.png")
    }

    private fun capture(name: String) {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val file = File(instrumentation.targetContext.cacheDir, name)
        val bitmap = instrumentation.uiAutomation.takeScreenshot()
        file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }
}
