package ai.littlepress.sdk.aegis

import ai.littlepress.sdk.export.aegis.AegisArtifactDecoder
import ai.littlepress.sdk.export.aegis.AegisDecodeResult
import ai.littlepress.sdk.export.aegis.AegisRuntimeReference
import ai.littlepress.sdk.runtime.StaticNode
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage

/**
 * Adapt the optional Aegis SDK to the Compose Answer hook. [readSource] belongs to the current
 * Answer. [installedRuntime] returns a reader only for an installed id, version and manifest hash.
 * [sceneScripts] is [AegisViewOptions.sceneScripts] for every program of the Answer.
 */
fun createAnswerAegisRenderer(
    readSource: AegisSourceReader,
    installedRuntime: (AegisRuntimeReference) -> AegisRuntimeReader?,
    imageReader: AegisImageReader? = null,
    allowedImageKeys: Set<String>? = null,
    saveImage: AegisImageSaver? = null,
    sceneScripts: Boolean = false,
    environment: @Composable () -> AegisEnvironment = { AegisEnvironment() },
): @Composable (StaticNode, Modifier) -> Unit = { node, modifier ->
    val rawArtifact = node.props["artifact"].toString()
    val maxHeight = (node.props["maxHeight"] as? JsonPrimitive)?.intOrNull?.takeIf { it in 120..4000 } ?: 4000
    val fallback = ((node.props["fallback"] as? JsonObject)?.get("text") as? JsonPrimitive)
        ?.takeIf { it.isString }?.content ?: "Interactive block unavailable."
    val look = environment()
    key(rawArtifact, maxHeight, readSource, installedRuntime, imageReader, allowedImageKeys, saveImage, sceneScripts) {
        AndroidView(
            modifier = modifier,
            factory = { context ->
                val bytes = rawArtifact.encodeToByteArray()
                val artifact = (AegisArtifactDecoder.decode(bytes) as? AegisDecodeResult.Valid)?.artifact
                val runtime = artifact?.runtime
                val reader = runtime?.let(installedRuntime)
                AegisView(context, AegisViewOptions(
                    rawArtifact = bytes,
                    policy = AegisPolicy(true, listOfNotNull(runtime.takeIf { reader != null }), emptySet(), emptySet(), emptySet(), fallback),
                    sourceReader = AegisSourceReader { assetKey, maximum, cancellation ->
                        if (assetKey != artifact?.source?.assetKey) unavailable("source_unavailable")
                        else readSource.read(assetKey, maximum, cancellation)
                    },
                    runtimeReader = reader ?: AegisRuntimeReader { _, _, _ -> unavailable("runtime_unavailable") },
                    state = LocalAnswerState,
                    actions = emptyMap(),
                    environment = look,
                    maxContentHeightDp = maxHeight,
                    imageReader = imageReader,
                    allowedImageKeys = allowedImageKeys,
                    saveImage = saveImage,
                    sceneScripts = sceneScripts,
                ))
            },
            update = { it.controller.updateEnvironment(look) },
            onRelease = { it.controller.dispose() },
        )
    }
}

private fun <T> unavailable(code: String): CompletionStage<T> =
    CompletableFuture.failedFuture(IllegalArgumentException(code))

private object LocalAnswerState : AegisStateBinding {
    override fun current() = AegisStateSnapshot(0, JsonObject(emptyMap()))
    override fun subscribe(listener: (AegisStateSnapshot) -> Unit): AutoCloseable = AutoCloseable {}
    override fun commit(name: String, value: JsonElement, expectedRevision: Long): CompletionStage<AegisStateSnapshot> =
        unavailable("output_not_declared")
}
