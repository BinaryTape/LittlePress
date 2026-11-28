import LittlePressSurfaceSpec

/// Reveal content groups together, without separately animating their descendants.
func surfaceEntranceDelays(_ root: StaticNode) -> [String: Int] {
    func isColumn(_ node: StaticNode) -> Bool {
        (foundationAliases[node.component] ?? node.component) == "lp.stack" && node.props["axis"] as? String != "horizontal"
    }
    var content = root
    // Peel the outer one-child column chain, keeping real sections together.
    while isColumn(content), content.children.count == 1 { content = content.children[0] }
    let groups = (foundationAliases[content.component] ?? content.component) == "lp.grid" || isColumn(content)
        ? content.children : [content]
    return Dictionary(uniqueKeysWithValues: groups.enumerated().map { (index, node) in
        (node.id, 160 + min(index, 4) * 80)
    })
}

#if canImport(UIKit)
import SwiftUI

private struct SurfaceEntranceKey: EnvironmentKey {
    static let defaultValue: [String: Int] = [:]
}

extension EnvironmentValues {
    var surfaceEntranceDelays: [String: Int] {
        get { self[SurfaceEntranceKey.self] }
        set { self[SurfaceEntranceKey.self] = newValue }
    }
}

@available(iOS 18.0, *)
struct SurfaceEntrance: ViewModifier {
    let id: String
    @Environment(\.surfaceEntranceDelays) private var delays
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var entered = false

    func body(content: Content) -> some View {
        let active = delays[id] != nil && !reduceMotion
        content
            .opacity(!active || entered ? 1 : 0)
            .offset(y: !active || entered ? 0 : 6)
            .task(id: reduceMotion) {
                guard !entered else { return }
                guard active, let delay = delays[id] else { entered = true; return }
                do { try await Task.sleep(for: .milliseconds(delay)) } catch { return }
                guard !Task.isCancelled else { return }
                withAnimation(.timingCurve(0.2, 0.7, 0.2, 1, duration: 0.32)) { entered = true }
            }
    }
}
#endif
