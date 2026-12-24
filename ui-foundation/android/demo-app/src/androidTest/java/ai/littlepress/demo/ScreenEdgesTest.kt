package ai.littlepress.demo

import android.content.pm.ActivityInfo
import android.os.Build
import android.view.View
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The app fills the screen, behind the system bars and past the camera cutout. Android 15 and later
 * see to that themselves, so this can only fail on a phone with an older version.
 */
@RunWith(AndroidJUnit4::class)
@SdkSuppress(minSdkVersion = Build.VERSION_CODES.R)
class ScreenEdgesTest {
    @get:Rule val composeRule = createAndroidComposeRule<MainActivity>()

    @Test
    fun theAppFillsThePortraitScreen() = fillsTheScreen(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT)

    @Test
    fun theAppFillsTheLandscapeScreenAndItsButtonsStayClearOfTheCutout() {
        fillsTheScreen(ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE)
        val activity = composeRule.activity
        val cutout = activity.windowManager.currentWindowMetrics.windowInsets.displayCutout?.safeInsetLeft ?: 0
        val menu = composeRule.onNodeWithTag("open-menu").getBoundsInRoot()
        assertTrue("the menu button starts at ${menu.left}", menu.left >= (cutout / activity.resources.displayMetrics.density).dp)
    }

    private fun fillsTheScreen(orientation: Int) {
        val activity = composeRule.activity
        val content = activity.findViewById<View>(android.R.id.content)
        val landscape = orientation == ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
        activity.requestedOrientation = orientation
        composeRule.waitUntil(5_000) { (content.width > content.height) == landscape }
        composeRule.waitForIdle()
        val screen = activity.windowManager.maximumWindowMetrics.bounds
        assertEquals(screen.width() to screen.height(), content.width to content.height)
    }
}
