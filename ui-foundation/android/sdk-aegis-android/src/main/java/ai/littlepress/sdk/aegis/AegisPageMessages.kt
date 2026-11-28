package ai.littlepress.sdk.aegis

import ai.littlepress.sdk.export.aegis.AegisUiRuntimeLimits
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull

/**
 * What the Host does with one checked page message before any Host work starts: the notices
 * `report` and `content_size`, the request-ID history, the answer while paused, failures the page
 * reports and the link checks. [AegisController] acts on the [Step]. This holds no Android state,
 * so the shared conformance set (`ui-foundation/surface/contracts/fixtures/aegis-ui-host-conformance.json`)
 * drives it in JVM tests, as the Web and iOS tests drive their Hosts.
 */
internal class AegisPageMessages(
    /** The artifact's and the Host policy's client effects, and the origins a link may open. */
    private val artifactEffects: List<String>,
    private val policyEffects: Set<String>,
    private val allowedOrigins: Set<String>,
    private val autoHeight: Boolean,
    private val maxContentHeightDp: Int,
) {
    sealed interface Step {
        /** `report`: give it to the Host. Both fields are the program's untrusted text. */
        data class Report(val name: String, val data: JsonElement) : Step
        /** `content_size`: the program area's new height in dp, already within the Host's limit. */
        data class ContentHeight(val dp: Int, val overflows: Boolean = false) : Step
        /** Answer the request with this transport error and start nothing. */
        data class Refuse(val code: String) : Step
        /** Stop the program: `failed:<code>`, or plain `failed` without a code. */
        data class Fail(val code: String?) : Step
        /** Go on with the kind's own handling. */
        data object Handle : Step
        data object Ignore : Step
    }

    /** [drawn]: the program's first frame is on the screen. */
    fun route(kind: String, requestId: String, payload: JsonObject, paused: Boolean, drawn: Boolean, history: AegisRequestHistory): Step {
        // Notices from `aegis-quickjs-ui`: they ask for nothing and take no request slot.
        if (kind == "report") {
            val name = (payload["name"] as? JsonPrimitive)?.contentOrNull ?: return Step.Ignore
            val data = payload["data"] ?: JsonNull
            // The fixed code sent a message the contract refuses; the Web Host fails the same way.
            if (!reportFits(data)) return Step.Fail("invalid_message")
            return Step.Report(name, data)
        }
        if (kind == "content_size") {
            val height = (payload["height"] as? JsonPrimitive)?.intOrNull ?: return Step.Ignore
            return if (autoHeight) Step.ContentHeight(height.coerceIn(1, maxContentHeightDp), height > maxContentHeightDp) else Step.Ignore
        }
        when (history.accept(kind, requestId, paused)) {
            AegisRequestHistory.Decision.CONFLICT -> return Step.Fail("request_conflict")
            // A new request while paused starts no Host work. The Web and iOS Hosts answer the same
            // code; an action still goes on, to answer from its cached result or with rejected/paused.
            AegisRequestHistory.Decision.SUSPENDED -> return if (kind == "invoke") Step.Handle else Step.Refuse("paused")
            else -> Unit
        }
        return when (kind) {
            // The page names why it stopped (`scene_limit`, `cpu_limit`, …); the decoder checked the code.
            "failed" -> Step.Fail((payload["code"] as? JsonPrimitive)?.contentOrNull)
            // A link only once the program is drawn, as on Web: the user sees what asks to open it.
            "client_effect" ->
                if (drawn && allowedOpenUrl(payload, artifactEffects, policyEffects, allowedOrigins)) Step.Handle
                else Step.Refuse("effect_rejected")
            "ready", "first_frame", "set_output", "invoke" -> Step.Handle
            // Kinds only the Host sends (`environment`, `state`, `result`, `pause`, `resume`, `dispose`).
            else -> Step.Fail("unexpected_message")
        }
    }

    companion object {
        /**
         * Whether a report's data fits the contract: at most `report_bytes` as compact JSON in
         * UTF-8. The generated decoder cannot check this, since a JSON Schema cannot count bytes.
         */
        fun reportFits(data: JsonElement): Boolean =
            data.toString().toByteArray(Charsets.UTF_8).size <= AegisUiRuntimeLimits.reportBytes

        /**
         * The failure code when the program's WebView page breaks: its renderer is gone, or the
         * page navigated away or did not load. iOS reports the same code for its web view.
         */
        const val PAGE_FAILED = "container_failed"

        /**
         * The asset key of the page's request for an on-demand module, or null when the request
         * has other keys or another nonce; such a request gets no answer.
         */
        fun moduleRequestKey(message: JsonObject, nonce: String): String? {
            val key = (message["asset_key"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            if (message.keys != setOf("type", "nonce", "asset_key") || (message["nonce"] as? JsonPrimitive)?.contentOrNull != nonce) return null
            return key
        }

        /**
         * The opaque image key of the page's request for an answer-authorized raster image, or
         * null when the request has other keys or another nonce; such a request gets no answer.
         */
        fun imageRequestKey(message: JsonObject, nonce: String): String? {
            val key = (message["image_key"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            if (message.keys != setOf("type", "nonce", "image_key") || (message["nonce"] as? JsonPrimitive)?.contentOrNull != nonce) return null
            return key
        }

        internal data class ImageSaveRequest(
            val filename: String,
            val mediaType: String,
            val dataBase64: String,
        )

        /**
         * Validates the exact keys and nonce of a Display-initiated canvas PNG export request, or
         * returns null when any key is missing, extra, or non-string.
         */
        fun imageSaveRequest(message: JsonObject, nonce: String): ImageSaveRequest? {
            if (message.keys != setOf("type", "nonce", "filename", "media_type", "data_base64")) return null
            if ((message["nonce"] as? JsonPrimitive)?.takeIf { it.isString }?.content != nonce) return null
            val filename = (message["filename"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null
            val mediaType = (message["media_type"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null
            val dataBase64 = (message["data_base64"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null
            return ImageSaveRequest(filename, mediaType, dataBase64)
        }
    }
}
