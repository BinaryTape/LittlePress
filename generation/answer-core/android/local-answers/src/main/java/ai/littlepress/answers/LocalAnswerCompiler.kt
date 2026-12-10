package ai.littlepress.answers

import android.util.Base64
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import org.json.JSONArray
import org.json.JSONObject

/** A request the compiler refused, with the reason [code] and, when it is one place, its [path]. */
class LocalAnswerException(val code: String, val path: String, val detail: String) :
    Exception(if (path.isEmpty()) "$code: $detail" else "$code at $path: $detail")

/** The JNI entry points of `crates/android` (`liblittlepress_answer_android.so`). */
internal object NativeAnswers {
    init {
        System.loadLibrary("littlepress_answer_android")
    }

    @JvmStatic external fun authoringGuide(): String
    @JvmStatic external fun authoringGuideSha256(): String
    @JvmStatic external fun compileArtifact(request: String): String
    @JvmStatic external fun extractScriptPrograms(text: String, finalFrame: Boolean): String
}

/**
 * The LP-MDX answer compiler running in process, through the Rust core (`generation/answer-core`),
 * as `LittlePressLocalAnswers` is on iOS. Calls are synchronous and deterministic; each compiles
 * the whole text so far.
 *
 * Formulas keep their TeX and code is not highlighted. A `<script-block>` or `<svg>` program runs
 * only with a verdict from an Aegis checker (see [LocalScriptChecker]); without one it degrades as
 * `unavailable` and its fallback text is shown.
 */
object LocalAnswerCompiler {
    /** The authoring guide to put in the model's system prompt. */
    val authoringGuide: String by lazy { NativeAnswers.authoringGuide() }

    /** SHA-256 of [authoringGuide], hex encoded. */
    val authoringGuideSha256: String by lazy { NativeAnswers.authoringGuideSha256() }

    /**
     * Compiles [text] into a `SurfaceArtifact` JSON string for [revision].
     *
     * @param done false while the model is still writing; an open tail is held back.
     * @param format `"lp-mdx"` or `"markdown"`.
     */
    fun compileArtifact(
        text: String,
        surfaceId: String,
        revision: Int,
        done: Boolean,
        format: String = "lp-mdx",
        requestId: String? = null,
        verdicts: Map<String, LocalScriptVerdict> = emptyMap(),
    ): String {
        val request = JSONObject()
            .put("text", text)
            .put("surface_id", surfaceId)
            .put("revision", revision)
            .put("done", done)
            .put("format", format)
        if (requestId != null) request.put("request_id", requestId)
        if (verdicts.isNotEmpty()) {
            request.put("script_verdicts", JSONObject().apply { verdicts.forEach { (program, verdict) -> put(program, verdict.json()) } })
        }
        val reply = runCatching { JSONObject(NativeAnswers.compileArtifact(request.toString())) }.getOrNull()
            ?: throw LocalAnswerException("internal", "", "unreadable compiler reply")
        reply.optJSONObject("error")?.let { error ->
            throw LocalAnswerException(error.optString("code", "internal"), error.optString("path"), error.optString("message"))
        }
        val artifact = reply.optJSONObject("ok") ?: throw LocalAnswerException("internal", "", "unreadable compiler reply")
        return artifact.toString()
    }

    /**
     * The complete script programs in [text] (at most three), each to check before compiling.
     * While the answer is being written ([finalFrame] false), an unclosed block is left out.
     */
    fun scriptPrograms(text: String, finalFrame: Boolean): List<String> {
        val array = runCatching { JSONArray(NativeAnswers.extractScriptPrograms(text, finalFrame)) }.getOrNull() ?: return emptyList()
        return List(array.length()) { array.optString(it) }
    }
}

/** What an Aegis checker said about one program (`ScriptCheckOutput` of the Rust core). */
data class LocalScriptVerdict(
    /** `ok`, `invalid`, `timeout` or `unavailable`. */
    val status: String,
    /** The checker's first error code, or why there is no verdict; empty for `ok`. */
    val code: String,
    /** The compiled program; only for `ok`. */
    val compiled: String? = null,
    /** The runtime the program was checked against and runs in; only for `ok`. */
    val runtime: Runtime? = null,
) {
    data class Runtime(val id: String, val version: String, val manifestSha256: String)

    internal fun json(): JSONObject = JSONObject().apply {
        put("status", status)
        put("code", code)
        compiled?.let { put("compiled_base64", Base64.encodeToString(it.toByteArray(Charsets.UTF_8), Base64.NO_WRAP)) }
        runtime?.let { put("runtime", JSONObject().put("id", it.id).put("version", it.version).put("manifest_sha256", it.manifestSha256)) }
    }

    companion object {
        fun unavailable(code: String) = LocalScriptVerdict(status = "unavailable", code = code)
    }
}

/**
 * Checks a `<script-block>` / `<svg>` program before it may run: the Aegis UI checker, as the
 * LittlePress server runs it. The `aegis-check` library provides one in a WebView.
 */
fun interface LocalScriptChecker {
    suspend fun check(program: String): LocalScriptVerdict
}

/**
 * One answer being written: each call compiles all the text so far into the next revision. A
 * newer revision of the same surface replaces the one shown.
 *
 * With a [LocalScriptChecker], each program is checked in [scope] once its block closes. While the
 * answer streams, a program still being checked shows its fallback; [finalArtifact] waits for every
 * check, so the finished answer runs each program that passed. Use one session from one thread
 * (the main thread in an app).
 */
class LocalAnswerSession(
    val surfaceId: String = "answer.local.${UUID.randomUUID().toString().lowercase()}",
    val format: String = "lp-mdx",
    private val checker: LocalScriptChecker? = null,
    private val scope: CoroutineScope? = null,
) {
    var revision = 0
        private set
    private val verdicts = mutableMapOf<String, LocalScriptVerdict>()
    private val checks = mutableMapOf<String, Deferred<LocalScriptVerdict>>()

    init {
        require(checker == null || scope != null) { "a checker needs a scope to run its checks in" }
    }

    /**
     * The `SurfaceArtifact` JSON for [text], written so far ([done] false) or whole ([done] true),
     * with the verdicts known now. Starts checking any program that just closed.
     */
    fun artifact(text: String, done: Boolean): String {
        startChecks(text, finalFrame = done)
        return compile(text, done)
    }

    /** The finished answer: waits for the check of every program in [text], then compiles it done. */
    suspend fun finalArtifact(text: String): String {
        startChecks(text, finalFrame = true)
        for ((program, check) in checks.toMap()) {
            verdicts[program] = check.await()
        }
        checks.clear()
        return compile(text, done = true)
    }

    private fun startChecks(text: String, finalFrame: Boolean) {
        val checker = checker ?: return
        for (program in LocalAnswerCompiler.scriptPrograms(text, finalFrame)) {
            if (program in verdicts || program in checks) continue
            checks[program] = scope!!.async { checker.check(program) }
        }
        // Keep the verdicts that are in, so a streamed revision runs a program as soon as it passed.
        for ((program, check) in checks.toMap()) {
            if (check.isCompleted && !check.isCancelled) {
                @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
                verdicts[program] = check.getCompleted()
                checks.remove(program)
            }
        }
    }

    private fun compile(text: String, done: Boolean): String {
        val next = revision + 1
        val json = LocalAnswerCompiler.compileArtifact(text, surfaceId, next, done, format, verdicts = verdicts)
        revision = next
        return json
    }
}
