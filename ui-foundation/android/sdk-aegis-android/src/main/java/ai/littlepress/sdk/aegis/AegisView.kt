package ai.littlepress.sdk.aegis

import ai.littlepress.sdk.export.aegis.AegisArtifact
import ai.littlepress.sdk.export.aegis.AegisRuntimeDecoder
import ai.littlepress.sdk.export.aegis.AegisRuntimeLimits
import ai.littlepress.sdk.export.aegis.AegisUiRuntimeDecoder
import android.app.Dialog
import android.content.Context
import android.content.res.Configuration
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.view.accessibility.AccessibilityNodeInfo
import android.webkit.WebView
import android.widget.Button
import android.widget.FrameLayout
import android.widget.TextView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewFeature
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.net.URI
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionException
import java.util.concurrent.CompletionStage
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import kotlin.math.roundToInt

/** Host owns this snapshot and keeps it outside the program view across retries. */
data class AegisStateSnapshot(val revision: Long, val inputs: JsonObject)

interface AegisStateBinding {
    fun current(): AegisStateSnapshot
    fun subscribe(listener: (AegisStateSnapshot) -> Unit): AutoCloseable
    /** Validate the business identity and commit atomically; reject stale revisions. */
    fun commit(name: String, value: JsonElement, expectedRevision: Long): CompletionStage<AegisStateSnapshot>
}

/**
 * Whether an action has a consequence the user must confirm. Answer five questions: does it spend
 * money, change permissions or settings, read or write private data, send anything outside this
 * app, or do something that cannot be undone? Any "yes" means [Confirm].
 * See docs/architecture/surface-pipeline.md.
 */
enum class AegisConsequence { None, Confirm }

/**
 * What the out-of-frame confirmation shows. Every string is Host text shown as plain text. Each
 * top-level key of the program's raw JSON arguments is either shown, on one or more `fields` or
 * `programText` lines, or listed in `notShown`, never both; an `arg` the program did not send, or
 * a key left out, refuses the call.
 */
data class AegisConfirmation(
    /** The action in the Host's own words, e.g. "Place order". */
    val title: String,
    /** Values the Host looked up or computed for each argument that affects the result. */
    val fields: List<Field>,
    /** Free text that comes from the program, e.g. a message body; shown quoted as program content. */
    val programText: List<ProgramText> = emptyList(),
    /** Arguments not shown, each with the reason they do not affect the result. */
    val notShown: List<NotShown> = emptyList(),
) {
    data class Field(val arg: String, val label: String, val value: String)
    data class ProgramText(val arg: String, val label: String, val text: String)
    data class NotShown(val arg: String, val reason: String)
}

/**
 * An action confirmation for a Host that draws its own, built from the checked [AegisConfirmation].
 * Show every line as plain text, and [programText] apart from the Host's own text.
 */
data class AegisConfirmationRequest(
    /** The registered action name. */
    val action: String,
    val title: String,
    /** Each field as "label: value". */
    val fields: List<Field>,
    /** Free text that came from the program, to show quoted as program content. */
    val programText: List<ProgramText>,
) {
    data class Field(val label: String, val value: String)
    data class ProgramText(val label: String, val text: String)
}

data class AegisAction(
    /** Required; see [AegisConsequence]. */
    val consequence: AegisConsequence,
    /**
     * Called once per invocation. It may read Host data (a trusted quote, a recipient and their
     * versions) into the decoded value, but must never write anything.
     */
    val decode: (JsonElement) -> JsonElement?,
    /** Called before the confirmation, and again after the user confirms. */
    val authorize: (JsonElement) -> Boolean,
    /** Required for [AegisConsequence.Confirm]. Builds the confirmation from the decoded value only. */
    val describe: ((JsonElement) -> AegisConfirmation)? = null,
    /** Executes with the same decoded value that was shown; return `confirmation_stale` if its versions changed. */
    val handle: (JsonElement) -> CompletionStage<AegisActionOutcome>,
    /** One budget for decoding, both authorizations, describing and handling; paused while the user decides. */
    val timeoutMs: Long = 10000,
)

sealed interface AegisActionOutcome {
    data class Succeeded(val value: JsonElement) : AegisActionOutcome
    data object Cancelled : AegisActionOutcome
    data class Rejected(val code: String) : AegisActionOutcome
    data class Failed(val code: String) : AegisActionOutcome
    data class Unknown(val code: String) : AegisActionOutcome
}

/** An on-demand runtime module the page could not get: its asset key and why (see [AegisViewOptions.onModuleFailure]). */
data class AegisModuleFailure(val module: String, val code: String)

data class AegisViewOptions(
    val rawArtifact: ByteArray,
    val policy: AegisPolicy,
    val sourceReader: AegisSourceReader,
    val runtimeReader: AegisRuntimeReader,
    val state: AegisStateBinding,
    val actions: Map<String, AegisAction>,
    val environment: AegisEnvironment = AegisEnvironment(),
    val allowedOpenUrlOrigins: Set<String> = emptySet(),
    /**
     * Opens an allowed link. The SDK shows its own confirmation first and calls this on the main
     * thread only after the user confirms; return true when the platform accepted the request.
     */
    val openUrl: ((String) -> Boolean)? = null,
    /**
     * Optional. Draw action confirmations yourself instead of the SDK's bar. Called on the main
     * thread; complete `true` only after the user's real tap on your Confirm, `false` when they
     * cancel. Close your UI as soon as the cancellation fires: expiry, pause, retry or disposal.
     * An answer after that is ignored. Links always use the SDK's own confirmation.
     */
    val confirmAction: ((AegisConfirmationRequest, AegisCancellation) -> CompletionStage<Boolean>)? = null,
    /**
     * The program's state on the main thread: `loading`, `ready`, `suspended`, `released`,
     * `disposed`, `fallback`, or `failed`. A failure whose reason is known is reported as
     * `failed:<code>`, with the same codes the Web host reports (for example
     * `failed:scene_limit`, `failed:cpu_limit`, `failed:first_frame_timeout`), and
     * `failed:container_failed` when the WebView's renderer is gone, as on iOS; compare with
     * `startsWith("failed")`.
     */
    val onStatus: (String) -> Unit = {},
    /**
     * `aegis-quickjs-ui` only. What the program says happened, on the main thread. Both fields are
     * the program's own untrusted text: check them before acting on them or reading them aloud.
     */
    val onReport: (AegisReport) -> Unit = {},
    /**
     * `aegis-quickjs-ui` only. The program area takes the height its content needs, in dp, up to
     * [maxContentHeightDp]; the Host gets the new height here. Set [autoHeight] to false to keep
     * the height the Host's layout gives the view.
     */
    val onContentSize: (Int) -> Unit = {},
    /**
     * `aegis-quickjs-ui` only. An on-demand module named in the runtime manifest (such as
     * `scene3d.js`) could not be read, or did not match its length and SHA-256. Not fatal: the
     * program keeps running and its 3D view shows a short note. Called on the main thread, with
     * the codes the Web host's `onModuleFailure` reports, so a runtime file that is missing or
     * altered is not mistaken for a device without WebGL (which does not call this).
     */
    val onModuleFailure: (AegisModuleFailure) -> Unit = {},
    val autoHeight: Boolean = true,
    /** 1 or more. */
    val maxContentHeightDp: Int = 4000,
    /**
     * `aegis-quickjs-ui` 2.1.0+ only. Reads one raster image authorized for this answer, by opaque
     * key (never a URL or path). Bytes are verified for PNG/JPEG/WebP magic bytes, header
     * dimensions and manifest limits before reaching the trusted display layer.
     */
    val imageReader: AegisImageReader? = null,
    /** Optional allowlist of opaque image keys authorized for this answer. */
    val allowedImageKeys: Set<String>? = null,
    /**
     * `aegis-quickjs-ui` 2.1.0+ only. Saves one user-initiated canvas PNG export produced by the
     * trusted display layer. When null, `<CanvasExport>` controls are hidden. Never returns a
     * file path or save outcome back to the program.
     */
    val saveImage: AegisImageSaver? = null,
    /**
     * `aegis-quickjs-ui` 2.3.0+ only, off by default. Lets a program's `<ThreeScene>` run its `draw`
     * function, which draws with three.js. Unlike the rest of a program, which QuickJS interprets,
     * that function is a browser script: it runs in a Worker of the program's own WebView page, with
     * no network, page or Host access, and is ended when it stops answering. Its memory cannot be
     * limited. Without this option the scene shows a short note and the rest of the program works.
     */
    val sceneScripts: Boolean = false,
) {
    init { require(maxContentHeightDp >= 1) { "maxContentHeightDp must be 1 or more" } }
}

/** A program's report: a short name and its data, both untrusted. */
data class AegisReport(val name: String, val data: JsonElement)

/**
 * The Host's environment. [appearance] (`aegis-quickjs-ui` only) gives the program area the Host's
 * look; without it the runtime uses its built-in look for [theme]. A view whose environment changes
 * only in [appearance] keeps its program and redraws it; see [AegisController.updateEnvironment].
 */
data class AegisEnvironment(
    val theme: String = "light",
    val locale: String = "en",
    val reducedMotion: Boolean = false,
    val appearance: AegisAppearance? = null,
)

/**
 * Android View usable directly in Compose AndroidView. All public lifecycle calls use the main thread.
 * While it is detached from the window its program counts as off the screen; see [AegisOffscreen].
 * In lists that discard the views they scroll past, get views from an [AegisViewStore].
 */
class AegisView internal constructor(context: Context, options: AegisViewOptions, startHeight: Int) : FrameLayout(context) {
    constructor(context: Context, options: AegisViewOptions) : this(context, options, 0)

    // The container (a list item, Compose's AndroidView holder) may measure this view long before
    // it lays it out: a lazy list composes the next item ahead. The program does not start then;
    // it starts once this view is placed and shown (see [startIfShown]).
    // Compose's holder (AndroidViewHolder) is an ordinary view that is laid out only when its item
    // is placed. Until then it has a layout requested, so View.requestLayout from here stops at
    // it. A request made on the holder itself reaches AndroidViewsHandler.requestLayout, which
    // asks Compose to measure the item again, and Compose does that when it places the item (seen
    // with Compose UI 1.11.2). Left alone, the program's page has no size all that time, lays
    // itself out at no width, and the item scrolls into view at its starting height before
    // jumping to the real one.
    // All this is declared before the controller, whose start below already asks for layout.

    // Whether the container has laid this view out since it was attached to a window.
    private var placed = false
    // Whether the container has measured this view since its content last asked for layout.
    private var known = true
    // Whether the container was asked again since it last measured this view.
    private var askedAgain = false
    // The container's last measure of this view while it has been attached.
    private var widthSpec = 0
    private var heightSpec = 0
    private var measured = false
    // [contentKey] at the last measure.
    private var measuredContent = 0
    private var sizingItself = false
    private var sizeItselfPosted = false

    val controller = AegisController(this, options, startHeight)

    // Until it is shown, the view holds its starting height and no WebView.
    init { controller.awaitShown() }

    private val visibleRect = android.graphics.Rect()
    private val windowPosition = IntArray(2)
    private var startObserver: android.view.ViewTreeObserver? = null
    // Checked before each frame while the program waits to start: scrolling, a parent that
    // becomes visible and a layout all draw a frame.
    private val startCheck = android.view.ViewTreeObserver.OnPreDrawListener { startIfShown(); true }

    /**
     * Starts the waiting program once the container has placed this view and some of it is on
     * the screen: attached, laid out at a size, shown, and within its window's visible area.
     */
    private fun startIfShown() {
        if (!controller.startPending || controller.isDisposed) { stopWatchingStart(); return }
        val shown = placed && isShown && withinWindow()
        if (!aegisShouldStart(isAttachedToWindow, width, shown)) return
        stopWatchingStart()
        controller.startShown()
    }

    /**
     * Whether some of this view is within its window's visible area. A view laid out at a height
     * counts when some of it is visible through its parents' clips. A view laid out without a
     * height (a Host that keeps the area closed until `ready`) has no visible rect, and neither
     * has a parent that is also 0 px tall, so it is measured against its nearest parent with a
     * height instead: it counts when its top edge lies within that parent's visible rect, both
     * edges included, and it overlaps that rect sideways. The parent's rect is clipped by every
     * scroll container, pager and window above it, so an item past the bottom of a half-height
     * panel or a dialog does not count, and a last item at the bottom edge of a list scrolled to
     * its end does. With that parent clipped out entirely the view does not count. With no such
     * parent the window is collapsed around the view, as a popup whose only content it is, and the
     * view counts.
     */
    private fun withinWindow(): Boolean {
        if (height > 0) return getGlobalVisibleRect(visibleRect)
        var area = parent
        while (area is View && area.height == 0) area = area.parent
        if (area !is View) return true
        // getGlobalVisibleRect gives the root view's coordinates, as getLocationInWindow does.
        if (!area.getGlobalVisibleRect(visibleRect)) return false
        getLocationInWindow(windowPosition)
        val left = windowPosition[0]
        val top = windowPosition[1]
        return top >= visibleRect.top && top <= visibleRect.bottom &&
            left < visibleRect.right && left + width > visibleRect.left
    }

    private fun watchStart() {
        if (startObserver != null || !controller.startPending) return
        startObserver = viewTreeObserver.also { it.addOnPreDrawListener(startCheck) }
    }

    private fun stopWatchingStart() {
        startObserver?.takeIf { it.isAlive }?.removeOnPreDrawListener(startCheck)
        startObserver = null
    }

    /**
     * Changes when the content does: which children there are, the sizes they ask for and whether
     * they show. Margins and what is inside a child are not part of it.
     */
    private fun contentKey(): Int {
        var key = childCount
        for (index in 0 until childCount) {
            val child = getChildAt(index)
            key = 31 * key + System.identityHashCode(child)
            key = 31 * key + (child.layoutParams?.width ?: 0)
            key = 31 * key + (child.layoutParams?.height ?: 0)
            key = 31 * key + child.visibility
        }
        return key
    }

    override fun requestLayout() {
        // The content changed while the container has not placed this view. Not every request is
        // one: Compose's holder sets a minimum size before each measure, which requests layout too.
        val waiting = !placed && isAttachedToWindow && contentKey() != measuredContent
        val unheard = waiting && (parent as? View)?.isLayoutRequested == true
        known = false
        super.requestLayout()
        // Tell the container although it has a layout requested, so that it measures this view
        // again when it places it. Only for a changed content: passing on the holder's own
        // requests makes two such views measure each other without end.
        if (unheard) (parent as? View)?.requestLayout()
        // And take the new size now, at the width the container gave last.
        if (waiting && measured && !sizeItselfPosted) { sizeItselfPosted = true; post(::sizeItself) }
    }

    private fun sizeItself() {
        sizeItselfPosted = false
        if (placed || !isAttachedToWindow || !isLayoutRequested) return
        sizingItself = true
        try { measure(widthSpec, heightSpec) } finally { sizingItself = false }
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        if (!sizingItself) { known = true; askedAgain = false; widthSpec = widthMeasureSpec; heightSpec = heightMeasureSpec; measured = true }
        measuredContent = contentKey()
        super.onMeasure(widthMeasureSpec, heightMeasureSpec)
        // The children's place inside this view is known as soon as it is measured.
        if (!placed && isAttachedToWindow) super.onLayout(true, 0, 0, measuredWidth, measuredHeight)
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        // A container that did not hear of the change lays this view out as it measured it before:
        // at the starting height, the page cut off or missing. Ask again once this layout is over
        // and it listens.
        val unanswered = !known
        super.onLayout(changed, left, top, right, bottom)
        placed = true
        startIfShown()
        // Once for each measure by the container: one that drops requests while it moves this view
        // about would otherwise be asked again on every frame.
        if (unanswered && !askedAgain) { askedAgain = true; post { if (!known) requestLayout() } }
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        controller.attached()
        watchStart()
    }

    override fun onDetachedFromWindow() {
        stopWatchingStart()
        controller.detached()
        placed = false
        // The next container measures anew: its width need not be this one's.
        measured = false
        super.onDetachedFromWindow()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        controller.updateFontScale(newConfig.fontScale)
    }
}

private const val LOADING_TEXT = "Loading program…"

/** Whether [AegisOffscreen] keeps and releases programs of [runtimeId]: both Aegis runtimes. */
internal fun aegisOffscreenRuntime(runtimeId: String?) =
    runtimeId == AegisUiRuntimeDecoder.runtimeId || runtimeId == AEGIS_2D_RUNTIME_ID

internal const val AEGIS_2D_RUNTIME_ID = "aegis-quickjs-2d"

/**
 * Whether a waiting program may start: its view is attached, laid out at a width, and [shown]
 * (placed by its container, [View.isShown], and within its window's visible area; a view laid
 * out without a height counts when its top edge is). Its height is not required: a Host may keep
 * the area closed until `ready`.
 */
internal fun aegisShouldStart(attached: Boolean, width: Int, shown: Boolean) = attached && width > 0 && shown

/**
 * Whether a program off the screen is one [AegisOffscreen] keeps and releases: of either runtime,
 * and running ([holdsView]) or still [starting]. One that is [disposed], already [released], or
 * [waiting] to be shown holds no WebView, as a failed one or a fallback does not, and is not.
 */
internal fun aegisReleasable(runtimeId: String?, disposed: Boolean, released: Boolean, waiting: Boolean, holdsView: Boolean, starting: Boolean) =
    !disposed && !released && !waiting && aegisOffscreenRuntime(runtimeId) && (holdsView || starting)
private const val FIRST_HEIGHT_WAIT_MS = 250L

class AegisController internal constructor(private val holder: FrameLayout, private val options: AegisViewOptions, startHeight: Int = 0) {
    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newFixedThreadPool(2) { Thread(it, "littlepress-program-verify").apply { isDaemon = true } }
    private val bridgeDecoder = Executors.newSingleThreadExecutor { Thread(it, "littlepress-program-message").apply { isDaemon = true } }
    private val timer = Executors.newSingleThreadScheduledExecutor { Thread(it, "littlepress-program-watchdog").apply { isDaemon = true } }
    private val instanceId = "lp-${UUID.randomUUID()}"
    private val sessionId = "lp-${UUID.randomUUID()}"
    @Volatile private var epoch = 0L
    private var nonce = ""
    private var view: AegisProgramWebView? = null
    private var page: AegisProgramPage? = null
    private var runtime: VerifiedRuntime? = null
    /** The last frame of a program released while detached, shown until the restart draws. */
    private var snapshot: android.graphics.Bitmap? = null
    private var snapshotView: View? = null
    private var released = false
    /** Attached to a window; detached counts as off the screen. */
    private var onScreen = false
    /** The program area's height when it was released, kept until the restart draws. */
    private var releasedHeight = startHeight.coerceAtLeast(0)
    /** The runtime the artifact names, before it is verified; null when it names none. */
    private val artifactRuntimeId by lazy {
        runCatching {
            Json.parseToJsonElement(options.rawArtifact.decodeToString()).jsonObject["runtime"]?.jsonObject?.get("id")
                ?.jsonPrimitive?.contentOrNull
        }.getOrNull()
    }
    /** Whether the artifact names the `aegis-quickjs-ui` runtime, before it is verified. */
    private val uiArtifact get() = artifactRuntimeId == AegisUiRuntimeDecoder.runtimeId
    /** The Activity this view was made in, if any. */
    internal val activity: android.app.Activity? by lazy {
        var context: Context? = holder.context
        while (context is android.content.ContextWrapper && context !is android.app.Activity) context = context.baseContext
        context as? android.app.Activity
    }
    /** Called after [AegisOffscreen] released this program while it was off the screen. */
    internal var onReleasedOffscreen: (() -> Unit)? = null
    /**
     * Called when this view is off the screen and [AegisOffscreen] will not keep or release it: a
     * program that failed, fell back, or has not started yet.
     */
    internal var onLeftUnkept: (() -> Unit)? = null
    /** Called whenever the view is attached again, also when a list puts it back without asking [AegisViewStore]. */
    internal var onAttached: (() -> Unit)? = null
    /** Confirmations on screen now; the program area keeps its height while any is shown. */
    private var confirmationsShown = 0
    /** The latest content height the program asked for while a confirmation was shown. */
    private var deferredContentHeight: AegisPageMessages.Step.ContentHeight? = null
    /** The latest content height received before first_frame; retained so pre-paint heights do not flash and a sole early height is never lost. */
    private var pendingFirstFrameHeight: AegisPageMessages.Step.ContentHeight? = null
    // A first height smaller than the area, waiting a moment for the one that follows it.
    private var heldFirstHeight: AegisPageMessages.Step.ContentHeight? = null
    /** A release came while an action or output commit was still running; it waits for them. */
    private var releaseWaiting = false
    /** Set while [AegisViewStore] takes the view out of one place to put it in another. */
    internal var moving = false
    private var adoptedSpare = false
    /** The Host's environment now: the one in the options, until [updateEnvironment] replaces it. */
    private var environment = options.environment
    private var fontScale = holder.resources.configuration.fontScale
    private var textZoom = programTextZoom(fontScale, environment.appearance)
    private var reply: JavaScriptReplyProxy? = null
    private var cancellation = AegisCancellation()
    private var subscription: AutoCloseable? = null
    private var firstFrame: ScheduledFuture<*>? = null
    @Volatile private var disposed = false
    private var paused = false
    private var ready = false
    private var hasFirstFrame = false
    private var started = false
    /**
     * The program waits for its view to be shown before it starts: when the view is made, and
     * when a released program's view is attached again. [retry] starts it at once.
     */
    internal var startPending = false
        private set
    private var retryFuture: CompletableFuture<Unit>? = null
    private var admitted: AegisPreparationResult.Ready? = null
    private val confirmations = AegisConfirmations(timer, { task -> main.post(task) }, ::showConfirmation)
    private val actionInvocations = AegisActionInvocations(timer, { task -> main.post(task) }, ::result, confirmations,
        confirmAction = options.confirmAction)
    private val requestHistory = AegisRequestHistory()
    private val linkConfirmation = AegisLinkConfirmation(confirmations)
    private val outputCommits = AegisOutputCommitQueue(timer, { task -> main.post(task) })
    private var statusView: View? = null
    private var latestState: AegisStateSnapshot? = null
    private var latestStateFingerprint = ""

    /**
     * Starts the program over, now: also one whose view has not been shown yet. A program released
     * off the screen starts when its view comes back instead.
     */
    fun retry(): CompletionStage<Unit> = launch(announce = true)

    /**
     * Starts a program that waits for its view to be shown, now: for a Host that loads a program
     * out of sight (a background tab, a pager page), as `start()` does on iOS. One that has
     * started goes on as it is; [retry] starts it over. It does nothing for a program already
     * released off the screen (it waits until its view is shown again) and for a disposed
     * controller, where it returns a completed future; [retry] fails with "disposed" instead.
     */
    fun start(): CompletionStage<Unit> {
        checkMain()
        if (!startPending) return retryFuture ?: CompletableFuture.completedFuture(Unit)
        return launch(announce = true)
    }

    /** The view was made: hold its place and report `loading`; the program starts once it is shown. */
    internal fun awaitShown() {
        checkMain()
        if (disposed) return
        startPending = true
        showStarting()
        notifyStatus("loading")
        announced = true
    }

    /** The view is shown: start the program that waited for it. */
    internal fun startShown() {
        checkMain()
        if (!startPending || disposed) return
        launch(announce = true)
    }

    /** Whether `loading` was already reported for the start that waits, so it is not reported twice. */
    private var announced = false

    private fun launch(announce: Boolean): CompletionStage<Unit> {
        checkMain()
        if (disposed) return CompletableFuture.failedFuture(IllegalStateException("disposed"))
        // Released off the screen: it starts when it comes back, so it stays within AegisOffscreen's count.
        if (released && !onScreen) return CompletableFuture.completedFuture(Unit)
        val alreadyAnnounced = announced
        startPending = false
        announced = false
        retryFuture?.takeIf { !it.isDone }?.let { return it }
        val result = CompletableFuture<Unit>()
        retryFuture = result
        settleAdoption()
        stopCurrent(recyclePage = false)
        val run = ++epoch
        cancellation = AegisCancellation()
        showStarting()
        if (announce && !alreadyAnnounced) notifyStatus("loading")
        // Every registration states its consequence before anything is read or shown.
        if (!registrationsValid(options.actions)) {
            fail("Program unavailable.", "invalid_registration")
            return result
        }
        if (environment.appearance?.let(::appearanceValid) == false) {
            fail("Program unavailable.", "invalid_environment")
            return result
        }
        AegisAdmission.prepareAegisArtifact(options.rawArtifact, options.policy, options.sourceReader, cancellation)
            .whenComplete { preparation, error ->
                if (error != null || preparation !is AegisPreparationResult.Ready) {
                    main.post {
                        if (run == epoch && !disposed) {
                            if (preparation is AegisPreparationResult.Fallback) fallback(preparation.fallbackText)
                            else fail((preparation as? AegisPreparationResult.Failed)?.fallbackText ?: "Program unavailable.")
                        }
                    }
                    return@whenComplete
                }
                if (preparation.artifact.requiredActions.any { it !in options.actions }) {
                    main.post { if (run == epoch && !disposed) fail(preparation.artifact.fallback.text) }
                    return@whenComplete
                }
                AegisRuntimeAssets.load(preparation.artifact.runtime, options.runtimeReader, cancellation, io)
                    .whenComplete { runtime, assetError -> main.post {
                        if (run != epoch || disposed) return@post
                        if (assetError != null || runtime == null) fail(preparation.artifact.fallback.text)
                        else {
                            admitted = preparation
                            runCatching { mount(runtime, preparation, run) }.onFailure { fail(preparation.artifact.fallback.text) }
                        }
                    } }
            }
        return result
    }

    /**
     * A released program keeps its place while it restarts, so a list does not jump. A new one
     * that sizes itself waits at the default height, so a list does not lay out many short
     * "Loading" cards at once and start them all.
     */
    private fun showStarting() {
        if (releasedHeight > 0) showSnapshot()
        else showStatus(LOADING_TEXT, false, minimumHeight = if (uiArtifact && options.autoHeight) defaultProgramHeight() else 0)
    }

    internal fun attached() {
        checkMain()
        onScreen = true
        AegisOffscreen.returned(this)
        onAttached?.invoke()
        resume()
        if (released && !disposed) {
            // It restarts once its view is shown again, not when a list attaches it ahead.
            released = false
            startPending = true
        } else if (hasFirstFrame) {
            // Kept while it was away: the program is still there, so its picture is not needed.
            snapshot = null
            releasedHeight = 0
        }
    }

    internal fun detached() {
        checkMain()
        onScreen = false
        if (moving) {
            // Moved from one place in a list to another: it is back on a window within this turn.
            main.post { if (!onScreen && !disposed) leaveScreen() }
            return
        }
        leaveScreen()
    }

    private fun leaveScreen() {
        // A program waiting to be shown holds no WebView: there is nothing to pause, keep or
        // release. It keeps its place and starts once its view is shown again.
        if (startPending) return
        // A program that has not drawn yet keeps starting: [AegisOffscreen] releases it at once,
        // or it comes back first and goes on. Pausing it here would leave it paused in the middle
        // of its start, before "resume" can reach it, and it would never draw.
        if (hasFirstFrame || !releasable()) pause()
        if (!releasable()) {
            onLeftUnkept?.invoke()
            return
        }
        // Draw the last frame now, while the view still has its window. This is a software draw:
        // WebGL and accelerated canvas content may not come through, and a picture that came out
        // a single colour is dropped rather than shown as if it were the program.
        releasedHeight = view?.height?.takeIf { it > 0 } ?: releasedHeight
        if (hasFirstFrame && !activityGone()) snapshot = view?.takeIf { it.width > 0 && it.height > 0 }?.let { web ->
            runCatching {
                // At most about 2 million pixels (8 MB), however tall the program is.
                val scale = minOf(1f, kotlin.math.sqrt(2_000_000f / (web.width.toFloat() * web.height)))
                android.graphics.Bitmap.createBitmap((web.width * scale).roundToInt().coerceAtLeast(1),
                    (web.height * scale).roundToInt().coerceAtLeast(1), android.graphics.Bitmap.Config.ARGB_8888)
                    .also { picture -> web.draw(android.graphics.Canvas(picture).apply { scale(scale, scale) }) }
                    .takeIf(::hasContent)
            }.getOrNull()
        } ?: snapshot
        AegisOffscreen.left(this, holder.context, drawn = hasFirstFrame)
    }

    /**
     * Whether leaving the screen may release this program: one of either runtime that runs or is
     * still starting. A failed one, a fallback, or one waiting to be shown holds no WebView and
     * stays as it is.
     */
    private fun releasable() = aegisReleasable(artifactRuntimeId, disposed = disposed, released = released,
        waiting = startPending, holdsView = view != null, starting = retryFuture?.isDone == false)

    internal fun activityGone() = activity?.let { it.isDestroyed || it.isFinishing } == true

    internal val isDisposed get() = disposed

    /** The height the program takes in its list: its view's, or the one kept while it restarts. */
    internal fun placeHeight() = view?.height?.takeIf { it > 0 } ?: releasedHeight

    /**
     * [AegisOffscreen] releases this program while it is off the screen: its WebView is destroyed
     * and it starts over when the view is attached again. [forGood] when its Activity is gone:
     * nothing is drawn in its place.
     */
    internal fun releaseOffscreen(forGood: Boolean) {
        checkMain()
        // Already released: it stays among the store's released views.
        if (onScreen || released) return
        if (!releasable()) {
            onLeftUnkept?.invoke()
            return
        }
        // An action the Host is still running, or an output being written, would lose its result
        // with the program. Wait for them; then the program leaves the screen again, as the latest.
        if (!forGood && busy()) {
            waitToRelease()
            return
        }
        released = true
        settleAdoption()
        stopCurrent()
        // This start is over; attaching again starts a new one.
        retryFuture?.complete(Unit)
        if (forGood) snapshot = null else showSnapshot()
        notifyStatus("released")
        onReleasedOffscreen?.invoke()
    }

    private fun busy() = actionInvocations.busy || outputCommits.busy

    private fun waitToRelease() {
        if (releaseWaiting) return
        releaseWaiting = true
        main.postDelayed({
            releaseWaiting = false
            if (disposed || onScreen || released) return@postDelayed
            if (busy()) waitToRelease() else AegisOffscreen.left(this, holder.context, drawn = hasFirstFrame)
        }, 500)
    }

    /**
     * [AegisViewStore] stops a program [AegisOffscreen] does not keep (one that failed, fell back
     * or has not started) once it is off the screen. Unlike [dispose], the view stays
     * usable: attached again, by the store or by a list that kept it, the program starts over.
     */
    internal fun stopOffscreen() {
        checkMain()
        // A program waiting to be shown holds nothing to stop; released means one that had started.
        if (disposed || onScreen || released || startPending) return
        releasedHeight = holder.height.takeIf { it > 0 } ?: releasedHeight
        released = true
        snapshot = null
        settleAdoption()
        stopCurrent()
        retryFuture?.complete(Unit)
        showSnapshot()
        notifyStatus("released")
    }

    /** Whether a picture shows anything: 64 samples across it are not all one colour. */
    private fun hasContent(picture: android.graphics.Bitmap): Boolean {
        val first = picture.getPixel(0, 0)
        for (row in 0 until 8) for (column in 0 until 8) {
            val x = (picture.width - 1) * column / 7
            val y = (picture.height - 1) * row / 7
            if (picture.getPixel(x, y) != first) return true
        }
        return false
    }

    /** The released program's place: its last picture, or an empty area of the same height. */
    private fun showSnapshot() {
        if (releasedHeight <= 0) return
        val image = android.widget.ImageView(holder.context).apply {
            snapshot?.let(::setImageBitmap)
            scaleType = android.widget.ImageView.ScaleType.FIT_XY
            // The picture is not the program; screen readers hear that it is starting, as on the first load.
            contentDescription = LOADING_TEXT
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
        }
        snapshotView?.let(holder::removeView)
        snapshotView = image
        holder.addView(image, FrameLayout.LayoutParams(-1, releasedHeight))
    }

    fun pause() {
        checkMain()
        if (paused || disposed) return
        paused = true
        saveGeneration++
        firstFrame?.cancel(false)
        // Hidden or paused is not the user refusing: revoke without counting.
        confirmations.suspend()
        send("pause", buildJsonObject { })
        view?.onPause()
        notifyStatus("suspended")
    }

    fun resume() {
        checkMain()
        if (!paused || disposed) return
        paused = false
        confirmations.resume()
        notifyStatus(if (hasFirstFrame) "ready" else "loading")
        view?.onResume()
        if (ready) {
            sendState(options.state.current())
            send("resume", buildJsonObject { })
        }
        if (!hasFirstFrame && view != null) startFirstFrameWatchdog(epoch)
    }

    internal fun updateFontScale(fontScale: Float) {
        checkMain()
        this.fontScale = fontScale
        textZoom = programTextZoom(fontScale, environment.appearance)
        view?.settings?.textZoom = textZoom
    }

    /**
     * Gives the program a new environment, for example after the user switched the theme. When only
     * the appearance changed (or, with an appearance on both sides, the light/dark theme), an
     * `aegis-quickjs-ui` program changes its look and redraws without restarting; a different
     * locale or reduced motion, or a theme change without an appearance, starts it over. Main thread.
     * Throws [IllegalArgumentException] (`invalid_environment`) when the appearance has a field out of range.
     */
    fun updateEnvironment(next: AegisEnvironment) {
        checkMain()
        require(next.appearance?.let(::appearanceValid) != false) { "invalid_environment" }
        if (disposed || next == environment) return
        // Only the UI runtime takes a new theme in place; a 2D or 3D program starts over for it.
        val restart = !reusableWith(environment, next) || (runtime?.ui == false && next.theme != environment.theme)
        environment = next
        textZoom = programTextZoom(fontScale, next.appearance)
        view?.settings?.textZoom = textZoom
        view?.setBackgroundColor(programBackground())
        if (restart) {
            if (view != null || retryFuture?.isDone == false) retry()
            return
        }
        // Not connected yet: the launch carries the new environment.
        if (runtime?.ui == true && started) send("environment", environmentJson(next))
    }

    private fun programBackground(): Int = environment.appearance?.let { cssColorToArgb(it.colors.bg) } ?: android.graphics.Color.TRANSPARENT

    fun dispose() {
        checkMain()
        if (disposed) return
        disposed = true
        AegisOffscreen.returned(this)
        snapshot = null
        settleAdoption()
        stopCurrent()
        retryFuture?.complete(Unit)
        actionInvocations.clear()
        timer.shutdownNow()
        io.shutdownNow()
        bridgeDecoder.shutdownNow()
        notifyStatus("disposed")
    }

    private fun stopCurrent(recyclePage: Boolean = true) {
        deferredContentHeight = null
        pendingFirstFrameHeight = null
        heldFirstHeight = null
        val oldEpoch = epoch
        epoch++
        saveGeneration++
        savingImage = false
        if (started && reply != null) {
            val disposal = buildJsonObject {
                put("bridge_version", 1); put("instance_id", instanceId); put("session_id", sessionId)
                put("execution_epoch", oldEpoch); put("request_id", "host-${UUID.randomUUID()}")
                put("kind", "dispose"); put("payload", buildJsonObject { })
            }
            runCatching { reply?.postMessage(disposal.toString()) }
        }
        cancellation.cancel()
        confirmations.revoke(report = false)
        outputCommits.retire()
        firstFrame?.cancel(false)
        firstFrame = null
        runCatching { subscription?.close() }
        subscription = null
        reply = null
        ready = false
        hasFirstFrame = false
        started = false
        runtimeLaunchMembers = null
        requestHistory.clear()
        requestedImageKeys.clear()
        deliveredImageBytes = 0
        savingImage = false
        lastSavedImageAt = 0L
        latestState = null
        latestStateFingerprint = ""
        statusView = null
        admitted = null
        actionInvocations.retire()
        // The page goes back to the pool with a new origin, or is destroyed when the pool is full.
        // A retry starts on a new page, as on iOS: the old one may be why it is retried.
        page?.let { if (recyclePage) AegisPrewarm.recycle(it) else it.destroy() }
        page = null
        view = null
        runtime = null
        holder.removeAllViews()
        snapshotView = null
    }

    private fun mount(runtime: VerifiedRuntime, preparation: AegisPreparationResult.Ready, run: Long) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) || !acceptState(options.state.current(), preparation.artifact)) {
            fail(preparation.artifact.fallback.text)
            return
        }
        // A prepared spare already loaded the same verified bootstrap; otherwise start one now.
        val spare = AegisPrewarm.take(preparation.artifact.runtime.manifestSha256)
        adoptedSpare = spare != null
        val page = spare
            ?: AegisProgramPage(holder.context, runtime, preparation.artifact.runtime.manifestSha256)
        nonce = page.nonce
        val web = page.web
        web.internalScrollEnabled = !(runtime.ui && options.autoHeight)
        web.settings.textZoom = textZoom
        // The appearance's background from the start, so the area does not flash before the first frame.
        web.setBackgroundColor(programBackground())
        this.page = page
        view = web
        this.runtime = runtime
        runtimeLaunchMembers = runtime.launchMembers
        holder.removeAllViews()
        statusView = null
        // A program that sizes itself starts at its height before it was released, or a modest
        // default, so a list does not lay out every card at zero height and start them all at once.
        val startHeight = when {
            !runtime.ui || !options.autoHeight -> -1
            releasedHeight > 0 -> releasedHeight
            else -> defaultProgramHeight()
        }
        holder.addView(web, FrameLayout.LayoutParams(-1, startHeight))
        // Either runtime: the last frame covers the restarting page until its first frame.
        if (releasedHeight > 0) showSnapshot()
        subscription = options.state.subscribe { state -> main.post {
            if (run == epoch && !disposed && acceptState(state, preparation.artifact) && ready) sendState(state)
        } }
        if (paused) web.onPause() else startFirstFrameWatchdog(run)
        page.adopt(holder.context, object : AegisProgramPage.Owner {
            override fun pageMessage(text: String, proxy: JavaScriptReplyProxy) {
                if (run == epoch && !disposed) receive(text, proxy, preparation)
            }
            override fun pageFailed() {
                if (run == epoch && !disposed) fail(preparation.artifact.fallback.text, AegisPageMessages.PAGE_FAILED)
            }
        })
    }

    private fun receive(text: String, proxy: JavaScriptReplyProxy, preparation: AegisPreparationResult.Ready) {
        val byteSize = text.toByteArray(Charsets.UTF_8).size
        val verifiedRuntime = runtime
        val saveLimits = verifiedRuntime?.imageLimits
        val allowSaveResource = byteSize > AegisRuntimeLimits.messageBytes
            && started && proxy === reply && verifiedRuntime?.ui == true
            && saveLimits != null && options.saveImage != null
            && byteSize <= AegisHostImageValidator.maxSaveMessageBytes(saveLimits)
        if (byteSize > AegisRuntimeLimits.messageBytes && !allowSaveResource) return
        val message = try { Json.parseToJsonElement(text).jsonObject } catch (_: Exception) { return }
        if (byteSize > AegisRuntimeLimits.messageBytes && (message["type"] as? JsonPrimitive)?.contentOrNull != "lp-image-save") return
        if (!started) {
            if (message.keys != setOf("type", "nonce", "bridge_version") || message["type"]?.jsonPrimitive?.content != "lp-bootstrap-ready" || message["nonce"]?.jsonPrimitive?.content != nonce || message["bridge_version"]?.jsonPrimitive?.intOrNull != 1) return
            started = true
            reply = proxy
            val state = options.state.current()
            if (!acceptState(state, preparation.artifact)) { fail(preparation.artifact.fallback.text); return }
            val launch = buildJsonObject {
                put("type", "lp-launch")
                put("identity", identity())
                put("artifact", Json.encodeToJsonElement(preparation.artifact))
                put("sourceText", preparation.sourceText)
                put("state", stateJson(state))
                put("environment", environmentJson(environment))
                runtime?.imageLimits?.let { limits -> put("imageLimits", Json.encodeToJsonElement(limits)) }
                put("canSaveImage", runtime?.imageLimits != null && options.saveImage != null)
                put("canRunSceneScripts", options.sceneScripts)
            }
            // The runtime sources were escaped once when verified; append them as the last members.
            // A runtime whose page serves its display and Worker launches without them.
            val members = runtimeLaunchMembers ?: run { fail(preparation.artifact.fallback.text); return }
            val launchText = if (members.isEmpty()) launch.toString() else launch.toString().dropLast(1) + "," + members + "}"
            runCatching { proxy.postMessage(launchText) }.onFailure { fail(preparation.artifact.fallback.text) }
            return
        }
        if (proxy !== reply) return
        val ui = runtime?.ui == true
        if (ui && (message["type"] as? JsonPrimitive)?.contentOrNull == "lp-module-request") {
            requestModule(message, proxy)
            return
        }
        if (ui && (message["type"] as? JsonPrimitive)?.contentOrNull == "lp-image-request") {
            requestImage(message, proxy)
            return
        }
        if (ui && (message["type"] as? JsonPrimitive)?.contentOrNull == "lp-image-save") {
            saveExportedImage(message, proxy)
            return
        }
        bridgeDecoder.execute {
            val decoded = runCatching {
                if (ui) AegisUiRuntimeDecoder.decodeEnvelope(text.toByteArray())
                else AegisRuntimeDecoder.decodeEnvelope(text.toByteArray())
            }.getOrNull()
            main.post { if (decoded != null && !disposed) handleEnvelope(decoded, preparation) }
        }
    }

    /**
     * The page asks for an on-demand module named in the verified manifest. Its bytes are read
     * through the Host's runtime reader and checked against the manifest's length and hash before
     * any of it is sent; anything else gets an empty answer, which the page treats as unavailable.
     */
    private fun requestModule(message: JsonObject, proxy: JavaScriptReplyProxy) {
        val verified = runtime ?: return
        val key = AegisPageMessages.moduleRequestKey(message, nonce) ?: return
        val run = epoch
        AegisRuntimeAssets.module(verified, key, options.runtimeReader, cancellation, io).whenComplete { source, error ->
            main.post {
                if (run != epoch || disposed || proxy !== reply) return@post
                val answer = buildJsonObject {
                    put("type", "lp-module")
                    put("asset_key", key)
                    if (error == null && source != null) put("source", source) else put("source", JsonNull)
                }
                runCatching { proxy.postMessage(answer.toString()) }
                if (error != null) {
                    val code = ((error as? CompletionException)?.cause ?: error).let { (it as? AegisModuleReadException)?.code } ?: "asset_read_failed"
                    if (code != "cancelled") {
                        try { options.onModuleFailure(AegisModuleFailure(key, code)) } catch (_: Exception) { /* Host observers cannot break the container. */ }
                    }
                }
            }
        }
    }

    private val requestedImageKeys = mutableSetOf<String>()
    private var deliveredImageBytes = 0
    private var savingImage = false
    private var saveGeneration = 0L
    private var lastSavedImageAt = 0L

    /**
     * Handles one Display-encoded canvas PNG export for `aegis-quickjs-ui` 2.1.0+ over the
     * independent resource channel. Checks base64 length before decoding, re-verifies PNG magic
     * bytes and IHDR dimensions against manifest `image_limits`, binds execution to the current
     * run epoch and active state (invalidated across pause/resume), and never reports a path or
     * save outcome back to the page.
     */
    private fun saveExportedImage(message: JsonObject, proxy: JavaScriptReplyProxy) {
        val verified = runtime ?: return
        val limits = verified.imageLimits ?: return
        val saver = options.saveImage ?: return
        if (!hasFirstFrame || paused || disposed || savingImage) return
        val now = SystemClock.uptimeMillis()
        if (lastSavedImageAt > 0L && now - lastSavedImageAt < 400L) return
        val request = AegisPageMessages.imageSaveRequest(message, nonce) ?: return
        if (request.mediaType != "image/png") return
        val maxBase64 = AegisHostImageValidator.maxSaveBase64Length(limits)
        if (request.dataBase64.isEmpty() || request.dataBase64.length > maxBase64) return
        val filename = AegisHostImageValidator.sanitizePngFilename(request.filename)
        val run = epoch
        val gen = saveGeneration
        savingImage = true
        lastSavedImageAt = now
        CompletableFuture.supplyAsync({
            val decoded = runCatching {
                android.util.Base64.decode(request.dataBase64, android.util.Base64.DEFAULT)
            }.getOrNull() ?: return@supplyAsync null
            if (AegisHostImageValidator.inspectPng(decoded, limits) == null) return@supplyAsync null
            decoded
        }, io).whenComplete { bytes, error ->
            main.post {
                if (run != epoch || gen != saveGeneration || disposed || paused || !hasFirstFrame || proxy !== reply) {
                    if (run == epoch) savingImage = false
                    return@post
                }
                if (error != null || bytes == null) {
                    savingImage = false
                    return@post
                }
                runCatching { saver.save(filename, "image/png", bytes) }
                    .onSuccess { stage ->
                        stage.whenComplete { _, _ ->
                            main.post { if (run == epoch) savingImage = false }
                        }
                    }
                    .onFailure { savingImage = false }
            }
        }
    }

    /**
     * Reads one answer-authorized raster image for `aegis-quickjs-ui` 2.1.0+, verifies PNG/JPEG/WebP
     * magic bytes, header dimensions and manifest limits, and returns it over the independent
     * resource channel (leaving the 32 KiB business JSON envelope bridge untouched).
     */
    private fun requestImage(message: JsonObject, proxy: JavaScriptReplyProxy) {
        val verified = runtime ?: return
        val key = AegisPageMessages.imageRequestKey(message, nonce) ?: return
        fun replyNull() {
            val answer = buildJsonObject {
                put("type", "lp-image")
                put("image_key", key)
                put("media_type", JsonNull)
                put("data_base64", JsonNull)
            }
            runCatching { proxy.postMessage(answer.toString()) }
        }
        val limits = verified.imageLimits ?: run { replyNull(); return }
        val reader = options.imageReader ?: run { replyNull(); return }
        if (!AegisHostImageValidator.isValidKey(key)) { replyNull(); return }
        val allowed = options.allowedImageKeys
        if (allowed != null && key !in allowed) { replyNull(); return }
        if (key !in requestedImageKeys) {
            if (requestedImageKeys.size >= limits.maxKeys) { replyNull(); return }
            requestedImageKeys.add(key)
        }
        val run = epoch
        val activeCancellation = cancellation
        CompletableFuture.supplyAsync({
            AegisHostImageValidator.readBounded(key, limits, reader, activeCancellation)
        }, io).whenComplete { resolved, error ->
            main.post {
                if (run != epoch || disposed || proxy !== reply) return@post
                if (error != null || resolved == null || deliveredImageBytes + resolved.second.size > limits.totalBytes) {
                    replyNull()
                    return@post
                }
                deliveredImageBytes += resolved.second.size
                val encoded = android.util.Base64.encodeToString(resolved.second, android.util.Base64.NO_WRAP)
                val answer = buildJsonObject {
                    put("type", "lp-image")
                    put("image_key", key)
                    put("media_type", resolved.first)
                    put("data_base64", encoded)
                }
                runCatching { proxy.postMessage(answer.toString()) }
            }
        }
    }

    private var runtimeLaunchMembers: String? = null

    private fun handleEnvelope(message: ai.littlepress.sdk.export.aegis.AegisEnvelope, preparation: AegisPreparationResult.Ready) {
        if (message.instanceId != instanceId || message.sessionId != sessionId || message.executionEpoch != epoch) return
        val artifact = preparation.artifact
        val rules = AegisPageMessages(artifact.clientEffects, options.policy.clientEffects, options.allowedOpenUrlOrigins,
            options.autoHeight, options.maxContentHeightDp)
        when (val step = rules.route(message.kind, message.requestId, message.payload, paused, hasFirstFrame, requestHistory)) {
            is AegisPageMessages.Step.Report -> { runCatching { options.onReport(AegisReport(step.name, step.data)) }; return }
            is AegisPageMessages.Step.ContentHeight -> { handleContentHeight(step); return }
            is AegisPageMessages.Step.Refuse -> { result(message.requestId, false, errorCode = step.code); return }
            is AegisPageMessages.Step.Fail -> { fail(artifact.fallback.text, step.code); return }
            AegisPageMessages.Step.Ignore -> return
            AegisPageMessages.Step.Handle -> Unit
        }
        when (message.kind) {
            "ready" -> {
                if (ready) return
                ready = true
                val state = options.state.current()
                if (acceptState(state, preparation.artifact)) {
                    sendState(state)
                    if (paused) send("pause", buildJsonObject { })
                }
            }
            "first_frame" -> {
                val revision = message.payload["state_revision"]?.jsonPrimitive?.longOrNull
                if (!ready || hasFirstFrame || revision != options.state.current().revision) return
                firstFrame?.cancel(false); hasFirstFrame = true
                pendingFirstFrameHeight?.let { pending ->
                    pendingFirstFrameHeight = null
                    settleFirstHeight(pending)
                }
                showStatus("", false); notifyStatus("ready")
                snapshotView?.let(holder::removeView)
                snapshotView = null
                snapshot = null
                releasedHeight = 0
                settleAdoption()
                retryFuture?.complete(Unit)
            }
            "set_output" -> setOutput(message, artifact)
            "invoke" -> invoke(message, artifact)
            "client_effect" -> openUrl(message)
        }
    }

    private fun setOutput(message: ai.littlepress.sdk.export.aegis.AegisEnvelope, artifact: AegisArtifact) {
        val run = epoch
        val accepted = outputCommits.enqueue(commit = { isPending ->
            val payload = message.payload
            val name = payload["name"]?.jsonPrimitive?.content
            val value = payload["value"]
            val revision = payload["expected_revision"]?.jsonPrimitive?.longOrNull
            val port = name?.let(artifact.outputs::get)
            if (name == null || value == null || revision == null || port == null ||
                !valueMatches(value, port.type, port.nullable)) {
                CompletableFuture.failedFuture(IllegalArgumentException("state_rejected"))
            } else commitAegisOutput(options.state, name, value, revision) {
                isPending() && run == epoch && !disposed
            }
        }, settle = { state, error, timedOut ->
            if (run == epoch && !disposed) {
                if (!timedOut && error == null && state != null && acceptState(state, artifact)) {
                    if (run == epoch) result(message.requestId, true, stateJson(state))
                } else {
                    recoverAegisOutput(options.state, { run == epoch && !disposed }) { current ->
                        if (current == null || !acceptState(current, artifact)) fail(artifact.fallback.text)
                        else if (run == epoch) {
                            sendState(current)
                            if (run == epoch) result(message.requestId, false, errorCode = if (timedOut) "output_timeout" else "state_rejected")
                        }
                    }
                }
            }
        })
        if (!accepted) result(message.requestId, false, errorCode = "output_capacity")
    }

    private fun invoke(message: ai.littlepress.sdk.export.aegis.AegisEnvelope, artifact: AegisArtifact) {
        val payload = message.payload
        val name = payload["name"]?.jsonPrimitive?.content ?: return
        val args = payload["args"] ?: return
        val id = payload["invocation_id"]?.jsonPrimitive?.content ?: return
        actionInvocations.invoke(message.requestId, name, args, id, options.actions[name],
            name in artifact.requiredActions && name in options.policy.surfaceActions, paused = paused)
    }

    /** [AegisPageMessages] has checked the link against the artifact, the policy and the allowed origins. */
    private fun openUrl(message: ai.littlepress.sdk.export.aegis.AegisEnvelope) {
        val url = message.payload["url"]?.jsonPrimitive?.content ?: return
        val run = epoch
        linkConfirmation.request(url, options.openUrl) { activated, code ->
            if (run == epoch && !disposed) {
                if (activated) result(message.requestId, true, linkActivatedValue())
                else result(message.requestId, false, errorCode = code ?: "effect_rejected")
            }
        }
    }

    /**
     * Draw the SDK's bar over the program view, inside this view and outside the WebView. When this
     * view is too short to show the title, the details and the buttons together, or the Host shrinks
     * it while the bar is shown, the same bar moves into a native dialog.
     */
    private fun showConfirmation(prompt: AegisConfirmationPrompt): () -> Unit {
        val program = view
        val run = epoch
        val focusedBefore = holder.rootView.findFocus()
        var shown = AegisConfirmationBar(holder.context, prompt, environment)
        var dialog: Dialog? = null
        var closed = false
        fun moveToDialog() {
            if (closed || dialog != null) return
            val bar = if (shown.parent == null) shown else AegisConfirmationBar(holder.context, prompt, environment)
            // Confirm appears in a new place: a tap meant for what was there must not accept it.
            armWhenDrawn(bar, prompt)
            dialog = confirmationDialog(holder.context, bar) { prompt.cancel() }.also { it.show() }
            holder.removeView(shown)
            shown = bar
            bar.focusInitially()
        }
        if (shown.fits(holder.width, holder.height)) {
            val bar = shown
            armWhenDrawn(bar, prompt)
            holder.addView(bar, FrameLayout.LayoutParams(-1, -1))
            bar.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
                bar.post { if (!closed && !bar.fits(bar.width, bar.height)) runCatching { moveToDialog() } }
            }
            bar.focusInitially()
        } else moveToDialog()
        val uncover = program?.let(::cover)
        confirmationsShown++
        val stopWatching = rearmWhenMoved(prompt) { shown }
        return {
            stopWatching()
            val bar = shown
            // A modal dialog held focus for as long as it was shown.
            val keyboardFocus = dialog != null || bar.hasFocus()
            val accessibilityFocus = dialog != null || bar.hasAccessibilityFocus()
            closed = true
            dialog?.dismiss()
            holder.removeView(bar)
            uncover?.invoke()
            confirmationsShown--
            if (confirmationsShown == 0) deferredContentHeight?.let { deferredContentHeight = null; resizeToContent(it) }
            // Focus still in the bar goes back to where it was, usually the program, so D-pad and
            // TalkBack continue from there. Focus the user moved elsewhere stays; a paused or
            // retired program gets nothing.
            if ((keyboardFocus || accessibilityFocus) && run == epoch && !paused && !disposed) {
                val target = focusedBefore?.takeIf { it.isAttachedToWindow && it.isShown } ?: program
                if (keyboardFocus) target?.requestFocus()
                if (accessibilityFocus) target?.performAccessibilityAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, null)
            }
        }
    }

    /**
     * The arming delay starts when the bar is first drawn, not when it was requested: a dialog or a
     * slow frame can take longer than the delay to reach the screen.
     */
    private fun armWhenDrawn(bar: View, prompt: AegisConfirmationPrompt) {
        prompt.holdUntilShown()
        bar.viewTreeObserver.addOnPreDrawListener(object : ViewTreeObserver.OnPreDrawListener {
            override fun onPreDraw(): Boolean {
                bar.viewTreeObserver.removeOnPreDrawListener(this)
                prompt.rearm()
                return true
            }
        })
    }

    /**
     * Confirm may not accept a tap meant for something else: whenever the bar moves on the screen
     * (the Host's layout changes, a list scrolls), the arming delay starts again.
     */
    private fun rearmWhenMoved(prompt: AegisConfirmationPrompt, bar: () -> View): () -> Unit {
        val last = IntArray(4)
        var known: View? = null
        val observer = holder.viewTreeObserver
        val listener = ViewTreeObserver.OnPreDrawListener {
            val current = bar()
            val at = IntArray(2)
            current.getLocationOnScreen(at)
            val now = intArrayOf(at[0], at[1], current.width, current.height)
            if (known === current && !now.contentEquals(last)) prompt.rearm()
            now.copyInto(last)
            known = current
            true
        }
        observer.addOnPreDrawListener(listener)
        return { (if (observer.isAlive) observer else holder.viewTreeObserver).removeOnPreDrawListener(listener) }
    }

    /** While a confirmation is shown, the program behind it is hidden from TalkBack and cannot take focus. */
    private fun cover(program: WebView): () -> Unit {
        val focusable = program.focusable
        val focusableInTouchMode = program.isFocusableInTouchMode
        val descendants = program.descendantFocusability
        program.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        program.descendantFocusability = ViewGroup.FOCUS_BLOCK_DESCENDANTS
        program.isFocusable = false
        return {
            program.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
            program.descendantFocusability = descendants
            program.focusable = focusable
            program.isFocusableInTouchMode = focusableInTouchMode
        }
    }

    private fun result(requestId: String, ok: Boolean, value: JsonElement = JsonNull, errorCode: String = "failed") {
        val payload = if (ok) buildJsonObject { put("ok", true); put("value", value) } else buildJsonObject { put("ok", false); put("error", buildJsonObject { put("code", errorCode) }) }
        if (!send("result", payload, requestId)) send("result", buildJsonObject { put("ok", false); put("error", buildJsonObject { put("code", "invalid_result") }) }, requestId)
    }

    private fun sendState(state: AegisStateSnapshot) {
        if (!send("state", stateJson(state))) fail(admitted?.artifact?.fallback?.text ?: "Program unavailable.")
    }

    private fun send(kind: String, payload: JsonElement, requestId: String = "host-${UUID.randomUUID()}"): Boolean {
        if (!started || disposed) return false
        val envelope = buildJsonObject {
            put("bridge_version", 1); put("instance_id", instanceId); put("session_id", sessionId)
            put("execution_epoch", epoch); put("request_id", requestId); put("kind", kind); put("payload", payload)
        }
        val encoded = envelope.toString().toByteArray(Charsets.UTF_8)
        val checked = runCatching {
            if (runtime?.ui == true) AegisUiRuntimeDecoder.decodeEnvelope(encoded) else AegisRuntimeDecoder.decodeEnvelope(encoded)
        }
        if (checked.isFailure) return false
        return runCatching { reply?.postMessage(envelope.toString()) != null }.getOrDefault(false)
    }

    private fun acceptState(state: AegisStateSnapshot, artifact: AegisArtifact): Boolean {
        val previous = latestState
        if (previous != null && state.revision < previous.revision) return false
        if (state.inputs.any { (name, value) -> artifact.inputs[name]?.let { valueMatches(value, it.type, it.nullable) } != true } ||
            runCatching { AegisRuntimeDecoder.decodeState(stateJson(state).toString().toByteArray()) }.isFailure) {
            fail(artifact.fallback.text)
            return false
        }
        val fingerprint = canonicalJson(state.inputs)
        if (previous != null && state.revision == previous.revision && fingerprint != latestStateFingerprint) {
            fail(artifact.fallback.text)
            return false
        }
        latestState = state
        latestStateFingerprint = fingerprint
        return true
    }

    private fun identity() = buildJsonObject { put("bridge_version", 1); put("instance_id", instanceId); put("session_id", sessionId); put("execution_epoch", epoch) }
    private fun stateJson(state: AegisStateSnapshot) = buildJsonObject { put("revision", state.revision); put("inputs", state.inputs) }

    private fun startFirstFrameWatchdog(run: Long) {
        firstFrame?.cancel(false)
        firstFrame = timer.schedule({ main.post { if (run == epoch && !paused && !disposed) fail(admitted?.artifact?.fallback?.text ?: "Program unavailable.", "first_frame_timeout") } }, AegisRuntimeLimits.firstFrameMs.toLong(), TimeUnit.MILLISECONDS)
    }

    /** Let the prewarmer build its next spare once this view's start no longer competes with it. */
    private fun settleAdoption() {
        if (adoptedSpare) { adoptedSpare = false; AegisPrewarm.adoptionSettled() }
    }

    private fun fail(text: String, code: String? = null) {
        settleAdoption()
        stopCurrent()
        showStatus(text, true)
        notifyStatus(code?.let { "failed:$it" } ?: "failed")
        retryFuture?.complete(Unit)
    }

    private fun fallback(text: String) {
        settleAdoption()
        stopCurrent()
        showStatus(text, false)
        notifyStatus("fallback")
        retryFuture?.complete(Unit)
    }

    private fun defaultProgramHeight() = (240 * holder.resources.displayMetrics.density).roundToInt()

    private fun showStatus(text: String, retry: Boolean, minimumHeight: Int = 0) {
        statusView?.let(holder::removeView)
        statusView = null
        if (text.isEmpty()) return
        val panel = android.widget.LinearLayout(holder.context).apply {
            orientation = android.widget.LinearLayout.VERTICAL
            this.minimumHeight = minimumHeight
        }
        panel.addView(TextView(holder.context).apply { this.text = text; textSize = 16f })
        if (retry) panel.addView(Button(holder.context).apply { this.text = "Retry"; setOnClickListener { this@AegisController.retry() } })
        holder.addView(panel, FrameLayout.LayoutParams(-1, -2))
        statusView = panel
    }

    /**
     * The height the page reported before its first frame. The page measures the frame it has just
     * announced a moment after announcing it, so this one is often of its still empty root: taking
     * it would fold an area that waits at its starting height down to a line and open it again.
     * A height that would shrink the area waits briefly for the report that follows.
     */
    private fun settleFirstHeight(step: AegisPageMessages.Step.ContentHeight) {
        val current = view?.layoutParams?.height ?: return
        if (current <= 0 || (step.dp * holder.resources.displayMetrics.density).roundToInt() >= current) { resizeToContent(step); return }
        heldFirstHeight = step
        val run = epoch
        main.postDelayed({ if (run == epoch && !disposed) heldFirstHeight?.let { held -> heldFirstHeight = null; resizeToContent(held) } }, FIRST_HEIGHT_WAIT_MS)
    }

    private fun handleContentHeight(step: AegisPageMessages.Step.ContentHeight) {
        if (!hasFirstFrame) {
            pendingFirstFrameHeight = step
            return
        }
        heldFirstHeight = null
        resizeToContent(step)
    }

    /**
     * The program area takes the height its content needs (CSS pixels are dp in a WebView).
     * [AegisPageMessages] has already limited it to [AegisViewOptions.maxContentHeightDp].
     */
    private fun resizeToContent(step: AegisPageMessages.Step.ContentHeight) {
        val web = view ?: return
        if (runtime?.ui != true) return
        // A program could move Confirm under the user's finger by changing its height; it waits.
        if (confirmationsShown > 0) { deferredContentHeight = step; return }
        web.internalScrollEnabled = step.overflows
        val pixels = (step.dp * holder.resources.displayMetrics.density).roundToInt()
        val params = web.layoutParams ?: return
        if (params.height != pixels) {
            params.height = pixels
            web.layoutParams = params
        }
        runCatching { options.onContentSize(step.dp) }
    }

    private fun notifyStatus(status: String) {
        try { options.onStatus(status) } catch (_: Exception) { /* Host observers cannot break the container. */ }
    }

    private fun checkMain() { check(Looper.myLooper() == Looper.getMainLooper()) { "AegisController must be used on the main thread" } }
}

internal fun valueMatches(value: JsonElement, type: String, nullable: Boolean): Boolean = if (value == JsonNull) nullable else when (type) {
    "string" -> value is JsonPrimitive && value.isString
    "boolean" -> value is JsonPrimitive && !value.isString && value.booleanOrNull != null
    "number" -> value is JsonPrimitive && !value.isString && value.doubleOrNull?.isFinite() == true
    "json" -> true
    else -> false
}

internal fun canonicalJson(value: JsonElement): String = when (value) {
    is JsonObject -> value.entries.sortedBy { it.key }.joinToString(",", "{", "}") { "${JsonPrimitive(it.key)}:${canonicalJson(it.value)}" }
    is kotlinx.serialization.json.JsonArray -> value.joinToString(",", "[", "]") { canonicalJson(it) }
    is JsonPrimitive -> if (!value.isString && value.booleanOrNull == null && value != JsonNull)
        java.math.BigDecimal(value.content).stripTrailingZeros().toPlainString() else value.toString()
    else -> value.toString()
}

/** Compare the original URL authority with a Host allowlisted origin, without redirects or normalization. */
internal fun allowedInitialUrl(url: String, origins: Set<String>): Boolean {
    if (url.length > 4096) return false
    val parsed = runCatching { URI(url) }.getOrNull() ?: return false
    if (parsed.scheme !in setOf("https", "http") || parsed.host.isNullOrBlank() || parsed.rawUserInfo != null || parsed.isOpaque || parsed.rawPath.isNullOrEmpty() ||
        parsed.toASCIIString() != url) return false
    return "${parsed.scheme}://${parsed.rawAuthority}" in origins
}

internal fun linkActivatedValue(): JsonObject = buildJsonObject { put("status", "link_activated") }

internal fun outcomeJson(outcome: AegisActionOutcome): JsonObject = when (outcome) {
    is AegisActionOutcome.Succeeded -> buildJsonObject { put("status", "succeeded"); put("value", outcome.value) }
    AegisActionOutcome.Cancelled -> buildJsonObject { put("status", "cancelled") }
    is AegisActionOutcome.Rejected -> buildJsonObject { put("status", "rejected"); put("code", outcome.code) }
    is AegisActionOutcome.Failed -> buildJsonObject { put("status", "failed"); put("code", outcome.code) }
    is AegisActionOutcome.Unknown -> buildJsonObject { put("status", "unknown"); put("code", outcome.code) }
}

internal fun allowedOpenUrl(payload: JsonObject, artifactEffects: List<String>, policyEffects: Set<String>, origins: Set<String>): Boolean =
    payload["name"]?.jsonPrimitive?.content == "openUrl" && "openUrl" in artifactEffects && "openUrl" in policyEffects && allowedInitialUrl(payload["url"]?.jsonPrimitive?.content ?: "", origins)
