package ai.littlepress.answers.aegis

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/**
 * One load shared by every caller of [await], run in [scope] rather than in a caller's coroutine,
 * so a caller that is cancelled while waiting does not cancel the load for the others.
 *
 * A load that fails, throws or is [reset] is forgotten, and the next [await] starts a new one.
 * [scope] needs a `SupervisorJob`, so that a load that throws does not cancel the scope.
 */
internal class SharedLoad(private val scope: CoroutineScope, private val load: suspend () -> Boolean) {
    private var task: Deferred<Boolean>? = null

    /** Waits for the current load, starting one when there is none. */
    suspend fun await(): Boolean {
        val current = synchronized(this) { task ?: scope.async { load() }.also { task = it } }
        val loaded = try {
            current.await()
        } catch (e: CancellationException) {
            // The caller itself was cancelled: pass that on. Otherwise the load was reset.
            currentCoroutineContext().ensureActive()
            false
        } catch (e: Exception) {
            false
        }
        if (!loaded) forget(current)
        return loaded
    }

    /** Drops the current load, cancelling it when it is still running; the next [await] loads again. */
    fun reset() {
        val old = synchronized(this) { task.also { task = null } }
        old?.cancel()
    }

    private fun forget(old: Deferred<Boolean>) = synchronized(this) {
        if (task === old) task = null
    }
}
