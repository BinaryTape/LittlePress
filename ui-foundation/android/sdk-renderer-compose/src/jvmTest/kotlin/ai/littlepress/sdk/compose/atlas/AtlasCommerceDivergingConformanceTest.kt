package ai.littlepress.sdk.compose.atlas

import ai.littlepress.sdk.compose.a2ui.StaticRenderContext
import ai.littlepress.sdk.export.WidgetActionKind
import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.StaticSurfaceDecoder
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

class AtlasCommerceDivergingConformanceTest {
    private val fixture: JsonObject by lazy {
        val text = checkNotNull(javaClass.getResourceAsStream("/atlas-commerce-diverging.json")) {
            "Synced fixture atlas-commerce-diverging.json is missing"
        }.bufferedReader().readText()
        Json.parseToJsonElement(text).jsonObject
    }

    private fun findNode(root: StaticNode, sourceId: String): StaticNode? {
        if (root.sourceId == sourceId) return root
        return root.children.firstNotNullOfOrNull { findNode(it, sourceId) }
    }

    @Test
    fun sharedFixtureDecodesAllSixComponentsAndStructuredActions() {
        val surfaceJson = fixture["surface"]!!.toString()
        val staticSurface = StaticSurfaceDecoder.decode(surfaceJson)
        val interactiveSurface = StaticSurfaceDecoder.prepare(
            StaticSurfaceDecoder.decodeState(surfaceJson),
            preserveInteractions = true,
        )

        val expectedComponents = fixture["components"]!!.jsonArray.map { it.jsonPrimitive.content }.toSet()
        assertEquals(1, expectedComponents.size)
        expectedComponents.forEach { name ->
            assertTrue(name in atlasStaticRenderers, "$name must be registered in atlasStaticRenderers")
        }

        val divergingNode = assertNotNull(findNode(interactiveSurface.root, "diverging_sentiment"))
        val model = assertNotNull(readDivergingBarModel(divergingNode.props))
        assertEquals("Slower", model.leftPole)
        assertEquals("Faster", model.rightPole)
        assertEquals(74.0, model.maximum)
        assertEquals(4, model.rows.size)
        assertEquals("Rail", model.rows[0].label)
        assertEquals(18.0, model.rows[0].left)
        assertEquals(74.0, model.rows[0].right)
        assertEquals(1.0f, model.rows[0].rightFraction)

        val previewContext = StaticRenderContext(surfaceId = "atlas-commerce-diverging", interactive = false)
        val interactiveContext = StaticRenderContext(surfaceId = "atlas-commerce-diverging", interactive = true)

        for (entry in fixture["expectedActions"]!!.jsonArray) {
            val expected = entry.jsonObject
            val componentId = expected["componentId"]!!.jsonPrimitive.content
            val actionKey = expected["actionKey"]!!.jsonPrimitive.content

            // Static preview keeps actions empty but remembers declaredActions so buttons draw read-only.
            val previewNode = assertNotNull(findNode(staticSurface.root, componentId))
            assertTrue(previewNode.actions.isEmpty())
            assertTrue(actionKey in previewNode.declaredActions, "$componentId should declare $actionKey")
            assertEquals(actionKey, previewContext.resolveActionKey(previewNode, actionKey))

            // Interactive mode resolves the exact structured WidgetAction.
            val node = assertNotNull(findNode(interactiveSurface.root, componentId))
            assertEquals(actionKey, interactiveContext.resolveActionKey(node, actionKey))
            val action = assertNotNull(interactiveContext.action(node, actionKey))
            assertEquals(expected["name"]!!.jsonPrimitive.content, action.name)
            assertEquals(WidgetActionKind.Event, action.kind)
            assertEquals(expected["payload"]!!.jsonObject, action.payload)
            assertEquals(expected["metadata"]!!.jsonObject, action.metadata)
        }
    }

    @Test
    fun emptyDivergingModelReturnsNull() {
        assertNull(readDivergingBarModel(JsonObject(emptyMap())))
    }
}
