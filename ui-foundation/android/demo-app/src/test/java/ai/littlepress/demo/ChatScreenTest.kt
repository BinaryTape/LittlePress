package ai.littlepress.demo

import ai.littlepress.demo.live.LiveClientTest
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Chat's model stream, its service compiler and what it reads from an artifact. */
class ChatScreenTest {
    private val servers = mutableListOf<LiveClientTest.Server>()

    @After
    fun stop() = servers.forEach { it.close() }

    @Test
    fun theModelsTextArrivesPieceByPieceWithTheKey() = runBlocking {
        val sse = listOf(
            """data: {"choices":[{"delta":{"role":"assistant"}}]}""",
            """data: {"choices":[{"delta":{"content":"Hello"}}]}""",
            "",
            """data: {"choices":[{"delta":{"content":", world"}}]}""",
            "data: [DONE]",
        ).joinToString("\n")
        val server = LiveClientTest.Server(200, sse).also { servers += it }
        val endpoint = ChatEndpoint.of(server.origin + "/v1", " model-x ", " sk-1 ")!!
        val pieces = streamChat(endpoint, listOf("system" to "S", "user" to "Q")).toList()
        assertEquals(listOf("Hello", ", world"), pieces)
        val request = server.requests.single()
        assertEquals("/v1/chat/completions", request[":target"])
        assertEquals("Bearer sk-1", request["authorization"])
        assertTrue(request[":body"]!!.contains("\"model\":\"model-x\""))
    }

    @Test
    fun aRefusedRequestSaysWhatTheEndpointSaid() = runBlocking {
        val server = LiveClientTest.Server(401, """{"error":{"message":"bad key"}}""").also { servers += it }
        val endpoint = ChatEndpoint.of(server.origin, "m", "")!!
        val error = runCatching { streamChat(endpoint, listOf("user" to "Q")).toList() }.exceptionOrNull()
        assertEquals("HTTP 401: bad key", error?.message)
        assertNull("no key, no Authorization header", server.requests.single()["authorization"])
    }

    @Test
    fun theServiceCompilesTheWholeTextSoFarWithItsGuide() = runBlocking {
        val server = LiveClientTest.Server(200, "{}") { target ->
            if (target == "/v1/answers/authoring-guide") 200 to """{"guide":"GUIDE\n\n"}""" else null
        }.also { servers += it }
        val compiler = ServerTurnCompiler(server.origin.toHttpUrl(), "tok", chinese = false)
        val system = compiler.systemPrompt()
        assertTrue(system.startsWith("GUIDE\n\n## From the Host\n\n"))
        assertTrue(system.endsWith("Actions: none.\n\nData: none.\n"))
        compiler.artifact("# Hi", done = false)
        compiler.artifact("# Hi there", done = true)
        val compiles = server.requests.filter { it[":target"] == "/v1/answers/compile" }
        assertEquals(2, compiles.size)
        assertTrue(compiles[1][":body"]!!.contains("\"revision\":2"))
        assertTrue(compiles[1][":body"]!!.contains("\"answer\":\"# Hi there\""))
        assertTrue(compiles[1][":body"]!!.contains("\"done\":true"))
        assertEquals("Bearer tok", compiles[0]["authorization"])
    }

    @Test
    fun aFinishedArtifactsProgramsAreReadByAssetKey() {
        val artifact = """{"scripts":[{"asset_key":"a1","content_base64":"QUJD"},{"asset_key":"bad"}]}"""
        assertEquals(mapOf("a1" to "QUJD"), ChatConversation.scriptsOf(artifact))
        assertEquals(emptyMap<String, String>(), ChatConversation.scriptsOf("not json"))
        assertNull(contentDelta("""{"choices":[{"delta":{"content":""}}]}"""))
        assertNull(ChatEndpoint.of("not a url", "m", ""))
        assertNull(ChatEndpoint.of("https://api.example.com/v1", " ", ""))
    }
}
