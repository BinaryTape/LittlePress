package ai.littlepress.demo

import ai.littlepress.sdk.aegis.AegisCancellation
import ai.littlepress.sdk.compose.a2ui.LittlePressSurfaceStream
import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.SurfaceStreamResult
import ai.littlepress.sdk.runtime.WidgetSurfaceDecoder
import java.io.File
import java.util.Base64
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Every packaged Answer recording and Report document, in both languages, read the way the demo
 * pages read them. The iOS demo's `PlaygroundSampleTests.swift` checks the same files.
 */
class PlaygroundSamplesTest {
    // Unit tests run in the module directory, so the packaged files are read where they are kept.
    private val samples = PlaygroundSamples { path -> File("src/main/assets", path).readText() }
    private val languages = listOf("en", "zh")

    @Test
    fun everyAnswerRecordingStreamsToAFinishedAnswer() {
        val entries = samples.answerSamples()
        assertEquals(
            listOf(
                "loan-interactive",
                "booking-form",
                "mortgage",
                "dedupe",
                "compound",
                "appblock-counter",
                "appblock-host-image",
                "appblock-layered-sketch",
                "appblock-physics-canvas",
                "appblock-scene3d-graph",
                "appblock-cinematic-world",
                "appblock-cinematic-galaxy",
            ),
            entries.map { it.id },
        )
        for (entry in entries) for (language in languages) {
            val label = "${entry.id}.$language"
            val events = samples.answerEvents(entry.id, language)
            val first = events.first()
            assertTrue("$label does not start with a snapshot", first is AnswerStreamEvent.Snapshot)
            assertTrue("$label should include intermediate progress and a final event", events.size >= 5)

            val stream = LittlePressSurfaceStream()
            assertEquals(label, SurfaceStreamResult.Applied(1), stream.snapshot(first.json))
            assertEquals(label, "streaming", stream.shown?.answerState)
            assertEquals("$label snapshot", emptyList<Any>(), stream.shown?.surface?.diagnostics)
            events.drop(1).forEachIndexed { index, event ->
                val result = when (event) {
                    is AnswerStreamEvent.Snapshot -> {
                        assertTrue("$label: an extra snapshot brings a program", event.scripts.isNotEmpty())
                        stream.snapshot(event.json)
                    }
                    is AnswerStreamEvent.Update -> stream.update(event.json)
                }
                assertTrue("$label: event $index was not applied", result is SurfaceStreamResult.Applied)
                // Every step of the answer compiles to components the renderer draws as they are.
                assertEquals("$label update $index", emptyList<Any>(), stream.shown?.surface?.diagnostics)
            }
            val shown = checkNotNull(stream.shown) { label }
            assertEquals(label, "done", shown.answerState)
            assertTrue("$label has too few blocks", shown.surface.root.children.size > 2)
            assertTrue(label, text(shown.surface.root).isNotBlank())
        }
    }

    /** The playback the page uses, all at once: nothing refused and the answer done. */
    @Test
    fun playbackAppliesEveryEvent() {
        val events = samples.answerEvents("mortgage", "en")
        val playback = AnswerPlayback(events).apply { applyAll() }
        assertTrue(playback.done)
        assertFalse(playback.playing)
        assertEquals(emptyList<String>(), playback.refused)
        assertEquals(events.size, playback.snapshots + playback.updates)
        assertTrue(playback.status(chinese = false), playback.status(chinese = false).endsWith(" · done"))
        assertTrue(playback.status(chinese = true), playback.status(chinese = true).startsWith("第 ${playback.stream.revision} 版 · 1 次快照"))
        assertTrue(text(checkNotNull(playback.stream.shown).surface.root).contains("Equal payments or equal principal?"))
    }

    @Test
    fun scriptBytesBelongToThisPlaybackAndStopReleasesThem() {
        val events = samples.answerEvents("appblock-counter", "en")
        val source = events.filterIsInstance<AnswerStreamEvent.Snapshot>()
            .flatMap { it.scripts.entries }.single()
        val playback = AnswerPlayback(events)
        fun read(owner: AnswerPlayback) = owner.scriptReader.read(source.key, 1_048_576, AegisCancellation())
            .toCompletableFuture()
        assertTrue(runCatching { read(playback).get(3, TimeUnit.SECONDS) }.isFailure)
        playback.applyAll()
        assertArrayEquals(Base64.getDecoder().decode(source.value), read(playback).get(3, TimeUnit.SECONDS))
        playback.stop()
        assertTrue(runCatching { read(playback).get(3, TimeUnit.SECONDS) }.isFailure)
    }

    /** Play applies the first event at once and the rest one at a time; Stop keeps what was drawn. */
    @Test
    fun playingStopsWhereItIs() = runBlocking {
        val events = samples.answerEvents("compound", "zh")
        val playback = AnswerPlayback(events)
        playback.play(this)
        delay(AnswerPlayback.INTERVAL_MS * 2 + AnswerPlayback.INTERVAL_MS / 2)
        playback.stop()
        assertFalse(playback.playing)
        assertFalse(playback.done)
        assertEquals(1, playback.snapshots)
        assertTrue("${playback.updates} updates", playback.updates in 1 until events.size - 1)
        assertNotNull(playback.stream.shown)
    }

    @Test
    fun everyReportSectionPointsAtAHeadingInItsBody() {
        val entries = samples.reportSamples()
        assertEquals(listOf("field-ops-1", "marketing-profit-conflict"), entries.map { it.id })
        for (entry in entries) for (language in languages) {
            val label = "${entry.id}.$language"
            val report = samples.report(entry.id, language)
            assertTrue(label, report.title.isNotBlank())
            assertTrue(label, !report.question.isNullOrBlank())
            assertTrue(label, report.sections.isNotEmpty())
            val widget = WidgetSurfaceDecoder.decode(report.bodyJson)
            assertEquals(label, emptyList<Any>(), widget.surface.diagnostics)
            for (section in report.sections) {
                val heading = checkNotNull(find(widget.surface.root, section.componentId)) { "$label ${section.id}" }
                // The page finds a section by this text among the headings the SDK draws.
                assertEquals("$label ${section.id}", section.title, heading.props.string("text"))
                assertTrue("$label ${section.id}", heading.props.string("role") in setOf("display", "headline", "title", "heading"))
            }
            assertEquals(label, report.sections.size, report.sections.map { it.componentId }.toSet().size)
        }
    }

    private fun find(node: StaticNode, id: String): StaticNode? =
        if (node.id == id) node else node.children.firstNotNullOfOrNull { find(it, id) }

    /** All the plain text in a surface's components, for spot checks. */
    private fun text(node: StaticNode): String {
        val own = listOfNotNull(
            node.props.string("text"),
            (node.props["content"] as? JsonArray)?.joinToString("") { (it as? JsonObject)?.string("text").orEmpty() },
        )
        return (own + node.children.map(::text)).joinToString("\n")
    }

    private fun JsonObject.string(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
}
