package ai.littlepress.sdk.aegis

import ai.littlepress.sdk.export.aegis.AegisRuntimeAsset
import ai.littlepress.sdk.export.aegis.AegisRuntimeAssets as ManifestAssets
import ai.littlepress.sdk.export.aegis.AegisRuntimeDecoder
import ai.littlepress.sdk.export.aegis.AegisRuntimeReference
import ai.littlepress.sdk.export.aegis.AegisRuntimeLimits
import ai.littlepress.sdk.export.aegis.AegisUiImageLimits
import ai.littlepress.sdk.export.aegis.AegisUiRuntimeDecoder
import ai.littlepress.sdk.export.aegis.AegisUiRuntimeLimits
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import kotlinx.serialization.json.JsonPrimitive
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CompletionStage
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

private val PAGE_POLICY = Regex("""<meta http-equiv="Content-Security-Policy" content="([^"]+)">""")

/** One verified file the program page serves, with its media type and extra response headers. */
internal class ServedProgramFile(val bytes: ByteArray, val mediaType: String, val headers: Map<String, String> = emptyMap())

/** What the program page serves at [path], or null (404). */
internal fun servedProgramFile(runtime: VerifiedRuntime, path: String?): ServedProgramFile? = when (path) {
    "/bootstrap.html" -> ServedProgramFile(runtime.html, "text/html")
    "/bootstrap.js" -> ServedProgramFile(runtime.bootstrap, "text/javascript")
    // Loaded by the bootstrap (integrity-checked) and as the program's Worker.
    "/display.js" -> if (runtime.servesScripts) ServedProgramFile(runtime.display, "text/javascript") else null
    "/worker.js" -> runtime.workerPolicy?.let { ServedProgramFile(runtime.worker, "text/javascript", mapOf("Content-Security-Policy" to it)) }
    else -> null
}

/** The reader is scoped by the Host to one authenticated, installed runtime bundle. */
fun interface AegisRuntimeReader {
    fun read(assetKey: String, maximumBytes: Int, cancellation: AegisCancellation): CompletionStage<ByteArray>
}

internal class VerifiedRuntime(
    val html: ByteArray,
    val bootstrap: ByteArray,
    /** The verified display and Worker scripts (strict UTF-8). */
    val display: ByteArray,
    val worker: ByteArray,
    /** `aegis-quickjs-ui`: more message kinds, content height and on-demand modules. */
    val ui: Boolean = false,
    /**
     * `aegis-quickjs-ui` after `2.0.0`: the bootstrap loads `display.js` and `worker.js` from its
     * own origin, where the page serves [display] and [worker], and the launch carries neither.
     */
    val servesScripts: Boolean = false,
    /** On-demand modules named in the verified manifest, by asset key; read only when asked for. */
    val modules: Map<String, AegisRuntimeAsset> = emptyMap(),
    /** Verified Host-authorized raster image limits from a 2.1.0+ manifest, or null for 2.0.0 / 2d. */
    val imageLimits: AegisUiImageLimits? = null,
) {
    /** Modules already read and checked against the manifest, so a second request skips both. */
    val moduleSources = ConcurrentHashMap<String, String>()

    /**
     * The page's Content Security Policy from the verified `bootstrap.html`, sent again with a
     * served `worker.js`: a Worker started from a URL takes its policy from its own response, not
     * from the page as a `blob:` Worker did.
     */
    val workerPolicy: String? = if (!servesScripts) null else
        checkNotNull(PAGE_POLICY.find(html.toString(Charsets.UTF_8))?.groupValues?.get(1)) { "bootstrap.html has no Content-Security-Policy" }

    /**
     * The display and Worker sources as JSON members, escaped once off the main thread, for runtimes
     * that take them in the launch message; empty when the page serves them ([servesScripts]). Every
     * launch splices this text instead of re-encoding about 1.5 MB.
     */
    val launchMembers: String = if (servesScripts) "" else
        "\"displaySource\":${JsonPrimitive(display.toString(Charsets.UTF_8))},\"workerSource\":${JsonPrimitive(worker.toString(Charsets.UTF_8))}"
}

internal object AegisRuntimeAssets {
    /**
     * Runtimes already verified in this process, keyed by `id + version + manifestSha256` so
     * dual-pin hosts keep `2.0.0` and `2.1.0` caches strictly isolated.
     */
    private val verifiedByManifest = ConcurrentHashMap<String, VerifiedRuntime>()

    internal fun cacheKey(reference: AegisRuntimeReference): String =
        "${reference.id}\u0000${reference.version}\u0000${reference.manifestSha256}"

    internal fun clearCacheForTests() {
        verifiedByManifest.clear()
    }

    private const val manifestBudget = AegisRuntimeLimits.manifestBytes
    private const val fileBudget = AegisRuntimeLimits.runtimeBytes
    private const val totalBudget = AegisRuntimeLimits.runtimeBytes

    fun load(
        reference: AegisRuntimeReference,
        reader: AegisRuntimeReader,
        cancellation: AegisCancellation,
        executor: Executor,
    ): CompletionStage<VerifiedRuntime> = verifiedByManifest[cacheKey(reference)]?.let { cached ->
        if (cancellation.isCancelled) CompletableFuture.failedFuture(IllegalStateException("cancelled"))
        else CompletableFuture.completedFuture(cached)
    } ?: CompletableFuture.supplyAsync({
        fun read(key: String, maximum: Int): ByteArray {
            check(!cancellation.isCancelled)
            val bytes = reader.read(key, maximum, cancellation).toCompletableFuture().get(10, TimeUnit.SECONDS).copyOf()
            check(!cancellation.isCancelled && bytes.size <= maximum)
            return bytes
        }
        val manifestBytes = read("manifest.json", manifestBudget)
        check(sha256(manifestBytes) == reference.manifestSha256)
        val ui = reference.id == AegisUiRuntimeDecoder.runtimeId
        val assets: ManifestAssets
        val modules: List<AegisRuntimeAsset>
        val imageLimits: AegisUiImageLimits?
        if (ui) {
            val manifest = AegisUiRuntimeDecoder.decodeManifest(manifestBytes)
            check(manifest.runtimeId == reference.id && manifest.runtimeVersion == reference.version)
            assets = manifest.assets
            modules = manifest.modules
            imageLimits = manifest.imageLimits
        } else {
            val manifest = AegisRuntimeDecoder.decodeManifest(manifestBytes)
            check(manifest.runtimeId == reference.id && manifest.runtimeVersion == reference.version)
            assets = manifest.assets
            modules = emptyList()
            imageLimits = null
        }
        val budget = if (ui) AegisUiRuntimeLimits.runtimeBytes else fileBudget
        val expected = mapOf(
            "bootstrap_html" to Triple(assets.bootstrapHtml, "bootstrap.html", "text/html"),
            "bootstrap_script" to Triple(assets.bootstrapScript, "bootstrap.js", "text/javascript"),
            "display_script" to Triple(assets.displayScript, "display.js", "text/javascript"),
            "worker_script" to Triple(assets.workerScript, "worker.js", "text/javascript"),
        )
        var total = 0L
        val verified = expected.mapValues { (_, identity) ->
            val descriptor = identity.first
            check(descriptor.assetKey == identity.second && descriptor.mediaType == identity.third)
            check(descriptor.sizeBytes in 1..budget.toLong())
            total += descriptor.sizeBytes
            check(total <= budget)
            val bytes = read(descriptor.assetKey, descriptor.sizeBytes.toInt())
            check(bytes.size.toLong() == descriptor.sizeBytes && sha256(bytes) == descriptor.sha256)
            bytes
        }
        VerifiedRuntime(
            verified.getValue("bootstrap_html"),
            verified.getValue("bootstrap_script"),
            verified.getValue("display_script").also(::strictText),
            verified.getValue("worker_script").also(::strictText),
            ui,
            // 2.0.0 is frozen with a bootstrap that requires both sources in the launch.
            ui && reference.version != "2.0.0",
            modules.associateBy { it.assetKey },
            imageLimits,
        ).also { verifiedByManifest.putIfAbsent(cacheKey(reference), it) }
    }, executor)

    /**
     * One on-demand module named in [runtime]'s verified manifest, read through the Host's reader
     * and checked against the manifest's length and hash before any of it reaches the page.
     */
    fun module(
        runtime: VerifiedRuntime,
        assetKey: String,
        reader: AegisRuntimeReader,
        cancellation: AegisCancellation,
        executor: Executor,
        timeoutMs: Long = MODULE_READ_TIMEOUT_MS,
    ): CompletionStage<String> {
        runtime.moduleSources[assetKey]?.let { return CompletableFuture.completedFuture(it) }
        val descriptor = runtime.modules[assetKey]
            ?: return CompletableFuture.failedFuture(AegisModuleReadException("module_unavailable"))
        return CompletableFuture.supplyAsync({
            if (cancellation.isCancelled) throw AegisModuleReadException("cancelled")
            if (descriptor.sizeBytes !in 1..AegisUiRuntimeLimits.runtimeBytes.toLong()) throw AegisModuleReadException("asset_length_mismatch")
            val reading = reader.read(descriptor.assetKey, descriptor.sizeBytes.toInt(), cancellation).toCompletableFuture()
            val bytes = try {
                reading.get(timeoutMs, TimeUnit.MILLISECONDS).copyOf()
            } catch (error: TimeoutException) {
                reading.cancel(true)
                throw AegisModuleReadException("asset_timeout", error)
            } catch (error: Exception) {
                throw AegisModuleReadException(if (cancellation.isCancelled) "cancelled" else "asset_read_failed", error)
            }
            if (cancellation.isCancelled) throw AegisModuleReadException("cancelled")
            // As on Web: more bytes than listed is too large, fewer is a length mismatch.
            if (bytes.size.toLong() > descriptor.sizeBytes) throw AegisModuleReadException("asset_too_large")
            if (bytes.size.toLong() != descriptor.sizeBytes) throw AegisModuleReadException("asset_length_mismatch")
            if (sha256(bytes) != descriptor.sha256) throw AegisModuleReadException("asset_hash_mismatch")
            val text = try { strictText(bytes) } catch (error: CharacterCodingException) { throw AegisModuleReadException("asset_encoding", error) }
            text.also { runtime.moduleSources.putIfAbsent(assetKey, it) }
        }, executor)
    }

    /** As long as the Web host waits for a module. */
    internal const val MODULE_READ_TIMEOUT_MS = 10_000L

    private fun strictText(bytes: ByteArray): String = StandardCharsets.UTF_8.newDecoder()
        .onMalformedInput(CodingErrorAction.REPORT)
        .onUnmappableCharacter(CodingErrorAction.REPORT)
        .decode(ByteBuffer.wrap(bytes)).toString()

    private fun sha256(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256")
        .digest(bytes).joinToString("") { "%02x".format(it.toInt() and 255) }
}

/**
 * Why an on-demand module was not given to the page. [code] is the one Web hosts report:
 * `module_unavailable`, `asset_read_failed`, `asset_timeout`, `asset_too_large`, `asset_length_mismatch`,
 * `asset_hash_mismatch`, `asset_encoding`, or `cancelled` (the view stopped; not reported).
 */
internal class AegisModuleReadException(val code: String, cause: Throwable? = null) : Exception(code, cause)
