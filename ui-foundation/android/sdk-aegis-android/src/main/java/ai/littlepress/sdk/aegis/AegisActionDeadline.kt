package ai.littlepress.sdk.aegis

import kotlinx.serialization.json.JsonElement
import java.util.concurrent.CompletionStage
import java.util.concurrent.TimeUnit

/**
 * A single monotonic budget for decoding, both Host authorizations, describing, and action
 * completion. It is paused while an out-of-frame confirmation waits for the user.
 */
internal class AegisActionDeadline private constructor(
    private var expiresAtNanos: Long,
    private val clock: () -> Long,
) {
    sealed interface Authorization {
        data class Allowed(val arguments: JsonElement) : Authorization
        data class Denied(val code: String) : Authorization
        data object Expired : Authorization
        data object Retired : Authorization
    }

    sealed interface Start {
        data class Running(val completion: CompletionStage<AegisActionOutcome>) : Start
        data object Expired : Start
    }

    companion object {
        fun start(timeoutMs: Long, clock: () -> Long = System::nanoTime): AegisActionDeadline? {
            if (timeoutMs !in 1..60_000) return null
            return AegisActionDeadline(clock() + TimeUnit.MILLISECONDS.toNanos(timeoutMs), clock)
        }
    }

    fun expired(): Boolean = clock() - expiresAtNanos >= 0

    fun remainingNanos(): Long = (expiresAtNanos - clock()).coerceAtLeast(0)

    /** Give back the time the user spent deciding; the rest of the budget is unchanged. */
    fun extend(waitedNanos: Long) { expiresAtNanos += waitedNanos.coerceAtLeast(0) }

    /** Decode once, then authorize the decoded value. */
    fun authorize(action: AegisAction, arguments: JsonElement, isCurrent: () -> Boolean = { true }): Authorization {
        if (!isCurrent()) return Authorization.Retired
        val decoded = runCatching { action.decode(arguments) }.getOrNull()
        if (!isCurrent()) return Authorization.Retired
        if (expired()) return Authorization.Expired
        if (decoded == null) return Authorization.Denied("invalid_args")
        return authorizeDecoded(action, decoded, isCurrent)
    }

    /** Authorize the same decoded value again, after the user confirmed it. */
    fun authorizeDecoded(action: AegisAction, decoded: JsonElement, isCurrent: () -> Boolean = { true }): Authorization {
        if (!isCurrent()) return Authorization.Retired
        if (expired()) return Authorization.Expired
        val allowed = runCatching { action.authorize(decoded) }.getOrDefault(false)
        if (!isCurrent()) return Authorization.Retired
        if (!allowed) {
            return if (expired()) Authorization.Expired else Authorization.Denied("not_authorized")
        }
        return if (expired()) Authorization.Expired else Authorization.Allowed(decoded)
    }

    fun startHandler(action: AegisAction, arguments: JsonElement, onStart: () -> Unit = {}): Start {
        if (expired()) return Start.Expired
        onStart()
        return Start.Running(action.handle(arguments))
    }

    fun completed(outcome: AegisActionOutcome): AegisActionOutcome =
        if (expired()) AegisActionOutcome.Unknown("action_timeout") else outcome
}
