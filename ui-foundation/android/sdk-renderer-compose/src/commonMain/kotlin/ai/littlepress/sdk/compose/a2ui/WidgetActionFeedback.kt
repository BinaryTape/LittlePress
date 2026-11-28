package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.compose.LocalLittlePressColors
import ai.littlepress.sdk.compose.foundation.LpText
import ai.littlepress.sdk.export.ActionOutcome
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.focusable
import androidx.compose.runtime.*
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.text.intl.Locale
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp

@Composable
internal fun WidgetActionFeedback(record: WidgetActionSession.Execution, session: WidgetActionSession, modifier: Modifier = Modifier) {
    val outcome = record.outcome
    val resultFocus = remember(record.key) { FocusRequester() }
    var queryFocused by remember(record.key) { mutableStateOf(false) }
    var queryOwnedFocus by remember(record.key) { mutableStateOf(false) }
    val chinese = Locale.current.language == "zh"
    fun text(en: String, zh: String) = if (chinese) zh else en
    LaunchedEffect(outcome, record.querying) {
        if (outcome != null && outcome != ActionOutcome.Unknown && !record.querying && queryOwnedFocus) {
            resultFocus.requestFocus()
            queryOwnedFocus = false
        }
    }
    val message = when {
        record.querying -> text("Checking the original operation…", "正在查询原操作的结果……")
        record.pending -> text("Working…", "正在处理……")
        outcome is ActionOutcome.Succeeded -> outcome.message
        outcome is ActionOutcome.Failed -> outcome.message
        outcome == ActionOutcome.Cancelled -> text("Cancelled.", "已取消。")
        else -> text("The result is unknown.", "结果尚未确认。")
    }
    val canQuery = outcome == ActionOutcome.Unknown && record.queryable
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (canQuery) {
            LpText(message, Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                sizeSp = 14, color = LocalLittlePressColors.current.primaryText)
        }
        // Keep the focused accessibility node when a query becomes its result.
        // Keyboard focus requests alone cannot move TalkBack's accessibility focus.
        Box(Modifier
            .focusRequester(resultFocus)
            .onFocusChanged {
                queryFocused = it.isFocused
                val current = session.records[record.key]
                if (!it.isFocused && current?.outcome == ActionOutcome.Unknown) queryOwnedFocus = false
            }
            .semantics(mergeDescendants = true) {
                if (canQuery && record.querying) disabled()
                if (!canQuery) liveRegion = LiveRegionMode.Polite
            }
            .then(if (canQuery) Modifier
                .defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                .clickable(role = Role.Button) {
                    if (!record.querying) { queryOwnedFocus = queryFocused; session.recover(record.key) }
                }
                .padding(horizontal = 12.dp, vertical = 12.dp)
            else Modifier.focusable())) {
            LpText(if (canQuery) text("Check result", "查询结果") else message,
                sizeSp = 14, color = LocalLittlePressColors.current.primaryText)
        }
    }
}
