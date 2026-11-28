package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.StaticNode
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertEquals

class SurfaceEntranceTest {
    @Test
    fun onlyTopLevelGroupsEnterAndLongReportsHaveBoundedDelay() {
        fun node(id: String, type: String = "lp.stack", children: List<StaticNode> = emptyList(), axis: String = "vertical") =
            StaticNode(id, type, buildJsonObject { put("axis", axis) }, children)
        val sections = (0..6).map { node("section$it", children = listOf(node("heading$it", "lp.text"))) }
        val expected = sections.mapIndexed { index, section -> section.id to (160 + minOf(index, 4) * 80) }.toMap()
        assertEquals(expected, surfaceEntranceDelays(node("root", "LPStack_Default", sections)))
        assertEquals(expected, surfaceEntranceDelays(node("root", "lp.grid", sections)))
        val wrapped = node("wrapper", children = listOf(node("root", children = sections)))
        assertEquals(expected, surfaceEntranceDelays(wrapped))
        assertEquals(mapOf("row" to 160), surfaceEntranceDelays(node("wrapper", children = listOf(node("row", children = sections, axis = "horizontal")))))
        assertEquals(mapOf("root" to 160), surfaceEntranceDelays(node("root", children = sections, axis = "horizontal")))
        assertEquals(mapOf("root" to 160), surfaceEntranceDelays(node("root", "lp.card", sections)))
        assertEquals(emptyMap(), surfaceEntranceDelays(node("root")))
    }
}
