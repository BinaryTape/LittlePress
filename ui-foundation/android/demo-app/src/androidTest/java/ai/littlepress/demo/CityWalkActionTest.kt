package ai.littlepress.demo

import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import android.webkit.WebView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Test
import org.junit.runner.RunWith

/** Exercises the real packaged program and Host; no replacement action handler. */
@RunWith(AndroidJUnit4::class)
class CityWalkActionTest {
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()

    private fun nodes(node: AccessibilityNodeInfo?): List<AccessibilityNodeInfo> {
        if (node == null) return emptyList()
        return listOf(node) + (0 until node.childCount).flatMap { nodes(node.getChild(it)) }
    }

    private fun find(text: String, partial: Boolean = false): AccessibilityNodeInfo? =
        nodes(instrumentation.appRoot()).firstOrNull {
            val value = it.text?.toString()?.takeIf { text -> text.isNotEmpty() } ?: it.contentDescription?.toString() ?: ""
            if (partial) value.contains(text, ignoreCase = true) else value.equals(text, ignoreCase = true)
        }

    private fun waitFor(text: String, partial: Boolean = false): AccessibilityNodeInfo {
        val until = SystemClock.uptimeMillis() + 15_000
        do {
            find(text, partial)?.let { return it }
            SystemClock.sleep(100)
        } while (SystemClock.uptimeMillis() < until)
        throw AssertionError("Missing city-walk UI: $text")
    }

    private fun click(text: String) {
        for (attempt in 0 until 6) {
            if (find(text) != null) break
            nodes(instrumentation.appRoot()).filter { it.isScrollable }.forEach { it.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD) }
            SystemClock.sleep(150)
        }
        var node: AccessibilityNodeInfo? = waitFor(text)
        while (node != null && !node.isClickable) node = node.parent
        assertTrue("Action was not accepted: $text", node?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true)
    }

    private fun webView(view: View): WebView? {
        if (view is WebView) return view
        if (view is ViewGroup) for (index in 0 until view.childCount) webView(view.getChildAt(index))?.let { return it }
        return null
    }

    @Test fun confirmedStopSurvivesRetiredProgramAndOldDialogCannotWrite() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            var chinese = false
            scenario.onActivity { chinese = it.resources.configuration.locales[0].language == "zh" }
            fun text(en: String, zh: String) = if (chinese) zh else en
            fun program(script: String) {
                val until = SystemClock.uptimeMillis() + 15_000
                var found = false
                do {
                    scenario.onActivity { activity ->
                        webView(activity.window.decorView)?.let { view ->
                            found = true
                            view.evaluateJavascript(script, null)
                        }
                    }
                    if (!found) SystemClock.sleep(100)
                } while (!found && SystemClock.uptimeMillis() < until)
                assertTrue("Packaged WebView was not mounted", found)
            }
            fun waitProgram(text: String) {
                val until = SystemClock.uptimeMillis() + 15_000
                do {
                    val latch = CountDownLatch(1)
                    var matches = false
                    scenario.onActivity { activity ->
                        webView(activity.window.decorView)?.evaluateJavascript("document.body.innerText.includes('" + text + "')") { value ->
                            matches = value == "true"; latch.countDown()
                        } ?: latch.countDown()
                    }
                    latch.await(2, TimeUnit.SECONDS)
                    if (matches) return
                    SystemClock.sleep(100)
                } while (SystemClock.uptimeMillis() < until)
                throw AssertionError("Missing real program feedback: $text")
            }
            fun open() {
                waitProgram(text("Explore & plan this stop", "查看地点与安排行程"))
                program("document.querySelector('button[aria-label=\"" + text("Explore & plan this stop", "查看地点与安排行程") + "\"]')?.click()")
                // Dialog body text can begin outside the viewport with large fonts.
                waitFor(text("Add to my day", "加入行程"))
            }
            waitFor(text("A day in Kyoto", "京都的一天"))
            click(text("A day in Kyoto", "京都的一天"))
            SystemClock.sleep(1500)
            open()
            click(text("Afternoon", "下午"))
            click(text("Add to my day", "加入行程"))
            waitProgram(text("Planned stops: 1", "已加入: 1"))
            waitProgram(text("Added to your day", "已加入行程"))
            open()
            scenario.onActivity { activity -> checkNotNull(webView(activity.window.decorView)).loadUrl("about:blank") }
            waitFor("Retry")
            assertNull("A retired action left a live confirmation", find(text("Add to my day", "加入行程")))
            click("Retry")
            SystemClock.sleep(1500)
            open()
            click(text("Morning", "上午"))
            click(text("Add to my day", "加入行程"))
            waitProgram(text("Planned stops: 1", "已加入: 1"))
            waitProgram(text("Added to your day", "已加入行程"))
        }
    }

}
