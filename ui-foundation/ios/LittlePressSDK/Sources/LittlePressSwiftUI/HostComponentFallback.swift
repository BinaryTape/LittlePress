import LittlePressContracts

/// What the surface draws for a node no renderer is registered for, as Web `RenderComponent` does.
enum UnregisteredDraw: Equatable {
    /// A `host:` node with `replace_with_text`: its declared text, and nothing of the component.
    case fallbackText
    /// A `host:` node with `hide` or `render_degraded`: nothing.
    case hidden
    /// Anything else: the unsupported-component line.
    case unsupported
}

func unregisteredDraw(_ node: StaticNode) -> UnregisteredDraw {
    guard node.component.hasPrefix("host:") else { return .unsupported }
    switch (node.props["fallback"] as? [String: Any])?["strategy"] as? String {
    case "replace_with_text": return .fallbackText
    case "hide", "render_degraded": return .hidden
    default: return .unsupported
    }
}
