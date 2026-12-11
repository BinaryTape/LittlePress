package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.WidgetSurfaceDecoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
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
}
