package ai.littlepress.demo

import ai.littlepress.sdk.aegis.AegisModuleFailure
import ai.littlepress.sdk.aegis.AegisRuntimeReader
import ai.littlepress.sdk.aegis.AegisView
import ai.littlepress.sdk.aegis.AegisViewOptions
import android.app.Activity
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.widget.FrameLayout
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.IOException
import java.util.Collections
import java.util.concurrent.CompletableFuture

/**
 * A 3D program whose scene module cannot be had: the Host hears which module and why, with the
 * Web host's codes, and the program itself keeps running.
 */
@RunWith(AndroidJUnit4::class)
class AegisModuleFailureTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val statuses = Collections.synchronizedList(ArrayList<String>())
    private val failures = Collections.synchronizedList(ArrayList<AegisModuleFailure>())
    private var scenario: ActivityScenario<MainActivity>? = null

    private fun shell(command: String) = ParcelFileDescriptor.AutoCloseInputStream(
        instrumentation.uiAutomation.executeShellCommand(command)).use { it.readBytes().decodeToString() }
    private fun <T> main(block: () -> T): T { var out: Any? = null; instrumentation.runOnMainSync { out = block() }; @Suppress("UNCHECKED_CAST") return out as T }
    private fun waitFor(ms: Long, done: () -> Boolean): Boolean {
        val until = SystemClock.uptimeMillis() + ms
        while (SystemClock.uptimeMillis() < until) { if (done()) return true; SystemClock.sleep(100) }
        return done()
    }

    private fun activity(): Activity {
        shell("input keyevent KEYCODE_WAKEUP")
        scenario = ActivityScenario.launch(MainActivity::class.java)
        var activity: Activity? = null
        scenario!!.onActivity { activity = it }
        return activity!!
    }

    @Before fun setUp() = forgetVerifiedRuntimes()

    @After fun tearDown() { scenario?.close() }

    /** A ball in a 3D scene, so the page asks for the scene module as soon as it draws. */
    private fun ball(activity: Activity, scene: (CompletableFuture<ByteArray>) -> CompletableFuture<ByteArray>): AegisViewOptions {
        val source = """function App() { return globalThis.React.createElement(Scene3D, { height: 240, orbit: true, label: "A ball" }, """ +
            """globalThis.React.createElement(Sphere, { radius: 0.6, color: "#e8590c" })); }""" +
            "\n;globalThis.__lpMount(typeof App === \"undefined\" ? undefined : App);\n"
        val meta = buildJsonObject {
            put("inputs", JsonObject(emptyMap())); put("outputs", JsonObject(emptyMap())); put("actions", JsonObject(emptyMap()))
            put("state", buildJsonObject { put("revision", JsonPrimitive(0)); put("inputs", JsonObject(emptyMap())) })
        }
        val options = uiProgramOptions(activity, UiProgram("ball", source.toByteArray(), meta)) {}
        val packaged = options.runtimeReader
        return options.copy(
            runtimeReader = AegisRuntimeReader { key, max, cancellation ->
                val read = packaged.read(key, max, cancellation).toCompletableFuture()
                if (key == "scene3d.js") scene(read) else read
            },
            onStatus = { statuses.add(it) },
            onModuleFailure = { failures.add(it) },
        )
    }

    private fun show(scene: (CompletableFuture<ByteArray>) -> CompletableFuture<ByteArray>): android.widget.ScrollView {
        val activity = activity()
        return main {
            val view = AegisView(activity, ball(activity, scene))
            val container = android.widget.LinearLayout(activity).apply {
                orientation = android.widget.LinearLayout.VERTICAL
                addView(view, android.widget.LinearLayout.LayoutParams(-1, -2))
                addView(android.view.View(activity), android.widget.LinearLayout.LayoutParams(-1, 2400))
            }
            android.widget.ScrollView(activity).apply {
                fitsSystemWindows = true
                addView(container, FrameLayout.LayoutParams(-1, -2))
                activity.setContentView(this)
            }
        }
    }

    @Test fun aMissingSceneModuleIsReportedAndTheProgramKeepsRunning() {
        val scrollView = show { CompletableFuture.failedFuture(IOException("not packaged")) }
        assertTrue("failures: $failures", waitFor(15_000) { failures.isNotEmpty() })
        assertEquals(AegisModuleFailure("scene3d.js", "asset_read_failed"), failures.first())
        assertTrue("statuses: $statuses", waitFor(15_000) { "ready" in statuses })
        assertTrue("statuses: $statuses", statuses.none { it.startsWith("failed") })
        // Even with `orbit: true`, a failed 3D module must not block outer vertical scrolling.
        // Start the swipe inside the actual rendered `<lp-scene3d>` placeholder box.
        var bounds = ""
        assertTrue("Expected failed Scene3D placeholder rect, got $bounds", waitFor(10_000) {
            bounds = evaluate(scrollView, """
                (() => {
                  const s = document.querySelector('lp-scene3d[orbit]');
                  const note = s?.querySelector(':scope > .lp-scene-note');
                  const r = s?.getBoundingClientRect();
                  return note && r && r.width > 50 && r.height > 50
                    ? [r.left, r.top, r.width, r.height, window.devicePixelRatio] : null;
                })()
            """.trimIndent())
            bounds.startsWith("[")
        })
        SystemClock.sleep(300)
        val arr = org.json.JSONArray(bounds)
        val location = IntArray(2)
        var display = 0
        main {
            val web = checkNotNull(findWebView(scrollView))
            web.getLocationOnScreen(location)
            display = web.display.displayId
        }
        val density = arr.getDouble(4)
        val x = (location[0] + (arr.getDouble(0) + arr.getDouble(2) * 0.5) * density).toInt()
        val startY = (location[1] + (arr.getDouble(1) + arr.getDouble(3) * 0.65) * density).toInt()
        val endY = (location[1] + (arr.getDouble(1) + arr.getDouble(3) * 0.1) * density).toInt().coerceAtLeast(80)
        shell("input -d $display swipe $x $startY $x $endY 400")
        assertTrue("Expected swipe inside failed orbit Scene3D ($bounds) to scroll (scrollY=${main { scrollView.scrollY }})",
            waitFor(3_000) { main { scrollView.scrollY } > 100 })
    }

    private fun findWebView(view: android.view.View): android.webkit.WebView? {
        if (view is android.webkit.WebView) return view
        if (view is android.view.ViewGroup) {
            for (i in 0 until view.childCount) findWebView(view.getChildAt(i))?.let { return it }
        }
        return null
    }

    private fun evaluate(root: android.view.View, script: String): String {
        val latch = java.util.concurrent.CountDownLatch(1)
        var out = ""
        instrumentation.runOnMainSync {
            val web = findWebView(root)
            if (web == null) latch.countDown()
            else web.evaluateJavascript(script) { out = it; latch.countDown() }
        }
        check(latch.await(5, java.util.concurrent.TimeUnit.SECONDS))
        return out
    }

    @Test fun anAlteredSceneModuleIsReportedAsAHashMismatch() {
        show { read -> read.thenApply { bytes -> bytes.copyOf().also { it[0] = (it[0] + 1).toByte() } } }
        assertTrue("failures: $failures", waitFor(15_000) { failures.isNotEmpty() })
        assertEquals(AegisModuleFailure("scene3d.js", "asset_hash_mismatch"), failures.first())
        assertTrue("statuses: $statuses", statuses.none { it.startsWith("failed") })
    }
}
