package ai.littlepress.demo

import org.junit.Assert.assertEquals
import org.junit.Test

/** The address and secret pairs of the settings sheet: no service is sent another one's secret. */
class DemoSettingsTest {
    private val kept = mapOf("http://a.example" to "secret-a", "http://b.example" to "secret-b")
    private fun fields() = AddressAndSecret("http://a.example") { kept[it].orEmpty() }

    @Test
    fun aStoredSecretStaysWithItsAddress() {
        val fields = fields()
        assertEquals("secret-a", fields.secret)
        fields.enterAddress("http://new.example")
        assertEquals("", fields.secret)
        fields.enterAddress("http://b.example")
        assertEquals("secret-b", fields.secret)
        fields.enterAddress("http://a.example")
        assertEquals("secret-a", fields.secret)
    }

    @Test
    fun aTypedSecretStaysWhileTheAddressIsCorrected() {
        val fields = fields()
        fields.enterAddress("http://new.exampl")
        fields.enterSecret("typed")
        fields.enterAddress("http://new.example")
        assertEquals("typed", fields.secret)
        fields.enterSecret("")
        fields.enterAddress("http://b.example")
        assertEquals("secret-b", fields.secret)
    }

    @Test
    fun choosingAKnownAddressTakesWhatWasKeptForIt() {
        val fields = fields()
        fields.enterSecret("typed")
        fields.choose("http://b.example")
        assertEquals("http://b.example", fields.address)
        assertEquals("secret-b", fields.secret)
    }
}
