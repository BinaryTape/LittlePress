package ai.littlepress.demo

import ai.littlepress.sdk.aegis.*
import ai.littlepress.sdk.export.aegis.AegisArtifactDecoder
import ai.littlepress.sdk.export.aegis.AegisDecodeResult
import ai.littlepress.sdk.export.aegis.AegisRuntimeDecoder
import ai.littlepress.sdk.export.aegis.AegisRuntimeLimits
import android.app.Activity
import android.content.Context
import android.graphics.Rect
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.PopupWindow
import android.widget.ScrollView
import android.widget.Space
import android.widget.TextView
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.Collections
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

/**
 * `aegis-quickjs-ui` programs leaving and coming back to the screen: a RecyclerView that puts
 * cached views back without binding them, an action still running when the program would be
 * released, the confirmation bar while the program or the Host changes the layout, and what a
 * screen reader finds while a released program restarts.
 */
@RunWith(AndroidJUnit4::class)
class AegisUiLifecycleTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val statuses = ConcurrentHashMap<Any, MutableList<String>>()
    private val reports = Collections.synchronizedList(ArrayList<String>())
    private val slow = AtomicBoolean(false)
    private var scenario: ActivityScenario<MainActivity>? = null

    private fun shell(command: String) = ParcelFileDescriptor.AutoCloseInputStream(
        instrumentation.uiAutomation.executeShellCommand(command)).use { it.readBytes().decodeToString() }
    private fun <T> main(block: () -> T): T { var out: Any? = null; instrumentation.runOnMainSync { out = block() }; @Suppress("UNCHECKED_CAST") return out as T }
    private fun record(key: Any, status: String) { statuses.getOrPut(key) { Collections.synchronizedList(ArrayList()) }.add(status) }
    private fun history(key: Any) = statuses[key]?.let { synchronized(it) { it.toList() } }.orEmpty()
    private fun waitFor(ms: Long, done: () -> Boolean): Boolean {
        val until = SystemClock.uptimeMillis() + ms
        while (SystemClock.uptimeMillis() < until) { if (done()) return true; SystemClock.sleep(100) }
        return done()
    }
    private fun waitStatus(key: Any, status: String, ms: Long, after: Int = 0) = waitFor(ms) { history(key).drop(after).contains(status) }

    /** The bounds of the first accessibility node whose text or description is one of [labels]. */
    private fun node(vararg labels: String): Rect? {
        var found: Rect? = null
        fun walk(node: AccessibilityNodeInfo?) {
            if (node == null || found != null) return
            val label = (node.text ?: node.contentDescription)?.toString()?.trim()
            if (label != null && label in labels) { found = Rect().also(node::getBoundsInScreen); return }
            for (index in 0 until node.childCount) walk(node.getChild(index))
        }
        walk(instrumentation.uiAutomation.rootInActiveWindow)
        return found
    }
    private fun tap(bounds: Rect) { shell("input tap ${bounds.centerX()} ${bounds.centerY()}") }

    private fun activity(): Activity {
        shell("input keyevent KEYCODE_WAKEUP")
        scenario = ActivityScenario.launch(MainActivity::class.java)
        var activity: Activity? = null
        scenario!!.onActivity { activity = it }
        return activity!!
    }

    @After fun tearDown() {
        instrumentation.runOnMainSync { AegisOffscreen.keep = 3; AegisOffscreen.keepMs = 5 * 60_000L }
        scenario?.close()
    }

    private fun packaged(context: Context, name: String, key: Any): AegisViewOptions {
        val program = loadUiPrograms(context).first { it.name == name }
        return uiProgramOptions(context, program) {}.copy(
            sourceReader = AegisSourceReader { _, _, _ -> CompletableFuture.supplyAsync {
                if (slow.get()) Thread.sleep(5000)
                program.source
            } },
            onStatus = { record(key, it) },
        )
    }

    private fun written(context: Context, source: String, key: Any, actions: Map<String, String> = emptyMap()): AegisViewOptions {
        val meta = buildJsonObject {
            put("inputs", JsonObject(emptyMap()))
            put("outputs", JsonObject(emptyMap()))
            put("actions", JsonObject(actions.mapValues { JsonPrimitive(it.value) }))
            put("state", buildJsonObject { put("revision", JsonPrimitive(0)); put("inputs", JsonObject(emptyMap())) })
        }
        val program = UiProgram("$key", "$source\n;globalThis.__lpMount(typeof App === \"undefined\" ? undefined : App);\n".toByteArray(), meta)
        return uiProgramOptions(context, program) { reports.add("${it.name} ${it.data}") }.copy(onStatus = { record(key, it) })
    }

    /** A first-runtime program, the packaged city walk. */
    private fun cityWalk(context: Context, key: Any): AegisViewOptions {
        val artifact = readPackaged(context, "example/city-walk-artifact.json", 65536)
        val decoded = (AegisArtifactDecoder.decode(artifact) as AegisDecodeResult.Valid).artifact
        val state = AegisRuntimeDecoder.decodeState(readPackaged(context, "example/city-walk-state.json", AegisRuntimeLimits.messageBytes))
        return AegisViewOptions(
            rawArtifact = artifact,
            policy = AegisPolicy(true, listOf(decoded.runtime), setOf("place.plan"), setOf("place.plan"), emptySet(), "unavailable"),
            sourceReader = AegisSourceReader { _, max, cancellation -> CompletableFuture.supplyAsync { readPackaged(context, "example/city-walk.js", max, cancellation) } },
            runtimeReader = AegisRuntimeReader { key, max, cancellation -> CompletableFuture.supplyAsync { readPackaged(context, key, max, cancellation) } },
            state = DemoSelection(decodeDemoAegisSeed(state)),
            actions = mapOf("place.plan" to AegisAction(AegisConsequence.None, { it }, { true }, null,
                { CompletableFuture.completedFuture(AegisActionOutcome.Succeeded(JsonNull)) })),
            onStatus = { record(key, it) },
        )
    }

    @Test fun aRecyclerViewItemCacheNeverShowsAnEmptyCard() {
        val activity = activity()
        val dp = activity.resources.displayMetrics.density
        val store = AegisViewStore()
        val views = arrayOfNulls<AegisView>(12)
        val binds = IntArray(12)
        val options = HashMap<Int, AegisViewOptions>()
        val outside = FrameLayout(activity)
        lateinit var list: RecyclerView
        main {
            options[0] = cityWalk(activity, 0)
            options[1] = packaged(activity, "bounce", 1)
            list = RecyclerView(activity).apply {
                layoutManager = LinearLayoutManager(activity)
                setItemViewCacheSize(8)
                itemAnimator = null
                adapter = object : RecyclerView.Adapter<RecyclerView.ViewHolder>() {
                    override fun getItemCount() = 12
                    override fun getItemViewType(position: Int) = minOf(position, 2)
                    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): RecyclerView.ViewHolder {
                        val item: View = if (viewType == 2) TextView(parent.context) else FrameLayout(parent.context)
                        item.layoutParams = RecyclerView.LayoutParams(-1, when (viewType) { 0 -> (260 * dp).toInt(); 1 -> -2; else -> (200 * dp).toInt() })
                        return object : RecyclerView.ViewHolder(item) {}
                    }
                    override fun onBindViewHolder(holder: RecyclerView.ViewHolder, position: Int) {
                        binds[position]++
                        if (position >= 2) { (holder.itemView as TextView).text = "Message $position"; return }
                        val item = holder.itemView as FrameLayout
                        item.removeAllViews()
                        val view = store.view(position, activity, options.getValue(position))
                        views[position] = view
                        item.addView(view, FrameLayout.LayoutParams(-1, if (position == 0) -1 else -2))
                    }
                }
            }
            activity.setContentView(FrameLayout(activity).apply {
                fitsSystemWindows = true
                addView(outside, FrameLayout.LayoutParams(1, 1))
                addView(list, FrameLayout.LayoutParams(-1, -1))
            })
        }
        assertTrue(waitStatus(0, "ready", 30_000) && waitStatus(1, "ready", 30_000))
        fun view(index: Int) = main { views[index]!! }
        fun content(index: Int) = main { views[index]!!.childCount }

        // The first-runtime card goes just off the top into the item cache, and comes back unbound.
        val firstCard = view(0)
        val bindsBefore = main { binds[0] }
        val before0 = history(0).size
        main { list.scrollBy(0, (270 * dp).toInt()) }
        SystemClock.sleep(1500)
        main { list.scrollBy(0, -(270 * dp).toInt()) }
        assertTrue("came back from the cache: ${history(0)}", waitStatus(0, "ready", 30_000, before0))
        assertEquals("the RecyclerView did not bind it again", bindsBefore, main { binds[0] })
        assertTrue(view(0) === firstCard)
        assertFalse("not disposed: ${history(0)}", history(0).contains("disposed"))
        assertTrue("the card shows its program", content(0) > 0)

        // A new-runtime card is released while in the cache, comes back unbound and restarts; then
        // the store releases 8 other views. The card on the screen must not be disposed.
        main { AegisOffscreen.keep = 0 }
        val secondCard = view(1)
        val away = main { firstCard.height + secondCard.height + (40 * dp).toInt() }
        val before1 = history(1).size
        main { list.scrollBy(0, away) }
        assertTrue(waitStatus(1, "released", 5_000, before1))
        val back1 = history(1).size
        main { list.scrollBy(0, -away) }
        assertTrue(waitStatus(1, "ready", 30_000, back1))
        for (key in 100 until 108) {
            val other = main { store.view(key, activity, packaged(activity, "bounce", key)).also { outside.addView(it, FrameLayout.LayoutParams(1, 1)) } }
            SystemClock.sleep(300)
            main { outside.removeView(other) }
            assertTrue(waitStatus(key, "released", 5_000))
        }
        SystemClock.sleep(1000)
        assertFalse("the card on the screen was disposed: ${history(1)}", history(1).contains("disposed"))
        assertTrue("the card on the screen still shows its program", content(1) > 0 && main { secondCard.isAttachedToWindow && secondCard.height > 0 })
        main { store.clear() }
    }

    /**
     * Holds a view the way Compose's AndroidView holder does for a lazy list item composed ahead of
     * the scroll. It measures the view at once and lays it out only when [place] says the item came
     * into view. Until then it counts as having a layout requested, so a request from below stops
     * at it; one handed to it directly is noted, and answered with a new measure when it places
     * the view.
     */
    private class LateHolder(context: Context) : FrameLayout(context) {
        private var placed = false
        private var measuredOnce = false
        private var asked = false
        private var widthSpec = 0
        private var heightSpec = 0
        // Its size at its last measure, which is where it lays its child out, as Compose's holder does.
        private var ownWidth = 0
        private var ownHeight = 0
        override fun isLayoutRequested() = !placed || super.isLayoutRequested()
        override fun requestLayout() { if (!placed && measuredOnce) asked = true else super.requestLayout() }
        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            super.onMeasure(widthMeasureSpec, heightMeasureSpec)
            widthSpec = widthMeasureSpec; heightSpec = heightMeasureSpec; measuredOnce = childCount > 0
            ownWidth = measuredWidth; ownHeight = measuredHeight
        }
        override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
            if (placed) super.onLayout(changed, left, top, right, bottom)
        }
        /** The item scrolls into view: measured again if that was asked for, then laid out at the size of its last measure. */
        fun place() {
            placed = true
            if (asked) { forceLayout(); measure(widthSpec, heightSpec) }
            getChildAt(0).layout(0, 0, ownWidth, ownHeight)
        }
    }

    @Test fun aViewStartsItsProgramOnlyOnceItIsShown() {
        // A lazy list may attach and measure an item ahead of showing it: that takes no WebView.
        val activity = activity()
        lateinit var holder: LateHolder
        val view = main {
            holder = LateHolder(activity)
            activity.addContentView(holder, ViewGroup.LayoutParams(-1, -2))
            AegisView(activity, packaged(activity, "bounce", "unshown")).also { holder.addView(it, FrameLayout.LayoutParams(-1, -2)) }
        }
        SystemClock.sleep(3000)
        assertEquals("only loading before it is shown: ${history("unshown")}", listOf("loading"), history("unshown"))
        assertFalse("no page before it is shown", main { (0 until view.childCount).any { view.getChildAt(it) is android.webkit.WebView } })
        assertTrue("the place is held", main { view.measuredHeight } > 0)
        main { holder.place() }
        assertTrue("starts once shown: ${history("unshown")}", waitStatus("unshown", "ready", 30_000))
    }

    @Test fun aViewAtHeightZeroInAWrappingBoxStarts() {
        val activity = activity()
        main {
            val box = FrameLayout(activity)
            activity.addContentView(box, ViewGroup.LayoutParams(-1, -2))
            box.addView(AegisView(activity, packaged(activity, "bounce", "zeroInWrap")), FrameLayout.LayoutParams(-1, 0))
        }
        assertTrue("starts at height 0: ${history("zeroInWrap")}", waitStatus("zeroInWrap", "ready", 30_000))
    }

    @Test fun aViewInABoxTheHostSetsToHeightZeroStarts() {
        val activity = activity()
        main {
            val box = FrameLayout(activity)
            activity.addContentView(box, ViewGroup.LayoutParams(-1, 0))
            box.addView(AegisView(activity, packaged(activity, "bounce", "collapsedBox")), FrameLayout.LayoutParams(-1, -2))
        }
        assertTrue("starts in a collapsed box: ${history("collapsedBox")}", waitStatus("collapsedBox", "ready", 30_000))
    }

    @Test fun aViewAtHeightZeroAloneInAWrappingPopupStarts() {
        val activity = activity()
        val popup = main {
            val box = FrameLayout(activity)
            box.addView(AegisView(activity, packaged(activity, "bounce", "zeroInPopup")), FrameLayout.LayoutParams(-1, 0))
            PopupWindow(box, -1, -2).also { it.showAtLocation(activity.window.decorView, Gravity.TOP, 0, 0) }
        }
        try {
            assertTrue("starts at height 0 alone in a popup: ${history("zeroInPopup")}", waitStatus("zeroInPopup", "ready", 30_000))
        } finally {
            main { popup.dismiss() }
        }
    }

    /**
     * A scroll container [height] px tall at the top of the screen, holding [before] px of space,
     * a view at height 0 and [after] px of space.
     */
    private fun zeroInScroll(activity: Activity, key: String, height: Int, before: Int, after: Int): Pair<ScrollView, AegisView> = main {
        val scroll = ScrollView(activity)
        val column = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
        val view = AegisView(activity, packaged(activity, "bounce", key))
        column.addView(Space(activity), LinearLayout.LayoutParams(-1, before))
        column.addView(view, LinearLayout.LayoutParams(-1, 0))
        if (after > 0) column.addView(Space(activity), LinearLayout.LayoutParams(-1, after))
        scroll.addView(column, FrameLayout.LayoutParams(-1, -2))
        activity.addContentView(scroll, ViewGroup.LayoutParams(-1, height))
        scroll to view
    }

    private fun topInWindow(view: View) = main { IntArray(2).also { view.getLocationInWindow(it) }[1] }

    @Test fun aViewAtHeightZeroBelowTheScreenWaitsUntilScrolledIn() {
        val activity = activity()
        val screen = activity.resources.displayMetrics.heightPixels
        val (scroll, view) = zeroInScroll(activity, "zeroBelow", -1, 2 * screen, screen)
        SystemClock.sleep(3000)
        assertEquals("waits below the screen: ${history("zeroBelow")}", listOf("loading"), history("zeroBelow"))
        main { scroll.scrollTo(0, view.top - scroll.height / 2) }
        assertTrue("starts once scrolled in: ${history("zeroBelow")}", waitStatus("zeroBelow", "ready", 30_000))
    }

    @Test fun aLastViewAtHeightZeroStartsWhenItsListIsScrolledToTheEnd() {
        // A chat scrolled to its newest answer, which the Host keeps closed until `ready`: the
        // answer's top edge lies on the list's bottom edge, the window's bottom.
        val activity = activity()
        val screen = activity.resources.displayMetrics.heightPixels
        val (scroll, view) = zeroInScroll(activity, "zeroLast", -1, 2 * screen, 0)
        SystemClock.sleep(3000)
        assertEquals("waits below the screen: ${history("zeroLast")}", listOf("loading"), history("zeroLast"))
        main { scroll.scrollTo(0, scroll.getChildAt(0).height - scroll.height) }
        assertTrue("starts at the end of the list: ${history("zeroLast")}", waitStatus("zeroLast", "ready", 30_000))
        assertEquals("its top is the list's bottom", topInWindow(scroll) + main { scroll.height }, topInWindow(view))
    }

    @Test fun aViewAtHeightZeroPastTheEndOfAPanelWaitsAlthoughItIsInTheWindow() {
        val activity = activity()
        val screen = activity.resources.displayMetrics.heightPixels
        val (scroll, view) = zeroInScroll(activity, "zeroPastPanel", screen / 3, screen / 2, 0)
        SystemClock.sleep(3000)
        assertTrue("in the window, past the panel: ${topInWindow(view)}",
            topInWindow(view) > topInWindow(scroll) + main { scroll.height } && topInWindow(view) < main { activity.window.decorView.height })
        assertEquals("waits past the panel: ${history("zeroPastPanel")}", listOf("loading"), history("zeroPastPanel"))
        main { scroll.scrollTo(0, scroll.getChildAt(0).height - scroll.height) }
        assertTrue("starts at the end of the panel: ${history("zeroPastPanel")}", waitStatus("zeroPastPanel", "ready", 30_000))
    }

    @Test fun aViewAListDropsBeforeItIsShownKeepsItsPlaceAndStartsOnceShown() {
        // A lazy list builds an item ahead, lets it go before it is shown, then shows it. The
        // program never started, so there is nothing to stop or release: the view keeps its
        // "Loading" placeholder and its height, and starts once it is placed and shown.
        val activity = activity()
        val store = AegisViewStore()
        lateinit var holder: LateHolder
        val view = main {
            holder = LateHolder(activity)
            activity.addContentView(holder, ViewGroup.LayoutParams(-1, -2))
            store.view("dropped", activity, packaged(activity, "bounce", "dropped")).also { holder.addView(it, FrameLayout.LayoutParams(-1, -2)) }
        }
        SystemClock.sleep(1500)
        main { holder.removeView(view) }
        SystemClock.sleep(1500)
        assertEquals("not suspended or released while waiting: ${history("dropped")}", listOf("loading"), history("dropped"))
        assertTrue("the placeholder is kept", main { view.childCount } > 0)
        assertTrue("the place is held", main { view.measuredHeight } > 0)
        main { holder.addView(view, FrameLayout.LayoutParams(-1, -2)); holder.place() }
        assertTrue("starts once shown: ${history("dropped")}", waitStatus("dropped", "ready", 30_000))
        main { store.clear() }
    }

    @Test fun aProgramStartedBeforeItsViewIsLaidOutIsReadyWhenItIs() {
        val activity = activity()
        lateinit var holder: LateHolder
        val view = main {
            holder = LateHolder(activity)
            activity.addContentView(holder, ViewGroup.LayoutParams(-1, -2))
            // A view starts only once shown; retry() starts it now, before the view is laid out.
            AegisView(activity, packaged(activity, "bounce", "late")).also { holder.addView(it, FrameLayout.LayoutParams(-1, -2)); it.controller.retry() }
        }
        assertTrue("started while not laid out: ${history("late")}", waitStatus("late", "ready", 30_000))
        val web = main { view.getChildAt(0) }
        assertTrue("the program's page is in the view", web is android.webkit.WebView)
        // The page has its width and its content height although nothing laid the view out: a page
        // without a size lays itself out at no width and reports heights that are wrong.
        assertTrue("the page takes its size before the view is laid out: page ${main { web.width }}x${main { web.height }}, wanted ${main { web.layoutParams.height }}",
            waitFor(5_000) { main { web.width > 0 && web.height > 0 && web.height == web.layoutParams.height } })
        SystemClock.sleep(1000)
        val wanted = main { web.layoutParams.height }
        assertTrue("the content height, not the starting one", wanted != (240 * activity.resources.displayMetrics.density).toInt())
        assertEquals("the view itself is not laid out yet", 0, main { view.height })

        // Laid out, the view has its content height at once: no starting height first, no empty area.
        // The height wanted is read in the same turn as the layout: a report may arrive between two.
        val placed = main { val now = web.layoutParams.height; holder.place(); intArrayOf(view.width, view.height, web.width, web.height, now) }
        assertEquals("the view is laid out at its content height: ${placed.toList()}", placed[4], placed[1])
        assertTrue("the page fills it: ${placed.toList()}", placed[2] == placed[0] && placed[3] == placed[4] && placed[0] > 0)
    }

    @Test fun aProgramLaidOutWithoutANewMeasureAsksAgain() {
        // A container that never hears the request at all (it keeps no note of it) lays the view
        // out as it measured it before the program had its page. The view asks again afterwards.
        val activity = activity()
        var placed = false
        lateinit var holder: FrameLayout
        val view = main {
            holder = object : FrameLayout(activity) {
                override fun isLayoutRequested() = !placed || super.isLayoutRequested()
                override fun requestLayout() { if (placed || childCount == 0 || getChildAt(0).measuredHeight == 0) super.requestLayout() }
                override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) { if (placed) super.onLayout(changed, left, top, right, bottom) }
            }
            activity.addContentView(holder, ViewGroup.LayoutParams(-1, -2))
            AegisView(activity, packaged(activity, "bounce", "unheard")).also { holder.addView(it, FrameLayout.LayoutParams(-1, -2)); it.controller.retry() }
        }
        assertTrue("started while not laid out: ${history("unheard")}", waitStatus("unheard", "ready", 30_000))
        SystemClock.sleep(1500)
        val web = main { view.getChildAt(0) }
        val starting = (240 * activity.resources.displayMetrics.density).toInt()
        main { placed = true; view.layout(0, 0, holder.measuredWidth, starting) }
        assertTrue("the view takes its content height after a layout that did not know it: view ${main { view.height }}, page ${main { web.width }}x${main { web.height }}, wanted ${main { web.layoutParams.height }}",
            waitFor(5_000) { main { web.width > 0 && view.height == web.layoutParams.height && web.height == view.height && view.height != starting } })
    }

    @Test fun aStartingProgramTakesItsHeightWithoutFoldingFirst() {
        // The page reports the height of its empty root before its first frame and the real one
        // just after. The area waits at its starting height for the real one.
        val activity = activity()
        val heights = Collections.synchronizedList(ArrayList<Int>())
        main {
            val view = AegisView(activity, packaged(activity, "bounce", "height").copy(onContentSize = { heights.add(it) }))
            activity.addContentView(view, ViewGroup.LayoutParams(-1, -2))
        }
        assertTrue("started: ${history("height")}", waitStatus("height", "ready", 30_000))
        SystemClock.sleep(1500)
        val taken = synchronized(heights) { heights.toList() }
        assertTrue("took a height: $taken", taken.isNotEmpty())
        assertTrue("the first height taken is the content's, not the empty root's: $taken", taken.first() > 100)
    }

    @Test fun anActionStillRunningKeepsItsProgramUntilItAnswers() {
        val activity = activity()
        val handled = AtomicBoolean(false)
        val key = "budget"
        lateinit var view: AegisView
        lateinit var root: FrameLayout
        main {
            val options = packaged(activity, "budget", key).copy(actions = mapOf("budget.apply" to AegisAction(AegisConsequence.None, { it }, { true }, null, { _ ->
                CompletableFuture.supplyAsync { Thread.sleep(5000); handled.set(true); AegisActionOutcome.Succeeded(JsonNull) }
            }, timeoutMs = 30_000)))
            root = FrameLayout(activity).apply { fitsSystemWindows = true }
            view = AegisView(activity, options)
            root.addView(view, FrameLayout.LayoutParams(-1, -2))
            activity.setContentView(root)
        }
        assertTrue(waitStatus(key, "ready", 30_000))
        val apply = listOf("Apply to account", "应用到账户")
        val applied = listOf("Budget applied", "预算已生效")
        assertTrue(waitFor(10_000) { node(*apply.toTypedArray()) != null })
        tap(node(*apply.toTypedArray())!!)
        SystemClock.sleep(700)
        // The user scrolls the card away and the app goes to the background while the Host works.
        main { root.removeView(view) }
        main { AegisOffscreen.releaseAll() }
        SystemClock.sleep(500)
        assertFalse("released while the action ran: ${history(key)}", history(key).contains("released"))
        assertTrue(waitFor(15_000) { handled.get() })
        SystemClock.sleep(1000)
        main { root.addView(view, FrameLayout.LayoutParams(-1, -2)) }
        assertTrue("the result reached the program: ${history(key)}", waitFor(10_000) { node(*applied.toTypedArray()) != null })
        main { view.controller.dispose() }
    }

    @Test fun confirmDoesNotMoveUnderTheFingerOrAcceptAMovedTap() {
        val activity = activity()
        val source = """
function App() {
  const [big, setBig] = useState(true);
  const pay = async () => {
    setTimeout(() => setBig(false), 1500);
    const outcome = await lp.invoke("pay.send", { amount: 5 });
    lp.report("outcome", { status: outcome.status });
  };
  return React.createElement(Column, { gap: 8 },
    big ? React.createElement("div", { style: { height: 300, background: "#ddd" } }, "tall block") : null,
    React.createElement(Button, { variant: "primary", onClick: pay }, "Pay now"));
}"""
        lateinit var view: AegisView
        lateinit var root: FrameLayout
        main {
            view = AegisView(activity, written(activity, source, "shrink", mapOf("pay.send" to "confirm")))
            root = FrameLayout(activity).apply { fitsSystemWindows = true; addView(view, FrameLayout.LayoutParams(-1, -2)) }
            activity.setContentView(root)
        }
        assertTrue(waitStatus("shrink", "ready", 30_000))
        assertTrue(waitFor(10_000) { node("Pay now") != null })
        tap(node("Pay now")!!)
        assertTrue(waitFor(3_000) { node("Confirm", "确认") != null })
        val shown = node("Confirm", "确认")!!
        val heightWithBar = main { view.height }
        // The program asks for a smaller height 1.5 s after the call: Confirm stays where it is.
        SystemClock.sleep(2500)
        assertEquals("Confirm moved with the program's content", shown, node("Confirm", "确认"))
        assertEquals(heightWithBar, main { view.height })
        // The Host's layout moves the bar; a tap right after the move must not accept.
        main { root.setPadding(0, root.paddingTop + (120 * activity.resources.displayMetrics.density).toInt(), 0, 0) }
        assertTrue(waitFor(2_000) { node("Confirm", "确认").let { it != null && it != shown } })
        tap(node("Confirm", "确认")!!)
        SystemClock.sleep(300)
        assertTrue("a tap right after the move was accepted: $reports", reports.none { it.startsWith("outcome") })
        assertNotNull("the bar is still asking", node("Confirm", "确认"))
        SystemClock.sleep(600)
        tap(node("Confirm", "确认")!!)
        assertTrue(waitFor(5_000) { reports.any { it.startsWith("outcome") } })
        assertEquals("outcome {\"status\":\"succeeded\"}", reports.first { it.startsWith("outcome") })
        // With the bar gone, the program gets the height it asked for.
        assertTrue("content height applied after the bar closed", waitFor(3_000) { main { view.height } < heightWithBar })
        main { view.controller.dispose() }
    }

    @Test fun aRestartingProgramTellsScreenReadersItIsLoading() {
        val activity = activity()
        val key = "restart"
        lateinit var view: AegisView
        lateinit var root: FrameLayout
        main {
            view = AegisView(activity, packaged(activity, "bounce", key))
            root = FrameLayout(activity).apply { fitsSystemWindows = true; addView(view, FrameLayout.LayoutParams(-1, -2)) }
            activity.setContentView(root)
        }
        assertTrue(waitStatus(key, "ready", 30_000))
        SystemClock.sleep(1000)
        main { root.removeView(view) }
        main { AegisOffscreen.releaseAll() }
        assertTrue(waitStatus(key, "released", 5_000))
        slow.set(true)
        val before = history(key).size
        main { root.addView(view, FrameLayout.LayoutParams(-1, -2)) }
        assertTrue("the restarting card has readable text", waitFor(3_000) { node("Loading program…") != null })
        slow.set(false)
        assertTrue(waitStatus(key, "ready", 30_000, before))
        assertTrue("the loading text goes once the program draws", waitFor(3_000) { node("Loading program…") == null })
        main { view.controller.dispose() }
    }

    @Test fun aProgramThatStopsTellsTheHostWhy() {
        val activity = activity()
        val key = "throws"
        val source = "function App() { throw new Error(\"broken\"); }"
        lateinit var view: AegisView
        main {
            view = AegisView(activity, written(activity, source, key))
            activity.setContentView(FrameLayout(activity).apply { fitsSystemWindows = true; addView(view, FrameLayout.LayoutParams(-1, -2)) })
        }
        assertTrue("reported: ${history(key)}", waitStatus(key, "failed:program_error", 15_000))
        main { view.controller.dispose() }
    }
}
