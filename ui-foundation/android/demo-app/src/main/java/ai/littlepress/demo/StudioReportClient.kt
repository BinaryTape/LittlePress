package ai.littlepress.demo

import ai.littlepress.demo.live.LiveClient
import ai.littlepress.demo.live.usableOrigin
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.suspendCancellableCoroutine
import ai.littlepress.sdk.compose.LittlePressRendererCapabilities
import ai.littlepress.sdk.runtime.StaticSurfaceDecoder
import ai.littlepress.sdk.runtime.WidgetSurfaceDecoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * A Report or a Widget from the studio's Playground service, as the web Playground asks for them.
 * The service answers with one JSON `data:` line per event; only a `completed` event carries the
 * result to show, since a partial one can still be replaced or followed by a failure. The token and
 * the question go to the address the user entered and nowhere else: redirects are not followed.
 */
internal object StudioReportClient {
    const val PATH = "/api/service/report-generations/stream"
    const val WIDGET_PATH = "/api/service/widget-generations/stream"

    /** The stream address for [address], or null unless it is `http(s)://host[:port]` with no path. */
    fun endpoint(address: String, path: String = PATH): String? {
        // One parse decides everything: a pasted page address (a path, a query, a `#lp-token=`
        // fragment, spaces) is refused here and the form says to enter the service address.
        val url = usableOrigin(address)?.toHttpUrlOrNull() ?: return null
        if (url.encodedPath != "/" || url.query != null || url.fragment != null || url.username.isNotEmpty() || url.password.isNotEmpty()) return null
        val host = if (':' in url.host) "[${url.host}]" else url.host
        return "${url.scheme}://$host:${url.port}$path"
    }

    /** [input] as a token: trimmed, or null when it is empty or holds characters a header cannot carry. */
    fun normalizedToken(input: String): String? = LiveClient.usableToken(input)?.takeIf { it.isNotEmpty() }

    private val http = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        // A Report can take minutes; the service keeps the stream alive with events.
        .readTimeout(300, TimeUnit.SECONDS)
        .followRedirects(false)
        .followSslRedirects(false)
        .build()

    suspend fun generate(
        endpoint: String,
        token: String,
        question: String,
        material: String,
        chinese: Boolean,
        requestId: String = UUID.randomUUID().toString(),
    ): ReportSample {
        val id = requestId
        val body = buildJsonObject {
            put("contract_version", "1.0")
            put("request_id", id)
            put("question", question)
            put("locale", if (chinese) "zh-CN" else "en-US")
            if (material.isNotEmpty()) put("answer", material)
        }
        return stream(endpoint, token, body) { completed(it, id) }
    }

    /**
     * One Widget for [question], drawn by this app's Compose SDK: the request declares this
     * renderer's catalog and capabilities, as a Host's backend would. Returns the completed
     * `SurfaceArtifact` as JSON for [ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface].
     * No Host actions are offered, so the Widget's own controls work and nothing calls the app.
     * [onPartial] gets the Widget so far each time an event brings one ([partialWidget]), as the web
     * Playground draws it; the surface keeps its identity across them. It is called on the reading
     * thread.
     */
    suspend fun generateWidget(
        endpoint: String,
        token: String,
        question: String,
        material: String,
        chinese: Boolean,
        requestId: String = UUID.randomUUID().toString(),
        onPartial: (String) -> Unit = {},
    ): String {
        val id = requestId
        val body = buildJsonObject {
            put("contract_version", "1.0")
            put("request_id", id)
            put("question", question)
            if (material.isNotEmpty()) put("answer", material)
            put("actions", buildJsonObject {
                put("allowed", JsonArray(emptyList()))
                put("required", JsonArray(emptyList()))
            })
            put("locale", if (chinese) "zh-CN" else "en-US")
            put("footprint", "narrow")
            put("state", "success")
            put("chrome", buildJsonObject {
                put("frame", "card")
                put("section_dividers", "subtle")
                put("item_dividers", "inset")
            })
            put("render_target", buildJsonObject {
                put("protocol", "a2ui")
                put("protocol_version", "1.0")
                put("catalog", buildJsonObject {
                    put("id", ATLAS_CATALOG)
                    put("version", StaticSurfaceDecoder.CATALOG_VERSION)
                })
                put("capabilities", JsonArray(LittlePressRendererCapabilities.all.map { JsonPrimitive(it) }))
            })
        }
        return stream(endpoint, token, body) { data ->
            partialWidget(data, id)?.let(onPartial)
            completedWidget(data, id)
        }
    }

    /** The catalog the Compose SDK draws (the service's Atlas catalog). */
    const val ATLAS_CATALOG = "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json"

    private suspend fun <T> stream(endpoint: String, token: String, body: JsonObject, completed: (String) -> T?): T {
        val key = normalizedToken(token) ?: throw StudioReportError.InvalidToken
        val request = Request.Builder()
            .url(endpoint)
            .header("Authorization", "Bearer $key")
            .header("Accept", "text/event-stream")
            .post(body.toString().toRequestBody("application/json".toMediaType()))
            .build()
        val call = http.newCall(request)
        val response = call.await()
        return coroutineScope {
            val reading = async(Dispatchers.IO) { response.use { read(it, completed) } }
            // Leaving the page cancels this coroutine: cancelling the call ends the blocking read.
            try { reading.await() } finally { call.cancel() }
        }
    }

    private fun <T> read(response: Response, completed: (String) -> T?): T {
        if (response.code != 200) throw StudioReportError.Http(response.code)
        val body = response.body ?: throw StudioReportError.Invalid
        val type = body.contentType()?.let { "${it.type}/${it.subtype}" }
        if (type != "text/event-stream") throw StudioReportError.Invalid
        val source = body.source()
        while (true) {
            val line = try { source.readUtf8Line() } catch (_: IOException) { null } ?: throw StudioReportError.Incomplete
            if (!line.startsWith("data:")) continue
            completed(line.removePrefix("data:").trim())?.let { return it }
        }
    }

    /** The artifact of a `completed` Widget event for [id] as JSON, null for any other progress event. */
    fun completedWidget(data: String, id: String): String? {
        val event = completedEvent(data, id) ?: return null
        val artifact = event["artifact"] as? JsonObject ?: throw StudioReportError.Invalid
        // Read the way the surface will read it, so a broken artifact is an error here, not a blank card.
        if (runCatching { WidgetSurfaceDecoder.decode(artifact.toString()) }.isFailure) throw StudioReportError.Invalid
        return artifact.toString()
    }

    /**
     * The Widget so far, as JSON: the artifact of any event of this request that carries one before
     * the end, as the web Playground draws them (`progress` with stage `streaming` after each
     * section, then `surface` once the whole Widget is checked). Null for an event without one, for
     * the final events, and for a partial artifact the SDK cannot read (the next one, or the
     * completed one, replaces it; only the completed one must be readable).
     */
    fun partialWidget(data: String, id: String): String? {
        val event = runCatching { Json.parseToJsonElement(data) as? JsonObject }.getOrNull() ?: return null
        val kind = (event["event"] as? JsonPrimitive)?.content ?: return null
        if (kind in setOf("completed", "failed", "cancelled")) return null
        if ((event["request_id"] as? JsonPrimitive)?.content != id) return null
        val artifact = (event["artifact"] as? JsonObject)?.toString() ?: return null
        return artifact.takeIf { runCatching { WidgetSurfaceDecoder.decode(it) }.isSuccess }
    }

    /** A `completed` event for [id]; null for progress; an error for failed, cancelled or another request. */
    private fun completedEvent(data: String, id: String): JsonObject? {
        val event = runCatching { Json.parseToJsonElement(data) as? JsonObject }.getOrNull() ?: throw StudioReportError.Invalid
        val kind = (event["event"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: throw StudioReportError.Invalid
        if (kind == "failed" || kind == "cancelled") throw StudioReportError.Failed
        if (kind != "completed") return null
        val requestId = (event["request_id"] as? JsonPrimitive)?.takeIf { it.isString }?.content
        if (requestId != id) throw StudioReportError.Invalid
        return event
    }

    /** The report of a `completed` event for [id], null for any other progress event. */
    fun completed(data: String, id: String): ReportSample? {
        val event = completedEvent(data, id) ?: return null
        val document = event["report"] as? JsonObject ?: throw StudioReportError.Invalid
        return runCatching { PlaygroundSamples.parseReport(document, id, "The Playground report") }
            .getOrElse { throw StudioReportError.Invalid }
    }

    private suspend fun Call.await(): Response = suspendCancellableCoroutine { continuation ->
        continuation.invokeOnCancellation { cancel() }
        enqueue(object : Callback {
            override fun onResponse(call: Call, response: Response) = continuation.resume(response)
            override fun onFailure(call: Call, e: IOException) {
                if (!continuation.isCancelled) continuation.resumeWithException(StudioReportError.Unreachable)
            }
        })
    }
}

internal sealed class StudioReportError : Exception() {
    data object InvalidToken : StudioReportError()
    data object Unreachable : StudioReportError()
    data object Invalid : StudioReportError()
    data object Incomplete : StudioReportError()
    data object Failed : StudioReportError()
    data class Http(val status: Int) : StudioReportError()

    fun text(chinese: Boolean): String {
        fun t(english: String, zh: String) = if (chinese) zh else english
        return when (this) {
            InvalidToken -> t("Check the Playground token and try again.", "请核对 Playground 口令后重试。")
            is Http -> when (status) {
                401, 403 -> t("Check the Playground token and try again.", "请核对 Playground 口令后重试。")
                422 -> t("Check the question and add source material for offline generation.", "请检查题目，离线生成还需要填写材料。")
                else -> t("Playground returned HTTP $status. Check its address and model settings.", "Playground 返回 HTTP $status。请核对地址和模型设置。")
            }
            Unreachable -> t("Playground could not be reached. Check the address and that Playground is running.", "连不上 Playground。请核对地址，并确认 Playground 正在运行。")
            Invalid -> t("Playground did not return a result this app can read.", "Playground 返回的结果无法读取。")
            Incomplete -> t("The connection closed before the result was ready.", "结果生成完成前连接已断开。")
            Failed -> t("Playground could not finish. Check its model settings and try again.", "Playground 未能生成完成。请检查模型设置后重试。")
        }
    }
}
