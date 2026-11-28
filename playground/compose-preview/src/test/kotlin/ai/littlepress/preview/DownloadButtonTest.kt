package ai.littlepress.preview

import ai.littlepress.sdk.compose.a2ui.LittlePressFileSaver
import ai.littlepress.sdk.compose.a2ui.LittlePressSaveResult
import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import ai.littlepress.sdk.compose.a2ui.StaticA2uiSurface
import ai.littlepress.sdk.compose.a2ui.StaticRenderContext
import ai.littlepress.sdk.compose.a2ui.WidgetThemeMode
import ai.littlepress.sdk.runtime.StaticSurfaceDecoder
import androidx.compose.ui.ImageComposeScene
import androidx.compose.ui.input.pointer.PointerButton
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.unit.Density
import kotlinx.coroutines.CompletableDeferred
import org.jetbrains.skia.EncodedImageFormat
import java.awt.EventQueue
import java.io.File
import kotlin.test.*
import kotlinx.serialization.json.*

/**
 * `LPDownload_Default` in an interactive answer: drawn only with a Host saver, disabled while the
 * answer streams, one save per tap with the shared bytes, and its messages on screen and for
 * screen readers. The bytes themselves are pinned by the SDK's `DownloadExportConformanceTest`.
 */
@OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
class DownloadButtonTest {
    private val catalogId = "https://littlepress.ai/catalogs/base"
    private val rows = buildJsonArray {
        add(buildJsonArray { add("city"); add("temp") })
        add(buildJsonArray { add("Kyoto"); add(12.5) })
        add(buildJsonArray { add("Oslo"); add(-4) })
    }

    private fun answer(answerState: String = "done", data: JsonElement = rows, locale: String? = null) = buildJsonObject {
        put("surface_id", "answer.download"); put("catalog", buildJsonObject { put("id", catalogId) })
        put("protocol", buildJsonObject {
            put("version", "v1.0"); put("schema", "agent_to_renderer")
            put("schema_commit", "05437cb7283a5f6e09eec4c4cd627d3f88072e48"); put("media_type", "application/a2ui+json")
        })
        put("messages", buildJsonArray { add(buildJsonObject {
            put("version", "v1.0")
            put("createSurface", buildJsonObject {
                put("surfaceId", "answer.download"); put("catalogId", catalogId)
                if (locale != null) put("metadata", buildJsonObject {
                    put("extensions", buildJsonObject { put("littlepress", buildJsonObject { put("locale", locale) }) })
                })
                put("components", buildJsonArray {
                    add(buildJsonObject {
                        put("id", "root"); put("component", "LPStack_Default"); put("axis", "vertical"); put("gap", "md")
                        put("align", "stretch"); put("justify", "start"); put("wrap", false)
                        put("children", buildJsonArray { add("heading"); add("body"); add("download") })
                    })
                    add(buildJsonObject {
                        put("id", "heading"); put("component", "LPRichText_Default"); put("role", "heading"); put("headingLevel", 2)
                        put("content", buildJsonArray { add(buildJsonObject { put("text", "Temperatures this morning") }) })
                    })
                    add(buildJsonObject {
                        put("id", "body"); put("component", "LPRichText_Default"); put("role", "body")
                        put("content", buildJsonArray { add(buildJsonObject { put("text", "Kyoto is mild at 12.5 °C; Oslo is below freezing at −4 °C.") }) })
                    })
                    add(buildJsonObject {
                        put("id", "download"); put("component", "LPDownload_Default")
                        put("data", buildJsonObject { put("path", "/data/temps") })
                        put("format", "csv"); put("filename", "scores"); put("label", "Download the table")
                    })
                })
                put("dataModel", buildJsonObject {
                    put("data", buildJsonObject { put("temps", data) })
                    put("runtimeState", buildJsonObject { put("answerState", answerState) })
                })
            })
        }) })
    }.toString()

    private class Call(val name: String, val mime: String, val bytes: ByteArray)

    /** Records every call and answers each with what [answer] returns or throws. */
    private class RecordingSaver(val answer: suspend (Int) -> LittlePressSaveResult) : LittlePressFileSaver {
        val calls = mutableListOf<Call>()
        override suspend fun saveFile(name: String, mime: String, bytes: ByteArray): LittlePressSaveResult {
            calls += Call(name, mime, bytes)
            return answer(calls.size)
        }
    }

    private fun nodes(scene: ImageComposeScene): List<SemanticsNode> = scene.semanticsOwners.flatMap { owner ->
        fun descendants(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::descendants)
        descendants(owner.rootSemanticsNode)
    }

    private fun SemanticsNode.spoken(): List<String> =
        config.getOrNull(SemanticsProperties.ContentDescription).orEmpty() +
            config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text }

    private fun ImageComposeScene.button(): SemanticsNode? =
        nodes(this).firstOrNull { "Download the table" in it.spoken() && it.config.getOrNull(SemanticsProperties.Role) == Role.Button }

    private fun ImageComposeScene.spokenText(): List<String> = nodes(this).flatMap { it.spoken() }

    /** Renders [bundle] with [saver] and hands the scene to [block] on the UI thread. */
    private fun withAnswer(bundle: String, saver: LittlePressFileSaver?, block: Driver.() -> Unit) {
        EventQueue.invokeAndWait {
            val scene = ImageComposeScene(440, 700, Density(1f)) {
                LittlePressWidgetSurface(bundle, themeMode = WidgetThemeMode.Light, saveFile = saver)
            }
            try { Driver(scene).apply { frames(6) }.block() } finally { scene.close() }
        }
    }

    private class Driver(val scene: ImageComposeScene) {
        private var time = 0L
        fun frames(count: Int = 1) = repeat(count) { time += 50_000_000L; scene.render(time).close() }

        fun tap(node: SemanticsNode) {
            val center = node.boundsInRoot.center
            scene.sendPointerEvent(PointerEventType.Move, center)
            scene.sendPointerEvent(PointerEventType.Press, center, button = PointerButton.Primary)
            scene.sendPointerEvent(PointerEventType.Release, center, button = PointerButton.Primary)
            frames()
        }

        /** The export runs off the UI thread; keep drawing frames until [condition] holds. */
        fun until(what: String, condition: () -> Boolean) {
            val deadline = System.nanoTime() + 10_000_000_000L
            while (!condition()) {
                check(System.nanoTime() < deadline) { "Timed out waiting for $what" }
                frames()
                Thread.sleep(5)
            }
        }
    }

    @Test fun theButtonIsNamedByItsLabelAndDisabledWhileTheAnswerStreams() {
        val saver = RecordingSaver { LittlePressSaveResult.Saved }
        withAnswer(answer(), saver) {
            val button = assertNotNull(scene.button(), scene.spokenText().toString())
            assertFalse(button.config.contains(SemanticsProperties.Disabled))
            assertNotNull(button.config.getOrNull(SemanticsActions.OnClick))
            assertTrue(button.boundsInRoot.height >= 48f, "${button.boundsInRoot}")
        }
        withAnswer(answer(answerState = "streaming"), saver) {
            val button = assertNotNull(scene.button())
            assertTrue(button.config.contains(SemanticsProperties.Disabled))
            tap(button)
            frames(4)
        }
        assertTrue(saver.calls.isEmpty())
    }

    @Test fun withoutASaverNothingIsDrawn() {
        withAnswer(answer(), saver = null) {
            val spoken = scene.spokenText()
            assertTrue("Temperatures this morning" in spoken, spoken.toString())
            assertTrue(spoken.none { "Download" in it }, spoken.toString())
        }
    }

    @Test fun aTapSavesTheSharedBytesOnceAndAnnouncesTheFile() {
        val gate = CompletableDeferred<LittlePressSaveResult>()
        val saver = RecordingSaver { if (it == 1) gate.await() else LittlePressSaveResult.Saved }
        withAnswer(answer(), saver) {
            val button = scene.button()!!
            tap(button)
            until("the save") { saver.calls.isNotEmpty() }
            // While the Host's dialog is open, further taps do nothing.
            tap(button); tap(button)
            frames(4)
            assertEquals(1, saver.calls.size)
            assertTrue(scene.button()!!.config.contains(SemanticsProperties.Disabled))
            val call = saver.calls.single()
            assertEquals("scores.csv", call.name)
            assertEquals("text/csv;charset=utf-8", call.mime)
            assertContentEquals("﻿city,temp\r\nKyoto,12.5\r\nOslo,-4\r\n".encodeToByteArray(), call.bytes)

            gate.complete(LittlePressSaveResult.Saved)
            until("the announcement") { nodes(scene).any { "Saved scores.csv" in it.spoken() } }
            val announcement = nodes(scene).first { "Saved scores.csv" in it.spoken() }
            assertEquals(LiveRegionMode.Polite, announcement.config.getOrNull(SemanticsProperties.LiveRegion))
            assertFalse(scene.button()!!.config.contains(SemanticsProperties.Disabled))
            // The next tap starts another save.
            tap(scene.button()!!)
            until("the second save") { saver.calls.size == 2 }
        }
    }

    @Test fun aCancelledSaveGoesBackToIdleWithNoMessage() {
        val saver = RecordingSaver { LittlePressSaveResult.Cancelled }
        withAnswer(answer(), saver) {
            tap(scene.button()!!)
            until("the save") { saver.calls.isNotEmpty() && !scene.button()!!.config.contains(SemanticsProperties.Disabled) }
            frames(4)
            val spoken = scene.spokenText()
            assertTrue(spoken.none { "Saved" in it || "couldn't" in it || "can't" in it }, spoken.toString())
        }
    }

    @Test fun aFailedSaveIsShownAndAnnouncedThenClearedByTheNextTap() {
        val saver = RecordingSaver { if (it == 1) error("disk full") else LittlePressSaveResult.Cancelled }
        withAnswer(answer(), saver) {
            tap(scene.button()!!)
            val message = "The file couldn't be saved. Try again."
            until("the error") { nodes(scene).any { message in it.spoken() } }
            val error = nodes(scene).first { message in it.spoken() }
            assertEquals(LiveRegionMode.Polite, error.config.getOrNull(SemanticsProperties.LiveRegion))
            assertTrue(scene.spokenText().none { "disk full" in it })
            tap(scene.button()!!)
            until("the second save") { saver.calls.size == 2 && !scene.button()!!.config.contains(SemanticsProperties.Disabled) }
            frames(2)
            assertTrue(scene.spokenText().none { message in it })
        }
    }

    @Test fun dataOverOneMegabyteIsRefusedWithoutCallingTheHost() {
        val big = buildJsonArray {
            add(buildJsonArray { add("note") })
            repeat(1100) { add(buildJsonArray { add("a".repeat(1000)) }) }
        }
        val saver = RecordingSaver { LittlePressSaveResult.Saved }
        withAnswer(answer(data = big), saver) {
            tap(scene.button()!!)
            until("the refusal") { scene.spokenText().any { it == "This file is larger than 1 MB, so it can't be saved." } }
        }
        assertTrue(saver.calls.isEmpty())
    }

    @Test fun dataThatIsNotATableIsRefusedInChineseForAChineseAnswer() {
        val saver = RecordingSaver { LittlePressSaveResult.Saved }
        withAnswer(answer(data = buildJsonObject { put("a", 1) }, locale = "zh-CN"), saver) {
            tap(scene.button()!!)
            until("the refusal") { scene.spokenText().any { it == "这份数据无法保存为文件。" } }
        }
        assertTrue(saver.calls.isEmpty())
    }

    /** The answer as a reader sees it (light theme), and as the read-only preview worker draws it. */
    @Test fun theAnswerDrawsTheButtonInTheAppAndInThePreview() {
        val output = File(System.getProperty("preview.evidence"), "download").apply { mkdirs() }
        withAnswer(answer(), RecordingSaver { LittlePressSaveResult.Saved }) {
            val png = scene.render(2_000_000_000L).use { checkNotNull(it.encodeToData(EncodedImageFormat.PNG)).bytes }
            File(output, "compose-answer.png").writeBytes(png)
        }
        val surface = StaticSurfaceDecoder.decode(answer())
        // Read only, the button is drawn and named but cannot be tapped.
        EventQueue.invokeAndWait {
            val scene = ImageComposeScene(440, 700, Density(1f)) {
                StaticA2uiSurface(surface, context = StaticRenderContext().also { it.saveFile = RecordingSaver { LittlePressSaveResult.Saved } })
            }
            try {
                scene.render().close()
                val button = assertNotNull(scene.button())
                assertEquals("Read only preview", button.config.getOrNull(SemanticsProperties.StateDescription))
                assertNull(button.config.getOrNull(SemanticsActions.OnClick))
            } finally { scene.close() }
        }
        lateinit var png: PreviewPng
        EventQueue.invokeAndWait { png = PreviewRenderer().render(PreviewRequest(surface, 440, 700, 2)) }
        assertFalse(png.diagnostics.any { it.startsWith("unsupported_") }, png.diagnostics.toString())
        File(output, "compose-preview-answer.png").writeBytes(png.bytes)
    }
}
