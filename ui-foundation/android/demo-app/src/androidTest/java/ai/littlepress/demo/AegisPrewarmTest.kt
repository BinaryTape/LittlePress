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
import androidx.web.WebContent
import androidx.web.WebFeature
import java.util.Collections
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.assertSame
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Programs mounted after AegisPrewarm.prepare start and behave like any other mount. */
@RunWith(AndroidJUnit4::class)
class AegisPrewarmTest {
    private val mounted = mutableListOf<AegisView>()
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

    private fun prepare(scenario: ActivityScenario<MainActivity>, activityContext: Boolean = false) = scenario.onActivity { activity ->
        val context = activity.applicationContext
        val artifact = (AegisArtifactDecoder.decode(readPackaged(context, "example/city-walk-artifact.json", 65536)) as AegisDecodeResult.Valid).artifact
        AegisPrewarm.prepare(if (activityContext) activity else context, artifact.runtime, reader(context))
    }

    private fun web(view: View): WebView? {
        if (view is WebView) return view
        if (view is ViewGroup) for (i in 0 until view.childCount) web(view.getChildAt(i))?.let { return it }
        return null
    }

    // Observe the actual pooled engine without adding test-only API to the SDK.
    private fun session(view: AegisView): WebContent? {
        val page = view.controller.javaClass.getDeclaredField("page").apply { isAccessible = true }.get(view.controller)
        return page.javaClass.getDeclaredField("content").apply { isAccessible = true }.get(page) as WebContent?
    }

    private fun activityContext(view: View): android.app.Activity? {
        var context = view.context
        while (context is android.content.ContextWrapper) {
            if (context is android.app.Activity) return context
            val next = context.baseContext
            if (next === context) break
            context = next
        }
        return null
    }

    /** Mounts one program in [column] and waits for its terminal start status. */
    private fun mount(scenario: ActivityScenario<MainActivity>, column: LinearLayout, activityContext: Boolean = true): Pair<AegisView, List<String>> {
        val statuses = Collections.synchronizedList(mutableListOf<String>())
        val latch = CountDownLatch(1)
        lateinit var view: AegisView
        scenario.onActivity { activity ->
            view = AegisView(if (activityContext) activity else activity.applicationContext, options(activity.applicationContext, statuses, latch))
            mounted += view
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
            mounted.forEach { it.controller.dispose() }
            mounted.clear()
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
                scenario.onActivity { assertEquals("application-context prewarm uses a legacy holder", null, session(view)) }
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

    @Test fun activityPrewarmAttachesTheSessionAndItsMessageBridge() {
        var supported = false
        androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().runOnMainSync {
            supported = WebFeature.isFeatureSupported(WebFeature.WEB_CONTENT)
        }
        assumeTrue("WebView provider does not support WebContent", supported)
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            val column = column(scenario)
            scenario.onActivity { AegisPrewarm.release() }
            prepare(scenario, activityContext = true)
            SystemClock.sleep(3000)
            val (view, statuses) = mount(scenario, column)
            assertEquals("ready", statuses.last())
            scenario.onActivity { activity ->
                assertTrue("Activity prewarming uses a WebContent session", session(view) != null)
                assertSame(activity, activityContext(web(view)!!))
                view.controller.dispose()
            }
        }
    }

    @Test fun applicationContextMountDoesNotConsumeAnActivitySession() {
        var supported = false
        androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().runOnMainSync {
            supported = WebFeature.isFeatureSupported(WebFeature.WEB_CONTENT)
        }
        assumeTrue("WebView provider does not support WebContent", supported)
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            val column = column(scenario)
            scenario.onActivity { AegisPrewarm.release() }
            val (first, firstStatuses) = mount(scenario, column)
            assertEquals("ready", firstStatuses.last())
            var retained: WebContent? = null
            scenario.onActivity {
                retained = session(first)
                assertTrue(retained != null)
                first.controller.dispose()
                column.removeView(first)
            }
            val (legacy, legacyStatuses) = mount(scenario, column, activityContext = false)
            assertEquals("ready", legacyStatuses.last())
            scenario.onActivity {
                assertEquals(null, session(legacy))
                legacy.controller.dispose()
                column.removeView(legacy)
            }
            val (next, nextStatuses) = mount(scenario, column)
            assertEquals("ready", nextStatuses.last())
            scenario.onActivity { assertSame("the Activity session remains available", retained, session(next)) }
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
     * A disposed program's page goes back to the pool under a new single-use origin, with nothing
     * of the first program. A session gets a new Activity view; a legacy holder reuses its view.
     */
    @Test fun aDisposedProgramsWebViewServesTheNextOneUnderANewOrigin() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            val column = column(scenario)
            val (first, firstStatuses) = mount(scenario, column)
            assertEquals("ready", firstStatuses.last())
            lateinit var firstWeb: WebView
            var firstSession: WebContent? = null
            var firstOrigin = ""
            val marked = CountDownLatch(1)
            scenario.onActivity {
                firstWeb = web(first)!!
                firstSession = session(first)
                firstOrigin = Uri.parse(firstWeb.url).host.orEmpty()
                firstWeb.evaluateJavascript("window.__lpLeftBehind = 'first program'; 1") { marked.countDown() }
            }
            assertTrue(marked.await(3, TimeUnit.SECONDS))
            scenario.onActivity {
                first.controller.dispose()
                column.removeView(first)
                assertEquals("retired view no longer retains its Activity context", null, activityContext(firstWeb))
            }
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
                assertSame("the pooled session is retained", firstSession, session(second))
                if (firstSession != null) {
                    assertEquals("old callback view must not regain the next Activity", null, activityContext(firstWeb))
                }
                secondOrigin = Uri.parse(secondWeb.url).host.orEmpty()
                secondWeb.evaluateJavascript("typeof window.__lpLeftBehind") { leftBehind = it; read.countDown() }
            }
            assertTrue(read.await(3, TimeUnit.SECONDS))
            assertEquals("sessions replace their Activity view; legacy holders reuse it", firstSession == null, reused)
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
            var secondSession: WebContent? = null
            scenario.onActivity {
                secondWeb = web(second)!!
                secondSession = session(second)
                assertTrue("poolSize = 0 does not pool pages", secondWeb !== firstWeb)
                AegisPrewarm.poolSize = 2
                second.controller.dispose()
                column.removeView(second)
            }
            SystemClock.sleep(1500)
            val (third, thirdStatuses) = mount(scenario, column)
            assertEquals("ready", thirdStatuses.last())
            scenario.onActivity {
                assertSame("pool restores session reuse", secondSession, session(third))
                assertEquals("pool restores the appropriate view lifetime", secondSession == null, web(third) === secondWeb)
                third.controller.dispose()
            }
        }
    }
}
