package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.export.ActionOutcome
import ai.littlepress.sdk.export.WidgetActionHandler
import ai.littlepress.sdk.export.WidgetActionInvocation
import java.util.concurrent.CompletionStage
import kotlinx.coroutines.suspendCancellableCoroutine

internal actual suspend fun WidgetActionHandler.executeForRenderer(invocation: WidgetActionInvocation): ActionOutcome =
    execute(invocation).awaitOutcome()

internal actual suspend fun WidgetActionHandler.queryForRenderer(invocation: WidgetActionInvocation): ActionOutcome =
    query(invocation).awaitOutcome()

/** Cancellation stops the local wait, never an already-submitted Host operation. */
private suspend fun CompletionStage<ActionOutcome>.awaitOutcome(): ActionOutcome = suspendCancellableCoroutine { continuation ->
    whenComplete { outcome, error ->
        continuation.resumeWith(if (error == null) Result.success(outcome ?: ActionOutcome.Unknown) else Result.failure(error))
    }
}
