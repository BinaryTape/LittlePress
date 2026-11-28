package ai.littlepress.sdk.aegis

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AegisPortValueTest {
    @Test fun booleanInputAndOutputRequireJsonBooleanBeforeHostCallbacks() {
        for (text in listOf("true", "false")) {
            assertFalse(valueMatches(JsonPrimitive(text), "boolean", false))
            assertFalse(valueMatches(JsonPrimitive(text), "boolean", true))
        }
        assertTrue(valueMatches(JsonPrimitive(true), "boolean", false))
        assertTrue(valueMatches(JsonPrimitive(false), "boolean", false))
        assertTrue(valueMatches(JsonNull, "boolean", true))
        assertFalse(valueMatches(JsonNull, "boolean", false))
    }
}
