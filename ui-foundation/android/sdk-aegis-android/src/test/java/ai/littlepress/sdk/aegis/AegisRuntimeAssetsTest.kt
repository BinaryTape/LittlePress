package ai.littlepress.sdk.aegis

import ai.littlepress.sdk.export.aegis.AegisRuntimeDecoder
import ai.littlepress.sdk.export.aegis.AegisRuntimeReference
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Test
import java.security.MessageDigest
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executor

class AegisRuntimeAssetsTest {
    private fun hash(value: ByteArray) = MessageDigest.getInstance("SHA-256").digest(value)
        .joinToString("") { "%02x".format(it.toInt() and 255) }

    /** Each call has its own manifest hash, so one test's verified runtime is never cached for another. */
    private fun fixture(worker: String = "void 0;"): Pair<AegisRuntimeReference, Map<String, ByteArray>> {
        val files = mapOf(
            "bootstrap.html" to "<html><!-- ${java.util.UUID.randomUUID()} --></html>".toByteArray(),
            "bootstrap.js" to "void 0;".toByteArray(),
            "display.js" to "void 0;".toByteArray(),
            "worker.js" to worker.toByteArray(),
        )
        fun entry(key: String, media: String): String {
            val bytes = files.getValue(key)
            return """{"asset_key":"$key","media_type":"$media","size_bytes":${bytes.size},"sha256":"${hash(bytes)}"}"""
        }
        val manifest = """{"schema_version":"1.0","runtime_id":"aegis-quickjs-2d","runtime_version":"1.0.0","bridge_version":1,"assets":{"bootstrap_html":${entry("bootstrap.html", "text/html")},"bootstrap_script":${entry("bootstrap.js", "text/javascript")},"display_script":${entry("display.js", "text/javascript")},"worker_script":${entry("worker.js", "text/javascript")}}}""".toByteArray()
        return AegisRuntimeReference("aegis-quickjs-2d", "1.0.0", hash(manifest)) to files.plus("manifest.json" to manifest)
    }

    @Test fun runtimeIsVerifiedBeforeUse() {
        val (reference, files) = fixture()
        val reader = AegisRuntimeReader { key, _, _ -> CompletableFuture.completedFuture(files.getValue(key)) }
        val runtime = AegisRuntimeAssets.load(reference, reader, AegisCancellation(), Executor { it.run() }).toCompletableFuture().get()
        assertEquals("void 0;", launchMembers(runtime)["workerSource"]?.jsonPrimitive?.content)
    }

    private fun launchMembers(runtime: VerifiedRuntime) = Json.parseToJsonElement("{${runtime.launchMembers}}").jsonObject

    @Test fun launchMembersAreEscapedJson() {
        val source = "const s = \"quote\\\\ \u2028 ${'$'}{1}\";\n// 中文\n"
        val (reference, files) = fixture(source)
        val reader = AegisRuntimeReader { key, _, _ -> CompletableFuture.completedFuture(files.getValue(key)) }
        val runtime = AegisRuntimeAssets.load(reference, reader, AegisCancellation(), Executor { it.run() }).toCompletableFuture().get()
        val members = launchMembers(runtime)
        assertEquals(setOf("displaySource", "workerSource"), members.keys)
        assertEquals(source, members.getValue("workerSource").jsonPrimitive.content)
    }

    @Test fun verifiedRuntimeIsReusedWithoutReadingAgain() {
        val (reference, files) = fixture()
        val reads = AtomicInteger()
        val reader = AegisRuntimeReader { key, _, _ -> reads.incrementAndGet(); CompletableFuture.completedFuture(files.getValue(key)) }
        val first = AegisRuntimeAssets.load(reference, reader, AegisCancellation(), Executor { it.run() }).toCompletableFuture().get()
        assertEquals(5, reads.get())
        val second = AegisRuntimeAssets.load(reference, reader, AegisCancellation(), Executor { it.run() }).toCompletableFuture().get()
        assertSame(first, second)
        assertEquals(5, reads.get())
        val cancelled = AegisCancellation().also { it.cancel() }
        assertThrows(Exception::class.java) {
            AegisRuntimeAssets.load(reference, reader, cancelled, Executor { it.run() }).toCompletableFuture().get()
        }
    }

    @Test fun failedVerificationIsNotCached() {
        val (reference, files) = fixture()
        var changed = true
        val reader = AegisRuntimeReader { key, _, _ ->
            CompletableFuture.completedFuture(if (changed && key == "worker.js") "changed".toByteArray() else files.getValue(key))
        }
        assertThrows(Exception::class.java) {
            AegisRuntimeAssets.load(reference, reader, AegisCancellation(), Executor { it.run() }).toCompletableFuture().get()
        }
        changed = false
        AegisRuntimeAssets.load(reference, reader, AegisCancellation(), Executor { it.run() }).toCompletableFuture().get()
    }

    @Test fun changedAssetCannotReachContainer() {
        val (reference, files) = fixture()
        val reader = AegisRuntimeReader { key, _, _ -> CompletableFuture.completedFuture(if (key == "worker.js") "changed".toByteArray() else files.getValue(key)) }
        assertThrows(Exception::class.java) {
            AegisRuntimeAssets.load(reference, reader, AegisCancellation(), Executor { it.run() }).toCompletableFuture().get()
        }
    }

    @Test fun manifestRejectsAggregateRuntimeOverFiveMiB() {
        val (_, files) = fixture()
        val original = files.getValue("manifest.json").decodeToString()
        val inflated = original.replace(Regex("\"size_bytes\":\\d+"), "\"size_bytes\":2097152")
        assertThrows(Exception::class.java) { AegisRuntimeDecoder.decodeManifest(inflated.toByteArray()) }
    }

    @Test fun envelopePayloadUsesGeneratedRules() {
        val base = """{"bridge_version":1,"instance_id":"instance","session_id":"session","execution_epoch":1,"request_id":"request","kind":"ready","payload":{}}"""
        assertEquals("ready", AegisRuntimeDecoder.decodeEnvelope(base.toByteArray()).kind)
        assertThrows(Exception::class.java) { AegisRuntimeDecoder.decodeEnvelope(base.replace("\"payload\":{}", "\"payload\":{\"extra\":1}").toByteArray()) }
        val state = base.replace("\"kind\":\"ready\",\"payload\":{}", "\"kind\":\"state\",\"payload\":{\"revision\":0,\"inputs\":{\"selectedDeviceId\":\"device-A\"}}")
        assertEquals("state", AegisRuntimeDecoder.decodeEnvelope(state.toByteArray()).kind)
        assertTrue(AegisRuntimeDecoder.validOutcome(buildJsonObject { put("status", "cancelled") }))
    }

    @Test fun envelopeResultOkRequiresJsonBoolean() {
        val base = """{"bridge_version":1,"instance_id":"instance","session_id":"session","execution_epoch":1,"request_id":"request","kind":"result","payload":{"ok":false,"error":{"code":"failed"}}}"""
        assertEquals("result", AegisRuntimeDecoder.decodeEnvelope(base.toByteArray()).kind)
        for (text in listOf("true", "false")) {
            assertThrows(Exception::class.java) {
                AegisRuntimeDecoder.decodeEnvelope(base.replace("\"ok\":false", "\"ok\":\"$text\"").toByteArray())
            }
        }
        val succeeded = base.replace("\"ok\":false,\"error\":{\"code\":\"failed\"}", "\"ok\":true,\"value\":null")
        assertEquals("result", AegisRuntimeDecoder.decodeEnvelope(succeeded.toByteArray()).kind)
    }
}
