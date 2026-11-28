package ai.littlepress.sdk.aegis

import ai.littlepress.sdk.export.aegis.AegisArtifactDecoder
import ai.littlepress.sdk.export.aegis.AegisContractLimits
import ai.littlepress.sdk.export.aegis.AegisDecodeResult
import ai.littlepress.sdk.export.aegis.AegisRuntimeReference
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.charset.StandardCharsets
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class AegisAdmissionTest {
    private val fixture = Json.parseToJsonElement(
        checkNotNull(checkNotNull(javaClass.classLoader).getResourceAsStream("aegis-conformance.json"))
            .bufferedReader().use { it.readText() },
    ) as JsonObject
    private val artifact = fixture.getValue("artifact") as JsonObject
    private val raw = artifact.toString().toByteArray()
    private val source = (fixture.getValue("source_text") as JsonPrimitive).content.toByteArray()
    private val pin = AegisRuntimeReference("quickjs-worker", "1.0.0", "1".repeat(64))
    private val allowed = AegisPolicy(true, listOf(pin), setOf("device.open"), setOf("device.open"), setOf("openUrl"), "Host fallback")

    @Test fun readyReadsOpaqueKeyOnceAndNeverExecutesCode() {
        val reads = AtomicInteger()
        var passedKey = ""
        var passedCap = 0
        val reader = AegisSourceReader { key, cap, _ ->
            reads.incrementAndGet(); passedKey = key; passedCap = cap
            CompletableFuture.completedFuture(source)
        }
        val result = await(AegisAdmission.prepareAegisArtifact(raw, allowed, reader))
        assertTrue(result is AegisPreparationResult.Ready)
        assertEquals("devices.js", passedKey)
        assertEquals(1048576, passedCap)
        assertEquals(1, reads.get())
        assertTrue((result as AegisPreparationResult.Ready).sourceText.contains("__programAdmissionExecuted = true"))
        try {
            @Suppress("UNCHECKED_CAST")
            (result.artifact.requiredActions as MutableList<String>).add("admin.delete")
            throw AssertionError("ready artifact must be immutable")
        } catch (_: UnsupportedOperationException) { }
        // No JavaScript engine is present in this module; the source remains a String.
    }

    @Test fun disabledAndUnsupportedAndMissingCapabilitiesNeverRead() {
        val reads = AtomicInteger()
        val reader = AegisSourceReader { _, _, _ -> reads.incrementAndGet(); CompletableFuture.completedFuture(source) }
        val malformed = byteArrayOf(0xff.toByte())
        assertEquals("disabled", (await(AegisAdmission.prepareAegisArtifact(malformed, allowed.copy(enabled = false), reader)) as AegisPreparationResult.Fallback).reason.code)
        assertEquals("unsupported_schema", (await(AegisAdmission.prepareAegisArtifact(raw.replace("\"schema_version\":\"1.0\"", "\"schema_version\":\"2.0\""), allowed, reader)) as AegisPreparationResult.Fallback).reason.code)
        assertEquals("unsupported_bridge", (await(AegisAdmission.prepareAegisArtifact(raw.replace("\"bridge_version\":1", "\"bridge_version\":2"), allowed, reader)) as AegisPreparationResult.Fallback).reason.code)
        assertEquals("runtime_not_allowed", (await(AegisAdmission.prepareAegisArtifact(raw, allowed.copy(runtimes = emptyList()), reader)) as AegisPreparationResult.Fallback).reason.code)
        assertEquals("missing_action", (await(AegisAdmission.prepareAegisArtifact(raw, allowed.copy(registeredActions = emptySet()), reader)) as AegisPreparationResult.Fallback).reason.code)
        assertEquals("missing_client_effect", (await(AegisAdmission.prepareAegisArtifact(raw, allowed.copy(clientEffects = emptySet()), reader)) as AegisPreparationResult.Fallback).reason.code)
        assertEquals(0, reads.get())
    }

    @Test fun invalidPolicyAndArtifactAndPreCancellation() {
        val reader = AegisSourceReader { _, _, _ -> error("must not read") }
        assertEquals(FailureCode.INVALID_POLICY, (await(AegisAdmission.prepareAegisArtifact(raw, null, reader)) as AegisPreparationResult.Failed).code)
        assertEquals(FailureCode.INVALID_POLICY, (await(AegisAdmission.prepareAegisArtifact(raw, allowed, null)) as AegisPreparationResult.Failed).code)
        assertEquals(FailureCode.INVALID_POLICY, (await(AegisAdmission.prepareAegisArtifact(raw, allowed.copy(maxSourceBytes = 1048577), reader)) as AegisPreparationResult.Failed).code)
        assertEquals(FailureCode.INVALID_POLICY, (await(AegisAdmission.prepareAegisArtifact(raw, allowed.copy(fallbackText = "\uFEFF\u00A0\u2029"), reader)) as AegisPreparationResult.Failed).code)
        assertEquals(FailureCode.INVALID_POLICY, (await(AegisAdmission.prepareAegisArtifact(raw, allowed.copy(fallbackText = "😀".repeat(2049)), reader)) as AegisPreparationResult.Failed).code)
        assertEquals(FailureCode.INVALID_ARTIFACT, (await(AegisAdmission.prepareAegisArtifact(byteArrayOf(0xff.toByte()), allowed, reader)) as AegisPreparationResult.Failed).code)
        assertEquals(FailureCode.INVALID_ARTIFACT, (await(AegisAdmission.prepareAegisArtifact(ByteArray(AegisContractLimits.jsonBytes + 1), allowed, reader)) as AegisPreparationResult.Failed).code)
        val cancel = AegisCancellation().apply { cancel() }
        assertEquals(FailureCode.CANCELLED, (await(AegisAdmission.prepareAegisArtifact(raw, allowed, reader, cancel)) as AegisPreparationResult.Failed).code)
    }

    @Test fun blockingReaderCancellationDoesNotDelayAnotherDeadline() {
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val late = CompletableFuture<ByteArray>()
        val reader = AegisSourceReader { _, _, signal ->
            signal.onCancel {
                entered.countDown()
                release.await(3, TimeUnit.SECONDS)
            }
            late
        }
        val first = AegisAdmission.prepareAegisArtifact(raw, allowed.copy(sourceTimeoutMs = 100), reader)
        try {
            assertTrue(entered.await(1, TimeUnit.SECONDS))
            late.complete(source)
            assertEquals(FailureCode.SOURCE_TIMEOUT, (await(first) as AegisPreparationResult.Failed).code)
            val second = AegisAdmission.prepareAegisArtifact(raw, allowed.copy(sourceTimeoutMs = 50),
                AegisSourceReader { _, _, _ -> CompletableFuture<ByteArray>() })
            assertEquals(FailureCode.SOURCE_TIMEOUT,
                (second.toCompletableFuture().get(500, TimeUnit.MILLISECONDS) as AegisPreparationResult.Failed).code)
        } finally {
            release.countDown()
        }
    }

    @Test fun blockingCompletionListenerDoesNotDelayAnotherDeadline() {
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val first = AegisAdmission.prepareAegisArtifact(raw, allowed.copy(sourceTimeoutMs = 100),
            AegisSourceReader { _, _, _ -> CompletableFuture<ByteArray>() })
        first.thenAccept {
            entered.countDown()
            release.await(3, TimeUnit.SECONDS)
        }
        try {
            assertTrue(entered.await(1, TimeUnit.SECONDS))
            val second = AegisAdmission.prepareAegisArtifact(raw, allowed.copy(sourceTimeoutMs = 50),
                AegisSourceReader { _, _, _ -> CompletableFuture<ByteArray>() })
            assertEquals(FailureCode.SOURCE_TIMEOUT,
                (second.toCompletableFuture().get(500, TimeUnit.MILLISECONDS) as AegisPreparationResult.Failed).code)
        } finally {
            release.countDown()
        }
    }

    @Test fun hostFallbackUsesEcmaTrimAndUtf16Length() {
        val reader = AegisSourceReader { _, _, _ -> error("disabled admission must not read") }
        for (text in listOf("\u0000\t\u0085", "😀".repeat(2048), "\uFEFFVisible\uFEFF")) {
            val result = await(AegisAdmission.prepareAegisArtifact(null, allowed.copy(enabled = false, fallbackText = text), reader))
            assertEquals(text, (result as AegisPreparationResult.Fallback).fallbackText)
        }
        for (text in listOf("", "\uFEFF\u00A0\u2028\u2029", "😀".repeat(2049))) {
            val result = await(AegisAdmission.prepareAegisArtifact(null, allowed.copy(enabled = false, fallbackText = text), reader))
            assertEquals(FailureCode.INVALID_POLICY, (result as AegisPreparationResult.Failed).code)
            assertEquals("Program unavailable.", result.fallbackText)
        }
    }

    @Test fun sourceCapLengthEncodingHashAndReadFailures() {
        fun result(bytes: ByteArray, cap: Int = 1048576): String {
            val reader = AegisSourceReader { _, _, _ -> CompletableFuture.completedFuture(bytes) }
            return (await(AegisAdmission.prepareAegisArtifact(raw, allowed.copy(maxSourceBytes = cap), reader)) as AegisPreparationResult.Failed).code.code
        }
        assertEquals("source_too_large", result(source, 99))
        assertEquals("source_too_large", result(ByteArray(1048577)))
        assertEquals("source_length_mismatch", result(byteArrayOf(1)))
        assertEquals("source_encoding", result(ByteArray(100) { 0xff.toByte() }))
        assertEquals("source_hash_mismatch", result(ByteArray(100) { 'x'.code.toByte() }))
        val failed = AegisSourceReader { _, _, _ -> CompletableFuture.failedFuture(IllegalStateException("secret value")) }
        val outcome = await(AegisAdmission.prepareAegisArtifact(raw, allowed, failed)) as AegisPreparationResult.Failed
        assertEquals(FailureCode.SOURCE_READ_FAILED, outcome.code)
        assertFalse(outcome.toString().contains("secret value"))
    }

    @Test fun cancellationAndTimeoutSettleWithoutReaderCooperation() {
        val pending = CompletableFuture<ByteArray>()
        val entered = CompletableFuture<AegisCancellation>()
        val observed = AtomicInteger()
        val callbackObserved = CountDownLatch(1)
        val reader = AegisSourceReader { _, _, cancellation ->
            cancellation.onCancel { throw IllegalStateException("Host listener failed") }
            cancellation.onCancel { observed.incrementAndGet(); callbackObserved.countDown() }
            entered.complete(cancellation)
            pending
        }
        val signal = AegisCancellation()
        val first = AegisAdmission.prepareAegisArtifact(raw, allowed, reader, signal)
        val readSignal = entered.get(1, TimeUnit.SECONDS)
        signal.cancel()
        assertEquals(FailureCode.CANCELLED, (await(first) as AegisPreparationResult.Failed).code)
        assertTrue(readSignal.isCancelled)
        assertTrue(callbackObserved.await(1, TimeUnit.SECONDS))
        assertEquals(1, observed.get())
        pending.complete(source)
        assertEquals(FailureCode.CANCELLED, (await(first) as AegisPreparationResult.Failed).code)

        val late = CompletableFuture<ByteArray>()
        val timed = AegisAdmission.prepareAegisArtifact(raw, allowed.copy(sourceTimeoutMs = 20), AegisSourceReader { _, _, _ -> late })
        assertEquals(FailureCode.SOURCE_TIMEOUT, (await(timed) as AegisPreparationResult.Failed).code)
        late.complete(source)
        assertEquals(FailureCode.SOURCE_TIMEOUT, (await(timed) as AegisPreparationResult.Failed).code)

        val futureCancelled = CompletableFuture<AegisCancellation>()
        val callerFuture = AegisAdmission.prepareAegisArtifact(raw, allowed,
            AegisSourceReader { _, _, readerSignal -> futureCancelled.complete(readerSignal); CompletableFuture<ByteArray>() })
            .toCompletableFuture()
        val cancelSignal = futureCancelled.get(1, TimeUnit.SECONDS)
        callerFuture.cancel(true)
        assertTrue(cancelSignal.isCancelled)
    }

    @Test fun cancellationListenerCanBeRemovedOrRegisteredLate() {
        val signal = AegisCancellation()
        val calls = AtomicInteger()
        signal.onCancel { throw IllegalStateException("Host callback failed") }
        val removed = signal.onCancel { calls.incrementAndGet() }
        removed.close()
        signal.cancel()
        assertEquals(0, calls.get())
        signal.onCancel { calls.incrementAndGet() }
        assertEquals(1, calls.get())
    }

    @Test fun snapshotsCallerJsonAndSourceBuffers() {
        val input = raw.copyOf()
        val bytes = source.copyOf()
        val supplied = CompletableFuture<ByteArray>()
        val entered = CompletableFuture<Unit>()
        val reader = AegisSourceReader { _, _, _ -> entered.complete(Unit); supplied }
        val future = AegisAdmission.prepareAegisArtifact(input, allowed, reader)
        input.fill(0)
        entered.get(1, TimeUnit.SECONDS)
        val registrationDeadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(1)
        while (supplied.numberOfDependents == 0 && System.nanoTime() < registrationDeadline) Thread.yield()
        assertTrue(supplied.numberOfDependents > 0)
        supplied.complete(bytes)
        // Completion callbacks copy bytes before complete() returns.
        bytes.fill(0)
        val ready = await(future) as AegisPreparationResult.Ready
        assertEquals(String(source, StandardCharsets.UTF_8), ready.sourceText)
        assertTrue(AegisArtifactDecoder.decode(raw) is AegisDecodeResult.Valid)
    }

    private fun await(stage: CompletionStage<AegisPreparationResult>) = stage.toCompletableFuture().get(2, TimeUnit.SECONDS)
    private fun ByteArray.replace(old: String, new: String) = String(this).replace(old, new).toByteArray()
}
