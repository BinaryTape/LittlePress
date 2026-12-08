package ai.littlepress.sdk.export.aegis

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement

/**
 * Validates `aegis-quickjs-ui` bridge data against the Python owner's generated schemas. The
 * envelope has the first runtime's fields and three more kinds, `report` and `content_size` from
 * the page and `environment` from the Host, so it decodes into the same [AegisEnvelope].
 */
object AegisUiRuntimeDecoder {
    const val runtimeId: String = "aegis-quickjs-ui"

    private val json = Json { ignoreUnknownKeys = false }
    private val schemas: JsonObject by lazy { json.parseToJsonElement(aegisUiRuntimeSchemasJson) as JsonObject }

    fun decodeManifest(bytes: ByteArray): AegisUiRuntimeManifest {
        val manifest: AegisUiRuntimeManifest = AegisRuntimeDecoder.decodeAgainst(
            schemas, bytes, "manifest", AegisUiRuntimeLimits.manifestBytes,
        ) { json.decodeFromJsonElement(it) }
        val assets = manifest.assets
        val fixed = listOf(assets.bootstrapHtml, assets.bootstrapScript, assets.displayScript, assets.workerScript)
        val total = fixed.sumOf { it.sizeBytes } + manifest.modules.sumOf { it.sizeBytes }
        require(total <= AegisUiRuntimeLimits.runtimeBytes) { "invalid_runtime_manifest" }
        require(manifest.modules.size <= AegisUiRuntimeLimits.modules) { "invalid_runtime_manifest" }
        require(manifest.modules.map { it.assetKey }.toSet().size == manifest.modules.size) { "invalid_runtime_manifest" }
        // A module is a script with a name of its own, as the Python owner checks.
        val reserved = fixed.map { it.assetKey }.toSet() + "manifest.json"
        require(manifest.modules.all {
            it.mediaType == "text/javascript" && it.assetKey.endsWith(".js") && it.assetKey !in reserved &&
                it.sizeBytes in 1..AegisUiRuntimeLimits.runtimeBytes.toLong()
        }) { "invalid_runtime_manifest" }
        when (manifest.runtimeVersion) {
            "2.0.0" -> require(manifest.imageLimits == null) { "invalid_runtime_manifest" }
            "2.1.0", "2.2.0", "2.3.0" -> {
                val limits = requireNotNull(manifest.imageLimits) { "invalid_runtime_manifest" }
                require(limits.totalBytes >= limits.maxBytes) { "invalid_runtime_manifest" }
                require(limits.maxPixels.toLong() <= limits.maxSide.toLong() * limits.maxSide.toLong()) { "invalid_runtime_manifest" }
                require(limits.mediaTypes.toSet().size == limits.mediaTypes.size) { "invalid_runtime_manifest" }
            }
            else -> throw IllegalArgumentException("invalid_runtime_manifest")
        }
        return manifest
    }

    fun decodeEnvelope(bytes: ByteArray): AegisEnvelope = AegisRuntimeDecoder.decodeAgainst(
        schemas, bytes, "envelope", AegisUiRuntimeLimits.messageBytes,
    ) { json.decodeFromJsonElement(it) }

    /** The Host environment (theme, locale, reduced motion and an optional appearance), as sent at launch and in `environment`. */
    fun decodeEnvironment(bytes: ByteArray): JsonObject = AegisRuntimeDecoder.decodeAgainst(
        schemas, bytes, "environment", AegisUiRuntimeLimits.messageBytes,
    ) { it as JsonObject }
}
