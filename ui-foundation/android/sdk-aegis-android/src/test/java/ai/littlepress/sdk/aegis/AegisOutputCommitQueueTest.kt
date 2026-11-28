package ai.littlepress.sdk.aegis

import ai.littlepress.sdk.export.aegis.AegisRuntimeLimits
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class AegisOutputCommitQueueTest {
    private val snapshot = AegisStateSnapshot(1, buildJsonObject { })

    @Test fun hostCurrentNormalReturnStartsOneCommit() = assertHostCurrentChange("normal")
    @Test fun hostCurrentRetryCannotStartOutputCommit() = assertHostCurrentChange("retry")
    @Test fun hostCurrentDisposeCannotStartOutputCommit() = assertHostCurrentChange("dispose")
    @Test fun hostCurrentExpiryCannotStartOutputCommit() = assertHostCurrentChange("timeout")

    @Test fun recoveryCurrentRetryWithValidStateCannotTouchNewAttempt() = assertOutputRecovery("retry", "valid")
    @Test fun recoveryCurrentRetryWithInvalidStateCannotTouchNewAttempt() = assertOutputRecovery("retry", "invalid")
    @Test fun recoveryCurrentRetryWithThrowCannotTouchNewAttempt() = assertOutputRecovery("retry", "throw")
    @Test fun recoveryCurrentDisposeWithValidStateCannotTouchNewAttempt() = assertOutputRecovery("dispose", "valid")
    @Test fun recoveryCurrentDisposeWithInvalidStateCannotTouchNewAttempt() = assertOutputRecovery("dispose", "invalid")
    @Test fun recoveryCurrentDisposeWithThrowCannotTouchNewAttempt() = assertOutputRecovery("dispose", "throw")
    @Test fun recoveryCurrentAttemptStillHandlesValidInvalidAndThrownSnapshots() {
        for (response in listOf("valid", "invalid", "throw")) assertOutputRecovery("current", response)
    }

    @Test fun recoveryAlreadyRetiredAttemptDoesNotReadHostState() {
        var reads = 0
        val binding = object : AegisStateBinding {
            override fun current(): AegisStateSnapshot { reads++; return snapshot }
            override fun subscribe(listener: (AegisStateSnapshot) -> Unit) = AutoCloseable {}
            override fun commit(name: String, value: JsonElement, expectedRevision: Long): java.util.concurrent.CompletionStage<AegisStateSnapshot> =
                error("retired recovery must not commit")
        }
        recoverAegisOutput(binding, { false }) { error("retired recovery must not handle a snapshot") }
        assertEquals(0, reads)
    }

    private fun assertOutputRecovery(change: String, response: String) {
        var epoch = 1
        var disposed = false
        val events = mutableListOf<String>()
        val binding = object : AegisStateBinding {
            override fun current(): AegisStateSnapshot {
                if (change == "retry") epoch++
                if (change == "dispose") disposed = true
                if (response == "throw") error("snapshot unavailable")
                return if (response == "invalid") snapshot.copy(revision = -1) else snapshot
            }
            override fun subscribe(listener: (AegisStateSnapshot) -> Unit) = AutoCloseable {}
            override fun commit(name: String, value: JsonElement, expectedRevision: Long): java.util.concurrent.CompletionStage<AegisStateSnapshot> =
                error("recovery must not start another Host write")
        }
        recoverAegisOutput(binding, { epoch == 1 && !disposed }) { current ->
            if (current == null) events.add("fail")
            else {
                events.add("accept")
                events.add(if (current.revision < 0) "fail" else "state_and_rejection")
            }
        }
        assertEquals(if (change == "retry") 2 else 1, epoch)
        assertEquals(change == "dispose", disposed)
        assertEquals("$change/$response", if (change != "current") emptyList<String>() else when (response) {
            "throw" -> listOf("fail")
            "invalid" -> listOf("accept", "fail")
            else -> listOf("accept", "state_and_rejection")
        }, events)
    }

    private fun assertHostCurrentChange(change: String) {
        val timer = Executors.newSingleThreadScheduledExecutor()
        try {
            val main = ConcurrentLinkedQueue<() -> Unit>()
            var now = 0L
            val queue = AegisOutputCommitQueue(timer, { main.add(it) }, timeoutMs = 1000, clock = { now })
            var epoch = 1
            var disposed = false
            var hostCommits = 0
            val completion = CompletableFuture<AegisStateSnapshot>()
            val replies = mutableListOf<Boolean>()
            val binding = object : AegisStateBinding {
                override fun current(): AegisStateSnapshot {
                    when (change) {
                        "retry" -> { epoch++; queue.retire() }
                        "dispose" -> { disposed = true; queue.retire() }
                        "timeout" -> now = TimeUnit.SECONDS.toNanos(1)
                    }
                    return snapshot
                }
                override fun subscribe(listener: (AegisStateSnapshot) -> Unit) = AutoCloseable {}
                override fun commit(name: String, value: JsonElement, expectedRevision: Long): java.util.concurrent.CompletionStage<AegisStateSnapshot> {
                    hostCommits++
                    assertEquals("selected", name)
                    assertEquals(JsonPrimitive("coffee"), value)
                    assertEquals(1L, expectedRevision)
                    return completion
                }
            }
            queue.enqueue({ isPending -> commitAegisOutput(binding, "selected", JsonPrimitive("coffee"), 1) {
                isPending() && epoch == 1 && !disposed
            } }) { _, _, timedOut ->
                if (epoch == 1 && !disposed) replies.add(timedOut)
            }
            assertEquals(change, if (change == "normal") 1 else 0, hostCommits)
            while (true) (main.poll() ?: break).invoke()
            completion.complete(snapshot)
            while (true) (main.poll() ?: break).invoke()
            assertEquals(change, when (change) {
                "normal" -> listOf(false)
                "timeout" -> listOf(true)
                else -> emptyList()
            }, replies)
        } finally { timer.shutdownNow() }
    }

    @Test fun queuedSelectionsExpireFromReceiptWithoutStartingLateHostWrites() {
        val timer = Executors.newSingleThreadScheduledExecutor()
        try {
            val main = ConcurrentLinkedQueue<() -> Unit>()
            val queue = AegisOutputCommitQueue(timer, { main.add(it) }, timeoutMs = 20)
            val stalled = CompletableFuture<AegisStateSnapshot>()
            var hostCalls = 0
            val timeouts = mutableListOf<Boolean>()
            repeat(3) {
                queue.enqueue({ hostCalls++; stalled }) { _, _, timedOut -> timeouts.add(timedOut) }
            }
            timer.schedule({}, 80, TimeUnit.MILLISECONDS).get(2, TimeUnit.SECONDS)
            while (true) (main.poll() ?: break).invoke()
            assertEquals("expired queued selections must never reach Host", 1, hostCalls)
            assertEquals(listOf(true, true, true), timeouts)
            stalled.complete(snapshot)
            while (true) (main.poll() ?: break).invoke()
            assertEquals(3, timeouts.size)
        } finally { timer.shutdownNow() }
    }

    @Test fun unfinishedOutputsAreBoundedAndRetirementReleasesCapacity() {
        val timer = Executors.newSingleThreadScheduledExecutor()
        try {
            val queue = AegisOutputCommitQueue(timer, { it() })
            val stalled = CompletableFuture<AegisStateSnapshot>()
            var hostCalls = 0
            var responses = 0
            repeat(AegisRuntimeLimits.actionPending) {
                queue.enqueue({ hostCalls++; stalled }) { _, _, _ -> responses++ }
            }
            assertEquals(false, queue.enqueue({ hostCalls++; stalled }) { _, _, _ -> responses++ })
            assertEquals(1, hostCalls)
            assertEquals(0, responses)
            queue.retire()
            assertEquals(true, queue.enqueue({ CompletableFuture.completedFuture(snapshot) }) { _, _, _ -> responses++ })
            assertEquals(1, responses)
        } finally { timer.shutdownNow() }
    }

    @Test fun laterSelectionWaitsForEarlierCommit() {
        val timer = Executors.newSingleThreadScheduledExecutor()
        try {
            val queue = AegisOutputCommitQueue(timer, { it() }, timeoutMs = 2000)
            val stalled = CompletableFuture<AegisStateSnapshot>()
            val secondResult = CompletableFuture<AegisStateSnapshot?>()
            val outcomes = CopyOnWriteArrayList<String>()
            val secondCalls = AtomicInteger()
            queue.enqueue({ stalled }) { _, _, timedOut -> outcomes.add(if (timedOut) "first_timeout" else "first_done") }
            queue.enqueue({ secondCalls.incrementAndGet(); CompletableFuture.completedFuture(snapshot) }) { state, error, timedOut ->
                if (error == null && !timedOut) secondResult.complete(state)
            }
            assertFalse(stalled.isDone)
            assertEquals(0, secondCalls.get())
            stalled.complete(snapshot)
            assertEquals(snapshot, secondResult.get(2, TimeUnit.SECONDS))
            assertEquals(listOf("first_done"), outcomes)
            assertEquals(1, secondCalls.get())
            stalled.complete(snapshot)
            assertEquals(listOf("first_done"), outcomes)
        } finally { timer.shutdownNow() }
    }

    @Test fun retryRetiresPendingAndQueuedCommits() {
        val timer = Executors.newSingleThreadScheduledExecutor()
        try {
            val queue = AegisOutputCommitQueue(timer, { it() })
            val stalled = CompletableFuture<AegisStateSnapshot>()
            val secondCalls = AtomicInteger()
            val responses = AtomicInteger()
            queue.enqueue({ stalled }) { _, _, _ -> responses.incrementAndGet() }
            queue.enqueue({ secondCalls.incrementAndGet(); CompletableFuture.completedFuture(snapshot) }) { _, _, _ -> responses.incrementAndGet() }
            queue.retire()
            stalled.complete(snapshot)
            assertEquals(0, responses.get())
            assertEquals(0, secondCalls.get())
            queue.enqueue({ CompletableFuture.completedFuture(snapshot) }) { state, _, _ ->
                assertEquals(snapshot, state)
                responses.incrementAndGet()
            }
            assertTrue(responses.get() == 1)
        } finally { timer.shutdownNow() }
    }
}
