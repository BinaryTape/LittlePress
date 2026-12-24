package ai.littlepress.demo

import androidx.activity.ComponentActivity
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollToNodeAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isHeading
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.AfterClass
import org.junit.BeforeClass
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

private val context get() = InstrumentationRegistry.getInstrumentation().targetContext
private val chinese get() = context.resources.configuration.locales[0].language == "zh"
private val language get() = if (chinese) "zh" else "en"
private fun text(english: String, chineseText: String) = if (chinese) chineseText else english
private val done get() = text(" · done", " · 已完成")

private fun ComposeTestRule.status(): String =
    onNodeWithTag("answer-status").fetchSemanticsNode().config[SemanticsProperties.Text].joinToString("") { it.text }

/** A heading the SDK drew, not a section entry or menu item with the same words. */
private fun ComposeTestRule.heading(title: String): SemanticsNodeInteraction =
    onNode(hasText(title) and isHeading(), useUnmergedTree = true)

/** Opens recorded answers and reports from the app's own list of examples. */
@RunWith(AndroidJUnit4::class)
class PlaygroundSampleTest {
    companion object {
        // Before the rule starts the app, which reads this once.
        @JvmStatic @BeforeClass fun showDetails() = showGenerationDetails(true)
        @JvmStatic @AfterClass fun hideDetails() = showGenerationDetails(false)
    }

    @get:Rule val composeRule = createAndroidComposeRule<MainActivity>()

    private val samples = PlaygroundSamples(context)

    @Test
    fun anAnswerPlaysWhenOpenedAndCanBeStoppedAndPlayedAgain() {
        composeRule.openExample("answer/mortgage")
        composeRule.waitForAnswer()
        val heading = text("Equal payments or equal principal?", "等额本息还是等额本金？")
        val updates = samples.answerEvents("mortgage", language).size - 1
        assertTrue(composeRule.status(), composeRule.status().contains(text("1 snapshot · $updates updates", "1 次快照 · $updates 次差量")))
        assertTrue(composeRule.status(), composeRule.status().endsWith(done))
        composeRule.heading(heading).assertIsDisplayed()

        // Played again it starts from nothing, and Stop halts it where it is. The clock stands still
        // in between, so it cannot finish first.
        composeRule.mainClock.autoAdvance = false
        composeRule.onNodeWithTag("answer-play").performClick()
        composeRule.mainClock.advanceTimeByFrame()
        composeRule.onNodeWithTag("answer-stop").assertIsDisplayed().performClick()
        composeRule.mainClock.advanceTimeByFrame()
        composeRule.onNodeWithTag("answer-play").assertIsDisplayed()
        val stopped = composeRule.status()
        assertTrue(stopped, stopped.isNotEmpty() && !stopped.endsWith(done))
        composeRule.mainClock.autoAdvance = true

        // The next answer plays by itself in its place.
        composeRule.onNodeWithTag("next").performClick()
        composeRule.waitUntil(timeoutMillis = 30_000) { composeRule.status().endsWith(done) }
        composeRule.heading(heading).assertDoesNotExist()
    }

    @Test
    fun theAnswerPageRendersHostAuthorizedImagesAndFallback() {
        composeRule.openExample("answer/appblock-host-image")
        composeRule.waitUntil(timeoutMillis = 30_000) { composeRule.status().endsWith(done) }
        // Let the 2.1.0 WebView mount, fetch authorized hotel_lobby WebP, and paint.
        val deadline = System.currentTimeMillis() + 20_000L
        var painted = false
        while (System.currentTimeMillis() < deadline && !painted) {
            Thread.sleep(500)
            composeRule.runOnIdle {
                val root = composeRule.activity.window.decorView
                painted = hasWebViewWithHeight(root)
            }
        }
        assertTrue("Expected 2.1.0 Aegis WebView to render inside Answer screen", painted)
        InstrumentationRegistry.getArguments().getString("captureShot")?.let { name ->
            Thread.sleep(1500)
            val dir = context.getExternalFilesDir("shots") ?: return@let
            dir.mkdirs()
            val bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot() ?: return@let
            java.io.FileOutputStream(java.io.File(dir, name)).use { out ->
                bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, out)
            }
        }
    }

    @Test
    fun theAnswerPageRendersPhysicsCanvasAndScene3dGraph() {
        for ((sampleId, shotPrefix) in listOf(
            "appblock-physics-canvas" to "c26",
            "appblock-scene3d-graph" to "c28",
        )) {
            composeRule.openExample("answer/$sampleId")
            composeRule.waitUntil(timeoutMillis = 30_000) { composeRule.status().endsWith(done) }
            val deadline = System.currentTimeMillis() + 25_000L
            var painted = false
            while (System.currentTimeMillis() < deadline && !painted) {
                Thread.sleep(500)
                composeRule.runOnIdle {
                    painted = hasWebViewWithHeight(composeRule.activity.window.decorView, minPx = 700)
                }
            }
            assertTrue("Expected Aegis WebView to render for $sampleId", painted)
            InstrumentationRegistry.getArguments().getString("captureShotPrefix")?.let { prefix ->
                Thread.sleep(2000)
                val dir = context.getExternalFilesDir("shots") ?: return@let
                dir.mkdirs()
                val shot1 = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
                if (shot1 != null) {
                    java.io.FileOutputStream(java.io.File(dir, "${prefix}-${shotPrefix}.png")).use { out ->
                        shot1.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, out)
                    }
                }
                if (sampleId == "appblock-scene3d-graph") {
                    for (step in 1..2) {
                        InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand(
                            "input swipe 540 820 540 180 350"
                        ).let { pfd -> android.os.ParcelFileDescriptor.AutoCloseInputStream(pfd).use { it.readBytes() } }
                        Thread.sleep(500)
                    }
                    Thread.sleep(1500)
                    val shot2 = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
                    if (shot2 != null) {
                        java.io.FileOutputStream(java.io.File(dir, "${prefix}-${shotPrefix}-graph.png")).use { out ->
                            shot2.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, out)
                        }
                    }
                }
            }
            composeRule.onNodeWithTag("go-back").performClick()
        }
    }

    private fun hasWebViewWithHeight(view: android.view.View, minPx: Int = 150): Boolean {
        if (view is android.webkit.WebView && view.height > minPx) return true
        if (view is android.view.ViewGroup) {
            for (i in 0 until view.childCount) {
                if (hasWebViewWithHeight(view.getChildAt(i), minPx)) return true
            }
        }
        return false
    }

    @Test
    fun theReportPageShowsAReportAndJumpsToASection() {
        composeRule.openExample("report/field-ops-1")
        val report = samples.report("field-ops-1", language)
        composeRule.onNodeWithTag("report-title").assertTextEquals(report.title)
        composeRule.onNodeWithText(report.question!!).assertExists()
        composeRule.onNodeWithText(text("Needs checking", "需要核实")).assertExists()
        report.sections.forEach { composeRule.onNodeWithTag("report-section-${it.id}").assertExists() }
        composeRule.heading(report.sections.first().title).assertExists()

        // The last section's entry scrolls the page until its heading is at the top, or as far as
        // the page goes.
        val last = report.sections.last()
        val viewport = composeRule.onNodeWithTag("report-sample-scroll").getUnclippedBoundsInRoot()
        composeRule.onNodeWithTag("report-section-${last.id}").performScrollTo().performClick()
        composeRule.waitForIdle()
        composeRule.heading(last.title).assertIsDisplayed()
        val top = composeRule.heading(last.title).getUnclippedBoundsInRoot().top
        assertTrue("heading at $top, page from ${viewport.top}", top >= viewport.top - 1.dp && top < viewport.bottom)

        // The second report replaces the first.
        val second = samples.report("marketing-profit-conflict", language)
        composeRule.onNodeWithTag("next").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("report-title").assertTextEquals(second.title)
        second.sections.forEach { composeRule.onNodeWithTag("report-section-${it.id}").assertExists() }
        composeRule.onNodeWithTag("report-section-${last.id}").assertDoesNotExist()
    }
}

/** A recording or report that cannot be read says so on its page, with the way to the next one still there. */
@RunWith(AndroidJUnit4::class)
class PlaygroundSampleErrorTest {
    @get:Rule val composeRule = createAndroidComposeRule<ComponentActivity>()
    private val moves = mutableListOf<Int>()
    private val place = ExamplePlace("", 0, 2) { moves += it }

    /** The packaged files, except [unreadable], which fails as a damaged file would. */
    private fun samplesWithout(unreadable: String) = PlaygroundSamples { path ->
        require(path != unreadable) { "$path is damaged" }
        context.assets.open(path).bufferedReader().use { it.readText() }
    }

    @Test
    fun aDamagedAnswerCanBeLeftForAnother() {
        val samples = samplesWithout("answers/mortgage.$language.json")
        composeRule.setContent { MaterialTheme { AnswerSampleScreen("mortgage", "", place, samples = samples) {} } }
        composeRule.onNodeWithText(text("This answer could not be read.", "无法读取这个回答。")).assertIsDisplayed()
        composeRule.onNodeWithTag("answer-play").assertDoesNotExist()
        composeRule.onNodeWithTag("next").performClick()
        assertEquals(listOf(1), moves)
    }

    @Test
    fun aDamagedReportCanBeLeftForAnother() {
        val samples = samplesWithout("reports/field-ops-1.$language.json")
        composeRule.setContent { MaterialTheme { ReportSampleScreen("field-ops-1", "", place, samples = samples) {} } }
        composeRule.onNodeWithText(text("This report could not be read.", "无法读取这份报告。")).assertIsDisplayed()
        composeRule.onNodeWithTag("next").performClick()
        assertEquals(listOf(1), moves)
    }
}
