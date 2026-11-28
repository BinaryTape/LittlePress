package ai.littlepress.sdk.aegis

import ai.littlepress.sdk.export.aegis.AegisRuntimeLimits
import kotlinx.serialization.json.JsonElement
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/** Keeps output commits ordered without starting Host writes after their receipt deadline. */
internal class AegisOutputCommitQueue(
    private val timer: ScheduledExecutorService,
    private val onMain: (() -> Unit) -> Unit,
    private val timeoutMs: Long = 29_000,
    private val clock: () -> Long = System::nanoTime,
) {
    private class Pending(
        val deadlineNanos: Long,
        val commit: (() -> Boolean) -> CompletionStage<AegisStateSnapshot>,
        val settle: (AegisStateSnapshot?, Throwable?, Boolean) -> Unit,
    ) {
        var watchdog: ScheduledFuture<*>? = null
    }

    private val pending = linkedSetOf<Pending>()
    private var active: Pending? = null

    /** An output commit is queued or being written. */
    val busy: Boolean get() = active != null || pending.isNotEmpty()

    fun enqueue(
        commit: (() -> Boolean) -> CompletionStage<AegisStateSnapshot>,
        settle: (AegisStateSnapshot?, Throwable?, Boolean) -> Unit,
    ): Boolean {
        if (pending.size >= AegisRuntimeLimits.actionPending) return false
        val entry = Pending(clock() + TimeUnit.MILLISECONDS.toNanos(timeoutMs), commit, settle)
        pending.add(entry)
        entry.watchdog = timer.schedule({ onMain { finish(entry, null, null, true) } }, timeoutMs, TimeUnit.MILLISECONDS)
        startNext()
        return true
    }

    fun retire() {
        pending.forEach { it.watchdog?.cancel(false) }
        pending.clear()
        active = null
    }

    private fun startNext() {
        if (active != null) return
        val entry = pending.firstOrNull() ?: return
        if (expired(entry)) {
            finish(entry, null, null, true)
            return
        }
        active = entry
        val operation = try {
            entry.commit { active === entry && entry in pending && !expired(entry) }
        } catch (error: Throwable) { CompletableFuture.failedFuture(error) }
        operation.whenComplete { state, error -> onMain { finish(entry, state, error, expired(entry)) } }
    }

    private fun expired(entry: Pending) = clock() - entry.deadlineNanos >= 0

    private fun finish(entry: Pending, state: AegisStateSnapshot?, error: Throwable?, timedOut: Boolean) {
        if (!pending.remove(entry)) return
        if (active === entry) active = null
        entry.watchdog?.cancel(false)
        try { entry.settle(state, error, timedOut) }
        finally { startNext() }
    }
}

/** Rechecks the attempt and receipt deadline after the synchronous Host snapshot callback. */
internal fun commitAegisOutput(
    binding: AegisStateBinding,
    name: String,
    value: JsonElement,
    expectedRevision: Long,
    isCurrent: () -> Boolean,
): CompletionStage<AegisStateSnapshot> {
    if (!isCurrent()) return CompletableFuture.failedFuture(IllegalArgumentException("state_rejected"))
    val snapshot = binding.current()
    if (!isCurrent() || snapshot.revision != expectedRevision) {
        return CompletableFuture.failedFuture(IllegalArgumentException("state_rejected"))
    }
    return binding.commit(name, value, expectedRevision)
}

/** Ignores recovery snapshots when the Host callback has retired the attempt. */
internal fun recoverAegisOutput(
    binding: AegisStateBinding,
    isCurrent: () -> Boolean,
    handle: (AegisStateSnapshot?) -> Unit,
) {
    if (!isCurrent()) return
    val snapshot = runCatching { binding.current() }.getOrNull()
    if (isCurrent()) handle(snapshot)
}
