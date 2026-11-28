package ai.littlepress.sdk.compose.a2ui

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.security.MessageDigest
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlin.test.fail

/**
 * `LPDownload_Default` writes exactly the bytes of Foundation's shared cases
 * (`ui-foundation/surface/contracts/fixtures/renderer/download-export.json`, synced as a test resource), the
 * same bytes Web and SwiftUI write.
 */
class DownloadExportConformanceTest {
    private val fixture: JsonObject = Json.parseToJsonElement(
        checkNotNull(javaClass.classLoader.getResourceAsStream("download-export.json")) { "Missing synced Foundation fixture download-export.json" }
            .bufferedReader().use { it.readText() },
    ).jsonObject

    private fun JsonObject.string(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

    /** A `generate` case: one header row of `header.char` × `header.count`, then `rows` rows of `cell.char` × `cell.count`. */
    private fun generated(spec: JsonObject): JsonElement {
        fun run(part: String): String = spec.getValue(part).jsonObject.let { it.string("char")!!.repeat(it.getValue("count").jsonPrimitive.int) }
        val header = JsonArray(listOf(JsonPrimitive(run("header"))))
        val row = JsonArray(listOf(JsonPrimitive(run("cell"))))
        return JsonArray(listOf(header) + List(spec.getValue("rows").jsonPrimitive.int) { row })
    }

    private fun sha256(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    @Test
    fun everyCaseWritesTheSharedBytesOrRefusal() {
        assertEquals(DownloadExport.LIMIT_BYTES, fixture.getValue("limitBytes").jsonPrimitive.int)
        val cases = fixture.getValue("cases").jsonArray.map { it.jsonObject }
        assertTrue(cases.size >= 20, "Expected the shared download cases")
        cases.forEach { case ->
            val name = case.string("name")!!
            val format = checkNotNull(DownloadFormat.of(case.string("format"))) { name }
            val columns = (case["columns"] as? JsonArray)?.map { it.jsonPrimitive.content }
            val data = case["generate"]?.let { generated(it.jsonObject) } ?: case.getValue("data")
            val result = DownloadExport.export(data, format, columns)
            val error = case.string("error")
            when {
                error != null -> assertEquals(error, (result as? DownloadExportResult.Refused)?.error?.code, name)
                else -> {
                    val bytes = (result as? DownloadExportResult.Bytes)?.bytes
                        ?: fail("$name: refused with ${(result as DownloadExportResult.Refused).error.code}")
                    val expected = case.string("expected")
                    if (expected != null) assertContentEquals(expected.encodeToByteArray(), bytes, name)
                    else {
                        assertEquals(case.getValue("expectedBytes").jsonPrimitive.int, bytes.size, name)
                        assertEquals(case.string("expectedSha256"), sha256(bytes), name)
                    }
                }
            }
        }
    }

    @Test
    fun everyFilenameIsSanitisedAsShared() {
        val cases = fixture.getValue("filenames").jsonArray.map { it.jsonObject }
        assertTrue(cases.isNotEmpty())
        cases.forEach { case ->
            val format = DownloadFormat.of(case.string("format"))!!
            assertEquals(case.string("expected"), DownloadExport.filename(case.string("input")!!, format), case.string("input"))
        }
    }

    @Test
    fun mimeTypesAreTheShared() {
        val mime = fixture.getValue("mime").jsonObject
        DownloadFormat.entries.forEach { assertEquals(mime.string(it.wire), it.mime) }
    }

    @Test
    fun numbersReadAsEcmaScriptWritesThem() {
        mapOf(
            1e21 to "1e+21", 1e-7 to "1e-7", 0.000001 to "0.000001", 1.5e300 to "1.5e+300",
            123456789012345680000.0 to "123456789012345680000", 100.0 to "100", -0.5 to "-0.5", -0.0 to "0",
            0.1 to "0.1", 0.1 + 0.2 to "0.30000000000000004", 5e-324 to "5e-324", Double.MAX_VALUE to "1.7976931348623157e+308",
            2.0 / 3 to "0.6666666666666666", 1234.5678 to "1234.5678", 1e20 to "100000000000000000000", 9007199254740993.0 to "9007199254740992",
        ).forEach { (value, text) -> assertEquals(text, DownloadExport.numberText(value), value.toString()) }
    }

    /** Older runtimes (Android's `Double.toString`) can print more digits than the shortest; they are shortened. */
    @Test
    fun overlongDigitsAreShortenedToTheShortestThatReadBack() {
        assertEquals("30000000000000004" to 0, DownloadExport.shortestDigits(0.1 + 0.2, "0.300000000000000044409"))
        assertEquals("2" to 24, DownloadExport.shortestDigits(2e23, "1.99999999999999983222E23"))
        assertEquals("282879384806159" to 18, DownloadExport.shortestDigits(2.82879384806159E17, "2.82879384806159008E17"))
        assertEquals("1" to -6, DownloadExport.shortestDigits(1e-7, "9.9999999999999995E-8"))
    }
}
