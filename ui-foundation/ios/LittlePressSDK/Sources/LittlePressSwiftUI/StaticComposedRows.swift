import Foundation
import LittlePressSurfaceSpec

/// Layout of composed list rows: rows repeated from a template that is not `lp.list-row`
/// (Widget LPML `ui-list`), plus everything statically inside such a row. The decoder marks
/// those nodes (`StaticNode.composedRow`) and the repeating stack (`StaticNode.rowTemplate`).
/// Nothing here applies to any other node, so every `lp.list-row` list and every ordinary
/// horizontal stack keeps its layout. Web and Compose apply the same rules.
enum StaticComposedRows {
    /// An image directly in a horizontal row is a fixed square thumbnail, in points.
    static let thumbnailSize: Double = 56
    /// R7: a tappable row is drawn at this opacity while its action is under way.
    static let runningOpacity: Double = 0.6

    enum Width: Equatable {
        /// Shares the row's remaining width equally with the other flexible children, may
        /// shrink to zero and wraps its text.
        case flexible
        /// Keeps its natural width and never shrinks, so its text never breaks.
        case fixed
    }

    private static let flexibleComponents: Set<String> = ["lp.stack", "lp.text", "lp.meta-row", "lp.kicker", "lp.progress"]

    private static func canonical(_ name: String) -> String { foundationAliases[name] ?? name }

    private static func isHorizontalStack(_ node: StaticNode) -> Bool {
        canonical(node.component) == "lp.stack" && node.props["axis"] as? String == "horizontal"
    }

    /// A horizontal stack inside a composed row keeps its row at every width: its text wraps
    /// instead of the stack switching to a column, so every row of one list has one layout.
    static func keepsRow(_ stack: StaticNode) -> Bool {
        stack.composedRow && isHorizontalStack(stack)
    }

    /// `child` of `stack` draws as a 56 x 56 thumbnail: an `lp.image` directly in a horizontal
    /// stack inside a composed row. Images anywhere else keep their own layout.
    static func isThumbnail(_ child: StaticNode, in stack: StaticNode) -> Bool {
        keepsRow(stack) && canonical(child.component) == "lp.image"
    }

    /// R8: `child` of `stack` is a title-row stat: an `lp.stat` directly in a horizontal stack
    /// inside a composed row that also holds the item's name, an `lp.text` child whose role is
    /// `heading` or `title` ("Cedar Lantern House ...... 148 USD Nightly"). It draws on one line
    /// at the title's size instead of as a display number over its label. Every other stat (in
    /// a column, beside no title, or outside a composed row) keeps its look.
    static func isTitleRowStat(_ child: StaticNode, in stack: StaticNode) -> Bool {
        keepsRow(stack) && canonical(child.component) == "lp.stat"
            && stack.children.contains { canonical($0.component) == "lp.text" && ["heading", "title"].contains($0.props["role"] as? String ?? "") }
    }

    /// One entry per child of a non-wrapping horizontal stack inside a composed row that holds
    /// both flexible and fixed children; nil when the row keeps today's widths (outside a composed
    /// row, a wrapping row, or no flexible child) or flows (`flows`, no fixed child).
    static func widths(_ stack: StaticNode) -> [Width]? {
        guard keepsRow(stack), stack.props["wrap"] as? Bool != true else { return nil }
        let widths: [Width] = stack.children.map { flexibleComponents.contains(canonical($0.component)) ? .flexible : .fixed }
        return widths.contains(.flexible) && widths.contains(.fixed) ? widths : nil
    }

    /// R2b: a horizontal stack inside a composed row whose children are all flexible text parts
    /// flows like wrapping text, whatever its `wrap`: each child keeps its natural width and moves
    /// to the next line when the row runs out of room, so "Gion" never breaks into "Gio" "n" in
    /// half of a narrow column. Splitting the width is only for rows that also hold a fixed child.
    /// A wrapping (`wrap: true`) row flows too, as Web's flex-wrap does, so a title beside a stat
    /// keeps its words and the stat moves under it.
    static func flows(_ stack: StaticNode) -> Bool {
        keepsRow(stack) && !stack.children.isEmpty
            && (stack.props["wrap"] as? Bool == true || stack.children.allSatisfy { flexibleComponents.contains(canonical($0.component)) })
    }

    /// The pieces of `text` between two line-break opportunities (Unicode line breaking: spaces,
    /// after a hyphen, between CJK characters), without their trailing spaces. The widest of them
    /// is how narrow the text may be drawn without breaking a word.
    static func unbreakablePieces(_ text: String) -> [String] {
        let string = text as NSString
        guard string.length > 0 else { return [] }
        let tokenizer = CFStringTokenizerCreate(nil, string as CFString, CFRange(location: 0, length: string.length), kCFStringTokenizerUnitLineBreak, nil)
        var pieces: [String] = []
        while CFStringTokenizerAdvanceToNextToken(tokenizer).rawValue != 0 {
            let range = CFStringTokenizerGetCurrentTokenRange(tokenizer)
            let piece = string.substring(with: NSRange(location: range.location, length: range.length)).trimmingCharacters(in: .whitespacesAndNewlines)
            if !piece.isEmpty { pieces.append(piece) }
        }
        return pieces
    }

    /// R2: the widths of the flexible children of one line of a split row. They share `free`
    /// equally, but none goes below its minimum (its longest word): a child whose minimum is above
    /// the equal share keeps its minimum and the others share the rest, as CSS `flex: 1 1 0` with
    /// `min-width: min-content` does. With no minimum above the share this is the plain equal split.
    static func shares(free: Double, minimums: [Double]) -> [Double] {
        var result = minimums
        var open = Array(minimums.indices)
        var remaining = free
        while !open.isEmpty {
            let share = max(0, remaining / Double(open.count))
            let clamped = open.filter { minimums[$0] > share }
            if clamped.isEmpty {
                for index in open { result[index] = share }
                break
            }
            for index in clamped { remaining -= minimums[index] }
            open.removeAll { clamped.contains($0) }
        }
        return result
    }

    /// The children on each line of a flowing row, given each child's natural width: a child
    /// goes on the current line while it fits after a `gap`, otherwise it starts the next line.
    /// A child wider than the whole line has a line of its own (its text wraps there).
    static func flowLines(widths: [Double], available: Double, gap: Double) -> [[Int]] {
        var lines: [[Int]] = []
        var used = 0.0
        for (index, width) in widths.enumerated() {
            if let last = lines.indices.last, used + gap + width <= available + 0.5 {
                lines[last].append(index)
                used += gap + width
            } else {
                lines.append([index])
                used = width
            }
        }
        return lines
    }

    /// The VoiceOver hint of an `lp.button` in a composed row: its resolved A2UI
    /// `accessibility.description` (the compiler fills it with the row's title), so a row's
    /// "View" also says which row it opens. The visible label is unchanged.
    static func buttonHint(_ node: StaticNode) -> String? {
        guard node.composedRow, canonical(node.component) == "lp.button",
              let accessibility = node.props["accessibility"] as? [String: Any] else { return nil }
        return staticDisplayText(accessibility["description"])
    }

    /// R7: the whole row is one control when the row itself (the instance its template expanded
    /// to, an `lp.stack` or `lp.card`) declares a `tapAction`. A `tapAction` on any other stack
    /// or card, outside a composed row or nested inside one, is ignored. A preview has no
    /// actions, so its rows are never tappable, as a tappable `lp.list-row` there is not either.
    static func tapsRow(_ node: StaticNode) -> Bool {
        node.composedRowRoot && ["lp.stack", "lp.card"].contains(canonical(node.component)) && node.actions["tapAction"] != nil
    }

    /// A vertical stack repeating an `lp.stack` template draws a full-width divider between
    /// its rows unless the surface's `itemDividers` hint is `none`; there is no leading-icon
    /// slot to inset from. Card templates are framed already and `lp.list-row` keeps its own rule.
    static func dividesRows(_ stack: StaticNode, itemDividers: String?) -> Bool {
        guard let template = stack.rowTemplate, canonical(stack.component) == "lp.stack",
              stack.props["axis"] as? String != "horizontal" else { return false }
        return canonical(template) == "lp.stack" && itemDividers != "none"
    }
}

#if canImport(UIKit)
import SwiftUI

/// One line of a wrapping composed row: which children, and the size each one is drawn at.
private struct StaticRowLine { var indices: [Int]; var sizes: [CGSize] }

@available(iOS 18.0, *)
private func size(of lines: [StaticRowLine], available: CGFloat, gap: CGFloat) -> CGSize {
    let lineWidths: [CGFloat] = lines.map { line in
        let gaps: CGFloat = gap * CGFloat(max(0, line.sizes.count - 1))
        return line.sizes.reduce(CGFloat(0)) { $0 + $1.width } + gaps
    }
    let lineHeights: [CGFloat] = lines.map { line in line.sizes.reduce(CGFloat(0)) { max($0, $1.height) } }
    let widest: CGFloat = lineWidths.max() ?? 0
    let height: CGFloat = lineHeights.reduce(CGFloat(0), +) + gap * CGFloat(max(0, lines.count - 1))
    return CGSize(width: available.isFinite ? available : widest, height: height)
}

/// A row that fits on one line is laid out again against its final height before it is placed,
/// as an HStack does: an aspect-ratio child (an avatar) then takes the row's height, and the
/// children beside it move with it, so these rows draw exactly as they did in an HStack.
@available(iOS 18.0, *)
private func relaidOnOneLine(_ lines: [StaticRowLine], _ bounds: CGRect, _ relayout: (CGFloat) -> [StaticRowLine]) -> [StaticRowLine] {
    guard lines.count == 1 else { return lines }
    let again = relayout(bounds.height)
    return again.count == 1 ? again : lines
}

/// Places `lines` top to bottom, `gap` apart. Children sit on a line by `alignment`; `justify`
/// places a line that has room left (a line whose flexible children fill it has none).
@available(iOS 18.0, *)
private func place(_ lines: [StaticRowLine], in bounds: CGRect, subviews: LayoutSubviews, gap: CGFloat, alignment: VerticalAlignment, justify: String?) {
    var y = bounds.minY
    for line in lines {
        let height = line.sizes.map(\.height).max() ?? 0
        let free = max(0, bounds.width - line.sizes.map(\.width).reduce(0, +) - gap * CGFloat(max(0, line.sizes.count - 1)))
        var x = bounds.minX
        var spacing = gap
        switch justify {
        case "end": x += free
        case "center": x += free / 2
        case "between" where line.sizes.count > 1: spacing += free / CGFloat(line.sizes.count - 1)
        default: break
        }
        for (index, size) in zip(line.indices, line.sizes) {
            // As HStack does: each child is offered the line's height and aligned by the size it
            // takes then (an aspect-ratio avatar grows to the line, as it did in an HStack).
            let proposal = ProposedViewSize(width: size.width, height: height)
            let placed = subviews[index].sizeThatFits(proposal).height
            let offset = alignment == .center ? (height - placed) / 2 : alignment == .bottom ? height - placed : 0
            subviews[index].place(at: CGPoint(x: x, y: y + offset), anchor: .topLeading, proposal: proposal)
            x += size.width + spacing
        }
        y += height + gap
    }
}

/// R2b: lays a flowing composed row out like wrapping text (`StaticComposedRows.flowLines`).
/// `gap` separates children on a line and the lines themselves, as a CSS flex gap does; children
/// sit on each line by the row's `align`, and the row's `justify` places each line.
@available(iOS 18.0, *)
struct StaticFlowLayout: Layout {
    let gap: CGFloat
    let alignment: VerticalAlignment
    let justify: String?

    /// `height`: measure the children against this height (see `relaidOnOneLine`).
    private func lines(width available: CGFloat, height: CGFloat? = nil, subviews: Subviews) -> [StaticRowLine] {
        let natural = subviews.map { $0.sizeThatFits(ProposedViewSize(width: nil, height: height)) }
        let breaks = StaticComposedRows.flowLines(widths: natural.map { Double($0.width) }, available: Double(available), gap: Double(gap))
        return breaks.map { indices in
            StaticRowLine(indices: indices, sizes: indices.map { index in
                // Natural width, unless the child alone is wider than the line: then the line's width.
                natural[index].width <= available ? natural[index]
                    : subviews[index].sizeThatFits(ProposedViewSize(width: max(0, available), height: height))
            })
        }
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let available = proposal.width ?? .infinity
        return size(of: lines(width: available, subviews: subviews), available: available, gap: gap)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let laidOut = relaidOnOneLine(lines(width: bounds.width, subviews: subviews), bounds) { lines(width: bounds.width, height: $0, subviews: subviews) }
        place(laidOut, in: bounds, subviews: subviews, gap: gap, alignment: alignment, justify: justify)
    }
}

/// R2: a composed row that holds fixed and flexible children. Fixed children keep their natural
/// width and flexible ones share the rest equally, but no flexible child becomes narrower than
/// its longest word (`minimums`), so text only wraps between words. When the row cannot hold
/// every fixed child and every flexible child's longest word, it wraps: what does not fit moves
/// to the next line (`gap` below), and the flexible children of each line share that line.
@available(iOS 18.0, *)
struct StaticSplitRowLayout: Layout {
    let widths: [StaticComposedRows.Width]
    let minimums: [CGFloat]
    let gap: CGFloat
    let alignment: VerticalAlignment
    let justify: String?

    /// `height`: measure the children against this height (see `relaidOnOneLine`).
    private func lines(width available: CGFloat?, height: CGFloat? = nil, subviews: Subviews) -> [StaticRowLine] {
        let natural = subviews.map { $0.sizeThatFits(ProposedViewSize(width: nil, height: height)) }
        // The ideal size, as an HStack reports it: one line, every child at its natural width.
        guard let available, available.isFinite else { return [StaticRowLine(indices: Array(subviews.indices), sizes: natural)] }
        func fixedWidth(_ index: Int) -> CGFloat { min(natural[index].width, available) }
        func minimum(_ index: Int) -> CGFloat { min(minimums[index], available) }
        let basis = subviews.indices.map { Double(widths[$0] == .fixed ? fixedWidth($0) : minimum($0)) }
        return StaticComposedRows.flowLines(widths: basis, available: Double(available), gap: Double(gap)).map { indices in
            let flexible = indices.filter { widths[$0] == .flexible }
            let fixed = indices.filter { widths[$0] == .fixed }.map { Double(fixedWidth($0)) }.reduce(0, +)
            let free = Double(available) - fixed - Double(gap) * Double(indices.count - 1)
            let shares = StaticComposedRows.shares(free: free, minimums: flexible.map { Double(minimum($0)) })
            return StaticRowLine(indices: indices, sizes: indices.map { index in
                if let slot = flexible.firstIndex(of: index) {
                    let width = CGFloat(shares[slot])
                    return CGSize(width: width, height: subviews[index].sizeThatFits(ProposedViewSize(width: width, height: height)).height)
                }
                return natural[index].width <= available ? natural[index]
                    : subviews[index].sizeThatFits(ProposedViewSize(width: available, height: height))
            })
        }
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let available = proposal.width ?? .infinity
        return size(of: lines(width: proposal.width, subviews: subviews), available: available, gap: gap)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let laidOut = relaidOnOneLine(lines(width: bounds.width, subviews: subviews), bounds) { lines(width: bounds.width, height: $0, subviews: subviews) }
        place(laidOut, in: bounds, subviews: subviews, gap: gap, alignment: alignment, justify: justify)
    }
}
#endif
