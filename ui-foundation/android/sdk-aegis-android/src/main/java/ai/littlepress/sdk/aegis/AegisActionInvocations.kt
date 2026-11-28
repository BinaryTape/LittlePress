package ai.littlepress.sdk.aegis

import ai.littlepress.sdk.export.aegis.AegisRuntimeDecoder
import ai.littlepress.sdk.export.aegis.AegisRuntimeLimits
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import java.util.concurrent.CompletionStage
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/** Retains action identities and outcomes across program retries within one mounted view. */
internal class AegisActionInvocations(
    private val timer: ScheduledExecutorService,
    private val onMain: (() -> Unit) -> Unit,
    private val respond: (String, Boolean, JsonElement, String) -> Unit,
    private val confirmations: AegisConfirmations,
    private val clock: () -> Long = System::nanoTime,
    /** When set, the Host draws action confirmations; the SDK keeps every rule. */
    private val confirmAction: ((AegisConfirmationRequest, AegisCancellation) -> CompletionStage<Boolean>)? = null,
) {
    private data class Invocation(
        val name: String,
        val arguments: String,
        val requests: MutableList<String>,
        var outcome: AegisActionOutcome? = null,
        var invoked: Boolean = false,
        var watchdog: ScheduledFuture<*>? = null,
    )
    private val invocations = linkedMapOf<String, Invocation>()
    private var pendingCount = 0
    private var generation = 0L
    /** Consecutive cancellations or expiries of action confirmations in this execution attempt. */
    private var refusals = 0

    /** An invocation of this execution has not settled yet: it may be waiting for the Host's handler. */
    val busy: Boolean get() = pendingCount > 0

    fun retire() {
        generation++
        pendingCount = 0
        refusals = 0
        invocations.values.forEach {
            if (it.outcome == null) it.outcome = if (it.invoked) AegisActionOutcome.Unknown("interrupted") else AegisActionOutcome.Rejected("interrupted")
            it.watchdog?.cancel(false)
            it.watchdog = null
            it.requests.clear()
        }
    }

    fun clear() { retire(); invocations.clear() }

    private fun result(requestId: String, ok: Boolean, value: JsonElement = JsonNull, errorCode: String = "failed") =
        respond(requestId, ok, value, errorCode)

    fun invoke(requestId: String, name: String, args: JsonElement, id: String, action: AegisAction?, allowed: Boolean, paused: Boolean = false) {
        fun reject(code: String) = result(requestId, true, outcomeJson(AegisActionOutcome.Rejected(code)))
        if (!allowed || action == null) { reject("action_unavailable"); return }
        val canonical = canonicalJson(args)
        val previous = invocations[id]
        if (previous != null) {
            if (previous.name != name || previous.arguments != canonical) reject("invocation_conflict")
            else if (previous.outcome != null) result(requestId, true, outcomeJson(previous.outcome!!))
            else previous.requests.add(requestId)
            return
        }
        if (paused) { reject("paused"); return }
        if (invocations.size >= AegisRuntimeLimits.invocationRecords || pendingCount >= AegisRuntimeLimits.actionPending) { reject("invocation_limit"); return }
        val invocation = Invocation(name, canonical, mutableListOf(requestId))
        invocations[id] = invocation
        pendingCount++
        val run = generation
        // One budget for decode, both authorizations, describe and handle; paused while the user decides.
        val deadline = AegisActionDeadline.start(action.timeoutMs, clock)
        if (deadline == null) {
            settleInvocation(invocation, AegisActionOutcome.Rejected("invalid_registration"), run)
            return
        }
        fun isCurrent() = run == generation && invocation.outcome == null
        fun settle(outcome: AegisActionOutcome) = settleInvocation(invocation, outcome, run)
        fun refused(authorization: AegisActionDeadline.Authorization) = when (authorization) {
            is AegisActionDeadline.Authorization.Denied -> settle(AegisActionOutcome.Rejected(authorization.code))
            AegisActionDeadline.Authorization.Expired -> settle(AegisActionOutcome.Rejected("authorization_timeout"))
            else -> Unit
        }
        // Decode exactly once: both authorizations, describe and handle share this value.
        val decoded = when (val authorization = deadline.authorize(action, args, ::isCurrent)) {
            is AegisActionDeadline.Authorization.Allowed -> authorization.arguments
            else -> { refused(authorization); return }
        }
        if (!isCurrent()) return
        if (action.consequence != AegisConsequence.Confirm) {
            execute(invocation, action, decoded, deadline, run)
            return
        }
        confirm(name, action, args, decoded, deadline, ::isCurrent, ::settle) {
            // Host state may have changed while the user read the confirmation.
            when (val again = deadline.authorizeDecoded(action, decoded, ::isCurrent)) {
                is AegisActionDeadline.Authorization.Allowed -> { if (isCurrent()) execute(invocation, action, decoded, deadline, run) }
                else -> refused(again)
            }
        }
    }

    /**
     * Ask the user, outside the program view, with Host text only: in the SDK's bar, or through the
     * Host's [confirmAction]. Calls [confirmed] after a real, armed click on Confirm or the Host's
     * `true`; every other answer settles the invocation without running the handler.
     */
    private fun confirm(
        name: String, action: AegisAction, args: JsonElement, decoded: JsonElement, deadline: AegisActionDeadline,
        isCurrent: () -> Boolean, settle: (AegisActionOutcome) -> Unit, confirmed: () -> Unit,
    ) {
        fun reject(code: String) = settle(AegisActionOutcome.Rejected(code))
        val keys = (args as? JsonObject)?.keys ?: return reject("invalid_args")
        if (refusals >= confirmationRefusals) return reject("confirmation_blocked")
        if (confirmations.isPending) return reject("confirmation_pending")
        val description = runCatching { action.describe!!(decoded) }.getOrNull()
        if (!isCurrent()) return
        val checked = description?.let { runCatching { checkConfirmation(it, keys) }.getOrNull() }
        val content = when (checked) {
            is AegisConfirmationCheck.Show -> checked.content
            is AegisConfirmationCheck.Refuse -> return reject(checked.code)
            null -> return reject("confirmation_incomplete")
        }
        if (deadline.expired()) return reject("authorization_timeout")
        val shownAt = clock()
        val presenter = confirmAction?.let { hostConfirmation(name, it, onMain) }
        val shown = confirmations.request(content, presenter) { answer ->
            deadline.extend(clock() - shownAt)
            if (!isCurrent()) return@request
            // The contract's Cancelled is exactly "the user said no"; it carries no code.
            when (answer) {
                AegisConfirmations.Answer.Confirmed -> { refusals = 0; confirmed() }
                AegisConfirmations.Answer.Cancelled -> { refusals++; settle(AegisActionOutcome.Cancelled) }
                AegisConfirmations.Answer.Expired -> { refusals++; reject("confirmation_expired") }
                AegisConfirmations.Answer.Revoked -> reject("confirmation_revoked")
                AegisConfirmations.Answer.Failed -> reject("confirmation_failed")
            }
        }
        if (!shown) reject("confirmation_pending")
    }

    private fun execute(invocation: Invocation, action: AegisAction, decoded: JsonElement, deadline: AegisActionDeadline, run: Long) {
        fun isCurrent() = run == generation && invocation.outcome == null
        invocation.watchdog = timer.schedule({ onMain {
            val outcome = if (invocation.invoked) AegisActionOutcome.Unknown("action_timeout") else AegisActionOutcome.Rejected("authorization_timeout")
            settleInvocation(invocation, outcome, run)
        } }, deadline.remainingNanos(), TimeUnit.NANOSECONDS)
        if (!isCurrent()) { invocation.watchdog?.cancel(false); return }
        try {
            when (val started = deadline.startHandler(action, decoded) { invocation.invoked = true }) {
                AegisActionDeadline.Start.Expired -> {
                    settleInvocation(invocation, AegisActionOutcome.Rejected("authorization_timeout"), run)
                }
                is AegisActionDeadline.Start.Running -> started.completion.whenComplete { outcome, error -> onMain {
                    val resolved = if (error != null || outcome == null) AegisActionOutcome.Failed("action_failed") else outcome
                    settleInvocation(invocation, deadline.completed(resolved), run)
                } }
            }
        } catch (_: Exception) {
            settleInvocation(invocation, deadline.completed(AegisActionOutcome.Failed("action_failed")), run)
        }
    }

    private fun settleInvocation(invocation: Invocation, outcome: AegisActionOutcome, run: Long) {
        if (invocation.outcome != null) return
        invocation.watchdog?.cancel(false)
        invocation.watchdog = null
        val safe = if (AegisRuntimeDecoder.validOutcome(outcomeJson(outcome))) outcome else AegisActionOutcome.Failed("invalid_outcome")
        invocation.outcome = safe
        pendingCount--
        if (run == generation) invocation.requests.forEach { result(it, true, outcomeJson(safe)) }
        invocation.requests.clear()
    }

}
