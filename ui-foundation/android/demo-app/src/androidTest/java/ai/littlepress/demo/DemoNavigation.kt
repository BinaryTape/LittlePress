package ai.littlepress.demo

import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick

/** The app opens on Chat; the packaged samples are one step away in the side menu. */
internal fun ComposeTestRule.openExamples() {
    onNodeWithTag("open-menu").performClick()
    onNodeWithTag("menu-examples").performClick()
    waitForIdle()
}
