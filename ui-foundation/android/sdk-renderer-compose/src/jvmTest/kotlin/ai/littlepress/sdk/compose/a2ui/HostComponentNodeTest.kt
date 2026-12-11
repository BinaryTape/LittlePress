package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.WidgetSurfaceDecoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** A Widget carrying a declared Host component node (`host-component.json`, shared with Web and SwiftUI). */
class HostComponentNodeTest {
    private val fixture: JsonObject =
        Json.parseToJsonElement(requireNotNull(javaClass.getResource("/host-component.json")).readText()).jsonObject

    private fun flatten(node: StaticNode): List<StaticNode> = listOf(node) + node.children.flatMap(::flatten)

    @Test
    fun aHostNodeDecodesBesideTheRestOfTheSurface() {
        val state = WidgetSurfaceDecoder.decode(fixture.getValue("artifact").toString())
        val nodes = flatten(state.surface.root)
        val name = fixture.getValue("host_component").jsonPrimitive.content
        val host = nodes.single { it.component == name }

        assertEquals(fixture.getValue("host_node_id").jsonPrimitive.content, host.id)
        assertTrue(nodes.size >= 3, "the title beside the Host node is kept: ${nodes.map { it.component }}")
        // An extension registered for the name reads the props and the action context resolved.
        assertEquals(fixture.getValue("resolved_props"), host.props.getValue("props"))
        assertEquals(
            fixture.getValue("fallback_text").jsonPrimitive.content,
            host.props.getValue("fallback").jsonObject.getValue("text").jsonPrimitive.content,
        )
        val event = host.props.getValue("actions").jsonObject.getValue("group_buy.join").jsonObject
            .getValue("event").jsonObject
        assertEquals("SKU-1", event.getValue("context").jsonObject.getValue("sku_id").jsonPrimitive.content)
    }

    private fun node(component: String, fallback: JsonObject?): StaticNode = StaticNode(
        id = "n",
        component = component,
        props = if (fallback == null) JsonObject(emptyMap()) else JsonObject(mapOf("fallback" to fallback)),
        children = emptyList(),
    )

    private fun strategy(value: String) = JsonObject(mapOf("strategy" to JsonPrimitive(value), "text" to JsonPrimitive("Open the app.")))

    @Test
    fun aHostNodeWithoutARendererDrawsWhatWebDraws() {
        val state = WidgetSurfaceDecoder.decode(fixture.getValue("artifact").toString())
        val host = flatten(state.surface.root).single { it.component.startsWith("host:") }

        assertEquals(UnregisteredDraw.FallbackText, unregisteredDraw(host))
        assertEquals(UnregisteredDraw.Hidden, unregisteredDraw(node("host:acme.card", strategy("hide"))))
        // Web's withFallback(..., null) draws nothing for render_degraded on a Host node.
        assertEquals(UnregisteredDraw.Hidden, unregisteredDraw(node("host:acme.card", strategy("render_degraded"))))
        // Only host: nodes honour a fallback; without one, the unsupported line, as on Web.
        assertEquals(UnregisteredDraw.Unsupported, unregisteredDraw(node("acme.card", strategy("replace_with_text"))))
        assertEquals(UnregisteredDraw.Unsupported, unregisteredDraw(node("host:acme.card", null)))
    }
}
