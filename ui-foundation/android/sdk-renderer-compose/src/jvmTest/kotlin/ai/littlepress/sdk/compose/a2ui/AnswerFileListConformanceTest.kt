package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.export.ActionOutcome
import ai.littlepress.sdk.export.WidgetAction
import ai.littlepress.sdk.export.WidgetActionHandler
import ai.littlepress.sdk.export.WidgetActionInvocation
import ai.littlepress.sdk.runtime.WidgetSurfaceDecoder
import ai.littlepress.sdk.runtime.string
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class AnswerFileListConformanceTest {
    private val fixture = Json.parseToJsonElement(
        checkNotNull(javaClass.classLoader.getResourceAsStream("file-list.json")) {
            "Missing synced Foundation fixture file-list.json"
        }.bufferedReader().use { it.readText() },
    ).jsonObject

    private fun decodeBundle(messagesKey: String) = WidgetSurfaceDecoder.decode(
        buildJsonObject {
            val msgs = fixture.getValue(messagesKey).jsonArray
            val surfaceId = msgs[0].jsonObject.getValue("createSurface").jsonObject.getValue("surfaceId").jsonPrimitive.content
            val answerState = msgs[1].jsonObject.getValue("updateDataModel").jsonObject.getValue("value").jsonPrimitive.content
            val files = msgs[2].jsonObject.getValue("updateDataModel").jsonObject.getValue("value").jsonArray
            val components = msgs[3].jsonObject.getValue("updateComponents").jsonObject.getValue("components").jsonArray
            put("surface_id", surfaceId)
            put("catalog", buildJsonObject { put("id", "https://littlepress.dev/catalogs/base/v1") })
            put(
                "protocol",
                buildJsonObject {
                    put("version", "v1.0")
                    put("schema", "agent_to_renderer")
                    put("schema_commit", "05437cb7283a5f6e09eec4c4cd627d3f88072e48")
                    put("media_type", "application/a2ui+json")
                },
            )
            put(
                "messages",
                JsonArray(
                    listOf(
                        buildJsonObject {
                            put("version", "v1.0")
                            put(
                                "createSurface",
                                buildJsonObject {
                                    put("surfaceId", surfaceId)
                                    put("catalogId", "https://littlepress.dev/catalogs/base/v1")
                                    put("components", components)
                                    put(
                                        "dataModel",
                                        buildJsonObject {
                                            put("runtimeState", buildJsonObject { put("answerState", answerState) })
                                            put("data", buildJsonObject { put("files", files) })
                                        },
                                    )
                                },
                            )
                        },
                    ),
                ),
            )
        }.toString(),
    )

    @Test
    fun fileListRowsRouteOpenUrlAndGateOpenFileOnHostCapability() {
        val decoded = decodeBundle("messages")
        val stack = decoded.surface.root.children.last()
        assertEquals(8, stack.children.size)

        val urlRow = stack.children[0]
        val fileRow = stack.children[1]
        assertEquals("file-text", urlRow.props.string("leadingIcon"))
        assertEquals("file-code", fileRow.props.string("leadingIcon"))
        assertEquals("openUrl", urlRow.actions.getValue("tapAction").name)
        assertEquals("openFile", fileRow.actions.getValue("tapAction").name)
        assertEquals("f-compiler", fileRow.actions.getValue("tapAction").payload.string("id"))

        val scope = CoroutineScope(Dispatchers.Unconfined)
        // Without a Host handler: openUrl stays available, openFile is not actionable.
        val noHostCtx = StaticRenderContext(surfaceId = decoded.surfaceId, interactive = true).also {
            it.actionSession = WidgetActionSession(scope) { null }
        }
        assertTrue(noHostCtx.actionAvailable(urlRow))
        assertFalse(noHostCtx.actionAvailable(fileRow))

        // With a Host handler declining openFile: openFile stays non-actionable.
        val declineHandler = object : WidgetActionHandler {
            override fun canHandle(action: WidgetAction): Boolean = action.name != "openFile"
            override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> =
                CompletableFuture.completedFuture(ActionOutcome.Succeeded("ok"))
        }
        val declineCtx = StaticRenderContext(surfaceId = decoded.surfaceId, interactive = true).also {
            it.actionSession = WidgetActionSession(scope) { declineHandler }
        }
        assertFalse(declineCtx.actionAvailable(fileRow))

        // With a Host handler accepting openFile: openFile becomes actionable and dispatches.
        val dispatched = mutableListOf<WidgetAction>()
        val acceptHandler = object : WidgetActionHandler {
            override fun canHandle(action: WidgetAction): Boolean = action.name == "openFile" || action.name == "openUrl"
            override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> {
                dispatched.add(invocation.action)
                return CompletableFuture.completedFuture(ActionOutcome.Succeeded("ok"))
            }
        }
        val acceptCtx = StaticRenderContext(surfaceId = decoded.surfaceId, interactive = true).also {
            it.actionSession = WidgetActionSession(scope) { acceptHandler }
        }
        assertTrue(acceptCtx.actionAvailable(urlRow))
        assertTrue(acceptCtx.actionAvailable(fileRow))
        acceptCtx.dispatchAction(urlRow)
        acceptCtx.dispatchAction(fileRow)
        assertEquals(listOf("openUrl", "openFile"), dispatched.map { it.name })

        // While streaming, dispatchAction is inert.
        dispatched.clear()
        acceptCtx.answerStreaming = true
        acceptCtx.dispatchAction(urlRow)
        acceptCtx.dispatchAction(fileRow)
        assertTrue(dispatched.isEmpty())
    }
}
