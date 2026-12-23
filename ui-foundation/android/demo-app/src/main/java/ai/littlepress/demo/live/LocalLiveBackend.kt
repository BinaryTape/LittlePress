package ai.littlepress.demo.live

import ai.littlepress.demo.ChatEndpoint
import ai.littlepress.sdk.export.aegis.AegisRuntimeReference
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.SendChannel
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.TimeUnit

/**
 * Aegis Live with no Playground service: what the service does for a conversation, done on the
 * phone with the model saved in the app ([ai.littlepress.demo.ChatModelStore]). It mirrors the iOS
 * demo's `LocalLiveBackend.swift`.
 *
 * - The front desk is that model with the realtime voice models' two tools, `ask_agent` and
 *   `set_ui_value`; a [DeepSeekVoice] call reaches it through `/reply`. With
 *   [VoiceProvider.DEVICE] it hears and speaks with the phone's speech ([PhoneSpeech]); with
 *   [VoiceProvider.DEEPSEEK] with DeepSeek's speech recognition and synthesis ([DeepSeekSpeech]),
 *   called with the DeepSeek key saved on the phone.
 * - `ask_agent` builds a screen ([LocalProgramWriter]): written with the Aegis UI authoring guide
 *   and the rules for a program in a conversation, checked on the phone with its starting values,
 *   and repaired once with the checker's problems. The events the controller receives are the
 *   service's: `ui` started, ready or failed, `transcript` and `say`.
 *
 * Limits: no knowledge base and no web search; a change to the screen is written as a whole new
 * version of the program, not as edits; one screen is built at a time.
 */
class LocalLiveBackend(
    /** The model to use now, or null when none is set up. */
    private val model: () -> LocalModel?,
    private val writer: LocalProgramWriter,
    private val speech: PhoneSpeech,
    private val deepseek: DeepSeekSpeech,
    private val deepseekKey: () -> String,
) : LiveBackend {
    override val origin = "local"
    override val token = ""

    private val lock = Any()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val streams = HashMap<String, Pair<Any, SendChannel<JsonObject>>>()
    private val artifacts = HashMap<String, LiveArtifact>()
    private var onScreen: LocalProgram? = null
    /** The screen being built; a new session cancels it. */
    private var building: Building? = null
    private class Building(val jobId: String, var job: Job? = null)
    private var current = ""
    private var desk = mutableListOf<JsonObject>()
    private var language = "en"
    private var sessions = 0

    private val chinese: Boolean get() = synchronized(lock) { language == "zh" }
    private fun t(en: String, zh: String) = if (chinese) zh else en

    // ---- The service's calls -------------------------------------------------------------------

    override suspend fun profiles(language: String?): LiveProfiles {
        if (language != null) synchronized(lock) { this.language = language }
        val profile = LiveProfile(
            id = "local",
            name = t("On this phone", "本机"),
            description = null,
            starters = if (chinese) listOf("画一个可以调摆长的单摆", "做一个番茄钟", "比较等额本息和等额本金")
            else listOf("Show a pendulum I can change the length of", "Make a pomodoro timer", "Compare equal payments with equal principal"),
            hasLocal = false,
        )
        return LiveProfiles(default = "local", profiles = listOf(profile))
    }

    override suspend fun startSession(profile: String?, local: Boolean, web: Boolean, language: String?, thinking: String?): LiveSession {
        if (model() == null) throw LiveError(0, t("Set up a model in Aegis settings first.", "请先在 Aegis 设置里配置模型。"), "no_model")
        val (id, stale) = synchronized(lock) {
            if (language != null) this.language = language
            sessions += 1
            desk = mutableListOf()
            onScreen = null
            artifacts.clear()
            current = "local-$sessions"
            val stale = building?.job
            building = null
            current to stale
        }
        // A screen still being written for the last conversation is not this one's.
        stale?.cancel()
        return LiveSession(id, "local")
    }

    override suspend fun setThinking(session: String, thinking: String?) = Unit
    override suspend fun setSources(session: String, local: Boolean, web: Boolean) = Unit
    override suspend fun readKnowledge(session: String): String = ""
    override suspend fun saveKnowledge(session: String, text: String) = Unit
    override suspend fun uiEvent(session: String, jobId: String, kind: String, name: String, data: JsonElement?) = Unit

    override suspend fun voiceToken(session: String, provider: VoiceProvider, resume: String?): VoiceToken {
        if (provider == VoiceProvider.DEEPSEEK && deepseekKey().isBlank()) {
            throw LiveError(0, t(
                "DeepSeek voice needs a DeepSeek key: choose DeepSeek under Model in Aegis settings and enter one.",
                "DeepSeek 语音需要 DeepSeek 的 key：在 Aegis 设置的模型里选 DeepSeek 并填入 key。",
            ), "no_voice_key")
        }
        if (provider != VoiceProvider.DEEPSEEK && provider != VoiceProvider.DEVICE) {
            throw LiveError(0, t("This voice model needs the Playground service.", "这个语音模型需要 Playground 服务。"), "service_only")
        }
        return VoiceToken(provider = provider.wire, token = session, model = "", expiresAt = null, endpoint = "local")
    }

    override suspend fun postOffer(token: VoiceToken, offerSdp: String): String =
        throw LiveError(0, "this voice model needs the Playground service")

    override suspend fun artifact(session: String, jobId: String): LiveArtifact =
        synchronized(lock) { artifacts[jobId] } ?: throw LiveError(0, "no such screen")

    override fun events(session: String, onOpen: () -> Unit): Flow<JsonObject> = callbackFlow {
        val id = Any()
        synchronized(lock) { streams[session] = id to channel }
        onOpen()
        // A stream reopened for the same session has taken this one's place: keep it.
        awaitClose { synchronized(lock) { if (streams[session]?.first === id) streams.remove(session) } }
    }

    override suspend fun turn(session: String, callId: String, request: String, transcript: String?, sceneScripts: Boolean): String {
        val jobId = "local-" + UUID.randomUUID().toString().take(8)
        val job = synchronized(lock) {
            if (building != null) null
            else scope.launch(start = CoroutineStart.LAZY) { build(session, jobId, request, transcript.orEmpty(), sceneScripts) }
                .also { building = Building(jobId, it) }
        } ?: throw LiveError(0, t("Still building the last screen; ask again once it is shown.", "上一个界面还在做，等它出来再说。"))
        job.start()
        return jobId
    }

    private fun emit(session: String, event: JsonObject) {
        synchronized(lock) { streams[session]?.second }?.trySend(event)
    }

    private suspend fun build(session: String, jobId: String, request: String, words: String, sceneScripts: Boolean) {
        try {
            emit(session, buildJsonObject { put("type", "ui"); put("job_id", jobId); put("status", "started"); put("request", request) })
            val reply = if (chinese) "Chinese" else "English"
            try {
                val model = model() ?: throw LocalBuildError(t("no model is set up", "还没有配置模型"))
                val (base, language) = synchronized(lock) { onScreen to language }
                val program = writer.write(request, words, language, base, model, sceneScripts)
                val sha = MessageDigest.getInstance("SHA-256").digest(program.compiled.toByteArray()).joinToString("") { "%02x".format(it) }
                val active = currentCoroutineContext().isActive
                val kept = synchronized(lock) {
                    if (current != session || !active) return@synchronized false
                    artifacts[jobId] = LiveArtifact(jobId, program.compiled, sha, program.hostMeta, program.runtime, program.sceneScripts)
                    onScreen = program
                    true
                }
                if (!kept) return
                emit(session, buildJsonObject {
                    put("type", "ui"); put("job_id", jobId); put("status", "ready"); put("title", program.title)
                    put("usage", JsonArray(program.usage.map(::JsonPrimitive))); put("inputs", JsonArray(program.inputs))
                })
                val usage = program.usage.joinToString(" ")
                emit(session, buildJsonObject {
                    put("type", "transcript"); put("role", "agent"); put("text", listOf(program.title, usage).filter { it.isNotEmpty() }.joinToString("\n"))
                })
                val adjustable = program.inputs.mapNotNull { (it["name"] as? JsonPrimitive)?.contentOrNull }.joinToString(", ")
                val note = "[UI] \"${program.title}\" is on screen. How to use it: $usage Adjustable: ${adjustable.ifEmpty { "none" }}"
                emit(session, buildJsonObject { put("type", "say"); put("text", "$note (Reply in $reply.)"); put("job_id", jobId) })
            } catch (error: CancellationException) {
                throw error
            } catch (error: Throwable) {
                if (synchronized(lock) { current != session } || !currentCoroutineContext().isActive) return
                val reason = error.message ?: error.javaClass.simpleName
                emit(session, buildJsonObject { put("type", "ui"); put("job_id", jobId); put("status", "failed"); put("reason", reason) })
                emit(session, buildJsonObject {
                    put("type", "transcript"); put("role", "agent"); put("text", t("This screen could not be made: $reason", "这个界面没做出来：$reason"))
                })
                emit(session, buildJsonObject { put("type", "say"); put("text", "[Agent] The screen could not be built: $reason. Tell the user briefly. (Reply in $reply.)") })
            }
        } finally {
            synchronized(lock) { if (building?.jobId == jobId) building = null }
        }
    }

    // ---- The front desk (DeepSeekVoice's /hear, /reply and /speech) ------------------------------

    override suspend fun post(token: VoiceToken, path: String, body: ByteArray, contentType: String): ByteArray = when (path) {
        "/hear" -> {
            val text = if (token.provider == VoiceProvider.DEEPSEEK.wire) deepseek.transcribe(body, deepseekKey())
            else speech.transcribe(body, chinese)
            buildJsonObject { put("text", text) }.toString().toByteArray()
        }
        "/reply" -> {
            val request = runCatching { Json.parseToJsonElement(body.toString(Charsets.UTF_8)).jsonObject }.getOrDefault(JsonObject(emptyMap()))
            deskReply(request.str("user"), request.str("notice"), request["results"] as? JsonArray).toString().toByteArray()
        }
        else -> throw LiveError(0, "no $path on this phone")
    }

    override suspend fun stream(token: VoiceToken, path: String, body: ByteArray, contentType: String, onChunk: (ByteArray) -> Unit) {
        val text = runCatching { Json.parseToJsonElement(body.toString(Charsets.UTF_8)).jsonObject.str("text") }.getOrNull()
        if (path != "/speech" || text == null) throw LiveError(0, "no $path on this phone")
        if (token.provider == VoiceProvider.DEEPSEEK.wire) deepseek.speak(speakable(text), deepseekKey(), onChunk)
        else speech.speak(text, chinese, onChunk)
    }

    private suspend fun deskReply(user: String?, notice: String?, results: JsonArray?): JsonObject {
        val text = (user ?: notice ?: "").trim()
        val nothing = buildJsonObject { put("say", ""); put("calls", JsonArray(emptyList())) }
        if (results == null && text.isEmpty()) return nothing
        val model = model() ?: throw LiveError(403, t("Set up a model in Aegis settings first.", "请先在 Aegis 设置里配置模型。"))
        val history = synchronized(lock) { desk.toMutableList() }
        var before = history.toList()
        if (results != null) {
            val open = openCalls(history).toMutableList()
            for (result in results) {
                val item = result as? JsonObject ?: continue
                val id = item.str("id") ?: continue
                if (id !in open) continue
                val output = (item["output"] ?: JsonObject(emptyMap())).toString()
                history += message("tool", output.take(2000)) { put("tool_call_id", id) }
                open -= id
            }
            if (open.isNotEmpty() || history.size == before.size) {
                synchronized(lock) { desk = history }
                return nothing
            }
            before = history.toList()
        } else {
            for (id in openCalls(history)) history += message("tool", """{"status":"cancelled"}""") { put("tool_call_id", id) }
            history += message("user", text.take(2000))
        }
        trim(history)
        val tools = notice == null && toolRounds(history) < MAX_TOOL_ROUNDS
        val answer = try {
            model.complete(JsonArray(listOf(message("system", deskInstructions)) + history), if (tools) DESK_TOOLS else null)
        } catch (error: Throwable) {
            synchronized(lock) { desk = before.toMutableList() }
            throw error
        }
        val calls = if (tools) calls(answer).take(MAX_TOOL_CALLS) else emptyList()
        val say = speakable(answer.str("content").orEmpty())
        history += message("assistant", say) {
            if (calls.isNotEmpty()) put("tool_calls", buildJsonArray {
                calls.forEach { call ->
                    add(buildJsonObject {
                        put("id", call["id"] ?: JsonNull); put("type", "function")
                        put("function", buildJsonObject { put("name", call["name"] ?: JsonNull); put("arguments", (call["args"] ?: JsonObject(emptyMap())).toString()) })
                    })
                }
            })
        }
        synchronized(lock) { desk = history }
        return buildJsonObject { put("say", say); put("calls", JsonArray(calls)) }
    }

    private val deskInstructions = """
        You are the voice of an assistant on the user's phone. You listen and talk; a builder behind you makes interactive screens, shown next to you.

        Language: mirror the user. If the user speaks Chinese, answer in Chinese and write ask_agent's `request` in Chinese; if English, in English. If they switch, switch with them.

        Rules:
        - Show, do not just tell: for every real question or request (how something works, why, facts, numbers, steps, comparisons, plans, and anything to show, make, practise or play), call ask_agent right away with one complete sentence of what the user wants, including details from earlier in the conversation, in the user's language. When a screen is on display and the user wants it changed, say in the request that it is a change to that screen. Right after the call, say one very short line such as "Sure, one moment". Do not explain the answer yourself before the builder's note arrives, and never make up the result.
        - When the user wants to change a value on the screen that a "[UI]" note listed as adjustable (for example "make the angle 45 degrees"), call set_ui_value instead of ask_agent.
        - When the user asks for words only, or for small talk, greetings, thanks and confirmations: just answer, no tool.
        - Notes that start with "[UI]" or "[Agent]" come from the builder: tell the user in one or two natural sentences what is on the screen and how to use it. Do not read the note word for word.
        - Keep it short and spoken: at most two sentences, no lists, no markdown.
    """.trimIndent()

    companion object {
        private const val MAX_TOOL_ROUNDS = 4
        private const val MAX_TOOL_CALLS = 8
        private const val MAX_DESK_MESSAGES = 40

        val DESK_TOOLS: JsonArray = buildJsonArray {
            add(tool(
                "ask_agent",
                "Hand the user's request to the builder behind you: it makes or changes an interactive screen. Returns 'started' at once; the result comes back later as a note.",
                mapOf("request" to "What the user wants, as one complete sentence in the user's language"),
            ))
            add(tool(
                "set_ui_value",
                "Change one adjustable value on the current screen directly (names and ranges are in the latest [UI] note). Takes effect at once.",
                mapOf("name" to "Name of the adjustable value", "value" to "The new value as text, e.g. 45 or true"),
            ))
        }

        private fun tool(name: String, description: String, properties: Map<String, String>) = buildJsonObject {
            put("type", "function")
            put("function", buildJsonObject {
                put("name", name)
                put("description", description)
                put("parameters", buildJsonObject {
                    put("type", "object")
                    put("properties", buildJsonObject {
                        properties.forEach { (key, text) -> put(key, buildJsonObject { put("type", "string"); put("description", text) }) }
                    })
                    put("required", JsonArray(properties.keys.map(::JsonPrimitive)))
                })
            })
        }

        private fun message(role: String, content: String, more: kotlinx.serialization.json.JsonObjectBuilder.() -> Unit = {}) =
            buildJsonObject { put("role", role); put("content", content); more() }

        /** The calls of the last assistant message that no tool message has answered yet. */
        private fun openCalls(history: List<JsonObject>): List<String> {
            var open = mutableListOf<String>()
            for (item in history) {
                val calls = item["tool_calls"] as? JsonArray
                if (item.str("role") == "assistant" && calls != null) {
                    open = calls.mapNotNull { (it as? JsonObject)?.str("id") }.toMutableList()
                } else if (item.str("role") == "tool") {
                    open.remove(item.str("tool_call_id"))
                }
            }
            return open
        }

        /** Rounds of tool calls since the user last spoke. */
        private fun toolRounds(history: List<JsonObject>): Int {
            var rounds = 0
            for (item in history.asReversed()) {
                if (item.str("role") == "user") break
                if (item.str("role") == "assistant" && (item["tool_calls"] as? JsonArray)?.isNotEmpty() == true) rounds += 1
            }
            return rounds
        }

        /** Drops the oldest turns past [MAX_DESK_MESSAGES], starting again at a user message. */
        private fun trim(history: MutableList<JsonObject>) {
            if (history.size <= MAX_DESK_MESSAGES) return
            repeat(history.size - MAX_DESK_MESSAGES) { history.removeAt(0) }
            while (history.isNotEmpty() && history[0].str("role") != "user") history.removeAt(0)
        }

        private fun calls(message: JsonObject): List<JsonObject> = (message["tool_calls"] as? JsonArray).orEmpty().mapNotNull { item ->
            val call = item as? JsonObject ?: return@mapNotNull null
            val id = call.str("id") ?: return@mapNotNull null
            val function = call["function"] as? JsonObject ?: return@mapNotNull null
            val name = function.str("name") ?: return@mapNotNull null
            val args = function.str("arguments")?.let { runCatching { Json.parseToJsonElement(it) as? JsonObject }.getOrNull() } ?: JsonObject(emptyMap())
            buildJsonObject { put("id", id); put("name", name); put("args", args) }
        }

        /** What one spoken answer may be: cut at its last full sentence within [limit] characters. */
        fun speakable(text: String, limit: Int = 800): String {
            val plain = text.replace("**", "").trim()
            if (plain.length <= limit) return plain
            val head = plain.take(limit)
            val end = head.indexOfLast { it in "。！？；.!?;\n" }
            return if (end < 0) head else head.substring(0, end + 1)
        }
    }
}

private fun JsonObject.str(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.contentOrNull

// ---- Writing a program ---------------------------------------------------------------------------

/** A program written and checked on the phone, as the service's generator hands it over. */
class LocalProgram(
    val title: String,
    val usage: List<String>,
    /** What the `ui` ready event lists: `{name, type, value, description, min, max, step, options}`. */
    val inputs: List<JsonObject>,
    val compiled: String,
    val hostMeta: JsonObject,
    val spec: JsonObject,
    val source: String,
    /** The runtime files it was checked on. */
    val runtime: AegisRuntimeReference?,
    /** It draws a scene with three.js. */
    val sceneScripts: Boolean,
)

class LocalBuildError(message: String) : Exception(message)

/** What the Aegis checker found about one program (`WebAegisScriptChecker.ProgramCheck`). */
data class LocalProgramCheck(
    val status: String, val code: String, val problems: List<String> = emptyList(), val compiled: String? = null,
    val runtime: AegisRuntimeReference? = null, val sceneScripts: Boolean = false,
)

/**
 * Checks a program with the trial run starting from `state` (`{"revision": 0, "inputs": {...}}`).
 * It may draw with three.js only with `sceneScripts`.
 */
fun interface LocalProgramChecker {
    suspend fun check(source: String, state: JsonObject, sceneScripts: Boolean): LocalProgramCheck
}

class LocalProgramWriter(
    private val checker: LocalProgramChecker,
    /**
     * The authoring guide (for three.js scenes or for the 3D components) and the rules for a program
     * in a conversation, as the Playground sends them.
     */
    private val guide: (sceneScripts: Boolean) -> String?,
    private val rules: () -> String?,
    /** Said with a request for a new program that may draw with three.js. */
    private val sceneRule: () -> String?,
) {
    suspend fun write(request: String, words: String, language: String, base: LocalProgram?, model: LocalModel, sceneScripts: Boolean = false): LocalProgram {
        // A changed screen keeps the kind of 3D it has: each guide says nothing of the other kind.
        val scenes = if (base != null && (base.sceneScripts || "Scene3D" in base.source)) base.sceneScripts else sceneScripts
        val guide = guide(scenes)
        val rules = rules()
        if (guide == null || rules == null) throw LocalBuildError("the authoring guide is missing from the app")
        val system = guide + "\n\n" + rules.trim('\n')
        var prompt = request
        if (base != null) {
            prompt = "$request\n\nThe program on screen now is below. If the request is about it (a change, a fix, something to add), write its new version: keep everything the request does not mention as it is, including the title and the names and meaning of the inputs. Otherwise write a new program.\n```json\n${base.spec}\n```\n```jsx\n${base.source}\n```"
        }
        prompt += "\n\nThe person's language: ${if (language == "zh") "Chinese" else "English"}."
        val own = words.trim()
        if (own.isNotEmpty() && own != request) prompt += " Their own words: \"$own\""
        if (scenes && base == null) sceneRule()?.let { prompt += "\n\n" + it.trim('\n') }
        prompt += "\n\nAnswer with both blocks. The ```json block must list in `inputs` the values a person may want to change by voice (at least one), named with English ASCII identifiers such as length_m, and the program must read them with useHostState() under those names."

        var draft = parse(model.text(system, prompt))
        var inputs = cleanInputs(draft.first)
        var check = checker.check(draft.second, state(inputs), scenes)
        if (check.status == "invalid") {
            val problems = check.problems.ifEmpty { listOf(check.code) }
            val repair = "$prompt\n\nYour last program did not pass the check:\n${problems.joinToString("\n") { "- $it" }}\n\nYour last answer:\n```json\n${draft.first}\n```\n```jsx\n${draft.second}\n```\n\nFix it and answer again with both blocks."
            draft = parse(model.text(system, repair))
            inputs = cleanInputs(draft.first)
            check = checker.check(draft.second, state(inputs), scenes)
        }
        val compiled = check.compiled
        if (check.status != "ok" || compiled == null) {
            val detail = check.problems.firstOrNull() ?: check.code.ifEmpty { check.status }
            throw LocalBuildError("the program did not pass the check: $detail")
        }
        val spec = draft.first
        val title = spec.str("title").orEmpty().take(60)
        val usage = spec.str("usage")?.let { listOf(it.take(120)) }
            ?: (spec["usage"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }.take(3).map { it.take(120) }
        return LocalProgram(title.ifEmpty { "Screen" }, usage, inputs, compiled, hostMeta(inputs), spec, draft.second, check.runtime, check.sceneScripts)
    }

    companion object {
        const val MAX_INPUTS = 6
        private val FENCE = Regex("```[ \\t]*([A-Za-z0-9_+-]*)[^\\n]*\\n(.*?)(?:\\n```|$)", RegexOption.DOT_MATCHES_ALL)
        private val NAME = Regex("[A-Za-z][A-Za-z0-9_]{0,39}")

        /** The description and the program in a model answer, as the service's `parse_answer` reads them. */
        fun parse(text: String): Pair<JsonObject, String> {
            var spec: JsonObject? = null
            val programs = mutableListOf<String>()
            for (match in FENCE.findAll(text)) {
                val language = match.groupValues[1].lowercase()
                val body = match.groupValues[2].trim()
                if (spec == null && (language in setOf("json", "json5", "jsonc") || body.startsWith("{"))) {
                    val parsed = runCatching { Json.parseToJsonElement(body) as? JsonObject }.getOrNull()
                    if (parsed != null && ("inputs" in parsed || "title" in parsed)) {
                        spec = parsed
                        continue
                    }
                }
                if (language in setOf("", "jsx", "tsx", "js", "javascript", "react") && body.isNotEmpty()) programs += body
            }
            val source = programs.maxByOrNull { it.length } ?: throw LocalBuildError("the model wrote no program")
            return (spec ?: JsonObject(emptyMap())) to source
        }

        /** The declared inputs, typed and bounded, as the service's `clean_inputs` keeps them. */
        fun cleanInputs(spec: JsonObject): List<JsonObject> {
            val raw = spec["inputs"] as? JsonObject ?: return emptyList()
            val cleaned = mutableListOf<JsonObject>()
            for (name in raw.keys.sorted()) {
                if (cleaned.size >= MAX_INPUTS || !NAME.matches(name)) continue
                val port = raw[name] as? JsonObject ?: continue
                val kind = port.str("type") ?: continue
                val value = port["value"] as? JsonPrimitive ?: continue
                if (value is JsonNull) continue
                val fits = when (kind) {
                    "number" -> !value.isString && value.booleanOrNull == null && value.doubleOrNull != null
                    "string" -> value.isString
                    "boolean" -> !value.isString && value.booleanOrNull != null
                    else -> false
                }
                if (!fits) continue
                val options = if (kind == "string") (port["options"] as? JsonArray).orEmpty()
                    .mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content } else emptyList()
                cleaned += buildJsonObject {
                    put("name", name)
                    put("type", if (options.isNotEmpty()) "enum" else kind)
                    put("value", value)
                    put("description", port.str("description").orEmpty().take(80))
                    if (kind == "number") for (key in listOf("min", "max", "step")) {
                        val bound = port[key] as? JsonPrimitive
                        if (bound != null && !bound.isString && bound.doubleOrNull != null) put(key, bound)
                    }
                    if (options.isNotEmpty()) put("options", JsonArray(options.take(12).map(::JsonPrimitive)))
                }
            }
            return cleaned
        }

        fun state(inputs: List<JsonObject>): JsonObject = buildJsonObject {
            put("revision", 0)
            put("inputs", buildJsonObject { inputs.forEach { item -> item.str("name")?.let { put(it, item["value"] ?: JsonNull) } } })
        }

        /** The program's declared ports and starting state (enum travels as string), as `host_meta`. */
        fun hostMeta(inputs: List<JsonObject>): JsonObject = buildJsonObject {
            put("inputs", buildJsonObject {
                inputs.forEach { item ->
                    val name = item.str("name") ?: return@forEach
                    val kind = item.str("type") ?: return@forEach
                    put(name, buildJsonObject { put("type", if (kind == "enum") "string" else kind); put("nullable", false) })
                }
            })
            put("outputs", JsonObject(emptyMap()))
            put("actions", JsonObject(emptyMap()))
            put("state", buildJsonObject {
                put("revision", 0)
                put("inputs", buildJsonObject { inputs.forEach { item -> item.str("name")?.let { put(it, item["value"] ?: JsonNull) } } })
            })
        }
    }
}

// ---- The model -----------------------------------------------------------------------------------

/** The model on-device Aegis asks: whole answers for programs, and tool calls for the front desk. */
interface LocalModel {
    /** The whole answer to one system and user message. */
    suspend fun text(system: String, prompt: String): String

    /** `choices[0].message` of one call with [tools], not streamed. */
    suspend fun complete(messages: JsonArray, tools: JsonArray?): JsonObject
}

/** [LocalModel] over an OpenAI-compatible `POST {baseUrl}/chat/completions`. */
class LocalChat(private val endpoint: ChatEndpoint, private val http: OkHttpClient = HTTP) : LocalModel {
    override suspend fun text(system: String, prompt: String): String = try {
        stream(system, prompt, MAX_TOKENS)
    } catch (error: LiveError) {
        // A model whose own limit is lower refuses this one; it then writes with its own.
        if (error.status != 400 || !Regex("max_(completion_)?tokens").containsMatchIn(error.message.orEmpty())) throw error
        stream(system, prompt, null)
    }

    private suspend fun stream(system: String, prompt: String, maxTokens: Int?): String = withContext(Dispatchers.IO) {
        val body = buildJsonObject {
            put("model", endpoint.model); put("stream", true)
            if (maxTokens != null) put(if (endpoint.baseUrl.host == "api.openai.com") "max_completion_tokens" else "max_tokens", maxTokens)
            put("messages", JsonArray(listOf(chatMessage("system", system), chatMessage("user", prompt))))
        }
        // Streamed, so a model that writes for a long time keeps the connection busy.
        http.newCall(request(body).newBuilder().header("Accept", "text/event-stream").build()).await().use { response ->
            fail(response)
            val source = response.body!!.source()
            val text = StringBuilder()
            while (!source.exhausted()) {
                val line = source.readUtf8Line() ?: break
                if (!line.startsWith("data:")) continue
                val payload = line.substring(5).trim()
                if (payload == "[DONE]") break
                val choice = runCatching { (Json.parseToJsonElement(payload).jsonObject["choices"] as? JsonArray)?.firstOrNull() as? JsonObject }.getOrNull()
                (choice?.get("delta") as? JsonObject)?.str("content")?.let(text::append)
                // Never a whole program: asking for a repair would only cut it off again.
                if (choice?.str("finish_reason") == "length") throw LocalBuildError("the answer was cut off at the model's length limit")
            }
            text.toString()
        }
    }

    override suspend fun complete(messages: JsonArray, tools: JsonArray?): JsonObject = withContext(Dispatchers.IO) {
        val body = buildJsonObject {
            put("model", endpoint.model); put("stream", false); put("messages", messages)
            if (tools != null) put("tools", tools)
        }
        http.newCall(request(body)).await().use { response ->
            fail(response)
            val answer = runCatching { Json.parseToJsonElement(response.body!!.string()).jsonObject }.getOrNull()
            ((answer?.get("choices") as? JsonArray)?.firstOrNull() as? JsonObject)?.get("message") as? JsonObject
                ?: throw LiveError(0, "${endpoint.model} sent no message")
        }
    }

    private companion object {
        /** As the service's `MAX_TOKENS`. Without one a model stops at its default, which a three.js board can pass (DeepSeek: 8,192). */
        const val MAX_TOKENS = 32000
    }

    private fun request(body: JsonObject): Request {
        val builder = Request.Builder()
            .url(endpoint.baseUrl.newBuilder().addPathSegments("chat/completions").build())
            .post(body.toString().toRequestBody("application/json".toMediaType()))
        if (endpoint.apiKey.isNotEmpty()) builder.header("Authorization", "Bearer ${endpoint.apiKey}")
        return builder.build()
    }

    /** A refused key ends the call ([DeepSeekVoice] ends it on 403 and 429). */
    private fun fail(response: Response) {
        if (response.isSuccessful) return
        val data = response.body?.string().orEmpty()
        val message = runCatching { (Json.parseToJsonElement(data).jsonObject["error"] as? JsonObject)?.str("message") }.getOrNull() ?: data.take(300)
        throw LiveError(if (response.code == 401) 403 else response.code, "${endpoint.model}: $message")
    }

    private fun chatMessage(role: String, content: String) = buildJsonObject { put("role", role); put("content", content) }

    companion object {
        val HTTP: OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(75, TimeUnit.SECONDS)
            .build()
    }
}

// ---- DeepSeek speech -----------------------------------------------------------------------------

/**
 * DeepSeek's speech recognition and synthesis, as the service's `deepseek_voice.py` calls them,
 * with the DeepSeek key saved on the phone.
 */
class DeepSeekSpeech(baseUrl: String = BASE_URL, private val http: OkHttpClient = LocalChat.HTTP) {
    private val base = baseUrl.trimEnd('/')

    /** What was said in one WAV utterance; empty when nothing was. */
    suspend fun transcribe(wav: ByteArray, key: String): String = withContext(Dispatchers.IO) {
        val form = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("file", "speech.wav", wav.toRequestBody("audio/wav".toMediaType()))
            .build()
        http.newCall(request("tools/asr", key).post(form).build()).await().use { response ->
            check(response, "speech recognition")
            runCatching { Json.parseToJsonElement(response.body!!.string()).jsonObject.str("text") }.getOrNull().orEmpty().trim()
        }
    }

    /** [text] read aloud: 24 kHz 16-bit mono PCM, handed over as it arrives. */
    suspend fun speak(text: String, key: String, onChunk: (ByteArray) -> Unit) = withContext(Dispatchers.IO) {
        val body = buildJsonObject { put("text", text); put("voice_id", VOICE); put("format", "pcm"); put("filter_markdown", true) }
        http.newCall(request("tools/tts", key).post(body.toString().toRequestBody("application/json".toMediaType())).build()).await().use { response ->
            check(response, "speech synthesis")
            val source = response.body!!.byteStream()
            val chunk = ByteArray(4800)
            while (true) {
                var filled = 0
                while (filled < chunk.size) {
                    val read = source.read(chunk, filled, chunk.size - filled)
                    if (read < 0) break
                    filled += read
                }
                if (filled > 0) onChunk(chunk.copyOf(filled))
                if (filled < chunk.size) break
            }
        }
    }

    private fun request(path: String, key: String) = Request.Builder().url("$base/$path").header("Authorization", "Bearer $key")

    /** A refused key or an exhausted balance ends the call ([DeepSeekVoice] ends it on 403 and 429). */
    private fun check(response: Response, what: String) {
        if (response.isSuccessful) return
        val data = response.body?.string().orEmpty()
        val detail = runCatching { (Json.parseToJsonElement(data).jsonObject["error"] as? JsonObject)?.str("message") }.getOrNull() ?: "HTTP ${response.code}"
        val ends = response.code in setOf(401, 402, 403, 429)
        throw LiveError(if (ends) 403 else response.code, "DeepSeek $what: $detail")
    }

    companion object {
        const val BASE_URL = "https://api.deepseek.com/v1"
        const val VOICE = "stella"
    }
}

// ---- Speech on the phone -------------------------------------------------------------------------

/** The phone's own speech: recognition of one utterance, and synthesis as 24 kHz 16-bit mono PCM. */
interface PhoneSpeech {
    /** The words in one utterance (a 16-bit mono WAV); empty when nothing was heard. */
    suspend fun transcribe(wav: ByteArray, chinese: Boolean): String

    suspend fun speak(text: String, chinese: Boolean, onChunk: (ByteArray) -> Unit)
}

/**
 * The phone's own voice in front of the Playground service's front desk: `/hear` and `/speech`
 * run on the phone, `/reply` goes to the service.
 */
class PhoneSpeechDesk(private val inner: DeskTransport, private val speech: PhoneSpeech, private val chinese: Boolean) : DeskTransport {
    override suspend fun post(token: VoiceToken, path: String, body: ByteArray, contentType: String): ByteArray {
        if (path != "/hear") return inner.post(token, path, body, contentType)
        return buildJsonObject { put("text", speech.transcribe(body, chinese)) }.toString().toByteArray()
    }

    override suspend fun stream(token: VoiceToken, path: String, body: ByteArray, contentType: String, onChunk: (ByteArray) -> Unit) {
        val text = if (path == "/speech") runCatching { Json.parseToJsonElement(body.toString(Charsets.UTF_8)).jsonObject.str("text") }.getOrNull() else null
        if (text == null) return inner.stream(token, path, body, contentType, onChunk)
        speech.speak(text, chinese, onChunk)
    }
}
