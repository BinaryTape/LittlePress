import Foundation
import LittlePressSurfaceSpec
#if canImport(UIKit)
import SwiftUI
import UIKit
#endif

/// Maximum rows drawn by a diverging bar chart, matching Web `renderDivergingBarChart`.
let divergingMaxPairs = 6

struct DivergingBarRow: Equatable {
    let label: String
    let left: Double
    let right: Double
    let leftFraction: Double
    let rightFraction: Double
}

struct DivergingBarModel: Equatable {
    let leftPole: String
    let rightPole: String
    let maximum: Double
    let rows: [DivergingBarRow]
}

struct AtlasMediaSpec: Equatable {
    let url: String?
    let alt: String?
    let caption: String?
    let credit: String?
}

func firstNonEmptyText(_ props: Record, _ keys: String...) -> String? {
    for key in keys {
        if let value = atlasText(props, key), !value.isEmpty { return value }
    }
    return nil
}

func firstFiniteNumber(_ props: Record, _ keys: String...) -> Double? {
    for key in keys {
        if let value = chartNumber(props, key) { return value }
    }
    return nil
}

func readAtlasMedia(_ props: Record) -> AtlasMediaSpec? {
    readAtlasMediaValue(props["cover"] ?? props["media"] ?? props["image"])
}

func readAtlasMediaValue(_ raw: Any?) -> AtlasMediaSpec? {
    if let url = raw as? String {
        return url.isEmpty ? nil : AtlasMediaSpec(url: url, alt: nil, caption: nil, credit: nil)
    }
    guard let obj = raw as? Record else { return nil }
    let url = firstNonEmptyText(obj, "url", "src")
    let alt = firstNonEmptyText(obj, "alt")
    let caption = firstNonEmptyText(obj, "caption")
    let credit = firstNonEmptyText(obj, "credit")
    guard url != nil || alt != nil || caption != nil else { return nil }
    return AtlasMediaSpec(url: url, alt: alt, caption: caption, credit: credit)
}

func readDivergingBarModel(_ props: Record) -> DivergingBarModel? {
    let rawPairs: [Record]
    if let items = props["items"] as? [Record], !items.isEmpty {
        rawPairs = Array(items.prefix(divergingMaxPairs))
    } else if let pairs = props["pairs"] as? [Record], !pairs.isEmpty {
        rawPairs = Array(pairs.prefix(divergingMaxPairs))
    } else {
        return nil
    }
    let poles = props["poles"] as? Record ?? [:]
    let leftPole = firstNonEmptyText(poles, "left", "negative") ?? "Left"
    let rightPole = firstNonEmptyText(poles, "right", "positive") ?? "Right"
    let parsed: [(String, Double, Double)] = rawPairs.enumerated().map { index, pair in
        let label = firstNonEmptyText(pair, "label", "name") ?? "Pair \(index + 1)"
        let left = firstFiniteNumber(pair, "left") ?? 0
        let right = firstFiniteNumber(pair, "right") ?? 0
        return (label, left, right)
    }
    let maximum = max(1.0, parsed.map { max($0.1, $0.2) }.max() ?? 1.0)
    let rows = parsed.map { label, left, right in
        DivergingBarRow(
            label: label,
            left: left,
            right: right,
            leftFraction: min(max(left / maximum, 0), 1),
            rightFraction: min(max(right / maximum, 0), 1)
        )
    }
    return DivergingBarModel(leftPole: leftPole, rightPole: rightPole, maximum: maximum, rows: rows)
}

#if canImport(UIKit)
/// Dynamic Type + Host appearance text styles shared across Atlas SwiftUI views.
@available(iOS 18.0, *)
struct AtlasScaledMetrics {
    let appearance: ResolvedAppearance?
    let titleSize: CGFloat
    let headingSize: CGFloat
    let bodySize: CGFloat
    let buttonSize: CGFloat
    let captionSize: CGFloat
    let labelSize: CGFloat
    let countdownSize: CGFloat

    var title: AppearanceText.Style { AppearanceText(appearance, scaled: titleSize, base: 21).fixed(weight: 500) }
    var heading: AppearanceText.Style { AppearanceText(appearance, scaled: headingSize, base: 18).role(.titleSmall, weight: 500) }
    var priceNow: AppearanceText.Style { AppearanceText(appearance, scaled: headingSize, base: 18).role(.titleSmall, weight: 700) }
    var body: AppearanceText.Style { AppearanceText(appearance, scaled: bodySize, base: 15).role(.bodyMedium, weight: 400) }
    var priceWas: AppearanceText.Style { AppearanceText(appearance, scaled: buttonSize, base: 14).fixed(weight: 400) }
    var button: AppearanceText.Style { AppearanceText(appearance, scaled: buttonSize, base: 14).role(.labelLarge, weight: 500) }
    var caption: AppearanceText.Style { AppearanceText(appearance, scaled: captionSize, base: 12).fixed(weight: 500) }
    var captionBold: AppearanceText.Style { AppearanceText(appearance, scaled: captionSize, base: 12).fixed(weight: 700) }
    var label: AppearanceText.Style { AppearanceText(appearance, scaled: labelSize, base: 12).role(.labelSmall, weight: 500) }
    var countdownFont: Font {
        let style = AppearanceText(appearance, scaled: countdownSize, base: 28).fixed(weight: 700)
        return .system(size: style.size, weight: .bold, design: .monospaced)
    }
    var isLarge: Bool {
        isLargeText(hostScale: appearance?.textScale ?? 1.0, dynamicTypeFactor: Double(bodySize / 15))
    }
}

@available(iOS 18.0, *)
@MainActor
struct AtlasFallbackView<Degraded: View>: View {
    let node: StaticNode
    let colors: StaticPreviewColors
    let surfaceRadius: CGFloat
    let appearance: ResolvedAppearance?
    let degraded: (() -> Degraded)?

    @ScaledMetric(relativeTo: .body) private var bodySize: CGFloat = 15
    @ScaledMetric(relativeTo: .caption) private var captionSize: CGFloat = 12
    @ScaledMetric(relativeTo: .caption2) private var labelSize: CGFloat = 12

    init(
        node: StaticNode,
        colors: StaticPreviewColors,
        surfaceRadius: CGFloat,
        appearance: ResolvedAppearance? = nil,
        degraded: (() -> Degraded)?
    ) {
        self.node = node
        self.colors = colors
        self.surfaceRadius = surfaceRadius
        self.appearance = appearance
        self.degraded = degraded
    }

    var body: some View {
        let fallback = node.props["fallback"] as? Record
        let strategy = fallback?["strategy"] as? String
        switch strategy {
        case "hide":
            EmptyView()
        case "replace_with_text":
            let bodyStyle = AppearanceText(appearance, scaled: bodySize, base: 15).role(.bodyMedium)
            HStack(alignment: .top, spacing: 12) {
                Rectangle().fill(colors.border).frame(width: 2, height: 20)
                Text(atlasText(fallback ?? [:], "text") ?? "Content unavailable.")
                    .appearanceText(bodyStyle)
                    .foregroundStyle(colors.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        case "render_degraded":
            if let degraded { degraded() } else { emptyBox }
        default:
            emptyBox
        }
    }

    private var emptyBox: some View {
        let labelStyle = AppearanceText(appearance, scaled: labelSize, base: 12).role(.labelSmall, weight: 500)
        let captionStyle = AppearanceText(appearance, scaled: captionSize, base: 12).fixed(weight: 400)
        return VStack(alignment: .leading, spacing: 4) {
            Text("NO BOUND CONTENT")
                .appearanceText(labelStyle)
                .foregroundStyle(colors.secondaryText)
            Text("\(node.component) · \(node.id)")
                .appearanceText(captionStyle)
                .foregroundStyle(colors.secondaryText)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(colors.mutedSurface)
        .clipShape(RoundedRectangle(cornerRadius: surfaceRadius))
        .overlay { RoundedRectangle(cornerRadius: surfaceRadius).stroke(colors.border) }
    }
}

@available(iOS 18.0, *)
@MainActor
struct AtlasActionButton: View {
    let label: String
    let node: StaticNode
    let actionKey: String?
    let context: StaticRenderContext
    var intent: String = "accent"
    var fullWidth: Bool = false

    @ScaledMetric(relativeTo: .subheadline) private var buttonSize: CGFloat = 14

    var body: some View {
        let outlined = intent == "ghost" || intent == "danger"
        let background: Color = outlined ? .clear : (intent == "accent" ? context.colors.accent : context.colors.actionBackground)
        let foreground: Color = intent == "ghost" ? context.colors.primaryText
            : (intent == "accent" ? context.colors.onAccent : context.colors.actionText)
        let strokeColor: Color = intent == "ghost" ? context.colors.border : .clear
        let enabled = context.interactive
            && actionKey != nil
            && context.actionAvailable(node, actionKey: actionKey!)
            && !context.actionBlocked(node, actionKey: actionKey!)
        let radius = CGFloat(radiusFor(.control, 7, context.appearance))
        let minTouch = CGFloat(minTouchFor(44, context.appearance))
        let style = AppearanceText(context.appearance, scaled: buttonSize, base: 14).role(.labelLarge, weight: 500)
        Button {
            if let actionKey { context.dispatchAction(node, actionKey: actionKey) }
        } label: {
            Text(label)
                .appearanceText(style)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.vertical, outlined ? 10 : 11)
                .padding(.horizontal, outlined ? 16 : 17)
                .frame(minWidth: minTouch, maxWidth: fullWidth ? .infinity : nil, minHeight: minTouch)
                .foregroundStyle(foreground)
                .background(background)
                .clipShape(RoundedRectangle(cornerRadius: radius))
                .overlay { RoundedRectangle(cornerRadius: radius).stroke(strokeColor) }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityValue(context.interactive ? "" : "Read only preview")
        .disabled(!enabled)
    }
}

@available(iOS 18.0, *)
struct AtlasPill: View {
    let text: String
    var accent: Bool = false
    let colors: StaticPreviewColors
    let radius: CGFloat
    var appearance: ResolvedAppearance? = nil

    @ScaledMetric(relativeTo: .caption2) private var labelSize: CGFloat = 12

    var body: some View {
        let style = AppearanceText(appearance, scaled: labelSize, base: 12).role(.labelSmall, weight: 500)
        Text(text)
            .appearanceText(style)
            .fixedSize(horizontal: false, vertical: true)
            .foregroundStyle(accent ? colors.accent : colors.secondaryText)
            .padding(.horizontal, 9)
            .padding(.vertical, 5)
            .background(accent ? colors.accentContainer : .clear)
            .clipShape(RoundedRectangle(cornerRadius: radius))
            .overlay {
                RoundedRectangle(cornerRadius: radius)
                    .stroke(accent ? Color.clear : colors.border)
            }
    }
}

@available(iOS 18.0, *)
@MainActor
struct AtlasMediaView: View {
    let media: AtlasMediaSpec
    let ratio: CGFloat
    let context: StaticRenderContext

    @ScaledMetric(relativeTo: .caption) private var captionSize: CGFloat = 12

    var body: some View {
        let radius = CGFloat(radiusFor(.surface, 8, context.appearance))
        let altText = media.alt ?? "Media placeholder"
        let captionStyle = AppearanceText(context.appearance, scaled: captionSize, base: 12).fixed(weight: 500)
        Group {
            if let url = media.url, !url.isEmpty {
                WidgetMediaImage(
                    url: url,
                    images: context.images,
                    loader: context.imageLoader,
                    alt: altText,
                    thumbnail: false
                )
            } else {
                ZStack(alignment: .bottomLeading) {
                    context.colors.mutedSurface
                    Text(altText)
                        .appearanceText(captionStyle)
                        .foregroundStyle(context.colors.secondaryText)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(10)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(media.alt ?? "Media")
            }
        }
        .aspectRatio(ratio, contentMode: .fit)
        .frame(maxWidth: .infinity)
        .clipped()
        .clipShape(RoundedRectangle(cornerRadius: radius))
        .overlay {
            if media.url == nil || media.url?.isEmpty == true {
                RoundedRectangle(cornerRadius: radius).stroke(context.colors.border)
            }
        }
    }
}

@available(iOS 18.0, *)
@MainActor
struct DivergingBarsView: View {
    let node: StaticNode
    let model: DivergingBarModel
    let colors: StaticPreviewColors
    let appearance: ResolvedAppearance?

    @ScaledMetric(relativeTo: .title2) private var titleSize: CGFloat = 21
    @ScaledMetric(relativeTo: .caption) private var captionSize: CGFloat = 12
    @ScaledMetric(relativeTo: .caption2) private var labelSize: CGFloat = 12

    var body: some View {
        let titleStyle = AppearanceText(appearance, scaled: titleSize, base: 21).fixed(weight: 500)
        let captionStyle = AppearanceText(appearance, scaled: captionSize, base: 12).fixed(weight: 500)
        let valueStyle = AppearanceText(appearance, scaled: captionSize, base: 12).fixed(weight: 700)
        let kickerStyle = AppearanceText(appearance, scaled: labelSize, base: 12).role(.labelSmall, weight: 500)
        VStack(alignment: .leading, spacing: 8) {
            if let kicker = atlasText(node.props, "kicker") {
                Text(kicker.uppercased())
                    .appearanceText(kickerStyle)
                    .foregroundStyle(colors.accent)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let title = headingText(title: atlasText(node.props, "title"), heading: atlasText(node.props, "heading"), headline: nil) {
                Text(title)
                    .appearanceText(titleStyle)
                    .foregroundStyle(colors.primaryText)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
            }
            if let unit = atlasText(node.props, "unit") {
                Text(unit)
                    .appearanceText(captionStyle)
                    .foregroundStyle(colors.secondaryText)
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
            HStack(spacing: 12) {
                Text(model.leftPole)
                    .appearanceText(captionStyle)
                    .foregroundStyle(colors.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                Text(model.rightPole)
                    .appearanceText(captionStyle)
                    .foregroundStyle(colors.secondaryText)
                    .multilineTextAlignment(.trailing)
                    .fixedSize(horizontal: false, vertical: true)
            }
            VStack(spacing: 6) {
                ForEach(Array(model.rows.enumerated()), id: \.offset) { _, row in
                    let leftText = formatValue(row.left)
                    let rightText = formatValue(row.right)
                    HStack(alignment: .center, spacing: 7) {
                        HStack(spacing: 4) {
                            GeometryReader { geo in
                                HStack(spacing: 0) {
                                    Spacer(minLength: 0)
                                    if row.leftFraction > 0 {
                                        Rectangle()
                                            .fill(colors.secondaryText)
                                            .frame(width: max(2, geo.size.width * row.leftFraction), height: 8)
                                    }
                                }
                                .frame(maxHeight: .infinity, alignment: .center)
                            }
                            .frame(height: max(14, valueStyle.size + 2))
                            Text(leftText)
                                .font(valueStyle.font.monospacedDigit())
                                .foregroundStyle(colors.primaryText)
                                .fixedSize()
                        }
                        .frame(maxWidth: .infinity)

                        Text(row.label.uppercased())
                            .appearanceText(captionStyle)
                            .foregroundStyle(colors.secondaryText)
                            .multilineTextAlignment(.center)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(minWidth: 54, maxWidth: 96)

                        GeometryReader { geo in
                            let barMax = max(16, geo.size.width - max(30, valueStyle.size * 2.5))
                            HStack(spacing: 4) {
                                if row.rightFraction > 0 {
                                    Rectangle()
                                        .fill(colors.accent)
                                        .frame(width: max(2, barMax * row.rightFraction), height: 8)
                                }
                                Text(rightText)
                                    .font(valueStyle.font.monospacedDigit())
                                    .foregroundStyle(colors.primaryText)
                                    .fixedSize()
                                Spacer(minLength: 0)
                            }
                            .frame(maxHeight: .infinity, alignment: .leading)
                        }
                        .frame(height: max(16, valueStyle.size + 4))
                        .frame(maxWidth: .infinity)
                    }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("\(row.label): \(model.leftPole) \(leftText), \(model.rightPole) \(rightText)")
                }
            }
            if let caption = atlasText(node.props, "caption") {
                Text(caption)
                    .appearanceText(captionStyle)
                    .foregroundStyle(colors.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
#endif
