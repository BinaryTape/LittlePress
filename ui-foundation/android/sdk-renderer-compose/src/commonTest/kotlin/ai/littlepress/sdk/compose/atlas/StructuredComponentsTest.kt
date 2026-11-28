package ai.littlepress.sdk.compose.atlas

import kotlin.test.*
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Text and state rules the structured components share with Web and SwiftUI. */
class StructuredComponentsTest {
    @Test fun aStepWrittenAsUpcomingIsDrawnAsPending() {
        // The component description said `upcoming` until 2026-09-23 while every renderer read
        // `pending`, so stored hand-written surfaces may carry either word.
        assertEquals("pending", stepFlowState("upcoming"))
        listOf("done", "current", "pending", "error").forEach { assertEquals(it, stepFlowState(it)) }
        assertEquals("skipped", stepFlowState("skipped"))
        assertNull(stepFlowState(null))
        val renamed = StepFields(buildJsonObject { put("stateField", "phase") })
        assertEquals("pending", renamed.state(buildJsonObject { put("phase", "upcoming") }))
    }
}
