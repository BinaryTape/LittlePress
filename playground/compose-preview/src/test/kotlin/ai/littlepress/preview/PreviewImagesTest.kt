package ai.littlepress.preview

import java.awt.EventQueue
import java.io.File
import java.util.Base64
import kotlin.test.*
import kotlinx.serialization.json.*

/** Host-supplied images: the worker draws the ones it is handed and never downloads any. */
class PreviewImagesTest {
    private val url = "https://littlepress.ai/samples/images/hotel-1.webp"
    private val photo: ByteArray by lazy {
        generateSequence(File("").absoluteFile) { it.parentFile }
            .map { File(it, "website/public/samples/images/hotel-1.webp") }
            .first { it.isFile }
            .readBytes()
    }

    private fun artifact() = buildJsonObject {
        put("surface_id", "photo"); put("catalog", buildJsonObject { put("id", "base") })
        put("protocol", buildJsonObject {
            put("version", "v1.0"); put("schema", "agent_to_renderer")
            put("schema_commit", "05437cb7283a5f6e09eec4c4cd627d3f88072e48"); put("media_type", "application/a2ui+json")
        })
        put("messages", buildJsonArray { add(buildJsonObject {
            put("version", "v1.0"); put("createSurface", buildJsonObject {
                put("surfaceId", "photo"); put("catalogId", "base")
                put("components", buildJsonArray {
                    add(buildJsonObject { put("id", "root"); put("component", "lp.stack"); put("axis", "vertical"); put("children", JsonArray(listOf(JsonPrimitive("image")))) })
                    add(buildJsonObject { put("id", "image"); put("component", "lp.image"); put("source", url); put("alt", "Courtyard"); put("ratio", "wide") })
                })
            })
        }) })
    }

    private fun request(images: JsonElement? = null, viewport: Map<String, JsonElement> = mapOf("width_dp" to JsonPrimitive(360))) =
        buildJsonObject {
            put("surface", artifact())
            viewport.forEach { (key, value) -> put(key, value) }
            images?.let { put("images", it) }
        }.toString().encodeToByteArray()

    private fun images(vararg entries: Pair<String, ByteArray>) =
        buildJsonObject { entries.forEach { (key, bytes) -> put(key, Base64.getEncoder().encodeToString(bytes)) } }

    private fun render(bytes: ByteArray): PreviewPng {
        lateinit var png: PreviewPng
        EventQueue.invokeAndWait { png = PreviewRenderer().render(PreviewRequest.parse(bytes)) }
        return png
    }

    @Test fun aSuppliedImageIsDrawnAndAMissingOneIsReported() {
        assertTrue(render(request()).diagnostics.any { it.startsWith("missing_asset:") })
        val drawn = render(request(images(url to photo)))
        assertFalse(drawn.diagnostics.any { it.startsWith("missing_asset:") }, drawn.diagnostics.toString())
    }

    @Test fun imagesGoWithEveryViewport() {
        for (viewport in listOf(
            mapOf("device_profile" to JsonPrimitive("pixel-10-pro")),
            mapOf("width_dp" to JsonPrimitive(360), "fit_content" to JsonPrimitive(true)),
            mapOf("width_dp" to JsonPrimitive(360), "height_dp" to JsonPrimitive(800), "density" to JsonPrimitive(2)),
        )) {
            assertEquals(photo.toList(), PreviewRequest.parse(request(images(url to photo), viewport)).images.getValue(url).toList(), viewport.toString())
        }
        assertTrue(PreviewRequest.parse(request()).images.isEmpty())
    }

    @Test fun anImageThatCannotBeDecodedIsLeftOut() {
        val png = render(request(images(url to "not an image".encodeToByteArray())))
        assertTrue(png.diagnostics.any { it.startsWith("missing_asset:") })
    }

    @Test fun imagesOutsideTheLimitsAreRefused() {
        val tooMany = images(*Array(PreviewRequest.MAX_IMAGES + 1) { "https://example.test/$it.webp" to byteArrayOf(1) })
        val tooBig = images(url to ByteArray(PreviewRequest.MAX_IMAGE_BYTES + 1))
        val notText = buildJsonObject { put(url, 42) }
        val notBase64 = buildJsonObject { put(url, "%%%") }
        val longUrl = images("https://example.test/" + "a".repeat(PreviewRequest.MAX_IMAGE_URL) to byteArrayOf(1))
        for (bad in listOf(tooMany, tooBig, notText, notBase64, longUrl, JsonArray(emptyList()))) {
            assertEquals("badinput", assertFailsWith<PreviewInputException>(bad.toString().take(80)) { PreviewRequest.parse(request(bad)) }.code)
        }
    }
}
