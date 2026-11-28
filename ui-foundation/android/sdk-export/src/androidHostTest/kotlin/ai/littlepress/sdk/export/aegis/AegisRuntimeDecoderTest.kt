package ai.littlepress.sdk.export.aegis

import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AegisRuntimeDecoderTest {
    @Test fun schemaBooleanRequiresJsonBoolean() {
        for (text in listOf("true", "false")) {
            assertFalse(AegisRuntimeDecoder.matchesType(JsonPrimitive(text), "boolean"))
        }
        assertTrue(AegisRuntimeDecoder.matchesType(JsonPrimitive(true), "boolean"))
        assertTrue(AegisRuntimeDecoder.matchesType(JsonPrimitive(false), "boolean"))
    }
}

class AegisUiRuntimeDecoderTest {
    private val appearance = """{"color":{"bg":"#ffffff","surface":"#f5f6f8","border":"#d9dde3","text":"#17212b","muted":"#5b6877","accent":"#1f5fd0","accentText":"#ffffff","positive":"#17723b","danger":"#b42318","warning":"#9a5b00","track":"#e3e6eb"},"text":{"body":17,"title":21.5,"heading":18,"caption":14},"boldText":false,"minTouchTarget":48,"controlHeight":40,"radius":{"control":8,"card":12,"pill":999},"space":{"gap":12,"cardPadding":14,"cardGap":10}}"""
    private fun envelope(payload: String) =
        """{"bridge_version":1,"instance_id":"i","session_id":"s","execution_epoch":1,"request_id":"r","kind":"environment","payload":$payload}""".toByteArray()

    @Test fun environmentWithOrWithoutAppearanceIsAccepted() {
        val plain = """{"theme":"dark","locale":"en","reducedMotion":false}"""
        val styled = """{"theme":"dark","locale":"en","reducedMotion":false,"appearance":$appearance}"""
        AegisUiRuntimeDecoder.decodeEnvironment(plain.toByteArray())
        AegisUiRuntimeDecoder.decodeEnvironment(styled.toByteArray())
        assertTrue(AegisUiRuntimeDecoder.decodeEnvelope(envelope(styled)).kind == "environment")
    }

    @Test fun malformedAppearanceIsRefused() {
        for (changed in listOf(appearance.replace("\"#ffffff\"", "\"white\""), appearance.replace("\"body\":17", "\"body\":200"), appearance.replace("\"boldText\":false,", ""))) {
            val environment = """{"theme":"dark","locale":"en","reducedMotion":false,"appearance":$changed}"""
            assertTrue(runCatching { AegisUiRuntimeDecoder.decodeEnvironment(environment.toByteArray()) }.isFailure)
            assertTrue(runCatching { AegisUiRuntimeDecoder.decodeEnvelope(envelope(environment)) }.isFailure)
        }
    }
}
