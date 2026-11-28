package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.export.ActionOutcome
import ai.littlepress.sdk.export.WidgetActionHandler
import ai.littlepress.sdk.export.WidgetActionInvocation

internal actual suspend fun WidgetActionHandler.executeForRenderer(invocation: WidgetActionInvocation): ActionOutcome =
    execute(invocation)

internal actual suspend fun WidgetActionHandler.queryForRenderer(invocation: WidgetActionInvocation): ActionOutcome =
    query(invocation)
