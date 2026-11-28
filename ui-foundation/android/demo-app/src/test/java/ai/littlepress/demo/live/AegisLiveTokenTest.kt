package ai.littlepress.demo.live

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.fail
import org.junit.Test

/**
 * Which studio token the live screen sends where: only the one kept for exactly that address, so an
 * address typed in or passed at launch never receives a token kept for another.
 */
class AegisLiveTokenTest {
    private val services = mutableListOf<LiveClientTest.Server>()
    private val controllers = mutableListOf<AegisLiveController>()

    @After
    fun stop() {
        controllers.forEach { it.dispose() }
        services.forEach { it.close() }
    }

    @Test
    fun aNewAddressGetsNoTokenKeptForAnother() {
        val home = service()
        val other = service()
        val kept = mutableMapOf(tokenKey(home.origin)!! to "home-token")
        val live = controller(home.origin, kept)
        live.start()
        assertEquals("Bearer home-token", home.request(0)["authorization"])

        live.switchOrigin(other.origin)
        assertNull(other.request(0)["authorization"])
        assertEquals("", live.ui.value.token)

        // Entered there, it is kept for that address only.
        live.setToken("other-token")
        assertEquals("Bearer other-token", other.request(1)["authorization"])
        assertEquals(mapOf(tokenKey(home.origin) to "home-token", tokenKey(other.origin) to "other-token"), kept)

        // Back home, home's own token is used again; and each keeps its own.
        live.switchOrigin(home.origin)
        assertEquals("Bearer home-token", home.request(1)["authorization"])
        live.switchOrigin("${other.origin}/")
        assertEquals("Bearer other-token", other.request(2)["authorization"])
    }

    @Test
    fun anAddressPassedAtLaunchGetsNoTokenKeptForAnother() {
        val home = service()
        val launched = service()
        val live = controller(launched.origin, mutableMapOf(tokenKey(home.origin)!! to "home-token"))
        live.start()
        assertNull(launched.request(0)["authorization"])
        assertEquals("", live.ui.value.token)
    }

    /** A service that refuses every request, so each connection to it makes one: `GET …/profiles`. */
    private fun service() = LiveClientTest.Server(401, """{"error": {"code": "token_required", "message": "Send the studio token."}}""")
        .also { services += it }

    private fun controller(origin: String, kept: MutableMap<String, String>) = AegisLiveController(
        initialOrigin = origin,
        isChinese = { false },
        voiceFactories = emptyMap(),
        savedToken = { kept[tokenKey(it)].orEmpty() },
        onTokenSaved = { at, token -> kept[tokenKey(at)!!] = token },
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined),
    ).also { controllers += it }

    /** The headers of the [index]th request this service received, waiting for it to come. */
    private fun LiveClientTest.Server.request(index: Int): Map<String, String> {
        val deadline = System.currentTimeMillis() + 10_000
        while (requests.size <= index) {
            if (System.currentTimeMillis() > deadline) fail("request $index never reached $origin")
            Thread.sleep(10)
        }
        return requests[index]
    }
}
