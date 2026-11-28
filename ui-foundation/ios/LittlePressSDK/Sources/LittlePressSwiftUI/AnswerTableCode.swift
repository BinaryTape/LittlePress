import SwiftUI
import LittlePressSurfaceSpec
#if canImport(UIKit)
import UIKit
#endif

/// `LPTable_Default`, `LPCodeBlock_Default` and `LPMath_Default` of a whole answer, drawn the way
/// Compose does (`AnswerTableCode.kt`). The table's column widths come from `answerTableLayout`,
/// measured with this platform's fonts, so it wraps and scrolls as on Web and Compose. The code
/// block colours the compiler's tokens and never tokenizes the code itself. The formula draws the
/// outlines the server typeset (`AnswerMath.swift`), or its TeX source when it has none.
/// By canonical name (`canonical`, so `LPTable_Default` is `lp.table`).
let answerTableCodeComponents: [String: String] = [
    "lp.table": "table",
    "lp.code-block": "code-block",
    "lp.math": "math",
]

/// Horizontal padding of a table cell on each side; part of a cell's measured width.
let answerTableCellPadding: CGFloat = 12

/// The cells of the header rows followed by the body rows, as the layout rule reads them.
struct AnswerTableRow {
    let section: String
    let index: Int
    let cells: [[String: Any]]
}

func answerTableRows(_ props: [String: Any]) -> [AnswerTableRow] {
    ["header", "rows"].flatMap { section in
        ((props[section] as? [Any]) ?? []).enumerated().map { index, row in
            AnswerTableRow(section: section, index: index, cells: ((row as? [Any]) ?? []).compactMap { $0 as? [String: Any] })
        }
    }
}

/// Where a cell's spans live in the props: by the cell's place in its row array, as the decoder keys
/// a linked span, never by the layout column it starts in (those differ after a colSpan).
func answerCellContentPath(_ row: AnswerTableRow, _ cellIndex: Int) -> String { "\(row.section)/\(row.index)/\(cellIndex)/content" }

func answerCellSpan(_ cell: [String: Any]) -> Int { max((cell["colSpan"] as? NSNumber)?.intValue ?? 1, 1) }

func answerCellRowSpan(_ cell: [String: Any]) -> Int { max((cell["rowSpan"] as? NSNumber)?.intValue ?? 1, 1) }

/// What a row of the table is: a header row, a section row (a group title for the body rows below
/// it), an ordinary body row, or a footer (summary) row.
enum AnswerTableRowKind: Equatable { case header, section, body, footer }

/// How many of the last body rows are footer rows: `footerRows`, at most the body rows there are.
func answerTableFooterRows(_ props: [String: Any]) -> Int {
    let body = (props["rows"] as? [Any])?.count ?? 0
    return min(max((props["footerRows"] as? NSNumber)?.intValue ?? 0, 0), body)
}

/// The body rows that head a section, in order: `sectionRows` without indices outside the body
/// or inside the footer.
func answerTableSectionRows(_ props: [String: Any]) -> [Int] {
    let body = (props["rows"] as? [Any])?.count ?? 0
    let footerStart = body - answerTableFooterRows(props)
    return Set(((props["sectionRows"] as? [Any]) ?? []).compactMap { ($0 as? NSNumber)?.intValue })
        .filter { $0 >= 0 && $0 < footerStart }
        .sorted()
}

/// The kind of each row `answerTableRows` returns, header rows first.
func answerTableRowKinds(_ props: [String: Any]) -> [AnswerTableRowKind] {
    let header = (props["header"] as? [Any])?.count ?? 0
    let body = (props["rows"] as? [Any])?.count ?? 0
    let sections = Set(answerTableSectionRows(props))
    let footerStart = body - answerTableFooterRows(props)
    return Array(repeating: .header, count: header) + (0..<body).map { index in
        index >= footerStart ? .footer : sections.contains(index) ? .section : .body
    }
}

/// Where a new group of rows starts, as rows of `answerTableRows`: the first body row, each section
/// row and the first footer row. A row-spanning cell never leaves its group.
func answerTableGroupStarts(_ props: [String: Any]) -> [Int] {
    let header = (props["header"] as? [Any])?.count ?? 0
    let body = (props["rows"] as? [Any])?.count ?? 0
    var starts: Set<Int> = header > 0 ? [header] : []
    starts.formUnion(answerTableSectionRows(props).map { header + $0 })
    let footer = answerTableFooterRows(props)
    if footer > 0 { starts.insert(header + body - footer) }
    return starts.filter { $0 > 0 && $0 < header + body }.sorted()
}

/// Every cell the table draws, header rows first, by the shared placement rule.
func answerTablePlacement(_ props: [String: Any]) -> [AnswerTablePlaced] {
    let columns = max(((props["columns"] as? [Any]) ?? []).count, 1)
    return answerTablePlacement(
        columns: columns,
        spans: answerTableRows(props).map { $0.cells.map { (answerCellSpan($0), answerCellRowSpan($0)) } },
        groupStarts: answerTableGroupStarts(props)
    )
}

/// Token kinds a style pack colours; it has no code palette yet, so these follow its text colours.
enum AnswerCodeTokenTone { case keyword, comment, muted, plain }

func answerCodeTokenTone(_ kind: String?) -> AnswerCodeTokenTone {
    switch kind {
    case "keyword": return .keyword
    case "comment": return .comment
    case "punctuation", "operator": return .muted
    default: return .plain
    }
}

/// The code as drawn: the tokens when they spell the code exactly, otherwise the code as plain text.
func answerCodeRuns(code: String, tokens: [Any]?) -> [(text: String, kind: String?)] {
    let parts: [(text: String, kind: String?)] = (tokens ?? []).compactMap { token in
        guard let value = token as? [String: Any], let text = value["text"] as? String else { return nil }
        return (text, value["kind"] as? String)
    }
    return !parts.isEmpty && parts.map(\.text).joined() == code ? parts : [(code, "plain")]
}

#if canImport(UIKit)
@available(iOS 18.0, *)
@MainActor struct AnswerTableCodeView: View {
    let kind: String
    let node: StaticNode
    let context: StaticRenderContext

    var body: some View {
        switch kind {
        case "table": AnswerTable(node: node, context: context)
        case "code-block": AnswerCodeBlock(node: node, context: context)
        case "math": AnswerMath(node: node, context: context)
        default: EmptyView()
        }
    }
}

@available(iOS 18.0, *)
@MainActor private struct AnswerTable: View {
    let node: StaticNode
    let context: StaticRenderContext
    @ScaledMetric(relativeTo: .body) private var scaledSize: CGFloat = 14
    @State private var containerWidth: CGFloat = 0
    @State private var activePopover: ActiveInlinePopover?
    /// Web cells read `--body`; without an appearance the cells keep their 14pt.
    private var cellStyle: AppearanceText.Style { AppearanceText(context.appearance, scaled: scaledSize, base: 14).role(.bodyMedium) }
    private var size: CGFloat { cellStyle.size }

    private var columns: [[String: Any]] { (node.props["columns"] as? [Any] ?? []).compactMap { $0 as? [String: Any] } }

    /// Header, section and footer cells are drawn in the header weight and ink; body cells are not.
    private func emphasized(_ kind: AnswerTableRowKind) -> Bool { kind != .body }

    private var isStreaming: Bool { node.answerStreaming || context.answerStreaming }
    private var canInteract: Bool { !isStreaming && context.interactive }
    private func runs(_ path: String) -> Bool { canInteract && node.actions[path] != nil }
    private var leading: CGFloat { cellStyle.lineSpacing ?? size * 0.3 }
    private func formulas(_ cell: [String: Any]) -> [Int: AnswerFormula] { answerInlineFormulas(cell["content"] as? [Any], glyphs: context.mathGlyphs) }

    private func activateCite(path: String, source: AnswerCiteSource) {
        let next = ActiveInlinePopover.cite(path: path, source: source)
        activePopover = activePopover == next ? nil : next
    }

    private func activateEntity(path: String, entity: AnswerEntityInfo) {
        if context.dispatchEntityDetailIfHandled(node, actionKey: "\(path)/entity", payload: entityDetailPayload(entity)) {
            activePopover = nil
            return
        }
        let next = ActiveInlinePopover.entity(path: path, entity: entity)
        activePopover = activePopover == next ? nil : next
    }

    /// A cell's spans; its formulas are drawn as in a paragraph (`AnswerFormulaSpans`), at most as
    /// wide as the cell's text: a wider one scrolls inside the cell, as on Web, where the table alone
    /// would scroll by no more than its capped columns.
    @ViewBuilder private func cellText(_ row: AnswerTableRow, _ cellIndex: Int, _ cell: [String: Any], kind: AnswerTableRowKind, color: Color,
                                       width: CGFloat, alignment: HorizontalAlignment, textAlignment: TextAlignment, canInteract: Bool) -> some View {
        let content = cell["content"] as? [Any]
        let prefix = answerCellContentPath(row, cellIndex)
        let weight = emphasized(kind) ? .medium : cssFontWeight(cellStyle.weight)
        let formulas = formulas(cell)
        if formulas.isEmpty {
            Text(answerAttributedString(content, size: size, weight: weight, codeBackground: context.colors.mutedSurface,
                                        linkColor: context.colors.accent, pathPrefix: prefix,
                                        interactiveInline: canInteract, runs: runs))
        } else {
            let line = width - 2 * answerTableCellPadding
            AnswerFormulaSpans(content: content, formulas: formulas, wide: Set(formulas.filter { $0.value.drawn.width * size * answerMathScale > line }.keys),
                               pathPrefix: prefix, size: size, weight: weight, leading: leading, color: color, linkColor: context.colors.accent,
                               codeBackground: context.colors.mutedSurface, alignment: alignment, textAlignment: textAlignment,
                               interactiveInline: canInteract, runs: runs) {
                _ = context.openLink(node, actionKey: $0)
            }
            .modifier(AnswerSpokenFormulas(label: answerSpokenText(content, formulas: formulas)))
        }
    }

    /// One line of a cell in the fonts it is drawn with, plus its padding; a formula takes the width
    /// it is drawn at, not its TeX's.
    private func measured(_ cell: [String: Any], emphasized: Bool) -> CGFloat {
        let formulas = formulas(cell)
        let width = ((cell["content"] as? [Any]) ?? []).enumerated().reduce(CGFloat(0)) { sum, entry in
            if let formula = formulas[entry.offset] { return sum + AnswerFormulaSlot(formula, em: size * answerMathScale, leading: leading).size.width }
            guard let span = entry.element as? [String: Any] else { return sum }
            let text: String
            if let cite = resolveCiteSource(span) {
                text = " \(cite.pillLabel) "
            } else if let entity = resolveEntityInfo(span) {
                text = entity.name
            } else if let plain = span["text"] as? String {
                text = plain
            } else {
                return sum
            }
            let marks = Set((span["marks"] as? [Any] ?? []).compactMap { $0 as? String })
            let weight: UIFont.Weight = marks.contains("bold") ? .semibold : emphasized ? .medium : uiFontWeight(cellStyle.weight)
            let font = marks.contains("code") ? UIFont.monospacedSystemFont(ofSize: size, weight: weight) : UIFont.systemFont(ofSize: size, weight: weight)
            return sum + ceil((text as NSString).size(withAttributes: [.font: font]).width)
        }
        return width + answerTableCellPadding * 2 + 1
    }

    private func inlineLookups(_ rows: [AnswerTableRow]) -> (cites: [String: AnswerCiteSource], entities: [String: AnswerEntityInfo]) {
        var cites: [String: AnswerCiteSource] = [:]
        var entities: [String: AnswerEntityInfo] = [:]
        for row in rows {
            for (cellIndex, cell) in row.cells.enumerated() {
                let prefix = answerCellContentPath(row, cellIndex)
                for (spanIndex, element) in ((cell["content"] as? [Any]) ?? []).enumerated() {
                    guard let span = element as? [String: Any] else { continue }
                    let path = "\(prefix)/\(spanIndex)"
                    if let cite = resolveCiteSource(span) { cites[path] = cite }
                    if let entity = resolveEntityInfo(span) { entities[path] = entity }
                }
            }
        }
        return (cites, entities)
    }

    var body: some View {
        let rows = answerTableRows(node.props)
        let kinds = answerTableRowKinds(node.props)
        let isStreaming = isStreaming
        let canInteract = canInteract
        let lookups = inlineLookups(rows)
        let citesByPath = lookups.cites
        let entitiesByPath = lookups.entities
        let count = max(columns.count, 1)
        let layout = answerTableLayout(
            columns: count,
            rows: rows.enumerated().map { index, row in
                row.cells.map { AnswerTableCell(width: measured($0, emphasized: emphasized(kinds[index])), colSpan: answerCellSpan($0), rowSpan: answerCellRowSpan($0)) }
            },
            containerWidth: containerWidth,
            groupStarts: answerTableGroupStarts(node.props)
        )
        let firstFooter = kinds.firstIndex(of: .footer)
        // One child per placed cell, in placement (reading) order, so VoiceOver reads row by row and a
        // row-spanning cell once, before the rest of its first row.
        let table = AnswerTableGrid(columnWidths: layout.columnWidths, placed: layout.placed, rowCount: rows.count) {
            ForEach(Array(layout.placed.enumerated()), id: \.offset) { _, entry in
                decoration(kind: kinds[entry.row], last: entry.row + entry.rowSpan >= rows.count,
                           beforeFooter: firstFooter.map { entry.row + entry.rowSpan == $0 } ?? false)
                cell(rows[entry.row], entry, kind: kinds[entry.row], layout: layout, canInteract: canInteract)
            }
        }
        // The header fill stays inside the rounded outline.
        .clipShape(RoundedRectangle(cornerRadius: CGFloat(radiusFor(.surfaceLarge, 8, context.appearance))))
        .overlay { RoundedRectangle(cornerRadius: CGFloat(radiusFor(.surfaceLarge, 8, context.appearance))).stroke(context.colors.border) }
        // SwiftUI has no public data-table accessibility API (UIKit's `UIAccessibilityContainerDataTable`
        // has no SwiftUI counterpart), so VoiceOver reads cells in order without "row 2, column 3":
        // header and section cells are marked as headers instead.
        .accessibilityElement(children: .contain)
        Group {
            if layout.scroll { ScrollView(.horizontal, showsIndicators: true) { table } } else { table }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { containerWidth = $0 }
        .environment(\.openURL, OpenURLAction { url in
            if let path = answerSpanPath(url) {
                return context.openLink(node, actionKey: path)
            }
            if let path = answerCiteSpanPath(url), canInteract, let source = citesByPath[path] {
                activateCite(path: path, source: source)
                return .handled
            }
            if let path = answerEntitySpanPath(url), canInteract, let entity = entitiesByPath[path] {
                activateEntity(path: path, entity: entity)
                return .handled
            }
            return .discarded
        })
        .onChange(of: isStreaming) { _, nowStreaming in
            if nowStreaming { activePopover = nil }
        }
        .popover(item: $activePopover) { selection in
            AnswerInlinePopoverView(selection: selection, node: node, context: context) {
                activePopover = nil
            }
        }
    }

    /// The fill and bottom divider of one cell, over every row and column it covers. Each cell draws
    /// its own bottom divider, so a divider never cuts through a row-spanning cell; the one above the
    /// footer is heavier.
    private func decoration(kind: AnswerTableRowKind, last: Bool, beforeFooter: Bool) -> some View {
        Rectangle().fill(kind == .header ? context.colors.mutedSurface : Color.clear)
            .overlay(alignment: .bottom) {
                if !last { Rectangle().fill(context.colors.border).frame(height: beforeFooter ? 2 : 1) }
            }
            .accessibilityHidden(true)
    }

    /// One cell's content, which `AnswerTableGrid` places on the shared first baseline of its first row.
    @ViewBuilder private func cell(_ row: AnswerTableRow, _ entry: AnswerTablePlaced, kind: AnswerTableRowKind, layout: AnswerTableLayout, canInteract: Bool) -> some View {
        let cell = row.cells[entry.cellIndex]
        let cellAlign = cell["align"] as? String
        let align = cellAlign ?? (entry.colSpan > 1 ? "start" : (columns.indices.contains(entry.column) ? columns[entry.column]["align"] as? String : nil) ?? "start")
        let end = min(entry.column + entry.colSpan, layout.columnWidths.count)
        let width = entry.column < end ? layout.columnWidths[entry.column..<end].reduce(0, +) : 0
        let prefix = answerCellContentPath(row, entry.cellIndex)
        let links = answerRunnableLinks(cell["content"] as? [Any], pathPrefix: prefix,
                                        formulas: formulas(cell), runs: runs)
        let inlineActions = answerRunnableInlineActions(
            cell["content"] as? [Any], pathPrefix: prefix, interactive: canInteract, links: links
        )
        let color = emphasized(kind) ? context.colors.primaryText : context.colors.secondaryText
        cellText(row, entry.cellIndex, cell, kind: kind, color: color, width: width,
                 alignment: align == "end" ? .trailing : align == "center" ? .center : .leading,
                 textAlignment: align == "end" ? .trailing : align == "center" ? .center : .leading,
                 canInteract: canInteract)
            .foregroundStyle(color)
            .lineSpacing(cellStyle.lineSpacing ?? size * 0.3)
            .multilineTextAlignment(align == "end" ? .trailing : align == "center" ? .center : .leading)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: align == "end" ? .trailing : align == "center" ? .center : .leading)
            .padding(.horizontal, answerTableCellPadding)
            .padding(.vertical, 9)
            .frame(maxHeight: .infinity, alignment: .top)
            .textSelection(.enabled)
            .modifier(
                AnswerLinkActions(
                    links: links,
                    node: node,
                    context: context,
                    inlineActions: inlineActions,
                    onCite: { path, source in activateCite(path: path, source: source) },
                    onEntity: { path, entity in activateEntity(path: path, entity: entity) }
                )
            )
            .accessibilityAddTraits(kind == .header || kind == .section ? .isHeader : [])
    }
}

/// Places each cell of an `LPTable_Default` over the columns and rows it covers (`Grid` has no
/// row span). Its subviews come in pairs: a cell's fill and divider, then its content. Each content
/// is measured at the width of its columns, and the contents that start on a row share their first
/// baseline, so a line a formula makes taller does not push its cell's text below its neighbours'.
/// Row heights follow `answerTableRowHeights`; a cell's fill covers every row it spans.
@available(iOS 16.0, *)
struct AnswerTableGrid: Layout {
    let columnWidths: [CGFloat]
    let placed: [AnswerTablePlaced]
    let rowCount: Int

    private func width(_ entry: AnswerTablePlaced) -> CGFloat {
        let end = min(entry.column + entry.colSpan, columnWidths.count)
        return entry.column < end ? columnWidths[entry.column..<end].reduce(0, +) : 0
    }

    private func content(_ subviews: Subviews, _ index: Int) -> LayoutSubview? {
        2 * index + 1 < subviews.count ? subviews[2 * index + 1] : nil
    }

    /// How far each content sits below the top of its first row, to put it on the row's baseline.
    private func drops(_ subviews: Subviews) -> [CGFloat] {
        let baselines = placed.indices.map { index in
            content(subviews, index)?.dimensions(in: ProposedViewSize(width: width(placed[index]), height: nil))[VerticalAlignment.firstTextBaseline] ?? 0
        }
        var shared = [Int: CGFloat]()
        for (entry, baseline) in zip(placed, baselines) { shared[entry.row] = max(shared[entry.row] ?? 0, baseline) }
        return zip(placed, baselines).map { entry, baseline in (shared[entry.row] ?? baseline) - baseline }
    }

    private func rowHeights(_ subviews: Subviews, drops: [CGFloat]) -> [CGFloat] {
        let heights = placed.indices.map { index in
            drops[index] + (content(subviews, index)?.sizeThatFits(ProposedViewSize(width: width(placed[index]), height: nil)).height ?? 0)
        }
        return answerTableRowHeights(rowCount: rowCount, placed: placed, heights: heights)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        CGSize(width: columnWidths.reduce(0, +), height: rowHeights(subviews, drops: drops(subviews)).reduce(0, +))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let drops = drops(subviews)
        let heights = rowHeights(subviews, drops: drops)
        for (index, entry) in placed.enumerated() {
            guard let content = content(subviews, index) else { continue }
            let x = columnWidths.prefix(entry.column).reduce(0, +)
            let y = heights.prefix(entry.row).reduce(0, +)
            let height = heights[min(entry.row, heights.count)..<min(entry.row + entry.rowSpan, heights.count)].reduce(0, +)
            subviews[2 * index].place(at: CGPoint(x: bounds.minX + x, y: bounds.minY + y), anchor: .topLeading,
                                      proposal: ProposedViewSize(width: width(entry), height: height))
            content.place(at: CGPoint(x: bounds.minX + x, y: bounds.minY + y + drops[index]), anchor: .topLeading,
                          proposal: ProposedViewSize(width: width(entry), height: max(0, height - drops[index])))
        }
    }
}

@available(iOS 18.0, *)
@MainActor private struct AnswerCodeBlock: View {
    let node: StaticNode
    let context: StaticRenderContext
    @State private var copied = false
    // Code follows Dynamic Type like the rest of the answer.
    @ScaledMetric(relativeTo: .body) private var scaledCodeSize: CGFloat = 13
    @ScaledMetric(relativeTo: .caption) private var scaledLanguageSize: CGFloat = 12
    // Web keeps code at a fixed size; with a Host appearance it grows only with the text scale.
    private var codeSize: CGFloat { AppearanceText(context.appearance, scaled: scaledCodeSize, base: 13).fixed().size }
    private var languageSize: CGFloat { AppearanceText(context.appearance, scaled: scaledLanguageSize, base: 12).fixed().size }

    private var code: String { node.props["code"] as? String ?? "" }

    private var drawn: AttributedString {
        var runs = answerCodeRuns(code: code, tokens: node.props["tokens"] as? [Any])
        // The code's closing newline is not drawn as an empty last line; copying still takes all of `code`.
        if let last = runs.last, last.text.hasSuffix("\n") { runs[runs.count - 1].text = String(last.text.dropLast()) }
        return runs.reduce(into: AttributedString()) { result, part in
            var run = AttributedString(part.text)
            switch answerCodeTokenTone(part.kind) {
            case .keyword:
                run.foregroundColor = context.colors.accent
                run.font = .system(size: codeSize, weight: .medium, design: .monospaced)
            case .comment:
                run.foregroundColor = context.colors.secondaryText
                run.font = .system(size: codeSize, design: .monospaced).italic()
            case .muted:
                run.foregroundColor = context.colors.secondaryText
            case .plain:
                run.foregroundColor = context.colors.primaryText
            }
            result += run
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(node.props["language"] as? String ?? "").font(.system(size: languageSize)).foregroundStyle(context.colors.secondaryText)
                Spacer()
                // Copies `code`, the full source, without involving the Host.
                Button {
                    UIPasteboard.general.string = code
                    copied = true
                    Task { try? await Task.sleep(for: .seconds(2)); copied = false }
                } label: {
                    Group { if let icon = LucideIcon(copied ? "check" : "copy", size: 16) { icon.foregroundStyle(context.colors.secondaryText) } }
                        .frame(width: 44, height: 44)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(copied ? "Copied" : "Copy code")
            }
            .padding(.leading, 14)
            // Wide code scrolls sideways; it never wraps.
            ScrollView(.horizontal, showsIndicators: false) {
                Text(drawn)
                    .font(.system(size: codeSize, design: .monospaced))
                    .lineSpacing(codeSize * 0.5)
                    .fixedSize()
                    .textSelection(.enabled)
                    .padding(.horizontal, 14)
                    .padding(.bottom, 12)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(context.colors.mutedSurface, in: RoundedRectangle(cornerRadius: CGFloat(radiusFor(.surfaceLarge, 8, context.appearance))))
    }
}

@available(iOS 18.0, *)
@MainActor private struct AnswerMath: View {
    let node: StaticNode
    let context: StaticRenderContext
    @ScaledMetric(relativeTo: .body) private var scaledSize: CGFloat = 14
    @ScaledMetric(relativeTo: .body) private var bodySize: CGFloat = 15

    var body: some View {
        if let formula = answerFormula(tex: node.props["tex"] as? String, geometry: node.props["geometry"], glyphs: context.mathGlyphs) {
            typeset(formula)
        } else {
            source
        }
    }

    /// The outlines the server typeset: centred at the body size times `answerMathScale` in the
    /// text colour (Web: `--body`, `--ink`), scrolling sideways when wider than the line. The canvas
    /// holds every point of ink, so the scroll view clips none. VoiceOver reads the TeX.
    private func typeset(_ formula: AnswerFormula) -> some View {
        let size = AppearanceText(context.appearance, scaled: bodySize, base: 15).role(.bodyMedium).size
        return ScrollView(.horizontal, showsIndicators: false) {
            AnswerFormulaCanvas(formula: formula, em: size * answerMathScale, color: context.colors.primaryText)
                .containerRelativeFrame(.horizontal, alignment: .center) { length, _ in max(length, formula.drawn.width * size * answerMathScale) }
        }
        .padding(.vertical, size * 0.5)
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(formula.tex)
        .accessibilityAddTraits(.isImage)
    }

    /// A formula the server did not typeset, or whose outlines cannot be drawn, shows its TeX
    /// source; it is also what VoiceOver reads.
    private var source: some View {
        let tex = node.props["tex"] as? String ?? ""
        let size = AppearanceText(context.appearance, scaled: scaledSize, base: 14).fixed().size
        return ScrollView(.horizontal, showsIndicators: false) {
            Text(tex).font(.system(size: size, design: .monospaced)).foregroundStyle(context.colors.primaryText).fixedSize()
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(context.colors.mutedSurface, in: RoundedRectangle(cornerRadius: CGFloat(radiusFor(.surfaceLarge, 8, context.appearance))))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(tex)
    }
}
#endif
