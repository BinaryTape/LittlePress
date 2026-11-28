import Foundation
import LittlePressSurfaceSpec
#if canImport(UIKit)
import SwiftUI
#endif

struct AtlasFigure {
    let media: AtlasMediaSpec?
    let caption: String?
    var credit: String? = nil
}

/// StoryCover and FeatureImage use older field spellings on some stored surfaces.
private func nonNullValue(_ value: Any?) -> Any? {
    value is NSNull ? nil : value
}

func featureFigure(_ props: Record) -> AtlasFigure {
    let media = readAtlasMediaValue(nonNullValue(props["media"]) ?? props["src"])
    let caption = firstNonEmptyText(props, "caption") ?? media?.caption
    return AtlasFigure(
        media: media.map { AtlasMediaSpec(url: $0.url, alt: $0.alt ?? firstNonEmptyText(props, "alt") ?? caption, caption: $0.caption, credit: $0.credit) },
        caption: caption,
        credit: firstNonEmptyText(props, "credit") ?? media?.credit
    )
}

func galleryFigures(_ node: StaticNode) -> [AtlasFigure] {
    records(node, keys: ["items", "images", "media"]).map { item in
        let raw = nonNullValue(item["media"]) ?? nonNullValue(item["image"]) ?? nonNullValue(item["src"]) ?? item
        let media = readAtlasMediaValue(raw)
        let caption = firstNonEmptyText(item, "caption") ?? media?.caption
        return AtlasFigure(
            media: media.map { AtlasMediaSpec(url: $0.url, alt: $0.alt ?? firstNonEmptyText(item, "alt") ?? caption, caption: $0.caption, credit: $0.credit) },
            caption: caption,
            credit: media?.credit
        )
    }
}

func mediaContentPresent(_ node: StaticNode) -> Bool? {
    switch node.component {
    case "PageHero_ArticleHeader", "PageHero_StoryCover":
        return firstNonEmptyText(node.props, "title") != nil
    case "EditorialImage_FeatureImage":
        return featureFigure(node.props).media != nil
    case "MediaGallery_MediaGallery":
        return !galleryFigures(node).isEmpty
    default:
        return nil
    }
}

#if canImport(UIKit)
@available(iOS 18.0, *)
@MainActor
private struct AtlasFigureView: View {
    let figure: AtlasFigure
    let context: StaticRenderContext
    var ratio: CGFloat = 1.5

    @ScaledMetric(relativeTo: .caption) private var captionSize: CGFloat = 12

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            if let media = figure.media, media.url != nil || media.alt != figure.caption {
                AtlasMediaView(media: media, ratio: ratio, context: context)
                    .accessibilityHidden(media.alt == nil)
            }
            if let caption = figure.caption { captionText(caption, weight: 400) }
            if let credit = figure.credit { captionText(credit, weight: 500) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func captionText(_ value: String, weight: Int) -> some View {
        Text(value)
            .appearanceText(AppearanceText(context.appearance, scaled: captionSize, base: 12).fixed(weight: weight))
            .foregroundStyle(context.colors.secondaryText)
            .fixedSize(horizontal: false, vertical: true)
    }
}

@available(iOS 18.0, *)
@MainActor
struct AtlasPageHeroView: View {
    let node: StaticNode
    let context: StaticRenderContext

    @ScaledMetric(relativeTo: .largeTitle) private var titleSize: CGFloat = 30
    @ScaledMetric(relativeTo: .body) private var bodySize: CGFloat = 16
    @ScaledMetric(relativeTo: .caption) private var captionSize: CGFloat = 12

    var body: some View {
        let radius = CGFloat(radiusFor(.surface, 12, context.appearance))
        if let title = firstNonEmptyText(node.props, "title") {
            accessible(hero(title, radius: radius), node: node)
        } else {
            AtlasFallbackView<EmptyView>(node: node, colors: context.colors, surfaceRadius: radius, appearance: context.appearance, degraded: nil)
        }
    }

    private func hero(_ title: String, radius: CGFloat) -> some View {
        let props = node.props
        let masthead = node.component == "PageHero_ArticleHeader"
        let cover = node.component == "PageHero_StoryCover"
        let raw = cover ? nonNullValue(props["art"]) ?? props["media"] : props["media"]
        let media = readAtlasMediaValue(raw)
        let figure = AtlasFigure(
            media: media.map { AtlasMediaSpec(url: $0.url, alt: $0.alt ?? $0.caption ?? title, caption: $0.caption, credit: $0.credit) },
            caption: media?.caption,
            credit: media?.credit
        )
        let subtitle = firstNonEmptyText(props, "dek")
        let action = masthead ? context.resolveActionKey(node, keys: ["playAction"])
            : cover ? context.resolveActionKey(node, keys: ["startAction", "primaryAction", "action"]) : nil
        let share = context.resolveActionKey(node, keys: ["shareAction"])
        let actionLabel = cover ? firstNonEmptyText(props, "cta") ?? "Start reading" : "Play episode"
        let shape = RoundedRectangle(cornerRadius: radius)

        return VStack(alignment: .leading, spacing: 8) {
            if figure.media != nil && cover {
                AtlasFigureView(figure: figure, context: context, ratio: 0.8)
            }
            if let kicker = firstNonEmptyText(props, "kicker") {
                text(kicker, base: 12, scaled: captionSize, weight: 500)
            }
            if masthead { Rectangle().fill(context.colors.border).frame(height: 2).accessibilityHidden(true) }
            Text(title)
                .appearanceText(AppearanceText(context.appearance, scaled: titleSize, base: 30).fixed(weight: 700))
                .foregroundStyle(context.colors.primaryText)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            if let subtitle { text(subtitle, base: 16, scaled: bodySize) }
            if masthead {
                let byline = firstNonEmptyText(props, "byline")
                let audio = firstNonEmptyText(props, "audioLabel")
                if byline != nil || audio != nil {
                    ViewThatFits(in: .horizontal) {
                        HStack { bylineAndAudio(byline, audio) }
                        VStack(alignment: .leading, spacing: 4) { bylineAndAudio(byline, audio) }
                    }
                }
                if figure.media != nil { AtlasFigureView(figure: figure, context: context) }
            }
            if action != nil || share != nil {
                if cover {
                    VStack(alignment: .leading, spacing: 8) { actions(action, share, label: actionLabel, cover: true) }
                } else {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 8) { actions(action, share, label: actionLabel, cover: false) }
                        VStack(alignment: .leading, spacing: 8) { actions(action, share, label: actionLabel, cover: false) }
                    }
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(context.colors.surface, in: shape)
        .overlay { shape.stroke(context.colors.border) }
    }

    @ViewBuilder private func actions(_ primary: String?, _ share: String?, label: String, cover: Bool) -> some View {
        if let primary {
            AtlasActionButton(label: label, node: node, actionKey: primary, context: context, fullWidth: cover)
        }
        if let share {
            AtlasActionButton(label: "Share", node: node, actionKey: share, context: context, intent: cover && primary == nil ? "accent" : "ghost")
        }
    }

    @ViewBuilder private func bylineAndAudio(_ byline: String?, _ audio: String?) -> some View {
        if let byline { text(byline, base: 12, scaled: captionSize) }
        if let audio { pill(audio) }
    }

    private func text(_ value: String, base: CGFloat, scaled: CGFloat, weight: Int = 400) -> some View {
        Text(value)
            .appearanceText(AppearanceText(context.appearance, scaled: scaled, base: base).fixed(weight: weight))
            .foregroundStyle(context.colors.secondaryText)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func pill(_ label: String, accent: Bool = false) -> some View {
        AtlasPill(text: label, accent: accent, colors: context.colors,
                  radius: CGFloat(radiusFor(.pill, 14, context.appearance)), appearance: context.appearance)
    }
}

@available(iOS 18.0, *)
@MainActor
struct AtlasFeatureImageView: View {
    let node: StaticNode
    let context: StaticRenderContext

    var body: some View {
        let figure = featureFigure(node.props)
        if figure.media != nil {
            AtlasFigureView(figure: figure, context: context)
        } else {
            AtlasFallbackView<EmptyView>(node: node, colors: context.colors,
                surfaceRadius: CGFloat(radiusFor(.surface, 8, context.appearance)),
                appearance: context.appearance, degraded: nil)
        }
    }
}

@available(iOS 18.0, *)
@MainActor
struct AtlasMediaGalleryView: View {
    let node: StaticNode
    let context: StaticRenderContext

    @State private var page = 0
    @ScaledMetric(relativeTo: .caption) private var captionSize: CGFloat = 12
    @ScaledMetric(relativeTo: .body) private var controlSize: CGFloat = 14

    var body: some View {
        let figures = galleryFigures(node)
        if figures.isEmpty {
            AtlasFallbackView<EmptyView>(node: node, colors: context.colors,
                surfaceRadius: CGFloat(radiusFor(.surface, 8, context.appearance)),
                appearance: context.appearance, degraded: nil)
        } else {
            accessible(gallery(figures), node: node)
        }
    }

    private func gallery(_ figures: [AtlasFigure]) -> some View {
        let index = min(page, figures.count - 1)
        let counterStyle = AppearanceText(context.appearance, scaled: captionSize, base: 12).fixed(weight: 400)
        return VStack(alignment: .leading, spacing: 8) {
            AtlasFigureView(figure: figures[index], context: context)
            if figures.count > 1 {
                Text("\(index + 1) / \(figures.count)")
                    .appearanceText(counterStyle)
                    .foregroundStyle(context.colors.secondaryText)
                    .accessibilityLabel("Image \(index + 1) of \(figures.count)")
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { controls(index, last: figures.count - 1) }
                    VStack(alignment: .leading, spacing: 8) { controls(index, last: figures.count - 1) }
                }
                .onChange(of: index) { _, current in
                    AccessibilityNotification.Announcement("Image \(current + 1) of \(figures.count)").post()
                }
            }
        }
    }

    @ViewBuilder private func controls(_ index: Int, last: Int) -> some View {
        control("Previous image", enabled: index > 0) { page = index - 1 }
        control("Next image", enabled: index < last) { page = index + 1 }
    }

    private func control(_ label: String, enabled: Bool, activate: @escaping () -> Void) -> some View {
        let radius = CGFloat(radiusFor(.control, 7, context.appearance))
        let touch = CGFloat(minTouchFor(44, context.appearance))
        let style = AppearanceText(context.appearance, scaled: controlSize, base: 14).role(.labelLarge, weight: 500)
        return Button(action: activate) {
            Text(label)
                .appearanceText(style)
                .foregroundStyle(enabled ? context.colors.primaryText : context.colors.secondaryText)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .frame(minWidth: touch, minHeight: touch)
                .contentShape(Rectangle())
                .overlay { RoundedRectangle(cornerRadius: radius).stroke(context.colors.border) }
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
    }
}
#endif
