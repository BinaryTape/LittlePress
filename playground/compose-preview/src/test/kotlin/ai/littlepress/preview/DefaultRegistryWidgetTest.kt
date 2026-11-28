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
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.unit.Density
import org.jetbrains.skia.EncodedImageFormat
import java.awt.EventQueue
import java.io.ByteArrayInputStream
import java.io.File
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import javax.imageio.ImageIO
import kotlin.test.*
import kotlinx.serialization.json.*

/**
 * The public interactive entry point with no extension injected: an Atlas chart reads its
 * bound records, is drawn, and a button tap reaches the Host callback.
 */
@OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
class DefaultRegistryWidgetTest {
    private val catalogId = "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json"
    private val bundle = buildJsonObject {
        put("surface_id", "widget.default-registry"); put("catalog", buildJsonObject { put("id", catalogId) })
        put("protocol", buildJsonObject {
            put("version", "v1.0"); put("schema", "agent_to_renderer")
            put("schema_commit", "05437cb7283a5f6e09eec4c4cd627d3f88072e48"); put("media_type", "application/a2ui+json")
        })
        put("messages", buildJsonArray { add(buildJsonObject {
            put("version", "v1.0")
            put("createSurface", buildJsonObject {
                put("surfaceId", "widget.default-registry"); put("catalogId", catalogId)
                put("components", buildJsonArray {
                    add(buildJsonObject {
                        put("id", "root"); put("component", "LPStack_Default"); put("axis", "vertical"); put("gap", "md")
                        put("children", buildJsonArray { add("chart"); add("open") })
                    })
                    add(buildJsonObject {
                        put("id", "chart"); put("component", "InsightChart_BarChart")
                        put("items", buildJsonObject { put("path", "/data/channels") })
                        put("title", buildJsonObject { put("path", "/data/title") })
                        put("labelField", "label")
                        put("seriesFields", buildJsonArray { add("this_week"); add("last_week") })
                        put("seriesLabels", buildJsonArray { add("This week"); add("Last week") })
                        put("unit", "sessions"); put("variant", "grouped")
                    })
                    add(buildJsonObject {
                        put("id", "open"); put("component", "LPButton_Default"); put("label", "Open channel report")
                        put("tapAction", buildJsonObject { put("event", buildJsonObject { put("name", "analytics.channels.open") }) })
                    })
                })
                put("dataModel", buildJsonObject { put("data", buildJsonObject {
                    put("title", "Sessions by channel")
                    put("channels", buildJsonArray {
                        add(buildJsonObject { put("label", "Paid search"); put("this_week", 4820); put("last_week", 4110) })
                        add(buildJsonObject { put("label", "Organic"); put("this_week", 3960); put("last_week", 3840) })
                        add(buildJsonObject { put("label", "Referral"); put("this_week", 1240); put("last_week", 1710) })
                    })
                }) })
            })
        }) })
    }.toString()

    private fun nodes(scene: ImageComposeScene): List<SemanticsNode> = scene.semanticsOwners.flatMap { owner ->
        fun descendants(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::descendants)
        descendants(owner.rootSemanticsNode)
    }

    private fun SemanticsNode.spoken(): List<String> =
        config.getOrNull(SemanticsProperties.ContentDescription).orEmpty() +
            config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text }

    @Test fun aChartBoundToDataIsDrawnAndAButtonTapReachesTheHost() {
        val received = mutableListOf<WidgetAction>()
        val handler = object : WidgetActionHandler {
            // Record every action so the assertions below also catch unexpected ones.
            override fun canHandle(action: WidgetAction): Boolean = true

            override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> {
                received += invocation.action
                return CompletableFuture.completedFuture(ActionOutcome.Succeeded("The test Host received the action."))
            }
        }
        EventQueue.invokeAndWait {
            val scene = ImageComposeScene(440, 900, Density(1f)) {
                LittlePressWidgetSurface(bundle, themeMode = WidgetThemeMode.Light, actionHandler = handler)
            }
            try {
                repeat(6) { scene.render((it + 1) * 50_000_000L).close() }
                val all = nodes(scene)
                val spoken = all.flatMap { it.spoken() }
                assertTrue(spoken.none { "Unsupported component" in it }, spoken.toString())
                // The title and every record come from the data model, not from the component.
                assertTrue(spoken.any { "Sessions by channel" in it }, spoken.toString())
                val chart = all.first { node -> node.spoken().any { "Paid search:" in it && "4,820" in it && "Referral:" in it } }

                val png = scene.render(1_000_000_000L).use { checkNotNull(it.encodeToData(EncodedImageFormat.PNG)).bytes }
                File(System.getProperty("preview.evidence"), "default-registry/bar-chart-widget.png")
                    .apply { parentFile.mkdirs() }.writeBytes(png)
                val image = ImageIO.read(ByteArrayInputStream(png))
                val box = chart.boundsInRoot
                val colors = buildSet {
                    for (x in box.left.toInt() until box.right.toInt().coerceAtMost(image.width) step 2)
                        for (y in box.top.toInt() until box.bottom.toInt().coerceAtMost(image.height) step 2) add(image.getRGB(x, y))
                }
                // Background, text, two series and grid lines: a blank or fallback box has far fewer.
                assertTrue(colors.size > 8, "The chart area has only ${colors.size} colours")

                val button = all.first { "Open channel report" in it.spoken() }
                val center = button.boundsInRoot.center
                scene.sendPointerEvent(PointerEventType.Move, center)
                scene.sendPointerEvent(PointerEventType.Press, center, button = PointerButton.Primary)
                scene.sendPointerEvent(PointerEventType.Release, center, button = PointerButton.Primary)
                scene.render(1_100_000_000L).close()
            } finally { scene.close() }
        }
        assertEquals(listOf("analytics.channels.open"), received.map { it.name })
        assertEquals("widget.default-registry", received.single().surfaceId)
        assertEquals("open", received.single().componentId)
    }
    @Test fun editorialSurfaceKeepsItsContentAndInteractiveSemanticsAtLargeText() {
        val fixture = Json.parseToJsonElement(
            File("../../ui-foundation/surface/contracts/fixtures/renderer/atlas-editorial.json").readText()
        ).jsonObject
        val received = mutableListOf<WidgetAction>()
        val handler = object : WidgetActionHandler {
            override fun canHandle(action: WidgetAction) = true
            override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> {
                received += invocation.action
                return CompletableFuture.completedFuture(ActionOutcome.Succeeded("The Host received the action."))
            }
        }
        EventQueue.invokeAndWait {
            val scene = ImageComposeScene(320, 5200, Density(1f, fontScale = 2f)) {
                LittlePressWidgetSurface(fixture.getValue("surface").toString(), themeMode = WidgetThemeMode.Light, actionHandler = handler)
            }
            try {
                repeat(8) { scene.render((it + 1) * 50_000_000L).close() }
                val all = nodes(scene)
                val spoken = all.flatMap { it.spoken() }
                for (label in listOf(
                    "Before the first trip", "Three ways the route operates",
                    "The last ferry still leaves first",
                    "Sources and timetable", "The ferry connection",
                )) {
                    assertTrue(label in spoken, label)
                }
                val chapter = all.first {
                    it.spoken().contains("Why the shipyards needed a night bus")
                        && it.config.getOrNull(SemanticsActions.OnClick) != null
                }
                assertEquals("Not played", chapter.config.getOrNull(SemanticsProperties.StateDescription))
                assertTrue(chapter.boundsInRoot.width >= 48f, "Chapter button width: ${chapter.boundsInRoot}")
                assertTrue(chapter.boundsInRoot.height >= 48f, "Chapter button height: ${chapter.boundsInRoot}")
                val center = chapter.boundsInRoot.center
                scene.sendPointerEvent(PointerEventType.Move, center)
                scene.sendPointerEvent(PointerEventType.Press, center, button = PointerButton.Primary)
                scene.sendPointerEvent(PointerEventType.Release, center, button = PointerButton.Primary)
                scene.render(500_000_000L).close()
            } finally { scene.close() }
        }
        val expected = fixture.getValue("expectedActions").jsonArray.map { it.jsonObject }
        assertEquals(listOf("episode.seek"), received.map { it.name })
        assertEquals(listOf(expected[1]["payload"]), received.map { it.payload })
    }

    @Test fun mediaGalleryNavigatesWithFullTargetsAndKeepsHostActionsSeparate() {
        val fixture = Json.parseToJsonElement(
            File("../../ui-foundation/surface/contracts/fixtures/renderer/atlas-media.json").readText()
        ).jsonObject
        val received = mutableListOf<WidgetAction>()
        val handler = object : WidgetActionHandler {
            override fun canHandle(action: WidgetAction) = true
            override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> {
                received += invocation.action
                return CompletableFuture.completedFuture(ActionOutcome.Succeeded("The Host received the action."))
            }
        }
        EventQueue.invokeAndWait {
            val scene = ImageComposeScene(320, 5200, Density(1f, fontScale = 2f)) {
                LittlePressWidgetSurface(fixture.getValue("surface").toString(), themeMode = WidgetThemeMode.Light, actionHandler = handler)
            }
            try {
                var elapsed = 0L
                fun frame() { elapsed += 100_000_000L; scene.render(elapsed).close() }
                fun click(label: String) {
                    val button = nodes(scene).first {
                        label in it.spoken() && it.config.getOrNull(SemanticsActions.OnClick) != null
                    }
                    val bounds = button.boundsInRoot
                    assertTrue(bounds.width >= 48f && bounds.height >= 48f, "$label: $bounds")
                    scene.sendPointerEvent(PointerEventType.Move, bounds.center)
                    scene.sendPointerEvent(PointerEventType.Press, bounds.center, button = PointerButton.Primary)
                    scene.sendPointerEvent(PointerEventType.Release, bounds.center, button = PointerButton.Primary)
                    frame()
                }
                fun checkCaption(page: Int) {
                    val captions = fixture.getValue("galleryCaptions").jsonArray.map { it.jsonPrimitive.content }
                    val speech = nodes(scene).flatMap { it.spoken() }
                    assertTrue(captions[page] in speech, "Missing current gallery image ${page + 1}")
                    assertTrue("${page + 1} / ${captions.size}" in speech)
                    assertTrue(captions.filterIndexed { index, _ -> index != page }.none { it in speech })
                }
                repeat(8) { frame() }
                checkCaption(0)
                click("Next image")
                checkCaption(1)
                click("Next image")
                checkCaption(2)
                click("Previous image")
                checkCaption(1)
                assertTrue(received.isEmpty())
                click("Read the story")
            } finally { scene.close() }
        }
        val action = received.single()
        assertEquals("story.start", action.name)
        assertEquals(JsonPrimitive("room-above-bakery"), action.payload["storyId"])
    }

}
