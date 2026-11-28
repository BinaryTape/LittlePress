import LittlePressSurfaceSpec

/// Web `renderer.css` "Section headings": a section boundary separates more strongly than
/// anything inside a section.
///
/// Inside a vertical `lp.stack` at the default rhythm (gap `md` or no gap, rhythm neither
/// `tight` nor `loose`), a child that opens a new section sits `sectionGap` below the child
/// before it. A child opens a section when it is an `lp.text` with role `title` or `headline`,
/// or a vertical stack whose first child opens one, checked two nested stacks deep like the
/// Web selector. The first child is never pushed down, a heading right after a kicker stays
/// with it, and a stack the author tightened or loosened keeps its own gap. Compose's
/// `StaticSectionRhythm` makes the same decision.
enum StaticSectionRhythm {
    /// Total distance above a section heading: Web's `--lp-section-gap` for the neutral pack.
    static let sectionGap: Double = 36
    /// The only gap the rule applies to: `md`, which is also the default.
    private static let defaultGap: Double = 16
    private static let nestedStacks = 2
    private static let headingRoles: Set<String> = ["title", "headline"]

    /// Space, in points, to add above child `index` of `stack` on top of the stack's own gap.
    /// `sectionGap` is the total distance: neutral's 36, or a Host theme's `blockGap + space.xs`.
    static func extraSpaceAbove(
        stack: StaticNode, index: Int, sectionGap: Double = sectionGap, arrangedChildren: [StaticNode]? = nil
    ) -> Double {
        let children = arrangedChildren ?? stack.children
        guard index > 0, index < children.count, isDefaultVerticalStack(stack) else { return 0 }
        if canonical(children[index - 1].component) == "lp.kicker" { return 0 }
        return opensSection(children[index], stacksLeft: nestedStacks) ? max(0, sectionGap - defaultGap) : 0
    }

    private static func canonical(_ name: String) -> String { foundationAliases[name] ?? name }

    private static func isDefaultVerticalStack(_ node: StaticNode) -> Bool {
        let rhythm = node.props["rhythm"] as? String
        return canonical(node.component) == "lp.stack"
            && node.props["axis"] as? String != "horizontal"
            && (node.props["gap"] as? String ?? "md") == "md"
            && rhythm != "tight" && rhythm != "loose"
    }

    private static func opensSection(_ node: StaticNode, stacksLeft: Int) -> Bool {
        switch canonical(node.component) {
        case "lp.text":
            return headingRoles.contains(node.props["role"] as? String ?? "")
        case "lp.stack":
            guard stacksLeft > 0, node.props["axis"] as? String != "horizontal", let first = node.children.first else { return false }
            return opensSection(first, stacksLeft: stacksLeft - 1)
        default:
            return false
        }
    }
}
