package ai.littlepress.preview

import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import ai.littlepress.sdk.compose.a2ui.WidgetThemeMode
import ai.littlepress.sdk.export.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.ImageComposeScene
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.toComposeImageBitmap
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.pointer.PointerButton
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.Density
import org.jetbrains.skia.EncodedImageFormat
import org.jetbrains.skia.Image
import java.awt.EventQueue
import java.io.File
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import kotlin.test.*
import kotlinx.serialization.json.*

/**
 * The shared carousel answer (`ui-foundation/surface/contracts/fixtures/renderer/carousel.json`) drawn by the
 * interactive Compose surface: each pager is a row that swipes sideways with its label, "Item i of n"
 * on every item, the count between previous and next buttons; an image with `preview` opens the
 * viewer and one with `tapAction` sends its Host event. While the answer streams none of them act.
 */
@OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
class CarouselTest {
    private val repo = generateSequence(File("").absoluteFile) { it.parentFile }.first { File(it, "ui-foundation/surface/contracts").isDirectory }
    private val fixture = Json.parseToJsonElement(File(repo, "ui-foundation/surface/contracts/fixtures/renderer/carousel.json").readText()).jsonObject
    private val expect = fixture.getValue("expect").jsonObject

    /** The fixture's photos, decoded from the copies the Playground serves; never downloaded. */
    private val images: Map<String, ImageBitmap> by lazy {
        val urls = fixture.getValue("messages").jsonArray[0].jsonObject.getValue("createSurface").jsonObject
            .getValue("dataModel").jsonObject.getValue("answer").jsonObject.getValue("images").jsonObject.values
            .map { it.jsonPrimitive.content }.toSet()
        urls.associateWith { url ->
            val file = File(repo, "playground/web/public/samples/images/${url.substringAfterLast('/')}")
            Image.makeFromEncoded(file.readBytes()).toComposeImageBitmap()
        }
    }

    private fun bundle(answerState: String = "done", edit: (JsonObject) -> JsonObject = { it }): String {
        val messages = fixture.getValue("messages").jsonArray
        val create = messages[0].jsonObject.getValue("createSurface").jsonObject
        val data = JsonObject(create.getValue("dataModel").jsonObject + ("runtimeState" to buildJsonObject { put("answerState", answerState) }))
        val components = JsonArray(create.getValue("components").jsonArray.map { edit(it.jsonObject) })
        val message = buildJsonObject {
            put("version", "v1.0")
            put("createSurface", JsonObject(create + ("dataModel" to data) + ("components" to components)))
        }
        return buildJsonObject {
            put("surface_id", create.getValue("surfaceId"))
            putJsonObject("catalog") { put("id", create.getValue("catalogId")) }
            putJsonObject("protocol") {
                put("version", "v1.0"); put("schema", "agent_to_renderer")
                put("schema_commit", "05437cb7283a5f6e09eec4c4cd627d3f88072e48"); put("media_type", "application/a2ui+json")
            }
            put("messages", JsonArray(listOf(message)))
        }.toString()
    }

    private class Host : WidgetActionHandler {
        val received = mutableListOf<WidgetAction>()
        override fun canHandle(action: WidgetAction) = true
        override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> {
            received += invocation.action
            return CompletableFuture()
        }
    }

    private class Scene(val scene: ImageComposeScene) {
        private var time = 0L
        fun settle(frames: Int = 40) = repeat(frames) { time += 50_000_000L; scene.render(time).close() }
        fun nodes(): List<SemanticsNode> = scene.semanticsOwners.flatMap { owner ->
            fun descendants(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::descendants)
            descendants(owner.unmergedRootSemanticsNode)
        }
        fun described(text: String) = nodes().filter { text in it.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty() }
        fun texts(text: String) = nodes().filter { node -> node.config.getOrNull(SemanticsProperties.Text).orEmpty().any { it.text == text } }
        fun tap(node: SemanticsNode) {
            val at = node.boundsInRoot.center
            scene.sendPointerEvent(PointerEventType.Move, at)
            scene.sendPointerEvent(PointerEventType.Press, at, button = PointerButton.Primary)
            scene.sendPointerEvent(PointerEventType.Release, at, button = PointerButton.Primary)
            scene.sendPointerEvent(PointerEventType.Move, Offset(1f, 1f))
            settle()
        }
        fun png(): ByteArray { time += 50_000_000L; return scene.render(time).use { it.encodeToData(EncodedImageFormat.PNG)!!.bytes } }
    }

    private fun <T> show(answerState: String = "done", host: Host = Host(), width: Int = 390, height: Int = 2400,
                         edit: (JsonObject) -> JsonObject = { it }, block: (Scene) -> T): T {
        var result: Result<T>? = null
        val source = bundle(answerState, edit)
        EventQueue.invokeAndWait {
            val content: @Composable () -> Unit = {
                LittlePressWidgetSurface(source, themeMode = WidgetThemeMode.Light, actionHandler = host, images = images)
            }
            val scene = ImageComposeScene(width, height, Density(1f), content = content)
            result = runCatching { try { Scene(scene).also { it.settle() }.let(block) } finally { scene.close() } }
        }
        return result!!.getOrThrow()
    }

    private fun SemanticsNode.disabled() = config.contains(SemanticsProperties.Disabled)

    private fun evidence(name: String, png: ByteArray) =
        File(System.getProperty("preview.evidence"), "carousel/$name.png").apply { parentFile.mkdirs() }.writeBytes(png)

    @Test fun eachPagerIsACarouselWithItsLabelItemsCountAndArrows() = show { scene ->
        evidence("carousel-390", scene.png())
        val carousels = expect.getValue("carousels").jsonArray.map { it.jsonObject }
        for (carousel in carousels) {
            val label = carousel.getValue("label").jsonPrimitive.content
            assertEquals(1, scene.described("$label, carousel").size, label)
            val count = carousel.getValue("items").jsonPrimitive.int
            assertEquals(1, scene.texts(carousel.getValue("indicator").jsonPrimitive.content).size)
            carousel.getValue("itemLabels").jsonArray.forEach { item ->
                assertTrue(scene.described(item.jsonPrimitive.content).isNotEmpty(), item.jsonPrimitive.content)
            }
            // Every item is composed, the ones off screen too, so TalkBack can reach each one.
            assertTrue(scene.described("Item $count of $count").isNotEmpty())
        }
        val previous = scene.described("Previous item")
        val next = scene.described("Next item")
        assertEquals(carousels.size, previous.size)
        assertEquals(carousels.size, next.size)
        assertTrue(previous.all { it.disabled() }, "nothing before the first item")
        assertTrue(next.none { it.disabled() })
        assertTrue((previous + next).all { it.config.getOrNull(SemanticsProperties.Role) == Role.Button })
        // A phone-wide column fits one card and the edge of the next.
        val first = scene.described("Item 1 of 3").first().boundsInRoot
        val second = scene.described("Item 2 of 3").first().boundsInRoot
        assertTrue(second.left < 390f - 16f && second.left > first.right, "$first / $second")
    }

    @Test fun theNextArrowMovesOneItemAndTheCountFollows() = show { scene ->
        scene.tap(scene.described("Next item").first())
        assertEquals(1, scene.texts("2 / 3").size)
        assertFalse(scene.described("Previous item").first().disabled())
        scene.tap(scene.described("Next item").first())
        assertEquals(1, scene.texts("3 / 3").size)
        assertTrue(scene.described("Next item").first().disabled(), "nothing after the last item")
        evidence("carousel-390-end", scene.png())
    }

    @Test fun withShowArrowsFalseOnlyTheCountIsDrawn() = show(edit = { component ->
        if (component.getValue("id").jsonPrimitive.content == "b4") JsonObject(component + ("showArrows" to JsonPrimitive(false))) else component
    }) { scene ->
        assertEquals(1, scene.described("Previous item").size)
        assertEquals(1, scene.described("Next item").size)
        assertEquals(1, scene.texts("1 / 4").size)
    }

    @Test fun twoCardsSitSideBySideInAWideAnswer() = show(width = 760) { scene ->
        evidence("carousel-760", scene.png())
        val first = scene.described("Item 1 of 3").first().boundsInRoot
        val second = scene.described("Item 2 of 3").first().boundsInRoot
        val third = scene.described("Item 3 of 3").first().boundsInRoot
        // Two in view, and a tenth of the width left for the third to peek into.
        assertEquals(first.width, second.width, 1f)
        assertTrue(third.left < 760f - 16f, "$third")
        assertEquals(((760f - 32f) * 0.9f - 20f) / 2f, first.width, 2f)
    }

    private fun edited(id: String, key: String, value: JsonElement): (JsonObject) -> JsonObject = { component ->
        if (component.getValue("id").jsonPrimitive.content == id) JsonObject(component + (key to value)) else component
    }

    private fun Scene.announced(text: String) = described(text).filter { it.config.contains(SemanticsProperties.LiveRegion) }

    @Test fun inAWideAnswerTheCountAndItsAnnouncementNameTheFirstCardInView() = show(width = 760) { scene ->
        // Two cards side by side: one step reaches the end, where cards 2 and 3 are in view.
        scene.tap(scene.described("Next item").first())
        assertEquals(1, scene.texts("2 / 3").size)
        assertEquals(1, scene.announced("Item 2 of 3").size)
        assertTrue(scene.announced("Item 3 of 3").isEmpty())
        assertTrue(scene.described("Next item").first().disabled(), "the last cards are in view")
    }

    @Test fun whenEveryCardFitsThereIsNoCountAndNoArrows() = show(width = 760, edit = edited("b2", "visibleItems", JsonPrimitive(3))) { scene ->
        assertEquals(3, (1..3).count { scene.described("Item $it of 3").isNotEmpty() })
        assertTrue(scene.texts("1 / 3").isEmpty())
        assertTrue(scene.announced("Item 1 of 3").isEmpty())
        // Only the photo carousel, which still scrolls, has arrows.
        assertEquals(1, scene.described("Previous item").size)
        assertEquals(1, scene.described("Next item").size)
        val third = scene.described("Item 3 of 3").first().boundsInRoot
        assertTrue(third.right <= 760f - 16f + 1f, "$third")
    }

    @Test fun anImageWithAHostEventAndNoAltTextOrCaptionIsStillNamed() =
        show(edit = edited("b6", "alt", JsonPrimitive(""))) { scene ->
            val named = scene.described(expect.getValue("copy").jsonObject.getValue("action").jsonPrimitive.content)
                .filter { it.config.getOrNull(SemanticsActions.OnClick) != null }
            assertEquals(1, named.size)
        }

    @Test fun anImageWithPreviewOpensTheViewerAndCloses() = show(height = 844) { scene ->
        // A phone-sized screen; the first photo of the media carousel (`b4.v1`, caption "Lobby").
        val image = scene.nodes().first { node ->
            node.config.getOrNull(SemanticsActions.OnClick)?.label == "Open preview" &&
                node.children.any { "The hotel lobby at night" in it.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty() }
        }
        scene.tap(image)
        val close = scene.described("Close preview")
        assertEquals(1, close.size, "the viewer is open")
        assertTrue(scene.texts("Lobby").size >= 2, "its caption is under the image")
        evidence("preview-open", scene.png())
        scene.tap(close.single())
        assertTrue(scene.described("Close preview").isEmpty(), "the viewer is closed")
    }

    @Test fun anImageWithAHostEventSendsIt() {
        val host = Host()
        show(host = host) { scene ->
            val event = expect.getValue("hostEventImage").jsonObject
            val image = scene.nodes().first { node ->
                node.config.getOrNull(SemanticsProperties.Role) == Role.Button &&
                    node.config.getOrNull(SemanticsActions.OnClick) != null &&
                    node.config.getOrNull(SemanticsActions.OnClick)?.label == null &&
                    node.children.any { child -> "The hotel lobby at night" in child.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty() } &&
                    node.boundsInRoot.width > 300f
            }
            scene.tap(image)
            val sent = host.received.single()
            assertEquals(event.getValue("event").jsonPrimitive.content, sent.name)
            assertEquals(event.getValue("context").jsonObject.getValue("photo"), sent.payload["photo"])
        }
    }

    @Test fun whileTheAnswerStreamsArrowsPreviewsAndTapsDoNothing() {
        val host = Host()
        show(answerState = "streaming", host = host) { scene ->
            assertTrue((scene.described("Previous item") + scene.described("Next item")).all { it.disabled() })
            val tappable = scene.nodes().filter { it.config.getOrNull(SemanticsActions.OnClick)?.label == "Open preview" }
            assertEquals(expect.getValue("previewImages").jsonArray.size, tappable.size)
            assertTrue(tappable.all { it.disabled() })
            tappable.last().let(scene::tap)
            assertTrue(scene.described("Close preview").isEmpty())
            assertTrue(host.received.isEmpty())
        }
    }
}
