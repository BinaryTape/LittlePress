package ai.littlepress.demo

import android.graphics.Bitmap
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import android.webkit.WebView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Runs both delivered programs through the normal sample list and real WebView. */
@RunWith(AndroidJUnit4::class)
class GameExampleTest {
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private fun nodes(node: AccessibilityNodeInfo?): List<AccessibilityNodeInfo> = if (node == null) emptyList() else listOf(node) + (0 until node.childCount).flatMap { nodes(node.getChild(it)) }
    private fun web(view: View): WebView? {
        if (view is WebView) return view
        if (view is ViewGroup) for (i in 0 until view.childCount) web(view.getChildAt(i))?.let { return it }
        return null
    }
    private fun click(label: String) {
        // Wait out a screen transition first, then look further down, then back up: on a short
        // screen the list may come back scrolled past the control.
        repeat(16) { attempt ->
            var node = nodes(instrumentation.appRoot()).firstOrNull { it.text?.toString() == label || it.contentDescription?.toString() == label }
            if (node != null) {
                while (node != null && !node.isClickable) node = node.parent
                if (node?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true) return
            }
            val scroll = when {
                attempt < 4 -> null
                attempt < 10 -> AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
                else -> AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
            }
            if (scroll != null) nodes(instrumentation.appRoot()).filter { it.isScrollable }.forEach { it.performAction(scroll) }
            SystemClock.sleep(250)
        }
        throw AssertionError("Missing sample control: $label")
    }
    private fun evaluate(scenario: ActivityScenario<MainActivity>, js: String): String {
        val latch = CountDownLatch(1)
        var result = ""
        scenario.onActivity { activity -> web(activity.window.decorView)?.evaluateJavascript(js) { result = it; latch.countDown() } ?: latch.countDown() }
        assertTrue(latch.await(3, TimeUnit.SECONDS))
        return result
    }
    private fun await(scenario: ActivityScenario<MainActivity>, js: String) {
        repeat(150) { if (evaluate(scenario, js) == "true") return; SystemClock.sleep(100) }
        throw AssertionError("Real program did not reach expected state: $js")
    }
    private fun shot(name: String) {
        val root = File(instrumentation.targetContext.getExternalFilesDir(null), "game-evidence").also { it.mkdirs() }
        val bitmap = instrumentation.uiAutomation.takeScreenshot()
        try { File(root, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) } } finally { bitmap.recycle() }
    }
    @Test fun bothGamesRunPauseStartOverAndReenter() {
        for ((id, title) in listOf("neon-breaker" to "Neon Breaker", "snake" to "Snake Garden")) {
            ActivityScenario.launch<MainActivity>(exampleIntent("program/$id")).use { scenario ->
                await(scenario, "!!document.querySelector('.lp-targets button[aria-label=\"${if (id == "snake") "Start / continue" else "Start"}\"]')")
                val start = if (id == "snake") "Start / continue" else "Start"
                // A launched ball is lost in about 1.5 s, and the game then leaves `playing` and has no
                // Pause button. Each call over the WebView bridge can take 500 ms on an emulator with
                // software rendering, so start, sample the pixels twice and pause inside the page.
                evaluate(scenario, """(async () => {
                    window.lpMotion = null;
                    const summary = document.querySelector('.lp-summary'), canvas = document.querySelector('canvas');
                    const press = label => [...document.querySelectorAll('.lp-targets button')].find(b => b.textContent.includes(label))?.click();
                    const sample = () => { const d = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data; let h = 0; for (let i = 0; i < d.length; i += 4) h = (h * 31 + d[i] + d[i + 1] * 7 + d[i + 2] * 13) | 0; return h; };
                    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
                    press('$start');
                    for (let i = 0; i < 50 && !summary.textContent.includes('playing'); i++) await wait(20);
                    const playing = summary.textContent.includes('playing'), before = sample();
                    await wait(400);
                    const moved = before !== sample();
                    press('Pause');
                    window.lpMotion = {playing, moved};
                })()""")
                await(scenario, "!!window.lpMotion")
                assertEquals("The game must start playing", "true", evaluate(scenario, "window.lpMotion.playing"))
                assertEquals("Delivered frames must visibly advance", "true", evaluate(scenario, "window.lpMotion.moved"))
                await(scenario, "document.querySelector('.lp-summary').textContent.includes('paused')")
                val paused = evaluate(scenario, "document.querySelector('canvas').toDataURL()")
                SystemClock.sleep(300)
                assertEquals(paused, evaluate(scenario, "document.querySelector('canvas').toDataURL()"))
                shot("$id-paused")
                click("More")
                click("Start over")
                await(scenario, "document.querySelector('.lp-summary')?.textContent.includes('ready') === true")
                click("Back")
                click(title)
                await(scenario, "document.querySelector('.lp-summary')?.textContent.includes('ready') === true")
                shot("$id-reentered")
            }
        }
    }
}
