package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.WidgetSurfaceDecoder
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals

/**
 * While a whole answer streams, every new bundle of the same surface replaces it in place; the
 * compiler keeps `/runtimeState/answerState` at `"streaming"` until the answer's last update.
 * Afterwards, and for another surface, a bundle is a new Widget again, so no state leaks into it.
 */
class WidgetSurfaceIdentityTest {
    private fun bundle(surfaceId: String, answerStreaming: Boolean?, vararg blocks: Pair<String, Boolean>): String {
        val components = buildList {
            add("""{"id":"root","component":"LPStack_Default","axis":"vertical","children":[${blocks.joinToString(",") { "\"${it.first}\"" }}]}""")
            blocks.forEach { (id, streaming) ->
                add("""{"id":"$id","component":"LPRichText_Default","role":"body","content":[{"text":"$id"}]${if (streaming) ""","streaming":true""" else ""}}""")
            }
        }
        return """{"surface_id":"$surfaceId","catalog":{"id":"base"},
            "protocol":{"version":"v1.0","schema":"agent_to_renderer","schema_commit":"05437cb7283a5f6e09eec4c4cd627d3f88072e48","media_type":"application/a2ui+json"},
            "messages":[{"version":"v1.0","createSurface":{"surfaceId":"$surfaceId","catalogId":"base","components":[${components.joinToString(",")}],
             "dataModel":${answerStreaming?.let { """{"runtimeState":{"answerState":"${if (it) "streaming" else "done"}"}}""" } ?: "{}"}}}]}"""
    }

    private fun walk(vararg bundles: String): List<WidgetIdentity> {
        var previous: WidgetIdentity? = null
        return bundles.map { source -> widgetSurfaceIdentity(previous, source, WidgetSurfaceDecoder.decode(source)).also { previous = it } }
    }

    @Test
    fun oneAnswerKeepsOneIdentityFromTheEmptyRootToTheLastToken() {
        val identities = walk(
            bundle("answer", answerStreaming = true),                                   // empty root
            bundle("answer", answerStreaming = true, "b1" to true),                     // first block
            bundle("answer", answerStreaming = true, "b1" to false),                    // gap between blocks
            bundle("answer", answerStreaming = true, "b1" to false, "b2" to true),
            bundle("answer", answerStreaming = true, "b1" to false, "b2" to false),     // everything done, tokens still to come
            bundle("answer", answerStreaming = false, "b1" to false, "b2" to false),    // the last message
        )
        assertEquals(1, identities.map { it.key }.toSet().size, "one answer is one surface")
        assertEquals(listOf(true, true, true, true, true, false), identities.map { it.streaming })
    }

    @Test
    fun aWidgetThatIsNotAStreamedAnswerKeepsOneIdentityPerBundle() {
        val (first, second) = walk(bundle("widget", answerStreaming = null, "b1" to true), bundle("widget", answerStreaming = null, "b1" to false))
        // A block's own `streaming` never decides the surface: only the answer state does.
        assertNotEquals(first.key, second.key)
    }

    @Test
    fun aFinishedSurfaceOrAnotherSurfaceStartsANewIdentity() {
        val done = bundle("answer", answerStreaming = false, "b1" to false)
        val again = bundle("answer", answerStreaming = false, "b1" to false, "b2" to false)
        val (first, second) = walk(done, again)
        // Once the answer is complete, a later bundle is a new Widget, as before.
        assertNotEquals(first.key, second.key)

        val (streaming, other) = walk(bundle("answer", answerStreaming = true, "b1" to true), bundle("next", answerStreaming = true, "b1" to true))
        // A different surface never inherits a streaming one's state.
        assertNotEquals(streaming.key, other.key)
    }
}
