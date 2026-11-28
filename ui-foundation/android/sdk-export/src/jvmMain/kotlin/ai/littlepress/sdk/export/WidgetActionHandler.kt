package ai.littlepress.sdk.export

import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage

/** Host methods return without blocking; completing a stage reports the business outcome. */
actual interface WidgetActionHandler {
    actual fun canHandle(action: WidgetAction): Boolean
    fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome>
    actual fun canQuery(invocation: WidgetActionInvocation): Boolean = false
    fun query(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> =
        CompletableFuture.completedFuture(ActionOutcome.Unknown)
}
