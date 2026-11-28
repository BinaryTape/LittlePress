package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.export.WidgetAction
import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.WidgetSurfaceDecoder
import ai.littlepress.sdk.runtime.string
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * The shared action payload cases from `ui-foundation/surface/contracts/fixtures/renderer/`, synced
 * here by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`. The Web renderer and SwiftUI
 * (`ActionPayloadConformanceTests.swift`) assert the same taps.
 */
class ActionPayloadConformanceTest {
    private val fixture = Json.parseToJsonElement(
        checkNotNull(javaClass.classLoader.getResourceAsStream("action-payload.json")) {
            "Missing synced Foundation fixture action-payload.json"
        }.bufferedReader().use { it.readText() },
    ).jsonObject

    @Test
    fun aTappedActionCarriesOnlyThePartnersFieldsAndPassesItsSchema() {
        val widget = WidgetSurfaceDecoder.decode(fixture.getValue("bundle").toString())
        val schemas = fixture.getValue("actions").jsonArray.associate {
            it.jsonObject.string("name") to it.jsonObject.getValue("payload_schema").jsonObject
        }
        val taps = fixture.getValue("taps").jsonArray.map { it.jsonObject }
        assertEquals(3, taps.size)
        for (tap in taps) {
            val componentId = tap.string("componentId")!!
            val itemId = tap.string("itemId")
            val node = checkNotNull(widget.surface.root.find(componentId, itemId)) { "No $componentId $itemId" }
            var received: WidgetAction? = null
            StaticRenderContext(surfaceId = widget.surfaceId, onAction = { received = it })
                .dispatchAction(node, tap.string("actionKey")!!)
            val action = checkNotNull(received) { "$componentId sent no action" }

            assertEquals(tap.string("action"), action.name, componentId)
            assertEquals(componentId, action.componentId)
            assertEquals(itemId, action.itemId, componentId)
            assertEquals(tap.getValue("payload"), action.payload, componentId)
            assertEquals(tap.getValue("metadata"), action.metadata, componentId)
            assertPasses(action.payload, schemas.getValue(action.name), componentId)
        }
    }

    private fun StaticNode.find(sourceId: String, itemId: String?): StaticNode? =
        takeIf { it.sourceId == sourceId && (itemId == null || it.id == "$sourceId@$itemId") }
            ?: children.firstNotNullOfOrNull { it.find(sourceId, itemId) }

    /** The checks a closed payload_schema makes on a flat payload: no extra field, every required one, the declared type. */
    private fun assertPasses(payload: JsonObject, schema: JsonObject, label: String) {
        assertEquals(JsonPrimitive(false), schema["additionalProperties"], label)
        val properties = schema.getValue("properties").jsonObject
        assertTrue(properties.keys.containsAll(payload.keys), "$label: fields outside the schema ${payload.keys - properties.keys}")
        schema.getValue("required").jsonArray.forEach {
            assertTrue(it.jsonPrimitive.content in payload, "$label: missing ${it.jsonPrimitive.content}")
        }
        payload.forEach { (key, value) ->
            val type = properties.getValue(key).jsonObject.string("type")
            assertTrue(hasType(value, type), "$label: $key is not $type")
        }
    }

    private fun hasType(value: JsonElement, type: String?): Boolean {
        val primitive = value as? JsonPrimitive ?: return false
        if (primitive is JsonNull) return false
        return when (type) {
            "string" -> primitive.isString
            "integer" -> !primitive.isString && primitive.longOrNull != null
            "boolean" -> !primitive.isString && primitive.booleanOrNull != null
            else -> false
        }
    }
}
