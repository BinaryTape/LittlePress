package ai.littlepress.sdk.aegis

import android.app.Activity
import android.app.Application
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.res.Configuration
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.ViewGroup

/**
 * Programs off the screen, of either runtime (`aegis-quickjs-ui` and `aegis-quickjs-2d`), counted across the whole app: every WebView in it
 * shares one renderer process, so this is what bounds that process's memory. A program is off the
 * screen while its view is detached from the window, as when a list scrolls past it.
 *
 * The [keep] programs that left the screen most recently stay as they were, paused. When one more
 * leaves, the one that left earliest is released, and so is any that stays off the screen for
 * [keepMs]. One that leaves before it has drawn is released at once and takes no place. A view
 * never starts its program before it is shown, so one a list made ahead and never showed holds no
 * WebView and takes no place either. All of them are released when the app goes to the background, and when the Activity
 * they belong to is destroyed. Before Android 14 the system also tells the app when memory runs
 * low while it is in front, and they are released then too; since Android 14 it no longer does.
 *
 * Released means its WebView is destroyed. When the view is shown again, the program starts over
 * from the Host's state: what it held itself (a game in progress, text not yet sent) is gone.
 * Until the restart draws, the view keeps its height and shows a picture of its last frame when
 * one could be drawn; 3D, a 2D canvas and other accelerated content may not come through, and a
 * picture of a single colour is dropped, so the area stays empty. A program that failed or fell
 * back holds no WebView and is not counted. Main thread only.
 */
object AegisOffscreen {
    private val main by lazy { Handler(Looper.getMainLooper()) }
    private val order = OffscreenOrder<AegisController>()
    private val expiry = Runnable { settle() }
    private var listening = false

    /** How many programs that left the screen most recently stay as they were. 0 or more. */
    // 1 by default: on a Pixel 5, a list of 3D programs ran out of WebView tile memory with 3 kept
    // (474 "tile memory limits exceeded" while scrolling) and not with 1 (15). The page pool
    // ([AegisPrewarm.poolSize]) makes the restart of a released program quick.
    @JvmStatic var keep: Int = 1
        set(value) {
            checkMain()
            require(value >= 0) { "keep must be 0 or more" }
            field = value
            settle()
        }

    /**
     * How long, in milliseconds, a program may stay off the screen before it is released anyway.
     * 0 or more; [Long.MAX_VALUE] keeps them without a time limit.
     */
    @JvmStatic var keepMs: Long = 5 * 60_000L
        set(value) {
            checkMain()
            require(value >= 0) { "keepMs must be 0 or more" }
            field = value
            settle()
        }

    /** Release every program now off the screen. */
    @JvmStatic fun releaseAll() {
        checkMain()
        order.drain().forEach { it.releaseOffscreen(forGood = false) }
        settle()
    }

    /**
     * The controller's view is leaving its window. Releases run after the window has finished
     * taking the view away, never in the middle of it.
     */
    internal fun left(controller: AegisController, context: Context, drawn: Boolean) {
        listen(context)
        // Views leave their window when their Activity is destroyed, after the Activity said so.
        val gone = controller.activityGone()
        if (gone || !drawn) {
            // Nothing the user saw is lost, so it takes none of the [keep] places.
            order.returned(controller)
            main.post { controller.releaseOffscreen(forGood = gone) }
            return
        }
        val now = SystemClock.uptimeMillis()
        order.left(controller, now)
        // The earlier leavers are already off their window: release the ones over [keep] now, so
        // no more than [keep] stay kept even for a moment. The one leaving right now is released
        // only after its window has finished taking it away (with keep = 0, or keepMs = 0).
        order.due(keep, keepMs, now).forEach { due ->
            if (due === controller) main.post { due.releaseOffscreen(forGood = false) } else due.releaseOffscreen(forGood = false)
        }
        main.removeCallbacks(expiry)
        order.nextDue(keepMs)?.let { main.postAtTime(expiry, it) }
    }

    internal fun returned(controller: AegisController) {
        if (order.returned(controller)) settle()
    }

    private fun settle() {
        main.removeCallbacks(expiry)
        order.due(keep, keepMs, SystemClock.uptimeMillis()).forEach { it.releaseOffscreen(forGood = false) }
        order.nextDue(keepMs)?.let { main.postAtTime(expiry, it) }
    }

    private fun listen(context: Context) {
        if (listening) return
        val app = context.applicationContext as? Application ?: return
        listening = true
        app.registerComponentCallbacks(memory)
        app.registerActivityLifecycleCallbacks(activities)
    }

    private val memory = object : ComponentCallbacks2 {
        override fun onTrimMemory(level: Int) {
            // UI_HIDDEN and above: the app went to the background. RUNNING_LOW and RUNNING_CRITICAL
            // only reach apps before Android 14.
            @Suppress("DEPRECATION")
            if (level >= ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN ||
                level == ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW ||
                level == ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL) releaseAll()
        }
        override fun onConfigurationChanged(newConfig: Configuration) = Unit
        @Deprecated("Deprecated in Java")
        override fun onLowMemory() = releaseAll()
    }

    private val activities = object : Application.ActivityLifecycleCallbacks {
        override fun onActivityDestroyed(activity: Activity) {
            order.removeAll { it.activity === activity }.forEach { it.releaseOffscreen(forGood = true) }
            settle()
        }
        override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit
        override fun onActivityStarted(activity: Activity) = Unit
        override fun onActivityResumed(activity: Activity) = Unit
        override fun onActivityPaused(activity: Activity) = Unit
        override fun onActivityStopped(activity: Activity) = Unit
        override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
    }

    private fun checkMain() { check(Looper.myLooper() == Looper.getMainLooper()) { "AegisOffscreen must be used on the main thread" } }
}

/**
 * One program view per Host key, for lists that discard the views they scroll past, such as a
 * Compose `LazyColumn` or a `RecyclerView`. A program that comes back while [AegisOffscreen] still
 * keeps it is the same view, as the user left it; one that was released restarts in the same view,
 * at the same height. Of the released views this store keeps the 8 that were released most
 * recently; older ones are disposed and only their height is kept, so a new view for that key
 * takes the same place in the list. A view [AegisOffscreen] does not keep (a program that failed
 * or fell back, or one not started yet) is stopped as soon as it is off the screen and counts
 * as released the same way; shown again, it starts over.
 *
 * A list may also show a view again without asking for it, as a `RecyclerView` does with the
 * views in its item cache: a stopped or released view then starts over by itself. A disposed view
 * cannot, so a list must not hold more detached program views than the 8 this store keeps: with a
 * `RecyclerView`, keep `setItemViewCacheSize` at 8 or less.
 *
 * Make one per conversation screen and get each program's view through [view]. Build each
 * program's [AegisViewOptions] where they live as long as the store, not inside the list item:
 * a kept view goes on with the state binding and callbacks it was made with, and a view asked for
 * with a different state binding is disposed and made again, so the program starts over. Where the list
 * lets go of a view, do not dispose it: once the list takes it off the window it counts as off
 * the screen. Call [clear] when the screen closes or its Activity is destroyed. In Compose:
 *
 * ```
 * val store = remember { AegisViewStore() }
 * DisposableEffect(Unit) { onDispose { store.clear() } }
 * AndroidView(factory = { store.view(message.id, it, options) })  // no onRelease
 * ```
 *
 * A key is shown in one place at a time: [view] takes the view out of the place that held it
 * before. A list can ask for it again before it lets go of the old place, so letting go must not
 * remove it from whatever holds it now. Main thread only.
 */
class AegisViewStore {
    private class Entry(val view: AegisView, val artifact: ByteArray, val state: AegisStateBinding, val sceneScripts: Boolean, var environment: AegisEnvironment)

    private val entries = HashMap<Any, Entry>()
    private val released = OffscreenOrder<Any>()
    private val heights = HashMap<Any, Int>()
    private val main by lazy { Handler(Looper.getMainLooper()) }

    /**
     * The view for [key]. A kept view is returned when it was made in the same [context], for the
     * same artifact bytes, with the same state binding object, `sceneScripts`, theme, locale and reduced
     * motion; it keeps the other options it was made with. When only the environment's appearance
     * differs, the kept program takes the new appearance and redraws without starting over.
     * Otherwise the kept view is disposed and a new one is made from [options].
     */
    fun view(key: Any, context: Context, options: AegisViewOptions): AegisView {
        checkMain()
        entries[key]?.let { kept ->
            if (kept.view.context === context && !kept.view.controller.isDisposed && kept.state === options.state && kept.sceneScripts == options.sceneScripts &&
                reusableWith(kept.environment, options.environment) && kept.artifact.contentEquals(options.rawArtifact) &&
                options.environment.appearance?.let(::appearanceValid) != false) {
                released.returned(key)
                if (kept.environment != options.environment) {
                    kept.view.controller.updateEnvironment(options.environment)
                    kept.environment = options.environment
                }
                // A list may not have let go of it yet. Moving it is not leaving the screen.
                (kept.view.parent as? ViewGroup)?.let { parent ->
                    kept.view.controller.moving = true
                    try { parent.removeView(kept.view) } finally { kept.view.controller.moving = false }
                }
                return kept.view
            }
            forget(key, keepHeight = false)
        }
        val view = AegisView(context, options, heights.remove(key) ?: 0)
        view.controller.onReleasedOffscreen = { releasedOffscreen(key, view) }
        // A list may put the view back without asking for it (a RecyclerView's item cache does).
        view.controller.onAttached = { if (entries[key]?.view === view) released.returned(key) }
        // Wait for the list to finish handing the view over: it may be on its way to a new place.
        // Then stop the program but keep the view usable: a list that kept it may show it again.
        view.controller.onLeftUnkept = { main.post {
            if (!view.isAttachedToWindow && entries[key]?.view === view) {
                view.controller.stopOffscreen()
                releasedOffscreen(key, view)
            }
        } }
        entries[key] = Entry(view, options.rawArtifact.copyOf(), options.state, options.sceneScripts, options.environment)
        return view
    }

    /** Dispose every view in this store. */
    fun clear() {
        checkMain()
        entries.keys.toList().forEach { forget(it, keepHeight = false) }
        released.drain()
        heights.clear()
    }

    private fun releasedOffscreen(key: Any, view: AegisView) {
        if (entries[key]?.view !== view) return
        released.left(key, 0)
        released.due(KEEP_RELEASED, Long.MAX_VALUE, 0).forEach { forget(it, keepHeight = true) }
    }

    private fun forget(key: Any, keepHeight: Boolean) {
        val entry = entries.remove(key) ?: return
        released.returned(key)
        val controller = entry.view.controller
        if (keepHeight) controller.placeHeight().takeIf { it > 0 }?.let { heights[key] = it }
        controller.onReleasedOffscreen = null
        controller.onLeftUnkept = null
        controller.onAttached = null
        controller.dispose()
    }

    private fun checkMain() { check(Looper.myLooper() == Looper.getMainLooper()) { "AegisViewStore must be used on the main thread" } }

    private companion object { const val KEEP_RELEASED = 8 }
}

/** Items in the order they left, each with the time it left. */
internal class OffscreenOrder<T : Any> {
    private val left = LinkedHashMap<T, Long>()

    val size: Int get() = left.size

    /** [item] left at [now]; one that left before counts from now. */
    fun left(item: T, now: Long) {
        left.remove(item)
        left[item] = now
    }

    /** Whether [item] was tracked; it no longer is. */
    fun returned(item: T): Boolean = left.remove(item) != null

    /** The items to release now, the earliest first: all but the [keep] latest, and any that left [keepMs] or more ago. */
    fun due(keep: Int, keepMs: Long, now: Long): List<T> {
        val out = ArrayList<T>()
        val iterator = left.entries.iterator()
        while (iterator.hasNext()) {
            val (item, at) = iterator.next()
            if (left.size <= keep && now - at < keepMs) break
            out += item
            iterator.remove()
        }
        return out
    }

    /** When the earliest item becomes due by time, or null when none can. */
    fun nextDue(keepMs: Long): Long? {
        val at = left.values.firstOrNull() ?: return null
        return if (keepMs > Long.MAX_VALUE - at) null else at + keepMs
    }

    fun removeAll(predicate: (T) -> Boolean): List<T> {
        val out = left.keys.filter(predicate)
        out.forEach(left::remove)
        return out
    }

    fun drain(): List<T> = left.keys.toList().also { left.clear() }
}
