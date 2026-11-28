package ai.littlepress.demo

import ai.littlepress.sdk.export.aegis.AegisRuntimeDecoder
import org.junit.Assert.*
import org.junit.Test

class AegisSampleDataTest {
    private fun seed(id: String = "coffee", selected: String = "\"coffee\"") =
        AegisRuntimeDecoder.decodeState("""{"revision":0,"inputs":{"places":[{"id":"$id","label":"Coffee","description":"Courtyard coffee","duration":"45 min","hours":"09:00–17:00"}],"selectedPlaceId":$selected,"itinerary":[]}}""".toByteArray())

    @Test fun commonPlaceInputBecomesHostState() {
        val parsed = decodeDemoAegisSeed(seed())
        assertEquals("coffee", parsed.places.single().id)
        assertEquals("Courtyard coffee", parsed.places.single().description)
        assertEquals("coffee", parsed.selectedPlaceId)
    }

    @Test fun unknownBusinessIdIsRejectedBeforeMount() {
        assertThrows(IllegalArgumentException::class.java) { decodeDemoAegisSeed(seed("unknown", "null")) }
    }

    @Test fun nullableSelectionUsesDeclaredPort() {
        assertEquals(null, decodeDemoAegisSeed(seed(selected = "null")).selectedPlaceId)
    }

    @Test fun itineraryUpdatesOnceAndRejectsStaleOrInvalidPlans() {
        val state = DemoSelection(decodeDemoAegisSeed(seed()))
        assertTrue(state.plan("coffee", "afternoon"))
        assertTrue(state.plan("coffee", "morning"))
        assertEquals(listOf("coffee" to "morning"), state.itinerary)
        assertFalse(state.plan("coffee", "night"))
        state.choose(null)
        assertFalse(state.plan("coffee", "afternoon"))
        assertEquals(listOf("coffee" to "morning"), state.itinerary)
    }
}
