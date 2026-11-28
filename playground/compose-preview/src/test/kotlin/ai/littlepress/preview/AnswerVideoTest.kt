package ai.littlepress.preview

import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import ai.littlepress.sdk.compose.a2ui.WidgetThemeMode
import ai.littlepress.sdk.export.ActionOutcome
import ai.littlepress.sdk.export.WidgetAction
import ai.littlepress.sdk.export.WidgetActionHandler
import ai.littlepress.sdk.export.WidgetActionInvocation
import androidx.compose.ui.ImageComposeScene
import androidx.compose.ui.input.pointer.PointerButton
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.unit.Density
import kotlinx.serialization.json.*
import org.jetbrains.skia.EncodedImageFormat
import java.awt.EventQueue
import java.io.File
import java.util.concurrent.CompletableFuture
import kotlin.test.*

@OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
class AnswerVideoTest {
    private val fixture = Json.parseToJsonElement(
        File("../../ui-foundation/surface/contracts/fixtures/renderer/answer-video.json").readText(),
    ).jsonObject.getValue("surface").jsonObject

    private fun surface(mode: String): String {
        val messages = fixture.getValue("messages").jsonArray
        val create = messages.single().jsonObject.getValue("createSurface").jsonObject
        val model = create.getValue("dataModel").jsonObject
        val override = when (mode) {
            "streaming" -> mapOf("runtimeState" to buildJsonObject { put("answerState", "streaming") })
            "invalid" -> mapOf("data" to buildJsonObject {
                put("clip", buildJsonObject {
                    put("id", "clip.room-tour")
                    put("title", "Room walkthrough")
                    put("url", "javascript:alert(1)")
                })
            })
            else -> emptyMap()
        }
        val updatedCreate = JsonObject(create + ("dataModel" to JsonObject(model + override)))
        val updatedMessage = JsonObject(messages.single().jsonObject + ("createSurface" to updatedCreate))
        return JsonObject(fixture + ("messages" to JsonArray(listOf(updatedMessage)))).toString()
    }

    @Test fun videoUsesTheAcceptingHostOrTheHttpsFallbackAndLocksWhileStreaming() {
        EventQueue.invokeAndWait {
            for (mode in listOf("play", "open", "streaming", "invalid")) {
                val calls = mutableListOf<WidgetAction>()
                val plays = mode == "play" || mode == "streaming"
                val host = object : WidgetActionHandler {
                    override fun canHandle(action: WidgetAction) = action.name == "openUrl" || (plays && action.name == "playVideo")
                    override fun execute(invocation: WidgetActionInvocation): CompletableFuture<ActionOutcome> {
                        calls += invocation.action
                        return CompletableFuture.completedFuture(ActionOutcome.Succeeded("Handled"))
                    }
                }
                val scene = ImageComposeScene(390, 420, Density(1f)) {
                    LittlePressWidgetSurface(surface(mode), themeMode = WidgetThemeMode.Light, actionHandler = host)
                }
                try {
                    var time = 0L
                    fun settle() = repeat(24) { time += 50_000_000L; scene.render(time).close() }
                    settle()
                    fun walk(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::walk)
                    val nodes = scene.semanticsOwners.flatMap { walk(it.rootSemanticsNode) }
                    assertTrue(nodes.any { it.config.getOrNull(SemanticsProperties.Text)?.any { text -> text.text == "Room walkthrough" } == true })
                    val buttons = nodes.filter { it.config.getOrNull(SemanticsProperties.Role) == Role.Button }
                    if (mode == "invalid") {
                        assertTrue(buttons.isEmpty())
                        continue
                    }
                    val button = buttons.single()
                    assertEquals(listOf(if (plays) "Play Room walkthrough" else "Open Room walkthrough"),
                        button.config[SemanticsProperties.ContentDescription])
                    assertEquals(mode == "streaming", button.config.contains(SemanticsProperties.Disabled))
                    assertTrue(calls.isEmpty())
                    if (mode == "play") {
                        val png = scene.render(time + 1).use { it.encodeToData(EncodedImageFormat.PNG)!!.bytes }
                        File(System.getProperty("preview.evidence"), "answer-video/compose.png").apply {
                            parentFile.mkdirs()
                            writeBytes(png)
                        }
                    }
                    scene.sendPointerEvent(PointerEventType.Press, button.boundsInRoot.center, button = PointerButton.Primary)
                    scene.sendPointerEvent(PointerEventType.Release, button.boundsInRoot.center, button = PointerButton.Primary)
                    settle()
                    if (mode == "streaming") assertTrue(calls.isEmpty())
                    else {
                        val action = calls.single()
                        assertEquals(if (plays) "playVideo" else "openUrl", action.name)
                        assertEquals(if (plays) buildJsonObject { put("id", "clip.room-tour") }
                            else buildJsonObject { put("url", "https://media.example.test/room-tour") }, action.payload)
                    }
                } finally {
                    scene.close()
                }
            }
        }
    }
}
