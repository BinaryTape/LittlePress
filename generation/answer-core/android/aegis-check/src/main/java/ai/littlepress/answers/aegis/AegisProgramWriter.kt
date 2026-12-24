package ai.littlepress.answers.aegis

import ai.littlepress.answers.LocalScriptVerdict
import ai.littlepress.answers.aegis.WebAegisScriptChecker.Reply
import org.json.JSONArray
import org.json.JSONObject

/**
 * Has the Host's own model write an Aegis program for a conversation, checked on the device.
 *
 * What the model is asked, how its answer is read and when a program is repaired is decided by
 * the loop the LittlePress server runs too (`generation/aegis-check/src/aegis-ui/live-writer.ts`),
 * here with its `device` policy: one request and at most one more to put it right, and the model decides whether
 * a request changes the program on screen, which it then writes whole. The loop runs in [checker]'s
 * WebView. Nothing is kept there while the model writes, so a WebView reclaimed meanwhile is
 * loaded again for the next step.
 */
class AegisProgramWriter(private val checker: WebAegisScriptChecker) {
    data class Request(
        val request: String,
        /** The person's own words, which can hold a wish the request lost. */
        val words: String = "",
        /** The person's language, `en` or `zh`. */
        val language: String = "en",
        /** The program on screen. */
        val base: Base? = null,
        /** The Host mounts programs with `sceneScripts` on, so a new one may draw with three.js. */
        val sceneScripts: Boolean = false,
    )

    /** What a later request starts from: these three of a [Program]. */
    class Base(val spec: JSONObject, val source: String, val sceneScripts: Boolean)

    class Program(
        /** At most 60 characters; empty when the model gave none. */
        val title: String,
        val usage: List<String>,
        /** The values that may be set from outside: `{name, type, value, description, min, max, step, options}`. */
        val inputs: JSONArray,
        /** The declared ports and the starting state, as a Host mounts the program with. */
        val hostMeta: JSONObject,
        val spec: JSONObject,
        val source: String,
        val compiled: String,
        /** The runtime it was checked against. */
        val runtime: LocalScriptVerdict.Runtime,
        /** It draws with three.js: mount it with `sceneScripts` on. */
        val sceneScripts: Boolean,
    )

    /**
     * Writes one program. [model] is called once or twice, with a system message, a user message and
     * the most tokens its answer may have, and returns the whole answer; what it throws ends the
     * writing.
     *
     * @throws AegisProgramException when there is no program, with the reason for the person.
     */
    suspend fun write(request: Request, model: suspend (system: String, prompt: String, maxTokens: Int) -> String): Program {
        var input = JSONObject().put("request", request.json())
        while (true) {
            if (!checker.prepare()) throw AegisProgramException("the Aegis checker did not start on this device")
            val next = when (val reply = checker.liveStep(input)) {
                Reply.Timeout -> throw AegisProgramException("$NOT_PASSED: TIMEOUT")
                Reply.Failed -> throw AegisProgramException("$NOT_PASSED: CHECKER_FAILED")
                is Reply.Answer -> reply.json
            }
            when (next.optString("kind")) {
                "model" -> {
                    val answer = model(next.getString("system"), next.getString("prompt"), next.getInt("maxTokens"))
                    input = JSONObject().put("state", next.getJSONObject("state")).put("answer", answer)
                }
                "ready" -> return program(next.getJSONObject("program"))
                else -> throw AegisProgramException(next.optString("reason"))
            }
        }
    }

    private fun Request.json() = JSONObject()
        .put("policy", "device").put("request", request).put("words", words).put("language", language).put("sceneScripts", sceneScripts)
        .apply { base?.let { put("base", JSONObject().put("spec", it.spec).put("source", it.source).put("sceneScripts", it.sceneScripts)) } }

    private fun program(ready: JSONObject): Program {
        val usage = ready.getJSONArray("usage")
        return Program(
            title = ready.getString("title"),
            usage = List(usage.length()) { usage.getString(it) },
            inputs = ready.getJSONArray("inputs"),
            hostMeta = ready.getJSONObject("hostMeta"),
            spec = ready.getJSONObject("spec"),
            source = ready.getString("source"),
            compiled = ready.getString("compiled"),
            runtime = checker.runtimePin(ready.getString("runtimeVersion")) ?: throw AegisProgramException("$NOT_PASSED: NO_RUNTIME"),
            sceneScripts = ready.getBoolean("sceneScripts"),
        )
    }

    private companion object {
        const val NOT_PASSED = "the program did not pass the check"
    }
}

/** There is no program; [message] says why, for the person. */
class AegisProgramException(message: String) : Exception(message)
