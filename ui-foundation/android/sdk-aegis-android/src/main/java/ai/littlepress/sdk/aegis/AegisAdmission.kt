package ai.littlepress.sdk.aegis

import ai.littlepress.sdk.export.aegis.AegisArtifact
import ai.littlepress.sdk.export.aegis.AegisArtifactDecoder
import ai.littlepress.sdk.export.aegis.AegisContractLimits
import ai.littlepress.sdk.export.aegis.AegisDecodeResult
import ai.littlepress.sdk.export.aegis.AegisIssue
import ai.littlepress.sdk.export.aegis.AegisRuntimeReference
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.NoSuchAlgorithmException
import java.util.Collections
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/** Host settings are captured at the start of each admission. Asset keys are opaque to the SDK. */
data class AegisPolicy(
    val enabled: Boolean,
    val runtimes: List<AegisRuntimeReference>,
    val surfaceActions: Set<String>,
    val registeredActions: Set<String>,
    val clientEffects: Set<String>,
    val fallbackText: String,
    val maxSourceBytes: Int = AegisContractLimits.sourceBytes,
    val sourceTimeoutMs: Int = AegisContractLimits.sourceTimeoutMs,
)

sealed interface AegisPreparationResult {
    data class Ready(val artifact: AegisArtifact, val sourceText: String) : AegisPreparationResult
    data class Fallback(val reason: FallbackReason, val fallbackText: String) : AegisPreparationResult
    data class Failed(val code: FailureCode, val fallbackText: String, val issues: List<AegisIssue> = emptyList()) : AegisPreparationResult
}

enum class FallbackReason(val code: String) {
    DISABLED("disabled"),
    UNSUPPORTED_SCHEMA("unsupported_schema"),
    UNSUPPORTED_BRIDGE("unsupported_bridge"),
    RUNTIME_NOT_ALLOWED("runtime_not_allowed"),
    MISSING_ACTION("missing_action"),
    MISSING_CLIENT_EFFECT("missing_client_effect"),
}

enum class FailureCode(val code: String) {
    INVALID_POLICY("invalid_policy"),
    INVALID_ARTIFACT("invalid_artifact"),
    SOURCE_TOO_LARGE("source_too_large"),
    SOURCE_READ_FAILED("source_read_failed"),
    SOURCE_LENGTH_MISMATCH("source_length_mismatch"),
    SOURCE_HASH_MISMATCH("source_hash_mismatch"),
    SOURCE_ENCODING("source_encoding"),
    CRYPTO_UNAVAILABLE("crypto_unavailable"),
    SOURCE_TIMEOUT("source_timeout"),
    CANCELLED("cancelled"),
}

/** Cancellation only signals the reader; completion never waits for it to cooperate. */
class AegisCancellation {
    private val cancelled = AtomicBoolean(false)
    private val listeners = mutableListOf<() -> Unit>()
    @Volatile private var deadlineNanos = Long.MAX_VALUE

    val isCancelled: Boolean get() {
        if (!cancelled.get() && deadlineNanos != Long.MAX_VALUE && System.nanoTime() - deadlineNanos >= 0) cancel()
        return cancelled.get()
    }

    internal fun expireAt(nanos: Long) { deadlineNanos = nanos }

    private fun takeCallbacks(): List<() -> Unit>? = synchronized(listeners) {
        if (!cancelled.compareAndSet(false, true)) return@synchronized null
        listeners.toList().also { listeners.clear() }
    }

    private fun notifyCallbacks(callbacks: List<() -> Unit>) {
        callbacks.forEach { callback ->
            try { callback() } catch (_: Throwable) { /* A Host listener cannot suppress another listener. */ }
        }
    }

    fun cancel() { takeCallbacks()?.let(::notifyCallbacks) }

    internal fun cancelOn(executor: Executor) {
        takeCallbacks()?.let { callbacks -> executor.execute { notifyCallbacks(callbacks) } }
    }

    /** Observe cancellation without polling. Close the registration when the transport finishes. */
    fun onCancel(callback: () -> Unit): AutoCloseable {
        val alreadyExpired = isCancelled
        val invokeNow = synchronized(listeners) {
            if (alreadyExpired || cancelled.get()) true else { listeners.add(callback); false }
        }
        if (invokeNow) {
            try { callback() } catch (_: Throwable) { /* Cancellation remains observable. */ }
        }
        return AutoCloseable { synchronized(listeners) { listeners.remove(callback) } }
    }
}

fun interface AegisSourceReader {
    /** Return a stage for one read. The reader should observe cancellation and maxBytes. */
    fun read(assetKey: String, maxBytes: Int, cancellation: AegisCancellation): CompletionStage<ByteArray>
}

object AegisAdmission {
    private const val maxHostFallbackUtf16Units = 4096
    private val workers = Executors.newCachedThreadPool { task -> Thread(task, "littlepress-program-read").apply { isDaemon = true } }
    private val timers = Executors.newSingleThreadScheduledExecutor { task -> Thread(task, "littlepress-program-timer").apply { isDaemon = true } }

    internal fun isEcmaTrimCharacter(char: Char): Boolean = when (char.code) {
        in 0x0009..0x000d, 0x0020, 0x00a0, 0x1680, in 0x2000..0x200a,
        0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff -> true
        else -> false
    }

    private fun validHostFallbackText(text: String): Boolean =
        text.length <= maxHostFallbackUtf16Units && text.any { !isEcmaTrimCharacter(it) }

    fun prepareAegisArtifact(
        rawJson: ByteArray?,
        policy: AegisPolicy?,
        reader: AegisSourceReader?,
        cancellation: AegisCancellation = AegisCancellation(),
    ): CompletionStage<AegisPreparationResult> {
        val fallbackText = policy?.fallbackText?.takeIf(::validHostFallbackText) ?: "Program unavailable."
        fun failed(code: FailureCode, issue: AegisIssue? = null) =
            AegisPreparationResult.Failed(code, fallbackText, issue?.let(::listOf) ?: emptyList())
        fun fallback(reason: FallbackReason) = AegisPreparationResult.Fallback(reason, fallbackText)
        fun completed(result: AegisPreparationResult): CompletionStage<AegisPreparationResult> = CompletableFuture.completedFuture(result)

        if (policy == null || !validHostFallbackText(policy.fallbackText)) return completed(failed(FailureCode.INVALID_POLICY))
        if (!policy.enabled) return completed(fallback(FallbackReason.DISABLED))
        if (policy.maxSourceBytes !in 1..AegisContractLimits.sourceBytes ||
            policy.sourceTimeoutMs !in 1..AegisContractLimits.sourceTimeoutMs || reader == null) return completed(failed(FailureCode.INVALID_POLICY))
        if (cancellation.isCancelled) return completed(failed(FailureCode.CANCELLED))
        val pins = policy.runtimes.toList()
        val surfaceActions = policy.surfaceActions.toSet()
        val registeredActions = policy.registeredActions.toSet()
        val effects = policy.clientEffects.toSet()

        if (rawJson == null || rawJson.size > AegisContractLimits.jsonBytes) return completed(failed(FailureCode.INVALID_ARTIFACT))
        val snapshot = rawJson.copyOf()
        val artifact = when (val decoded = AegisArtifactDecoder.decode(snapshot)) {
            is AegisDecodeResult.Valid -> decoded.artifact
            AegisDecodeResult.UnsupportedSchema -> return completed(fallback(FallbackReason.UNSUPPORTED_SCHEMA))
            AegisDecodeResult.UnsupportedBridge -> return completed(fallback(FallbackReason.UNSUPPORTED_BRIDGE))
            is AegisDecodeResult.Invalid -> return completed(failed(FailureCode.INVALID_ARTIFACT, decoded.issue))
        }
        val text = artifact.fallback.text
        fun artifactFallback(reason: FallbackReason) = completed(AegisPreparationResult.Fallback(reason, text))
        fun artifactFailure(code: FailureCode) = completed(AegisPreparationResult.Failed(code, text))
        if (pins.none { it.id == artifact.runtime.id && it.version == artifact.runtime.version && it.manifestSha256 == artifact.runtime.manifestSha256 })
            return artifactFallback(FallbackReason.RUNTIME_NOT_ALLOWED)
        if (artifact.requiredActions.any { it !in surfaceActions || it !in registeredActions })
            return artifactFallback(FallbackReason.MISSING_ACTION)
        if (artifact.clientEffects.any { it !in effects }) return artifactFallback(FallbackReason.MISSING_CLIENT_EFFECT)
        val maxBytes = policy.maxSourceBytes
        if (artifact.source.sizeBytes > maxBytes) return artifactFailure(FailureCode.SOURCE_TOO_LARGE)
        if (cancellation.isCancelled) return artifactFailure(FailureCode.CANCELLED)

        val result = CompletableFuture<AegisPreparationResult>()
        val readerCancellation = AegisCancellation()
        val selected = AtomicBoolean(false)
        val timer = AtomicReference<ScheduledFuture<*>?>()
        val subscription = AtomicReference<AutoCloseable?>()
        fun cleanup() {
            timer.getAndSet(null)?.cancel(false)
            subscription.getAndSet(null)?.close()
        }
        fun settle(outcome: AegisPreparationResult, stopReader: Boolean = false) {
            if (!selected.compareAndSet(false, true)) return
            cleanup()
            if (stopReader) readerCancellation.cancelOn(workers)
            // Completing a future can synchronously run arbitrary Host listeners.
            workers.execute { result.complete(outcome) }
        }
        result.whenComplete { _, _ ->
            if (result.isCancelled && selected.compareAndSet(false, true)) {
                cleanup()
                readerCancellation.cancelOn(workers)
            }
        }
        timer.set(timers.schedule({
            settle(AegisPreparationResult.Failed(FailureCode.SOURCE_TIMEOUT, text), stopReader = true)
        }, policy.sourceTimeoutMs.toLong(), TimeUnit.MILLISECONDS))
        if (selected.get()) cleanup()
        subscription.set(cancellation.onCancel {
            settle(AegisPreparationResult.Failed(FailureCode.CANCELLED, text), stopReader = true)
        })
        if (selected.get()) cleanup()
        if (selected.get() || result.isDone) return result
        workers.execute {
            if (selected.get() || result.isDone) return@execute
            try {
                reader.read(artifact.source.assetKey, maxBytes, readerCancellation).whenComplete { supplied, error ->
                    if (selected.get() || result.isDone) return@whenComplete
                    if (error != null || supplied == null) {
                        settle(AegisPreparationResult.Failed(FailureCode.SOURCE_READ_FAILED, text))
                        return@whenComplete
                    }
                    if (supplied.size > maxBytes) {
                        settle(AegisPreparationResult.Failed(FailureCode.SOURCE_TOO_LARGE, text))
                        return@whenComplete
                    }
                    // Snapshot before digesting; the Host may reuse the original buffer.
                    val bytes = supplied.copyOf()
                    workers.execute {
                        if (selected.get() || result.isDone) return@execute
                        val outcome = when {
                            bytes.size.toLong() != artifact.source.sizeBytes -> AegisPreparationResult.Failed(FailureCode.SOURCE_LENGTH_MISMATCH, text)
                            else -> verify(bytes, artifact, text)
                        }
                        settle(outcome)
                    }
                }
            } catch (_: Exception) {
                settle(AegisPreparationResult.Failed(FailureCode.SOURCE_READ_FAILED, text))
            }
        }
        return result
    }

    private fun verify(bytes: ByteArray, artifact: AegisArtifact, fallbackText: String): AegisPreparationResult {
        val sourceText = try {
            StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString()
        } catch (_: CharacterCodingException) {
            return AegisPreparationResult.Failed(FailureCode.SOURCE_ENCODING, fallbackText)
        }
        val digest = try { MessageDigest.getInstance("SHA-256").digest(bytes) } catch (_: NoSuchAlgorithmException) {
            return AegisPreparationResult.Failed(FailureCode.CRYPTO_UNAVAILABLE, fallbackText)
        }
        val hex = digest.joinToString("") { "%02x".format(it.toInt() and 0xff) }
        if (hex != artifact.source.sha256) return AegisPreparationResult.Failed(FailureCode.SOURCE_HASH_MISMATCH, fallbackText)
        val stableArtifact = artifact.copy(
            dependencies = Collections.unmodifiableList(artifact.dependencies.toList()),
            inputs = Collections.unmodifiableMap(artifact.inputs.toMap()),
            outputs = Collections.unmodifiableMap(artifact.outputs.toMap()),
            requiredActions = Collections.unmodifiableList(artifact.requiredActions.toList()),
            clientEffects = Collections.unmodifiableList(artifact.clientEffects.toList()),
        )
        return AegisPreparationResult.Ready(stableArtifact, sourceText)
    }
}
