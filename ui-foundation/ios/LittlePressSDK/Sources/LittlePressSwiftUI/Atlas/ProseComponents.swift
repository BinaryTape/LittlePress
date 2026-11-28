import Foundation
import LittlePressSurfaceSpec
#if canImport(UIKit)
import SwiftUI
import UIKit
#endif

private func proseFlag(_ props: Record, _ key: String) -> Bool? {
    guard let value = props[key] as? NSNumber, CFGetTypeID(value) == CFBooleanGetTypeID() else { return nil }
    return value.boolValue
}

private func proseStrings(_ props: Record, _ key: String) -> [String] {
    guard let raw = props[key] as? [Any] else { return [] }
    return raw.compactMap { ($0 as? String).flatMap { $0.isEmpty ? nil : $0 } }
}

/// Matches Web `renderLede`: a drop cap only applies when the leading character is a letter
/// (including CJK ideographs), never a digit or punctuation (e.g., a leading year).
func isDropcapWorthy(_ value: String) -> Bool {
    guard let first = value.unicodeScalars.first else { return false }
    return CharacterSet.letters.contains(first)
}

func splitDropcap(_ value: String) -> (String, String) {
    guard let first = value.first else { return ("", "") }
    return (String(first), String(value.dropFirst()))
}

func readBodyProseBlocks(_ props: Record) -> [String] {
    let paragraphs = proseStrings(props, "paragraphs")
    if !paragraphs.isEmpty { return paragraphs }
    if let single = firstNonEmptyText(props, "text", "body") { return [single] }
    return []
}

/// Matches Web `@media (max-width: 480px)` and Compose `QuoteWall`:
/// 1 column at `<= 480pt` or large text, 2 columns wider.
let quoteWallTwoColumnMinimumTrack: CGFloat = 235.5
let quoteWallGridGap: CGFloat = 10

func quoteWallColumns(width: CGFloat, isLargeText: Bool) -> Int {
    isLargeText ? 1 : StaticGridSizing.columns(
        width: width,
        minimum: quoteWallTwoColumnMinimumTrack,
        gap: quoteWallGridGap,
        requested: 2
    )
}

func indexedActionNode(_ node: StaticNode, actionKey: String, index: Int) -> StaticNode {
    guard let binding = node.actions[actionKey] else { return node }
    var payload = binding.payload
    payload["index"] = index
    var actions = node.actions
    actions[actionKey] = WidgetActionBinding(
        name: binding.name,
        payload: payload,
        metadata: binding.metadata,
        itemId: binding.itemId,
        kind: binding.kind
    )
    return StaticNode(
        id: node.id,
        component: node.component,
        props: node.props,
        children: node.children,
        sourceId: node.sourceId,
        valuePath: node.valuePath,
        actions: actions,
        composedRow: node.composedRow,
        composedRowRoot: node.composedRowRoot,
        rowTemplate: node.rowTemplate,
        actionIdentity: node.actionIdentity,
        declaredActions: node.declaredActions
    )
}

#if canImport(UIKit)
@available(iOS 18.0, *)
@MainActor
struct EditorialLedeView: View {
    let node: StaticNode
    let context: StaticRenderContext

    @ScaledMetric(relativeTo: .headline) private var dekSize: CGFloat = 18
    @ScaledMetric(relativeTo: .largeTitle) private var dropSize: CGFloat = 34

    var body: some View {
        let surfaceRadius = CGFloat(radiusFor(.surface, 8, context.appearance))
        guard let value = firstNonEmptyText(node.props, "text") else {
            return AnyView(AtlasFallbackView<EmptyView>(node: node, colors: context.colors, surfaceRadius: surfaceRadius, appearance: context.appearance, degraded: nil))
        }
        let dropcap = proseFlag(node.props, "dropcap") == true && isDropcapWorthy(value)
        let dekStyle = AppearanceText(context.appearance, scaled: dekSize, base: 18).fixed(weight: 400)
        if dropcap {
            let (lead, rest) = splitDropcap(value)
            let dropStyle = AppearanceText(context.appearance, scaled: dropSize, base: 34).fixed(weight: 600)
            let composed = Text(lead)
                .font(.system(size: dropStyle.size, weight: .semibold))
                .foregroundStyle(context.colors.accent)
                + Text(rest)
                .font(.system(size: dekStyle.size, weight: .regular))
                .foregroundStyle(context.colors.primaryText)
            return AnyView(
                composed
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            )
        }
        return AnyView(
            Text(value)
                .appearanceText(dekStyle)
                .foregroundStyle(context.colors.primaryText)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        )
    }
}

@available(iOS 18.0, *)
@MainActor
struct BodyProseView: View {
    let node: StaticNode
    let context: StaticRenderContext

    @ScaledMetric(relativeTo: .body) private var bodySize: CGFloat = 15
    @ScaledMetric(relativeTo: .caption2) private var labelSize: CGFloat = 12

    var body: some View {
        let surfaceRadius = CGFloat(radiusFor(.surface, 8, context.appearance))
        let blocks = readBodyProseBlocks(node.props)
        if blocks.isEmpty {
            AtlasFallbackView<EmptyView>(node: node, colors: context.colors, surfaceRadius: surfaceRadius, appearance: context.appearance, degraded: nil)
        } else {
            let crosshead = firstNonEmptyText(node.props, "crosshead", "heading", "title")
            let labelStyle = AppearanceText(context.appearance, scaled: labelSize, base: 12).role(.labelSmall, weight: 500)
            let bodyStyle = AppearanceText(context.appearance, scaled: bodySize, base: 15).role(.bodyMedium, weight: 400)

            VStack(alignment: .leading, spacing: 10) {
                if let crosshead {
                    HStack(alignment: .center, spacing: 12) {
                        Text(crosshead.uppercased())
                            .appearanceText(labelStyle)
                            .foregroundStyle(context.colors.accent)
                            .fixedSize(horizontal: false, vertical: true)
                        Rectangle()
                            .fill(context.colors.border)
                            .frame(height: 1)
                            .frame(maxWidth: .infinity)
                            .accessibilityHidden(true)
                    }
                    .accessibilityAddTraits(.isHeader)
                }
                ForEach(Array(blocks.enumerated()), id: \.offset) { _, paragraph in
                    Text(paragraph)
                        .appearanceText(bodyStyle)
                        .foregroundStyle(context.colors.primaryText)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

@available(iOS 18.0, *)
@MainActor
struct NumberedSectionView: View {
    let node: StaticNode
    let context: StaticRenderContext

    @ScaledMetric(relativeTo: .title2) private var titleSize: CGFloat = 21
    @ScaledMetric(relativeTo: .headline) private var headingSize: CGFloat = 18
    @ScaledMetric(relativeTo: .body) private var bodySize: CGFloat = 15
    @ScaledMetric(relativeTo: .subheadline) private var buttonSize: CGFloat = 14
    @ScaledMetric(relativeTo: .caption) private var captionSize: CGFloat = 12
    @ScaledMetric(relativeTo: .caption2) private var labelSize: CGFloat = 12
    @ScaledMetric(relativeTo: .title) private var indexSize: CGFloat = 28

    private var metrics: AtlasScaledMetrics {
        AtlasScaledMetrics(
            appearance: context.appearance,
            titleSize: titleSize,
            headingSize: headingSize,
            bodySize: bodySize,
            buttonSize: buttonSize,
            captionSize: captionSize,
            labelSize: labelSize,
            countdownSize: indexSize
        )
    }

    var body: some View {
        let surfaceRadius = CGFloat(radiusFor(.surface, 8, context.appearance))
        let title = firstNonEmptyText(node.props, "title")
        let bodyText = firstNonEmptyText(node.props, "body")
        if title == nil && bodyText == nil {
            AtlasFallbackView<EmptyView>(node: node, colors: context.colors, surfaceRadius: surfaceRadius, appearance: context.appearance, degraded: nil)
        } else {
            let number = firstNonEmptyText(node.props, "number")
            let kicker = firstNonEmptyText(node.props, "kicker")
            let m = metrics
            let indexStyle = AppearanceText(context.appearance, scaled: indexSize, base: 28).fixed(weight: 700)

            let titleBlock = VStack(alignment: .leading, spacing: 3) {
                if let kicker {
                    Text(kicker.uppercased())
                        .appearanceText(m.label)
                        .foregroundStyle(context.colors.accent)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let title {
                    Text(title)
                        .appearanceText(m.title)
                        .foregroundStyle(context.colors.primaryText)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            VStack(alignment: .leading, spacing: 8) {
                if number != nil || kicker != nil || title != nil {
                    if m.isLarge, let number {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(number).appearanceText(indexStyle).foregroundStyle(context.colors.accent)
                            titleBlock
                        }
                    } else {
                        HStack(alignment: .top, spacing: 12) {
                            if let number {
                                Text(number)
                                    .appearanceText(indexStyle)
                                    .foregroundStyle(context.colors.accent)
                                    .fixedSize(horizontal: true, vertical: true)
                            }
                            titleBlock
                        }
                    }
                }
                if let bodyText {
                    Text(bodyText)
                        .appearanceText(m.body)
                        .foregroundStyle(context.colors.primaryText)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

@available(iOS 18.0, *)
@MainActor
struct PullQuoteView: View {
    let node: StaticNode
    let context: StaticRenderContext

    @ScaledMetric(relativeTo: .title2) private var titleSize: CGFloat = 21
    @ScaledMetric(relativeTo: .caption) private var captionSize: CGFloat = 12

    var body: some View {
        let surfaceRadius = CGFloat(radiusFor(.surface, 8, context.appearance))
        guard let quote = firstNonEmptyText(node.props, "text") else {
            return AnyView(AtlasFallbackView<EmptyView>(node: node, colors: context.colors, surfaceRadius: surfaceRadius, appearance: context.appearance, degraded: nil))
        }
        let attribution = firstNonEmptyText(node.props, "attribution")
        let shareKey = context.resolveActionKey(node, keys: ["shareAction"])
        let quoteStyle = AppearanceText(context.appearance, scaled: titleSize, base: 21).fixed(weight: 500)
        let captionStyle = AppearanceText(context.appearance, scaled: captionSize, base: 12).fixed(weight: 500)

        return AnyView(
            VStack(alignment: .leading, spacing: 10) {
                Text(quote)
                    .appearanceText(quoteStyle)
                    .italic()
                    .foregroundStyle(context.colors.primaryText)
                    .fixedSize(horizontal: false, vertical: true)
                if let attribution {
                    Text(attribution.uppercased())
                        .appearanceText(captionStyle)
                        .foregroundStyle(context.colors.secondaryText)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let shareKey {
                    AtlasActionButton(label: "Share quote", node: node, actionKey: shareKey, context: context, intent: "ghost")
                }
            }
            .padding(.vertical, 6)
            .padding(.leading, 21)
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(alignment: .leading) {
                Rectangle().fill(context.colors.accent).frame(width: 3).accessibilityHidden(true)
            }
        )
    }
}

@available(iOS 18.0, *)
@MainActor
private struct ProseTimestampButton: View {
    let label: String
    let node: StaticNode
    let actionKey: String?
    let index: Int
    let context: StaticRenderContext

    @ScaledMetric(relativeTo: .caption) private var captionSize: CGFloat = 12

    var body: some View {
        let actionNode = actionKey.map { indexedActionNode(node, actionKey: $0, index: index) } ?? node
        let enabled = context.interactive
            && actionKey != nil
            && context.actionAvailable(actionNode, actionKey: actionKey!)
            && !context.actionBlocked(actionNode, actionKey: actionKey!)
        let minTouch = CGFloat(context.appearance?.minTouchTarget ?? 44)
        let style = AppearanceText(context.appearance, scaled: captionSize, base: 12).fixed(weight: 500)

        Text(label)
            .appearanceText(style)
            .underline()
            .foregroundStyle(context.colors.accent)
            .frame(minWidth: minTouch, minHeight: minTouch, alignment: .leading)
            .contentShape(Rectangle())
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            .accessibilityValue(context.interactive ? "" : "Read only preview")
            .onTapGesture {
                if enabled, let actionKey { context.dispatchAction(actionNode, actionKey: actionKey) }
            }
            .disabled(!enabled)
    }
}

@available(iOS 18.0, *)
@MainActor
struct QuoteWallView: View {
    let node: StaticNode
    let context: StaticRenderContext

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @ScaledMetric(relativeTo: .title2) private var titleSize: CGFloat = 21
    @ScaledMetric(relativeTo: .headline) private var headingSize: CGFloat = 18
    @ScaledMetric(relativeTo: .body) private var bodySize: CGFloat = 15
    @ScaledMetric(relativeTo: .subheadline) private var buttonSize: CGFloat = 14
    @ScaledMetric(relativeTo: .caption) private var captionSize: CGFloat = 12
    @ScaledMetric(relativeTo: .caption2) private var labelSize: CGFloat = 12

    private var metrics: AtlasScaledMetrics {
        AtlasScaledMetrics(
            appearance: context.appearance,
            titleSize: titleSize,
            headingSize: headingSize,
            bodySize: bodySize,
            buttonSize: buttonSize,
            captionSize: captionSize,
            labelSize: labelSize,
            countdownSize: 28
        )
    }

    var body: some View {
        let surfaceRadius = CGFloat(radiusFor(.surface, 8, context.appearance))
        let items = records(node, keys: ["items", "quotes"])
        if items.isEmpty {
            AtlasFallbackView<EmptyView>(node: node, colors: context.colors, surfaceRadius: surfaceRadius, appearance: context.appearance, degraded: nil)
        } else {
            let actionKey = context.resolveActionKey(node, keys: ["itemAction", "playAction"])
            let m = metrics
            let singleColumn = m.isLarge || dynamicTypeSize.isAccessibilitySize

            StaticGridLayout(
                requestedColumns: singleColumn ? 1 : 2,
                minimum: quoteWallTwoColumnMinimumTrack,
                gap: quoteWallGridGap
            ) {
                ForEach(Array(items.enumerated()), id: \.offset) { index, item in
                    let quote = firstNonEmptyText(item, "text", "quote")
                    let source = firstNonEmptyText(item, "source", "attribution", "speaker")
                    let timestamp = firstNonEmptyText(item, "timestamp")
                    VStack(alignment: .leading, spacing: 8) {
                        if let quote {
                            Text(quote)
                                .appearanceText(m.heading)
                                .foregroundStyle(context.colors.primaryText)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        if source != nil || timestamp != nil {
                            Spacer(minLength: 0)
                            if singleColumn {
                                VStack(alignment: .leading, spacing: 4) {
                                    if let source {
                                        Text(source)
                                            .appearanceText(m.caption)
                                            .foregroundStyle(context.colors.secondaryText)
                                            .fixedSize(horizontal: false, vertical: true)
                                    }
                                    if let timestamp {
                                        ProseTimestampButton(label: timestamp, node: node, actionKey: actionKey, index: index, context: context)
                                    }
                                }
                            } else {
                                HStack(alignment: .center, spacing: 8) {
                                    if let source {
                                        Text(source)
                                            .appearanceText(m.caption)
                                            .foregroundStyle(context.colors.secondaryText)
                                            .fixedSize(horizontal: false, vertical: true)
                                            .frame(maxWidth: .infinity, alignment: .leading)
                                    }
                                    if let timestamp {
                                        ProseTimestampButton(label: timestamp, node: node, actionKey: actionKey, index: index, context: context)
                                    }
                                }
                            }
                        }
                    }
                    .padding(14)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .background(context.colors.surface)
                    .clipShape(RoundedRectangle(cornerRadius: surfaceRadius))
                    .overlay { RoundedRectangle(cornerRadius: surfaceRadius).stroke(context.colors.border) }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

@available(iOS 18.0, *)
@MainActor
struct TranscriptExcerptView: View {
    let node: StaticNode
    let context: StaticRenderContext

    @ScaledMetric(relativeTo: .title2) private var titleSize: CGFloat = 21
    @ScaledMetric(relativeTo: .headline) private var headingSize: CGFloat = 18
    @ScaledMetric(relativeTo: .body) private var bodySize: CGFloat = 15
    @ScaledMetric(relativeTo: .subheadline) private var buttonSize: CGFloat = 14
    @ScaledMetric(relativeTo: .caption) private var captionSize: CGFloat = 12
    @ScaledMetric(relativeTo: .caption2) private var labelSize: CGFloat = 12

    private var metrics: AtlasScaledMetrics {
        AtlasScaledMetrics(
            appearance: context.appearance,
            titleSize: titleSize,
            headingSize: headingSize,
            bodySize: bodySize,
            buttonSize: buttonSize,
            captionSize: captionSize,
            labelSize: labelSize,
            countdownSize: 28
        )
    }

    var body: some View {
        let surfaceRadius = CGFloat(radiusFor(.surface, 8, context.appearance))
        let turns = records(node, keys: ["items", "turns"])
        if turns.isEmpty {
            AtlasFallbackView<EmptyView>(node: node, colors: context.colors, surfaceRadius: surfaceRadius, appearance: context.appearance, degraded: nil)
        } else {
            let actionKey = context.resolveActionKey(node, keys: ["itemAction", "playAction"])
            let m = metrics

            VStack(alignment: .leading, spacing: 0) {
                Rectangle().fill(context.colors.border).frame(height: 1)
                ForEach(Array(turns.enumerated()), id: \.offset) { index, turn in
                    let timestamp = firstNonEmptyText(turn, "timestamp", "time")
                    let speaker = firstNonEmptyText(turn, "speaker", "author")
                    let bodyText = firstNonEmptyText(turn, "text", "body")
                    VStack(alignment: .leading, spacing: 5) {
                        if timestamp != nil || speaker != nil {
                            if m.isLarge {
                                VStack(alignment: .leading, spacing: 2) {
                                    if let timestamp {
                                        ProseTimestampButton(label: timestamp, node: node, actionKey: actionKey, index: index, context: context)
                                    }
                                    if let speaker {
                                        Text(speaker)
                                            .appearanceText(m.heading)
                                            .foregroundStyle(context.colors.primaryText)
                                            .fixedSize(horizontal: false, vertical: true)
                                    }
                                }
                            } else {
                                HStack(alignment: .center, spacing: 10) {
                                    if let timestamp {
                                        ProseTimestampButton(label: timestamp, node: node, actionKey: actionKey, index: index, context: context)
                                    }
                                    if let speaker {
                                        Text(speaker)
                                            .appearanceText(m.heading)
                                            .foregroundStyle(context.colors.primaryText)
                                            .fixedSize(horizontal: false, vertical: true)
                                            .frame(maxWidth: .infinity, alignment: .leading)
                                    }
                                }
                            }
                        }
                        if let bodyText {
                            Text(bodyText)
                                .appearanceText(m.body)
                                .foregroundStyle(context.colors.primaryText)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .padding(.vertical, 9)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    Rectangle().fill(context.colors.border).frame(height: 1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}
#endif
