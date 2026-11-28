import SwiftUI
import LittlePressSurfaceSpec

/// The blocks of a whole answer (`LPRichText_Default`, `LPList_Default`, `LPListItem_Default`,
/// `LPBlockquote_Default`), drawn from the structured spans the compiler sends, the same way
/// Compose does (`AnswerBlocks.kt`). Nothing here parses Markdown: `Text(markdown:)` and
/// `LocalizedStringKey` would interpret the text a second time, so the spans' `marks` are the only
/// formatting. The shared cases are `ui-foundation/surface/contracts/fixtures/renderer/answer-blocks.json`
/// and `answer-streaming.json`.
///
/// A block with `"streaming": true` is still being written: its text may change on the next
/// update, so it gets no heading trait and its links do not run until it is complete.
/// By canonical name (`canonical`, so `LPRichText_Default` is `lp.rich-text`).
let answerBlockComponents: [String: String] = [
    "lp.rich-text": "rich-text",
    "lp.list": "list",
    "lp.list-item": "list-item",
    "lp.blockquote": "blockquote",
]

/// Unordered markers by nesting depth (0-based); ordered items are always `N.`.
let answerUnorderedMarkers = ["•", "◦", "▪"]

func answerListMarker(ordered: Bool, number: Int, depth: Int) -> String {
    ordered ? "\(number)." : answerUnorderedMarkers[min(max(depth, 0), answerUnorderedMarkers.count - 1)]
}

/// SwiftUI links carry a URL, so a span's link points at this scheme and `OpenURLAction` hands it
/// to the span's own binding (component ID + span path) instead of opening anything.
let answerSpanLinkScheme = "lp-action"

func answerSpanLinkURL(_ path: String) -> URL? {
    var parts = URLComponents()
    parts.scheme = answerSpanLinkScheme
    parts.host = "span"
    parts.path = "/" + path
    return parts.url
}

func answerSpanPath(_ url: URL) -> String? {
    guard url.scheme == answerSpanLinkScheme, url.host == "span" else { return nil }
    return String(url.path.dropFirst())
}

func answerCiteLinkURL(_ path: String, sourceId: String) -> URL? {
    var parts = URLComponents()
    parts.scheme = answerSpanLinkScheme
    parts.host = "cite"
    parts.path = "/" + path
    parts.queryItems = [URLQueryItem(name: "id", value: sourceId)]
    return parts.url
}

func answerCiteSpanPath(_ url: URL) -> String? {
    guard url.scheme == answerSpanLinkScheme, url.host == "cite" else { return nil }
    return String(url.path.dropFirst())
}

func answerEntityLinkURL(_ path: String, entityId: String) -> URL? {
    var parts = URLComponents()
    parts.scheme = answerSpanLinkScheme
    parts.host = "entity"
    parts.path = "/" + path
    parts.queryItems = [URLQueryItem(name: "id", value: entityId)]
    return parts.url
}

func answerEntitySpanPath(_ url: URL) -> String? {
    guard url.scheme == answerSpanLinkScheme, url.host == "entity" else { return nil }
    return String(url.path.dropFirst())
}

enum AnswerCiteSourceKind: String, Equatable {
    case web
    case code
    case file
}

struct AnswerCiteSource: Identifiable, Equatable {
    let id: String
    let kind: AnswerCiteSourceKind
    let index: Int
    let title: String
    let url: String?
    let site: String?
    let faviconUrl: String?
    let excerpt: String?
    let path: String?
    let lineStart: Int?
    let lineEnd: Int?
    let preview: String?
    let previewStartLine: Int?
    let fileName: String?

    var pillLabel: String {
        switch kind {
        case .code:
            return formatCodeLocation(path: path ?? title, lineStart: lineStart ?? 1, lineEnd: lineEnd)
        case .file:
            return fileName ?? title
        case .web:
            return site ?? title
        }
    }
}

private let maxSourceLineNumber = 1_000_000
private let maxSourcePreviewLength = 4_000
private let maxSourcePreviewLines = 40

func splitCodePreviewLines(_ preview: String) -> [String] {
    var normalized = preview.replacingOccurrences(of: "\r\n", with: "\n")
        .replacingOccurrences(of: "\r", with: "\n")
    if normalized.hasSuffix("\n") {
        normalized.removeLast()
    }
    return normalized.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
}

func formatCodeLocation(path: String, lineStart: Int, lineEnd: Int?) -> String {
    if let lineEnd, lineEnd > lineStart {
        return "\(path):\(lineStart)-\(lineEnd)"
    }
    return "\(path):\(lineStart)"
}

private func positiveLineNumber(_ value: Any?) -> Int? {
    guard let num = value as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() else { return nil }
    let dbl = num.doubleValue
    guard dbl.isFinite, dbl.rounded() == dbl, dbl >= 1, dbl <= Double(maxSourceLineNumber) else { return nil }
    return Int(dbl)
}

func parseCiteSourceItem(_ item: [String: Any], fallbackIndex: Int = 1) -> AnswerCiteSource? {
    guard let sourceId = (item["id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
          !sourceId.isEmpty else { return nil }
    let kind: AnswerCiteSourceKind
    if let rawKind = item["kind"] as? String {
        guard let parsed = AnswerCiteSourceKind(rawValue: rawKind) else { return nil }
        kind = parsed
    } else if item["kind"] == nil || item["kind"] is NSNull {
        kind = .web
    } else {
        return nil
    }
    guard let title = validDisplayText(item["title"] as? String, maxLen: 200) else { return nil }
    let url = validLinkUrl(item["url"] as? String)
    let site = validDisplayText(item["site"] as? String, maxLen: 120)
    let faviconUrl = validImageUrl((item["faviconUrl"] as? String) ?? (item["favicon_url"] as? String))
    let excerpt = validDisplayText(item["excerpt"] as? String, maxLen: 500)
    let index = positiveLineNumber(item["index"]) ?? fallbackIndex

    switch kind {
    case .web:
        guard let url else { return nil }
        return AnswerCiteSource(
            id: sourceId, kind: kind, index: index, title: title, url: url,
            site: site ?? title, faviconUrl: faviconUrl, excerpt: excerpt,
            path: nil, lineStart: nil, lineEnd: nil, preview: nil, previewStartLine: nil, fileName: nil
        )
    case .code:
        guard let path = validDisplayText(item["path"] as? String, maxLen: 400),
              let lineStart = positiveLineNumber(item["lineStart"] ?? item["line_start"]) else { return nil }
        let rawLineEnd = item["lineEnd"] ?? item["line_end"]
        var lineEnd: Int?
        if let rawLineEnd, !(rawLineEnd is NSNull) {
            guard let parsedEnd = positiveLineNumber(rawLineEnd), parsedEnd >= lineStart else { return nil }
            lineEnd = parsedEnd
        }
        var preview: String?
        var previewStartLine: Int?
        if let rawPreview = item["preview"], !(rawPreview is NSNull) {
            if let validPreview = validDisplayText(rawPreview as? String, maxLen: maxSourcePreviewLength),
               let validStart = positiveLineNumber(item["previewStartLine"] ?? item["preview_start_line"]),
               splitCodePreviewLines(validPreview).count <= maxSourcePreviewLines {
                preview = validPreview
                previewStartLine = validStart
            }
        }
        return AnswerCiteSource(
            id: sourceId, kind: kind, index: index, title: title, url: url,
            site: site, faviconUrl: faviconUrl, excerpt: excerpt,
            path: path, lineStart: lineStart, lineEnd: lineEnd,
            preview: preview, previewStartLine: previewStartLine, fileName: nil
        )
    case .file:
        guard let fileName = validDisplayText((item["fileName"] as? String) ?? (item["file_name"] as? String), maxLen: 200) else { return nil }
        let path = validDisplayText(item["path"] as? String, maxLen: 400)
        return AnswerCiteSource(
            id: sourceId, kind: kind, index: index, title: title, url: url,
            site: site, faviconUrl: faviconUrl, excerpt: excerpt,
            path: path, lineStart: nil, lineEnd: nil, preview: nil, previewStartLine: nil, fileName: fileName
        )
    }
}

struct AnswerEntityField: Equatable {
    let label: String
    let value: String
}

struct AnswerEntityInfo: Identifiable, Equatable {
    let id: String
    let name: String
    let category: String
    let imageUrl: String?
    let subtitle: String?
    let fields: [AnswerEntityField]
    let url: String?
}

func safeHttpsImageURL(_ raw: String?) -> String? {
    validHttpsUrl(raw)
}

func answerMonogramInitial(_ label: String) -> String {
    let trimmed = label.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let first = trimmed.first else { return "•" }
    return String(first).uppercased()
}

func resolveCiteSource(_ span: [String: Any]) -> AnswerCiteSource? {
    guard let cite = span["cite"] as? [String: Any],
          let sourceId = cite["sourceId"] as? String,
          let sources = cite["sources"] as? [Any] else { return nil }
    let fallbackIndex = positiveLineNumber(cite["index"]) ?? 1
    for element in sources {
        guard let item = element as? [String: Any],
              item["id"] as? String == sourceId else { continue }
        return parseCiteSourceItem(item, fallbackIndex: fallbackIndex)
    }
    return nil
}

func resolveEntityInfo(_ span: [String: Any]) -> AnswerEntityInfo? {
    guard let entityRef = span["entity"] as? [String: Any],
          let entityId = entityRef["entityId"] as? String,
          let entities = entityRef["entities"] as? [String: Any],
          let item = entities[entityId] as? [String: Any],
          let name = (item["name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty,
          let category = (item["category"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !category.isEmpty else { return nil }
    let fields: [AnswerEntityField] = (item["fields"] as? [Any] ?? []).compactMap { entry in
        guard let obj = entry as? [String: Any],
              let label = obj["label"] as? String,
              let value = obj["value"] as? String else { return nil }
        return AnswerEntityField(label: label, value: value)
    }
    let rawSubtitle = (item["subtitle"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
    return AnswerEntityInfo(
        id: entityId,
        name: name,
        category: category,
        imageUrl: validImageUrl((item["imageUrl"] as? String) ?? (item["image_url"] as? String)),
        subtitle: rawSubtitle?.isEmpty == false ? rawSubtitle : nil,
        fields: fields,
        url: validLinkUrl(item["url"] as? String)
    )
}

func entityDetailPayload(_ entity: AnswerEntityInfo) -> [String: Any] {
    var payload: [String: Any] = [
        "entityId": entity.id,
        "name": entity.name,
        "category": entity.category,
    ]
    if let subtitle = entity.subtitle { payload["subtitle"] = subtitle }
    if let url = entity.url { payload["url"] = url }
    if let imageUrl = entity.imageUrl { payload["imageUrl"] = imageUrl }
    if !entity.fields.isEmpty {
        payload["fields"] = entity.fields.map { ["label": $0.label, "value": $0.value] }
    }
    return payload
}

enum AnswerInlineActionKind: Equatable {
    case link
    case cite(AnswerCiteSource)
    case entity(AnswerEntityInfo)
}

struct AnswerRunnableInlineAction: Identifiable, Equatable {
    var id: String { path }
    let path: String
    let label: String
    let kind: AnswerInlineActionKind
}

func answerRunnableInlineActions(
    _ content: [Any]?,
    pathPrefix: String = "content",
    interactive: Bool,
    links: [(path: String, text: String)]
) -> [AnswerRunnableInlineAction] {
    guard interactive else { return [] }
    // Grouped links already include spoken TeX and occupy the path of their first span.
    let linkLabels = Dictionary(uniqueKeysWithValues: links.map { ($0.path, $0.text) })
    return (content ?? []).enumerated().compactMap { index, element in
        guard let span = element as? [String: Any] else { return nil }
        let path = "\(pathPrefix)/\(index)"
        if let cite = resolveCiteSource(span) {
            return AnswerRunnableInlineAction(path: path, label: "\(cite.pillLabel): \(cite.title)", kind: .cite(cite))
        }
        if let entity = resolveEntityInfo(span) {
            return AnswerRunnableInlineAction(path: path, label: entity.name, kind: .entity(entity))
        }
        if let label = linkLabels[path] {
            return AnswerRunnableInlineAction(path: path, label: label, kind: .link)
        }
        return nil
    }
}

/// The URL a link may open by itself: http(s) with a host, `mailto:`, or `tel:`; never `javascript:` or app schemes.
func answerLinkURL(_ payload: [String: Any]) -> URL? {
    guard let raw = payload["url"] as? String,
          let safe = validLinkUrl(raw),
          isDefaultOpenableLinkUrl(safe),
          let url = URL(string: safe) else { return nil }
    return url
}

/// The links of some spans that can run now, by span path, with their text: one VoiceOver action
/// each, so every link in a paragraph can be activated on its own.
func answerRunnableLinks(
    _ content: [Any]?,
    pathPrefix: String = "content",
    formulas: [Int: AnswerFormula] = [:],
    runs: (String) -> Bool
) -> [(path: String, text: String)] {
    // Neighbouring spans of one link (`[Formula $x^2$](url)` is a text span and a formula span with the
    // same action) are one link, named by their text with each drawn formula's TeX.
    var links: [(path: String, text: String)] = []
    var last: (index: Int, action: NSDictionary)?
    for (index, element) in (content ?? []).enumerated() {
        guard let span = element as? [String: Any], let action = span["action"] as? [String: Any], let text = span["text"] as? String,
              runs("\(pathPrefix)/\(index)") else { last = nil; continue }
        let name = formulas[index]?.tex ?? text
        let dictionary = action as NSDictionary
        if let previous = last, previous.index == index - 1, previous.action.isEqual(to: action), let open = links.popLast() {
            links.append((open.path, open.text + name))
        } else {
            links.append(("\(pathPrefix)/\(index)", name))
        }
        last = (index, dictionary)
    }
    return links.map { ($0.path, $0.text.trimmingCharacters(in: .whitespacesAndNewlines)) }
}

extension StaticNode {
    var answerStreaming: Bool { props["streaming"] as? Bool == true }
}

/// The spans as one attributed string. `runs` says which span paths can run now (a link is drawn
/// as a link either way; only a runnable one gets a URL).
func answerAttributedString(
    _ content: [Any]?,
    size: CGFloat,
    weight: Font.Weight,
    codeBackground: Color,
    linkColor: Color,
    pathPrefix: String = "content",
    interactiveInline: Bool = false,
    runs: (String) -> Bool = { _ in false }
) -> AttributedString {
    var result = AttributedString()
    for (index, element) in (content ?? []).enumerated() {
        if let run = answerSpanRun(element, path: "\(pathPrefix)/\(index)", size: size, weight: weight,
                                   codeBackground: codeBackground, linkColor: linkColor,
                                   interactiveInline: interactiveInline, runs: runs) { result += run }
    }
    return result
}

/// Whether the span at `index` is (part of) a link: its formula is drawn in the link colour.
func answerFormulaIsLink(_ content: [Any]?, _ index: Int) -> Bool {
    guard let content, content.indices.contains(index) else { return false }
    return (content[index] as? [String: Any])?["action"] is [String: Any]
}

/// What VoiceOver reads for spans holding drawn formulas: the text, with each formula's TeX where
/// it is drawn. An image's label inside `Text` is not read; VoiceOver would hear an object
/// replacement character instead.
func answerSpokenText(_ content: [Any]?, formulas: [Int: AnswerFormula]) -> String {
    (content ?? []).enumerated().map { index, element in
        if let formula = formulas[index] { return formula.tex }
        guard let span = element as? [String: Any] else { return "" }
        if let cite = resolveCiteSource(span) { return cite.pillLabel }
        if let entity = resolveEntityInfo(span) { return entity.name }
        return span["text"] as? String ?? ""
    }.joined()
}

/// The spans `0..<count` in runs: each span in `wide` alone, the spans between them together.
func answerSegments(count: Int, wide: Set<Int>) -> [Range<Int>] {
    var segments: [Range<Int>] = []
    var start = 0
    for index in 0..<count where wide.contains(index) {
        if start < index { segments.append(start..<index) }
        segments.append(index..<index + 1)
        start = index + 1
    }
    if start < count { segments.append(start..<count) }
    return segments
}

/// One span as attributed text with its marks; nil when it is not a span.
private func answerSpanRun(
    _ element: Any,
    path: String,
    size: CGFloat,
    weight: Font.Weight,
    codeBackground: Color,
    linkColor: Color,
    interactiveInline: Bool = false,
    runs: (String) -> Bool
) -> AttributedString? {
    guard let span = element as? [String: Any] else { return nil }
    if let cite = resolveCiteSource(span) {
        var run = AttributedString("\u{00A0}\(cite.pillLabel)\u{00A0}")
        run.font = cite.kind == .code
            ? .system(size: max(size - 2.5, 11.5), weight: .medium, design: .monospaced)
            : .system(size: max(size - 2, 12), weight: .medium)
        run.foregroundColor = linkColor
        run.backgroundColor = codeBackground
        if interactiveInline, let url = answerCiteLinkURL(path, sourceId: cite.id) {
            run.link = url
        }
        return run
    }
    if let entity = resolveEntityInfo(span) {
        var run = AttributedString(entity.name)
        run.font = .system(size: size, weight: .medium)
        run.foregroundColor = linkColor
        run.backgroundColor = codeBackground
        run.underlineStyle = .single
        if interactiveInline, let url = answerEntityLinkURL(path, entityId: entity.id) {
            run.link = url
        }
        return run
    }
    guard let text = span["text"] as? String else { return nil }
    let marks = Set((span["marks"] as? [Any] ?? []).compactMap { $0 as? String })
    var run = AttributedString(text)
    var font: Font = marks.contains("code")
        ? .system(size: size, weight: marks.contains("bold") ? .semibold : weight, design: .monospaced)
        : .system(size: size, weight: marks.contains("bold") ? .semibold : weight)
    if marks.contains("italic") { font = font.italic() }
    run.font = font
    if marks.contains("underline") { run.underlineStyle = .single }
    if marks.contains("strikethrough") { run.strikethroughStyle = .single }
    // Inline code: a background only, no padding (Web and Compose draw the same).
    if marks.contains("code") { run.backgroundColor = codeBackground }
    if let actionObj = span["action"] as? [String: Any] {
        let funcCall = actionObj["functionCall"] as? [String: Any]
        let isOpenUrl = (funcCall?["call"] as? String) == "openUrl"
        let openUrl = (funcCall?["args"] as? [String: Any])?["url"] as? String
        if !isOpenUrl || validLinkUrl(openUrl) != nil {
            run.foregroundColor = linkColor
            run.underlineStyle = .single
            if runs(path), let url = answerSpanLinkURL(path) { run.link = url }
        }
    }
    return run
}

/// The spans as one `Text` whose formulas (`answerInlineFormulas`, by span index) each take an
/// empty image (`AnswerFormulaSlot`) at `size` times `answerMathScale`, marked with
/// `AnswerFormulaAttribute`; `AnswerFormulaInk` draws their ink. The other spans are what
/// `answerAttributedString` makes of them.
@available(iOS 18.0, macOS 15.0, *)
func answerText(
    _ content: [Any]?,
    formulas: [Int: AnswerFormula],
    size: CGFloat,
    weight: Font.Weight,
    leading: CGFloat,
    codeBackground: Color,
    linkColor: Color,
    pathPrefix: String = "content",
    range: Range<Int>? = nil,
    interactiveInline: Bool = false,
    runs: (String) -> Bool = { _ in false }
) -> Text {
    var text = Text(verbatim: "")
    var pending = AttributedString()
    func flush() {
        guard !pending.characters.isEmpty else { return }
        text = Text("\(text)\(Text(pending))")
        pending = AttributedString()
    }
    for (index, element) in (content ?? []).enumerated() where range?.contains(index) ?? true {
        if let formula = formulas[index] {
            flush()
            let slot = AnswerFormulaSlot(formula, em: size * answerMathScale, leading: leading, underlined: answerFormulaIsLink(content, index))
            let image = Image(size: slot.size, label: Text(formula.tex)) { _ in }
            text = Text("\(text)\(Text(image).baselineOffset(slot.baselineOffset).customAttribute(AnswerFormulaAttribute(index: index)))")
        } else if let run = answerSpanRun(element, path: "\(pathPrefix)/\(index)", size: size, weight: weight,
                                          codeBackground: codeBackground, linkColor: linkColor,
                                          interactiveInline: interactiveInline, runs: runs) {
            pending += run
        }
    }
    flush()
    return text
}

/// Which surface a bundle belongs to. Normally each bundle is its own surface, so a draft input
/// never leaks into the next Widget. While a whole answer streams, the Host sends a longer bundle
/// every few dozen milliseconds: a bundle with the same `surfaceId` as one whose
/// `/runtimeState/answerState` was still `"streaming"` replaces that surface in place instead,
/// keeping its action session and every component's state, so an entrance plays only when a
/// component ID first appears. That state covers the whole answer, including the moments when no
/// block is streaming (an empty root, between blocks, tokens still to come); a block's own
/// `streaming` only decides whether its links run. After `"done"`, or for another surface, the next
/// bundle is a new surface again. Compose (`LittlePressWidgetSurface.kt`) applies the same rule.
struct WidgetIdentity: Equatable {
    var key: String
    var surfaceId: String
    var streaming: Bool
}

func widgetSurfaceIdentity(previous: WidgetIdentity?, bundleJson: String, next: WidgetSurfaceState?) -> WidgetIdentity {
    guard let next else { return WidgetIdentity(key: bundleJson, surfaceId: "", streaming: false) }
    let streaming = next.answerState == "streaming"
    if let previous, previous.streaming, previous.surfaceId == next.surfaceId {
        return WidgetIdentity(key: previous.key, surfaceId: previous.surfaceId, streaming: streaming)
    }
    return WidgetIdentity(key: bundleJson, surfaceId: next.surfaceId, streaming: streaming)
}

#if canImport(UIKit)
@available(iOS 18.0, *)
@MainActor struct AnswerBlockView: View {
    let kind: String
    let node: StaticNode
    let context: StaticRenderContext

    var body: some View {
        switch kind {
        case "rich-text": AnswerRichText(node: node, context: context)
        case "list": AnswerList(node: node, context: context)
        case "list-item": AnswerListItem(node: node, context: context, marker: nil, markerWidth: 18)
        case "blockquote": AnswerBlockquote(node: node, context: context)
        default: EmptyView()
        }
    }
}

/// Set by a horizontal stack that pushes its children apart, to an end or to the centre: a text
/// block there keeps its own width instead of filling the row, as on Web, so the row can place it.
private struct AnswerHugsWidthKey: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
    var answerHugsWidth: Bool {
        get { self[AnswerHugsWidthKey.self] }
        set { self[AnswerHugsWidthKey.self] = newValue }
    }
}

private struct AnswerListDepthKey: EnvironmentKey { static let defaultValue = -1 }
private extension EnvironmentValues {
    var answerListDepth: Int {
        get { self[AnswerListDepthKey.self] }
        set { self[AnswerListDepthKey.self] = newValue }
    }
}

/// Spans holding drawn inline formulas: one `Text` (`answerText`) whose formulas `AnswerFormulaInk`
/// draws, or, when some formulas in `wide` are wider than the line, the text in runs with each of
/// those on a line of its own that scrolls sideways (an image in text cannot scroll), as Web keeps a
/// formula inside its line. A formula that is (part of) a link that `runs` opens it on a tap.
@available(iOS 18.0, *)
struct AnswerFormulaSpans: View {
    let content: [Any]?
    let formulas: [Int: AnswerFormula]
    let wide: Set<Int>
    let pathPrefix: String
    let size: CGFloat
    let weight: Font.Weight
    let leading: CGFloat
    let color: Color
    let linkColor: Color
    let codeBackground: Color
    let alignment: HorizontalAlignment
    let textAlignment: TextAlignment
    var interactiveInline: Bool = false
    let runs: (String) -> Bool
    let open: (String) -> Void

    var body: some View {
        let em = size * answerMathScale
        let ink = AnswerFormulaInk(formulas: formulas, em: em, leading: leading,
                                   color: { answerFormulaIsLink(content, $0) ? linkColor : color },
                                   tap: { index in runs("\(pathPrefix)/\(index)") ? { open("\(pathPrefix)/\(index)") } : nil },
                                   underlined: { answerFormulaIsLink(content, $0) })
        if wide.isEmpty {
            text(nil).modifier(ink)
        } else {
            VStack(alignment: alignment, spacing: leading) {
                ForEach(answerSegments(count: content?.count ?? 0, wide: wide), id: \.lowerBound) { segment in
                    if segment.count == 1, let formula = formulas[segment.lowerBound], wide.contains(segment.lowerBound) {
                        let underlined = answerFormulaIsLink(content, segment.lowerBound)
                        // A scroll view has no text baseline of its own: give it the formula's, so a
                        // table row lines its other cells up with the formula, not with its bottom.
                        let baseline = (formula.height - formula.drawn(underlined: underlined).minY) * em
                        ScrollView(.horizontal, showsIndicators: false) {
                            AnswerFormulaCanvas(formula: formula, em: em, color: ink.inks[segment.lowerBound]?.color ?? color, underlined: underlined)
                        }
                        .alignmentGuide(.firstTextBaseline) { _ in baseline }
                        .alignmentGuide(.lastTextBaseline) { _ in baseline }
                        .onTapGesture { ink.inks[segment.lowerBound]?.tap?() }
                    } else {
                        text(segment).modifier(ink)
                    }
                }
            }
        }
    }

    private func text(_ range: Range<Int>?) -> some View {
        answerText(content, formulas: formulas, size: size, weight: weight, leading: leading, codeBackground: codeBackground,
                   linkColor: linkColor, pathPrefix: pathPrefix, range: range, interactiveInline: interactiveInline, runs: runs)
            .foregroundStyle(color)
            .lineSpacing(leading)
            .multilineTextAlignment(textAlignment)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// Reads text holding inline formulas as one element: its text with each formula's TeX.
@available(iOS 18.0, *)
struct AnswerSpokenFormulas: ViewModifier {
    let label: String?

    func body(content: Content) -> some View {
        if let label { content.accessibilityElement(children: .ignore).accessibilityLabel(Text(verbatim: label)) } else { content }
    }
}

/// Gives each runnable link, cite pill, and entity pill its own VoiceOver action, named by its label.
@available(iOS 18.0, *)
struct AnswerLinkActions: ViewModifier {
    let links: [(path: String, text: String)]
    let inlineActions: [AnswerRunnableInlineAction]
    let node: StaticNode
    let context: StaticRenderContext
    let onCite: ((String, AnswerCiteSource) -> Void)?
    let onEntity: ((String, AnswerEntityInfo) -> Void)?
    @Environment(\.openURL) private var openURL

    init(
        links: [(path: String, text: String)],
        node: StaticNode,
        context: StaticRenderContext,
        inlineActions: [AnswerRunnableInlineAction] = [],
        onCite: ((String, AnswerCiteSource) -> Void)? = nil,
        onEntity: ((String, AnswerEntityInfo) -> Void)? = nil
    ) {
        self.links = links
        self.inlineActions = inlineActions
        self.node = node
        self.context = context
        self.onCite = onCite
        self.onEntity = onEntity
    }

    func body(content: Content) -> some View {
        let actions: [AnswerRunnableInlineAction] = inlineActions.isEmpty
            ? links.map { AnswerRunnableInlineAction(path: $0.path, label: $0.text, kind: .link) }
            : inlineActions
        // SwiftUI lists actions declared this way last-first; reversing them keeps VoiceOver in reading order.
        content.accessibilityActions {
            ForEach(actions.reversed()) { action in
                Button(action.label) {
                    switch action.kind {
                    case .link:
                        context.activateLink(node, actionKey: action.path)
                    case .cite(let source):
                        onCite?(action.path, source)
                    case .entity(let entity):
                        onEntity?(action.path, entity)
                    }
                }
            }
        }
    }
}

@available(iOS 18.0, *)
@MainActor
struct AnswerCiteSourceIconView: View {
    let source: AnswerCiteSource
    let size: CGFloat
    let context: StaticRenderContext

    var body: some View {
        switch source.kind {
        case .code:
            Group {
                if let icon = LucideIcon("file-code", size: size) {
                    icon.foregroundStyle(context.colors.secondaryText)
                } else {
                    Text("</>").font(.system(size: max(size * 0.52, 8), weight: .semibold, design: .monospaced))
                        .foregroundStyle(context.colors.secondaryText)
                }
            }
            .frame(width: size, height: size)
            .accessibilityHidden(true)
        case .file:
            Group {
                if let icon = LucideIcon("file-text", size: size) {
                    icon.foregroundStyle(context.colors.secondaryText)
                } else {
                    Text("F").font(.system(size: max(size * 0.56, 8), weight: .semibold))
                        .foregroundStyle(context.colors.secondaryText)
                }
            }
            .frame(width: size, height: size)
            .accessibilityHidden(true)
        case .web:
            AnswerBadgeImageView(
                url: source.faviconUrl,
                fallbackLabel: source.site ?? source.title,
                size: size,
                context: context
            )
        }
    }
}

@available(iOS 18.0, *)
@MainActor
func makeInlineCiteKindIcon(
    kind: AnswerCiteSourceKind,
    size: CGFloat,
    scale: CGFloat,
    colors: StaticPreviewColors
) -> UIImage? {
    let iconName = kind == .code ? "file-code" : "file-text"
    guard let icon = LucideIcon(iconName, size: size) else { return nil }
    let renderer = ImageRenderer(content: icon.foregroundStyle(colors.secondaryText).frame(width: size, height: size))
    renderer.scale = max(scale, 1)
    return renderer.uiImage
}

@available(iOS 18.0, *)
@MainActor
struct AnswerBadgeImageView: View {
    let url: String?
    let fallbackLabel: String
    let size: CGFloat
    let cornerRadius: CGFloat?
    let context: StaticRenderContext
    @Environment(\.displayScale) private var displayScale
    @State private var loaded: UIImage?
    @State private var loadedKey: String?

    init(
        url: String?,
        fallbackLabel: String,
        size: CGFloat,
        context: StaticRenderContext,
        cornerRadius: CGFloat? = nil
    ) {
        self.url = url
        self.fallbackLabel = fallbackLabel
        self.size = size
        self.context = context
        self.cornerRadius = cornerRadius
    }

    var body: some View {
        let trimmed = url?.trimmingCharacters(in: .whitespacesAndNewlines)
        let safeUrl = validImageUrl(trimmed)
        let supplied = trimmed.flatMap { isExecutableUrl($0) ? nil : context.images[$0] }
        let loader = context.answerStreaming ? nil : context.imageLoader
        let requestKey = "\(safeUrl ?? "")|\(size)|\(displayScale)|\(supplied != nil)|\(loader.map { String(describing: ObjectIdentifier($0)) } ?? "")"
        let bitmap = supplied ?? (loadedKey == requestKey ? loaded : nil)
        let radius = cornerRadius ?? (size / 2)
        Group {
            if let bitmap {
                Image(uiImage: bitmap)
                    .resizable()
                    .aspectRatio(contentMode: .fill)
            } else {
                Text(answerMonogramInitial(fallbackLabel))
                    .font(.system(size: min(max(size * 0.54, 8), 16), weight: .semibold))
                    .foregroundStyle(context.colors.secondaryText)
            }
        }
        .frame(width: size, height: size)
        .background(context.colors.mutedSurface)
        .clipShape(RoundedRectangle(cornerRadius: radius))
        .overlay {
            RoundedRectangle(cornerRadius: radius)
                .strokeBorder(context.colors.border, lineWidth: 0.75)
        }
        .accessibilityHidden(true)
        .task(id: requestKey) {
            guard supplied == nil, let safeUrl, let target = URL(string: safeUrl), let loader else { return }
            let px = CGSize(width: ceil(size * displayScale), height: ceil(size * displayScale))
            guard px.width > 0, px.height > 0 else { return }
            let image = await loader.loadImage(url: target, pixelSize: px)
            guard !Task.isCancelled else { return }
            loaded = image
            loadedKey = requestKey
        }
    }
}

@available(iOS 18.0, *)
@MainActor
func makeInlineCiteBadge(
    image: UIImage?,
    fallbackLabel: String,
    size: CGFloat,
    scale: CGFloat,
    colors: StaticPreviewColors
) -> UIImage {
    let format = UIGraphicsImageRendererFormat()
    format.scale = max(scale, 1)
    let renderer = UIGraphicsImageRenderer(size: CGSize(width: size, height: size), format: format)
    return renderer.image { ctx in
        let rect = CGRect(x: 0, y: 0, width: size, height: size)
        let path = UIBezierPath(ovalIn: rect)
        UIColor(colors.mutedSurface).setFill()
        path.fill()
        ctx.cgContext.saveGState()
        path.addClip()
        if let image {
            image.draw(in: rect)
        } else {
            let initial = answerMonogramInitial(fallbackLabel) as NSString
            let attrs: [NSAttributedString.Key: Any] = [
                .font: UIFont.systemFont(ofSize: max(size * 0.58, 8), weight: .semibold),
                .foregroundColor: UIColor(colors.secondaryText),
            ]
            let textSize = initial.size(withAttributes: attrs)
            let origin = CGPoint(x: (size - textSize.width) / 2, y: (size - textSize.height) / 2)
            initial.draw(at: origin, withAttributes: attrs)
        }
        ctx.cgContext.restoreGState()
        UIColor(colors.border).setStroke()
        path.lineWidth = 0.75
        path.stroke()
    }
}

enum ActiveInlinePopover: Identifiable, Equatable {
    case cite(path: String, source: AnswerCiteSource)
    case entity(path: String, entity: AnswerEntityInfo)

    var id: String {
        switch self {
        case .cite(let path, let source): return "cite:\(path)#\(source.id)"
        case .entity(let path, let entity): return "entity:\(path)#\(entity.id)"
        }
    }
}

@available(iOS 18.0, *)
@MainActor
struct AnswerInlinePopoverView: View {
    let selection: ActiveInlinePopover
    let node: StaticNode
    let context: StaticRenderContext
    let onDismiss: () -> Void

    private var isChinese: Bool {
        staticIsChineseLanguage(staticSurfaceLanguage(context.rendererHints))
    }

    var body: some View {
        let popoverContent = Group {
            switch selection {
            case .cite(let path, let source):
                let hostAcceptsSource = source.url == nil && context.hostAcceptsOpenSource(node, sourceId: source.id)
                let previewLines = (source.kind == .code && source.preview != nil && source.previewStartLine != nil)
                    ? splitCodePreviewLines(source.preview!)
                    : nil
                let highlightStart = source.lineStart ?? 1
                let highlightEnd = max(highlightStart, source.lineEnd ?? highlightStart)
                VStack(alignment: .leading, spacing: 8) {
                    HStack(alignment: .center, spacing: 8) {
                        AnswerCiteSourceIconView(source: source, size: 16, context: context)
                        Text(source.pillLabel)
                            .font(
                                source.kind == .code
                                    ? .system(size: 12, weight: .medium, design: .monospaced)
                                    : .system(size: 12, weight: .medium)
                            )
                            .foregroundStyle(context.colors.secondaryText)
                            .lineLimit(1)
                        Spacer(minLength: 8)
                        Button {
                            onDismiss()
                        } label: {
                            Group {
                                if let close = LucideIcon("x", size: 14) {
                                    close.foregroundStyle(context.colors.secondaryText)
                                } else {
                                    Text("×").foregroundStyle(context.colors.secondaryText)
                                }
                            }
                            .frame(minWidth: 28, minHeight: 28)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(isChinese ? "关闭" : "Close")
                    }
                    Text(source.title)
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(context.colors.primaryText)
                        .fixedSize(horizontal: false, vertical: true)
                    if source.kind == .file, let filePath = source.path, filePath != source.fileName {
                        Text(filePath)
                            .font(.system(size: 12, design: .monospaced))
                            .foregroundStyle(context.colors.secondaryText)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if let excerpt = source.excerpt {
                        Text(excerpt)
                            .font(.system(size: 13))
                            .foregroundStyle(context.colors.secondaryText)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if let previewLines, let startLine = source.previewStartLine {
                        let digits = max(2, String(startLine + previewLines.count - 1).count)
                        ScrollView(.horizontal, showsIndicators: false) {
                            VStack(alignment: .leading, spacing: 0) {
                                ForEach(Array(previewLines.enumerated()), id: \.offset) { idx, line in
                                    let lineNo = startLine + idx
                                    let highlighted = lineNo >= highlightStart && lineNo <= highlightEnd
                                    let paddedNo = String(repeating: " ", count: max(0, digits - String(lineNo).count)) + String(lineNo)
                                    HStack(spacing: 0) {
                                        Rectangle()
                                            .fill(highlighted ? context.colors.accent : Color.clear)
                                            .frame(width: 2)
                                        Text(paddedNo)
                                            .font(.system(size: 11, design: .monospaced))
                                            .foregroundStyle(context.colors.secondaryText)
                                            .padding(.leading, 6)
                                            .padding(.trailing, 10)
                                        Text(line.isEmpty ? " " : line)
                                            .font(.system(size: 11, design: .monospaced))
                                            .foregroundStyle(context.colors.primaryText)
                                            .fixedSize()
                                        Spacer(minLength: 0)
                                    }
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .padding(.vertical, 1.5)
                                    .padding(.trailing, 10)
                                    .background(highlighted ? context.colors.accent.opacity(0.12) : Color.clear)
                                    .accessibilityElement(children: .combine)
                                }
                            }
                            .frame(minWidth: 240, alignment: .leading)
                            .padding(.vertical, 6)
                        }
                        .fixedSize(horizontal: false, vertical: true)
                        .background(context.colors.mutedSurface)
                        .clipShape(RoundedRectangle(cornerRadius: 8))
                        .overlay {
                            RoundedRectangle(cornerRadius: 8)
                                .strokeBorder(context.colors.border, lineWidth: 1)
                        }
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(
                            previewLines.enumerated().map { "\(startLine + $0.offset) \($0.element)" }.joined(separator: "\n")
                        )
                    }
                    if let url = source.url {
                        HStack {
                            Spacer()
                            Button(isChinese ? "打开" : "Open") {
                                _ = context.openUrlDirect(node, actionKey: "\(path)/open", urlString: url)
                            }
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(context.colors.accent)
                            .buttonStyle(.plain)
                        }
                    } else if hostAcceptsSource {
                        HStack {
                            Spacer()
                            Button(isChinese ? "打开" : "Open") {
                                _ = context.dispatchOpenSourceIfHandled(node, actionKey: "\(path)/open", sourceId: source.id)
                            }
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(context.colors.accent)
                            .buttonStyle(.plain)
                        }
                    }
                }
            case .entity(let path, let entity):
                VStack(alignment: .leading, spacing: 8) {
                    HStack(alignment: .center, spacing: 8) {
                        Text(entity.category)
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(context.colors.secondaryText)
                            .lineLimit(1)
                        Spacer(minLength: 8)
                        Button {
                            onDismiss()
                        } label: {
                            Group {
                                if let close = LucideIcon("x", size: 14) {
                                    close.foregroundStyle(context.colors.secondaryText)
                                } else {
                                    Text("×").foregroundStyle(context.colors.secondaryText)
                                }
                            }
                            .frame(minWidth: 28, minHeight: 28)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(isChinese ? "关闭" : "Close")
                    }
                    HStack(alignment: .center, spacing: 10) {
                        AnswerBadgeImageView(
                            url: entity.imageUrl,
                            fallbackLabel: entity.name,
                            size: 36,
                            context: context,
                            cornerRadius: 8
                        )
                        VStack(alignment: .leading, spacing: 2) {
                            Text(entity.name)
                                .font(.system(size: 14, weight: .semibold))
                                .foregroundStyle(context.colors.primaryText)
                                .fixedSize(horizontal: false, vertical: true)
                            if let subtitle = entity.subtitle {
                                Text(subtitle)
                                    .font(.system(size: 12))
                                    .foregroundStyle(context.colors.secondaryText)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                    if !entity.fields.isEmpty {
                        VStack(alignment: .leading, spacing: 4) {
                            ForEach(Array(entity.fields.enumerated()), id: \.offset) { _, field in
                                HStack(alignment: .firstTextBaseline, spacing: 8) {
                                    Text(field.label)
                                        .font(.system(size: 12))
                                        .foregroundStyle(context.colors.secondaryText)
                                    Spacer(minLength: 8)
                                    Text(field.value)
                                        .font(.system(size: 12, weight: .medium))
                                        .foregroundStyle(context.colors.primaryText)
                                        .multilineTextAlignment(.trailing)
                                }
                            }
                        }
                    }
                    if let url = entity.url {
                        HStack {
                            Spacer()
                            Button(isChinese ? "打开" : "Open") {
                                _ = context.openUrlDirect(node, actionKey: "\(path)/open", urlString: url)
                            }
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(context.colors.accent)
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
        }
        .padding(12)
        .frame(minWidth: 220, maxWidth: 320, alignment: .leading)
        ViewThatFits(in: .vertical) {
            popoverContent.fixedSize(horizontal: false, vertical: true)
            ScrollView(.vertical) { popoverContent }
                .frame(maxHeight: 320)
        }
        .background(context.colors.surface)
        .presentationCompactAdaptation(.popover)
    }
}

@available(iOS 18.0, *)
@MainActor private struct AnswerRichText: View {
    let node: StaticNode
    let context: StaticRenderContext
    @Environment(\.displayScale) private var displayScale
    @ScaledMetric(relativeTo: .body) private var bodySize: CGFloat = 15
    @ScaledMetric(relativeTo: .title) private var displaySize: CGFloat = 24
    @ScaledMetric(relativeTo: .title2) private var titleSize: CGFloat = 21
    @ScaledMetric(relativeTo: .headline) private var headingSize: CGFloat = 18
    @ScaledMetric(relativeTo: .caption) private var captionSize: CGFloat = 13
    /// The paragraph's width: a formula wider than this gets a line of its own.
    @State private var lineWidth: CGFloat = .infinity
    @State private var activePopover: ActiveInlinePopover?
    @State private var loadedFavicons: [String: UIImage] = [:]

    private var role: String? { node.props["role"] as? String }
    private var heading: Bool { ["display", "title", "headline", "heading"].contains(role ?? "") }
    /// Display, title and caption are fixed in chat widgets on Web; heading and body follow the theme.
    private var style: AppearanceText.Style {
        let appearance = context.appearance
        switch role {
        case "display": return AppearanceText(appearance, scaled: displaySize, base: 24).fixed(weight: 500)
        case "title", "headline": return AppearanceText(appearance, scaled: titleSize, base: 21).fixed(weight: 500)
        case "heading": return AppearanceText(appearance, scaled: headingSize, base: 18).role(.titleSmall, weight: 500)
        case "caption": return AppearanceText(appearance, scaled: captionSize, base: 13).fixed(weight: 500)
        default: return AppearanceText(appearance, scaled: bodySize, base: 15).role(.bodyMedium)
        }
    }

    private var textColor: Color {
        switch node.props["tone"] as? String {
        case "muted": return context.colors.secondaryText
        case "accent": return context.colors.accent
        case let tone? where ["info", "positive", "warning", "danger"].contains(tone):
            return context.colors.tone(tone)
        default:
            return heading ? context.colors.primaryText : context.colors.secondaryText
        }
    }

    @Environment(\.answerHugsWidth) private var hugsWidth

    private var textAlignment: TextAlignment {
        switch node.props["align"] as? String {
        case "center": return .center
        case "end": return .trailing
        default: return .leading
        }
    }

    private var frameAlignment: Alignment {
        switch node.props["align"] as? String {
        case "center": return .center
        case "end": return .trailing
        default: return .leading
        }
    }

    private var isChinese: Bool {
        staticIsChineseLanguage(staticSurfaceLanguage(context.rendererHints))
    }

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

    private func buildRichTextView(
        content: [Any]?,
        style: AppearanceText.Style,
        canInteract: Bool,
        runsLink: (String) -> Bool
    ) -> Text {
        let spans = content ?? []
        let hasCite = spans.contains { element in
            guard let span = element as? [String: Any] else { return false }
            return resolveCiteSource(span) != nil
        }
        if !hasCite {
            let attr = answerAttributedString(
                content,
                size: style.size,
                weight: cssFontWeight(style.weight),
                codeBackground: context.colors.mutedSurface,
                linkColor: context.colors.accent,
                interactiveInline: canInteract,
                runs: runsLink
            )
            return Text(attr)
        }
        var combined = Text("")
        for (index, element) in spans.enumerated() {
            guard let span = element as? [String: Any] else { continue }
            let path = "content/\(index)"
            if let cite = resolveCiteSource(span) {
                if cite.kind == .web {
                    let supplied = cite.faviconUrl.flatMap { context.images[$0] ?? loadedFavicons[$0] }
                    let badge = makeInlineCiteBadge(
                        image: supplied,
                        fallbackLabel: cite.site ?? cite.title,
                        size: 14,
                        scale: displayScale,
                        colors: context.colors
                    )
                    combined = combined + Text(Image(uiImage: badge)).baselineOffset(-2)
                } else if let iconImage = makeInlineCiteKindIcon(kind: cite.kind, size: 13, scale: displayScale, colors: context.colors) {
                    combined = combined + Text(Image(uiImage: iconImage)).baselineOffset(-2)
                }
                var run = AttributedString("\u{00A0}\(cite.pillLabel)\u{00A0}")
                run.font = cite.kind == .code
                    ? .system(size: max(style.size - 2.5, 11.5), weight: .medium, design: .monospaced)
                    : .system(size: max(style.size - 2, 12), weight: .medium)
                run.foregroundColor = context.colors.accent
                run.backgroundColor = context.colors.mutedSurface
                if canInteract, let url = answerCiteLinkURL(path, sourceId: cite.id) {
                    run.link = url
                }
                combined = combined + Text(run)
                continue
            }
            let attr = answerAttributedString(
                [element],
                size: style.size,
                weight: cssFontWeight(style.weight),
                codeBackground: context.colors.mutedSurface,
                linkColor: context.colors.accent,
                pathPrefix: "content",
                interactiveInline: canInteract,
                runs: { _ in runsLink(path) }
            )
            // Re-map path when single-element array had index 0
            if let entity = resolveEntityInfo(span) {
                var run = AttributedString(entity.name)
                run.font = .system(size: style.size, weight: .medium)
                run.foregroundColor = context.colors.accent
                run.backgroundColor = context.colors.mutedSurface
                run.underlineStyle = .single
                if canInteract, let url = answerEntityLinkURL(path, entityId: entity.id) {
                    run.link = url
                }
                combined = combined + Text(run)
            } else if span["action"] is [String: Any] {
                var patched = attr
                if runsLink(path), let url = answerSpanLinkURL(path) {
                    patched.link = url
                } else {
                    patched.link = nil
                }
                combined = combined + Text(patched)
            } else {
                combined = combined + Text(attr)
            }
        }
        return combined
    }

    var body: some View {
        let streaming = node.answerStreaming
        let isStreaming = streaming || context.answerStreaming
        let canInteract = !isStreaming && context.interactive
        let style = style
        let content = node.props["content"] as? [Any]
        let runs = { (path: String) -> Bool in
            guard canInteract, let bound = node.actions[path] else { return false }
            if bound.name == "openUrl" {
                return validLinkUrl(bound.payload["url"] as? String) != nil
            }
            return true
        }
        let formulas = answerInlineFormulas(content, glyphs: context.mathGlyphs)
        let citesByPath: [String: AnswerCiteSource] = Dictionary(
            uniqueKeysWithValues: (content ?? []).enumerated().compactMap { index, element in
                guard let span = element as? [String: Any], let cite = resolveCiteSource(span) else { return nil }
                return ("content/\(index)", cite)
            }
        )
        let entitiesByPath: [String: AnswerEntityInfo] = Dictionary(
            uniqueKeysWithValues: (content ?? []).enumerated().compactMap { index, element in
                guard let span = element as? [String: Any], let entity = resolveEntityInfo(span) else { return nil }
                return ("content/\(index)", entity)
            }
        )
        let faviconUrls = Array(Set(citesByPath.values.compactMap(\.faviconUrl))).sorted()
        let faviconKey = "\(faviconUrls.joined(separator: "|"))|\(context.imageLoader.map { String(describing: ObjectIdentifier($0)) } ?? "")|\(displayScale)"
        let links = answerRunnableLinks(content, formulas: formulas, runs: runs)
        let inlineActions = answerRunnableInlineActions(content, interactive: canInteract, links: links)
        // A formula is never wider than the line, as on Web: one wider than the line leaves the text
        // and takes a line of its own that scrolls sideways (an image in text cannot scroll).
        let em = style.size * answerMathScale
        let leading = style.lineSpacing ?? style.size * 0.3
        let wide = Set(formulas.filter { $0.value.drawn.width * em > lineWidth }.keys)
        Group {
            if formulas.isEmpty {
                styled(buildRichTextView(content: content, style: style, canInteract: canInteract, runsLink: runs))
            } else {
                AnswerFormulaSpans(content: content, formulas: formulas, wide: wide, pathPrefix: "content", size: style.size,
                                   weight: cssFontWeight(style.weight), leading: leading, color: textColor, linkColor: context.colors.accent,
                                   codeBackground: context.colors.mutedSurface, alignment: horizontalAlignment, textAlignment: textAlignment,
                                   interactiveInline: canInteract, runs: runs) { _ = context.openLink(node, actionKey: $0) }
            }
        }
            .frame(maxWidth: hugsWidth ? nil : .infinity, alignment: frameAlignment)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { lineWidth = $0 }
            // One element reading the text with each formula's TeX, once and in order, also when a
            // wide formula has a line of its own.
            .modifier(AnswerSpokenFormulas(label: formulas.isEmpty ? nil : answerSpokenText(content, formulas: formulas)))
            // iOS 27 and later select a range; earlier systems copy the whole block.
            .textSelection(.enabled)
            .accessibilityAddTraits(heading && !streaming ? .isHeader : [])
            .accessibilityHeading(headingLevel(streaming: streaming))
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
                if nowStreaming {
                    activePopover = nil
                }
            }
            .task(id: faviconKey) {
                guard !isStreaming, let loader = context.imageLoader, !faviconUrls.isEmpty else { return }
                let px = CGSize(width: ceil(14 * displayScale), height: ceil(14 * displayScale))
                for urlString in faviconUrls where context.images[urlString] == nil && loadedFavicons[urlString] == nil {
                    guard let url = URL(string: urlString) else { continue }
                    let image = await loader.loadImage(url: url, pixelSize: px)
                    guard !Task.isCancelled else { return }
                    if let image {
                        loadedFavicons[urlString] = image
                    }
                }
            }
            .popover(item: $activePopover) { selection in
                AnswerInlinePopoverView(selection: selection, node: node, context: context) {
                    activePopover = nil
                }
            }
    }

    private func styled(_ text: Text) -> some View {
        text
            .foregroundStyle(textColor)
            .lineSpacing(style.lineSpacing ?? style.size * 0.3)
            .multilineTextAlignment(textAlignment)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var horizontalAlignment: HorizontalAlignment {
        switch node.props["align"] as? String {
        case "center": return .center
        case "end": return .trailing
        default: return .leading
        }
    }

    private func headingLevel(streaming: Bool) -> AccessibilityHeadingLevel {
        guard heading, !streaming else { return .unspecified }
        switch (node.props["headingLevel"] as? NSNumber)?.intValue {
        case 1: return .h1
        case 2: return .h2
        case 3: return .h3
        case 4: return .h4
        case 5: return .h5
        case 6: return .h6
        default: return .unspecified
        }
    }
}

@available(iOS 18.0, *)
@MainActor private struct AnswerList: View {
    let node: StaticNode
    let context: StaticRenderContext
    @Environment(\.answerListDepth) private var parentDepth

    var body: some View {
        let ordered = node.props["ordered"] as? Bool == true
        let start = (node.props["start"] as? NSNumber)?.intValue ?? 1
        let depth = parentDepth + 1
        // Every marker of an ordered list takes the width of the widest one, so the text lines up.
        let digits = ordered ? String(max(start + node.children.count - 1, 1)).count : 0
        let markerWidth: CGFloat = ordered ? CGFloat(9 * digits + 10) : 18
        VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(node.children.enumerated()), id: \.element.id) { index, item in
                AnswerListItem(node: item, context: context,
                               marker: answerListMarker(ordered: ordered, number: start + index, depth: depth), markerWidth: markerWidth)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .environment(\.answerListDepth, depth)
    }
}

@available(iOS 18.0, *)
@MainActor private struct AnswerListItem: View {
    let node: StaticNode
    let context: StaticRenderContext
    let marker: String?
    let markerWidth: CGFloat
    @ScaledMetric(relativeTo: .body) private var bodySize: CGFloat = 15
    // The task mark and the marker column grow with the text, so `10.` never wraps at large sizes.
    @ScaledMetric(relativeTo: .body) private var markSize: CGFloat = 16
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    var body: some View {
        // A task-list item has `checked`; any other item has none.
        let checked = node.props["checked"] as? Bool
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Group {
                if let checked {
                    // A task-list mark: read-only in this phase, so not a control.
                    ZStack {
                        RoundedRectangle(cornerRadius: 4).fill(checked ? context.colors.accent : Color.clear)
                        RoundedRectangle(cornerRadius: 4).stroke(checked ? context.colors.accent : context.colors.border, lineWidth: 1.5)
                        if checked, let check = LucideIcon("check", size: 12) { check.foregroundStyle(context.colors.actionText) }
                    }
                    .frame(width: markSize, height: markSize)
                    .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 3 }
                    .accessibilityElement()
                    .accessibilityValue(checked ? "Done" : "Not done")
                } else if let marker {
                    // The marker shares the first line's size, so it sits on that line.
                    Text(marker).font(AppearanceText(context.appearance, scaled: bodySize, base: 15).role(.bodyMedium).font)
                        .foregroundStyle(context.colors.secondaryText).fixedSize()
                }
            }
            .frame(minWidth: markerWidth * scale, alignment: .leading)
            VStack(alignment: .leading, spacing: 6) {
                ForEach(node.children, id: \.id) { child in context.render(child) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

@available(iOS 18.0, *)
@MainActor private struct AnswerBlockquote: View {
    let node: StaticNode
    let context: StaticRenderContext

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            RoundedRectangle(cornerRadius: 2).fill(context.colors.border).frame(width: 3)
            VStack(alignment: .leading, spacing: 8) {
                ForEach(node.children, id: \.id) { child in context.render(child) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}
#endif
