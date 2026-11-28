package ai.littlepress.sdk.compose.a2ui

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * The shared field-validation table from `ui-foundation/surface/contracts/fixtures/renderer/`,
 * synced here by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`. The Web renderer
 * (`renderer-web/test/field-validation.test.mjs`) and SwiftUI
 * (`FieldValidationConformanceTests.swift`) assert the same cases.
 */
class FieldValidationConformanceTest {
    @Test
    fun sharedFieldValidationCasesHoldOnCompose() {
        val text = checkNotNull(javaClass.classLoader.getResourceAsStream("field-validation.json")) {
            "Missing synced Foundation fixture field-validation.json"
        }.bufferedReader().use { it.readText() }
        val cases = Json.parseToJsonElement(text).jsonObject.getValue("cases").jsonArray
        assertTrue(cases.size > 50)
        for (entry in cases.map { it.jsonObject }) {
            val id = entry.getValue("id").jsonPrimitive.content
            val value = entry.getValue("value")
            // A renderer node carries the resolved bound value as `props.value`.
            val props = JsonObject(entry.getValue("props").jsonObject + if (value is JsonNull) emptyMap() else mapOf("value" to value))
            val actual = staticFieldValidationError(entry.getValue("component").jsonPrimitive.content, props)
            val expectedCode = (entry["error"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            val expectedMessage = (entry["message"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            assertEquals(expectedCode, actual?.code, id)
            assertEquals(expectedMessage, actual?.message, id)
        }
    }
}
