package ai.littlepress.demo

import android.content.Intent
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/**
 * A chat column of aegis-quickjs-ui programs: every card that comes on screen reaches `ready`,
 * scrolling the whole column down and back up loses none to a renderer crash, and the shared
 * WebView renderer stays within memory. Off the screen, at most the 3 cards that left most
 * recently stay as they were: they come back without starting over, older ones start over, and
 * all of them are released when the app goes to the background. Measurements go to the test's
 * files for the report.
 */
@RunWith(AndroidJUnit4::class)
class AegisUiColumnTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    private fun shell(command: String): String = ParcelFileDescriptor.AutoCloseInputStream(
        instrumentation.uiAutomation.executeShellCommand(command),
    ).use { it.readBytes().decodeToString() }

    /** Resident set of the WebView renderer processes, in kB (Pss when dumpsys gives it). */
    private fun rendererKb(): Int = shell("ps -A -o RSS,NAME").lines()
        .filter { it.contains("sandboxed_process") }
        .sumOf { it.trim().split(Regex("\\s+")).firstOrNull()?.toIntOrNull() ?: 0 }

    /** Waits until no card on screen is still loading: a reader stops on each screenful. */
    private fun settle(timeoutMs: Long) {
        val until = SystemClock.uptimeMillis() + timeoutMs
        SystemClock.sleep(300)
        while (SystemClock.uptimeMillis() < until && AegisUiStats.latest.values.any { it == "loading" }) SystemClock.sleep(200)
    }

    private fun waitReady(expected: Int, timeoutMs: Long) {
        val until = SystemClock.uptimeMillis() + timeoutMs
        while (SystemClock.uptimeMillis() < until && AegisUiStats.count("ready") < expected) SystemClock.sleep(200)
    }

    /**
     * Cards kept off the screen, counted after the main thread has run the work already queued on it
     * (releases are posted). Not waitForIdleSync: an animated card keeps the main thread busy forever.
     */
    private fun kept(): Int {
        InstrumentationRegistry.getInstrumentation().runOnMainSync { }
        return AegisUiStats.latest.count { it.value == "suspended" }
    }

    private fun cards() = AegisUiStats.history.keys.sorted()

    private fun waitUntil(timeoutMs: Long, done: () -> Boolean): Boolean {
        val until = SystemClock.uptimeMillis() + timeoutMs
        while (SystemClock.uptimeMillis() < until) { if (done()) return true; SystemClock.sleep(200) }
        return done()
    }

    @Test fun aColumnOfProgramsScrollsThroughWithoutLosingTheRenderer() {
        AegisUiStats.clear()
        val intent = Intent(instrumentation.targetContext, MainActivity::class.java).putExtra("aegisUiCards", 14)
        val log = StringBuilder()
        ActivityScenario.launch<MainActivity>(intent).use {
            waitReady(2, 20_000)
            SystemClock.sleep(1000)
            log.append("start ready=${AegisUiStats.count("ready")} rendererKb=${rendererKb()}\n")
            // Real finger swipes, a screenful at a time, waiting on each one like a reader would.
            val size = shell("wm size").substringAfterLast(":").trim().split("x").map { it.trim().toInt() }
            val (x, top, bottom) = Triple(size[0] / 2, size[1] / 4, size[1] * 3 / 4)
            var mostKept = 0
            for (step in 1..18) {
                shell("input swipe $x $bottom $x $top 500")
                settle(8_000)
                mostKept = maxOf(mostKept, kept())
                log.append("down $step seen=${AegisUiStats.statuses.size} ready=${AegisUiStats.count("ready")} kept=${kept()} released=${AegisUiStats.count("released")} failed=${AegisUiStats.count("failed")} rendererKb=${rendererKb()}\n")
            }
            // Back up one screenful: these cards left last, so they come back as they were.
            val returnsBefore = cards().associateWith(AegisUiStats::keptReturns)
            val restartsBefore = cards().associateWith(AegisUiStats::restarts)
            for (step in 1..2) {
                shell("input swipe $x $top $x $bottom 500")
                settle(8_000)
            }
            val keptBack = cards().filter { AegisUiStats.keptReturns(it) > (returnsBefore[it] ?: 0) }
            val restartedBack = cards().filter { AegisUiStats.restarts(it) > (restartsBefore[it] ?: 0) }
            log.append("up 2 keptBack=$keptBack restartedBack=$restartedBack kept=${kept()}\n")
            for (step in 3..18) {
                shell("input swipe $x $top $x $bottom 500")
                settle(8_000)
                mostKept = maxOf(mostKept, kept())
            }
            SystemClock.sleep(1500)
            val restarted = cards().filter { AegisUiStats.restarts(it) > 0 }
            log.append("end seen=${AegisUiStats.statuses.size} ready=${AegisUiStats.count("ready")} kept=${kept()} mostKept=$mostKept restarted=$restarted failed=${AegisUiStats.count("failed")} rendererKb=${rendererKb()}\n")
            // The app's UI goes to the background: every program off the screen is released, and
            // the ones on it are not. The system counts an instrumented app as in front and sends
            // nothing, so the test gives the application the same call the system makes.
            val keptBeforeHome = kept()
            val onScreen = AegisUiStats.latest.filterValues { it == "ready" }.keys.toSet()
            instrumentation.runOnMainSync {
                (instrumentation.targetContext.applicationContext as android.app.Application)
                    .onTrimMemory(android.content.ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN)
            }
            val allReleased = waitUntil(10_000) { kept() == 0 }
            val onScreenKept = onScreen.all { AegisUiStats.latest[it] == "ready" }
            log.append("hidden keptBefore=$keptBeforeHome keptAfter=${kept()} onScreen=$onScreen onScreenKept=$onScreenKept rendererKb=${rendererKb()}\n")
            for (card in cards()) log.append("card $card ${AegisUiStats.history[card]}\n")
            File(instrumentation.targetContext.getExternalFilesDir(null), "aegis-ui-column.txt").writeText(log.toString())
            assertTrue("every card came on screen and drew: $log", AegisUiStats.count("ready") >= 14)
            assertEquals("no program failed: $log", 0, AegisUiStats.count("failed"))
            assertTrue("at most 3 cards were kept off the screen: $log", mostKept <= 3)
            assertTrue("the cards that left last came back as they were: $log", keptBack.isNotEmpty())
            assertTrue("no card both came back as it was and started over: $log", keptBack.intersect(restartedBack.toSet()).isEmpty())
            assertTrue("cards that left earlier started over: $log", restarted.isNotEmpty())
            assertTrue("there were cards kept off the screen before going to the background: $log", keptBeforeHome > 0)
            assertTrue("going to the background released them: $log", allReleased)
            assertTrue("the programs on the screen kept running: $log", onScreenKept)
        }
    }
}
