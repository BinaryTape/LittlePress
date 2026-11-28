package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.SnapshotReason
import ai.littlepress.sdk.runtime.SurfaceStreamResult.Applied
import ai.littlepress.sdk.runtime.SurfaceStreamResult.Ignored
import ai.littlepress.sdk.runtime.SurfaceStreamResult.NeedsSnapshot
import ai.littlepress.sdk.runtime.WidgetSurfaceDecoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertSame

/**
 * A surface kept current with one snapshot and then updates draws what the whole bundles draw,
 * with the shared streaming steps of `answer-streaming.json`; anything late, missing, for another
 * surface or invalid leaves the surface as it was. SwiftUI (`SurfaceStreamTests.swift`) asserts
 * the same.
 */
class SurfaceStreamTest {
    private val fixture = Json.parseToJsonElement(
        checkNotNull(javaClass.classLoader.getResourceAsStream("answer-streaming.json")).bufferedReader().use { it.readText() },
    ).jsonObject
    private val create = fixture.getValue("create")
    private val steps = fixture.getValue("steps").jsonArray.map { it.jsonObject.getValue("message") }
    private val surfaceId = "surface.answer-streaming"

    @Test
    fun updatesDrawWhatTheWholeBundlesDraw() {
        val stream = LittlePressSurfaceStream()
        assertEquals(Applied(0), stream.snapshot(artifact(listOf(create), 0)))
        steps.forEachIndexed { index, message ->
            assertEquals(Applied(index + 1L), stream.update(update(index.toLong(), index + 1L, message)), "step $index")
            val whole = WidgetSurfaceDecoder.decode(artifact(listOf(create) + steps.take(index + 1), index + 1L))
            assertEquals(whole.surface, stream.shown!!.surface, "step $index")
            assertEquals(whole.answerState, stream.shown!!.answerState, "step $index")
        }
        assertEquals("done", stream.shown!!.answerState)
    }

    @Test
    fun aLateOrRepeatedUpdateOrSnapshotChangesNothing() {
        val stream = streamedTo(3)
        val shown = stream.shown
        assertEquals(Ignored(3), stream.update(update(2, 3, steps[2])))
        assertEquals(Ignored(3), stream.update(update(0, 1, steps[0])))
        assertEquals(Ignored(3), stream.snapshot(artifact(listOf(create) + steps.take(2), 2)))
        assertEquals(Ignored(3), stream.snapshot(artifact(listOf(create) + steps.take(3), 3)))
        assertSame(shown, stream.shown)
    }

    @Test
    fun aMissingUpdateAsksForASnapshotAndTheStreamGoesOnFromIt() {
        val stream = streamedTo(3)
        val shown = stream.shown
        assertEquals(NeedsSnapshot(SnapshotReason.BaseMismatch), stream.update(update(4, 5, steps[4])))
        assertSame(shown, stream.shown)
        assertEquals(Applied(5), stream.snapshot(artifact(listOf(create) + steps.take(5), 5)))
        assertEquals(Applied(6), stream.update(update(5, 6, steps[5])))
        assertEquals(WidgetSurfaceDecoder.decode(artifact(listOf(create) + steps.take(6), 6)).surface, stream.shown!!.surface)
    }

    @Test
    fun anUpdateBeforeASnapshotOrForAnotherSurfaceAsksForASnapshot() {
        val stream = LittlePressSurfaceStream()
        assertEquals(NeedsSnapshot(SnapshotReason.NoSnapshot), stream.update(update(0, 1, steps[0])))
        assertNull(stream.shown)
        stream.snapshot(artifact(listOf(create), 0))
        assertEquals(NeedsSnapshot(SnapshotReason.SurfaceMismatch), stream.update(update(0, 1, steps[0], surface = "surface.other")))
    }

    @Test
    fun anInvalidUpdateIsRefusedWholeAndTheSurfaceStaysAsItWas() {
        val stream = streamedTo(2)
        val shown = stream.shown
        val invalid = listOf(
            // A surface is only ever created by a snapshot.
            update(2, 3, create),
            // A valid first message does not carry an invalid second one.
            update(2, 3, steps[2], dataModel(path = "runtimeState/answerState", value = "done")),
            // A message for another surface inside this surface's update.
            update(2, 3, retarget(steps[2], "surface.other")),
            // A write that would leave a gap in an array.
            update(2, 3, dataModel(path = "/data/items/5", value = "x")),
            // Not an update at all.
            "{\"contract_version\":\"1.0\",\"surface_id\":\"$surfaceId\",\"base_revision\":2,\"revision\":2,\"messages\":[]}",
            "not json",
        )
        invalid.forEach { assertEquals(NeedsSnapshot(SnapshotReason.InvalidUpdate), stream.update(it), it) }
        assertSame(shown, stream.shown)
        assertEquals(2L, stream.revision)
        // An invalid snapshot does not replace the surface either.
        assertEquals(NeedsSnapshot(SnapshotReason.InvalidUpdate), stream.snapshot("{}"))
        assertSame(shown, stream.shown)
    }

    @Test
    fun aDoneAnswerTakesOnlyItsWidgetsChanges() {
        val stream = streamedTo(steps.size)
        val done = steps.size.toLong()
        val body = buildJsonObject {
            put("version", "v1.0")
            putJsonObject("updateComponents") {
                put("surfaceId", surfaceId)
                put("components", buildJsonArray { add(buildJsonObject { put("id", "b1"); put("component", "LPRichText_Default"); put("role", "body"); put("content", buildJsonArray { add(buildJsonObject { put("text", "Rewritten") }) }) }) })
            }
        }
        assertEquals(NeedsSnapshot(SnapshotReason.InvalidUpdate), stream.update(update(done, done + 1, body)))
        assertEquals(NeedsSnapshot(SnapshotReason.InvalidUpdate), stream.update(update(done, done + 1, dataModel("/runtimeState/answerState", "streaming"))))
        // The Host's refresh of the Widget's data still lands.
        assertEquals(Applied(done + 1), stream.update(update(done, done + 1, dataModel("/data/total", "¥800"))))
        // A newer snapshot cannot do what an update cannot: change the answer itself.
        val rewritten = listOf(create) + steps + body
        assertEquals(NeedsSnapshot(SnapshotReason.InvalidUpdate), stream.snapshot(artifact(rewritten, done + 2)))
        // One with only the Widget's data changed is taken.
        val refreshed = listOf(create) + steps + dataModel("/data/total", "¥900")
        assertEquals(Applied(done + 2), stream.snapshot(artifact(refreshed, done + 2)))
    }

    @Test
    fun aDoneAnswersSnapshotIsComparedByWhatIsDrawn() {
        // While streaming, a block that is no longer drawn stays among the components sent; a
        // fresh snapshot of the same done answer does not carry it, and still counts as unchanged.
        fun text(id: String, value: String) = buildJsonObject { put("id", id); put("component", "LPRichText_Default"); put("role", "body"); put("content", buildJsonArray { add(buildJsonObject { put("text", value) }) }) }
        fun root(vararg children: String) = buildJsonObject { put("id", "root"); put("component", "LPStack_Default"); put("axis", "vertical"); put("gap", "md"); put("align", "stretch"); put("justify", "start"); put("wrap", false); put("children", buildJsonArray { children.forEach { add(JsonPrimitive(it)) } }) }
        fun components(vararg list: JsonObject) = buildJsonObject { put("version", "v1.0"); putJsonObject("updateComponents") { put("surfaceId", surfaceId); put("components", JsonArray(list.toList())) } }
        fun created(state: String, data: String?, vararg list: JsonObject) = buildJsonObject {
            put("version", "v1.0")
            putJsonObject("createSurface") {
                put("surfaceId", surfaceId); put("catalogId", "https://littlepress.ai/catalogs/base")
                put("components", JsonArray(list.toList()))
                putJsonObject("dataModel") { putJsonObject("runtimeState") { put("answerState", state) }; if (data != null) putJsonObject("data") { put("total", data) } }
            }
        }
        val stream = LittlePressSurfaceStream()
        stream.snapshot(artifact(listOf(created("streaming", null, root())), 0))
        assertEquals(Applied(1), stream.update(update(0, 1, components(root("b1", "tmp"), text("b1", "One"), text("tmp", "Gone soon")))))
        assertEquals(Applied(2), stream.update(update(1, 2, components(root("b1")), dataModel("/runtimeState/answerState", "done"))))
        val fresh = created("done", "¥800", root("b1"), text("b1", "One"))
        assertEquals(Applied(3), stream.snapshot(artifact(listOf(fresh), 3)))
    }

    @Test
    fun aRevisionPastTheSafeRangeIsRefusedNotRounded() {
        val stream = streamedTo(2)
        // 2^53 + 1 and 2^53: neither is read as the other, both are past the shared limit.
        assertEquals(NeedsSnapshot(SnapshotReason.InvalidUpdate), stream.update(update(2, 9_007_199_254_740_993, steps[2])))
        assertEquals(NeedsSnapshot(SnapshotReason.InvalidUpdate), stream.update(update(2, 9_007_199_254_740_992, steps[2])))
        assertEquals(NeedsSnapshot(SnapshotReason.InvalidUpdate), stream.snapshot(artifact(listOf(create) + steps.take(3), 9_007_199_254_740_992)))
        assertEquals(2L, stream.revision)
        assertEquals(Applied(9_007_199_254_740_991), stream.update(update(2, 9_007_199_254_740_991, steps[2])))
    }

    @Test
    fun aDoneAnswersLookIsPartOfTheAnswer() {
        val stream = streamedTo(steps.size)
        val dark = JsonObject(create.jsonObject.mapValues { (key, value) ->
            if (key != "createSurface") value
            else JsonObject(value.jsonObject + ("metadata" to Json.parseToJsonElement("{\"extensions\":{\"littlepress\":{\"mode\":\"dark\"}}}")))
        })
        assertEquals(NeedsSnapshot(SnapshotReason.InvalidUpdate), stream.snapshot(artifact(listOf(dark) + steps, steps.size + 1L)))
    }

    @Test
    fun aSnapshotOfAnotherSurfaceReplacesTheOneShown() {
        val stream = streamedTo(steps.size)
        val other = JsonObject(create.jsonObject.mapValues { (key, value) -> if (key == "createSurface") JsonObject(value.jsonObject + ("surfaceId" to Json.parseToJsonElement("\"surface.next\""))) else value })
        assertEquals(Applied(0), stream.snapshot(artifact(listOf(other), 0)))
        assertEquals("surface.next", stream.shown!!.surfaceId)
    }

    @Test
    fun streamingAnswerImageUpdateResolvesImageSourcePath() {
        val stream = LittlePressSurfaceStream()
        val initialCreate = buildJsonObject {
            put("version", "v1.0")
            putJsonObject("createSurface") {
                put("surfaceId", surfaceId)
                put("catalogId", "https://littlepress.ai/catalogs/base")
                put("components", buildJsonArray {
                    add(buildJsonObject {
                        put("id", "root")
                        put("component", "LPStack_Default")
                        put("axis", "vertical")
                        put("gap", "md")
                        put("align", "stretch")
                        put("justify", "start")
                        put("wrap", false)
                        put("children", buildJsonArray { add(JsonPrimitive("img1")) })
                    })
                    add(buildJsonObject {
                        put("id", "img1")
                        put("component", "LPImage_Default")
                        put("alt", "Chart")
                        putJsonObject("source") { put("path", "/answer/images/img1") }
                    })
                })
                putJsonObject("dataModel") {
                    putJsonObject("answer") { putJsonObject("images") {} }
                    putJsonObject("runtimeState") { put("answerState", "streaming") }
                }
            }
        }
        assertEquals(Applied(0), stream.snapshot(artifact(listOf(initialCreate), 0)))
        assertEquals(Applied(1), stream.update(update(0, 1, dataModel("/answer/images/img1", "https://cdn.example.com/chart.png"))))
        val imageNode = stream.shown!!.surface.root.children.single()
        assertEquals(JsonPrimitive("https://cdn.example.com/chart.png"), imageNode.props["source"])
    }

    private fun streamedTo(revision: Int) = LittlePressSurfaceStream().also { stream ->
        stream.snapshot(artifact(listOf(create), 0))
        (0 until revision).forEach { stream.update(update(it.toLong(), it + 1L, steps[it])) }
        assertEquals(revision.toLong(), stream.revision)
    }

    private fun dataModel(path: String, value: String) = buildJsonObject {
        put("version", "v1.0")
        putJsonObject("updateDataModel") { put("surfaceId", surfaceId); put("path", path); put("value", value) }
    }

    private fun retarget(message: JsonElement, surface: String): JsonElement {
        val operation = message.jsonObject.keys.single { it != "version" }
        val payload = message.jsonObject.getValue(operation).jsonObject
        return JsonObject(message.jsonObject + (operation to JsonObject(payload + ("surfaceId" to Json.parseToJsonElement("\"$surface\"")))))
    }

    private fun update(base: Long, revision: Long, vararg messages: JsonElement, surface: String = surfaceId) = buildJsonObject {
        put("contract_version", "1.0")
        put("surface_id", surface)
        put("base_revision", base)
        put("revision", revision)
        put("messages", JsonArray(messages.toList()))
    }.toString()

    private fun artifact(messages: List<JsonElement>, revision: Long): String {
        val created = messages.first().jsonObject.getValue("createSurface").jsonObject
        return buildJsonObject {
            put("surface_id", created.getValue("surfaceId"))
            put("revision", revision)
            putJsonObject("catalog") { put("id", created.getValue("catalogId")) }
            putJsonObject("protocol") {
                put("version", "v1.0")
                put("schema", "agent_to_renderer")
                put("schema_commit", "05437cb7283a5f6e09eec4c4cd627d3f88072e48")
                put("media_type", "application/a2ui+json")
            }
            put("messages", JsonArray(messages))
        }.toString()
    }
}
