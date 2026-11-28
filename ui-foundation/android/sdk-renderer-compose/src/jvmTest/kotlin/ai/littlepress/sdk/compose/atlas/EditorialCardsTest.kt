package ai.littlepress.sdk.compose.atlas

import ai.littlepress.sdk.compose.a2ui.StaticRenderContext
import ai.littlepress.sdk.export.WidgetAction
import ai.littlepress.sdk.export.WidgetActionKind
import ai.littlepress.sdk.export.a2ui.A2uiPointer
import ai.littlepress.sdk.runtime.StaticSurfaceDecoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class EditorialCardsTest {
    private val fixture = Json.parseToJsonElement(
        checkNotNull(javaClass.getResourceAsStream("/atlas-editorial.json")).bufferedReader().use { it.readText() }
    ).jsonObject
    private val state = StaticSurfaceDecoder.decodeState(fixture.getValue("surface").toString())

    @Test
    fun sharedEditorialSampleUsesBuiltInNodesAndPreservesReadOnlyPreview() {
        val preview = StaticSurfaceDecoder.prepare(state)
        val nodes = preview.root.children
        val names = fixture.getValue("components").jsonArray.map { it.jsonPrimitive.content }
        assertEquals(names, nodes.map { it.component })
        assertTrue(names.all { it in atlasStaticRenderers })
        assertTrue(nodes.all { it.actions.isEmpty() })
        assertEquals(setOf("itemAction"), nodes.first { it.id == "chapters" }.declaredActions)
    }

    @Test
    fun actionsKeepHostContextWithRendererOwnedChapterFields() {
        val interactive = StaticSurfaceDecoder.prepare(state, preserveInteractions = true)
        val nodes = interactive.root.children.associateBy { it.id }
        val received = mutableListOf<WidgetAction>()
        val context = StaticRenderContext(surfaceId = state.surfaceId, onAction = { received.add(it) }, interactive = true)
        for (entry in fixture.getValue("expectedActions").jsonArray) {
            val expected = entry.jsonObject
            val componentId = expected.getValue("componentId").jsonPrimitive.content
            val node = nodes.getValue(componentId)
            val row = expected["row"]?.jsonPrimitive?.int
            val actionNode = if (row == null) node else chapterActionNode(node, row, timelineChapters(node.props)[row])
            context.dispatchAction(actionNode, expected.getValue("actionKey").jsonPrimitive.content)
            val action = received.removeAt(0)
            assertEquals(WidgetActionKind.Event, action.kind)
            assertEquals(expected.getValue("name").jsonPrimitive.content, action.name)
            assertEquals(componentId, action.componentId)
            assertEquals(expected["payload"], action.payload)
            assertEquals(expected["metadata"], action.metadata)
        }
    }

    @Test
    fun playbackProgressFollowsTheLatestDataModel() {
        fun chapters() = StaticSurfaceDecoder.prepare(state).root.children.first { it.id == "chapters" }
        val first = timelineChapters(chapters().props)
        assertEquals(fixture.getValue("expectedTimestamps").jsonArray.map { it.jsonPrimitive.content }, first.map { it.time })
        assertEquals(fixture.getValue("expectedProgress").jsonArray.map { it.jsonPrimitive.boolean }, first.map { it.played })
        val nextModel = A2uiPointer.write(state.dataModel, "/data/player/positionMs", JsonPrimitive(63_000))
        val next = StaticSurfaceDecoder.prepare(state.copy(dataModel = nextModel))
        val updated = next.root.children.first { it.id == "chapters" }
        assertEquals(listOf(true, true, false), timelineChapters(updated.props).map { it.played })
    }
}
