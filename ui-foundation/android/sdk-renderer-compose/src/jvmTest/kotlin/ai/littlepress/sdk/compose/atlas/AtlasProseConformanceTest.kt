package ai.littlepress.sdk.compose.atlas

import ai.littlepress.sdk.compose.a2ui.StaticRenderContext
import ai.littlepress.sdk.export.WidgetAction
import ai.littlepress.sdk.export.WidgetActionKind
import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.StaticSurfaceDecoder
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

class AtlasProseConformanceTest {
    private val fixture: JsonObject by lazy {
        val text = checkNotNull(javaClass.getResourceAsStream("/atlas-prose.json")) {
            "Synced fixture atlas-prose.json is missing"
        }.bufferedReader().readText()
        Json.parseToJsonElement(text).jsonObject
    }

    private fun findNode(root: StaticNode, sourceId: String): StaticNode? {
        if (root.sourceId == sourceId) return root
        return root.children.firstNotNullOfOrNull { findNode(it, sourceId) }
    }

    @Test
    fun sharedFixtureDecodesAllSevenProseComponentsAndEmitsExactActions() {
        val surfaceJson = fixture["surface"]!!.toString()
        val staticSurface = StaticSurfaceDecoder.decode(surfaceJson)
        val interactiveSurface = StaticSurfaceDecoder.prepare(
            StaticSurfaceDecoder.decodeState(surfaceJson),
            preserveInteractions = true,
        )

        val expectedComponents = fixture["components"]!!.jsonArray.map { it.jsonPrimitive.content }.toSet()
        assertEquals(6, expectedComponents.size)
        expectedComponents.forEach { name ->
            assertTrue(name in atlasStaticRenderers, "$name must be registered in atlasStaticRenderers")
        }

        val proseNode = assertNotNull(findNode(interactiveSurface.root, "prose_dispatch"))
        assertEquals(2, readBodyProseBlocks(proseNode.props).size)

        val previewContext = StaticRenderContext(surfaceId = "atlas-prose", interactive = false)
        val emitted = mutableListOf<WidgetAction>()
        val interactiveContext = StaticRenderContext(
            surfaceId = "atlas-prose",
            interactive = true,
            onAction = { emitted += it },
        )

        for (entry in fixture["expectedActions"]!!.jsonArray) {
            val expected = entry.jsonObject
            val componentId = expected["componentId"]!!.jsonPrimitive.content
            val actionKey = expected["actionKey"]!!.jsonPrimitive.content
            val indexEl = expected["index"]

            val previewNode = assertNotNull(findNode(staticSurface.root, componentId))
            assertTrue(previewNode.actions.isEmpty())
            assertTrue(actionKey in previewNode.declaredActions, "$componentId should declare $actionKey")
            assertEquals(actionKey, previewContext.resolveActionKey(previewNode, actionKey))

            val node = assertNotNull(findNode(interactiveSurface.root, componentId))
            val actionNode = if (indexEl != null && indexEl !is JsonNull) {
                indexedActionNode(node, actionKey, indexEl.jsonPrimitive.int)
            } else {
                node
            }
            val before = emitted.size
            interactiveContext.dispatchAction(actionNode, actionKey)
            assertEquals(before + 1, emitted.size)
            val action = emitted.last()
            assertEquals(expected["name"]!!.jsonPrimitive.content, action.name)
            assertEquals(WidgetActionKind.Event, action.kind)
            assertEquals(expected["payload"]!!.jsonObject, action.payload)
            assertEquals(expected["metadata"]!!.jsonObject, action.metadata)
        }
    }

    @Test
    fun dropcapGuardAndProseFallbacksMatchWeb() {
        assertTrue(isDropcapWorthy("Before sunrise"))
        assertTrue(isDropcapWorthy("黎明前的渡轮"))
        assertTrue(isDropcapWorthy("𠮷野家"))
        assertFalse(isDropcapWorthy("2026年渡轮"))
        assertFalse(isDropcapWorthy("“Quote”"))
        assertFalse(isDropcapWorthy("😀笑"))
        assertFalse(isDropcapWorthy(""))
        assertEquals("B" to "efore", splitDropcap("Before"))
        assertEquals("黎" to "明", splitDropcap("黎明"))
        assertEquals("𠮷" to "野家", splitDropcap("𠮷野家"))
        assertEquals(listOf("Fallback body"), readBodyProseBlocks(Json.parseToJsonElement("""{"body":"Fallback body"}""").jsonObject))
        assertTrue(readBodyProseBlocks(JsonObject(emptyMap())).isEmpty())
    }
}
