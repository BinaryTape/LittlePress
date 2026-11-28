package ai.littlepress.sdk.compose.a2ui

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals

class AnswerHostValuesConformanceTest {

    private fun loadFixture(): JsonObject {
        val stream = requireNotNull(
            AnswerHostValuesConformanceTest::class.java.classLoader.getResourceAsStream("host-values.json"),
        ) { "Missing synced host-values.json test resource" }
        return Json.parseToJsonElement(stream.bufferedReader().use { it.readText() }).jsonObject
    }

    @Test
    fun conformsToSharedHostValuesFixture() {
        val fixture = loadFixture()
        val compiler = fixture["compiler"]!!.jsonObject
        val renderer = fixture["renderer"]!!.jsonObject

        for (entry in renderer["httpsUrlCases"]!!.jsonArray) {
            val obj = entry.jsonObject
            val name = obj["name"]!!.jsonPrimitive.content
            val value = obj["value"]!!.jsonPrimitive.content
            val maxLen = obj["maxLen"]?.jsonPrimitive?.int ?: MAX_HTTPS_URL_LENGTH
            val valid = obj["valid"]!!.jsonPrimitive.boolean
            val expected = if (valid) value else null
            assertEquals(expected, validHttpsUrl(value, maxLen), "renderer.httpsUrl: $name")
        }

        for (entry in renderer["displayTextCases"]!!.jsonArray) {
            val obj = entry.jsonObject
            val name = obj["name"]!!.jsonPrimitive.content
            val value = obj["value"]!!.jsonPrimitive.content
            val maxLen = obj["maxLen"]!!.jsonPrimitive.int
            val valid = obj["valid"]!!.jsonPrimitive.boolean
            val expected = if (valid) value else null
            assertEquals(expected, validDisplayText(value, maxLen), "renderer.displayText: $name")
        }

        for (entry in renderer["stableIdCases"]!!.jsonArray) {
            val obj = entry.jsonObject
            val name = obj["name"]!!.jsonPrimitive.content
            val value = obj["value"]!!.jsonPrimitive.content
            val maxLen = obj["maxLen"]?.jsonPrimitive?.int ?: MAX_STABLE_ID_LENGTH
            val valid = obj["valid"]!!.jsonPrimitive.boolean
            val expected = if (valid) value else null
            assertEquals(expected, validStableId(value, maxLen), "renderer.stableId: $name")
        }

        for (entry in renderer["nfcDedupeCases"]!!.jsonArray) {
            val obj = entry.jsonObject
            val name = obj["name"]!!.jsonPrimitive.content
            val ids = (obj["ids"] as JsonArray).map { it.jsonPrimitive.content }
            val unique = obj["unique"]!!.jsonPrimitive.boolean
            assertEquals(unique, !hasDuplicateNfcIds(ids), "renderer.nfcDedupe: $name")
        }

        // Compiler-normalized round-trip artifact URLs must all pass the ASCII-only Compose gate.
        val roundTrip = compiler["roundTripCase"]!!.jsonObject
        for (item in roundTrip["expectedSourceUrls"]!!.jsonArray) {
            val obj = item.jsonObject
            val id = obj["id"]!!.jsonPrimitive.content
            val url = obj["url"]!!.jsonPrimitive.content
            assertEquals(url, validHttpsUrl(url), "roundTrip source url: $id")
            obj["faviconUrl"]?.jsonPrimitive?.content?.let { favicon ->
                assertEquals(favicon, validHttpsUrl(favicon), "roundTrip faviconUrl: $id")
            }
        }
        for ((entityId, value) in roundTrip["expectedEntityUrls"]!!.jsonObject) {
            val obj = value.jsonObject
            val url = obj["url"]!!.jsonPrimitive.content
            val imageUrl = obj["imageUrl"]!!.jsonPrimitive.content
            assertEquals(url, validHttpsUrl(url), "roundTrip entity url: $entityId")
            assertEquals(imageUrl, validHttpsUrl(imageUrl), "roundTrip entity imageUrl: $entityId")
        }
    }
}
