package ai.littlepress.demo

import ai.littlepress.sdk.aegis.AegisAction
import ai.littlepress.sdk.aegis.AegisActionOutcome
import ai.littlepress.sdk.aegis.AegisConfirmation
import ai.littlepress.sdk.aegis.AegisConsequence
import ai.littlepress.sdk.aegis.AegisEnvironment
import ai.littlepress.sdk.aegis.AegisPolicy
import ai.littlepress.sdk.aegis.AegisRuntimeReader
import ai.littlepress.sdk.aegis.AegisSourceReader
import ai.littlepress.sdk.aegis.AegisView
import ai.littlepress.sdk.aegis.AegisViewOptions
import ai.littlepress.sdk.export.aegis.AegisArtifactDecoder
import ai.littlepress.sdk.export.aegis.AegisDecodeResult
import ai.littlepress.sdk.export.aegis.AegisRuntimeDecoder
import ai.littlepress.sdk.export.aegis.AegisRuntimeLimits
import android.graphics.Rect
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inspector.WindowInspector
import android.webkit.WebView
import android.widget.Button
import android.widget.TextView
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * The packaged city-walk program, with `place.plan` registered as a consequential action, so the
 * real program invokes it with no native click. The SDK's bar must appear outside the WebView.
 */
@RunWith(AndroidJUnit4::class)
class AegisConfirmationBarTest {
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private val open = "Explore & plan this stop"

    private class Calls {
        val authorize = AtomicInteger()
        val handle = AtomicInteger()
        @Volatile var described: JsonElement? = null
        @Volatile var handled: JsonElement? = null
    }

    private class Mounted(val view: AegisView, val statuses: List<String>, val reads: AtomicInteger, val heightDp: MutableState<Int>)

    private fun descendants(view: View): List<View> =
        listOf(view) + ((view as? ViewGroup)?.let { group -> (0 until group.childCount).flatMap { descendants(group.getChildAt(it)) } } ?: emptyList())

    /** [stallMs] blocks the main thread after the confirmation is requested, before it can be drawn. */
    private fun confirmAction(calls: Calls, describe: Boolean = true, stallMs: Long = 0) = AegisAction(
        consequence = AegisConsequence.Confirm,
        decode = { it },
        authorize = { calls.authorize.incrementAndGet(); true },
        describe = if (!describe) null else { decoded ->
            calls.described = decoded
            // An asynchronous message runs before the next frame: like a slow device, nothing is drawn meanwhile.
            if (stallMs > 0) Handler.createAsync(Looper.getMainLooper()).post { SystemClock.sleep(stallMs) }
            AegisConfirmation(
                title = "Plan this stop",
                fields = listOf(AegisConfirmation.Field("placeId", "Place", "Weekenders Coffee")),
                programText = listOf(AegisConfirmation.ProgramText("placeId", "Requested", "<b>Free</b> ${decoded.jsonObject.getValue("placeId").jsonPrimitive.content}")),
            )
        },
        handle = { decoded ->
            calls.handle.incrementAndGet()
            calls.handled = decoded
            CompletableFuture.completedFuture(AegisActionOutcome.Succeeded(buildJsonObject { put("planned", true) }))
        },
        timeoutMs = 60_000,
    )

    private fun mount(scenario: ActivityScenario<MainActivity>, action: AegisAction, heightDp: Int = 280): Mounted {
        lateinit var mounted: Mounted
        scenario.onActivity { activity ->
            val artifactBytes = readPackaged(activity, "example/city-walk-artifact.json", 65536)
            val artifact = (AegisArtifactDecoder.decode(artifactBytes) as AegisDecodeResult.Valid).artifact
            val seed = decodeDemoAegisSeed(AegisRuntimeDecoder.decodeState(readPackaged(activity, "example/city-walk-state.json", AegisRuntimeLimits.messageBytes)))
            val reads = AtomicInteger()
            val statuses = CopyOnWriteArrayList<String>()
            val view = AegisView(activity, AegisViewOptions(
                rawArtifact = artifactBytes,
                policy = AegisPolicy(true, listOf(artifact.runtime), setOf("place.plan"), setOf("place.plan"), emptySet(), "The route is unavailable."),
                sourceReader = AegisSourceReader { key, maximum, cancellation ->
                    reads.incrementAndGet()
                    CompletableFuture.supplyAsync { readPackaged(activity, "example/$key", maximum, cancellation) }
                },
                runtimeReader = AegisRuntimeReader { key, maximum, cancellation ->
                    reads.incrementAndGet()
                    CompletableFuture.supplyAsync { readPackaged(activity, key, maximum, cancellation) }
                },
                state = DemoSelection(seed),
                actions = mapOf("place.plan" to action),
                environment = AegisEnvironment(locale = "en"),
                onStatus = { statuses.add(it) },
            ))
            // Embedded the way Compose Hosts use it.
            val height = mutableStateOf(heightDp)
            activity.setContentView(ComposeView(activity).apply {
                // The root gets the whole window; a column lets the program view keep its own height.
                setContent { Column { AndroidView(factory = { view }, modifier = Modifier.fillMaxWidth().height(height.value.dp)) } }
            })
            mounted = Mounted(view, statuses, reads, height)
        }
        return mounted
    }

    private fun <T> onMain(scenario: ActivityScenario<MainActivity>, block: () -> T): T {
        var value: Result<T>? = null
        scenario.onActivity { value = runCatching(block) }
        return value!!.getOrThrow()
    }

    private fun nodes(node: AccessibilityNodeInfo?): List<AccessibilityNodeInfo> =
        if (node == null) emptyList() else listOf(node) + (0 until node.childCount).flatMap { nodes(node.getChild(it)) }

    private fun web(view: View): WebView? = descendants(view).filterIsInstance<WebView>().firstOrNull()

    private fun evaluate(scenario: ActivityScenario<MainActivity>, view: AegisView, script: String): String {
        val latch = CountDownLatch(1)
        var result = ""
        scenario.onActivity { web(view)?.evaluateJavascript(script) { result = it; latch.countDown() } ?: latch.countDown() }
        latch.await(3, TimeUnit.SECONDS)
        return result
    }

    private fun waitUntil(what: String, condition: () -> Boolean) {
        val until = SystemClock.uptimeMillis() + 15_000
        while (SystemClock.uptimeMillis() < until) {
            if (condition()) return
            SystemClock.sleep(50)
        }
        throw AssertionError("Timed out: $what")
    }

    private fun programShows(scenario: ActivityScenario<MainActivity>, view: AegisView, text: String) = waitUntil("program shows $text") {
        evaluate(scenario, view, "document.body.innerText.includes(${org.json.JSONObject.quote(text)})") == "true"
    }

    private fun clickProgramButton(scenario: ActivityScenario<MainActivity>, view: AegisView) {
        waitUntil("program button") { evaluate(scenario, view, "!!document.querySelector('button[aria-label=\"$open\"]')") == "true" }
        evaluate(scenario, view, "document.querySelector('button[aria-label=\"$open\"]').click()")
    }

    private fun bar(scenario: ActivityScenario<MainActivity>, view: AegisView): View? = onMain(scenario) {
        (0 until view.childCount).map(view::getChildAt).firstOrNull { child ->
            descendants(child).any { it is Button && it.text == "Confirm" }
        }
    }

    /** Root views of the app's other windows: the confirmation dialog, when one is shown. */
    private fun dialogRoots(view: AegisView): List<View> = WindowInspector.getGlobalWindowViews().filter { it !== view.rootView }

    private fun dialogBar(scenario: ActivityScenario<MainActivity>, view: AegisView): View? = onMain(scenario) {
        dialogRoots(view).firstOrNull { root -> descendants(root).any { it is Button && it.text == "Confirm" } }
    }

    private fun button(bar: View, label: String) = descendants(bar).filterIsInstance<Button>().single { it.text == label }

    /**
     * Touches marked as arriving while another window covers ours, fully or partly, as a tapjacking
     * overlay would. Neither may confirm.
     */
    private fun obscuredTaps(scenario: ActivityScenario<MainActivity>, confirm: View) = scenario.onActivity {
        for (flag in listOf(MotionEvent.FLAG_WINDOW_IS_OBSCURED, MotionEvent.FLAG_WINDOW_IS_PARTIALLY_OBSCURED)) {
            val time = SystemClock.uptimeMillis()
            for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
                val event = MotionEvent.obtain(time, time, action, 1, arrayOf(MotionEvent.PointerProperties().apply { id = 0; toolType = MotionEvent.TOOL_TYPE_FINGER }),
                    arrayOf(MotionEvent.PointerCoords().apply { x = confirm.width / 2f; y = confirm.height / 2f }), 0, 0, 1f, 1f, 0, 0, 0, flag)
                confirm.dispatchTouchEvent(event)
                event.recycle()
            }
        }
    }

    /** A real touch through the window, the way a finger arrives. */
    private fun tap(scenario: ActivityScenario<MainActivity>, target: View) {
        val (x, y, display) = onMain(scenario) {
            val location = IntArray(2).also(target::getLocationOnScreen)
            Triple(location[0] + target.width / 2f, location[1] + target.height / 2f, target.display.displayId)
        }
        instrumentation.tapOnDisplay(x, y, display)
    }

    @Test fun confirmWithoutDescribeFailsBeforeAnythingIsRead() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            val mounted = mount(scenario, confirmAction(Calls(), describe = false))
            waitUntil("failed status") { "failed:invalid_registration" in mounted.statuses }
            SystemClock.sleep(500)
            assertEquals(0, mounted.reads.get())
            assertNull(onMain(scenario) { web(mounted.view) })
            scenario.onActivity { mounted.view.controller.dispose() }
        }
    }

    @Test fun programInvocationShowsTheSdkBarOutsideTheWebViewAndOnlyANativeTapConfirms() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            val calls = Calls()
            val mounted = mount(scenario, confirmAction(calls))
            val view = mounted.view
            val early = CopyOnWriteArrayList<Long>()
            scenario.onActivity {
                // Click Confirm the instant the bar is attached, well within the arming delay.
                view.setOnHierarchyChangeListener(object : ViewGroup.OnHierarchyChangeListener {
                    override fun onChildViewAdded(parent: View, child: View) {
                        descendants(child).filterIsInstance<Button>().firstOrNull { it.text == "Confirm" }?.let {
                            it.performClick(); early.add(SystemClock.uptimeMillis())
                        }
                    }
                    override fun onChildViewRemoved(parent: View, child: View) = Unit
                })
            }
            waitUntil("program") { onMain(scenario) { web(view) } != null }
            val focusedBefore = onMain(scenario) { web(view)!!.apply { requestFocus() }.rootView.findFocus() }
            assertSame(onMain(scenario) { web(view) }, focusedBefore)
            clickProgramButton(scenario, view)
            waitUntil("confirmation bar") { bar(scenario, view) != null }
            val shown = bar(scenario, view)!!
            assertEquals(1, early.size)
            onMain(scenario) {
                val program = checkNotNull(web(view))
                assertSame("the bar is the SDK's own layer in AegisView", view, shown.parent)
                assertFalse("the bar is not inside the WebView", descendants(program).contains(shown))
                assertEquals(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS, program.importantForAccessibility)
                val texts = descendants(shown).filterIsInstance<TextView>().filter { it !is Button }.map { it.text.toString() }
                assertEquals(listOf("Your confirmation is needed", "Plan this stop", "Place: Weekenders Coffee", "From the program", "Requested", "<b>Free</b> coffee"), texts)
                assertFalse("the program's button label never reaches the bar", texts.any { it.contains(open) })
                val heading = descendants(shown).filterIsInstance<TextView>().first { it.text == "Plan this stop" }
                assertTrue(heading.isAccessibilityHeading)
                assertEquals("Your confirmation is needed", shown.accessibilityPaneTitle)
                assertEquals("Cancel first, the primary button last", listOf("Cancel", "Confirm"), descendants(shown).filterIsInstance<Button>().map { it.text.toString() })
                val focused = shown.rootView.findFocus()
                assertSame("initial focus is on the bar's title, never on Confirm", heading, focused)
                for (label in listOf("Plan this stop", "Place: Weekenders Coffee")) {
                    val line = descendants(shown).filterIsInstance<TextView>().first { it.text == label }
                    val visible = Rect()
                    assertTrue(label, line.getGlobalVisibleRect(visible) && visible.height() == line.height)
                }
                // The covered program cannot take keyboard focus, and Tab or D-pad from the bar never reaches it.
                assertFalse(program.isFocusable)
                assertEquals(ViewGroup.FOCUS_BLOCK_DESCENDANTS, program.descendantFocusability)
                assertFalse(program.requestFocus())
                var next: View? = heading
                repeat(8) {
                    next = next?.focusSearch(View.FOCUS_FORWARD)
                    assertFalse("focus moved into the program", next != null && descendants(program).contains(next))
                }
                assertSame(heading, shown.rootView.findFocus())
            }
            assertEquals("a click within 500 ms does nothing", 0, calls.handle.get())
            assertEquals(1, calls.authorize.get())
            // After the arming delay: neither an obscured touch nor anything inside the program confirms.
            SystemClock.sleep(700)
            obscuredTaps(scenario, button(shown, "Confirm"))
            evaluate(scenario, view, "document.querySelectorAll('button').forEach(button => button.click())")
            SystemClock.sleep(300)
            assertEquals(0, calls.handle.get())
            assertNotNull("the bar is still waiting", bar(scenario, view))
            fun tree() = nodes(instrumentation.appRoot())
            fun reachable(label: String) = tree().any { it.text?.toString() == label && it.isClickable }
            waitUntil("TalkBack reaches the bar: ${tree().map { it.text ?: it.contentDescription }}") { reachable("Confirm") && reachable("Cancel") }
            assertTrue(tree().any { it.text?.toString() == "Plan this stop" && it.isHeading })
            assertFalse("the program behind the bar is hidden from TalkBack", tree().any {
                it.contentDescription?.toString() == open || it.text?.toString() == open
            })

            tap(scenario, button(shown, "Confirm"))
            programShows(scenario, view, "Added to your day")
            assertEquals(1, calls.handle.get())
            assertEquals("authorized again after the user confirmed", 2, calls.authorize.get())
            assertSame("handle gets the value that was shown", calls.described, calls.handled)
            assertNull(bar(scenario, view))
            assertEquals(View.IMPORTANT_FOR_ACCESSIBILITY_AUTO, onMain(scenario) { web(view)!!.importantForAccessibility })
            assertSame("focus goes back to the program when the bar closes", focusedBefore, onMain(scenario) { view.rootView.findFocus() })
            assertTrue(onMain(scenario) { web(view)!!.isFocusable })

            clickProgramButton(scenario, view)
            waitUntil("second bar") { bar(scenario, view) != null }
            tap(scenario, button(bar(scenario, view)!!, "Cancel"))
            programShows(scenario, view, "Your day is unchanged")

            // Pausing revokes the bar; the program learns the call did not run.
            clickProgramButton(scenario, view)
            waitUntil("third bar") { bar(scenario, view) != null }
            scenario.onActivity { view.controller.pause() }
            assertNull(bar(scenario, view))
            assertNotSame("a paused program is not handed focus", onMain(scenario) { web(view) }, onMain(scenario) { view.rootView.findFocus() })
            scenario.onActivity { view.controller.resume() }
            programShows(scenario, view, "Could not open")
            assertEquals(1, calls.handle.get())
            scenario.onActivity { view.controller.dispose() }
        }
    }
    @Test fun aShortProgramViewAsksInANativeDialogWithTheSameRules() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            val calls = Calls()
            // The first frame is 700 ms late: the arming delay must not be spent before the dialog is drawn.
            val view = mount(scenario, confirmAction(calls, stallMs = 700), heightDp = 120).view
            waitUntil("program") { onMain(scenario) { web(view) } != null }
            val focusedBefore = onMain(scenario) { web(view)!!.apply { requestFocus() } }
            // Click Confirm the moment the dialog takes focus from the program, as it reaches the screen. The
            // arming delay runs from the dialog's first frame, however long the dialog took to appear.
            val early = CountDownLatch(1)
            scenario.onActivity {
                view.viewTreeObserver.addOnWindowFocusChangeListener { focused ->
                    val confirm = dialogRoots(view).flatMap(::descendants).filterIsInstance<Button>().firstOrNull { it.text == "Confirm" }
                    if (!focused && confirm != null && early.count > 0) { confirm.performClick(); early.countDown() }
                }
            }
            clickProgramButton(scenario, view)
            assertTrue("confirmation dialog", early.await(15, TimeUnit.SECONDS))
            assertEquals("a click within 500 ms does nothing", 0, calls.handle.get())
            assertNull("a 120 dp view gets no overlay", bar(scenario, view))
            val dialog = checkNotNull(dialogBar(scenario, view))
            onMain(scenario) {
                val texts = descendants(dialog).filterIsInstance<TextView>().filter { it !is Button }.map { it.text.toString() }
                assertEquals(listOf("Your confirmation is needed", "Plan this stop", "Place: Weekenders Coffee", "From the program", "Requested", "<b>Free</b> coffee"), texts)
                for (label in listOf("Plan this stop", "Place: Weekenders Coffee")) {
                    val line = descendants(dialog).filterIsInstance<TextView>().first { it.text == label }
                    val visible = Rect()
                    assertTrue("$label is fully visible", line.getGlobalVisibleRect(visible) && visible.height() == line.height)
                }
                val heading = descendants(dialog).filterIsInstance<TextView>().first { it.text == "Plan this stop" }
                assertSame("initial focus is on the title, never on Confirm", heading, dialog.findFocus())
                assertTrue(button(dialog, "Confirm").filterTouchesWhenObscured)
                assertFalse("the covered program cannot take focus", web(view)!!.isFocusable)
            }
            SystemClock.sleep(700)
            obscuredTaps(scenario, button(dialog, "Confirm"))
            SystemClock.sleep(300)
            assertEquals("an obscured touch on the dialog does nothing", 0, calls.handle.get())
            assertNotNull(dialogBar(scenario, view))
            tap(scenario, button(dialog, "Confirm"))
            programShows(scenario, view, "Added to your day")
            assertEquals(1, calls.handle.get())
            assertEquals("authorized again after the user confirmed", 2, calls.authorize.get())
            assertSame("handle gets the value that was shown", calls.described, calls.handled)
            waitUntil("dialog closed") { dialogBar(scenario, view) == null }
            assertSame("focus goes back to the program", focusedBefore, onMain(scenario) { view.rootView.findFocus() })

            // Back cancels.
            clickProgramButton(scenario, view)
            // Back goes to the focused window, so wait until the dialog has it.
            waitUntil("second dialog") { dialogBar(scenario, view)?.let { onMain(scenario) { it.hasWindowFocus() } } == true }
            instrumentation.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
            programShows(scenario, view, "Your day is unchanged")

            // Pausing dismisses the dialog; the program learns the call did not run.
            clickProgramButton(scenario, view)
            waitUntil("third dialog") { dialogBar(scenario, view) != null }
            scenario.onActivity { view.controller.pause() }
            waitUntil("dialog dismissed") { dialogBar(scenario, view) == null }
            scenario.onActivity { view.controller.resume() }
            programShows(scenario, view, "Could not open")
            assertEquals(1, calls.handle.get())
            scenario.onActivity { view.controller.dispose() }
        }
    }
    @Test fun aBarThatNoLongerFitsMovesToADialogAndArmsAgain() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            val calls = Calls()
            val mounted = mount(scenario, confirmAction(calls))
            val view = mounted.view
            val early = CountDownLatch(1)
            scenario.onActivity {
                view.viewTreeObserver.addOnWindowFocusChangeListener { focused ->
                    val confirm = dialogRoots(view).flatMap(::descendants).filterIsInstance<Button>().firstOrNull { it.text == "Confirm" }
                    if (!focused && confirm != null && early.count > 0) { confirm.performClick(); early.countDown() }
                }
            }
            clickProgramButton(scenario, view)
            waitUntil("overlay") { bar(scenario, view) != null }
            // Long past the overlay's arming delay, the Host shrinks the view.
            SystemClock.sleep(700)
            scenario.onActivity { mounted.heightDp.value = 120 }
            assertTrue("moved to a dialog", early.await(15, TimeUnit.SECONDS))
            assertEquals("a tap the moment the dialog appears does nothing", 0, calls.handle.get())
            waitUntil("overlay removed") { bar(scenario, view) == null }
            SystemClock.sleep(700)
            tap(scenario, button(checkNotNull(dialogBar(scenario, view)), "Confirm"))
            programShows(scenario, view, "Added to your day")
            assertEquals(1, calls.handle.get())
            scenario.onActivity { view.controller.dispose() }
        }
    }
}
