package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.export.*
import ai.littlepress.sdk.export.a2ui.A2uiPointer
import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.StaticSurfaceDecoder
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import kotlin.test.*
import java.util.concurrent.CompletableFuture

/** R5: a failed action inside a composed row stays with its item when the data model reorders the rows. */
class ComposedRowActionStateTest {
    private val source = """
        {"surface_id":"rows","catalog":{"id":"base"},
         "protocol":{"version":"v1.0","schema":"agent_to_renderer","schema_commit":"05437cb7283a5f6e09eec4c4cd627d3f88072e48","media_type":"application/a2ui+json"},
         "messages":[{"version":"v1.0","createSurface":{"surfaceId":"rows","catalogId":"base","components":[
           {"id":"root","component":"LPStack_Default","axis":"vertical","children":{"componentId":"row","path":"/data/hotels"}},
           {"id":"row","component":"LPStack_Default","axis":"horizontal","children":["name","book"]},
           {"id":"name","component":"LPText_Default","text":{"path":"name"}},
           {"id":"book","component":"LPButton_Default","label":"Book",
            "action":{"event":{"name":"hotel.book","context":{"hotelId":{"path":"id"},"_littlepress":{"handler":"host"}}}}}
         ],"dataModel":{"data":{"hotels":[{"id":"h1","name":"Aurora"},{"id":"h2","name":"Birch"},{"id":"h3","name":"Cedar"}]}}}}]}
    """.trimIndent()

    private fun buttons(root: StaticNode) = root.children.map { it.children.last() }

    @Test fun aFailedStateStaysOnTheRowOfTheSameItemAfterAReorder() = runBlocking {
        val state = StaticSurfaceDecoder.decodeState(source)
        val surface = StaticSurfaceDecoder.prepare(state, preserveInteractions = true)
        val context = StaticRenderContext(surfaceId = "rows", interactive = true)
        val session = WidgetActionSession(this) {
            object : WidgetActionHandler {
                override fun canHandle(action: WidgetAction) = true
                override fun execute(invocation: WidgetActionInvocation) =
                    CompletableFuture.completedFuture<ActionOutcome>(ActionOutcome.Failed("sold_out", "Birch is sold out.", false))
            }
        }
        context.actionSession = session
        context.actionRoot = surface.root
        val birch = buttons(surface.root)[1]
        context.dispatchAction(birch)
        yield()
        assertTrue(context.actionBlocked(birch))
        assertEquals(listOf(false, true, false), buttons(surface.root).map(context::actionBlocked))

        // Birch moves from the second row to the first.
        val hotels = A2uiPointer.read(state.dataModel, "/data/hotels") as JsonArray
        val next = StaticSurfaceDecoder.prepare(
            StaticSurfaceDecoder.updateData(state, "/data/hotels", JsonArray(listOf(hotels[1], hotels[2], hotels[0]))),
            preserveInteractions = true,
        )
        context.actionRoot = next.root
        assertEquals(listOf("Birch", "Cedar", "Aurora"), next.root.children.map { it.children.first().props["text"]!!.jsonPrimitive.content })
        assertEquals(listOf(true, false, false), buttons(next.root).map(context::actionBlocked))
        // The feedback is drawn under the node whose id the record names: still Birch's button.
        val record = session.records.values.single()
        assertEquals(buttons(next.root)[0].id, record.feedbackScope)
        assertEquals("sold_out", (record.outcome as ActionOutcome.Failed).code)
    }

    /** R7: a tappable row's pending state is keyed by what it sends, so it stays with the item. */
    @Test fun aRunningRowTapStaysWithItsItemAfterAReorder() = runBlocking<Unit> {
        val state = StaticSurfaceDecoder.decodeState(source.replace(
            """"children":["name","book"]}""",
            """"children":["name"],"tapAction":{"event":{"name":"hotel.open","context":{"hotelId":{"path":"id"},"_littlepress":{"handler":"host"}}}}}""",
        ))
        val surface = StaticSurfaceDecoder.prepare(state, preserveInteractions = true)
        val context = StaticRenderContext(surfaceId = "rows", interactive = true)
        val received = mutableListOf<WidgetAction>()
        val pending = CompletableFuture<ActionOutcome>()
        context.actionSession = WidgetActionSession(this) {
            object : WidgetActionHandler {
                override fun canHandle(action: WidgetAction) = true
                override fun execute(invocation: WidgetActionInvocation) =
                    pending.also { received += invocation.action }
            }
        }
        context.actionRoot = surface.root
        val rows = surface.root.children
        assertTrue(rows.all { context.tappableRow(it) })
        context.dispatchAction(rows[1])
        yield()
        assertEquals(buildJsonObject { put("hotelId", "h2") }, received.single().payload)
        assertEquals("row", received.single().componentId)
        assertEquals(listOf(false, true, false), rows.map(context::actionRunning))

        val hotels = A2uiPointer.read(state.dataModel, "/data/hotels") as JsonArray
        val next = StaticSurfaceDecoder.prepare(
            StaticSurfaceDecoder.updateData(state, "/data/hotels", JsonArray(listOf(hotels[1], hotels[2], hotels[0]))),
            preserveInteractions = true,
        )
        // Birch is now first, and it is the row that is still running.
        assertEquals(listOf(true, false, false), next.root.children.map(context::actionRunning))
        pending.complete(ActionOutcome.Succeeded("Opened."))
    }
}
