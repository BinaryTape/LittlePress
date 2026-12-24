package ai.littlepress.demo.live

import ai.littlepress.demo.ChatEndpoint
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class LocalChatTest {
    private val bodies = mutableListOf<JsonObject>()

    private fun chat(url: String = "https://model.test/v1", answer: (JsonObject) -> Pair<Int, String>) = LocalChat(
        ChatEndpoint.of(url, "m", "")!!,
        OkHttpClient.Builder().addInterceptor(Interceptor { chain ->
            val body = Json.parseToJsonElement(Buffer().also { chain.request().body!!.writeTo(it) }.readUtf8()).jsonObject
            bodies += body
            val (code, text) = answer(body)
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(code).message("")
                .body(text.toResponseBody("text/event-stream".toMediaType())).build()
        }).build(),
    )

    private fun events(finish: String) =
        "data: {\"choices\":[{\"delta\":{\"content\":\"half\"}}]}\n\ndata: {\"choices\":[{\"delta\":{},\"finish_reason\":\"$finish\"}]}\n\ndata: [DONE]\n\n"

    @Test
    fun aProgramMayBeAsLongAsTheServiceLetsIt() = runBlocking {
        assertEquals("half", chat { 200 to events("stop") }.text("s", "p", 32000))
        assertEquals("32000", bodies.single()["max_tokens"].toString())
        chat("https://api.openai.com/v1") { 200 to events("stop") }.text("s", "p", 32000)
        assertEquals("32000", bodies.last()["max_completion_tokens"].toString())
        assertNull(bodies.last()["max_tokens"])
    }

    @Test
    fun anAnswerThatWasCutOffIsNotTakenForAProgram() = runBlocking {
        try {
            chat { 200 to events("length") }.text("s", "p", 32000)
            fail("a cut-off answer was returned")
        } catch (error: LocalBuildError) {
            assertTrue(error.message!!, "cut off" in error.message!!)
        }
        assertEquals(1, bodies.size)
    }

    @Test
    fun aModelWithALowerLimitWritesWithItsOwn() = runBlocking {
        val chat = chat { body ->
            if ("max_tokens" in body) 400 to """{"error":{"message":"max_tokens is too large: 32000"}}""" else 200 to events("stop")
        }
        assertEquals("half", chat.text("s", "p", 32000))
        assertEquals(2, bodies.size)
        try {
            chat { 400 to """{"error":{"message":"no such model"}}""" }.text("s", "p", 32000)
            fail("another refusal was hidden")
        } catch (error: LiveError) {
            assertEquals(400, error.status)
        }
        assertEquals(3, bodies.size)
    }
}
