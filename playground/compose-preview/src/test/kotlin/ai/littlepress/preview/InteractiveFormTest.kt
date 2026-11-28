package ai.littlepress.preview

import ai.littlepress.sdk.compose.a2ui.*
import ai.littlepress.sdk.export.WidgetInputChange
import ai.littlepress.sdk.runtime.*
import androidx.compose.ui.ImageComposeScene
import androidx.compose.ui.input.pointer.PointerButton
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.unit.Density
import java.awt.EventQueue
import kotlin.test.*
import kotlinx.serialization.json.*
import org.jetbrains.skia.Bitmap

/**
 * Screen reader names and refused-submit focus of the interactive Widget form. Compose
 * Desktop treats every system-defined control as focusable even in touch mode, so the
 * Android touch case lives in the demo app's `FormTouchFocusTest`.
 */
@OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
class InteractiveFormTest {
    private val options = buildJsonArray {
        add(buildJsonObject { put("value", "one"); put("label", "One") })
        add(buildJsonObject { put("value", "two"); put("label", "Two") })
    }

    private fun control(component: String, label: String, extra: JsonObjectBuilder.() -> Unit) =
        StaticNode(component, component, buildJsonObject { put("label", label); put("required", true); extra() },
            emptyList(), valuePath = "/$component")

    /** Each control in a state its local check refuses, and the name a screen reader should hear. */
    private val failing = listOf(
        control("lp.input-field", "Display name") { put("inputType", "text"); put("validation", "none"); put("value", "") } to "Display name, required",
        control("lp.select", "Session") { put("options", options); put("value", "") } to "Session, required",
        control("lp.checkbox", "I agree to the terms") { put("value", false) } to "I agree to the terms, required",
        control("lp.choice-group", "Format") { put("options", options); put("value", "") } to "One",
        control("lp.choice-group", "Topics") { put("options", options); put("multiple", true); put("value", buildJsonArray {}) } to "One",
        control("lp.slider", "Seats") { put("min", 0); put("max", 10); put("step", 2); put("value", 3) } to "Seats, required",
    )

    private fun form(vararg children: StaticNode) = StaticNode("form", "lp.form", buildJsonObject { put("submitLabel", "Register") },
        children.toList(), actions = mapOf("submitAction" to WidgetActionBinding("register", JsonObject(emptyMap()))))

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

    private fun renderInteractive(root: StaticNode) =
        ImageComposeScene(420, 1400, Density(1f)) {
            StaticA2uiSurface(StaticSurface(root, emptyList()), context = StaticRenderContext(surfaceId = "s", interactive = true))
        }

    @Test fun aFineStepSliderKeepsItsAdjustableStopsWithoutDrawingDenseDots() {
        EventQueue.invokeAndWait {
            for ((maximum, step) in listOf(100 to 1, 90 to 10)) {
                val slider = control("lp.slider", "Brightness") {
                    put("min", 0)
                    put("max", maximum)
                    put("step", step)
                    put("value", 70)
                }
                val values = mutableListOf<Double>()
                val scene = ImageComposeScene(360, 156, Density(1f)) {
                    StaticA2uiSurface(StaticSurface(slider, emptyList()), context = StaticRenderContext(
                        surfaceId = "s",
                        interactive = true,
                        onInputChange = { values += it.value.jsonPrimitive.double },
                    ))
                }
                try {
                    scene.settle()
                    val node = nodes(scene).single { it.config.contains(SemanticsActions.SetProgress) }
                    val range = node.config[SemanticsProperties.ProgressBarRangeInfo]
                    assertEquals(maximum / step - 1, range.steps)
                    val bounds = node.boundsInRoot
                    scene.render(400_000_000L).use { image ->
                        Bitmap.makeFromImage(image).use { bitmap ->
                            // Sample the active track away from the thumb and rounded endpoint.
                            val centre = bounds.center.y.toInt()
                            val from = (bounds.left + bounds.width * .12f).toInt()
                            val to = (bounds.left + bounds.width * .52f).toInt()
                            val maxColours = (centre - 6..centre + 6).maxOf { y ->
                                (from..to).map { x -> bitmap.getColor(x, y) }.toSet().size
                            }
                            if (step == 1) assertEquals(1, maxColours, "Dense steps leave a smooth track")
                            else assertTrue(maxColours > 1, "A short discrete scale still shows its stops")
                        }
                    }
                    assertTrue(node.config[SemanticsActions.SetProgress].action!!.invoke(76.4f))
                    assertEquals(listOf(if (step == 1) 76.0 else 80.0), values)
                } finally {
                    scene.close()
                }
            }
        }
    }

    @Test fun sliderWritesExactDecimalStopsToTheChartAndAccessibility() {
        data class Case(
            val min: Double, val max: Double, val step: Double, val chosen: String,
            val position: Float = chosen.toFloat(),
        )
        val cases = listOf(
            Case(0.0, 200.0, 10.0, "120"),
            Case(0.0, 1.0, 0.1, "0.3"),
            Case(-0.45, 0.55, 0.1, "-0.15"),
            Case(0.0, 1.08, 0.1, "1", position = 1.08f),
        )
        EventQueue.invokeAndWait {
            for ((min, max, step, chosen, position) in cases) {
                val bundle = """
                    {"surface_id":"answer.steps","revision":1,
                     "catalog":{"id":"https://littlepress.ai/a2ui/v1_0/atlas-catalog.json"},
                     "protocol":{"version":"v1.0","schema":"agent_to_renderer",
                                 "schema_commit":"05437cb7283a5f6e09eec4c4cd627d3f88072e48",
                                 "media_type":"application/a2ui+json"},
                     "messages":[{"version":"v1.0","createSurface":{
                       "surfaceId":"answer.steps","catalogId":"https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
                       "components":[
                         {"id":"root","component":"LPStack_Default","axis":"vertical","children":["slider","chart"]},
                         {"id":"slider","component":"LPSlider_Default","label":"North sales",
                          "min":$min,"max":$max,"step":$step,"valuePath":"/data/rows/0/sales"},
                         {"id":"chart","component":"InsightChart_BarChart","labelField":"region",
                          "seriesFields":["sales"],"seriesLabels":["Sales"],"orientation":"vertical","variant":"grouped",
                          "title":"Regional sales chart","items":{"path":"/data/rows"}}],
                       "dataModel":{"data":{"rows":[{"region":"North","sales":$min},{"region":"South","sales":160}]}}
                     }}]}
                """.trimIndent()
                val edits = mutableListOf<WidgetInputChange>()
                val scene = ImageComposeScene(390, 480, Density(1f)) {
                    LittlePressWidgetSurface(bundle, themeMode = WidgetThemeMode.Light, onInputChange = { edits += it })
                }
                try {
                    scene.settle()
                    fun slider() = nodes(scene).single { it.config.contains(SemanticsActions.SetProgress) }
                    assertTrue(slider().config[SemanticsActions.SetProgress].action!!.invoke(position))
                    scene.settle()
                    val edit = edits.single()
                    assertEquals("/data/rows/0/sales", edit.valuePath)
                    assertEquals(chosen, edit.value.jsonPrimitive.content, "Step $step from $min")
                    assertEquals(chosen, slider().config[SemanticsProperties.StateDescription])
                    val descriptions = nodes(scene).flatMap { it.spoken() }
                    val chartValue = chosen.replace('-', '−')
                    assertTrue(descriptions.any { "North: Sales $chartValue; South: Sales 160" in it }, descriptions.toString())
                } finally {
                    scene.close()
                }
            }
        }
    }

    @Test fun aRefusedSubmitFocusesTheFirstFailingControlOfEveryType() {
        failing.forEach { (control, name) ->
            EventQueue.invokeAndWait {
                val scene = renderInteractive(form(control))
                try {
                    scene.settle()
                    scene.tap(nodes(scene).first { "Register" in it.spoken() })
                    scene.settle()
                    val focused = nodes(scene).filter { it.config.getOrNull(SemanticsProperties.Focused) == true }
                    assertEquals(1, focused.size, "${control.component}: ${focused.map { it.spoken() }}")
                    assertTrue(name in focused.single().spoken(), "${control.component}: ${focused.single().spoken()}")
                } finally { scene.close() }
            }
        }
    }

    @Test fun everyControlIsNamedByItsLabelAndTheDrawnLabelIsNotReadAgain() {
        EventQueue.invokeAndWait {
            val scene = renderInteractive(form(*failing.map { it.first }.distinctBy { it.component }.toTypedArray()))
            try {
                scene.settle()
                val all = nodes(scene)
                listOf("Display name, required", "Session, required", "I agree to the terms, required", "Seats, required").forEach { name ->
                    val named = all.filter { name in it.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty() }
                    assertEquals(1, named.size, name)
                    // The name sits on the control itself, the node a screen reader stops on.
                    assertTrue(named.single().config.contains(SemanticsProperties.Focused), name)
                }
                // The text field keeps its value as editable text next to the name.
                val field = all.single { it.config.contains(SemanticsProperties.EditableText) }
                assertEquals(listOf("Display name, required"), field.config.getOrNull(SemanticsProperties.ContentDescription))
                // The choice group's legend is read once, without the drawn `*`.
                assertEquals(1, all.count { "Format, required" in it.spoken() })
                assertTrue(all.none { spoken -> spoken.spoken().any { it.trimEnd().endsWith("*") } },
                    all.flatMap { it.spoken() }.toString())
            } finally { scene.close() }
        }
    }
}
