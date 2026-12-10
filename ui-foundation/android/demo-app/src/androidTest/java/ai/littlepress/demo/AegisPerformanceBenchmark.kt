package ai.littlepress.demo

import ai.littlepress.sdk.aegis.AegisAction
import ai.littlepress.sdk.aegis.AegisActionOutcome
import ai.littlepress.sdk.aegis.AegisConsequence
import ai.littlepress.sdk.aegis.AegisPolicy
import ai.littlepress.sdk.aegis.AegisPrewarm
import ai.littlepress.sdk.aegis.AegisRuntimeReader
import ai.littlepress.sdk.aegis.AegisSourceReader
import ai.littlepress.sdk.aegis.AegisView
import ai.littlepress.sdk.aegis.AegisViewOptions
import ai.littlepress.sdk.export.aegis.AegisArtifactDecoder
import ai.littlepress.sdk.export.aegis.AegisDecodeResult
import ai.littlepress.sdk.export.aegis.AegisRuntimeDecoder
import ai.littlepress.sdk.export.aegis.AegisRuntimeLimits
import android.content.Context
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.util.Log
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Measures the delivered city-walk program in real WebViews: time to first frame per instance,
 * memory of the app and the WebView renderer as instances accumulate, and scrolling frame times.
 * Results go to logcat (tag AegisPerf) and to files/aegis-perf/<run>.json on the device.
 */
@RunWith(AndroidJUnit4::class)
class AegisPerformanceBenchmark {
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private val pkg = "ai.littlepress.demo"

    private fun shell(command: String): String {
        val fd: ParcelFileDescriptor = instrumentation.uiAutomation.executeShellCommand(command)
        return ParcelFileDescriptor.AutoCloseInputStream(fd).bufferedReader().use { it.readText() }
    }

    /** Total PSS in KiB of the app process and of the WebView renderer processes. */
    private fun memory(): Pair<Int, Int> {
        val app = Regex("TOTAL PSS:\\s+(\\d+)").find(shell("dumpsys meminfo $pkg"))?.groupValues?.get(1)?.toInt() ?: -1
        val all = shell("dumpsys meminfo")
        // Read only the per-process PSS section; RSS and OOM sections list the same processes again.
        val pss = all.substringAfter("Total PSS by process:").substringBefore("Total PSS by OOM")
        val renderer = Regex("([\\d,]+)K: \\S*sandboxed_process\\S*").findAll(pss)
            .sumOf { it.groupValues[1].replace(",", "").toInt() }
        return app to renderer
    }

    private fun options(context: Context, onStatus: (String) -> Unit): AegisViewOptions {
        val artifactBytes = readPackaged(context, "example/city-walk-artifact.json", 65536)
        val artifact = (AegisArtifactDecoder.decode(artifactBytes) as AegisDecodeResult.Valid).artifact
        val state = AegisRuntimeDecoder.decodeState(readPackaged(context, "example/city-walk-state.json", AegisRuntimeLimits.messageBytes))
        val selection = DemoSelection(decodeDemoAegisSeed(state))
        return AegisViewOptions(
            rawArtifact = artifactBytes,
            policy = AegisPolicy(true, listOf(artifact.runtime), setOf("place.plan"), setOf("place.plan"), emptySet(), "unavailable"),
            sourceReader = AegisSourceReader { _, maximum, cancellation ->
                CompletableFuture.supplyAsync { readPackaged(context, "example/city-walk.js", maximum, cancellation) }
            },
            runtimeReader = AegisRuntimeReader { key, maximum, cancellation ->
                CompletableFuture.supplyAsync { readPackaged(context, key, maximum, cancellation) }
            },
            state = selection,
            actions = mapOf("place.plan" to AegisAction(
                consequence = AegisConsequence.None, decode = { it }, authorize = { true },
                handle = { CompletableFuture.completedFuture(AegisActionOutcome.Cancelled) },
            )),
            onStatus = onStatus,
        )
    }

    private class Run(val index: Int, val created: Long) { @Volatile var ready = -1L; @Volatile var status = "" }

    @Test fun firstFrameMemoryAndScroll() {
        val count = InstrumentationRegistry.getArguments().getString("instances")?.toInt() ?: 10
        val label = InstrumentationRegistry.getArguments().getString("label") ?: "baseline"
        // warmWebView=false leaves WebView start-up to the first program; prewarm=true asks the SDK to prepare.
        val warmWebView = InstrumentationRegistry.getArguments().getString("warmWebView") != "false"
        val prewarm = InstrumentationRegistry.getArguments().getString("prewarm") == "true"
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            SystemClock.sleep(1500)
            lateinit var column: LinearLayout
            lateinit var scroll: ScrollView
            var webViewCtorMs = 0.0
            scenario.onActivity { activity ->
                // Cost of the very first WebView in this process (loads the WebView provider).
                if (warmWebView) {
                    val start = SystemClock.elapsedRealtimeNanos()
                    WebView(activity).destroy()
                    webViewCtorMs = (SystemClock.elapsedRealtimeNanos() - start) / 1e6
                }
                if (prewarm) {
                    val context = activity.applicationContext
                    val artifact = (AegisArtifactDecoder.decode(readPackaged(context, "example/city-walk-artifact.json", 65536)) as AegisDecodeResult.Valid).artifact
                    AegisPrewarm.prepare(context, artifact.runtime, AegisRuntimeReader { key, maximum, cancellation ->
                        CompletableFuture.supplyAsync { readPackaged(context, key, maximum, cancellation) }
                    })
                }
                column = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
                scroll = ScrollView(activity).apply { addView(column) }
                activity.setContentView(scroll)
            }
            // A Host would prepare when the conversation opens; the program arrives a moment later.
            SystemClock.sleep(if (prewarm) 3000 else 1000)
            val baseline = memory()
            val density = instrumentation.targetContext.resources.displayMetrics.density
            val runs = mutableListOf<Run>()
            val rows = mutableListOf<String>()
            val placeholder = InstrumentationRegistry.getArguments().getString("mode") == "placeholder"
            if (placeholder) scenario.onActivity { activity ->
                // Control: same list geometry without WebViews, to separate emulator cost from program cost.
                repeat(count) { i ->
                    column.addView(android.widget.TextView(activity).apply { text = "Placeholder $i"; setBackgroundColor(0xFFEFEFEF.toInt()) },
                        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, (280 * density).toInt()))
                }
            }
            for (i in 0 until if (placeholder) 0 else count) {
                val latch = CountDownLatch(1)
                lateinit var run: Run
                scenario.onActivity { activity ->
                    run = Run(i, SystemClock.elapsedRealtime())
                    val view = AegisView(activity, options(activity.applicationContext) { status ->
                        run.status = status
                        if (status == "ready" && run.ready < 0) { run.ready = SystemClock.elapsedRealtime(); latch.countDown() }
                        if (status.startsWith("failed") || status == "fallback") latch.countDown()
                    })
                    column.addView(view, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, (280 * density).toInt()))
                    // A program starts once its view is shown: bring each new one into view.
                    column.post { scroll.scrollTo(0, view.bottom) }
                }
                assertTrue("instance $i did not finish", latch.await(15, TimeUnit.SECONDS))
                assertTrue("instance $i ended as ${run.status}", run.ready > 0)
                runs += run
                SystemClock.sleep(1500)
                val (app, renderer) = memory()
                rows += """{"instance":${i + 1},"first_frame_ms":${run.ready - run.created},"app_pss_kb":$app,"renderer_pss_kb":$renderer}"""
                Log.i("AegisPerf", rows.last())
            }
            // Scroll the list of live instances and read the framework's frame statistics.
            shell("dumpsys gfxinfo $pkg reset")
            repeat(6) { pass ->
                scenario.onActivity { scroll.smoothScrollTo(0, if (pass % 2 == 0) column.height else 0) }
                SystemClock.sleep(1200)
            }
            val gfx = shell("dumpsys gfxinfo $pkg")
            fun stat(name: String) = Regex("$name: ([^\\n]+)").find(gfx)?.groupValues?.get(1)?.trim()?.replace("\"", "'") ?: ""
            val scrollStats = listOf("Total frames rendered", "Janky frames", "50th percentile", "90th percentile", "95th percentile", "99th percentile")
                .joinToString(",") { "\"${it}\":\"${stat(it)}\"" }
            val json = """{"label":"$label","device":"${android.os.Build.MODEL} API ${android.os.Build.VERSION.SDK_INT}",""" +
                """"webview":"${WebView.getCurrentWebViewPackage()?.versionName}","first_webview_ctor_ms":$webViewCtorMs,""" +
                """"baseline_app_pss_kb":${baseline.first},"baseline_renderer_pss_kb":${baseline.second},""" +
                """"instances":[${rows.joinToString(",")}],"scroll":{$scrollStats}}"""
            Log.i("AegisPerf", json)
            val dir = File(instrumentation.targetContext.filesDir, "aegis-perf").also { it.mkdirs() }
            File(dir, "$label.json").writeText(json)
            scenario.onActivity { column.removeAllViews(); if (prewarm) AegisPrewarm.release() }
        }
    }
}
