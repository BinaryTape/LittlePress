package ai.littlepress.sdk.compose.atlas

import ai.littlepress.sdk.compose.a2ui.StaticRenderContext
import ai.littlepress.sdk.export.WidgetAction
import ai.littlepress.sdk.export.WidgetActionKind
import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.StaticSurfaceDecoder
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

class AtlasActionsConformanceTest {
    private val fixture: JsonObject by lazy {
        val text = checkNotNull(javaClass.getResourceAsStream("/atlas-actions.json")) {
            "Synced fixture atlas-actions.json is missing"
        }.bufferedReader().readText()
        Json.parseToJsonElement(text).jsonObject
    }

    private fun findNode(root: StaticNode, sourceId: String): StaticNode? {
        if (root.sourceId == sourceId) return root
        return root.children.firstNotNullOfOrNull { findNode(it, sourceId) }
    }

    @Test
    fun sharedFixtureDecodesAllCtaComponentsAndEmitsExactStructuredActions() {
        val surfaceJson = fixture["surface"]!!.toString()
        val staticSurface = StaticSurfaceDecoder.decode(surfaceJson)
        val interactiveSurface = StaticSurfaceDecoder.prepare(
            StaticSurfaceDecoder.decodeState(surfaceJson),
            preserveInteractions = true,
        )

        val expectedComponents = fixture["components"]!!.jsonArray.map { it.jsonPrimitive.content }.toSet()
        assertEquals(2, expectedComponents.size)
        expectedComponents.forEach { name ->
            assertTrue(name in atlasStaticRenderers, "$name must be registered in atlasStaticRenderers")
        }

        val previewContext = StaticRenderContext(surfaceId = "atlas-actions", interactive = false)
        val emitted = mutableListOf<WidgetAction>()
        val interactiveContext = StaticRenderContext(
            surfaceId = "atlas-actions",
            interactive = true,
            onAction = { emitted += it },
        )

        val storyEndNode = assertNotNull(findNode(interactiveSurface.root, "story_end"))
        assertNotEquals(
            interactiveContext.actionIdentity(storyEndNode, "shareAction"),
            interactiveContext.actionIdentity(storyEndNode, "replayAction"),
        )

        for (entry in fixture["expectedActions"]!!.jsonArray) {
            val expected = entry.jsonObject
            val componentId = expected["componentId"]!!.jsonPrimitive.content
            val actionKey = expected["actionKey"]!!.jsonPrimitive.content
            val extra = expected["extraPayload"]!!.jsonObject

            val previewNode = assertNotNull(findNode(staticSurface.root, componentId))
            assertTrue(previewNode.actions.isEmpty())
            assertTrue(actionKey in previewNode.declaredActions, "$componentId should declare $actionKey")
            assertEquals(actionKey, previewContext.resolveActionKey(previewNode, actionKey))

            val node = assertNotNull(findNode(interactiveSurface.root, componentId))
            assertEquals(actionKey, interactiveContext.resolveActionKey(node, actionKey))
            val before = emitted.size
            interactiveContext.dispatchAction(node, actionKey, extra, qualifier = expected["trigger"]!!.jsonPrimitive.content)
            assertEquals(before + 1, emitted.size)
            val action = emitted.last()
            assertEquals(expected["name"]!!.jsonPrimitive.content, action.name)
            assertEquals(WidgetActionKind.Event, action.kind)
            assertEquals(expected["payload"]!!.jsonObject, action.payload)
            assertEquals(expected["metadata"]!!.jsonObject, action.metadata)
        }
    }
}
