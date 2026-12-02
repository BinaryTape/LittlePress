package ai.littlepress.demo

import org.junit.Assert.assertNotEquals
import android.net.Uri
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
import android.os.SystemClock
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
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Programs mounted after AegisPrewarm.prepare start and behave like any other mount. */
@RunWith(AndroidJUnit4::class)
class AegisPrewarmTest {
    private fun options(context: Context, statuses: MutableList<String>, latch: CountDownLatch): AegisViewOptions {
        val artifactBytes = readPackaged(context, "example/city-walk-artifact.json", 65536)
        val artifact = (AegisArtifactDecoder.decode(artifactBytes) as AegisDecodeResult.Valid).artifact
        val state = AegisRuntimeDecoder.decodeState(readPackaged(context, "example/city-walk-state.json", AegisRuntimeLimits.messageBytes))
        return AegisViewOptions(
            rawArtifact = artifactBytes,
            policy = AegisPolicy(true, listOf(artifact.runtime), setOf("place.plan"), setOf("place.plan"), emptySet(), "unavailable"),
            sourceReader = AegisSourceReader { _, maximum, cancellation ->
                CompletableFuture.supplyAsync { readPackaged(context, "example/city-walk.js", maximum, cancellation) }
            },
            runtimeReader = reader(context),
            state = DemoSelection(decodeDemoAegisSeed(state)),
            actions = mapOf("place.plan" to AegisAction(
                consequence = AegisConsequence.None, decode = { it }, authorize = { true },
                handle = { CompletableFuture.completedFuture(AegisActionOutcome.Cancelled) },
            )),
            onStatus = { status ->
                statuses += status
                if (status == "ready" || status.startsWith("failed") || status == "fallback") latch.countDown()
            },
        )
    }

    private fun reader(context: Context) = AegisRuntimeReader { key, maximum, cancellation ->
        CompletableFuture.supplyAsync { readPackaged(context, key, maximum, cancellation) }
    }

    private fun prepare(scenario: ActivityScenario<MainActivity>) = scenario.onActivity { activity ->
        val context = activity.applicationContext
        val artifact = (AegisArtifactDecoder.decode(readPackaged(context, "example/city-walk-artifact.json", 65536)) as AegisDecodeResult.Valid).artifact
        AegisPrewarm.prepare(context, artifact.runtime, reader(context))
    }

    private fun web(view: View): WebView? {
        if (view is WebView) return view
        if (view is ViewGroup) for (i in 0 until view.childCount) web(view.getChildAt(i))?.let { return it }
        return null
    }

    /** Mounts one program in [column] and waits for its terminal start status. */
    private fun mount(scenario: ActivityScenario<MainActivity>, column: LinearLayout): Pair<AegisView, List<String>> {
        val statuses = Collections.synchronizedList(mutableListOf<String>())
        val latch = CountDownLatch(1)
        lateinit var view: AegisView
        scenario.onActivity { activity ->
            view = AegisView(activity, options(activity.applicationContext, statuses, latch))
            column.addView(view, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, (280 * activity.resources.displayMetrics.density).toInt()))
        }
        assertTrue("program did not finish starting: $statuses", latch.await(20, TimeUnit.SECONDS))
        return view to statuses
    }

    private fun column(scenario: ActivityScenario<MainActivity>): LinearLayout {
        lateinit var column: LinearLayout
        scenario.onActivity { activity ->
            column = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
            activity.setContentView(column)
        }
        return column
    }

    @After fun release() {
        androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().runOnMainSync {
            AegisPrewarm.release()
            AegisPrewarm.poolSize = 2
        }
    }

    @Test fun preparedMountsStartAndDrawTheProgram() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            val column = column(scenario)
            prepare(scenario)
            SystemClock.sleep(3000)
            // Three in a row: each adoption is followed by a new spare once the previous view is ready.
            repeat(3) { index ->
                val (view, statuses) = mount(scenario, column)
                assertEquals("mount $index", "ready", statuses.last())
                var pageText = ""
                val read = CountDownLatch(1)
                scenario.onActivity { web(view)!!.evaluateJavascript("document.querySelector('.lp-summary')?.textContent ?? ''") { pageText = it; read.countDown() } }
                assertTrue(read.await(3, TimeUnit.SECONDS))
                assertTrue("mount $index shows the program's summary: $pageText", pageText.trim('"').isNotBlank())
                SystemClock.sleep(1500)
            }
            scenario.onActivity { column.children().forEach { (it as AegisView).controller.dispose() } }
        }
    }

    @Test fun disposingBeforeTheFirstFrameStillLetsTheNextMountStart() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            val column = column(scenario)
            prepare(scenario)
            SystemClock.sleep(3000)
            scenario.onActivity { activity ->
                val early = AegisView(activity, options(activity.applicationContext, mutableListOf(), CountDownLatch(1)))
                column.addView(early)
                early.controller.dispose()
                column.removeView(early)
            }
            SystemClock.sleep(1500)
            val (_, statuses) = mount(scenario, column)
            assertEquals("ready", statuses.last())
            scenario.onActivity { column.children().forEach { (it as AegisView).controller.dispose() } }
        }
    }

    @Test fun releasedPrewarmFallsBackToOrdinaryMounts() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            val column = column(scenario)
            prepare(scenario)
            SystemClock.sleep(3000)
            scenario.onActivity { AegisPrewarm.release() }
            val (_, statuses) = mount(scenario, column)
            assertEquals("ready", statuses.last())
            scenario.onActivity { column.children().forEach { (it as AegisView).controller.dispose() } }
        }
    }

    private fun ViewGroup.children() = (0 until childCount).map(::getChildAt)

    /**
     * A disposed program's WebView goes back to the pool and serves the next program, like a
     * RecyclerView holder, but under a new single-use origin and with nothing of the first program.
     */
    @Test fun aDisposedProgramsWebViewServesTheNextOneUnderANewOrigin() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            val column = column(scenario)
            val (first, firstStatuses) = mount(scenario, column)
            assertEquals("ready", firstStatuses.last())
            lateinit var firstWeb: WebView
            var firstOrigin = ""
            val marked = CountDownLatch(1)
            scenario.onActivity {
                firstWeb = web(first)!!
                firstOrigin = Uri.parse(firstWeb.url).host.orEmpty()
                firstWeb.evaluateJavascript("window.__lpLeftBehind = 'first program'; 1") { marked.countDown() }
            }
            assertTrue(marked.await(3, TimeUnit.SECONDS))
            scenario.onActivity { first.controller.dispose(); column.removeView(first) }
            SystemClock.sleep(1500)
            val (second, statuses) = mount(scenario, column)
            assertEquals("ready", statuses.last())
            var reused = false
            var secondOrigin = ""
            var leftBehind = ""
            val read = CountDownLatch(1)
            scenario.onActivity {
                val secondWeb = web(second)!!
                reused = secondWeb === firstWeb
                secondOrigin = Uri.parse(secondWeb.url).host.orEmpty()
                secondWeb.evaluateJavascript("typeof window.__lpLeftBehind") { leftBehind = it; read.countDown() }
            }
            assertTrue(read.await(3, TimeUnit.SECONDS))
            assertTrue("the second program reuses the first one's WebView", reused)
            assertNotEquals("a new origin", firstOrigin, secondOrigin)
            assertTrue(secondOrigin, secondOrigin.startsWith("lp-") && secondOrigin.endsWith(".invalid"))
            assertEquals("nothing of the first program is left", "\"undefined\"", leftBehind)
            scenario.onActivity { second.controller.dispose() }
        }
    }

    @Test fun turningOffThePoolWhilePrewarmLoadsDoesNotCrashAndRecovers() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            val column = column(scenario)
            scenario.onActivity { activity ->
                val context = activity.applicationContext
                val artifact = (AegisArtifactDecoder.decode(readPackaged(context, "example/city-walk-artifact.json", 65536)) as AegisDecodeResult.Valid).artifact
                AegisPrewarm.prepare(context, artifact.runtime, reader(context))
                AegisPrewarm.poolSize = 0
            }
            SystemClock.sleep(1500)
            val (first, firstStatuses) = mount(scenario, column)
            assertEquals("ready", firstStatuses.last())
            lateinit var firstWeb: WebView
            scenario.onActivity {
                firstWeb = web(first)!!
                first.controller.dispose()
                column.removeView(first)
            }
            SystemClock.sleep(1500)
            val (second, secondStatuses) = mount(scenario, column)
            assertEquals("ready", secondStatuses.last())
            lateinit var secondWeb: WebView
            scenario.onActivity {
                secondWeb = web(second)!!
                assertTrue("poolSize = 0 does not pool pages", secondWeb !== firstWeb)
                AegisPrewarm.poolSize = 2
                second.controller.dispose()
                column.removeView(second)
            }
            SystemClock.sleep(1500)
            val (third, thirdStatuses) = mount(scenario, column)
            assertEquals("ready", thirdStatuses.last())
            scenario.onActivity {
                assertTrue("pool works again after poolSize is restored", web(third) === secondWeb)
                third.controller.dispose()
            }
        }
    }
}
