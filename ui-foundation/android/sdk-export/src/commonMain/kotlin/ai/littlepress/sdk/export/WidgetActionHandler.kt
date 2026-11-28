package ai.littlepress.sdk.export

/** Platform Host implementations own execution; routing stays synchronous and side-effect free. */
expect interface WidgetActionHandler {
    fun canHandle(action: WidgetAction): Boolean
    open fun canQuery(invocation: WidgetActionInvocation): Boolean
}
