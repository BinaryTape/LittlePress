package ai.littlepress.preview

import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import ai.littlepress.sdk.compose.a2ui.WidgetThemeMode
import ai.littlepress.sdk.export.ActionOutcome
import ai.littlepress.sdk.export.WidgetAction
import ai.littlepress.sdk.export.WidgetActionHandler
import ai.littlepress.sdk.export.WidgetActionInvocation
import androidx.compose.ui.ImageComposeScene
import androidx.compose.ui.geometry.Offset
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
class FollowUpTest {
    private class Host(private val accepts: Boolean) : WidgetActionHandler {
        val calls = mutableListOf<WidgetAction>()
        override fun canHandle(action: WidgetAction) = accepts && action.name == "followUp"
        override fun execute(invocation: WidgetActionInvocation): CompletableFuture<ActionOutcome> {
            calls += invocation.action
            return CompletableFuture.completedFuture(ActionOutcome.Succeeded("Question selected"))
        }
    }

    private val fixture = Json.parseToJsonElement(
        File("../../ui-foundation/surface/contracts/fixtures/renderer/follow-up.json").readText(),
    ).jsonObject
    private val surface = fixture.getValue("surface")
    private val event = fixture.getValue("event").jsonObject

    private fun scenario(withButton: Boolean = true, streaming: Boolean = false): String {
        val messages = surface.jsonObject.getValue("messages").jsonArray
        val create = messages.single().jsonObject.getValue("createSurface").jsonObject
        val components = create.getValue("components").jsonArray
        val root = components.first().jsonObject
        val bodyOnlyRoot = JsonObject(root + ("children" to JsonArray(root.getValue("children").jsonArray.dropLast(1))))
        val model = JsonObject(mapOf("runtimeState" to buildJsonObject {
            put("answerState", if (streaming) "streaming" else "done")
        }))
        val updated = JsonObject(create + mapOf(
            "dataModel" to model,
            "components" to if (withButton) components else JsonArray(listOf(bodyOnlyRoot) + components.drop(1).dropLast(1)),
        ))
        return JsonObject(surface.jsonObject + ("messages" to JsonArray(listOf(
            JsonObject(messages.single().jsonObject + ("createSurface" to updated)),
        )))).toString()
    }

    private class Frame(val scene: ImageComposeScene) {
        private var time = 0L
        fun settle() = repeat(24) { time += 50_000_000L; scene.render(time).close() }
        fun screenshot(): ByteArray = scene.render(time + 1).use { it.encodeToData(EncodedImageFormat.PNG)!!.bytes }
        fun buttons(): List<SemanticsNode> {
            fun children(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::children)
            return scene.semanticsOwners.flatMap { children(it.rootSemanticsNode) }
                .filter { it.config.getOrNull(SemanticsProperties.Role) == Role.Button }
        }
        fun tap(point: Offset) {
            scene.sendPointerEvent(PointerEventType.Press, point, button = PointerButton.Primary)
            scene.sendPointerEvent(PointerEventType.Release, point, button = PointerButton.Primary)
            settle()
        }
    }

    private fun render(source: String, host: Host?, verify: (Frame) -> Unit) {
        val scene = ImageComposeScene(390, 186, Density(1f)) {
            LittlePressWidgetSurface(source, themeMode = WidgetThemeMode.Light, actionHandler = host)
        }
        try {
            val frame = Frame(scene)
            frame.settle()
            verify(frame)
        } finally {
            scene.close()
        }
    }

    @Test fun followUpRendersOnlyForAnAcceptingHostAndDispatchesOnlyWhenReady() {
        var result: Result<Unit>? = null
        EventQueue.invokeAndWait { result = runCatching {
            var bodyOnly: ByteArray? = null
            render(scenario(withButton = false), null) { bodyOnly = it.screenshot() }
            for (host in listOf(null, Host(false))) {
                render(scenario(), host) {
                    assertTrue(it.buttons().isEmpty())
                    assertContentEquals(bodyOnly, it.screenshot())
                }
            }
            val host = Host(true)
            render(scenario(streaming = true), host) {
                val button = it.buttons().single()
                assertTrue(button.config.contains(SemanticsProperties.Disabled))
                it.tap(button.boundsInRoot.center)
                assertTrue(host.calls.isEmpty())
            }
            render(scenario(), host) {
                val button = it.buttons().single()
                assertEquals(listOf("Show train options"), button.config[SemanticsProperties.Text].map { text -> text.text })
                assertFalse(button.config.contains(SemanticsProperties.Disabled))
                assertEquals(358f, button.boundsInRoot.width)
                assertTrue(host.calls.isEmpty())
                File(System.getProperty("preview.evidence"), "follow-up/compose.png").apply {
                    parentFile.mkdirs()
                    writeBytes(it.screenshot())
                }
                it.tap(button.boundsInRoot.center)
                assertEquals(event.getValue("name").jsonPrimitive.content, host.calls.single().name)
                assertEquals(event.getValue("payload"), host.calls.single().payload)
            }
        } }
        result!!.getOrThrow()
    }
}
