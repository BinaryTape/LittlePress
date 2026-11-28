import Foundation
import LittlePressSurfaceSpec
#if canImport(UIKit)
import SwiftUI
import UIKit
#endif

#if canImport(UIKit)
@available(iOS 18.0, *)
@MainActor
struct StoryEndCardView: View {
    let node: StaticNode
    let context: StaticRenderContext

    @ScaledMetric(relativeTo: .title2) private var titleSize: CGFloat = 21
    @ScaledMetric(relativeTo: .headline) private var headingSize: CGFloat = 18
    @ScaledMetric(relativeTo: .body) private var bodySize: CGFloat = 15
    @ScaledMetric(relativeTo: .subheadline) private var buttonSize: CGFloat = 14
    @ScaledMetric(relativeTo: .caption) private var captionSize: CGFloat = 12
    @ScaledMetric(relativeTo: .caption2) private var labelSize: CGFloat = 12
    @ScaledMetric(relativeTo: .title) private var statSize: CGFloat = 28

    private var metrics: AtlasScaledMetrics {
        AtlasScaledMetrics(
            appearance: context.appearance,
            titleSize: titleSize,
            headingSize: headingSize,
            bodySize: bodySize,
            buttonSize: buttonSize,
            captionSize: captionSize,
            labelSize: labelSize,
            countdownSize: statSize
        )
    }

    var body: some View {
        let surfaceRadius = CGFloat(radiusFor(.surface, 8, context.appearance))
        let headline = firstNonEmptyText(node.props, "headline")
        let result = firstNonEmptyText(node.props, "result")
        let body = firstNonEmptyText(node.props, "body")
        if headline == nil && result == nil && body == nil {
            AtlasFallbackView<EmptyView>(node: node, colors: context.colors, surfaceRadius: surfaceRadius, appearance: context.appearance, degraded: nil)
        } else {
            let label = firstNonEmptyText(node.props, "label") ?? "Share"
            let intent = (node.props["intent"] as? String) ?? "accent"
            let shareKey = context.resolveActionKey(node, keys: ["shareAction"])
            let replayKey = context.resolveActionKey(node, keys: ["replayAction"])
            let m = metrics
            let statStyle = AppearanceText(context.appearance, scaled: statSize, base: 28).fixed(weight: 700)

            VStack(alignment: .center, spacing: 12) {
                if let headline {
                    Text(headline)
                        .appearanceText(m.title)
                        .foregroundStyle(context.colors.primaryText)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                }
                if let result {
                    Text(result)
                        .appearanceText(statStyle)
                        .foregroundStyle(context.colors.accent)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let body {
                    Text(body)
                        .appearanceText(m.body)
                        .foregroundStyle(context.colors.primaryText)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Group {
                    if m.isLarge {
                        VStack(spacing: 8) {
                            AtlasActionButton(label: label, node: node, actionKey: shareKey, context: context, intent: intent)
                            if let replayKey {
                                AtlasActionButton(label: "Read again", node: node, actionKey: replayKey, context: context, intent: "ghost")
                            }
                        }
                    } else {
                        HStack(spacing: 8) {
                            AtlasActionButton(label: label, node: node, actionKey: shareKey, context: context, intent: intent)
                            if let replayKey {
                                AtlasActionButton(label: "Read again", node: node, actionKey: replayKey, context: context, intent: "ghost")
                            }
                        }
                    }
                }
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 24)
            .frame(maxWidth: .infinity, alignment: .center)
            .background(context.colors.surface)
            .clipShape(RoundedRectangle(cornerRadius: surfaceRadius))
            .overlay { RoundedRectangle(cornerRadius: surfaceRadius).stroke(context.colors.border) }
        }
    }
}

@available(iOS 18.0, *)
@MainActor
struct ShareCtaView: View {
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
        let kicker = firstNonEmptyText(node.props, "kicker")
        let title = firstNonEmptyText(node.props, "title", "headline")
        let note = firstNonEmptyText(node.props, "note", "body", "caption")
        let label = firstNonEmptyText(node.props, "label") ?? "Share"
        let intent = (node.props["intent"] as? String) ?? "accent"
        let shareKey = context.resolveActionKey(node, keys: ["shareAction"])
        if title == nil && shareKey == nil {
            AtlasFallbackView<EmptyView>(node: node, colors: context.colors, surfaceRadius: surfaceRadius, appearance: context.appearance, degraded: nil)
        } else {
            let m = metrics
            VStack(alignment: .center, spacing: 12) {
                if let kicker {
                    Text(kicker.uppercased())
                        .appearanceText(m.label)
                        .foregroundStyle(context.colors.accent)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let title {
                    Text(title)
                        .appearanceText(m.title)
                        .foregroundStyle(context.colors.primaryText)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                }
                if let note {
                    Text(note)
                        .appearanceText(m.caption)
                        .foregroundStyle(context.colors.secondaryText)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
                AtlasActionButton(label: label, node: node, actionKey: shareKey, context: context, intent: intent)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 24)
            .frame(maxWidth: .infinity, alignment: .center)
            .background(context.colors.surface)
            .clipShape(RoundedRectangle(cornerRadius: surfaceRadius))
            .overlay { RoundedRectangle(cornerRadius: surfaceRadius).stroke(context.colors.border) }
        }
    }
}
#endif
