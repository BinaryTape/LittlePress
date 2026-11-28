package ai.littlepress.sdk.export.aegis

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AegisArtifactDecoderTest {
    private val json = Json
    private val fixture = json.parseToJsonElement(
        checkNotNull(checkNotNull(javaClass.classLoader).getResourceAsStream("aegis-conformance.json"))
            .bufferedReader().use { it.readText() },
    ) as JsonObject
    private val base = fixture.getValue("artifact") as JsonObject

    @Test fun sharedConformanceCases() {
        for (case in fixture.getValue("cases") as JsonArray) {
            val objectCase = case as JsonObject
            var value: JsonElement = base
            for (change in objectCase.getValue("changes") as JsonArray) {
                val edit = change as JsonObject
                val path = (edit.getValue("path") as JsonArray).map { (it as JsonPrimitive).content }
                value = replace(value, path, edit.getValue("value"))
            }
            val expected = (objectCase.getValue("valid") as JsonPrimitive).content.toBoolean()
            val result = AegisArtifactDecoder.decode(value.toString().toByteArray())
            assertEquals((objectCase.getValue("name") as JsonPrimitive).content, expected, result is AegisDecodeResult.Valid)
        }
    }

    @Test fun resourceAndUnicodeLimits() {
        val baseText = base.toString()
        assertTrue(AegisArtifactDecoder.decode(ByteArray(AegisContractLimits.jsonBytes + 1)) is AegisDecodeResult.Invalid)
        assertTrue(AegisArtifactDecoder.decode(byteArrayOf(0xc3.toByte(), 0x28)) is AegisDecodeResult.Invalid)
        assertTrue(AegisArtifactDecoder.decode(("\uFEFF" + baseText).toByteArray()) is AegisDecodeResult.Invalid)
        assertTrue(AegisArtifactDecoder.decode((" \uFEFF" + baseText).toByteArray()) is AegisDecodeResult.Invalid)
        assertTrue(AegisArtifactDecoder.decode("[".repeat(33).toByteArray()) is AegisDecodeResult.Invalid)
        assertTrue(AegisArtifactDecoder.decode(baseText.replace("devices.js", "\\uD800").toByteArray()) is AegisDecodeResult.Invalid)
        assertTrue(AegisArtifactDecoder.decode(baseText.replace("Device details", "\\uD800 details").toByteArray()) is AegisDecodeResult.Invalid)
        assertTrue(AegisArtifactDecoder.decode(baseText.replace("\"artifact_revision\":1", "\"artifact_revision\":1e400").toByteArray()) is AegisDecodeResult.Invalid)
        assertTrue(AegisArtifactDecoder.decode(baseText.replace("\"bridge_version\":1", "\"bridge_version\":true").toByteArray()) is AegisDecodeResult.Invalid)
    }

    @Test fun integralEnumAndCodePointLength() {
        val decimalBridge = baseText().replace("\"bridge_version\":1", "\"bridge_version\":1.0")
        assertTrue(AegisArtifactDecoder.decode(decimalBridge.toByteArray()) is AegisDecodeResult.Valid)
        val emojiFallback = replace(base, listOf("fallback", "text"), JsonPrimitive("😀".repeat(4096)))
        assertTrue(AegisArtifactDecoder.decode(emojiFallback.toString().toByteArray()) is AegisDecodeResult.Valid)
        val tooLong = replace(base, listOf("fallback", "text"), JsonPrimitive("😀".repeat(4097)))
        assertTrue(AegisArtifactDecoder.decode(tooLong.toString().toByteArray()) is AegisDecodeResult.Invalid)
    }

    @Test fun nonfiniteUnknownValueBlocksVersionFallback() {
        val future = replace(base, listOf("schema_version"), JsonPrimitive("2.0"))
        val infinite = replace(future, listOf("unrecognized"), json.parseToJsonElement("1e400"))
        assertTrue(AegisArtifactDecoder.decode(infinite.toString().toByteArray()) is AegisDecodeResult.Invalid)
        val finite = replace(future, listOf("unrecognized"), json.parseToJsonElement("42"))
        assertTrue(AegisArtifactDecoder.decode(finite.toString().toByteArray()) is AegisDecodeResult.UnsupportedSchema)
    }

    @Test fun invalidDynamicNamesAndUnknownFieldsNeverEchoValues() {
        val malicious = "secret/account-token"
        val output = replace(base, listOf("outputs"), JsonObject(mapOf(malicious to JsonObject(mapOf("type" to JsonPrimitive("string"), "nullable" to JsonPrimitive(true))))))
        val issue = (AegisArtifactDecoder.decode(output.toString().toByteArray()) as AegisDecodeResult.Invalid).issue
        assertEquals("/outputs", issue.path)
        assertFalse(issue.toString().contains(malicious))
        val unknown = replace(base, listOf(malicious), JsonPrimitive("private data"))
        val unknownIssue = (AegisArtifactDecoder.decode(unknown.toString().toByteArray()) as AegisDecodeResult.Invalid).issue
        assertEquals("", unknownIssue.path)
        assertFalse(unknownIssue.toString().contains(malicious))
        assertFalse(unknownIssue.toString().contains("private data"))
        val wrongType = replace(base, listOf("inputs", "devices", "type"), JsonPrimitive(true))
        val path = (AegisArtifactDecoder.decode(wrongType.toString().toByteArray()) as AegisDecodeResult.Invalid).issue.path
        assertEquals("/inputs/devices/type", path)
        val nestedUnknown = replace(base, listOf("inputs", "devices", malicious), JsonPrimitive("private data"))
        val nestedIssue = (AegisArtifactDecoder.decode(nestedUnknown.toString().toByteArray()) as AegisDecodeResult.Invalid).issue
        assertEquals("/inputs/devices", nestedIssue.path)
        assertFalse(nestedIssue.toString().contains(malicious))
    }

    @Test fun portNullableRequiresJsonBoolean() {
        for (section in listOf("inputs", "outputs")) {
            val port = if (section == "inputs") "devices" else "selectedDeviceId"
            assertTrue(AegisArtifactDecoder.decode(replace(base, listOf(section, port, "nullable"), JsonPrimitive(false)).toString().toByteArray()) is AegisDecodeResult.Valid)
            for (text in listOf("true", "false")) {
                val invalid = replace(base, listOf(section, port, "nullable"), JsonPrimitive(text))
                assertTrue(AegisArtifactDecoder.decode(invalid.toString().toByteArray()) is AegisDecodeResult.Invalid)
            }
        }
    }

    private fun baseText() = base.toString()

    private fun replace(value: JsonElement, path: List<String>, replacement: JsonElement): JsonElement {
        if (path.isEmpty()) return replacement
        val map = (value as JsonObject).toMutableMap()
        val name = path.first()
        map[name] = if (path.size == 1) replacement else replace(map.getValue(name), path.drop(1), replacement)
        return JsonObject(map)
    }
}
