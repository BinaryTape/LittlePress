package ai.littlepress.sdk.aegis

import java.util.concurrent.CompletionStage
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

// Out-of-frame confirmations, for links and for consequential actions
// (docs/architecture/surface-pipeline.md).
internal const val confirmationExpiryMs = 25_000L
internal const val confirmationArmMs = 500L
internal const val confirmationRefusals = 3
internal const val confirmationTextMax = 2_000
internal const val confirmationTotalMax = 8_000

/** What the SDK's bar shows. Every string is Host or SDK text and is shown as plain text. */
internal data class AegisConfirmationContent(
    val title: String,
    val fields: List<Line> = emptyList(),
    val programText: List<Line> = emptyList(),
    /** A link confirmation shows [title] as the normalized URL and offers to open it. */
    val link: Boolean = false,
) {
    data class Line(val label: String, val text: String)

    companion object {
        fun link(url: String) = AegisConfirmationContent(title = url, link = true)
    }
}

internal sealed interface AegisConfirmationCheck {
    data class Show(val content: AegisConfirmationContent) : AegisConfirmationCheck
    data class Refuse(val code: String) : AegisConfirmationCheck
}

/** Whether the text has something besides JavaScript `trim()` whitespace, as on Web. */
private fun visible(text: String) = text.any { !AegisAdmission.isEcmaTrimCharacter(it) }

/**
 * The Host's description, checked against the top-level keys of the program's raw arguments:
 * every key is either shown or not shown, never both or neither, and nothing is invented.
 */
internal fun checkConfirmation(confirmation: AegisConfirmation, keys: Set<String>): AegisConfirmationCheck {
    val incomplete = AegisConfirmationCheck.Refuse("confirmation_incomplete")
    val tooLong = AegisConfirmationCheck.Refuse("confirmation_too_long")
    if (!visible(confirmation.title)) return incomplete
    val shown = mutableSetOf<String>()
    val hidden = mutableSetOf<String>()
    val fields = mutableListOf<AegisConfirmationContent.Line>()
    val programText = mutableListOf<AegisConfirmationContent.Line>()
    var total = confirmation.title.length
    for (field in confirmation.fields) {
        if (!visible(field.label)) return incomplete
        if (field.value.length > confirmationTextMax) return tooLong
        total += field.label.length + field.value.length
        shown += field.arg
        fields += AegisConfirmationContent.Line(field.label, field.value)
    }
    for (entry in confirmation.programText) {
        if (!visible(entry.label)) return incomplete
        if (entry.text.length > confirmationTextMax) return tooLong
        total += entry.label.length + entry.text.length
        shown += entry.arg
        programText += AegisConfirmationContent.Line(entry.label, entry.text)
    }
    for (entry in confirmation.notShown) {
        if (!visible(entry.reason)) return incomplete
        hidden += entry.arg
    }
    if (total > confirmationTotalMax) return tooLong
    if (keys.any { (it in shown) == (it in hidden) }) return incomplete
    if ((shown + hidden).any { it !in keys }) return incomplete
    return AegisConfirmationCheck.Show(AegisConfirmationContent(confirmation.title, fields, programText))
}

/** Every registration states its consequence, and a confirmed one says how to describe itself. */
internal fun registrationsValid(actions: Map<String, AegisAction>): Boolean = actions.values.all { action ->
    action.consequence == AegisConsequence.None ||
        (action.consequence == AegisConsequence.Confirm && action.describe != null)
}

/** One shown confirmation. Its controls are native Views or the Host's own; the program cannot reach them. */
internal class AegisConfirmationPrompt internal constructor(
    val content: AegisConfirmationContent,
    private val clock: () -> Long,
    private val answer: (AegisConfirmations.Answer) -> Unit,
) {
    private var armedAtNanos = 0L
    private var held = false

    /** How this confirmation ended, once it has; null while open or when retired without an answer. */
    var outcome: AegisConfirmations.Answer? = null
        internal set

    init { rearm() }

    /** Accept nothing until [rearm]: the SDK's own bar is not on screen yet. */
    fun holdUntilShown() { held = true }

    /** Start the arming delay now: the bar has just become visible, perhaps in a new place. */
    fun rearm() {
        held = false
        armedAtNanos = clock() + TimeUnit.MILLISECONDS.toNanos(confirmationArmMs)
    }

    fun cancel() = answer(AegisConfirmations.Answer.Cancelled)

    /** A click within the arming delay is ignored, so a tap meant for the program cannot accept. */
    fun confirm() {
        if (held || clock() - armedAtNanos < 0) return
        answer(AegisConfirmations.Answer.Confirmed)
    }

    /** The Host drew this confirmation itself, so it owns arming and the user's tap. */
    fun hostAnswered(confirmed: Boolean) =
        answer(if (confirmed) AegisConfirmations.Answer.Confirmed else AegisConfirmations.Answer.Cancelled)

    fun hostFailed() = answer(AegisConfirmations.Answer.Failed)
}

/**
 * Present an action's confirmation through the Host's [confirmAction] instead of the SDK's bar.
 * The SDK still owns the rules: one at a time, expiry, revocation and the refusal count. When the
 * SDK ends the request, or the Host's call fails, the signal the Host observes is cancelled; an
 * answer after that is ignored. The Host's own answer does not cancel it.
 */
internal fun hostConfirmation(
    action: String,
    confirmAction: (AegisConfirmationRequest, AegisCancellation) -> CompletionStage<Boolean>,
    onMain: (() -> Unit) -> Unit,
): (AegisConfirmationPrompt) -> () -> Unit = { prompt ->
    val cancellation = AegisCancellation()
    val content = prompt.content
    val request = AegisConfirmationRequest(
        action, content.title,
        content.fields.map { AegisConfirmationRequest.Field(it.label, it.text) },
        content.programText.map { AegisConfirmationRequest.ProgramText(it.label, it.text) },
    )
    fun failed() { cancellation.cancel(); prompt.hostFailed() }
    val answer = try { confirmAction(request, cancellation) } catch (_: Exception) { null }
    if (answer == null) failed()
    else answer.whenComplete { confirmed, error -> onMain {
        if (cancellation.isCancelled) return@onMain
        if (error != null || confirmed == null) failed() else prompt.hostAnswered(confirmed)
    } }
    // The Host closes its own UI after its own answer; anything else the SDK decided must tell it.
    ({
        val outcome = prompt.outcome
        if (outcome != AegisConfirmations.Answer.Confirmed && outcome != AegisConfirmations.Answer.Cancelled) cancellation.cancel()
    })
}

/**
 * One out-of-frame confirmation at a time for this mounted program, shared by actions and
 * links. All calls happen on the main thread; [present] draws the bar and returns its removal.
 */
internal class AegisConfirmations(
    private val timer: ScheduledExecutorService,
    private val onMain: (() -> Unit) -> Unit,
    private val present: (AegisConfirmationPrompt) -> () -> Unit,
    private val clock: () -> Long = System::nanoTime,
    private val expiryMs: Long = confirmationExpiryMs,
) {
    /** [Failed]: a Host-drawn confirmation threw or failed; not the user refusing. */
    enum class Answer { Confirmed, Cancelled, Expired, Revoked, Failed }

    private class Pending(val respond: (Answer) -> Unit, val startedAtNanos: Long) {
        lateinit var prompt: AegisConfirmationPrompt
        var watchdog: ScheduledFuture<*>? = null
        var dismiss: () -> Unit = {}
    }

    private var pending: Pending? = null
    private var suspended = false

    val isPending: Boolean get() = pending != null

    /**
     * Show [content], through [presenter] when given, and report one answer; returns false when
     * another confirmation is shown.
     */
    fun request(
        content: AegisConfirmationContent,
        presenter: ((AegisConfirmationPrompt) -> () -> Unit)? = null,
        respond: (Answer) -> Unit,
    ): Boolean {
        if (pending != null) return false
        if (suspended) { respond(Answer.Revoked); return true }
        val entry = Pending(respond, clock())
        entry.prompt = AegisConfirmationPrompt(content, clock) { finish(entry, it) }
        pending = entry
        entry.watchdog = timer.schedule({ onMain { finish(entry, Answer.Expired) } }, expiryMs, TimeUnit.MILLISECONDS)
        try { entry.dismiss = (presenter ?: present)(entry.prompt) } catch (_: Exception) { finish(entry, Answer.Revoked) }
        return true
    }

    /** Pausing revokes the shown confirmation and refuses new ones until [resume]. */
    fun suspend() {
        suspended = true
        revoke(report = true)
    }

    fun resume() { suspended = false }

    /** Remove the bar. Only a pause reports; retry and disposal retire an unreachable attempt. */
    fun revoke(report: Boolean) {
        val entry = pending ?: return
        if (report) finish(entry, Answer.Revoked) else close(entry)
    }

    private fun close(entry: Pending): Boolean {
        if (pending !== entry) return false
        pending = null
        entry.watchdog?.cancel(false)
        try { entry.dismiss() } catch (_: Exception) { /* The bar is already detached. */ }
        return true
    }

    private fun finish(entry: Pending, answer: Answer) {
        // The expiry task may not have run yet on a busy main thread; the clock decides.
        val final = if (answer == Answer.Confirmed && clock() - entry.startedAtNanos >= TimeUnit.MILLISECONDS.toNanos(expiryMs)) Answer.Expired else answer
        if (pending === entry) entry.prompt.outcome = final
        if (close(entry)) entry.respond(final)
    }
}
