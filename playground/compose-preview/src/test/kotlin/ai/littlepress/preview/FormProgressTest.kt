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
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.Density
import org.jetbrains.skia.EncodedImageFormat
import java.awt.EventQueue
import java.io.File
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import kotlin.test.*
import kotlinx.serialization.json.*

/**
 * The shared LP-MDX form with `progress` (`ui-foundation/surface/contracts/fixtures/renderer/form-progress.json`)
 * through the public interactive entry point: the live required count, the polite announcement,
 * and a submit that stays a working, muted button until the required fields are done.
 */
@OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
class FormProgressTest {
    private val fixture = Json.parseToJsonElement(
        File("../../ui-foundation/surface/contracts/fixtures/renderer/form-progress.json").readText()
    ).jsonObject

    /** The fixture's bundle with [signup] over `/data/signup`. */
    private fun bundle(signup: JsonObject = JsonObject(emptyMap()), answerState: String = "done"): String {
        val message = fixture.getValue("messages").jsonArray.first().jsonObject
        val create = message.getValue("createSurface").jsonObject
        val model = create.getValue("dataModel").jsonObject
        val data = model.getValue("data").jsonObject
        val updated = JsonObject(create + ("dataModel" to JsonObject(model +
            ("data" to JsonObject(data + ("signup" to JsonObject(data.getValue("signup").jsonObject + signup)))) +
            ("runtimeState" to buildJsonObject { put("answerState", answerState) }))))
        return buildJsonObject {
            put("surface_id", create.getValue("surfaceId"))
            putJsonObject("catalog") { put("id", create.getValue("catalogId")) }
            putJsonObject("protocol") {
                put("version", "v1.0"); put("schema", "agent_to_renderer")
                put("schema_commit", "05437cb7283a5f6e09eec4c4cd627d3f88072e48"); put("media_type", "application/a2ui+json")
            }
            put("messages", buildJsonArray { add(JsonObject(message + ("createSurface" to updated))) })
        }.toString()
    }

    private fun case(name: String): JsonObject =
        fixture.getValue("cases").jsonArray.map { it.jsonObject }.first { it.getValue("name").jsonPrimitive.content == name }
            .getValue("signup").jsonObject

    private fun nodes(scene: ImageComposeScene): List<SemanticsNode> = scene.semanticsOwners.flatMap { owner ->
        fun descendants(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::descendants)
        descendants(owner.rootSemanticsNode)
    }

    private fun SemanticsNode.spoken(): List<String> =
        config.getOrNull(SemanticsProperties.ContentDescription).orEmpty() +
            config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text }

    private var clock = 0L
    private fun ImageComposeScene.settle(frames: Int = 6) {
        repeat(frames) { clock += 50_000_000L; render(clock).close() }
    }

    private fun ImageComposeScene.tap(node: SemanticsNode) {
        val center = node.boundsInRoot.center
        sendPointerEvent(PointerEventType.Move, center)
        sendPointerEvent(PointerEventType.Press, center, button = PointerButton.Primary)
        sendPointerEvent(PointerEventType.Release, center, button = PointerButton.Primary)
    }

    private fun progress(scene: ImageComposeScene): SemanticsNode =
        nodes(scene).single { node -> node.config.getOrNull(SemanticsProperties.LiveRegion) == LiveRegionMode.Polite &&
            node.spoken().any { "required fields done" in it } }

    private fun submit(scene: ImageComposeScene): SemanticsNode = nodes(scene).first { "Register" in it.spoken() && it.config.contains(SemanticsActions.OnClick) }

    private fun field(scene: ImageComposeScene, name: String): SemanticsNode =
        nodes(scene).first { node -> node.config.contains(SemanticsProperties.EditableText) && node.spoken().any { it.startsWith(name) } }

    private fun ImageComposeScene.type(name: String, text: String) {
        field(this, name).config[SemanticsActions.SetText].action!!(AnnotatedString(text))
        settle()
    }

    private fun shoot(scene: ImageComposeScene, file: String) {
        clock += 50_000_000L
        val png = scene.render(clock).use { checkNotNull(it.encodeToData(EncodedImageFormat.PNG)).bytes }
        File(System.getProperty("preview.evidence"), "form-progress/$file").apply { parentFile.mkdirs() }.writeBytes(png)
    }

    private fun spokenProgress(scene: ImageComposeScene): String =
        progress(scene).config.getOrNull(SemanticsProperties.ContentDescription).orEmpty().single()

    @Test fun progressFollowsTheValuesAndTheSubmitStaysAWorkingMutedButton() {
        val received = mutableListOf<WidgetAction>()
        val handler = object : WidgetActionHandler {
            override fun canHandle(action: WidgetAction) = true
            override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> {
                received += invocation.action
                return CompletableFuture.completedFuture(ActionOutcome.Succeeded("Registered"))
            }
        }
        EventQueue.invokeAndWait {
            val scene = ImageComposeScene(420, 1300, Density(1f)) {
                LittlePressWidgetSurface(bundle(), themeMode = WidgetThemeMode.Light, actionHandler = handler)
            }
            try {
                scene.settle()
                assertEquals("0 of 5 required fields done", spokenProgress(scene))
                assertTrue(nodes(scene).any { "Required 0/5" in it.config.getOrNull(SemanticsProperties.Text).orEmpty().map { t -> t.text } })
                // A working button: not disabled, and it says how many required fields are left.
                var button = submit(scene)
                assertFalse(button.config.contains(SemanticsProperties.Disabled))
                assertEquals("5 required fields left", button.config.getOrNull(SemanticsProperties.StateDescription))
                // The author disabled the referral code: it is neither counted nor read as required.
                val spoken = nodes(scene).flatMap { it.spoken() }
                assertTrue("Referral code" in spoken && "Referral code, required" !in spoken, spoken.toString())
                assertTrue("Name, required" in spoken, spoken.toString())
                // Untouched fields show no error before a submit is refused.
                assertTrue(nodes(scene).none { it.config.contains(SemanticsProperties.Error) })

                // Typing within a field leaves the live region's words alone until the count changes.
                val heard = mutableListOf(spokenProgress(scene))
                for (text in listOf("A", "Ada", "Ada Lovelace")) {
                    scene.type("Name", text)
                    heard += spokenProgress(scene)
                }
                for (text in listOf("ada@", "ada@example.com")) {
                    scene.type("Email", text)
                    heard += spokenProgress(scene)
                }
                assertEquals(listOf("0 of 5 required fields done", "1 of 5 required fields done", "2 of 5 required fields done"), heard.distinct())
                assertEquals(3, heard.zipWithNext().count { (a, b) -> a != b } + 1)
                assertEquals("3 required fields left", submit(scene).config.getOrNull(SemanticsProperties.StateDescription))

                // A field its box shows counts while it shows.
                scene.tap(nodes(scene).first { "I need an invoice" in it.spoken() && it.config.contains(SemanticsActions.OnClick) })
                scene.settle()
                assertEquals("2 of 6 required fields done", spokenProgress(scene))
                scene.tap(nodes(scene).first { "I need an invoice" in it.spoken() && it.config.contains(SemanticsActions.OnClick) })
                scene.settle()
                assertEquals("2 of 5 required fields done", spokenProgress(scene))

                // Pressing the muted button raises nothing and focuses the first missing field.
                scene.tap(submit(scene))
                scene.settle()
                val focused = nodes(scene).filter { it.config.getOrNull(SemanticsProperties.Focused) == true }
                assertTrue(focused.single().spoken().any { it.startsWith("Date") }, focused.map { it.spoken() }.toString())
                assertTrue(received.isEmpty())
            } finally { scene.close() }
        }
    }

    @Test fun partialAndCompleteFormsAsDrawn() {
        EventQueue.invokeAndWait {
            for ((file, signup, spoken, left) in listOf(
                listOf("compose-partial.png", case("two of five"), "2 of 5 required fields done", "3 required fields left"),
                listOf("compose-complete.png", case("complete"), "5 of 5 required fields done", null),
            )) {
                val scene = ImageComposeScene(420, 1020, Density(1f)) {
                    LittlePressWidgetSurface(bundle(signup as JsonObject), themeMode = WidgetThemeMode.Light)
                }
                try {
                    scene.settle()
                    assertEquals(spoken, spokenProgress(scene))
                    val button = submit(scene)
                    assertFalse(button.config.contains(SemanticsProperties.Disabled))
                    assertEquals(left, button.config.getOrNull(SemanticsProperties.StateDescription))
                    shoot(scene, file as String)
                } finally { scene.close() }
            }
        }
    }

    @Test fun whileTheAnswerStreamsTheSubmitIsTrulyDisabled() {
        EventQueue.invokeAndWait {
            val scene = ImageComposeScene(420, 1020, Density(1f)) {
                LittlePressWidgetSurface(bundle(case("complete"), answerState = "streaming"), themeMode = WidgetThemeMode.Light)
            }
            try {
                scene.settle()
                val button = nodes(scene).first { "Register" in it.spoken() }
                assertTrue(button.config.contains(SemanticsProperties.Disabled))
                assertNull(button.config.getOrNull(SemanticsProperties.StateDescription))
                // Held only while the answer streams, a required field is still read as required.
                assertTrue("Name, required" in nodes(scene).flatMap { it.spoken() })
            } finally { scene.close() }
        }
    }
}
