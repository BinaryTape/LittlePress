package ai.littlepress.preview

import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import ai.littlepress.sdk.compose.a2ui.StaticA2uiSurface
import ai.littlepress.sdk.compose.a2ui.WidgetThemeMode
import ai.littlepress.sdk.export.*
import ai.littlepress.sdk.runtime.StaticSurfaceDecoder
import ai.littlepress.sdk.runtime.string
import androidx.compose.runtime.Composable
import androidx.compose.ui.ImageComposeScene
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.input.pointer.PointerButton
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.Density
import org.jetbrains.skia.EncodedImageFormat
import java.awt.EventQueue
import java.awt.image.BufferedImage
import java.io.ByteArrayInputStream
import java.io.File
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import javax.imageio.ImageIO
import kotlin.test.*
import kotlinx.serialization.json.*

/**
 * R7 (`docs/architecture/renderer-visual-contract.md`): the root of a composed row with a `tapAction` is one
 * button for its item, ending in a chevron; a `tapAction` anywhere else changes nothing.
 */
@OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
class RowTapTest {
    private fun bundle(components: String, data: String) = """
        {"surface_id":"rows","catalog":{"id":"base"},
         "protocol":{"version":"v1.0","schema":"agent_to_renderer","schema_commit":"05437cb7283a5f6e09eec4c4cd627d3f88072e48","media_type":"application/a2ui+json"},
         "messages":[{"version":"v1.0","createSurface":{"surfaceId":"rows","catalogId":"base","components":$components,"dataModel":{"data":$data}}}]}
    """.trimIndent()

    private fun tap(name: String) =
        ""","tapAction":{"event":{"name":"$name","context":{"id":{"path":"id"},"_littlepress":{"handler":"host","loadingBehavior":"component"}}}}"""

    /** A flight row (a horizontal stack with a stat) and a hotel card, each repeated by a template. */
    private fun rows(tappable: Boolean) = bundle("""[
        {"id":"root","component":"LPStack_Default","axis":"vertical","gap":"lg","children":["flights","hotels"]},
        {"id":"flights","component":"LPStack_Default","axis":"vertical","gap":"sm","children":{"componentId":"flight_row","path":"/data/flights"}},
        {"id":"flight_row","component":"LPStack_Default","axis":"horizontal","gap":"md","align":"center","justify":"between",
         "children":["flight_info","flight_price"],"accessibility":{"label":"Flight"}${if (tappable) tap("flight.select") else ""}},
        {"id":"flight_info","component":"LPStack_Default","axis":"vertical","gap":"xs","children":["flight_times","flight_detail"]},
        {"id":"flight_times","component":"LPText_Default","role":"body","text":{"path":"times"}},
        {"id":"flight_detail","component":"LPText_Default","role":"caption","text":{"path":"detail"}},
        {"id":"flight_price","component":"LPStat_Default","value":{"path":"price"},"label":"per person"},
        {"id":"hotels","component":"LPStack_Default","axis":"vertical","gap":"md","children":{"componentId":"hotel_card","path":"/data/hotels"}},
        {"id":"hotel_card","component":"LPCard_Default","padding":"compact","children":["hotel_name","hotel_meta"]${if (tappable) tap("hotel.open") else ""}},
        {"id":"hotel_name","component":"LPText_Default","role":"heading","text":{"path":"name"}},
        {"id":"hotel_meta","component":"LPMetaRow_Default","text":{"path":"meta"}}
    ]""", """{
        "flights":[{"id":"f1","times":"07:40 → 10:15","detail":"Direct · 2h 35m","price":"$129"},
                   {"id":"f2","times":"09:05 → 12:50","detail":"1 stop · 3h 45m","price":"$214"},
                   {"id":"f3","times":"13:20 → 15:55","detail":"Direct · 2h 35m","price":"$98"}],
        "hotels":[{"id":"h1","name":"Hanami Machiya Inn","meta":"4.6 · Gion"},{"id":"h2","name":"Karasuma Glass Hotel","meta":"4.3 · Shijo"}]}""")

    private class Host(private val outcome: () -> CompletionStage<ActionOutcome>) : WidgetActionHandler {
        val received = mutableListOf<WidgetAction>()
        override fun canHandle(action: WidgetAction) = true
        override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> {
            received += invocation.action
            return outcome()
        }
    }

    private class Scene(val scene: ImageComposeScene) {
        private var time = 0L
        fun settle(frames: Int = 30) = repeat(frames) { time += 50_000_000L; scene.render(time).close() }
        fun nodes(): List<SemanticsNode> = scene.semanticsOwners.flatMap { owner ->
            fun descendants(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::descendants)
            descendants(owner.rootSemanticsNode)
        }
        /** The unmerged tree: every component's own node, also inside a merged button. */
        fun parts(): List<SemanticsNode> = scene.semanticsOwners.flatMap { owner ->
            fun descendants(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::descendants)
            descendants(owner.unmergedRootSemanticsNode)
        }
        fun buttons() = nodes().filter { it.config.getOrNull(SemanticsProperties.Role) == Role.Button }
        fun tap(node: SemanticsNode) = tap(node.boundsInRoot.center)
        fun tap(at: Offset) {
            scene.sendPointerEvent(PointerEventType.Move, at)
            scene.sendPointerEvent(PointerEventType.Press, at, button = PointerButton.Primary)
            scene.sendPointerEvent(PointerEventType.Release, at, button = PointerButton.Primary)
            // Leave the row, so no hover or press indication is left in the next image.
            scene.sendPointerEvent(PointerEventType.Move, Offset(1f, 1f))
            settle()
        }
        fun png(): ByteArray { time += 50_000_000L; return scene.render(time).use { it.encodeToData(EncodedImageFormat.PNG)!!.bytes } }
    }

    private fun <T> withScene(content: @Composable () -> Unit, block: (Scene) -> T): T {
        var result: Result<T>? = null
        EventQueue.invokeAndWait {
            val scene = ImageComposeScene(390, 1000, Density(1f), content = content)
            result = runCatching { try { Scene(scene).also { it.settle() }.let(block) } finally { scene.close() } }
        }
        return result!!.getOrThrow()
    }

    private fun <T> interactive(source: String, host: WidgetActionHandler, block: (Scene) -> T) =
        withScene({ LittlePressWidgetSurface(source, themeMode = WidgetThemeMode.Light, actionHandler = host) }, block)

    private fun SemanticsNode.texts() = config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text }
    private fun SemanticsNode.disabled() = config.contains(SemanticsProperties.Disabled)

    private fun image(png: ByteArray): BufferedImage = ImageIO.read(ByteArrayInputStream(png))

    /** The darkest grey level inside [box]: ink in a row at full opacity, much lighter in a dimmed one. */
    private fun BufferedImage.darkest(box: Rect): Int {
        var darkest = 255
        for (x in box.left.toInt() until box.right.toInt()) for (y in box.top.toInt() until box.bottom.toInt()) {
            val rgb = getRGB(x, y)
            darkest = minOf(darkest, ((rgb shr 16 and 0xFF) + (rgb shr 8 and 0xFF) + (rgb and 0xFF)) / 3)
        }
        return darkest
    }

    private fun BufferedImage.crop(box: Rect): List<Int> = buildList {
        for (y in box.top.toInt() until box.bottom.toInt()) for (x in box.left.toInt() until box.right.toInt()) add(getRGB(x, y))
    }

    /** The 16 dp square [inset] dp before the right edge of [box], vertically centred on it. */
    private fun trailingMark(box: Rect, inset: Float) =
        Rect(box.right - inset - 16f, box.center.y - 8f, box.right - inset, box.center.y + 8f)

    private fun evidence(name: String, png: ByteArray) =
        File(System.getProperty("preview.evidence"), "row-tap/$name.png").apply { parentFile.mkdirs() }.writeBytes(png)

    @Test fun aTappableRowIsOneButtonNamedByItsOwnContentInReadingOrder() {
        interactive(rows(tappable = true), Host { CompletableFuture() }) { scene ->
            evidence("idle", scene.png())
            val buttons = scene.buttons()
            assertEquals(5, buttons.size, buttons.map { it.texts() }.toString())
            val flight = buttons.first()
            // Title first, then the stat's value and label, all in one merged node; no label of ours,
            // and the row's own `accessibility.label` does not replace its content.
            assertEquals(listOf("07:40 → 10:15", "Direct · 2h 35m", "$129", "per person"), flight.texts())
            assertNull(flight.config.getOrNull(SemanticsProperties.ContentDescription))
            assertTrue(flight.config.contains(SemanticsActions.OnClick))
            assertFalse(flight.disabled())
            // The stat is part of the button, not a second stop.
            assertEquals(1, scene.nodes().count { "$129" in it.texts() })
            val hotel = buttons[3]
            assertEquals(listOf("Hanami Machiya Inn", "4.6 · GION"), hotel.texts())
            assertNull(hotel.config.getOrNull(SemanticsProperties.ContentDescription))
            // A heading inside the row does not make the button a heading.
            assertFalse(hotel.config.contains(SemanticsProperties.Heading))
            // The whole row is the hit target: the button spans the row's full width.
            assertEquals(16f, flight.boundsInRoot.left, 0.5f)
            assertEquals(390f - 16f, flight.boundsInRoot.right, 0.5f)
        }
    }

    @Test fun aCompactTitleRowStatIsReadInsideTheRowsNameInOrder() {
        // R8 inside R7: a tappable hotel card whose first line is the name beside its price.
        val source = bundle("""[
            {"id":"root","component":"LPStack_Default","axis":"vertical","gap":"md","children":{"componentId":"card","path":"/data/hotels"}},
            {"id":"card","component":"LPCard_Default","padding":"compact","children":["head","meta"]${tap("hotel.open")}},
            {"id":"head","component":"LPStack_Default","axis":"horizontal","gap":"md","justify":"between","wrap":true,"children":["name","price"]},
            {"id":"name","component":"LPText_Default","role":"heading","text":{"path":"name"}},
            {"id":"price","component":"LPStat_Default","value":{"path":"price"},"unit":"USD","label":"Nightly"},
            {"id":"meta","component":"LPMetaRow_Default","text":{"path":"meta"}}
        ]""", """{"hotels":[{"id":"h1","name":"Hanami Machiya Inn","price":"148","meta":"4.6 · Gion"}]}""")
        interactive(source, Host { CompletableFuture() }) { scene ->
            val hotel = scene.buttons().single()
            // Name, then value and unit, then label, then the details; the stat is not a stop of its own.
            assertEquals(listOf("Hanami Machiya Inn", "148 USD", "Nightly", "4.6 · GION"), hotel.texts())
            assertNull(hotel.config.getOrNull(SemanticsProperties.ContentDescription))
            assertEquals(1, scene.nodes().count { "148 USD" in it.texts() })
            // Drawn compactly: the label shares the value's line.
            val (amount, label) = listOf("148 USD", "Nightly").map { text -> scene.parts().first { text in it.texts() }.boundsInRoot }
            assertTrue(label.left > amount.right && label.top < amount.bottom, "$amount / $label")
        }
    }

    @Test fun aChevronEndsTheRowAndTheContentMakesRoomForIt() {
        val plain = interactive(rows(tappable = false), Host { CompletableFuture() }) { scene ->
            scene.parts().first { "$129" in it.texts() }.boundsInRoot
        }
        interactive(rows(tappable = true), Host { CompletableFuture() }) { scene ->
            val png = image(scene.png())
            val (flight, hotel) = scene.buttons().let { it[0] to it[3] }
            // The chevron: a muted 16 dp mark at the row's trailing edge, inside a card's 12 dp padding.
            assertTrue(png.darkest(trailingMark(flight.boundsInRoot, 0f)) < 200)
            assertTrue(png.darkest(trailingMark(hotel.boundsInRoot, 12f)) < 200)
            // The stat now ends 16 dp of chevron plus a 12 dp gap earlier.
            assertEquals(plain.right - 28f, scene.parts().first { "$129" in it.texts() }.boundsInRoot.right, 1f)
        }
    }

    @Test fun activatingARowSendsItsItemAndOnlyThatRowRuns() {
        val host = Host { CompletableFuture() }
        interactive(rows(tappable = true), host) { scene ->
            val before = image(scene.png())
            val rowsBefore = scene.buttons().map { it.boundsInRoot }
            scene.tap(scene.buttons()[1])
            val action = host.received.single()
            assertEquals("flight.select", action.name)
            assertEquals("flight_row", action.componentId)
            assertEquals(buildJsonObject { put("id", "f2") }, action.payload)
            assertEquals("host", action.metadata.string("handler"))

            val png = scene.png().also { evidence("running", it) }
            val (first, second, third) = scene.buttons()
            // Only the tapped item runs, and it cannot be activated.
            assertTrue(second.disabled())
            assertTrue(listOf(first, third).none { it.disabled() })
            // It is drawn at 60% opacity; the other rows keep full ink.
            val after = image(png)
            assertTrue(before.darkest(second.boundsInRoot) < 90, "${before.darkest(second.boundsInRoot)}")
            assertTrue(after.darkest(second.boundsInRoot) > 100, "${after.darkest(second.boundsInRoot)}")
            assertEquals(before.darkest(first.boundsInRoot), after.darkest(first.boundsInRoot))
            // Its chevron is now a spinner in the same place; the other rows keep their chevron.
            val mark = trailingMark(second.boundsInRoot, 0f)
            assertTrue(after.darkest(mark) < 230)
            assertNotEquals(before.crop(mark), after.crop(mark))
            assertEquals(before.crop(trailingMark(first.boundsInRoot, 0f)), after.crop(trailingMark(first.boundsInRoot, 0f)))
            // No "Working…" line is drawn: no row moves and nothing outside the running row changes...
            assertEquals(rowsBefore, scene.buttons().map { it.boundsInRoot })
            val row = second.boundsInRoot
            assertEquals(before.crop(Rect(0f, 0f, 390f, row.top)), after.crop(Rect(0f, 0f, 390f, row.top)))
            assertEquals(before.crop(Rect(0f, row.bottom, 390f, 1000f)), after.crop(Rect(0f, row.bottom, 390f, 1000f)))
            // ...but a screen reader still hears it, as a live region outside the row's button.
            val working = scene.nodes().single { "Working…" in it.texts() }
            assertEquals(LiveRegionMode.Polite, working.config.getOrNull(SemanticsProperties.LiveRegion))
            assertTrue(scene.buttons().none { "Working…" in it.texts() })

            // A running row cannot be sent again; another row still can.
            scene.tap(second)
            assertEquals(1, host.received.size)
            scene.tap(third)
            assertEquals(listOf("f2", "f3"), host.received.map { it.payload["id"]!!.jsonPrimitive.content })
        }
    }

    @Test fun aFailedRowThatCannotRetryIsNotActivatableAndKeepsItsLook() {
        val host = Host { CompletableFuture.completedFuture(ActionOutcome.Failed("sold_out", "Sold out.", false)) }
        interactive(rows(tappable = true), host) { scene ->
            val box = scene.buttons()[1].boundsInRoot
            val next = scene.buttons()[2].boundsInRoot
            val before = image(scene.png())
            scene.tap(scene.buttons()[1])
            assertEquals(1, host.received.size)
            val png = scene.png().also { evidence("failed", it) }
            val failed = scene.buttons()[1]
            assertTrue(failed.disabled())
            assertTrue(scene.nodes().any { "Sold out." in it.texts() })
            // The failure message stays visible below the row and takes its place.
            assertTrue(scene.buttons()[2].boundsInRoot.top > next.top)
            // Chevron kept, no dimming: the row draws exactly as before it was tapped.
            assertEquals(box, failed.boundsInRoot)
            assertEquals(before.crop(box), image(png).crop(box))
            scene.tap(failed)
            assertEquals(1, host.received.size)
        }
    }

    /** The same layout, with `tapAction` only where R7 ignores it. */
    private fun ignored(withTap: Boolean): String {
        val t = if (withTap) tap("ignored") else ""
        return bundle("""[
            {"id":"root","component":"LPStack_Default","axis":"vertical","gap":"lg","children":["rows","outside_row","outside_card","items"]},
            {"id":"rows","component":"LPStack_Default","axis":"vertical","children":{"componentId":"row","path":"/data/items"}},
            {"id":"row","component":"LPStack_Default","axis":"horizontal","align":"center","children":["info","price"]},
            {"id":"info","component":"LPStack_Default","axis":"vertical","children":["name"]$t},
            {"id":"name","component":"LPText_Default","text":{"path":"name"}},
            {"id":"price","component":"LPStat_Default","value":{"path":"price"}},
            {"id":"outside_row","component":"LPStack_Default","axis":"horizontal","children":["outside_name"]${t.replace("{\"path\":\"id\"}", "\"x\"")}},
            {"id":"outside_name","component":"LPText_Default","text":"Outside a row"},
            {"id":"outside_card","component":"LPCard_Default","children":["card_name"]${t.replace("{\"path\":\"id\"}", "\"y\"")}},
            {"id":"card_name","component":"LPText_Default","text":"A plain card"},
            {"id":"items","component":"LPStack_Default","axis":"vertical","children":{"componentId":"item","path":"/data/items"}},
            {"id":"item","component":"LPText_Default","text":{"path":"name"}$t}
        ]""", """{"items":[{"id":"a","name":"Aurora","price":"$10"},{"id":"b","name":"Birch","price":"$20"}]}""")
    }

    @Test fun aTapActionOutsideAComposedRowRootChangesNothing() {
        val host = Host { CompletableFuture.completedFuture(ActionOutcome.Succeeded("Done.")) }
        val plain = interactive(ignored(withTap = false), host) { it.png() }
        interactive(ignored(withTap = true), host) { scene ->
            // A nested stack, a stack and a card outside a composed row, and a text row root: no button, no chevron.
            assertContentEquals(plain, scene.png())
            assertTrue(scene.buttons().isEmpty())
            listOf("Aurora", "Outside a row", "A plain card").forEach { text -> scene.tap(scene.nodes().first { text in it.texts() }) }
            assertTrue(host.received.isEmpty(), host.received.toString())
        }
    }

    @Test fun aReadOnlyPreviewDrawsATappableRowAsBefore() {
        // The read-only decoder drops actions (as for a list row), so the preview shows no chevron.
        fun preview(source: String) = withScene({ StaticA2uiSurface(StaticSurfaceDecoder.decode(source)) }) { it.png() }
        assertContentEquals(preview(rows(tappable = false)), preview(rows(tappable = true)))
        withScene({ StaticA2uiSurface(StaticSurfaceDecoder.decode(rows(tappable = true))) }) { scene ->
            assertTrue(scene.buttons().isEmpty())
        }
    }
}
