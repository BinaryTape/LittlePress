package ai.littlepress.preview

import ai.littlepress.sdk.compose.a2ui.StaticA2uiSurface
import ai.littlepress.sdk.compose.a2ui.StaticRenderContext
import ai.littlepress.sdk.runtime.*
import androidx.compose.ui.ImageComposeScene
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import java.awt.EventQueue
import java.io.ByteArrayInputStream
import java.io.File
import javax.imageio.ImageIO
import kotlin.test.*
import kotlinx.serialization.json.*

class IconAndValueTest {
    private val slots = listOf(
        Triple("lp.list-row", "LPListRow_Default", "leadingIcon"),
        Triple("lp.button", "LPButton_Default", "leadingIcon"),
        Triple("lp.button", "LPButton_Default", "trailingIcon"),
        Triple("lp.meta-row", "LPMetaRow_Default", "leadingIcon"),
        Triple("lp.input-field", "LPInputField_Default", "leadingIcon"),
        Triple("lp.icon", "LPIcon_Default", "name"),
    )

    private fun iconSurface(component: String, field: String, icon: JsonElement): StaticSurface {
        val props = buildJsonObject {
            put("id", "root"); put("component", component)
            put("label", "Prepared value"); put("title", "Prepared value"); put("text", "Prepared value")
            put("value", "Read only"); put("intent", "accent"); put(field, icon)
        }
        return decode(listOf(props), buildJsonObject { put("icon", "clock") })
    }

    /** [mode] is the surface's `mode` hint, as a Host bundle carries it; none follows the light theme here. */
    private fun decode(components: List<JsonObject>, data: JsonObject, mode: String? = null): StaticSurface = StaticSurfaceDecoder.decode(buildJsonObject {
        put("surface_id", "icons"); put("catalog", buildJsonObject { put("id", "base") })
        put("protocol", buildJsonObject {
            put("version", "v1.0"); put("schema", "agent_to_renderer")
            put("schema_commit", "05437cb7283a5f6e09eec4c4cd627d3f88072e48"); put("media_type", "application/a2ui+json")
        })
        put("messages", buildJsonArray { add(buildJsonObject {
            put("version", "v1.0"); put("createSurface", buildJsonObject {
                put("surfaceId", "icons"); put("catalogId", "base")
                if (mode != null) put("metadata", buildJsonObject {
                    put("extensions", buildJsonObject { put("littlepress", buildJsonObject { put("mode", mode) }) })
                })
                put("components", JsonArray(components)); put("dataModel", data)
            })
        }) })
    }.toString())

    private fun render(surface: StaticSurface): PreviewPng {
        lateinit var png: PreviewPng
        EventQueue.invokeAndWait {
            png = PreviewRenderer().render(PreviewRequest(surface, 320, 1000, 1))
        }
        return png
    }

    private fun toneSurface(component: String, tone: JsonElement, leadingIcon: String? = null): StaticSurface =
        decode(listOf(buildJsonObject {
            put("id", "root"); put("component", component); put("label", "Status"); put("name", "plane")
            put("size", "md"); put("decorative", true); put("tone", tone)
            if (leadingIcon != null) put("leadingIcon", leadingIcon)
        }), buildJsonObject { put("status_tone", "warning") })

    private val boundTone = buildJsonObject { put("path", "/status_tone") }

    @Test fun aChipPaintsTheIconAndColourOfTheToneItResolves() {
        fun chip(tone: JsonElement, icon: String? = null) = render(toneSurface("LPChip_Default", tone, icon)).bytes
        // The compilers no longer write a chip's default icon, so the drawing code adds it: a
        // chip without one must paint exactly what an author's matching icon paints.
        assertContentEquals(chip(JsonPrimitive("positive"), "circle-check"), chip(JsonPrimitive("positive")))
        assertContentEquals(chip(JsonPrimitive("warning"), "triangle-alert"), chip(JsonPrimitive("warning")))
        // A bound tone paints as the value it resolves to, and a value outside the list as default.
        assertContentEquals(chip(JsonPrimitive("warning")), chip(boundTone))
        assertContentEquals(chip(JsonPrimitive("default")), chip(JsonPrimitive("success")))
        assertFalse(chip(JsonPrimitive("positive")).contentEquals(chip(boundTone)))
    }

    @Test fun anIconPaintsTheColourOfTheToneItResolves() {
        fun icon(tone: JsonElement) = render(toneSurface("LPIcon_Default", tone)).bytes
        assertContentEquals(icon(JsonPrimitive("warning")), icon(boundTone))
        // Neither the chip's old `neutral` nor a success alias is an icon tone: both paint as default.
        assertContentEquals(icon(JsonPrimitive("default")), icon(JsonPrimitive("neutral")))
        assertContentEquals(icon(JsonPrimitive("default")), icon(JsonPrimitive("success")))
        assertFalse(icon(JsonPrimitive("default")).contentEquals(icon(boundTone)))
    }

    /** Every exact colour a surface paints at twice the density, so stroke and glyph cores keep their colour. */
    private fun paints(components: List<JsonObject>, mode: String): Set<Int> {
        val data = buildJsonObject { put("data", buildJsonObject { put("email", "ana@example.com") }) }
        lateinit var png: PreviewPng
        EventQueue.invokeAndWait { png = PreviewRenderer(emptyList()).render(PreviewRequest(decode(components, data, mode), 320, 1000, 2)) }
        val image = ImageIO.read(ByteArrayInputStream(png.bytes))
        return buildSet { for (y in 0 until image.height) for (x in 0 until image.width) add(image.getRGB(x, y) and 0xFFFFFF) }
    }

    @Test fun wordsAndIconsOnADarkSurfacePaintTheDarkToneColours() {
        // Web `--tone-*-text`: a dark surface lightens the tone of icons, the danger button's words,
        // a field error and its required mark; the light-mode colours, about 2:1 there, must not appear.
        val light = mapOf("info" to 0x174A91, "positive" to 0x175B37, "warning" to 0x754006, "danger" to 0x8F1B13)
        val dark = mapOf("info" to 0xA8C7FA, "positive" to 0x8FD6B0, "warning" to 0xF6BD72, "danger" to 0xFFB4AB)
        val icons = light.keys.map { tone -> buildJsonObject {
            put("id", "root"); put("component", "LPIcon_Default"); put("name", "circle"); put("size", "lg"); put("tone", tone); put("decorative", true)
        } to tone }
        val button = buildJsonObject { put("id", "root"); put("component", "LPButton_Default"); put("label", "Cancel order"); put("intent", "danger") }
        val field = buildJsonObject {
            put("id", "root"); put("component", "LPInputField_Default"); put("label", "Email"); put("valuePath", "/data/email")
            put("required", true); put("error", "This email is already registered")
        }
        for ((component, tone) in icons + listOf(button to "danger", field to "danger")) {
            val name = "${component.getValue("component")} ${tone}"
            val onLight = paints(listOf(component), "light")
            val onDark = paints(listOf(component), "dark")
            assertTrue(light.getValue(tone) in onLight, "$name: light colour on a light surface")
            assertTrue(dark.getValue(tone) in onDark, "$name: dark colour on a dark surface")
            assertFalse(light.getValue(tone) in onDark, "$name: light colour on a dark surface")
            assertFalse(dark.getValue(tone) in onLight, "$name: dark colour on a light surface")
        }
        // A chip stays a light pill in every mode: dark-red words on a light background.
        val chip = buildJsonObject { put("id", "root"); put("component", "LPChip_Default"); put("label", "Payment failed"); put("tone", "danger") }
        val chipOnDark = paints(listOf(chip), "dark")
        assertTrue(0x8F1B13 in chipOnDark && 0xFFF0EE in chipOnDark, "a danger chip keeps its light pill on a dark surface")
        assertFalse(0xFFB4AB in chipOnDark, "a danger chip keeps its dark-red words on a dark surface")
    }

    @Test fun aKickerIsMutedOnlyForTheDefaultTone() {
        fun kicker(tone: String) = render(toneSurface("LPKicker_Default", JsonPrimitive(tone))).bytes
        // `default` is the muted kicker; `accent` paints in the accent colour.
        assertFalse(kicker("default").contentEquals(kicker("accent")))
        // The renderers no longer recognise the old name `plain` (the compilers translate it before
        // A2UI exists), so it paints like any other value: in the accent colour.
        assertContentEquals(kicker("accent"), kicker("plain"))
    }

    @Test fun canonicalAndWireIconSlotsPaintGlyphsAndResolveBindings() {
        slots.forEach { (canonical, wire, field) -> listOf(canonical, wire).forEach { component ->
            val clock = render(iconSurface(component, field, JsonPrimitive("clock")))
            val check = render(iconSurface(component, field, JsonPrimitive("check")))
            val bound = render(iconSurface(component, field, buildJsonObject { put("path", "/icon") }))
            assertTrue(clock.diagnostics.isEmpty(), "$component/$field: ${clock.diagnostics}")
            assertContentEquals(clock.bytes, bound.bytes, "$component/$field must resolve its icon binding")
            val a = ImageIO.read(ByteArrayInputStream(clock.bytes))
            val b = ImageIO.read(ByteArrayInputStream(check.bytes))
            assertEquals(a.width, b.width); assertEquals(a.height, b.height)
            var difference = 0
            for (y in 0 until a.height) for (x in 0 until a.width) if (a.getRGB(x, y) != b.getRGB(x, y)) difference++
            assertTrue(difference > 10, "$component/$field must paint the actual registered glyph")
        } }
    }

    @Test fun unknownOrNullDeclaredIconSlotsCannotSilentlyDisappear() {
        slots.forEach { (_, wire, field) -> listOf(JsonPrimitive("not-registered"), JsonNull).forEach { icon ->
            val png = render(iconSurface(wire, field, icon))
            assertTrue(png.diagnostics.any { it.startsWith("unsupported_icon: root:") }, "$wire/$field: ${png.diagnostics}")
        } }
    }

    @Test fun repeatIconsKeepItemBindingsAndDrawWithoutAnExtension() {
        val items = listOf("calendar-clock", "hospital", "arrow-right")
        val surface = decode(listOf(
            buildJsonObject {
                put("id", "root"); put("component", "LPStack_Default"); put("axis", "vertical")
                put("children", buildJsonObject { put("componentId", "row"); put("path", "/items") })
            },
            buildJsonObject {
                put("id", "row"); put("component", "LPListRow_Default")
                for (field in listOf("itemId", "title", "leadingIcon")) put(field, buildJsonObject {
                    put("path", when (field) { "itemId" -> "id"; "leadingIcon" -> "icon"; else -> field })
                })
            },
        ), buildJsonObject { put("items", buildJsonArray {
            items.forEachIndexed { index, icon -> add(buildJsonObject {
                put("id", "item-$index"); put("title", "Item $index"); put("icon", icon)
            }) }
        }) })
        assertEquals(items, surface.root.children.map { it.props.text("leadingIcon") })
        assertEquals(3, surface.root.children.map { it.id }.distinct().size)
        // Foundation draws every Lucide name itself.
        assertTrue(render(surface).diagnostics.isEmpty())
        items.forEach { icon ->
            assertTrue(render(iconSurface("LPButton_Default", "trailingIcon", JsonPrimitive(icon))).diagnostics.isEmpty())
        }
    }

    @OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
    @Test fun longAmountsStayWholeAndContainersReflowBeforeSplittingDigits() {
        // These values are Latin digits, so (unlike the CJK path above) they render in whatever
        // Latin font the host JVM resolves by default -- PreviewFonts only supplies a CJK family.
        // On Linux that is DejaVu Sans, which is measurably wider than the macOS system font this
        // test was tuned against, so the same widths/wrap assertions are not portable. Skip on
        // Linux CI rather than assert against a font metric this module does not control; macOS
        // (local dev and the `apple` CI job) still runs it.
        org.junit.Assume.assumeTrue(
            "Host-font text measurement is only stable on macOS; see comment above",
            System.getProperty("os.name").contains("Mac"),
        )
        val amounts = listOf("\$3,888", "\$349.92", "\$4,237.92")
        val longAmounts = listOf("\$4,237,923,456.78", "\$987,654,321.09", "\$123,456,789.00")
        for (width in listOf(320, 427, 640)) for (values in listOf(amounts, longAmounts)) {
            val stats = values.mapIndexed { index, value -> StaticNode("stat-$index", "LPStat_Default",
                buildJsonObject { put("value", value); put("label", "Amount $index") }, emptyList()) }
            val containers = listOf(
                StaticNode("grid", "LPGrid_Default", buildJsonObject { put("columns", 3); put("minItemWidth", "compact"); put("gap", "md") }, stats),
                StaticNode("row", "LPStack_Default", buildJsonObject { put("axis", "horizontal"); put("gap", "md"); put("wrap", false) }, stats),
                StaticNode("metrics", "MetricStrip_MetricRow", buildJsonObject { put("items", buildJsonArray {
                    values.forEachIndexed { index, value -> add(buildJsonObject { put("value", value); put("label", "Amount $index") }) }
                }) }, emptyList()),
            )
            for (container in containers) EventQueue.invokeAndWait {
                val surface = StaticSurface(container, emptyList())
                val scene = ImageComposeScene(width, 1200, Density(1f)) {
                    StaticA2uiSurface(surface)
                }
                try {
                    scene.render().close()
                    fun descendants(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::descendants)
                    val nodes = scene.semanticsOwners.flatMap { descendants(it.rootSemanticsNode) }
                    val found = mutableMapOf<String, Float>()
                    for (node in nodes) {
                        if (!node.config.contains(SemanticsActions.GetTextLayoutResult)) continue
                        val results = mutableListOf<TextLayoutResult>()
                        node.config[SemanticsActions.GetTextLayoutResult].action?.invoke(results)
                        results.filter { it.layoutInput.text.text in values }.forEach { layout ->
                            val value = layout.layoutInput.text.text
                            assertEquals(1, layout.lineCount, "$width/${container.id}: $value")
                            assertFalse(layout.hasVisualOverflow, "$width/${container.id} must not clip $value")
                            assertTrue(layout.getLineRight(0) <= layout.size.width + 1f, "$width/${container.id}: $value")
                            found[value] = node.boundsInRoot.top
                        }
                    }
                    assertEquals(values.toSet(), found.keys)
                    if (width == 320 && values == longAmounts) assertTrue(found.values.distinct().size > 1, "Whole amount containers must reflow")
                } finally { scene.close() }
                val png = PreviewRenderer().render(PreviewRequest(surface, width, 1000, 1))
                assertTrue(png.diagnostics.isEmpty(), png.diagnostics.toString())
                File(System.getProperty("preview.evidence"), "amounts/${container.id}-$width-${if (values == amounts) "normal" else "long"}.png")
                    .apply { parentFile.mkdirs() }.writeBytes(png.bytes)
            }
        }
    }
}
