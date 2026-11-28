package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.export.ActionOutcome
import ai.littlepress.sdk.export.WidgetAction
import ai.littlepress.sdk.export.WidgetActionHandler
import ai.littlepress.sdk.export.WidgetActionInvocation
import kotlin.uuid.Uuid
import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.string
import androidx.compose.runtime.mutableStateMapOf
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** Local execution tokens belong to one mounted bundle, never to business invocation IDs. */
internal class WidgetActionSession(
    private val scope: CoroutineScope,
    private val handler: () -> WidgetActionHandler?,
) {
    data class Execution(
        val key: String,
        val nodeId: String,
        val feedbackScope: String,
        val showProgress: Boolean = true,
        val pending: Boolean = true,
        val querying: Boolean = false,
        val outcome: ActionOutcome? = null,
        val invocation: WidgetActionInvocation,
        val host: WidgetActionHandler? = null,
        val queryable: Boolean = false,
        val token: Any = Any(),
    )
    val records = mutableStateMapOf<String, Execution>()
    private var active = true
    private fun key(nodeId: String, action: WidgetAction): String =
        listOf(nodeId, action.kind.name, action.name).joinToString("\u0000")

    /** The Host takes this action: a handler is set and says it can handle it. */
    fun hostAccepts(action: WidgetAction): Boolean = runCatching { handler()?.canHandle(action) == true }.getOrDefault(false)

    fun blocked(nodeId: String, action: WidgetAction): Boolean {
        val record = records[key(nodeId, action)] ?: return false
        return record.pending || record.querying || record.outcome == ActionOutcome.Unknown ||
            (record.outcome as? ActionOutcome.Failed)?.retryable == false
    }

    /** Still under way: sent and waiting, or asking the Host how it ended. Narrower than [blocked]. */
    fun running(nodeId: String, action: WidgetAction): Boolean {
        val record = records[key(nodeId, action)] ?: return false
        return record.pending || record.querying
    }

    fun dispatch(nodeId: String, action: WidgetAction, feedbackScope: String) {
        if (!active || blocked(nodeId, action)) return
        val key = key(nodeId, action)
        val record = Execution(key, nodeId, feedbackScope, action.metadata.string("loadingBehavior") != "none",
            invocation = WidgetActionInvocation(Uuid.random().toString(), action))
        // Reserve before invoking Host code, including synchronous re-entry.
        records[key] = record
        try {
            val host = handler()
            if (host == null || !host.canHandle(action)) {
                settle(record, ActionOutcome.Failed("action_unavailable", "This action is unavailable in this app.", false))
            } else {
                val owned = record.copy(host = host, queryable = host.canQuery(record.invocation))
                records[key] = owned
                scope.launch {
                    val result = try { host.executeForRenderer(owned.invocation) } catch (_: Exception) { ActionOutcome.Unknown }
                    settle(owned, result)
                }
            }
        } catch (_: Exception) { settle(record, ActionOutcome.Unknown) }
    }

    /**
     * Records an action the renderer ran itself and could not finish (a link the platform cannot
     * open), so it shows the same failure feedback as a Host result. It can be tried again.
     */
    fun failLocally(nodeId: String, action: WidgetAction, feedbackScope: String, message: String) {
        if (!active) return
        val record = Execution(key(nodeId, action), nodeId, feedbackScope, invocation = WidgetActionInvocation(Uuid.random().toString(), action))
        records[record.key] = record.copy(pending = false, outcome = ActionOutcome.Failed("link_unavailable", message, true).validated())
    }

    /** Forgets a local failure once the renderer has run the same action itself after all. */
    fun clearLocal(nodeId: String, action: WidgetAction) {
        val key = key(nodeId, action)
        if (records[key]?.host == null) records.remove(key)
    }

    fun recover(key: String) {
        val record = records[key] ?: return
        val host = record.host ?: return
        if (!record.queryable) return
        if (!active || record.pending || record.querying || record.outcome != ActionOutcome.Unknown) return
        val checking = record.copy(querying = true)
        records[key] = checking
        scope.launch {
            val result = try { host.queryForRenderer(record.invocation) } catch (_: Exception) { ActionOutcome.Unknown }
            settle(checking, result)
        }
    }

    private fun settle(record: Execution, outcome: ActionOutcome) {
        if (active && records[record.key]?.token === record.token)
            records[record.key] = record.copy(pending = false, querying = false, outcome = outcome.validated())
    }

    fun dispose() { active = false }
}

internal fun actionFeedbackScope(root: StaticNode, nodeId: String, loading: String?): String {
    if (loading == "surface") return root.id
    if (loading != "container") return nodeId
    fun find(node: StaticNode, container: String?): String? {
        val next = if (canonicalStaticName(node.component) in setOf("lp.form", "lp.card")) node.id else container
        if (node.id == nodeId) return next ?: root.id
        return node.children.firstNotNullOfOrNull { find(it, next) }
    }
    return find(root, null) ?: root.id
}
