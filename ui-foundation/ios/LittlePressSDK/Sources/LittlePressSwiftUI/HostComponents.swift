#if canImport(UIKit)
import SwiftUI
import LittlePressContracts

/// The name a Host component must have: `host:<org>.<name>`, the same rule as Web and the contract.
public let hostComponentNamePattern = #"^host:[a-z][a-z0-9-]{0,31}\.[a-z][a-z0-9-]{0,47}$"#

/// What a Host renderer receives for one `host:<org>.<name>` node, mirroring Web
/// `HostComponentRenderProps`. The generation service has already validated `props` against the
/// Host's declared schema and the action names against its declaration.
@available(iOS 18.0, *)
@MainActor public struct HostComponentProps {
    /// The component id inside the surface.
    public let id: String
    /// The declared `host:<org>.<name>` name.
    public let name: String
    /// Props with data bindings resolved against the surface data model (or the current row).
    public let props: [String: Any]
    /// One handler per action the node binds, keyed by the declared action name. A handler sends
    /// the action through the surface's normal action channel, with its resolved context as the
    /// payload. Absent while the surface is read-only or cannot run that action.
    public let actions: [String: @MainActor () -> Void]
    /// True while the surface is still streaming: draw, but do not act yet.
    public let streaming: Bool
    /// The node's resolved `accessibility.label`, for the Host to put on its root view.
    public let accessibilityLabel: String?
}

/// Draws one Host component.
@available(iOS 18.0, *)
public typealias HostComponentRenderer = @MainActor (HostComponentProps) -> AnyView

/// Thrown by `hostComponents(_:)` for names outside `host:<org>.<name>`.
public struct HostComponentNameError: Error, Equatable, CustomStringConvertible {
    public let componentNames: [String]
    public var description: String {
        "Host component names must match host:<org>.<name>: \(componentNames.joined(separator: ", "))"
    }
}

/// Turns the Host's `name -> renderer` map into an extension for `LittlePressWidgetSurface(extensions:)`.
/// Every name must match `hostComponentNamePattern`, so a Host can never replace a catalog
/// component. A node whose name is not registered draws its declared fallback.
@available(iOS 18.0, *)
public func hostComponents(_ renderers: [String: HostComponentRenderer]) throws -> [String: StaticComponentBuilder] {
    let invalid = renderers.keys.filter { $0.range(of: hostComponentNamePattern, options: .regularExpression) == nil }.sorted()
    guard invalid.isEmpty else { throw HostComponentNameError(componentNames: invalid) }
    var builders: [String: StaticComponentBuilder] = [:]
    for (name, render) in renderers {
        builders[name] = { node, context in render(hostComponentProps(node, name: name, context: context)) }
    }
    return builders
}

@available(iOS 18.0, *)
@MainActor func hostComponentProps(_ node: StaticNode, name: String, context: StaticRenderContext) -> HostComponentProps {
    let declared = ((node.props["actions"] as? [String: Any]) ?? [:]).keys
    var actions: [String: @MainActor () -> Void] = [:]
    for key in declared where node.actions[key] != nil && context.interactive && context.actionAvailable(node, actionKey: key) {
        actions[key] = { context.dispatchAction(node, actionKey: key) }
    }
    return HostComponentProps(
        id: node.sourceId,
        name: name,
        props: node.props["props"] as? [String: Any] ?? [:],
        actions: actions,
        streaming: context.answerStreaming,
        accessibilityLabel: (node.props["accessibility"] as? [String: Any])?["label"] as? String
    )
}
#endif
