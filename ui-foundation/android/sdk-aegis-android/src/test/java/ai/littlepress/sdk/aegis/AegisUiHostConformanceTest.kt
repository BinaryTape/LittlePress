package ai.littlepress.sdk.aegis

import ai.littlepress.sdk.export.aegis.AegisRuntimeLimits
import ai.littlepress.sdk.export.aegis.AegisRuntimeReference
import ai.littlepress.sdk.export.aegis.AegisUiRuntimeDecoder
import ai.littlepress.sdk.export.aegis.AegisUiRuntimeLimits
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executor
import java.util.concurrent.Executors

/**
 * The shared `aegis-quickjs-ui` Host conformance set, `aegis-ui-host-conformance.json`, copied here
 * by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`. The Web and iOS Host tests read the same
 * file. Each case is held to the file's expectation, changed only by the file's own exceptions for
 * Android. Host cases run through [AegisPageMessages], the rules [AegisController] applies to each
 * page message, and [AegisActionInvocations]; the controller itself needs a WebView.
 */
class AegisUiHostConformanceTest {
    private val corpus: JsonObject = Json.parseToJsonElement(
        checkNotNull(checkNotNull(javaClass.classLoader).getResourceAsStream("aegis-ui-host-conformance.json"))
            .bufferedReader().use { it.readText() },
    ).jsonObject

    private fun JsonObject.cases(section: String) = getValue(section).jsonArray.map { it.jsonObject }
    private val JsonObject.name get() = getValue("name").jsonPrimitive.content
    private fun JsonObject.text(key: String) = (get(key) as? JsonPrimitive)?.contentOrNull

    /** Whether Android runs the case; the file must say why for a case it cannot reach. */
    private fun exercised(case: JsonObject, label: String = case.name): Boolean {
        val reason = (case["not_exercised"] as? JsonObject)?.text(PLATFORM) ?: return true
        assertTrue("$label: the file says why Android does not run it", reason.isNotBlank())
        return false
    }

    /** The case's expectation with Android's exception applied. Every exception gives its reason. */
    private fun expected(case: JsonObject, base: JsonObject = case.getValue("expect").jsonObject): JsonObject {
        val exception = (case["exceptions"] as? JsonObject)?.get(PLATFORM)?.jsonObject ?: return base
        assertTrue("${case.name}: the exception gives a reason", exception.text("reason")?.isNotBlank() == true)
        return JsonObject(base + exception.filterKeys { it != "reason" })
    }

    private fun changed(base: JsonElement, changes: JsonArray): JsonElement {
        fun apply(node: JsonElement, path: List<JsonElement>, change: JsonObject): JsonElement {
            val key = path.first().jsonPrimitive
            val last = path.size == 1
            return when (node) {
                is JsonObject -> {
                    val name = key.content
                    val next = node.toMutableMap()
                    if (last && change["remove"]?.jsonPrimitive?.booleanOrNull == true) next.remove(name)
                    else next[name] = if (last) change.getValue("value") else apply(node.getValue(name), path.drop(1), change)
                    JsonObject(next)
                }
                is JsonArray -> {
                    val index = key.int
                    JsonArray(node.mapIndexed { at, item -> if (at != index) item else if (last) change.getValue("value") else apply(item, path.drop(1), change) })
                }
                else -> error("cannot change $node")
            }
        }
        return changes.fold(base) { value, change -> apply(value, change.jsonObject.getValue("path").jsonArray, change.jsonObject) }
    }

    @Test fun theLimitsAreTheGeneratedLimits() {
        val limits = corpus.getValue("limits").jsonObject
        fun limit(name: String) = limits.getValue(name).jsonPrimitive.int
        assertEquals(limit("manifest_bytes"), AegisUiRuntimeLimits.manifestBytes)
        assertEquals(limit("runtime_bytes"), AegisUiRuntimeLimits.runtimeBytes)
        // One file may not pass the shared asset schema's 5 MiB, in either runtime.
        assertEquals(limit("asset_bytes"), AegisRuntimeLimits.runtimeBytes)
        assertEquals(limit("modules"), AegisUiRuntimeLimits.modules)
        assertEquals(limit("message_bytes"), AegisUiRuntimeLimits.messageBytes)
        assertEquals(limit("report_bytes"), AegisUiRuntimeLimits.reportBytes)
        assertEquals(limit("content_extent"), AegisUiRuntimeLimits.contentExtent)
        assertEquals(limit("first_frame_ms"), AegisUiRuntimeLimits.firstFrameMs)
        // The controller's watchdog uses the first runtime's constant for both runtimes.
        assertEquals(limit("first_frame_ms"), AegisRuntimeLimits.firstFrameMs)
        assertEquals(limit("action_pending"), AegisUiRuntimeLimits.actionPending)
        assertEquals(limit("invocation_records"), AegisUiRuntimeLimits.invocationRecords)
        assertEquals(limit("default_max_content_height"), viewOptions().maxContentHeightDp)
        // `executable_request_ids` is exercised by the host case executable-request-ids-are-bounded.
    }

    @Test fun manifestCases() {
        val base = corpus.getValue("manifest")
        for (case in corpus.cases("manifest_cases")) {
            val manifest = changed(base, case.getValue("changes").jsonArray)
            val valid = expected(case, case).getValue("valid").jsonPrimitive.booleanOrNull
            val decoded = runCatching { AegisUiRuntimeDecoder.decodeManifest(manifest.toString().toByteArray()) }
            assertEquals(case.name, valid, decoded.isSuccess)
        }
    }

    @Test fun envelopeCases() {
        val identity = corpus.getValue("envelope_identity").jsonObject
        for (case in corpus.cases("envelope_cases")) {
            val message = JsonObject(identity + mapOf("kind" to case.getValue("kind"), "payload" to case.getValue("payload")))
            case["data_bytes"]?.let { bytes ->
                val data = case.getValue("payload").jsonObject.getValue("data")
                assertEquals(case.name, bytes.jsonPrimitive.int, data.toString().toByteArray(Charsets.UTF_8).size)
            }
            val valid = expected(case, case).getValue("valid").jsonPrimitive.booleanOrNull
            val decoded = runCatching { AegisUiRuntimeDecoder.decodeEnvelope(message.toString().toByteArray()) }
            // The generated decoder cannot count a report's bytes; AegisPageMessages checks them next.
            val accepted = decoded.getOrNull()?.let { envelope ->
                envelope.kind != "report" || AegisPageMessages.reportFits(envelope.payload["data"] ?: JsonNull)
            } ?: false
            assertEquals(case.name, valid, accepted)
        }
    }

    /** One run of the host program: what the page sent, and what the Host answered or did. */
    private inner class Run(case: JsonObject) {
        private val host = corpus.getValue("host").jsonObject
        private val artifact = host.getValue("artifact").jsonObject
        private val options = (case["host"] as? JsonObject).orEmpty()
        private val rules = AegisPageMessages(
            artifact.getValue("client_effects").jsonArray.map { it.jsonPrimitive.content },
            host.getValue("client_effects").jsonArray.map { it.jsonPrimitive.content }.toSet(),
            host.getValue("allowed_origins").jsonArray.map { it.jsonPrimitive.content }.toSet(),
            (options["auto_height"] as? JsonPrimitive)?.booleanOrNull ?: true,
            (options["max_content_height"] as? JsonPrimitive)?.intOrNull ?: viewOptions().maxContentHeightDp,
        )
        private val history = AegisRequestHistory()
        private val timer = Executors.newSingleThreadScheduledExecutor()
        private val invocations = AegisActionInvocations(timer, { it() }, { request, ok, value, error -> answer(request, ok, value, error) },
            AegisConfirmations(timer, { it() }, { { } }))
        private val registered = host.getValue("registered_actions").jsonArray.map { it.jsonPrimitive.content }.toSet()
        private val allowed = artifact.getValue("required_actions").jsonArray.map { it.jsonPrimitive.content }.toSet() intersect
            host.getValue("surface_actions").jsonArray.map { it.jsonPrimitive.content }.toSet()
        private val action = AegisAction(AegisConsequence.None, { it }, { true }, handle = {
            CompletableFuture.completedFuture(AegisActionOutcome.Succeeded(JsonNull))
        })
        private var paused = false
        private var ready = false
        private var drawn = false
        val answers = linkedMapOf<String, JsonElement>()
        val reports = mutableListOf<JsonElement>()
        var contentHeight: Int? = null
        var failed: String? = null
        var stopped = false

        private fun answer(request: String, ok: Boolean, value: JsonElement, error: String) {
            answers.putIfAbsent(request, if (ok) buildJsonObject { put("ok", true); put("value", value) }
            else buildJsonObject { put("ok", false); put("error", buildJsonObject { put("code", error) }) })
        }

        fun send(kind: String, request: String, payload: JsonObject) {
            if (stopped) return
            val identity = corpus.getValue("envelope_identity").jsonObject
            val text = JsonObject(identity + mapOf("request_id" to JsonPrimitive(request), "kind" to JsonPrimitive(kind), "payload" to payload)).toString()
            // The bridge decodes each message before the controller sees it.
            val message = AegisUiRuntimeDecoder.decodeEnvelope(text.toByteArray())
            when (val step = rules.route(message.kind, message.requestId, message.payload, paused, drawn, history)) {
                is AegisPageMessages.Step.Report -> reports += buildJsonObject { put("name", step.name); put("data", step.data) }
                is AegisPageMessages.Step.ContentHeight -> contentHeight = step.dp
                is AegisPageMessages.Step.Refuse -> answer(request, false, JsonNull, step.code)
                is AegisPageMessages.Step.Fail -> { failed = step.code ?: "failed"; stopped = true }
                AegisPageMessages.Step.Ignore -> Unit
                // What AegisController does next for each kind; set_output and client_effect start
                // Host work (the commit, the link confirmation) and answer later.
                AegisPageMessages.Step.Handle -> when (kind) {
                    "ready" -> ready = true
                    "first_frame" -> if (ready && payload["state_revision"] == host.getValue("state").jsonObject["revision"]) drawn = true
                    "invoke" -> {
                        val name = payload.getValue("name").jsonPrimitive.content
                        invocations.invoke(request, name, payload.getValue("args"), payload.getValue("invocation_id").jsonPrimitive.content,
                            action.takeIf { name in registered }, name in allowed, paused = paused)
                    }
                }
            }
        }

        fun host(what: String) {
            when (what) {
                "pause" -> paused = true
                "resume" -> paused = false
                else -> fail("Android cannot run the host step $what")
            }
        }

        fun close() { timer.shutdownNow() }
    }

    /** The codes each case produced: failures and the codes in answers. */
    private val produced = mutableMapOf<String, MutableSet<String>>()

    private fun runHostCases() {
        for (case in corpus.cases("host_cases")) {
            if (!exercised(case)) continue
            val run = Run(case)
            try {
                for (step in case.getValue("steps").jsonArray.map { it.jsonObject }) {
                    val kind = step.text("send")
                    if (kind == null) { run.host(step.getValue("host").jsonPrimitive.content); continue }
                    val request = step.getValue("request_id").jsonPrimitive.content
                    val payload = step.getValue("payload").jsonObject
                    val repeat = (step["repeat"] as? JsonPrimitive)?.intOrNull
                    if (repeat == null) run.send(kind, request, payload)
                    else repeat(repeat) { run.send(kind, "$request-$it", payload) }
                }
            } finally { run.close() }
            val expect = expected(case)
            val name = case.name
            expect["reports"]?.let { assertEquals("$name: reports", it, JsonArray(run.reports)) }
            expect["content_height"]?.let { assertEquals("$name: content height", (it as? JsonPrimitive)?.intOrNull, run.contentHeight) }
            expect["failed"]?.let { assertEquals("$name: failure", (it as? JsonPrimitive)?.contentOrNull, run.failed) }
            (expect["answers"] as? JsonObject)?.forEach { (request, answer) ->
                if (answer is JsonNull) assertFalse("$name: $request is not answered yet", request in run.answers)
                else assertEquals("$name: answer to $request", answer, run.answers[request])
            }
            produced[name] = (listOfNotNull(run.failed) + run.answers.values.mapNotNull { answer ->
                val body = answer.jsonObject
                (body["error"] as? JsonObject)?.text("code") ?: (body["value"] as? JsonObject)?.text("code")
            }).toMutableSet()
        }
    }

    @Test fun hostCases() = runHostCases()

    @Test fun everyFailureCodeIsExercisedOrExcused() {
        runHostCases()
        for (entry in corpus.cases("failure_codes")) {
            val code = entry.getValue("code").jsonPrimitive.content
            if (!exercised(entry, code)) continue
            val cases = entry.getValue("cases").jsonArray.map { it.jsonPrimitive.content }
            assertTrue("$code is produced by one of $cases", cases.any { code in produced[it].orEmpty() })
        }
    }

    /**
     * The controller reports a broken WebView page with this code. Reaching it needs a WebView, so
     * the test checks the code against the shared set: Android reports it as the file expects.
     */
    @Test fun aBrokenPageReportsTheSharedCode() {
        val entry = corpus.cases("failure_codes").single { it.getValue("code").jsonPrimitive.content == AegisPageMessages.PAGE_FAILED }
        assertEquals(null, (entry["exceptions"] as? JsonObject)?.get(PLATFORM))
    }

    private val now = Executor { it.run() }

    private fun sha256(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes)
        .joinToString("") { "%02x".format(it.toInt() and 255) }

    private fun bytesOf(spec: JsonObject): ByteArray = spec.text("text")?.toByteArray()
        ?: spec.getValue("hex").jsonPrimitive.content.chunked(2).map { it.toInt(16).toByte() }.toByteArray()

    @Test fun moduleCases() {
        for (case in corpus.cases("module_cases")) {
            if (!exercised(case)) continue
            val listed = bytesOf(case.getValue("listed").jsonObject)
            val files = mapOf(
                // Unique, so the process-wide cache of verified runtimes never answers for another case.
                "bootstrap.html" to "<html><!-- ${UUID.randomUUID()} --></html>".toByteArray(),
                "bootstrap.js" to "void 0;".toByteArray(),
                "display.js" to "void 0;".toByteArray(),
                "worker.js" to "void 0;".toByteArray(),
            )
            fun entry(key: String, media: String, bytes: ByteArray) =
                """{"asset_key":"$key","media_type":"$media","size_bytes":${bytes.size},"sha256":"${sha256(bytes)}"}"""
            val manifest = ("""{"schema_version":"1.0","runtime_id":"aegis-quickjs-ui","runtime_version":"2.0.0","bridge_version":1,""" +
                """"assets":{"bootstrap_html":${entry("bootstrap.html", "text/html", files.getValue("bootstrap.html"))},""" +
                """"bootstrap_script":${entry("bootstrap.js", "text/javascript", files.getValue("bootstrap.js"))},""" +
                """"display_script":${entry("display.js", "text/javascript", files.getValue("display.js"))},""" +
                """"worker_script":${entry("worker.js", "text/javascript", files.getValue("worker.js"))}},""" +
                """"modules":[${entry("scene3d.js", "text/javascript", listed)}]}""").toByteArray()
            val reader = case.getValue("reader").jsonObject
            var reads = 0
            var loaded = false
            val read = AegisRuntimeReader { key, _, _ ->
                if (loaded) reads++
                when {
                    key == "manifest.json" -> CompletableFuture.completedFuture(manifest)
                    key in files && !loaded -> CompletableFuture.completedFuture(files.getValue(key))
                    reader["fails"] != null -> CompletableFuture.failedFuture(java.io.IOException("missing"))
                    else -> CompletableFuture.completedFuture(bytesOf(reader))
                }
            }
            val runtime = AegisRuntimeAssets.load(AegisRuntimeReference("aegis-quickjs-ui", "2.0.0", sha256(manifest)), read, AegisCancellation(), now)
                .toCompletableFuture().get()
            loaded = true
            val request = case.getValue("request").jsonPrimitive.content
            // What AegisController.requestModule answers the page, and tells the Host.
            val (source, failure) = try {
                AegisRuntimeAssets.module(runtime, request, read, AegisCancellation(), now).toCompletableFuture().get() to null
            } catch (error: ExecutionException) {
                null to (error.cause as AegisModuleReadException).code
            }
            val expect = expected(case)
            assertEquals("${case.name}: source", expect["source"]?.let { (it as? JsonPrimitive)?.contentOrNull }, source)
            assertEquals("${case.name}: failure", expect["failure"]?.let { (it as? JsonPrimitive)?.contentOrNull }, failure)
            expect["reads"]?.let { assertEquals("${case.name}: reads", it.jsonPrimitive.int, reads) }
        }
    }

    @Test fun moduleRequestCases() {
        val nonce = "page-nonce"
        for (case in corpus.cases("module_request_cases")) {
            if (!exercised(case)) continue
            val request = JsonObject(case.getValue("request").jsonObject.mapValues { (key, value) ->
                if (key == "nonce" && value.jsonPrimitive.content == "\$nonce") JsonPrimitive(nonce) else value
            })
            val answered = AegisPageMessages.moduleRequestKey(request, nonce) != null
            assertEquals(case.name, expected(case).getValue("answered").jsonPrimitive.booleanOrNull, answered)
        }
    }

    private fun viewOptions() = AegisViewOptions(
        rawArtifact = ByteArray(0),
        policy = AegisPolicy(true, emptyList(), emptySet(), emptySet(), emptySet(), "unavailable"),
        sourceReader = AegisSourceReader { _, _, _ -> CompletableFuture.completedFuture(ByteArray(0)) },
        runtimeReader = AegisRuntimeReader { _, _, _ -> CompletableFuture.completedFuture(ByteArray(0)) },
        state = object : AegisStateBinding {
            override fun current() = AegisStateSnapshot(0, JsonObject(emptyMap()))
            override fun subscribe(listener: (AegisStateSnapshot) -> Unit) = AutoCloseable {}
            override fun commit(name: String, value: JsonElement, expectedRevision: Long) =
                CompletableFuture.completedFuture(current())
        },
        actions = emptyMap(),
    )

    private companion object { const val PLATFORM = "android" }
}
