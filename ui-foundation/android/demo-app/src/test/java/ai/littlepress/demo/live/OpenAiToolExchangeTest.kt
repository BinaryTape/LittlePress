package ai.littlepress.demo.live

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OpenAiToolExchangeTest {
    private val sent = mutableListOf<JsonObject>()
    private val calls = mutableListOf<ToolCall>()
    private val exchange = OpenAiToolExchange({ sent.add(it) }, { calls.add(it) })

    @Test
    fun aToolAcknowledgementCanSpeakButCannotStartAnotherJob() {
        receiveCall("call-1", "Build a pancake recipe")
        assertTrue(exchange.respond("call-1", json("""{"status":"started"}""")))
        assertEquals("function_call_output", sent.single()["item"]?.jsonObject?.get("type")?.jsonPrimitive?.content)
        assertNull(exchange.takeAcknowledgement(generating = true))
        assertEquals(
            json("""{"type":"response.create","response":{"tool_choice":"none"}}"""),
            exchange.takeAcknowledgement(generating = false),
        )
        assertNull(exchange.takeAcknowledgement(generating = false))
    }

    @Test
    fun theNextSpeechReplyCanStartAnotherJob() {
        receiveCall("call-1", "Make it for four")
        assertTrue(exchange.respond("call-1", json("""{"status":"started"}""")))
        exchange.takeAcknowledgement(generating = false)
        receiveCall("call-1", "Make it for four")
        // Realtime creates a new response as soon as it detects the next utterance.
        exchange.receive(json("""{"type":"input_audio_buffer.speech_started"}"""))
        exchange.receive(json("""{"type":"input_audio_buffer.speech_stopped"}"""))
        receiveCall("call-2", "Make it for six")
        assertEquals(
            listOf(
                ToolCall("call-1", "ask_agent", json("""{"request":"Make it for four"}""")),
                ToolCall("call-2", "ask_agent", json("""{"request":"Make it for six"}""")),
            ),
            calls,
        )
    }

    private fun receiveCall(id: String, request: String) {
        exchange.receive(json(
            """{"type":"response.function_call_arguments.done","call_id":"$id","name":"ask_agent","arguments":{"request":"$request"}}"""
        ))
    }

    private fun json(text: String) = Json.parseToJsonElement(text).jsonObject
}
