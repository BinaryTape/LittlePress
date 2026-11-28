package ai.littlepress.demo

import ai.littlepress.sdk.aegis.AegisPolicy
import ai.littlepress.sdk.aegis.AegisRuntimeReader
import ai.littlepress.sdk.aegis.AegisSourceReader
import ai.littlepress.sdk.aegis.AegisStateBinding
import ai.littlepress.sdk.aegis.AegisStateSnapshot
import ai.littlepress.sdk.aegis.AegisView
import ai.littlepress.sdk.aegis.AegisViewOptions
import ai.littlepress.sdk.export.aegis.AegisArtifactDecoder
import ai.littlepress.sdk.export.aegis.AegisDecodeResult
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.LinearLayout
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import java.util.Collections
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * An `aegis-quickjs-ui` 2.1.0 program starts with its display and Worker served beside the
 * bootstrap (not sent in the launch message), draws, and gets no turns while it is idle.
 */
@RunWith(AndroidJUnit4::class)
class AegisNativeLaunchTest {
    private val runtimeDir = "2.1.0"

    private class FixedState : AegisStateBinding {
        override fun current() = AegisStateSnapshot(0, JsonObject(emptyMap()))
        override fun subscribe(listener: (AegisStateSnapshot) -> Unit) = AutoCloseable { }
        override fun commit(name: String, value: JsonElement, expectedRevision: Long) =
            CompletableFuture.failedFuture<AegisStateSnapshot>(IllegalStateException("read-only"))
    }

    private fun web(view: View): WebView? {
        if (view is WebView) return view
        if (view is ViewGroup) for (i in 0 until view.childCount) web(view.getChildAt(i))?.let { return it }
        return null
    }

    private fun evaluate(scenario: ActivityScenario<MainActivity>, view: AegisView, script: String): String {
        var result = ""
        val read = CountDownLatch(1)
        scenario.onActivity { web(view)!!.evaluateJavascript(script) { result = it; read.countDown() } }
        assertTrue("page answered: $script", read.await(5, TimeUnit.SECONDS))
        return result.trim('"')
    }

    @Test fun aUiProgramLoadsItsDisplayAndWorkerBesideTheBootstrap() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            val statuses = Collections.synchronizedList(mutableListOf<String>())
            val latch = CountDownLatch(1)
            lateinit var view: AegisView
            scenario.onActivity { activity ->
                val context = activity.applicationContext
                val artifactBytes = readPackaged(context, "$runtimeDir/example/projectile-artifact.json", 65536)
                val artifact = (AegisArtifactDecoder.decode(artifactBytes) as AegisDecodeResult.Valid).artifact
                val options = AegisViewOptions(
                    rawArtifact = artifactBytes,
                    policy = AegisPolicy(true, listOf(artifact.runtime), emptySet(), emptySet(), emptySet(), "unavailable"),
                    sourceReader = AegisSourceReader { _, maximum, cancellation ->
                        CompletableFuture.supplyAsync { readPackaged(context, "$runtimeDir/example/projectile.js", maximum, cancellation) }
                    },
                    runtimeReader = AegisRuntimeReader { key, maximum, cancellation ->
                        CompletableFuture.supplyAsync { readPackaged(context, "$runtimeDir/$key", maximum, cancellation) }
                    },
                    state = FixedState(),
                    actions = emptyMap(),
                    onStatus = { status ->
                        statuses += status
                        if (status == "ready" || status.startsWith("failed") || status == "fallback") latch.countDown()
                    },
                )
                val column = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
                activity.setContentView(column)
                view = AegisView(activity, options)
                column.addView(view, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, (420 * activity.resources.displayMetrics.density).toInt()))
            }
            assertTrue("program did not finish starting: $statuses", latch.await(30, TimeUnit.SECONDS))
            assertEquals("ready", statuses.last())
            // The display came from this page's origin; the Worker runs, or there would be no first frame.
            val loaded = evaluate(scenario, view, "performance.getEntriesByType('resource').map(e => new URL(e.name).pathname).join(',')")
            assertTrue("display.js was loaded beside the bootstrap: $loaded", "/display.js" in loaded)
            assertTrue("the program drew", evaluate(scenario, view, "String(document.querySelector('.lp-root')?.childElementCount ?? 0)").toInt() > 0)
            // No heartbeat: once the first layout after the first frame settles, an idle program
            // gets no turns (the heartbeat used to add one a second).
            Thread.sleep(2000)
            val before = evaluate(scenario, view, "String(globalThis.__lpStats?.turns ?? -1)").toInt()
            Thread.sleep(3000)
            assertEquals(before, evaluate(scenario, view, "String(globalThis.__lpStats?.turns ?? -1)").toInt())
            scenario.onActivity { view.controller.dispose() }
        }
    }
}
