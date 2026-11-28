package ai.littlepress.demo

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollToNodeAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextReplacement
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The Studio page draws a Widget while it is generated: a stand-in service on this device sends
 * a `progress` event with the first part of the Widget and holds the final event back, so the
 * test can see what the page shows in between, then let the run finish.
 */
@RunWith(AndroidJUnit4::class)
class StudioStreamingTest {
    @get:Rule val composeRule = createAndroidComposeRule<MainActivity>()

    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val chinese = context.resources.configuration.locales[0].language == "zh"
    private fun text(english: String, zh: String) = if (chinese) zh else english
    private val report = PlaygroundSamples(context).report("field-ops-1", if (chinese) "zh" else "en")
    private val service = HeldStream(report.bodyJson)

    @After fun stopService() = service.close()

    @Test
    fun theFirstPartIsDrawnBeforeTheWidgetIsFinished() {
        ask()
        val held = service.next()
        composeRule.waitUntil(15_000) { drawn(report.sections.first().title) }
        composeRule.onNodeWithTag("studio-widget-partial").assertIsDisplayed()
        composeRule.onAllNodesWithTag("studio-new-widget").fetchSemanticsNodes().let { assertTrue(it.isEmpty()) }

        held.finish()
        composeRule.waitUntil(15_000) { composeRule.onAllNodesWithTag("studio-new-widget").fetchSemanticsNodes().isNotEmpty() }
        assertTrue(drawn(report.sections.first().title))
    }

    @Test
    fun aStoppedRunCannotChangeTheNextOne() {
        ask()
        val first = service.next()
        composeRule.waitUntil(15_000) { drawn(report.sections.first().title) }
        composeRule.onNodeWithTag("studio-stop").performClick()
        composeRule.onNodeWithTag("studio-generate").performScrollTo().performClick()
        val second = service.next()
        composeRule.waitUntil(15_000) { drawn(report.sections.first().title) }

        // The stopped run ends while the new one is still being generated: nothing changes.
        first.finish()
        composeRule.waitForIdle()
        Thread.sleep(500)
        composeRule.onNodeWithTag("studio-widget-partial").assertIsDisplayed()

        second.finish()
        composeRule.waitUntil(15_000) { composeRule.onAllNodesWithTag("studio-new-widget").fetchSemanticsNodes().isNotEmpty() }
    }

    private fun drawn(words: String) =
        composeRule.onAllNodes(hasText(words), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()

    private fun ask() {
        val entry = hasContentDescription("Open ${text("Generate with Playground", "Playground 现场生成")}")
        composeRule.onNode(hasScrollToNodeAction()).performScrollToNode(entry)
        composeRule.onNode(entry).performClick()
        composeRule.onNodeWithTag("studio-address").performTextReplacement("http://127.0.0.1:${service.port}")
        composeRule.onNodeWithTag("studio-token").performTextReplacement("stand-in-token-0123456789")
        composeRule.onNodeWithTag("studio-question").performTextReplacement("What did the field team find?")
        composeRule.onNodeWithTag("studio-generate").performScrollTo().performClick()
    }
}

/**
 * A stand-in for the Playground service's Widget stream. Each request gets `started`, then a
 * `progress` event (stage `streaming`) carrying [artifact], and then waits until the test calls
 * [Held.finish], which sends `completed` with the same artifact and closes.
 */
private class HeldStream(private val artifact: String) : AutoCloseable {
    class Held(private val socket: Socket, private val requestId: String, private val artifact: String) {
        private val release = CountDownLatch(1)
        fun finish() = release.countDown()
        fun serve() {
            runCatching {
                val out = socket.getOutputStream()
                fun send(line: String) { out.write("data: $line\n\n".toByteArray()); out.flush() }
                out.write("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n".toByteArray())
                send("""{"event":"started","request_id":"$requestId","run_id":"run.stand_in","sequence":0,"stage":"started"}""")
                send("""{"event":"progress","request_id":"$requestId","run_id":"run.stand_in","sequence":1,"stage":"streaming","artifact":$artifact}""")
                release.await(60, TimeUnit.SECONDS)
                send("""{"event":"completed","request_id":"$requestId","run_id":"run.stand_in","sequence":2,"stage":"completed","artifact":$artifact}""")
            }
            runCatching { socket.close() }
        }
    }

    private val server = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
    val port: Int = server.localPort
    private val requests = LinkedBlockingQueue<Held>()

    init {
        thread(isDaemon = true) {
            while (!server.isClosed) {
                val socket = runCatching { server.accept() }.getOrNull() ?: break
                val held = Held(socket, readRequestId(socket), artifact)
                requests.put(held)
                thread(isDaemon = true) { held.serve() }
            }
        }
    }

    /** The next request the page sent. */
    fun next(): Held = requireNotNull(requests.poll(15, TimeUnit.SECONDS)) { "The page sent no request." }

    override fun close() = server.close()

    private fun readRequestId(socket: Socket): String {
        val input = socket.getInputStream().bufferedReader()
        var length = 0
        while (true) {
            val line = input.readLine() ?: break
            if (line.isEmpty()) break
            if (line.lowercase().startsWith("content-length:")) length = line.substringAfter(':').trim().toInt()
        }
        val body = CharArray(length)
        var read = 0
        while (read < length) { val n = input.read(body, read, length - read); if (n < 0) break; read += n }
        return Json.parseToJsonElement(String(body, 0, read)).jsonObject["request_id"]!!.jsonPrimitive.content
    }
}
