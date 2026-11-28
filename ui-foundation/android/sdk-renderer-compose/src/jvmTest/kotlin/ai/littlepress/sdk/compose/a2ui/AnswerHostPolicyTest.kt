package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.export.ActionOutcome
import ai.littlepress.sdk.export.WidgetAction
import ai.littlepress.sdk.export.WidgetActionHandler
import ai.littlepress.sdk.export.WidgetActionInvocation
import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.WidgetActionBinding
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class AnswerHostPolicyTest {
    @Test
    fun imageUrlsAllowHttpHttpsAndDataImageWhileBlockingExecutableSchemes() {
        val longRasterData = "data:image/png;base64," + "A".repeat(3000)
        assertEquals("http://127.0.0.1:8080/allowed.png", validImageUrl("http://127.0.0.1:8080/allowed.png"))
        assertEquals("https://cdn.example.com/a.webp", validImageUrl("https://cdn.example.com/a.webp"))
        assertEquals(
            "data:image/png;base64,iVBORw0KGgo=",
            validImageUrl("data:image/png;base64,iVBORw0KGgo="),
        )
        assertEquals(longRasterData, validImageUrl(longRasterData))
        assertNull(validImageUrl("javascript:alert(1)"))
        assertNull(validImageUrl("vbscript:msgbox(1)"))
        assertNull(validImageUrl("data:text/html,<script>1</script>"))
        assertNull(validImageUrl("file:///etc/passwd"))
    }

    @Test
    fun linkUrlsAllowTelCustomSchemesAndRasterDataImageToHostAndBlockExecutableSchemes() {
        val longRasterData = "data:image/png;base64," + "A".repeat(3000)
        assertEquals("http://127.0.0.1:8080/page", validLinkUrl("http://127.0.0.1:8080/page"))
        assertEquals("tel:+12025550123", validLinkUrl("tel:+12025550123"))
        assertEquals("myapp://open/123", validLinkUrl("myapp://open/123"))
        for (subtype in listOf("png", "jpeg", "gif", "webp", "avif", "bmp")) {
            val uri = "data:image/$subtype;base64,AAAA"
            assertEquals(uri, validLinkUrl(uri))
            assertFalse(isDefaultOpenableLinkUrl(uri))
            assertNull(answerLinkUrl(buildJsonObject { put("url", uri) }))
        }
        assertEquals(longRasterData, validLinkUrl(longRasterData))
        assertFalse(isDefaultOpenableLinkUrl(longRasterData))
        assertNull(answerLinkUrl(buildJsonObject { put("url", longRasterData) }))

        assertTrue(isDefaultOpenableLinkUrl("tel:+12025550123"))
        assertTrue(isDefaultOpenableLinkUrl("http://127.0.0.1:8080/page"))
        assertFalse(isDefaultOpenableLinkUrl("myapp://open/123"))
        assertEquals("tel:+12025550123", answerLinkUrl(buildJsonObject { put("url", "tel:+12025550123") }))

        for (bad in listOf(
            "javascript:void(0)",
            "vbscript:msgbox(1)",
            "data:text/html,<script>1</script>",
            "data:image/svg+xml,<svg onload=alert(1)/>",
        )) {
            assertNull(validLinkUrl(bad))
            assertFalse(isDefaultOpenableLinkUrl(bad))
            assertNull(answerLinkUrl(buildJsonObject { put("url", bad) }))
        }
    }

    @Test
    fun openLinkBlocksExecutableUrlsBeforeHostKeepsRasterDataHostOnlyAndOpensTelByDefault() {
        val longRasterData = "data:image/png;base64," + "B".repeat(3000)
        val node = StaticNode(
            id = "p1",
            component = "LPRichText_Default",
            props = JsonObject(emptyMap()),
            children = emptyList(),
            sourceId = "p1",
            actions = mapOf(
                "content/0" to WidgetActionBinding(
                    name = "openUrl",
                    payload = buildJsonObject { put("url", "tel:+12025550123") },
                    kind = ai.littlepress.sdk.export.WidgetActionKind.FunctionCall,
                ),
                "content/1" to WidgetActionBinding(
                    name = "openUrl",
                    payload = buildJsonObject { put("url", "javascript:void(0)") },
                    kind = ai.littlepress.sdk.export.WidgetActionKind.FunctionCall,
                ),
                "content/2" to WidgetActionBinding(
                    name = "openUrl",
                    payload = buildJsonObject { put("url", "data:image/svg+xml,<svg/>") },
                    kind = ai.littlepress.sdk.export.WidgetActionKind.FunctionCall,
                ),
                "content/3" to WidgetActionBinding(
                    name = "openUrl",
                    payload = buildJsonObject { put("url", longRasterData) },
                    kind = ai.littlepress.sdk.export.WidgetActionKind.FunctionCall,
                ),
            ),
        )
        val seenByHost = mutableListOf<String>()
        val scope = CoroutineScope(Dispatchers.Unconfined)
        val host = object : WidgetActionHandler {
            override fun canHandle(action: WidgetAction): Boolean {
                seenByHost.add(action.payload["url"].toString())
                return false
            }
            override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> =
                CompletableFuture.completedFuture(ActionOutcome.Succeeded("ok"))
        }
        val ctx = StaticRenderContext(surfaceId = "s1", interactive = true).also {
            it.actionSession = WidgetActionSession(scope) { host }
        }
        val opened = mutableListOf<String>()
        ctx.openLink(node, "content/1") { opened.add(it) }
        ctx.openLink(node, "content/2") { opened.add(it) }
        assertTrue(seenByHost.isEmpty(), "javascript: and data:image/svg+xml must never reach Host canHandle")
        assertTrue(opened.isEmpty(), "javascript: and data:image/svg+xml must never reach default opener")

        ctx.openLink(node, "content/3") { opened.add(it) }
        assertEquals(1, seenByHost.size, "raster data:image/* must reach Host canHandle")
        assertTrue(opened.isEmpty(), "raster data:image/* must never open via default opener")

        ctx.openLink(node, "content/0") { opened.add(it) }
        assertEquals(2, seenByHost.size)
        assertEquals(listOf("tel:+12025550123"), opened)
    }
}
