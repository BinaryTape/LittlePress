package ai.littlepress.answers.aegis

import ai.littlepress.answers.LocalScriptChecker
import ai.littlepress.answers.LocalScriptVerdict
import android.annotation.SuppressLint
import android.content.Context
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewAssetLoader
import java.io.ByteArrayInputStream
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import kotlin.coroutines.resume
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject

/**
 * The Aegis UI checker of the LittlePress server, run on the device in a hidden WebView, as
 * `LittlePressAegisCheck` is on iOS.
 *
 * It loads the browser build of `generation/aegis-check` (oxc over WASI and QuickJS) from this
 * library's assets through [WebViewAssetLoader]; every other request is refused, so nothing is
 * fetched from the network. A program that passes is pinned to the `aegis-quickjs-ui` manifest
 * shipped beside the checker, which must match the runtime the Host installs for its renderer.
 *
 * Verdicts are cached by program. A check that takes longer than [timeoutMillis] reports
 * `timeout`; the WebView keeps running it, and the next check waits behind it. Calls may come
 * from any thread; the WebView is used on the main thread. When the WebView's renderer goes away
 * (a crash, or the system reclaiming its memory), checks in flight report `unavailable` and the
 * next one loads the checker again.
 *
 * @param timeoutMillis the longest one check may take (the server allows 20 s).
 */
class WebAegisScriptChecker(context: Context, val timeoutMillis: Long = 20_000) : LocalScriptChecker {
    private val app = context.applicationContext
    private var webView: WebView? = null

    // The load runs in the checker's own scope, so a caller cancelled while it waits does not
    // cancel it for everyone else.
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val ready = SharedLoad(scope) { load() }
    private val cache = ConcurrentHashMap<String, LocalScriptVerdict>()
    private val replies = ConcurrentHashMap<Int, CompletableDeferred<String?>>()
    private val nextId = AtomicInteger()

    /** Loads the checker now, so the first program does not wait for it. Safe to call repeatedly. */
    suspend fun prepare(): Boolean = ready.await()

    override suspend fun check(program: String): LocalScriptVerdict {
        cache[program]?.let { return it }
        if (!prepare()) return LocalScriptVerdict.unavailable("NOT_STARTED")
        val verdict = when (val reply = call("littlepressAegisCheck(${JSONObject.quote(program)})")) {
            Reply.Timeout -> LocalScriptVerdict(status = "timeout", code = "TIMEOUT")
            Reply.Failed -> LocalScriptVerdict.unavailable("CHECKER_FAILED")
            is Reply.Answer -> verdict(reply.json)
        }
        if (verdict.status != "unavailable") cache[program] = verdict
        return verdict
    }

    /** What [checkProgram] found about a program the Host wrote itself. */
    data class ProgramCheck(
        /** `ok`, `invalid`, `timeout` or `unavailable`. */
        val status: String,
        val code: String,
        /** Up to five errors as a model reads them, for one repair; only for `invalid`. */
        val problems: List<String> = emptyList(),
        /** The compiled program; only for `ok`. */
        val compiled: String? = null,
        /** The runtime it was checked against; only for `ok`. */
        val runtime: LocalScriptVerdict.Runtime? = null,
        /** The program draws a scene with three.js: mount it with `sceneScripts` on. */
        val sceneScripts: Boolean = false,
    )

    /**
     * Checks [source] with the trial run starting from [state] (`{"revision": 0, "inputs": {...}}`),
     * for a Host that writes programs itself and repairs them with `problems`. Not cached.
     *
     * [sceneScripts] lets it draw with three.js (`<ThreeScene>`), for a Host that mounts the program
     * that way; otherwise such a program is `invalid`.
     */
    suspend fun checkProgram(source: String, state: JSONObject? = null, sceneScripts: Boolean = false): ProgramCheck {
        if (!prepare()) return ProgramCheck("unavailable", "NOT_STARTED")
        val options = JSONObject().put("sceneScripts", sceneScripts)
        if (state != null) options.put("state", state)
        return when (val reply = call("littlepressAegisCheck(${JSONObject.quote(source)}, JSON.parse(${JSONObject.quote(options.toString())}))")) {
            Reply.Timeout -> ProgramCheck("timeout", "TIMEOUT")
            Reply.Failed -> ProgramCheck("unavailable", "CHECKER_FAILED")
            is Reply.Answer -> {
                val verdict = verdict(reply.json)
                val problems = reply.json.optJSONArray("problems") ?: JSONArray()
                ProgramCheck(
                    status = verdict.status,
                    code = verdict.code,
                    problems = List(problems.length()) { problems.optString(it) },
                    compiled = verdict.compiled,
                    runtime = verdict.runtime,
                    sceneScripts = reply.json.optBoolean("sceneScripts"),
                )
            }
        }
    }

    /** One step of writing a program ([AegisProgramWriter]); [input] is what `littlepressAegisLiveStep` takes. */
    internal suspend fun liveStep(input: JSONObject): Reply = call("littlepressAegisLiveStep(JSON.parse(${JSONObject.quote(input.toString())}))")

    internal sealed interface Reply {
        data object Timeout : Reply
        data object Failed : Reply
        data class Answer(val json: JSONObject) : Reply
    }

    /** One call of a function of the checker's page, answered through [Bridge]. */
    private suspend fun call(expression: String): Reply = withContext(Dispatchers.Main.immediate) {
        val view = webView ?: return@withContext Reply.Failed
        val id = nextId.incrementAndGet()
        val answer = CompletableDeferred<String?>()
        replies[id] = answer
        try {
            view.evaluateJavascript(
                "globalThis.$expression" +
                    ".then((r) => $BRIDGE.reply($id, JSON.stringify(r)), () => $BRIDGE.reply($id, null)); void 0;",
                null,
            )
            val text = withTimeoutOrNull(timeoutMillis) { answer.await() ?: FAILED }
            when (text) {
                null -> Reply.Timeout
                FAILED -> Reply.Failed
                else -> runCatching { Reply.Answer(JSONObject(text)) }.getOrDefault(Reply.Failed)
            }
        } finally {
            replies.remove(id)
        }
    }

    private inner class Bridge {
        @JavascriptInterface
        fun reply(id: Int, json: String?) {
            replies[id]?.complete(json)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private suspend fun load(): Boolean {
        val loader = WebViewAssetLoader.Builder()
            .setDomain(HOST)
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(app))
            .build()
        val view = WebView(app)
        webView = view
        var loaded = false
        try {
            view.settings.javaScriptEnabled = true
            view.settings.allowFileAccess = false
            view.settings.allowContentAccess = false
            view.webViewClient = object : WebViewClient() {
                // Without this, Android kills the whole app when the renderer that all its WebViews
                // share crashes or is killed for memory, for instance by a heavy 3D program.
                override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                    rendererGone(view)
                    return true
                }

                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
                    val response = (if (request.url.host == HOST) loader.shouldInterceptRequest(request.url) else null)
                        ?: return WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
                    // WebAssembly.instantiateStreaming insists on the WASM type.
                    if (request.url.path.orEmpty().endsWith(".wasm")) response.mimeType = "application/wasm"
                    return response
                }
            }
            view.addJavascriptInterface(Bridge(), BRIDGE)
            view.loadUrl("https://$HOST/assets/$ROOT/index.html")
            // The module fetches and instantiates the two oxc binaries before it sets the entry point.
            // The limit covers each evaluation, since one whose callback never fires would
            // otherwise hold the load, and every check waiting for it, forever.
            loaded = pollUntil(limitMillis = 15_000, everyMillis = 100) {
                evaluate(view, "typeof globalThis.littlepressAegisCheck") == "\"function\""
            }
            return loaded
        } finally {
            // Timed out, threw, or cancelled because the renderer went away.
            if (!loaded) drop(view)
        }
    }

    /** Forgets the checker whose renderer is gone, so the next check loads a new one. */
    private fun rendererGone(view: WebView) {
        if (webView !== view) return
        drop(view)
        ready.reset()
        // Checks in flight on it will never be answered.
        replies.values.forEach { it.complete(null) }
    }

    /** Destroys [view] unless that was done already: only the current WebView is still alive. */
    private fun drop(view: WebView) {
        if (webView !== view) return
        webView = null
        view.destroy()
    }

    private suspend fun evaluate(view: WebView, script: String): String? = suspendCancellableCoroutine { continuation ->
        view.evaluateJavascript(script) { continuation.resume(it) }
    }

    /** The Rust core's `ScriptCheckOutput` for one reply of `littlepressAegisCheck`. */
    private fun verdict(reply: JSONObject): LocalScriptVerdict {
        val status = reply.optString("status").ifEmpty { return LocalScriptVerdict.unavailable("CHECKER_FAILED") }
        val code = reply.optString("code")
        if (status != "ok") {
            return if (status == "invalid") LocalScriptVerdict("invalid", code) else LocalScriptVerdict.unavailable(code.ifEmpty { "CHECKER_FAILED" })
        }
        val compiled = reply.optString("compiled").ifEmpty { return LocalScriptVerdict.unavailable("NO_OUTPUT") }
        val runtime = runtimePin(reply.optString("runtimeVersion")) ?: return LocalScriptVerdict.unavailable("NO_RUNTIME")
        return LocalScriptVerdict("ok", "", compiled, runtime)
    }

    /** The pin of the manifest shipped for [version], when it names that runtime and version. */
    internal fun runtimePin(version: String): LocalScriptVerdict.Runtime? {
        if (version !in VERSIONS) return null
        val bytes = runCatching { app.assets.open("$ROOT/runtime/$version/manifest.json").use { it.readBytes() } }.getOrNull() ?: return null
        val manifest = runCatching { JSONObject(String(bytes, Charsets.UTF_8)) }.getOrNull() ?: return null
        if (manifest.optString("runtime_id") != RUNTIME_ID || manifest.optString("runtime_version") != version) return null
        val sha = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
        return LocalScriptVerdict.Runtime(RUNTIME_ID, version, sha)
    }

    companion object {
        const val RUNTIME_ID = "aegis-quickjs-ui"
        private const val ROOT = "aegis-check"
        private const val HOST = "appassets.androidplatform.net"
        private const val BRIDGE = "LittlePressAegisHost"
        private const val FAILED = "\u0000failed"
        private val VERSIONS = setOf("2.0.0", "2.1.0", "2.2.0", "2.3.0")

        /**
         * The LP authoring guide for Aegis UI programs, shipped with the checker it matches. With
         * [sceneScripts], the one that has a program draw its 3D with three.js.
         */
        fun authoringGuide(context: Context, sceneScripts: Boolean = false): String? =
            bundled(context, if (sceneScripts) "guide/scene-authoring-guide.md" else "guide/authoring-guide.md")

        /**
         * How a program written into a conversation is asked for: a ```json description (title,
         * usage, inputs) and a ```jsx program reading those inputs with `useHostState()`. The
         * Playground's Aegis Live sends the guide and these rules as its system prompt.
         */
        fun liveProgramRules(context: Context): String? = bundled(context, "guide/live-program-rules.md")

        /** What is said with a request for a new program while it may draw with three.js: when that is wanted. */
        fun liveSceneRule(context: Context): String? = bundled(context, "guide/live-scene-rule.md")

        private fun bundled(context: Context, path: String): String? =
            runCatching { context.assets.open("$ROOT/$path").use { String(it.readBytes(), Charsets.UTF_8) } }.getOrNull()
    }
}
