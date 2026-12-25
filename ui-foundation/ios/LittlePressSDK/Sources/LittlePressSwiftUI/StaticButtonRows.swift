#if canImport(UIKit)
import Foundation
import LittlePressContracts
import SwiftUI

/// Rows of buttons in a narrow widget: they stack at full width where the widget's content is at
/// most `narrowWidth` wide, as Web's `lp-surface` container query and Compose do.
enum StaticButtonRows {
    static let narrowWidth: CGFloat = 340

    private static let buttons: Set<String> = ["lp.button", "lp.download"]
    private static func canonical(_ name: String) -> String { foundationAliases[name] ?? name }

    /// A horizontal `lp.stack` whose visible children are all buttons. A composed list row keeps one
    /// layout at every width.
    static func isButtonRow(_ node: StaticNode) -> Bool {
        guard canonical(node.component) == "lp.stack", node.props["axis"] as? String == "horizontal", !node.composedRow else { return false }
        let shown = node.children.filter { !isExplicitlyHidden($0.props) }
        return !shown.isEmpty && shown.allSatisfy { buttons.contains(canonical($0.component)) }
    }

    /// Whether a surface with `hints` and `width` inside its frame's padding stacks its button rows.
    /// Only a widget does: a whole answer has no such rule on any platform. A card's 1 pt border is
    /// drawn over the padding here but takes room on Web, so it is taken off: a card 390 wide holds 340.
    static func isNarrow(width: CGFloat, hints: [String: Any]) -> Bool {
        let border: CGFloat = hints["frame"] as? String == "card" ? 2 : 0
        return hints["surfaceType"] as? String == "chat_widget" && width > 0 && width - border <= narrowWidth
    }
}

private struct LPNarrowWidgetKey: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
    /// Set by the surface in a narrow widget; a horizontal stack clears it for what it holds, so
    /// buttons inside another row leave that row as it is.
    var lpNarrowWidget: Bool { get { self[LPNarrowWidgetKey.self] } set { self[LPNarrowWidgetKey.self] = newValue } }
}
#endif
