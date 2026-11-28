package ai.littlepress.preview

import ai.littlepress.sdk.runtime.StaticSurface
import ai.littlepress.sdk.runtime.StaticSurfaceDecoder
import kotlinx.serialization.json.*
import kotlin.math.roundToInt

class PreviewInputException(val code: String, message: String, val status: Int = 400) : IllegalArgumentException(message)
private data class DeviceProfile(val widthPx: Int, val heightPx: Int, val density: Float)
/**
 * Google's published screen pixels, at the density Android Studio's own device list gives each
 * phone (platform/tools/adt/idea commit ae3a1b85, DeviceMenuActionTest.kt): Pixel 10 Pro is
 * xxhdpi (3x, 427 dp wide) and Pixel 11 Pro Fold is 390 dpi (2.4375x), so the folded screen is
 * about 443 dp wide and the unfolded one about 852 dp.
 */
private val DEVICE_PROFILES = mapOf(
    "pixel-10-pro" to DeviceProfile(1280, 2856, 3f),
    "pixel-11-pro-fold-folded" to DeviceProfile(1080, 2342, 2.4375f),
    "pixel-11-pro-fold-unfolded" to DeviceProfile(2076, 2152, 2.4375f),
)

/**
 * With [fitContent] the image is as tall as the content, up to [heightDp] (at most
 * [FIT_CONTENT_MAX_DP]); without it the canvas is at most [heightDp] tall, as before.
 */
data class PreviewRequest(
    val surface: StaticSurface,
    val widthDp: Float,
    val heightDp: Float,
    val density: Float,
    val deviceProfile: String? = null,
    val fitContent: Boolean = false,
    /** Host-supplied images by the URL the surface names, as encoded bytes; never fetched. */
    val images: Map<String, ByteArray> = emptyMap(),
) {
    constructor(surface: StaticSurface, widthDp: Int, heightDp: Int, density: Int) :
        this(surface, widthDp.toFloat(), heightDp.toFloat(), density.toFloat())
    val widthPx get() = deviceProfile?.let { DEVICE_PROFILES.getValue(it).widthPx } ?: (widthDp * density).roundToInt()
    val heightPx get() = deviceProfile?.let { DEVICE_PROFILES.getValue(it).heightPx } ?: (heightDp * density).roundToInt()
    companion object {
        const val MAX_BYTES = 2 * 1024 * 1024
        const val MAX_PIXELS = 5_120_000
        /** The widest canvas: the unfolded Pixel 11 Pro Fold's full page, 852 dp less two 16 dp margins. */
        const val MAX_WIDTH_DP = 820
        /** Tallest full-page image; longer content is cut here and reported as truncated. */
        const val FIT_CONTENT_MAX_DP = 4000
        /** Full-page images are always 2x: sharp enough, and under half the memory of 3x. */
        const val FIT_CONTENT_DENSITY = 2
        const val MAX_IMAGES = 16
        const val MAX_IMAGE_BYTES = 512 * 1024
        const val MAX_IMAGE_URL = 2048

        /**
         * `images`: the URL each image has in the surface data, mapped to its encoded bytes in
         * standard base64. The worker never downloads an image; like an app using the SDK, the
         * caller hands over the ones it has.
         */
        private fun images(value: JsonElement?): Map<String, ByteArray> {
            if (value == null) return emptyMap()
            require(value is JsonObject && value.size <= MAX_IMAGES) { "images must be an object of at most $MAX_IMAGES entries" }
            return value.entries.associate { (url, encoded) ->
                require(url.length in 1..MAX_IMAGE_URL) { "Invalid image URL" }
                val text = (encoded as? JsonPrimitive)?.takeIf { it.isString }?.content ?: error("Image data must be base64 text")
                val bytes = try { java.util.Base64.getDecoder().decode(text) } catch (e: IllegalArgumentException) { error("Image data must be base64 text") }
                require(bytes.size <= MAX_IMAGE_BYTES) { "Image exceeds 512 KiB" }
                url to bytes
            }
        }
        fun parse(bytes: ByteArray): PreviewRequest {
            if (bytes.size > MAX_BYTES) throw PreviewInputException("payload", "Request exceeds 2 MiB", 413)
            try {
                val source = bytes.decodeToString(throwOnInvalidSequence = true)
                StaticSurfaceDecoder.checkJsonBounds(source)
                val body = Json.parseToJsonElement(source) as? JsonObject ?: error("Expected JSON object")
                require(body.keys.all { it in setOf("surface", "width_dp", "height_dp", "density", "device_profile", "fit_content", "images") }) { "Unknown request field" }
                val images = images(body["images"])
                if ("device_profile" in body) {
                    require(body.keys - "images" == setOf("surface", "device_profile")) { "Device profile cannot be combined with custom dimensions or density" }
                    val profile = (body["device_profile"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                    val device = DEVICE_PROFILES[profile]
                    require(device != null) { "Unknown device profile" }
                    val surface = body["surface"] as? JsonObject ?: error("Missing surface object")
                    return PreviewRequest(StaticSurfaceDecoder.decode(surface.toString()),
                        device.widthPx / device.density, device.heightPx / device.density,
                        device.density, profile, images = images)
                }
                fun int(name: String, default: Int? = null): Int {
                    val value = body[name] ?: return default ?: error("Missing $name")
                    require(value is JsonPrimitive && !value.isString) { "$name must be an integer" }
                    return value.intOrNull ?: error("$name must be an integer")
                }
                val fitContent = body["fit_content"]?.let {
                    require(it is JsonPrimitive && !it.isString && it.booleanOrNull != null) { "fit_content must be a boolean" }
                    it.boolean
                } ?: false
                if (fitContent) {
                    val width = int("width_dp")
                    val height = int("height_dp", FIT_CONTENT_MAX_DP)
                    val density = int("density", FIT_CONTENT_DENSITY)
                    require(width in 320..MAX_WIDTH_DP && height in 200..FIT_CONTENT_MAX_DP && density == FIT_CONTENT_DENSITY) { "Invalid full-page viewport or density" }
                    // These ranges bound the canvas at 1640 x 8000 px, so MAX_PIXELS does not apply here.
                    val surface = body["surface"] as? JsonObject ?: error("Missing surface object")
                    return PreviewRequest(StaticSurfaceDecoder.decode(surface.toString()),
                        width.toFloat(), height.toFloat(), density.toFloat(), fitContent = true, images = images)
                }
                val width = int("width_dp")
                val height = int("height_dp", 1000)
                val density = int("density", 2)
                require(width in 320..MAX_WIDTH_DP && height in 200..1600 && density in 1..2) { "Invalid viewport or density" }
                require(width.toLong() * height * density * density <= MAX_PIXELS) { "Pixel limit" }
                val surface = body["surface"] as? JsonObject ?: error("Missing surface object")
                return PreviewRequest(StaticSurfaceDecoder.decode(surface.toString()),
                    width.toFloat(), height.toFloat(), density.toFloat(), images = images)
            } catch (e: PreviewInputException) { throw e }
            catch (e: Exception) { throw PreviewInputException("badinput", e.message?.take(200) ?: "Invalid request") }
        }
    }
}
