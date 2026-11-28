package ai.littlepress.sdk.compose.atlas

import ai.littlepress.sdk.compose.a2ui.StaticRenderContext
import ai.littlepress.sdk.export.WidgetAction
import ai.littlepress.sdk.export.WidgetActionKind
import ai.littlepress.sdk.runtime.StaticSurfaceDecoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class MediaComponentsTest {
    private val fixture = Json.parseToJsonElement(
        checkNotNull(javaClass.getResourceAsStream("/atlas-media.json")).bufferedReader().use { it.readText() }
    ).jsonObject

    @Test
    fun fixtureUsesNativeMediaRenderersAndPreservesFigureText() {
        val nodes = StaticSurfaceDecoder.decode(fixture.getValue("surface").toString()).root.children
        val names = fixture.getValue("components").jsonArray.map { it.jsonPrimitive.content }
        assertEquals(names, nodes.map { it.component })
        assertTrue(names.all { it in atlasStaticRenderers })
        assertTrue(nodes.all { it.actions.isEmpty() })
        val feature = featureFigure(nodes.first { it.id == "feature" }.props)
        assertEquals("A quiet table before opening time.", feature.caption)
        assertEquals("Photo by Maya Chen", feature.credit)
        assertEquals("Open windows frame a table and the street beyond", feature.media?.alt)
        val gallery = galleryFigures(nodes.first { it.id == "gallery" }.props)
        assertEquals(fixture.getValue("galleryCaptions").jsonArray.map { it.jsonPrimitive.content }, gallery.map { it.caption })
    }

    @Test
    fun heroActionsKeepHostContextAndDecodeLegacyStartAction() {
        val surface = fixture.getValue("surface").toString().replace("\"primaryAction\"", "\"startAction\"")
        val state = StaticSurfaceDecoder.decodeState(surface)
        val nodes = StaticSurfaceDecoder.prepare(state, preserveInteractions = true).root.children.associateBy { it.id }
        val received = mutableListOf<WidgetAction>()
        val context = StaticRenderContext(surfaceId = state.surfaceId, onAction = { received.add(it) }, interactive = true)
        for (entry in fixture.getValue("expectedActions").jsonArray) {
            val expected = entry.jsonObject
            val id = expected.getValue("componentId").jsonPrimitive.content
            val key = expected.getValue("actionKey").jsonPrimitive.content
            context.dispatchAction(nodes.getValue(id), if (key == "primaryAction") "startAction" else key)
            val action = received.removeAt(0)
            assertEquals(WidgetActionKind.Event, action.kind)
            assertEquals(id, action.componentId)
            assertEquals(expected.getValue("name").jsonPrimitive.content, action.name)
            assertEquals(expected["payload"], action.payload)
            assertEquals(expected["metadata"], action.metadata)
        }
    }
}
