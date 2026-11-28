package ai.littlepress.sdk.export

/** CMP iOS keeps native coroutine completion without importing JVM future types. */
actual interface WidgetActionHandler {
    actual fun canHandle(action: WidgetAction): Boolean
    suspend fun execute(invocation: WidgetActionInvocation): ActionOutcome
    actual fun canQuery(invocation: WidgetActionInvocation): Boolean = false
    suspend fun query(invocation: WidgetActionInvocation): ActionOutcome = ActionOutcome.Unknown
}
