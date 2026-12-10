import LittlePressContracts

/// The fallback strategy a Host component node (`host:<org>.<name>`) draws when no renderer is
/// registered for its name, or nil to keep the unsupported-component line. Mirrors Web
/// `RenderComponent`: only `host:` nodes honour their fallback, with `hide` or `replace_with_text`.
func hostComponentFallback(_ node: StaticNode) -> String? {
    guard node.component.hasPrefix("host:"),
          let strategy = (node.props["fallback"] as? [String: Any])?["strategy"] as? String,
          strategy == "hide" || strategy == "replace_with_text" else { return nil }
    return strategy
}
