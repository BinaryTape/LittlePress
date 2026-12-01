package ai.littlepress.sdk.aegis

import ai.littlepress.sdk.export.aegis.AegisRuntimeReference
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.MutableContextWrapper
import android.graphics.Color
import android.graphics.RectF
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.view.MotionEvent
import android.view.View
import android.webkit.DownloadListener
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.web.DetachedWebContentView
import androidx.web.WebContent
import androidx.web.WebContentView
import androidx.web.WebFeature
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.ByteArrayInputStream
import java.lang.ref.WeakReference
import java.security.SecureRandom
import java.util.concurrent.Executors

private fun Context.aegisActivity(): Activity? {
    var current = this
    while (current is ContextWrapper) {
        if (current is Activity) return current
        val next = current.baseContext
        if (next === current) return null
        current = next
    }
    return null
}

/**
 * Prepares program containers before a program arrives, so the first frame does not wait for
 * WebView start-up or the fixed bootstrap page.
 *
 * [prepare] verifies the installed runtime in the background, then, when the main thread is idle,
 * keeps one spare page that has loaded only the verified fixed bootstrap page. The next
 * [AegisView] for the same runtime adopts its session or legacy WebView. Once that view has
 * drawn its first frame, or failed, another spare is prepared at the next idle moment; building it
 * earlier would slow that start down. A spare holds no program, state or Host data. It costs one
 * extra page in the shared WebView renderer process.
 *
 * Call [prepare] on the main thread when programs are likely, for example when a conversation
 * opens. Call [release] to drop the spare and stop replacing it, for example from `onTrimMemory`
 * or when leaving the conversation. An Activity context enables WebContent sessions when supported;
 * an application context uses legacy holders. The runtime reader must not retain the Activity.
 */
internal class AegisSparePool<T>(private val destroy: (T) -> Unit) {
    private val items = ArrayDeque<T>()

    var limit: Int = 2
        set(value) {
            require(value >= 0) { "poolSize must be 0 or more" }
            field = value
            while (items.size > value) destroy(items.removeFirst())
        }

    val size: Int get() = items.size

    fun any(predicate: (T) -> Boolean): Boolean = items.any(predicate)

    fun none(predicate: (T) -> Boolean): Boolean = items.none(predicate)

    fun take(predicate: (T) -> Boolean): T? {
        val index = items.indexOfFirst(predicate)
        return if (index < 0) null else items.removeAt(index)
    }

    fun addPrepared(item: T): Boolean {
        if (limit == 0) {
            destroy(item)
            return false
        }
        while (items.isNotEmpty() && items.size >= limit) destroy(items.removeFirst())
        items.addLast(item)
        return true
    }

    fun recycle(item: T, reset: (T) -> Boolean): Boolean {
        if (limit == 0 || items.size >= limit || !reset(item)) {
            destroy(item)
            return false
        }
        items.addLast(item)
        return true
    }

    fun remove(item: T): Boolean {
        if (!items.remove(item)) return false
        destroy(item)
        return true
    }

    fun clear() {
        while (items.isNotEmpty()) destroy(items.removeFirst())
    }
}

object AegisPrewarm {
    private val main = Handler(Looper.getMainLooper())
    private val verifier = Executors.newSingleThreadExecutor { Thread(it, "littlepress-program-prewarm").apply { isDaemon = true } }
    private var target: Target? = null
    // Loaded pages that hold no program: a prepared spare, and pages handed back by released or
    // disposed programs after [AegisProgramPage.recycle] gave them a new origin. Oldest first.
    private val spares = AegisSparePool<AegisProgramPage> { it.destroy() }

    /**
     * How many program-free pages are kept for reuse, like a RecyclerView pool: a program that
     * starts again takes one instead of creating a WebView and loading the bootstrap. 0 or more.
     */
    @JvmStatic var poolSize: Int
        get() = spares.limit
        set(value) {
            checkMain()
            spares.limit = value
            if (value > 0) replenish()
        }
    private var scheduled = false

    private class Target(context: Context, val reference: AegisRuntimeReference, val reader: AegisRuntimeReader) {
        val applicationContext = context.applicationContext
        val activity = WeakReference(context.aegisActivity())
        fun context(): Context = activity.get()?.takeUnless { it.isDestroyed || it.isFinishing } ?: applicationContext
    }

    fun prepare(context: Context, runtime: AegisRuntimeReference, reader: AegisRuntimeReader) {
        checkMain()
        target = Target(context, runtime, reader)
        replenish()
    }

    fun release() {
        checkMain()
        target = null
        dropSpare()
    }

    /** A loaded spare for exactly this runtime, or null. The caller owns the returned page. */
    internal fun take(manifestSha256: String, context: Context): AegisProgramPage? {
        checkMain()
        return spares.take { it.manifestSha256 == manifestSha256 && it.usable && it.canAttach(context) }
    }

    /**
     * A program let go of [page] (released off the screen, or disposed). Keep it for the next
     * program when there is room and it can take a new origin; otherwise destroy it.
     */
    internal fun recycle(page: AegisProgramPage) {
        checkMain()
        spares.recycle(page) { it.recycle() }
    }

    /**
     * The adopting view finished starting (first frame, failure or fallback). Building the next
     * spare earlier would compete with that start for the main thread and the renderer.
     */
    internal fun adoptionSettled() {
        checkMain()
        replenish()
    }

    /**
     * The spare crashed or navigated before adoption. Do not rebuild it at once: a renderer that
     * keeps failing would be restarted in a loop. The next settled start or [prepare] tries again.
     */
    internal fun lost(page: AegisProgramPage) {
        spares.remove(page)
    }

    private fun dropSpare() {
        spares.clear()
    }

    /** Verify off the main thread, then build the page when the main thread has nothing else to do. */
    private fun replenish() {
        val wanted = target ?: return
        if (poolSize == 0 || spares.any { it.manifestSha256 == wanted.reference.manifestSha256 } || scheduled) return
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        scheduled = true
        AegisRuntimeAssets.load(wanted.reference, wanted.reader, AegisCancellation(), verifier).whenComplete { runtime, error ->
            main.post {
                if (error != null || runtime == null || target !== wanted || poolSize == 0) { scheduled = false; return@post }
                Looper.myQueue().addIdleHandler {
                    scheduled = false
                    if (target === wanted && poolSize > 0 && spares.none { it.manifestSha256 == wanted.reference.manifestSha256 }) {
                        runCatching { AegisProgramPage(wanted.context(), runtime, wanted.reference.manifestSha256) }.getOrNull()?.let { page ->
                            if (!runCatching { page.park() }.isSuccess) { page.destroy(); return@let }
                            spares.addPrepared(page)
                        }
                    }
                    false
                }
            }
        }
    }

    private fun checkMain() { check(Looper.myLooper() == Looper.getMainLooper()) { "AegisPrewarm must be used on the main thread" } }
}

/**
 * One web session serving only the verified fixed bootstrap page from a fresh, single-use origin and
 * nonce. Until a controller adopts it, it keeps at most the bootstrap's ready message; anything
 * else, a navigation away or a renderer crash makes it unusable.
 */
internal class AegisProgramPage(context: Context, private val runtime: VerifiedRuntime, val manifestSha256: String) {
    interface Owner {
        fun pageMessage(text: String, proxy: JavaScriptReplyProxy)
        fun pageFailed()
    }

    private val main = Handler(Looper.getMainLooper())
    private var base = MutableContextWrapper(context)
    private val content = if (context.aegisActivity() != null && WebFeature.isFeatureSupported(WebFeature.WEB_CONTENT))
        WebContent.Builder().build() else null
    // A fresh, single-use origin and nonce for every program the page serves (see [recycle]).
    var nonce: String = ""; private set
    var origin = ""; private set
    private var host: String? = null
    var pageUrl = ""; private set
    private var web: AegisProgramWebView? = null
    private var listenerView = WeakReference<WebView>(null)
    private var owner: Owner? = null
    private var early: Pair<String, JavaScriptReplyProxy>? = null
    private var readyDelivery: Runnable? = null
    private var broken = false
    @Volatile private var destroyed = false

    val usable get() = !broken && !destroyed && owner == null

    fun canAttach(context: Context): Boolean = content == null || context.aegisActivity() != null

    init {
        renew()
        try {
            val initial = if (content != null) content.attach(base, ::AegisProgramWebView) else AegisProgramWebView(base)
            web = initial
            configureWebView(initial)
            listen(initial)
            initial.loadUrl(pageUrl)
        } catch (error: Throwable) {
            destroy()
            throw error
        }
    }

    /** Bind the pooled session to the receiving Activity before inserting its view. */
    fun attach(context: Context): AegisProgramWebView {
        check(!destroyed && !broken)
        if (content == null) base.baseContext = context
        return web ?: run {
            // The WebView provider may keep the view used to register a message listener.
            // Give each attachment its own wrapper; a retired view must not regain an Activity.
            base = MutableContextWrapper(context)
            checkNotNull(content).attach(base, ::AegisProgramWebView).also { web = it }
        }
    }

    /** Pooled sessions retain no Activity-backed view. Legacy providers keep their old holder. */
    fun park() {
        val current = web ?: return
        cancelReadyDelivery()
        (current.parent as? android.view.ViewGroup)?.removeView(current)
        if (content != null) {
            content.detach()
            web = null
        }
        base.baseContext = base.baseContext.applicationContext
    }

    private fun renew() {
        nonce = ByteArray(16).also(SecureRandom()::nextBytes).joinToString("") { "%02x".format(it.toInt() and 255) }
        origin = "https://lp-$nonce.invalid"
        host = Uri.parse(origin).host
        pageUrl = "$origin/bootstrap.html#nonce=$nonce&transport=android"
    }

    /**
     * Ready the page for another program, like a RecyclerView holder: a new single-use origin and
     * nonce, message listeners that accept only that origin, the view's settings reset, and a fresh
     * load of the verified bootstrap. The navigation to another origin discards the previous
     * document, its program and its WebGL contexts; messages it still sends are refused by origin.
     * False when the page cannot be reused (broken, destroyed, or listeners cannot be replaced).
     */
    fun recycle(): Boolean {
        if (destroyed || broken) return false
        val web = web ?: return false
        cancelReadyDelivery()
        owner = null
        early = null
        base.baseContext = base.baseContext.applicationContext ?: base.baseContext
        (web.parent as? android.view.ViewGroup)?.removeView(web)
        // Undo what the last program's host did to the view: a released program was paused
        // (WebView.onPause stops its frames, and would stop the next program's first frame too).
        web.onResume()
        web.scrollTo(0, 0)
        web.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
        web.isFocusable = true
        web.isFocusableInTouchMode = true
        web.canvasGestureRegions = emptyList()
        web.internalScrollEnabled = true
        web.settings.textZoom = 100
        web.setBackgroundColor(Color.TRANSPARENT)
        val replaced = runCatching {
            WebViewCompat.removeWebMessageListener(web, NATIVE)
            WebViewCompat.removeWebMessageListener(web, REGIONS)
            renew()
            listen(web)
            web.stopLoading()
            web.loadUrl(pageUrl)
            park()
        }.isSuccess
        if (!replaced) broken = true
        return replaced
    }

    /** Hand the page to a controller; replays the bootstrap's ready message if it already came. */
    fun adopt(context: Context, newOwner: Owner) {
        cancelReadyDelivery()
        if (content == null) base.baseContext = context
        owner = newOwner
        if (broken) { newOwner.pageFailed(); return }
        val ready = early ?: return
        early = null
        // A spare was loaded while detached, which WebView treats as hidden. Launch on the next
        // frame after the Host attaches it, once the page is visible again.
        val delivery = Runnable {
            readyDelivery = null
            if (!destroyed && owner === newOwner) newOwner.pageMessage(ready.first, ready.second)
        }
        readyDelivery = delivery
        checkNotNull(web).postOnAnimation(delivery)
    }

    private fun cancelReadyDelivery() {
        // A retired view must not retain the old controller through an undelivered frame callback.
        readyDelivery?.let { web?.removeCallbacks(it) }
        readyDelivery = null
    }

    fun destroy() {
        if (destroyed) return
        cancelReadyDelivery()
        destroyed = true
        owner = null
        early = null
        val current = web
        val session = content
        (current?.parent as? android.view.ViewGroup)?.removeView(current)
        if (session != null) runCatching { session.close() }
        else {
            runCatching { current?.stopLoading(); current?.loadUrl("about:blank") }
            runCatching { current?.destroy() }
        }
        web = null
        base.baseContext = base.baseContext.applicationContext
    }

    private fun failed() {
        if (destroyed) return
        broken = true
        val current = owner
        if (current != null) current.pageFailed() else AegisPrewarm.lost(this)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView(web: AegisProgramWebView) {
        web.setBackgroundColor(Color.TRANSPARENT)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = false
            allowFileAccess = false
            allowContentAccess = false
            allowFileAccessFromFileURLs = false
            allowUniversalAccessFromFileURLs = false
            setSupportMultipleWindows(false)
            javaScriptCanOpenWindowsAutomatically = false
            blockNetworkLoads = true
            mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW
        }
        web.webViewClient = client()
        web.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) { request.deny() }
            override fun onCreateWindow(view: WebView?, isDialog: Boolean, isUserGesture: Boolean, resultMsg: android.os.Message?): Boolean = false
        }
        web.setDownloadListener(DownloadListener { _, _, _, _, _ -> })
    }

    /** Message listeners that accept only the page's current origin. */
    private fun listen(web: AegisProgramWebView) {
        listenerView = WeakReference(web)
        val listeningNonce = nonce
        WebViewCompat.addWebMessageListener(web, NATIVE, setOf(origin)) { source, message, sourceOrigin, isMainFrame, proxy ->
            if (!acceptsSource(source) || listeningNonce != nonce || !isMainFrame || sourceOrigin.scheme != "https" || sourceOrigin.host != host || sourceOrigin.port != -1) return@addWebMessageListener
            val text = message.data ?: return@addWebMessageListener
            main.post {
                if (destroyed || broken || listeningNonce != nonce) return@post
                val current = owner
                when {
                    current != null -> current.pageMessage(text, proxy)
                    // Before adoption only the bootstrap's single ready message is expected.
                    early == null -> early = text to proxy
                    else -> failed()
                }
            }
        }
        WebViewCompat.addWebMessageListener(web, REGIONS, setOf(origin)) { source, message, sourceOrigin, isMainFrame, _ ->
            if (!acceptsSource(source) || listeningNonce != nonce || !isMainFrame || sourceOrigin.scheme != "https" || sourceOrigin.host != host || sourceOrigin.port != -1) return@addWebMessageListener
            val text = message.data ?: return@addWebMessageListener
            main.post {
                if (!destroyed && !broken && listeningNonce == nonce) this.web?.canvasGestureRegions = AegisCanvasGestures.decode(text)
            }
        }
    }

    // WebView 157 keeps the registration view in message callbacks across WebContent.attach,
    // although WebViewClient callbacks use the current (possibly detached) view. Accept only
    // those identities; listen() independently checks the registration nonce, origin and frame.
    private fun acceptsSource(source: WebView): Boolean =
        source === web || (content != null && (source === listenerView.get() || (web == null && source is DetachedWebContentView)))

    private fun client() = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
                val url = request.url
                val served = if (!destroyed && url.scheme == "https" && url.host == host && url.port == -1 && url.query == null && request.method == "GET")
                    servedProgramFile(runtime, url.path) else null
                val response = WebResourceResponse(served?.mediaType ?: "text/javascript", "UTF-8", ByteArrayInputStream(served?.bytes ?: ByteArray(0)))
                response.setStatusCodeAndReasonPhrase(if (served == null) 404 else 200, if (served == null) "Not Found" else "OK")
                // The fixed headers win: a served file adds headers but never replaces these.
                response.responseHeaders = (served?.headers ?: emptyMap()) + mapOf("Cache-Control" to "no-store", "Access-Control-Allow-Origin" to origin)
                return response
            }
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = true
            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                if (url != pageUrl && !destroyed) main.post { failed() }
            }
            override fun onPageFinished(view: WebView, url: String?) {
                if (!destroyed && !broken && url == pageUrl) view.evaluateJavascript(AegisCanvasGestures.observe, null)
            }
            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: android.webkit.WebResourceError) {
                if (request.isForMainFrame) main.post { failed() }
            }
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                failed()
                return true
            }
    }

    private companion object {
        const val NATIVE = "LittlePressAegisNative"
        const val REGIONS = "LittlePressAegisCanvasRegions"
    }
}

/**
 * WebView subclass that yields vertical scroll gestures to its parent list when `autoHeight`
 * sizes the program to its full content (below `maxContentHeightDp`).
 */
internal class AegisProgramWebView(context: Context) : WebContentView(context) {
    var canvasGestureRegions: List<RectF> = emptyList()
    private var ownsCanvasGesture = false

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN) {
            val scale = width.toFloat()
            ownsCanvasGesture = scale > 0 && canvasGestureRegions.any { it.contains(event.x / scale, event.y / scale) }
            if (ownsCanvasGesture) parent?.requestDisallowInterceptTouchEvent(true)
        }
        val handled = super.dispatchTouchEvent(event)
        if (!handled || event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL) {
            releaseCanvasGesture()
        }
        return handled
    }

    override fun requestDisallowInterceptTouchEvent(disallowIntercept: Boolean) {
        super.requestDisallowInterceptTouchEvent(disallowIntercept || ownsCanvasGesture)
    }

    override fun onDetachedFromWindow() {
        releaseCanvasGesture()
        super.onDetachedFromWindow()
    }

    private fun releaseCanvasGesture() {
        if (!ownsCanvasGesture) return
        ownsCanvasGesture = false
        parent?.requestDisallowInterceptTouchEvent(false)
    }

    var internalScrollEnabled: Boolean = true
        set(value) {
            field = value
            isVerticalScrollBarEnabled = value
            overScrollMode = if (value) View.OVER_SCROLL_IF_CONTENT_SCROLLS else View.OVER_SCROLL_NEVER
            if (!value && scrollY != 0) scrollTo(scrollX, 0)
        }

    override fun canScrollVertically(direction: Int): Boolean =
        internalScrollEnabled && super.canScrollVertically(direction)

    override fun overScrollBy(
        deltaX: Int,
        deltaY: Int,
        scrollX: Int,
        scrollY: Int,
        scrollRangeX: Int,
        scrollRangeY: Int,
        maxOverScrollX: Int,
        maxOverScrollY: Int,
        isTouchEvent: Boolean,
    ): Boolean = super.overScrollBy(
        deltaX,
        if (internalScrollEnabled) deltaY else 0,
        scrollX,
        if (internalScrollEnabled) scrollY else 0,
        scrollRangeX,
        if (internalScrollEnabled) scrollRangeY else 0,
        maxOverScrollX,
        if (internalScrollEnabled) maxOverScrollY else 0,
        isTouchEvent,
    )
}
