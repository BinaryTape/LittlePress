package ai.littlepress.preview

import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import ai.littlepress.sdk.compose.a2ui.StaticA2uiSurface
import ai.littlepress.sdk.compose.a2ui.WidgetThemeMode
import ai.littlepress.sdk.export.ActionOutcome
import ai.littlepress.sdk.export.WidgetAction
import ai.littlepress.sdk.export.WidgetActionHandler
import ai.littlepress.sdk.export.WidgetActionInvocation
import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.StaticSurface
import ai.littlepress.sdk.runtime.StaticSurfaceDecoder
import androidx.compose.ui.ImageComposeScene
import androidx.compose.ui.input.pointer.PointerButton
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.unit.Density
import java.awt.EventQueue
import java.io.File
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

@OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
class AtlasProsePreviewTest {
    private val fixture by lazy {
        val path = File("../../ui-foundation/surface/contracts/fixtures/renderer/atlas-prose.json")
        Json.parseToJsonElement(path.readText()).jsonObject
    }

    private fun measureCardHeight(node: StaticNode, widthDp: Int, fontScale: Float): Int {
        var measured = 0
        EventQueue.invokeAndWait {
            val surface = StaticSurface(root = node, diagnostics = emptyList())
            val scene = ImageComposeScene(widthDp * 2, 4000, Density(2f, fontScale = fontScale)) {
                StaticA2uiSurface(surface, onContentHeight = { measured = it })
            }
            try {
                scene.render().close()
            } finally {
                scene.close()
            }
        }
        return measured
    }

    @Test
    fun allSevenProseCardsGrowUnderLargeFontScaleAtNarrowWidth() {
        val surface = StaticSurfaceDecoder.decode(fixture["surface"]!!.toString())
        val expectedIds = listOf(
            "lede_harbor",
            "numbered_chapter",
            "prose_dispatch",
            "pullquote_pilot",
            "quote_wall_riders",
            "transcript_hearing",
        )
        for (id in expectedIds) {
            val child = surface.root.children.first { it.sourceId == id }
            val normal = measureCardHeight(child, widthDp = 320, fontScale = 1.0f)
            val large = measureCardHeight(child, widthDp = 320, fontScale = 1.6f)
            assertTrue(normal > 20, "$id must render non-zero height at 1.0x ($normal)")
            assertTrue(large > normal, "$id must grow under 1.6x fontScale at 320dp (normal=$normal, large=$large)")
        }
    }

    @Test
    fun interactiveProseTapsDeliverExactIndexedActionsAtNarrowWidth() {
        val received = mutableListOf<WidgetAction>()
        val handler = object : WidgetActionHandler {
            override fun canHandle(action: WidgetAction) = true
            override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> {
                received += invocation.action
                return CompletableFuture.completedFuture(ActionOutcome.Succeeded("Handled"))
            }
        }

        fun allNodes(scene: ImageComposeScene): List<SemanticsNode> = scene.semanticsOwners.flatMap { owner ->
            fun walk(n: SemanticsNode): List<SemanticsNode> = listOf(n) + n.children.flatMap(::walk)
            walk(owner.rootSemanticsNode)
        }

        fun SemanticsNode.spoken(): List<String> =
            config.getOrNull(SemanticsProperties.ContentDescription).orEmpty() +
                config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text }

        val tappedLabels = listOf("Share quote", "01:42", "04:15", "00:18", "00:54")
        EventQueue.invokeAndWait {
            val scene = ImageComposeScene(320, 5600, Density(1f, fontScale = 1.5f)) {
                LittlePressWidgetSurface(fixture["surface"]!!.toString(), themeMode = WidgetThemeMode.Light, actionHandler = handler)
            }
            try {
                repeat(8) { scene.render((it + 1) * 50_000_000L).close() }
                val nodes = allNodes(scene)
                tappedLabels.forEachIndexed { idx, label ->
                    val target = nodes.first { n ->
                        n.spoken().any { label in it } && n.config.getOrNull(SemanticsActions.OnClick) != null
                    }
                    assertTrue(target.boundsInRoot.height >= 44f, "$label height too small: ${target.boundsInRoot}")
                    val center = target.boundsInRoot.center
                    scene.sendPointerEvent(PointerEventType.Move, center)
                    scene.sendPointerEvent(PointerEventType.Press, center, button = PointerButton.Primary)
                    scene.sendPointerEvent(PointerEventType.Release, center, button = PointerButton.Primary)
                    scene.render(600_000_000L + idx * 100_000_000L).close()
                }
            } finally {
                scene.close()
            }
        }

        val expectedByLabel = fixture["expectedActions"]!!.jsonArray
            .map { it.jsonObject }
            .associateBy { it["buttonLabel"]!!.jsonPrimitive.content }
        assertEquals(tappedLabels.size, received.size)
        tappedLabels.forEachIndexed { i, label ->
            val expected = expectedByLabel.getValue(label)
            assertEquals(expected["name"]!!.jsonPrimitive.content, received[i].name, label)
            assertEquals(expected["payload"]!!.jsonObject, received[i].payload, label)
            assertEquals(expected["metadata"]!!.jsonObject, received[i].metadata, label)
        }
    }
}
