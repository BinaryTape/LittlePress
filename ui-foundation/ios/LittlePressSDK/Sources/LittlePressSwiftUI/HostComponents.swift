#if canImport(UIKit)
import SwiftUI
import LittlePressContracts

/// The name a Host component must have: `host:<org>.<name>`, the same rule as Web and the contract.
public let hostComponentNamePattern = #"^host:[a-z][a-z0-9-]{0,31}\.[a-z][a-z0-9-]{0,47}$"#

/// One action a Host component can fire, with the state to draw its control in, mirroring Web's
/// `ActionClickHandler` (`disabled`, `pending`).
@available(iOS 18.0, *)
@MainActor public struct HostComponentAction {
    /// The declared action name.
    public let name: String
    /// False while the surface streams or after a failure that blocks the action: draw the control disabled.
    public let enabled: Bool
    /// True while the action runs.
    public let pending: Bool
    private let perform: @MainActor () -> Void

    public init(name: String, enabled: Bool, pending: Bool, perform: @escaping @MainActor () -> Void) {
        self.name = name
        self.enabled = enabled
        self.pending = pending
        self.perform = perform
    }

    /// Sends the action through the surface's normal channel; does nothing while not `enabled`.
    public func callAsFunction() {
        if enabled { perform() }
    }
}

/// What a Host renderer receives for one `host:<org>.<name>` node, mirroring Web
/// `HostComponentRenderProps`. A Host can build one itself for previews and tests.
///
/// `props` were checked against the declared schema when the card was generated, but values that
/// change later (a data refresh, a streamed update, an input or a calculation) reach the renderer
/// unchecked, and a prop whose binding has no value is left out. Read them defensively: SwiftUI has
/// no error boundary, so a renderer that traps takes the app down.
@available(iOS 18.0, *)
@MainActor public struct HostComponentProps {
    /// The component id inside the surface.
    public let id: String
    /// The declared `host:<org>.<name>` name.
    public let name: String
    /// Props with data bindings resolved against the surface data model (or the current row).
    public let props: [String: Any]
    /// One entry per action the node binds, keyed by the declared action name. Absent while the
    /// surface is read-only or cannot run that action.
    public let actions: [String: HostComponentAction]
    /// True while the surface is still streaming: draw, but do not act yet.
    public let streaming: Bool
    /// The node's resolved `accessibility.label`, for the Host to put on its root view.
    public let accessibilityLabel: String?

    public init(
        id: String,
        name: String,
        props: [String: Any],
        actions: [String: HostComponentAction] = [:],
        streaming: Bool = false,
        accessibilityLabel: String? = nil
    ) {
        self.id = id
        self.name = name
        self.props = props
        self.actions = actions
        self.streaming = streaming
        self.accessibilityLabel = accessibilityLabel
    }
}

/// Draws one Host component.
@available(iOS 18.0, *)
public typealias HostComponentRenderer = @MainActor (HostComponentProps) -> AnyView

@MainActor private var loggedSkippedHostComponentNames: Set<String> = []

@MainActor private func logSkippedHostComponentNameOnce(_ name: String) {
    if loggedSkippedHostComponentNames.insert(name).inserted {
        print("LittlePress: skipped Host component \(name); names must match host:<org>.<name>")
    }
}

/// Turns the Host's `name -> renderer` map into an extension for `LittlePressWidgetSurface(extensions:)`.
/// A Host can never replace a catalog component: a name outside `hostComponentNamePattern` is
/// skipped and passed to `onSkippedName` (by default printed once per skipped name), and its nodes
/// draw their declared fallback, as on Web's `A2uiSurface`.
@available(iOS 18.0, *)
@MainActor public func hostComponents(
    _ renderers: [String: HostComponentRenderer],
    onSkippedName: ((String) -> Void)? = nil
) -> [String: StaticComponentBuilder] {
    var builders: [String: StaticComponentBuilder] = [:]
    for name in renderers.keys.sorted() {
        guard name.range(of: hostComponentNamePattern, options: .regularExpression) != nil, let render = renderers[name] else {
            if let onSkippedName {
                onSkippedName(name)
            } else {
                logSkippedHostComponentNameOnce(name)
            }
            continue
        }
        builders[name] = { node, context in render(hostComponentProps(node, name: name, context: context)) }
    }
    return builders
}

@available(iOS 18.0, *)
@MainActor func hostComponentProps(_ node: StaticNode, name: String, context: StaticRenderContext) -> HostComponentProps {
    var actions: [String: HostComponentAction] = [:]
    for (key, binding) in node.actions
    where binding.kind == .event && binding.name == key && context.interactive && context.actionAvailable(node, actionKey: key) {
        actions[key] = HostComponentAction(
            name: key,
            enabled: !context.answerStreaming && !context.actionBlocked(node, actionKey: key),
            pending: context.actionRunning(node, actionKey: key),
            perform: { context.dispatchAction(node, actionKey: key) }
        )
    }
    let label = staticDisplayText((node.props["accessibility"] as? [String: Any])?["label"]).flatMap {
        $0.isEmpty ? nil : $0
    }
    return HostComponentProps(
        id: node.sourceId,
        name: name,
        props: node.props["props"] as? [String: Any] ?? [:],
        actions: actions,
        streaming: context.answerStreaming,
        accessibilityLabel: label
    )
}
#endif
