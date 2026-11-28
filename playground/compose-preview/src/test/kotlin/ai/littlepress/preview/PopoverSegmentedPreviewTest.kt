package ai.littlepress.preview

import ai.littlepress.sdk.compose.a2ui.*
import ai.littlepress.sdk.runtime.*
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.ImageComposeScene
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.PointerButton
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import java.awt.EventQueue
import java.io.ByteArrayInputStream
import java.io.File
import javax.imageio.ImageIO
import kotlin.test.*
import kotlinx.serialization.json.*
import org.jetbrains.skia.EncodedImageFormat

/**
 * Interactive Compose rendering tests for W2 `LPPopover_Default` and `variant="segmented"`
 * (`LPTabs_Default` and `LPChoiceGroup_Default`), including dismiss focus return and streaming lock.
 */
@OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
class PopoverSegmentedPreviewTest {
    private fun nodes(scene: ImageComposeScene): List<SemanticsNode> = scene.semanticsOwners.flatMap { owner ->
        fun descendants(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::descendants)
        descendants(owner.rootSemanticsNode)
    }

    private fun SemanticsNode.spoken(): List<String> =
        config.getOrNull(SemanticsProperties.ContentDescription).orEmpty() +
            config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text }

    private fun ImageComposeScene.settle(frames: Int = 6) {
        repeat(frames) { render((it + 1) * 50_000_000L).close() }
    }

    private fun ImageComposeScene.tap(node: SemanticsNode) {
        val center = node.boundsInRoot.center
        sendPointerEvent(PointerEventType.Move, center)
        sendPointerEvent(PointerEventType.Press, center, button = PointerButton.Primary)
        sendPointerEvent(PointerEventType.Release, center, button = PointerButton.Primary)
    }

    private fun ImageComposeScene.maybeSavePng(filename: String) {
        val dir = System.getenv("LP_W2_SCREENSHOT_DIR")?.takeIf { it.isNotBlank() } ?: return
        val out = File(dir, filename)
        out.parentFile?.mkdirs()
        val image = render(500_000_000L)
        try {
            val bytes = image.encodeToData(EncodedImageFormat.PNG)?.bytes
                ?: error("Failed to encode Compose PNG")
            out.writeBytes(bytes)
        } finally {
            image.close()
        }
    }

    private fun textNode(id: String, text: String, role: String = "body") = StaticNode(
        id = id,
        component = "lp.rich-text",
        props = buildJsonObject {
            put("role", role)
            put("content", buildJsonArray { add(buildJsonObject { put("text", text) }) })
        },
        children = emptyList(),
    )

    private fun w2ShowcaseRoot(): StaticNode {
        val popover = StaticNode(
            id = "pop",
            component = "lp.popover",
            props = buildJsonObject {
                put("placement", "bottom")
                put("label", "Fee breakdown")
                put("closeLabel", "Dismiss")
                put("triggerVariant", "outline")
                put("triggerSize", "sm")
            },
            children = listOf(
                textNode("pop-trigger", "View fee details"),
                StaticNode(
                    id = "pop-body",
                    component = "lp.stack",
                    props = buildJsonObject { put("axis", "vertical"); put("gap", "xs") },
                    children = listOf(
                        textNode("pop-line-1", "Origination fee: 0.5%"),
                        textNode("pop-line-2", "Escrow reserve: 2 months"),
                    ),
                ),
            ),
        )
        val segmentedTabs = StaticNode(
            id = "seg-tabs",
            component = "lp.tabs",
            props = buildJsonObject {
                put("variant", "segmented")
                put("initialIndex", 0)
                put("labels", buildJsonArray { add(JsonPrimitive("Monthly")); add(JsonPrimitive("Yearly")) })
            },
            children = listOf(
                textNode("seg-p0", "Pay $29 every month."),
                textNode("seg-p1", "Pay $278 once a year and save 20%."),
            ),
        )
        val segmentedChoice = StaticNode(
            id = "seg-choice",
            component = "lp.choice-group",
            props = buildJsonObject {
                put("label", "Support tier")
                put("multiple", false)
                put("variant", "segmented")
                put("value", "standard")
                put("options", buildJsonArray {
                    add(buildJsonObject { put("value", "standard"); put("label", "Standard") })
                    add(buildJsonObject { put("value", "priority"); put("label", "Priority") })
                })
            },
            children = emptyList(),
            valuePath = "/data/tier",
        )
        return StaticNode(
            id = "root",
            component = "lp.stack",
            props = buildJsonObject { put("axis", "vertical"); put("gap", "md") },
            children = listOf(
                textNode("heading", "Plan options", role = "heading"),
                segmentedTabs,
                segmentedChoice,
                popover,
            ),
        )
    }

    @Test
    fun popoverOpensClosesReturnsFocusAndSegmentedControlsSwitchCleanly() {
        val inputs = mutableListOf<Pair<String, JsonElement>>()
        EventQueue.invokeAndWait {
            val scene = ImageComposeScene(840, 1080, Density(2f)) {
                Box(modifier = Modifier.fillMaxSize().background(Color.White).padding(20.dp)) {
                    StaticA2uiSurface(
                        surface = StaticSurface(w2ShowcaseRoot(), emptyList()),
                        context = StaticRenderContext(
                            surfaceId = "w2-showcase",
                            interactive = true,
                            onInputChange = { change -> inputs.add(change.valuePath to change.value) },
                        ),
                    )
                }
            }
            try {
                scene.settle()
                val initialText = nodes(scene).flatMap { it.spoken() }
                assertTrue("Pay $29 every month." in initialText, initialText.toString())
                assertFalse("Pay $278 once a year and save 20%." in initialText)
                assertFalse("Origination fee: 0.5%" in initialText)

                // Switch segmented tabs to Yearly
                scene.tap(nodes(scene).first { "Yearly" in it.spoken() })
                scene.settle()
                val afterTabText = nodes(scene).flatMap { it.spoken() }
                assertTrue("Pay $278 once a year and save 20%." in afterTabText, afterTabText.toString())
                assertFalse("Pay $29 every month." in afterTabText)

                // Select Priority in segmented choice group
                scene.tap(nodes(scene).first { "Priority" in it.spoken() })
                scene.settle()
                assertTrue(inputs.any { it.first == "/data/tier" && it.second == JsonPrimitive("priority") }, inputs.toString())

                // Open popover
                scene.tap(nodes(scene).first { "View fee details" in it.spoken() })
                scene.settle()
                val openText = nodes(scene).flatMap { it.spoken() }
                assertTrue("Origination fee: 0.5%" in openText, openText.toString())
                assertTrue("Dismiss" in openText, openText.toString())
                scene.maybeSavePng("compose-w2-popover-open.png")

                // Close popover via Close button and verify focus returns to trigger
                scene.tap(nodes(scene).first { "Dismiss" in it.spoken() })
                scene.settle()
                val closedText = nodes(scene).flatMap { it.spoken() }
                assertFalse("Origination fee: 0.5%" in closedText, closedText.toString())
                val focused = nodes(scene).filter { it.config.getOrNull(SemanticsProperties.Focused) == true }
                assertTrue(focused.any { "View fee details" in it.spoken() }, focused.map { it.spoken() }.toString())
            } finally {
                scene.close()
            }
        }
    }

    @Test
    fun popoverAndSegmentedControlStayLockedWhileStreaming() {
        EventQueue.invokeAndWait {
            val scene = ImageComposeScene(420, 640, Density(1f)) {
                StaticA2uiSurface(
                    surface = StaticSurface(w2ShowcaseRoot(), emptyList()),
                    context = StaticRenderContext(surfaceId = "w2-streaming", interactive = false),
                )
            }
            try {
                scene.settle()
                scene.tap(nodes(scene).first { "Yearly" in it.spoken() })
                scene.tap(nodes(scene).first { "View fee details" in it.spoken() })
                scene.settle()
                val spoken = nodes(scene).flatMap { it.spoken() }
                assertTrue("Pay $29 every month." in spoken)
                assertFalse("Pay $278 once a year and save 20%." in spoken)
                assertFalse("Origination fee: 0.5%" in spoken)
            } finally {
                scene.close()
            }
        }
    }

    @Test
    fun popoverTriggerIntentAndSolidVariantTintBodyRichTextPixels() {
        val dangerPopover = StaticNode(
            id = "pop-danger",
            component = "lp.popover",
            props = buildJsonObject {
                put("placement", "bottom")
                put("label", "Danger details")
                put("triggerVariant", "outline")
                put("triggerIntent", "danger")
                put("triggerSize", "lg")
            },
            children = listOf(
                textNode("danger-trigger", "Delete policy", role = "body"),
                textNode("danger-body", "Deletes saved records."),
            ),
        )
        val solidPopover = StaticNode(
            id = "pop-solid",
            component = "lp.popover",
            props = buildJsonObject {
                put("placement", "bottom")
                put("label", "Confirm details")
                put("triggerVariant", "solid")
                put("triggerIntent", "accent")
                put("triggerSize", "lg")
            },
            children = listOf(
                textNode("solid-trigger", "Confirm action", role = "body"),
                textNode("solid-body", "Applies the selected plan."),
            ),
        )
        val root = StaticNode(
            id = "root",
            component = "lp.stack",
            props = buildJsonObject { put("axis", "vertical"); put("gap", "md") },
            children = listOf(dangerPopover, solidPopover),
        )
        EventQueue.invokeAndWait {
            val scene = ImageComposeScene(640, 480, Density(2f)) {
                Box(modifier = Modifier.fillMaxSize().background(Color.White).padding(24.dp)) {
                    StaticA2uiSurface(
                        surface = StaticSurface(root, emptyList()),
                        context = StaticRenderContext(surfaceId = "w2-trigger-colors", interactive = true),
                    )
                }
            }
            try {
                scene.settle()
                val image = scene.render(500_000_000L)
                val buffered = try {
                    val bytes = image.encodeToData(EncodedImageFormat.PNG)?.bytes
                        ?: error("Failed to encode trigger color PNG")
                    ImageIO.read(ByteArrayInputStream(bytes))
                } finally {
                    image.close()
                }

                // Danger outline trigger: body RichText pixels inside the text bounds must be red, not grey.
                val dangerTextNode = nodes(scene).last { "Delete policy" in it.spoken() }
                val db = dangerTextNode.boundsInRoot
                var redPixels = 0
                var darkGreyPixels = 0
                for (y in (db.top.toInt() + 2).coerceAtLeast(0) until (db.bottom.toInt() - 2).coerceAtMost(buffered.height)) {
                    for (x in (db.left.toInt() + 2).coerceAtLeast(0) until (db.right.toInt() - 2).coerceAtMost(buffered.width)) {
                        val rgb = buffered.getRGB(x, y)
                        val r = (rgb shr 16) and 0xFF
                        val g = (rgb shr 8) and 0xFF
                        val b = rgb and 0xFF
                        if (r >= 120 && r - g >= 40 && r - b >= 40) redPixels++
                        if (r < 110 && g < 110 && b < 110 && kotlin.math.abs(r - g) < 15 && kotlin.math.abs(r - b) < 15) darkGreyPixels++
                    }
                }
                assertTrue(redPixels > 20, "Expected red text pixels inside danger trigger (got red=$redPixels, darkGrey=$darkGreyPixels, bounds=$db)")
                assertEquals(0, darkGreyPixels, "Expected no dark grey fallback text pixels inside danger trigger (red=$redPixels, darkGrey=$darkGreyPixels)")

                // Solid accent trigger: body RichText pixels inside the text bounds must include light foreground on colored fill.
                val solidTextNode = nodes(scene).last { "Confirm action" in it.spoken() }
                val sb = solidTextNode.boundsInRoot
                var lightPixels = 0
                var coloredBgPixels = 0
                for (y in (sb.top.toInt() + 2).coerceAtLeast(0) until (sb.bottom.toInt() - 2).coerceAtMost(buffered.height)) {
                    for (x in (sb.left.toInt() + 2).coerceAtLeast(0) until (sb.right.toInt() - 2).coerceAtMost(buffered.width)) {
                        val rgb = buffered.getRGB(x, y)
                        val r = (rgb shr 16) and 0xFF
                        val g = (rgb shr 8) and 0xFF
                        val b = rgb and 0xFF
                        if (r >= 220 && g >= 220 && b >= 220) lightPixels++
                        if (!(r >= 245 && g >= 245 && b >= 245)) coloredBgPixels++
                    }
                }
                assertTrue(lightPixels > 20, "Expected light foreground pixels inside solid accent trigger (light=$lightPixels, coloredBg=$coloredBgPixels, bounds=$sb)")
                assertTrue(coloredBgPixels > 50, "Expected solid accent background pixels inside trigger (light=$lightPixels, coloredBg=$coloredBgPixels, bounds=$sb)")
            } finally {
                scene.close()
            }
        }
    }
}
