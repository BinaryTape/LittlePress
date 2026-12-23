package ai.littlepress.demo.live

import ai.littlepress.sdk.export.aegis.AegisRuntimeReference
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.net.InetAddress
import java.net.ServerSocket
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/** What [LiveClient] sends to the studio's service, checked against a small local HTTP server. */
class LiveClientTest {
    private val servers = mutableListOf<Server>()

    @After
    fun stop() = servers.forEach { it.close() }

    @Test
    fun everyCallToTheServiceCarriesTheToken() = runBlocking {
        val service = server(200, """{"default": "default", "profiles": []}""")
        LiveClient(service.origin, " studio-token ").profiles()
        val request = service.requests.single()
        assertEquals("Bearer studio-token", request["authorization"])
        assertNull(request["cookie"])
        assertEquals("/api/aegis/live/profiles", request[":target"])
    }

    @Test
    fun profilesAndStartSessionForwardLanguageWhenProvided() = runBlocking {
        val profilesService = server(200, """{"default": "elder-iphone", "profiles": []}""")
        LiveClient(profilesService.origin).profiles(language = "zh")
        assertEquals("/api/aegis/live/profiles?lang=zh", profilesService.requests.single()[":target"])

        val sessionService = server(200, """{"session": "s-zh", "profile": "elder-iphone"}""")
        val client = LiveClient(sessionService.origin)
        client.startSession("elder-iphone", local = true, web = false, language = "zh")
        client.startSession("elder-iphone", local = true, web = false)
        assertTrue(sessionService.requests[0][":body"].orEmpty().contains(""""language":"zh""""))
        assertFalse(sessionService.requests[1][":body"].orEmpty().contains(""""language":"""))
    }

    @Test
    fun aRequestSaysWhetherThreeJsMayDrawAndTheProgramSaysWhatItNeeds() = runBlocking {
        val turns = server(200, """{"job_id": "j1"}""")
        LiveClient(turns.origin).turn("s1", "c1", "Show a pump station", sceneScripts = true)
        LiveClient(turns.origin).turn("s1", "c2", "Show a pump station")
        assertTrue(turns.requests[0][":body"].orEmpty().contains(""""scene_scripts":true"""))
        assertTrue(turns.requests[1][":body"].orEmpty().contains(""""scene_scripts":false"""))

        val scene = server(200, """{"program": "x", "sha256": "", "scene_scripts": true,
            "runtime": {"id": "aegis-quickjs-ui", "version": "2.3.0", "manifest_sha256": "abc"}}""")
        val artifact = LiveClient(scene.origin).artifact("s1", "j1")
        assertTrue(artifact.sceneScripts)
        assertEquals(AegisRuntimeReference("aegis-quickjs-ui", "2.3.0", "abc"), artifact.runtime)
        val older = LiveClient(server(200, """{"program": "x", "sha256": "", "runtime": null}""").origin).artifact("s1", "j1")
        assertFalse(older.sceneScripts)
        assertNull(older.runtime)
    }

    @Test
    fun theThinkingChosenGoesWithTheSessionAndCanChange() = runBlocking {
        val service = server(200, """{"session": "s1", "thinking": "none"}""")
        val client = LiveClient(service.origin)
        client.startSession(null, local = false, web = false, thinking = "none")
        client.startSession(null, local = false, web = false)
        client.setThinking("s1", null)
        assertTrue(service.requests[0][":body"].orEmpty().contains(""""thinking":"none""""))
        assertFalse(service.requests[1][":body"].orEmpty().contains(""""thinking""""))  // the endpoint's own setting
        assertEquals("/api/aegis/live/session/thinking", service.requests[2][":target"])
        assertTrue(service.requests[2][":body"].orEmpty().contains(""""thinking":null"""))
    }

    @Test
    fun theStudiosOpenAiOfferCarriesTheTicketBesideTheToken() = runBlocking {
        val service = server(201, "v=0 answer")
        val client = LiveClient(service.origin, "studio-token")
        val ticket = VoiceToken(provider = "openai", token = "one-time", model = "m", expiresAt = null, endpoint = "/api/aegis/live/openai/call?session=s")
        assertEquals("v=0 answer", client.postOffer(ticket, "v=0 offer"))
        val request = service.requests.single()
        assertEquals("Bearer studio-token", request["authorization"])
        assertEquals("one-time", request["x-aegis-call-ticket"])
        assertNull(request["cookie"])
    }

    @Test
    fun theTokenGoesToNoOtherAddress() = runBlocking {
        val service = server(200, "{}")
        val elsewhere = server(201, "v=0 answer")
        val client = LiveClient(service.origin, "studio-token")
        val ticket = VoiceToken(provider = "openai", token = "one-time", model = "m", expiresAt = null, endpoint = "${elsewhere.origin}/call")
        client.postOffer(ticket, "v=0 offer")
        val request = elsewhere.requests.single()
        assertEquals("Bearer one-time", request["authorization"])
        assertNull(request["x-aegis-call-ticket"])
    }

    @Test
    fun deepSeekVoiceRequestsCarryTheTicketInItsHeader() = runBlocking {
        val service = server(200, """{"text": "hi"}""")
        val client = LiveClient(service.origin, "studio-token")
        val ticket = VoiceToken(provider = "deepseek", token = "call-ticket", model = "m", expiresAt = null, endpoint = "/api/aegis/live/deepseek")
        client.post(ticket, "/hear", byteArrayOf(1, 2), "audio/wav")
        // The same service named with its full address is still the studio's own.
        client.post(ticket.copy(endpoint = "${service.origin}/api/aegis/live/deepseek"), "/reply", "{}".toByteArray(), "application/json")
        assertEquals(2, service.requests.size)
        service.requests.forEach { request ->
            assertEquals("Bearer studio-token", request["authorization"])
            assertEquals("call-ticket", request["x-aegis-call-ticket"])
        }
    }

    @Test
    fun aDeepSeekTicketGoesToNoOtherAddress() = runBlocking {
        val service = server(200, "{}")
        val elsewhere = server(200, "{}")
        val client = LiveClient(service.origin, "studio-token")
        val ticket = VoiceToken(provider = "deepseek", token = "call-ticket", model = "m", expiresAt = null, endpoint = "${elsewhere.origin}/deepseek")
        try {
            client.post(ticket, "/reply", "{}".toByteArray(), "application/json")
            fail("a desk request went to another address")
        } catch (error: LiveError) {
            assertEquals(0, error.status)
        }
        assertTrue(elsewhere.requests.isEmpty())
        assertTrue(service.requests.isEmpty())
    }

    @Test
    fun deepSeekRepliesMayTakeBothChatModelsTime() {
        // The service's /reply may wait 30 s for the primary chat model and 30 s for the fallback.
        assertTrue(LiveClient("http://127.0.0.1:1").desk.readTimeoutMillis >= 70_000)
    }

    @Test
    fun aRefusedTokenIsReadAsSuch() = runBlocking {
        val service = server(401, """{"error": {"code": "token_required", "message": "Send the studio token.", "retryable": false}}""")
        try {
            LiveClient(service.origin, "wrong").profiles()
            fail("a 401 passed")
        } catch (error: LiveError) {
            assertTrue(error.tokenRejected)
            assertFalse(error.expired)
            assertEquals("token_required", error.code)
            assertEquals("Send the studio token.", error.message)
        }
    }

    @Test
    fun cancellingASpeechStreamEndsTheRequestAtOnce() = runBlocking {
        // Sends one chunk of speech, then holds the stream open until the app hangs up.
        val socket = ServerSocket(0, 8, InetAddress.getLoopbackAddress())
        val hungUp = CountDownLatch(1)
        thread(isDaemon = true) {
            socket.accept().use { connection ->
                val input = connection.getInputStream().bufferedReader()
                var length = 0
                input.readLine()
                while (true) {
                    val line = input.readLine() ?: break
                    if (line.isEmpty()) break
                    if (line.lowercase().startsWith("content-length:")) length = line.substringAfter(":").trim().toInt()
                }
                repeat(length) { input.read() }
                connection.getOutputStream().apply {
                    write("HTTP/1.1 200 OK\r\nContent-Type: audio/L16\r\nTransfer-Encoding: chunked\r\n\r\n4\r\n".toByteArray())
                    write(byteArrayOf(1, 0, 2, 0))
                    write("\r\n".toByteArray())
                    flush()
                }
                if (input.read() < 0) hungUp.countDown()
            }
        }
        try {
            val client = LiveClient("http://127.0.0.1:${socket.localPort}", "studio-token")
            val ticket = VoiceToken(provider = "deepseek", token = "call-ticket", model = "m", expiresAt = null, endpoint = "/api/aegis/live/deepseek")
            val first = CompletableDeferred<Unit>()
            val speaking = launch(Dispatchers.Default) {
                client.stream(ticket, "/speech", "{}".toByteArray(), "application/json") { first.complete(Unit) }
            }
            withTimeout(5_000) { first.await() }
            speaking.cancel()
            // Without cancelling the request the read waits for the next chunk, up to 75 s.
            withTimeout(3_000) { speaking.join() }
            assertTrue("the service saw the stream closed", hungUp.await(3, TimeUnit.SECONDS))
        } finally {
            socket.close()
        }
    }

    @Test
    fun aResponseArrivingAfterTheWaitWasCancelledIsClosed() = runBlocking {
        var callback: okhttp3.Callback? = null
        val request = okhttp3.Request.Builder().url("http://127.0.0.1/").build()
        val call = object : okhttp3.Call {
            override fun request() = request
            override fun execute(): okhttp3.Response = throw UnsupportedOperationException()
            override fun enqueue(responseCallback: okhttp3.Callback) { callback = responseCallback }
            override fun cancel() = Unit
            override fun isExecuted() = callback != null
            override fun isCanceled() = false
            override fun timeout() = okio.Timeout.NONE
            override fun clone() = this
        }
        val waiting = launch(Dispatchers.Unconfined) { call.await() }
        waiting.cancel()
        waiting.join()
        var closed = false
        val body = object : okhttp3.ResponseBody() {
            override fun contentType(): okhttp3.MediaType? = null
            override fun contentLength() = 0L
            override fun source(): okio.BufferedSource = okio.Buffer()
            override fun close() { closed = true }
        }
        val response = okhttp3.Response.Builder().request(request).protocol(okhttp3.Protocol.HTTP_1_1).code(200).message("OK").body(body).build()
        // OkHttp answers on its own thread, after the app stopped waiting.
        callback!!.onResponse(call, response)
        assertTrue("the late response was closed", closed)
    }

    private fun server(status: Int, body: String): Server = Server(status, body).also { servers += it }

    /**
     * Answers every request with [status] and [body], or with what [answer] gives for its target,
     * one connection each, and keeps the headers it saw.
     */
    internal class Server(status: Int, body: String, answer: ((target: String) -> Pair<Int, String>?)? = null) : AutoCloseable {
        private val socket = ServerSocket(0, 8, InetAddress.getLoopbackAddress())
        val origin = "http://127.0.0.1:${socket.localPort}"
        val requests: MutableList<Map<String, String>> = Collections.synchronizedList(mutableListOf())

        init {
            thread(isDaemon = true) {
                while (!socket.isClosed) {
                    val connection = runCatching { socket.accept() }.getOrNull() ?: break
                    connection.use {
                        val input = it.getInputStream().bufferedReader()
                        val headers = HashMap<String, String>()
                        var length = 0
                        val requestLine = input.readLine().orEmpty()
                        headers[":target"] = requestLine.split(" ").getOrElse(1) { "" }
                        while (true) {
                            val line = input.readLine() ?: break
                            if (line.isEmpty()) break
                            val (name, value) = line.split(":", limit = 2).let { parts -> parts[0].trim().lowercase() to parts.getOrElse(1) { "" }.trim() }
                            headers[name] = value
                            if (name == "content-length") length = value.toInt()
                        }
                        val bodyChars = CharArray(length)
                        var read = 0
                        while (read < length) {
                            val count = input.read(bodyChars, read, length - read)
                            if (count < 0) break
                            read += count
                        }
                        headers[":body"] = String(bodyChars, 0, read)
                        requests += headers
                        val (code, text) = answer?.invoke(headers[":target"].orEmpty()) ?: (status to body)
                        val bytes = text.toByteArray()
                        it.getOutputStream().apply {
                            write("HTTP/1.1 $code X\r\nContent-Type: application/json\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n".toByteArray())
                            write(bytes)
                            flush()
                        }
                    }
                }
            }
        }

        override fun close() = socket.close()
    }
}
