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

/** Opens the picker, scrolled into view first, and chooses [title]. */
private fun ComposeTestRule.choose(picker: String, title: String) {
    onNodeWithTag(picker).performScrollTo().performClick()
    onNodeWithText(title).performClick()
    waitForIdle()
}

/** A heading the SDK drew, not a section entry or menu item with the same words. */
private fun ComposeTestRule.heading(title: String): SemanticsNodeInteraction =
    onNode(hasText(title) and isHeading(), useUnmergedTree = true)

/** Opens the Answer and Report pages from the app's regular sample list. */
@RunWith(AndroidJUnit4::class)
class PlaygroundSampleTest {
    @get:Rule val composeRule = createAndroidComposeRule<MainActivity>()

    private val samples = PlaygroundSamples(context)

    private fun open(page: PlaygroundPage) {
        // On a short screen the entry is below the fold.
        val entry = hasContentDescription("Open ${text(page.english, page.chinese)}")
        composeRule.onNode(hasScrollToNodeAction()).performScrollToNode(entry)
        composeRule.onNode(entry).performClick()
        composeRule.waitForIdle()
    }

    @Test
    fun theAnswerPageStreamsTheAnswerWhenPlayed() {
        open(PlaygroundPage.ANSWER)
        // As on the web page, nothing is drawn before Play.
        val heading = text("Equal payments or equal principal?", "等额本息还是等额本金？")
        composeRule.heading(heading).assertDoesNotExist()
        assertEquals("", composeRule.status())

        // Stop halts a playback where it is. The clock stands still, so it cannot finish first.
        composeRule.mainClock.autoAdvance = false
        composeRule.onNodeWithTag("answer-play").performClick()
        composeRule.mainClock.advanceTimeByFrame()
        composeRule.onNodeWithTag("answer-stop").assertIsDisplayed().performClick()
        composeRule.mainClock.advanceTimeByFrame()
        composeRule.onNodeWithTag("answer-play").assertIsDisplayed()
        val stopped = composeRule.status()
        assertTrue(stopped, stopped.isNotEmpty() && !stopped.endsWith(done))
        composeRule.mainClock.autoAdvance = true

        // Play streams the answer in from the start, to the end.
        composeRule.onNodeWithTag("answer-play").performClick()
        composeRule.waitUntil(timeoutMillis = 30_000) { composeRule.status().endsWith(done) }
        val updates = samples.answerEvents("mortgage", language).size - 1
        assertTrue(composeRule.status(), composeRule.status().contains(text("1 snapshot · $updates updates", "1 次快照 · $updates 次差量")))
        composeRule.heading(heading).assertIsDisplayed()
        composeRule.onNodeWithTag("answer-play").assertIsDisplayed()

        // Another sample starts empty again.
        composeRule.choose("answer-sample-picker", samples.answerSamples().first { it.id == "dedupe" }.title.text(chinese))
        composeRule.heading(heading).assertDoesNotExist()
        assertEquals("", composeRule.status())
    }

    @Test
    fun theAnswerPageRendersHostAuthorizedImagesAndFallback() {
        open(PlaygroundPage.ANSWER)
        composeRule.choose(
            "answer-sample-picker",
            samples.answerSamples().first { it.id == "appblock-host-image" }.title.text(chinese),
        )
        composeRule.onNodeWithTag("answer-play").performClick()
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
        open(PlaygroundPage.ANSWER)
        for ((sampleId, shotPrefix) in listOf(
            "appblock-physics-canvas" to "c26",
            "appblock-scene3d-graph" to "c28",
        )) {
            composeRule.choose(
                "answer-sample-picker",
                samples.answerSamples().first { it.id == sampleId }.title.text(chinese),
            )
            composeRule.onNodeWithTag("answer-play").performClick()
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
        open(PlaygroundPage.REPORT)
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
        composeRule.choose("report-sample-picker", samples.reportSamples()[1].title.text(chinese))
        composeRule.onNodeWithTag("report-title").assertTextEquals(second.title)
        second.sections.forEach { composeRule.onNodeWithTag("report-section-${it.id}").assertExists() }
        composeRule.onNodeWithTag("report-section-${last.id}").assertDoesNotExist()
    }
}

/** A sample that cannot be read leaves the picker working, and the next sample clears the error. */
@RunWith(AndroidJUnit4::class)
class PlaygroundSampleErrorTest {
    @get:Rule val composeRule = createAndroidComposeRule<ComponentActivity>()

    /** The packaged files, except [unreadable], which fails as a damaged file would. */
    private fun samplesWithout(unreadable: String) = PlaygroundSamples { path ->
        require(path != unreadable) { "$path is damaged" }
        context.assets.open(path).bufferedReader().use { it.readText() }
    }

    @Test
    fun aDamagedAnswerSampleCanBeLeftForAnother() {
        val samples = samplesWithout("answers/mortgage.$language.json")
        composeRule.setContent { MaterialTheme { AnswerSampleScreen(ThemeMode.LIGHT, {}, samples) {} } }
        composeRule.onNodeWithText(text("This sample could not be read.", "无法读取这个样例。")).assertIsDisplayed()
        composeRule.onNodeWithTag("answer-play").assertIsNotEnabled()

        composeRule.choose("answer-sample-picker", samples.answerSamples().first { it.id == "dedupe" }.title.text(chinese))
        composeRule.onNodeWithText(text("This sample could not be read.", "无法读取这个样例。")).assertDoesNotExist()
        composeRule.onNodeWithTag("answer-play").assertIsEnabled().performClick()
        composeRule.waitUntil(timeoutMillis = 30_000) { composeRule.status().endsWith(done) }
    }

    @Test
    fun aDamagedReportCanBeLeftForAnother() {
        val samples = samplesWithout("reports/field-ops-1.$language.json")
        composeRule.setContent { MaterialTheme { ReportSampleScreen(ThemeMode.LIGHT, {}, samples) {} } }
        composeRule.onNodeWithText(text("This report could not be read.", "无法读取这份报告。")).assertIsDisplayed()

        composeRule.choose("report-sample-picker", samples.reportSamples()[1].title.text(chinese))
        composeRule.onNodeWithText(text("This report could not be read.", "无法读取这份报告。")).assertDoesNotExist()
        composeRule.onNodeWithTag("report-title").assertTextEquals(samples.report("marketing-profit-conflict", language).title)
    }
}
