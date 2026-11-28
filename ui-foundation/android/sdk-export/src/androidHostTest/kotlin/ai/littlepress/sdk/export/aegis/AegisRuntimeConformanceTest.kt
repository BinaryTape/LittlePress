package ai.littlepress.sdk.export.aegis

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The shared `aegis-quickjs-2d` runtime cases from
 * `ui-foundation/surface/contracts/fixtures/aegis-runtime-conformance.json`, synced into this module's test
 * resources. The same file is read by the Python owner, the TypeScript contracts package and the
 * iOS decoder (`AegisRuntimeTests.swift`); the refusals below are the ones iOS checks.
 */
class AegisRuntimeConformanceTest {
    private val cases = Json.parseToJsonElement(
        checkNotNull(checkNotNull(javaClass.classLoader).getResourceAsStream("aegis-runtime-conformance.json"))
            .bufferedReader().use { it.readText() },
    ) as JsonObject
    private val manifest = cases.getValue("manifest") as JsonObject
    private val envelope = cases.getValue("envelope") as JsonObject
    private val state = cases.getValue("state") as JsonObject

    private fun bytes(value: JsonElement) = value.toString().encodeToByteArray()
    private fun JsonObject.with(key: String, value: JsonElement) = JsonObject(this + (key to value))
    private fun refused(what: String, decode: () -> Unit) = assertTrue(what, runCatching(decode).isFailure)

    @Test fun theSharedManifestStateEnvelopeAndOutcomeAreAccepted() {
        assertEquals("aegis-quickjs-2d", AegisRuntimeDecoder.decodeManifest(bytes(manifest)).runtimeId)
        assertEquals(3L, AegisRuntimeDecoder.decodeState(bytes(state)).revision)
        assertEquals("state", AegisRuntimeDecoder.decodeEnvelope(bytes(envelope)).kind)
        assertTrue(AegisRuntimeDecoder.validOutcome(cases.getValue("action_outcome")))
    }

    @Test fun whatTheGeneratedSchemasDoNotAllowIsRefused() {
        refused("an unknown manifest field") {
            AegisRuntimeDecoder.decodeManifest(bytes(manifest.with("extra", JsonPrimitive(true))))
        }
        refused("a byte order mark before the manifest") {
            AegisRuntimeDecoder.decodeManifest(byteArrayOf(0xEF.toByte(), 0xBB.toByte(), 0xBF.toByte()) + bytes(manifest))
        }
        refused("an unknown envelope field") {
            AegisRuntimeDecoder.decodeEnvelope(bytes(envelope.with("unknown", JsonPrimitive("secret"))))
        }
        refused("a state payload under another kind") {
            AegisRuntimeDecoder.decodeEnvelope(bytes(envelope.with("kind", JsonPrimitive("set_output"))))
        }
        val invoke = envelope.with("kind", JsonPrimitive("invoke"))
        fun invocation(id: String, extra: Boolean) = buildJsonObject {
            put("name", "device.open")
            put("args", buildJsonObject {})
            put("invocation_id", id)
            if (extra) put("secret", true)
        }
        refused("an invocation id outside the id alphabet") {
            AegisRuntimeDecoder.decodeEnvelope(bytes(invoke.with("payload", invocation("请求-1", extra = false))))
        }
        refused("an unknown invoke payload field") {
            AegisRuntimeDecoder.decodeEnvelope(bytes(invoke.with("payload", invocation("request-1", extra = true))))
        }
        AegisRuntimeDecoder.decodeEnvelope(bytes(invoke.with("payload", invocation("request-1", extra = false))))
        refused("execution epoch zero") {
            AegisRuntimeDecoder.decodeEnvelope(bytes(envelope.with("execution_epoch", JsonPrimitive(0))))
        }
        assertFalse(AegisRuntimeDecoder.validOutcome(buildJsonObject { put("status", "succeeded") }))
    }
}
