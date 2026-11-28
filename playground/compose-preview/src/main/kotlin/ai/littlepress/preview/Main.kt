package ai.littlepress.preview

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import java.awt.EventQueue
import java.net.InetSocketAddress
import java.util.concurrent.*
import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.atomic.AtomicBoolean
import ai.littlepress.sdk.compose.a2ui.StaticRendererExtension
import ai.littlepress.sdk.runtime.StaticSurfaceDecoder
import kotlinx.serialization.json.*

class PreviewServer(
    port: Int = 8210,
    extensions: List<StaticRendererExtension> = emptyList(),
    private val deadlineMillis: Long = 15_000,
    private val terminate: () -> Unit = { Runtime.getRuntime().halt(70) },
    private val renderForTest: ((PreviewRequest) -> PreviewPng)? = null,
    bind: String = "127.0.0.1",
) : AutoCloseable {
    private val server = HttpServer.create(InetSocketAddress(bind, port), 16)
    private val admission = Semaphore(3) // one render and at most two waiting requests
    private val http = ThreadPoolExecutor(8, 8, 0, TimeUnit.SECONDS, ArrayBlockingQueue(16), ThreadPoolExecutor.CallerRunsPolicy())
    private val queue = ThreadPoolExecutor(1, 1, 0, TimeUnit.SECONDS, ArrayBlockingQueue(2))
    private val renderer = PreviewRenderer(extensions)
    private val watchdog = Executors.newSingleThreadScheduledExecutor()
    private val healthy = AtomicBoolean(true)
    val port: Int get() = server.address.port

    init {
        server.executor = http
        server.createContext("/health") { exchange ->
            exchange.use {
                if (it.requestURI.path != "/health" || it.requestMethod != "GET") failure(it, 400, "badinput", "Expected GET /health")
                else if (!healthy.get()) failure(it, 503, "renderfailed", "Renderer deadline exceeded; worker is exiting")
                else send(it, 200, "application/json", buildJsonObject {
                    put("status", "ok")
                    put("renderer", "compose-desktop")
                    put("version", StaticSurfaceDecoder.RENDERER_VERSION)
                }.toString().toByteArray())
            }
        }
        server.createContext("/") { exchange ->
            exchange.use { it ->
                if (it.requestURI.path != "/render" || it.requestMethod != "POST") {
                    failure(it, 400, "badinput", "Expected POST /render")
                    return@use
                }
                if (!admission.tryAcquire()) { failure(it, 503, "busy", "Preview queue is full"); return@use }
                val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(deadlineMillis)
                try {
                    if (!healthy.get()) throw PreviewInputException("renderfailed", "Worker is exiting", 503)
                    val contentType = it.requestHeaders.getFirst("Content-Type")?.substringBefore(';')?.trim()
                    if (contentType != "application/json") throw PreviewInputException("badinput", "Expected application/json")
                    val length = it.requestHeaders.getFirst("Content-Length")?.toLongOrNull()
                    if (length != null && length > PreviewRequest.MAX_BYTES) throw PreviewInputException("payload", "Request exceeds 2 MiB", 413)
                    val bytes = it.requestBody.readNBytes(PreviewRequest.MAX_BYTES + 1)
                    val request = PreviewRequest.parse(bytes)
                    val started = AtomicBoolean(false)
                    val completed = AtomicBoolean(false)
                    val timedOut = AtomicBoolean(false)
                    val lifecycle = Any()
                    val future = queue.submit<PreviewPng> {
                        synchronized(lifecycle) {
                            if (System.nanoTime() >= deadline || timedOut.get()) throw PreviewInputException("busy", "Queue deadline exceeded", 503)
                            started.set(true)
                        }
                        try {
                            if (renderForTest != null) renderForTest.invoke(request)
                            else {
                                val result = AtomicReference<Result<PreviewPng>>()
                                EventQueue.invokeAndWait { result.set(runCatching { renderer.render(request) }) }
                                result.get().getOrThrow()
                            }
                        } finally { completed.set(true) }
                    }
                    fun expire() {
                        synchronized(lifecycle) {
                            if (!completed.get() && timedOut.compareAndSet(false, true)) {
                                future.cancel(true)
                                queue.purge()
                                if (started.get()) failStop()
                            }
                        }
                    }
                    val timer = watchdog.schedule(::expire, (deadline - System.nanoTime()).coerceAtLeast(0), TimeUnit.NANOSECONDS)
                    val png = try {
                        future.get((deadline - System.nanoTime()).coerceAtLeast(1), TimeUnit.NANOSECONDS)
                    } catch (e: TimeoutException) {
                        expire()
                        throw PreviewInputException(if (started.get()) "renderfailed" else "busy", "Preview deadline exceeded", if (started.get()) 500 else 503)
                    } catch (e: CancellationException) {
                        throw PreviewInputException(if (started.get()) "renderfailed" else "busy", "Preview deadline exceeded", if (started.get()) 500 else 503)
                    } finally { timer.cancel(false) }
                    it.responseHeaders.set("X-LittlePress-Preview-Width", png.width.toString())
                    it.responseHeaders.set("X-LittlePress-Preview-Height", png.height.toString())
                    it.responseHeaders.set("X-LittlePress-Preview-Density", densityHeader(request.density))
                    if (request.fitContent) {
                        // The page compares this with the image height to know the image is whole.
                        val measured = png.contentHeightPx ?: png.height
                        it.responseHeaders.set("X-LittlePress-Preview-Content-Height", contentHeightDp(measured, request.density))
                    }
                    it.responseHeaders.set("X-LittlePress-Preview-Diagnostics", asciiJson(JsonArray(png.diagnostics.map(::JsonPrimitive)).toString()))
                    send(it, 200, "image/png", png.bytes)
                } catch (e: PreviewInputException) { failure(it, e.status, e.code, e.message ?: "Invalid request") }
                catch (e: RejectedExecutionException) { failure(it, 503, "busy", "Preview queue is full") }
                catch (e: ExecutionException) {
                    val input = e.cause as? PreviewInputException
                    if (input != null) failure(it, input.status, input.code, input.message ?: "Invalid request")
                    else failure(it, 500, "renderfailed", "Compose rendering failed")
                }
                catch (e: Exception) {
                    System.err.println("Compose preview failed: ${e.javaClass.simpleName}")
                    failure(it, 500, "renderfailed", "Compose rendering failed")
                } finally { admission.release() }
            }
        }
    }
    private fun failStop() {
        if (healthy.compareAndSet(true, false)) {
            System.err.println("Compose render deadline exceeded; terminating worker with exit 70")
            // The timer is independent of HTTP and the UI thread. Skia/native work
            // cannot be safely interrupted, so a timeout must kill this JVM.
            watchdog.schedule({ terminate() }, 150, TimeUnit.MILLISECONDS)
        }
    }
    fun start() = server.start()
    override fun close() { server.stop(0); queue.shutdownNow(); http.shutdownNow(); watchdog.shutdownNow() }
}

/** The density the canvas was drawn at, unrounded: "2", "3" or "2.4375". */
internal fun densityHeader(density: Float): String = density.toString().removeSuffix(".0")

/** Content height in dp, without the density: "1570" or "1570.5". */
internal fun contentHeightDp(px: Int, density: Float): String {
    val dp = px / density
    return if (dp == dp.toInt().toFloat()) dp.toInt().toString() else "%.2f".format(java.util.Locale.ROOT, dp).trimEnd('0').trimEnd('.')
}

internal fun asciiJson(json: String): String = buildString {
    json.forEach { ch -> if (ch.code in 32..126) append(ch) else append("\\u${ch.code.toString(16).padStart(4, '0')}") }
}
private fun failure(exchange: HttpExchange, status: Int, code: String, message: String) = send(exchange, status, "application/json", buildJsonObject {
    put("error", buildJsonObject { put("code", code); put("message", message) })
}.toString().toByteArray())
private fun send(exchange: HttpExchange, status: Int, type: String, bytes: ByteArray) {
    exchange.responseHeaders.set("Content-Type", type)
    exchange.responseHeaders.set("Cache-Control", "no-store")
    exchange.sendResponseHeaders(status, bytes.size.toLong())
    exchange.responseBody.write(bytes)
}

fun main() {
    System.setProperty("sun.net.httpserver.maxReqTime", "15")
    System.setProperty("sun.net.httpserver.maxRspTime", "60")
    System.setProperty("sun.net.httpserver.maxConnections", "32")
    val port = System.getenv("LITTLEPRESS_COMPOSE_PREVIEW_PORT")?.toIntOrNull() ?: 8210
    require(port in 1024..65535) { "Invalid LITTLEPRESS_COMPOSE_PREVIEW_PORT" }
    // The default registry already draws every built-in component, Atlas charts included.
    val bind = System.getenv("LITTLEPRESS_COMPOSE_PREVIEW_BIND") ?: "127.0.0.1"
    require(bind == "127.0.0.1" || bind == "0.0.0.0") { "Invalid LITTLEPRESS_COMPOSE_PREVIEW_BIND" }
    val server = PreviewServer(port, bind = bind)
    Runtime.getRuntime().addShutdownHook(Thread { server.close() })
    server.start()
    println("Compose preview listening on http://$bind:${server.port} pid=${ProcessHandle.current().pid()}")
}
