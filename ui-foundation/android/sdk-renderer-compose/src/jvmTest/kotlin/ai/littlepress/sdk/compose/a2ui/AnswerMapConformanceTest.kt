package ai.littlepress.sdk.compose.a2ui

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class AnswerMapConformanceTest {
    private val fixture = Json.parseToJsonElement(
        checkNotNull(javaClass.classLoader.getResourceAsStream("map-widget.json")) {
            "Missing synced Foundation fixture map-widget.json"
        }.bufferedReader().use { it.readText() },
    ).jsonObject

    @Test
    fun sharedValidationCasesEnforceUnicodeCodePointLimitsAndNfcIds() {
        val cases = fixture.getValue("validationCases").jsonArray
        assertTrue(cases.isNotEmpty())
        for (entry in cases) {
            val obj = entry.jsonObject
            val name = obj.getValue("name").jsonPrimitive.content
            val expectedCount = obj.getValue("rendererCount").jsonPrimitive.int
            val parsed = parseMapPlaces(obj.getValue("places").jsonArray)
            assertEquals(expectedCount, parsed.size, name)
            if (obj.containsKey("expectedUrl")) {
                val expectedUrl = obj["expectedUrl"]?.takeIf { it !is JsonNull }?.jsonPrimitive?.content
                assertEquals(expectedUrl, parsed.firstOrNull()?.url, name)
            }
            if (obj.containsKey("expectedOrder")) {
                val expectedOrder = obj["expectedOrder"]?.takeIf { it !is JsonNull }?.jsonPrimitive?.int
                assertEquals(expectedOrder, parsed.firstOrNull()?.order, name)
            }
        }
    }
}
