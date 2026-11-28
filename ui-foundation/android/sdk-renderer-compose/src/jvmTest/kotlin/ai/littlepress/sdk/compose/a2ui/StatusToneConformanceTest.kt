package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.StaticSurfaceDecoder
import ai.littlepress.sdk.runtime.string
import ai.littlepress.sdk.runtime.text
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.fail

/**
 * The shared chip and icon tone table from `ui-foundation/surface/contracts/fixtures/renderer/`,
 * synced here by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`. The Web renderer and
 * SwiftUI (`StatusToneConformanceTests.swift`) assert the same cases.
 */
class StatusToneConformanceTest {
    private val fixture = Json.parseToJsonElement(
        checkNotNull(javaClass.classLoader.getResourceAsStream("status-tone.json")) {
            "Missing synced Foundation fixture status-tone.json"
        }.bufferedReader().use { it.readText() },
    ).jsonObject

    @Test
    fun sharedStatusToneCasesHoldOnCompose() {
        val cases = fixture.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(setOf("lp.chip", "lp.icon"), cases.map { it.string("component") }.toSet())
        for (entry in cases) {
            val id = entry.getValue("id").jsonPrimitive.content
            // `tone` is the value a binding resolved to: a string, a number, or null for a missing field.
            when (entry.string("component")) {
                "lp.chip" -> {
                    val tone = staticChipTone(entry["tone"])
                    assertEquals(entry.string("drawnTone"), tone, id)
                    assertEquals(entry.string("drawnIcon"), staticChipIcon(tone, entry.string("leadingIcon")), id)
                }
                "lp.icon" -> assertEquals(entry.string("drawnTone"), staticIconTone(entry["tone"]), id)
                else -> fail("$id: unexpected component")
            }
        }
    }

    @Test
    fun aBoundToneFollowsADataRefresh() {
        val refresh = fixture.getValue("refresh").jsonObject
        val messages = refresh.getValue("messages").jsonArray
        assertEquals(refresh.getValue("before"), drawn(messages, refresh))
        assertEquals(refresh.getValue("after"), drawn(messages + refresh.getValue("update"), refresh))
    }

    @Test
    fun sharedScalarTextAndRefreshUseTheRealTextConsumer() {
        val scalarFixture = Json.parseToJsonElement(
            checkNotNull(javaClass.classLoader.getResourceAsStream("scalar-text.json")).bufferedReader().use { it.readText() },
        ).jsonObject
        for (entry in scalarFixture.getValue("cases").jsonArray.map { it.jsonObject }) {
            assertEquals(entry.text("drawnText"), buildJsonObject { put("text", entry.getValue("value")) }.text("text"), entry.string("id"))
        }
        val messages = scalarFixture.getValue("messages").jsonArray
        for ((frames, key) in listOf(messages to "before", (messages + scalarFixture.getValue("update")) to "after")) {
            val root = StaticSurfaceDecoder.decode(artifact(frames)).root
            for ((id, expected) in scalarFixture.getValue(key).jsonObject) {
                assertEquals(expected.jsonPrimitive.content, checkNotNull(root.find(id)).props.text("text"), id)
            }
        }
    }

    /** What the chip and the icon draw once the decoder has resolved their bindings. */
    private fun drawn(messages: List<JsonElement>, refresh: JsonObject): JsonObject {
        val root = StaticSurfaceDecoder.decode(artifact(messages)).root
        val chip = checkNotNull(root.find(refresh.getValue("chipId").jsonPrimitive.content)) { "No chip" }
        val icon = checkNotNull(root.find(refresh.getValue("iconId").jsonPrimitive.content)) { "No icon" }
        val chipTone = staticChipTone(chip.props["tone"])
        return buildJsonObject {
            put("chipLabel", chip.props.text("label"))
            put("chipTone", chipTone)
            put("chipIcon", staticChipIcon(chipTone, chip.props.text("leadingIcon")))
            put("iconTone", staticIconTone(icon.props["tone"]))
        }
    }

    /**
     * The fixture holds bare A2UI messages, and the decoder reads messages only from a Cloud
     * bundle or a correlated local artifact. This wraps them in the local one: the A2UI pin plus
     * the surface and catalog ids of their `createSurface`.
     */
    private fun artifact(messages: List<JsonElement>): String {
        val create = messages.first().jsonObject.getValue("createSurface").jsonObject
        return buildJsonObject {
            put("surface_id", create.getValue("surfaceId"))
            putJsonObject("catalog") { put("id", create.getValue("catalogId")) }
            putJsonObject("protocol") {
                put("version", "v1.0")
                put("schema", "agent_to_renderer")
                put("schema_commit", "05437cb7283a5f6e09eec4c4cd627d3f88072e48")
                put("media_type", "application/a2ui+json")
            }
            put("messages", JsonArray(messages))
        }.toString()
    }

    private fun StaticNode.find(sourceId: String): StaticNode? =
        if (this.sourceId == sourceId) this else children.firstNotNullOfOrNull { it.find(sourceId) }
}
