package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.StaticNode
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** Which stacks are button rows, and where they stack. Web (`composed-rows.test.mjs`) and SwiftUI test the same cases. */
class StaticButtonRowsTest {
    private fun node(component: String, visible: Boolean? = null) =
        StaticNode(component, component, buildJsonObject { visible?.let { put("visible", it) } }, emptyList())
    private fun row(vararg children: StaticNode, axis: String = "horizontal", composed: Boolean = false) =
        StaticNode("row", "LPStack_Default", buildJsonObject { put("axis", axis) }, children.toList(), composedRow = composed)
    private val button = node("LPButton_Default")

    @Test
    fun aHorizontalStackOfButtonsAloneIsAButtonRow() {
        assertTrue(StaticButtonRows.isButtonRow(row(button, node("LPDownload_Default"))))
        assertTrue(StaticButtonRows.isButtonRow(row(button)))
        assertTrue(StaticButtonRows.isButtonRow(row(node("LPText_Default", visible = false), button)))
        assertFalse(StaticButtonRows.isButtonRow(row(node("LPText_Default"), button)))
        assertFalse(StaticButtonRows.isButtonRow(row()))
        assertFalse(StaticButtonRows.isButtonRow(row(button, axis = "vertical")))
        assertFalse(StaticButtonRows.isButtonRow(row(button, composed = true)))
    }

    @Test
    fun onlyAWidgetWithContentUpTo340WideIsNarrow() {
        val widget = buildJsonObject { put("surfaceType", "chat_widget") }
        assertTrue(StaticButtonRows.isNarrow(340.dp, widget))
        assertFalse(StaticButtonRows.isNarrow(341.dp, widget))
        assertFalse(StaticButtonRows.isNarrow(300.dp, JsonObject(emptyMap())))
        // A card 390 wide, 24 of padding a side: Web's border leaves 340 of its 342.
        val card = JsonObject(widget + ("frame" to JsonPrimitive("card")))
        assertTrue(StaticButtonRows.isNarrow(342.dp, card))
        assertFalse(StaticButtonRows.isNarrow(343.dp, card))
    }
}
