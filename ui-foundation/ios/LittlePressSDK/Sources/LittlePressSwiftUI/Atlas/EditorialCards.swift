import Foundation
import LittlePressSurfaceSpec

private func display(_ props: Record, _ key: String) -> String? {
    atlasText(props, key).flatMap { $0.isEmpty ? nil : $0 }
}

private func firstString(_ props: Record, _ keys: String...) -> String? {
    keys.lazy.compactMap { props[$0] as? String }.first { !$0.isEmpty }
}

private func editorialRecords(_ props: Record, _ key: String) -> [Record] {
    (props[key] as? [Any])?.compactMap { $0 as? Record } ?? []
}

private func editorialStrings(_ props: Record, _ key: String) -> [String] {
    (props[key] as? [Any])?.compactMap { $0 as? String } ?? []
}

private func flag(_ props: Record, _ key: String) -> Bool? {
    guard let value = props[key] as? NSNumber, CFGetTypeID(value) == CFBooleanGetTypeID() else { return nil }
    return value.boolValue
}

func editorialContentPresent(_ node: StaticNode) -> Bool? {
    let props = node.props
    switch node.component {
    case "BenefitList_ChecklistCard":
        return !editorialRecords(props, "items").isEmpty || !editorialStrings(props, "items").isEmpty
    case "BenefitList_TermDeck", "SourcesPanel_Default", "LPListRow_ChapterTimeline":
        return !editorialRecords(props, "items").isEmpty
    case "InsightCard_Default":
        return ["heading", "title", "headline", "body", "text"].contains { display(props, $0) != nil }
    default:
        return nil
    }
}

struct TimelineChapter {
    let title: String
    let time: String
    let id: String?
    let played: Bool
}

func timelineChapters(_ props: Record) -> [TimelineChapter] {
    let position = chartNumber(props, "progressPosition")
    return editorialRecords(props, "items").enumerated().map { index, item in
        let start = chartNumber(item, "startMs")
        let timestamp = start.flatMap { $0 >= 0 ? chapterTimestamp($0) : nil }
        return TimelineChapter(
            title: item["title"] as? String ?? "Chapter \(index + 1)",
            time: timestamp ?? firstString(item, "time") ?? "--:--",
            id: item["id"] as? String,
            played: start.map { start in position.map { $0 >= start } ?? false } ?? false
        )
    }
}

private func chapterTimestamp(_ ms: Double) -> String {
    let seconds = floor(ms / 1000)
    let minutes = floor(seconds / 60)
    let remainder = Int(seconds.truncatingRemainder(dividingBy: 60))
    return "\(plainNumber(minutes)):\(remainder < 10 ? "0" : "")\(remainder)"
}

func chapterActionNode(_ node: StaticNode, index: Int, chapter: TimelineChapter) -> StaticNode {
    guard let binding = node.actions["itemAction"] else { return node }
    var payload = binding.payload
    payload["index"] = index
    payload["chapterId"] = chapter.id
    return StaticNode(
        id: node.id, component: node.component, props: node.props, children: node.children,
        sourceId: node.sourceId, valuePath: node.valuePath,
        actions: ["itemAction": WidgetActionBinding(
            name: binding.name, payload: payload, metadata: binding.metadata, itemId: binding.itemId, kind: binding.kind
        )], composedRow: node.composedRow, composedRowRoot: node.composedRowRoot, rowTemplate: node.rowTemplate,
        actionIdentity: node.actionIdentity, declaredActions: node.declaredActions
    )
}

#if canImport(UIKit)
import SwiftUI
import UIKit

@available(iOS 18.0, *)
@MainActor
struct EditorialCardsView: View {
    let node: StaticNode
    let context: StaticRenderContext

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @ScaledMetric(relativeTo: .title2) private var titleSize: CGFloat = 22
    @ScaledMetric(relativeTo: .headline) private var headingSize: CGFloat = 18
    @ScaledMetric(relativeTo: .body) private var bodySize: CGFloat = 15
    @ScaledMetric(relativeTo: .caption) private var captionSize: CGFloat = 12
    @ScaledMetric(relativeTo: .body) private var termTrackWidth: CGFloat = 140

    private var props: Record { node.props }
    private var colors: StaticPreviewColors { context.colors }
    private var radius: CGFloat { CGFloat(radiusFor(.surface, 8, context.appearance)) }

    @ViewBuilder var body: some View {
        if editorialContentPresent(node) == false {
            fallback
        } else {
            switch node.component {
            case "BenefitList_ChecklistCard": checklist
            case "BenefitList_TermDeck": termDeck
            case "InsightCard_Default": insight
            case "SourcesPanel_Default": sources
            case "LPListRow_ChapterTimeline": chapterTimeline
            default: EmptyView()
            }
        }
    }

    private var fallback: some View {
        AtlasFallbackView<EmptyView>(node: node, colors: colors, surfaceRadius: radius, degraded: nil)
    }

    @ViewBuilder private func heading(_ value: String?, large: Bool = false) -> some View {
        if let value {
            let type = AppearanceText(context.appearance, scaled: large ? titleSize : headingSize, base: large ? 22 : 18)
            Text(value).appearanceText(type.role(large ? .titleLarge : .titleSmall, weight: 500))
                .foregroundStyle(colors.primaryText).fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
        }
    }

    @ViewBuilder private func prose(_ value: String?) -> some View {
        if let value {
            Text(value).appearanceText(AppearanceText(context.appearance, scaled: bodySize, base: 15).role(.bodyMedium))
                .foregroundStyle(colors.primaryText).fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder private func caption(_ value: String?) -> some View {
        if let value {
            Text(value).appearanceText(AppearanceText(context.appearance, scaled: captionSize, base: 12).role(.labelSmall, weight: 500))
                .foregroundStyle(colors.secondaryText).fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder private func kicker(_ value: String?) -> some View {
        if let value {
            Text(value.uppercased())
                .appearanceText(AppearanceText(context.appearance, scaled: captionSize, base: 12).role(.labelSmall, weight: 500))
                .foregroundStyle(colors.accent).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func panel<Content: View>(tonal: Bool = false, marker: Color? = nil,
                                      @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8, content: content)
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(tonal ? colors.mutedSurface : colors.surface)
            .overlay(alignment: .leading) {
                if let marker { Rectangle().fill(marker).frame(width: 3).accessibilityHidden(true) }
            }
            .clipShape(RoundedRectangle(cornerRadius: radius))
            .overlay { RoundedRectangle(cornerRadius: radius).strokeBorder(colors.border) }
    }

    private func listItem(_ label: String, detail: String? = nil, marker: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(marker).foregroundStyle(colors.accent).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                prose(label)
                caption(detail)
            }
        }
    }

    @ViewBuilder private var checklist: some View {
        let rows = editorialRecords(props, "items")
        let items: [(String, String?)] = rows.isEmpty
            ? editorialStrings(props, "items").map { ($0, nil) }
            : rows.enumerated().map { index, row in
                (row["label"] as? String ?? "Check \(index + 1)", firstString(row, "owner"))
            }
        panel {
            heading(display(props, "heading"))
            ForEach(items.indices, id: \.self) { index in
                listItem(items[index].0, detail: items[index].1, marker: "✓")
            }
            caption(display(props, "summary"))
        }
    }

    @ViewBuilder private var termDeck: some View {
        let items = editorialRecords(props, "items")
        accessible(VStack(alignment: .leading, spacing: 10) {
            kicker(display(props, "kicker"))
            heading(display(props, "heading"), large: true)
            let track = termTrackWidth * CGFloat(context.appearance?.textScale ?? 1)
            LazyVGrid(columns: [GridItem(.adaptive(minimum: track), spacing: 10, alignment: .topLeading)], spacing: 10) {
                ForEach(items.indices, id: \.self) { index in
                    let term = items[index]
                    panel {
                        heading(term["title"] as? String ?? term["term"] as? String)
                        caption(term["body"] as? String ?? term["detail"] as? String)
                    }
                }
            }
        }, node: node)
    }

    @ViewBuilder private var insight: some View {
        let title = display(props, "heading") ?? display(props, "title") ?? display(props, "headline")
        let text = display(props, "body") ?? display(props, "text")
        let variant = props["variant"] as? String ?? "finding"
        let labels = ["finding": "Finding", "tension": "Tension", "takeaway": "Takeaway",
                      "opportunity": "Opportunity", "warning": "Watch"]
        let warning = context.prefersDarkTheme ? Color(red: 0.96, green: 0.74, blue: 0.45)
            : Color(red: 0.46, green: 0.25, blue: 0.02)
        accessible(panel(marker: variant == "warning" || variant == "tension" ? warning : colors.accent) {
            kicker(display(props, "kicker") ?? labels[variant] ?? variant)
            heading(title, large: true)
            prose(text)
        }, node: node)
    }

    @ViewBuilder private var sources: some View {
        let items = editorialRecords(props, "items")
        let zh = staticIsChineseLanguage(staticSurfaceLanguage(context.rendererHints))
        let panelHeading = display(props, "heading") ?? (zh ? "来源" : "Sources")
        let streaming = context.answerStreaming
        panel(tonal: true) {
            heading(panelHeading)
            ForEach(items.indices, id: \.self) { index in
                let item = items[index]
                let parsed = parseCiteSourceItem(item, fallbackIndex: index + 1)
                let rawKind = item["kind"] as? String
                let isCodeOrFile = parsed?.kind == .code || parsed?.kind == .file || rawKind == "code" || rawKind == "file"
                let rawTitle = (item["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
                let title = parsed?.title ?? (rawTitle?.isEmpty == false ? rawTitle! : "Source \(index + 1)")
                let rawUrl = (item["url"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
                let displayUrl = rawUrl?.isEmpty == false ? rawUrl : nil
                let openableUrl: String? = validLinkUrl(displayUrl)
                let rawSite = (item["site"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
                let site = parsed?.site ?? (rawSite?.isEmpty == false ? rawSite : nil)
                let rawExcerpt = (item["excerpt"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
                let excerpt = parsed?.excerpt ?? (rawExcerpt?.isEmpty == false ? rawExcerpt : nil)
                let faviconUrl = parsed?.faviconUrl ?? validImageUrl((item["faviconUrl"] as? String) ?? (item["favicon_url"] as? String))
                let sourceId = (item["id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
                let validSourceId = sourceId?.isEmpty == false ? sourceId : nil
                let meta: String? = {
                    if let parsed, parsed.kind == .code, let path = parsed.path, let lineStart = parsed.lineStart {
                        let loc = formatCodeLocation(path: path, lineStart: lineStart, lineEnd: parsed.lineEnd)
                        return site.map { "\(loc) · \($0)" } ?? loc
                    }
                    if let parsed, parsed.kind == .file, let fileName = parsed.fileName {
                        let loc = (parsed.path != nil && parsed.path != fileName) ? parsed.path! : fileName
                        return site.map { "\(loc) · \($0)" } ?? loc
                    }
                    if let site, let displayUrl { return "\(site) · \(displayUrl)" }
                    return site ?? displayUrl
                }()
                let row = HStack(alignment: .top, spacing: 10) {
                    if let parsed {
                        AnswerCiteSourceIconView(source: parsed, size: 18, context: context)
                            .padding(.top, 2)
                    } else {
                        AnswerBadgeImageView(url: faviconUrl, fallbackLabel: site ?? title, size: 18, context: context)
                            .padding(.top, 2)
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        prose(title)
                        caption(meta)
                        caption(excerpt)
                    }
                }
                .frame(maxWidth: .infinity, minHeight: CGFloat(minTouchFor(44, context.appearance)), alignment: .leading)
                .padding(.vertical, 3)
                .contentShape(Rectangle())
                .accessibilityElement(children: .combine)
                if context.interactive && !streaming, let openableUrl {
                    Button {
                        _ = context.openUrlDirect(
                            node,
                            actionKey: "items/\(index)/open",
                            urlString: openableUrl,
                            extraPayload: ["index": index]
                        )
                    } label: {
                        row
                    }
                    .buttonStyle(.plain)
                } else if context.interactive && !streaming && isCodeOrFile,
                          let validSourceId,
                          context.hostAcceptsOpenSource(node, sourceId: validSourceId) {
                    Button {
                        _ = context.dispatchOpenSourceIfHandled(
                            node,
                            actionKey: "items/\(index)/open",
                            sourceId: validSourceId
                        )
                    } label: {
                        row
                    }
                    .buttonStyle(.plain)
                } else {
                    row
                }
            }
        }
    }

    @ViewBuilder private var chapterTimeline: some View {
        let chapters = timelineChapters(props)
        let showTimestamps = flag(props, "showTimestamps") != false
        let showProgress = flag(props, "showProgress") == true
        VStack(alignment: .leading, spacing: 2) {
            ForEach(chapters.indices, id: \.self) { index in
                let chapter = chapters[index]
                let row = chapterActionNode(node, index: index, chapter: chapter)
                let layout = dynamicTypeSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
                    : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 10))
                let content = layout {
                    if showTimestamps { caption(chapter.time) }
                    VStack(alignment: .leading, spacing: 4) {
                        prose(chapter.title)
                        if showProgress {
                            Group {
                                if chapter.played { Rectangle().fill(colors.accent) }
                                else { Rectangle().strokeBorder(colors.border) }
                            }
                            .frame(height: 3).accessibilityHidden(true)
                        }
                    }
                }
                .frame(maxWidth: .infinity, minHeight: CGFloat(minTouchFor(44, context.appearance)), alignment: .leading)
                .padding(.vertical, 4)
                .contentShape(Rectangle())
                .accessibilityElement(children: .combine)
                .accessibilityValue(showProgress ? (chapter.played ? "Played" : "Not played") : "")
                if context.interactive && row.actions["itemAction"] != nil {
                    Button { context.dispatchAction(row, actionKey: "itemAction") } label: { content }
                        .buttonStyle(.plain)
                        .disabled(!context.actionAvailable(row, actionKey: "itemAction")
                                  || context.actionBlocked(row, actionKey: "itemAction"))
                } else {
                    content
                }
            }
        }
    }
}
#endif
