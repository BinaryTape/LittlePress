package ai.littlepress.sdk.aegis

/**
 * The SDK asks the user before a link opens; the Host only opens it. Shares the one pending
 * confirmation with consequential actions.
 */
internal class AegisLinkConfirmation(private val confirmations: AegisConfirmations) {
    /** [open] runs on the main thread only after the user confirms; true means the platform accepted it. */
    fun request(url: String, open: ((String) -> Boolean)?, respond: (Boolean, String?) -> Unit) {
        if (open == null) { respond(false, "effect_rejected"); return }
        val shown = confirmations.request(AegisConfirmationContent.link(url)) { answer ->
            when (answer) {
                AegisConfirmations.Answer.Confirmed -> {
                    val activated = try { open(url) } catch (_: Exception) { false }
                    respond(activated, if (activated) null else "effect_rejected")
                }
                AegisConfirmations.Answer.Expired -> respond(false, "effect_expired")
                AegisConfirmations.Answer.Cancelled, AegisConfirmations.Answer.Revoked -> respond(false, "effect_cancelled")
                AegisConfirmations.Answer.Failed -> respond(false, "effect_rejected")
            }
        }
        if (!shown) respond(false, "effect_pending")
    }
}
