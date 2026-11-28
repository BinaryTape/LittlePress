import Foundation
import Combine
import LittlePressSurfaceSpec

/// Local execution tokens belong to one mounted bundle, never to business invocation IDs.
@MainActor final class WidgetActionSession: ObservableObject {
    struct Execution: Identifiable {
        let id: String
        let nodeId: String
        let scope: String
        let showProgress: Bool
        var pending = true
        var querying = false
        var outcome: ActionOutcome?
        let invocation: WidgetActionInvocation
        var host: (any WidgetActionHandler)?
        var queryable = false
        let token = UUID()
    }
    @Published private(set) var records: [String: Execution] = [:]
    private var active = true
    private func key(_ nodeId: String, _ action: WidgetAction) -> String {
        [nodeId, action.kind.rawValue, action.name].joined(separator: "\u{0}")
    }
    func blocked(_ nodeId: String, _ action: WidgetAction) -> Bool {
        guard let record = records[key(nodeId, action)] else { return false }
        if record.pending || record.querying || record.outcome == .unknown { return true }
        if case .failed(_, _, let retryable) = record.outcome { return !retryable }
        return false
    }
    /// Still under way: sent and waiting, or asking the Host how it ended. Narrower than `blocked`.
    func running(_ nodeId: String, _ action: WidgetAction) -> Bool {
        guard let record = records[key(nodeId, action)] else { return false }
        return record.pending || record.querying
    }
    /// The execution of this node's action, if it was dispatched.
    func record(_ nodeId: String, _ action: WidgetAction) -> Execution? { records[key(nodeId, action)] }
    /// `drawsPending: false` keeps the pending line from being drawn, for a node that shows its
    /// own progress (a tappable composed row dims and spins); outcomes are drawn as always.
    func dispatch(_ nodeId: String, action: WidgetAction, scope: String,
                  handler: (any WidgetActionHandler)?, drawsPending: Bool = true) {
        guard active, !blocked(nodeId, action) else { return }
        let id = key(nodeId, action)
        var record = Execution(id: id, nodeId: nodeId, scope: scope,
                               showProgress: drawsPending && action.metadata["loadingBehavior"] as? String != "none",
                               invocation: WidgetActionInvocation(id: UUID().uuidString, action: action))
        // Reserve before Host code, including synchronous re-entry.
        records[id] = record
        do {
            guard let host = handler, try host.canHandle(action) else {
                settle(record, .failed(code: "action_unavailable", message: "This action is unavailable in this app.", retryable: false))
                return
            }
            record.host = host
            record.queryable = try host.canQuery(record.invocation)
            records[id] = record
            let owned = record
            Task { @MainActor in
                let result: ActionOutcome
                do { result = try await host.execute(owned.invocation) } catch { result = .unknown }
                settle(owned, result)
            }
        } catch { settle(record, .unknown) }
    }
    func recover(_ id: String) {
        guard active, var record = records[id], !record.pending, !record.querying,
              record.outcome == .unknown, record.queryable, let host = record.host else { return }
        record.querying = true
        records[id] = record
        let checking = record
        Task { @MainActor in
            let result: ActionOutcome
            do { result = try await host.query(checking.invocation) } catch { result = .unknown }
            settle(checking, result)
        }
    }
    /// A link the renderer opens itself and the device cannot open shows the same failure feedback
    /// as a Host result. It can be tried again.
    func failLocally(_ nodeId: String, action: WidgetAction, scope: String, message: String) {
        guard active else { return }
        var record = Execution(id: key(nodeId, action), nodeId: nodeId, scope: scope, showProgress: false,
                               invocation: WidgetActionInvocation(id: UUID().uuidString, action: action))
        record.pending = false
        record.outcome = ActionOutcome.failed(code: "link_unavailable", message: message, retryable: true).validated()
        records[record.id] = record
    }
    /// Forgets a local failure once the renderer has opened the same link after all.
    func clearLocal(_ nodeId: String, action: WidgetAction) {
        let id = key(nodeId, action)
        if let record = records[id], record.host == nil { records.removeValue(forKey: id) }
    }
    private func settle(_ record: Execution, _ outcome: ActionOutcome) {
        guard active, records[record.id]?.token == record.token else { return }
        var completed = record
        completed.pending = false
        completed.querying = false
        completed.outcome = outcome.validated()
        records[record.id] = completed
    }
    func dispose() { active = false; records.removeAll() }
    func activate() { active = true }
}

/// `nodeId` is the acting node's `actionIdentity`, which is its `id` outside composed rows.
func actionFeedbackScope(_ root: StaticNode, nodeId: String, loading: String?) -> String {
    if loading == "surface" { return root.id }
    if loading != "container" { return nodeId }
    func find(_ node: StaticNode, container: String?) -> String? {
        let next = ["lp.form", "lp.card", "LPForm_Default", "LPCard_Default"].contains(node.component) ? node.id : container
        if node.id == nodeId || node.actionIdentity == nodeId { return next ?? root.id }
        return node.children.lazy.compactMap { find($0, container: next) }.first
    }
    return find(root, container: nil) ?? root.id
}
