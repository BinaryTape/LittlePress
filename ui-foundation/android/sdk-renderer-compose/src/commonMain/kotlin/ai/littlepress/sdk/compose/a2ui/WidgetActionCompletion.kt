package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.export.ActionOutcome
import ai.littlepress.sdk.export.WidgetActionHandler
import ai.littlepress.sdk.export.WidgetActionInvocation

internal expect suspend fun WidgetActionHandler.executeForRenderer(invocation: WidgetActionInvocation): ActionOutcome
internal expect suspend fun WidgetActionHandler.queryForRenderer(invocation: WidgetActionInvocation): ActionOutcome
