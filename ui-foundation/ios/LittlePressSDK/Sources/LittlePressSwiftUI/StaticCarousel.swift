#if canImport(UIKit)
import SwiftUI
import UIKit
import LittlePressSurfaceSpec

/// `lp.pager` as a carousel, with the numbers and words Web (`Carousel.tsx`) and Compose use
/// (`ui-foundation/surface/contracts/fixtures/renderer/carousel.json` `expect`).
enum StaticCarousel {
    static let label = "Carousel"
    static let roleDescription = "carousel"
    static let previous = "Previous item"
    static let next = "Next item"
    static func itemLabel(_ index: Int, of count: Int) -> String { "Item \(index) of \(count)" }
    /// `gap` tokens in points, as `lp.stack` spaces its children; `sm` when absent.
    static let gaps: [String: CGFloat] = ["xs": 6, "sm": 10, "md": 16, "lg": 24]
    /// No item is narrower than this; a narrow carousel shows fewer items side by side.
    static let minItemWidth: CGFloat = 160
    /// The share of the width the next item peeks into when more items follow.
    static let peek: CGFloat = 0.1

    static func gap(_ value: Any?) -> CGFloat { gaps[value as? String ?? ""] ?? gaps["sm"]! }

    static func visibleItems(_ value: Any?) -> Int {
        let number = (value as? NSNumber)?.intValue ?? 1
        return number == 2 || number == 3 ? number : 1
    }

    struct Layout: Equatable {
        let perView: Int
        let itemWidth: CGFloat
        let peeking: Bool
    }

    /// How many items fit side by side in `width`, and how wide each is. With more items than fit,
    /// the row leaves `peek` of the width for the next one; with all of them in view, they share
    /// the width. An item first takes `minItemWidth` (or the whole width, when the row is narrower):
    /// the next item peeks only into the room beyond that.
    static func layout(width: CGFloat, gap: CGFloat, visibleItems: Int, count: Int) -> Layout {
        let wanted = max(1, min(visibleItems, count))
        func fits(_ perView: Int) -> CGFloat {
            let room = count > perView
                ? width * (1 - peek) - gap * CGFloat(perView)
                : width - gap * CGFloat(perView - 1)
            return max(0, room / CGFloat(perView))
        }
        var perView = wanted
        while perView > 1 && fits(perView) < minItemWidth { perView -= 1 }
        let itemWidth = perView == 1 ? max(fits(1), min(minItemWidth, width)) : fits(perView)
        return Layout(perView: perView, itemWidth: itemWidth, peeking: count > perView)
    }

    /// The first item in view at `offset`, given one item and its gap take `step`. At the end of
    /// the row the last items are in view, even where they cannot snap to the start.
    static func index(offset: CGFloat, maxOffset: CGFloat, step: CGFloat, count: Int, perView: Int) -> Int {
        guard count > 0, step > 0 else { return 0 }
        let nearest = Int((offset / step).rounded())
        if maxOffset > 0 && offset >= maxOffset - 1 {
            return max(0, min(count - 1, max(nearest, count - perView)))
        }
        return max(0, min(count - 1, nearest))
    }

    /// The pager's items: every child that is not hidden.
    static func items(_ node: StaticNode) -> [StaticNode] { node.children.filter { !isExplicitlyHidden($0.props) } }
}

/// Told the name of the image VoiceOver focus goes back to when its viewer closes; tests listen here.
@MainActor enum StaticImagePreviewFocus {
    static var returned: (String) -> Void = { _ in }
}

/// Where a move the arrows asked for is said to VoiceOver; tests listen here.
@MainActor enum StaticCarouselAnnouncer {
    static var announce: (String) -> Void = { UIAccessibility.post(notification: .announcement, argument: $0) }
}

/// The scroll position the count and arrows follow.
private struct CarouselScroll: Equatable {
    var offset: CGFloat = 0
    var maxOffset: CGFloat = 0
    var width: CGFloat = 0
}

/// One row that scrolls sideways and snaps to an item, the next item peeking at the edge, and
/// below it "i / n" between previous and next buttons. Every item stays in the row, so VoiceOver
/// moving to an item off screen scrolls it into view and nothing is trapped behind a swipe.
/// While the answer streams, or in a read-only preview, the buttons do nothing.
@available(iOS 18.0, *)
@MainActor struct StaticCarouselView: View {
    let items: [StaticNode]
    let label: String
    let gap: CGFloat
    let visibleItems: Int
    let showArrows: Bool
    let locked: Bool
    let minTouch: CGFloat
    let countFont: Font
    let colors: StaticPreviewColors
    let reduceMotion: Bool
    let render: (StaticNode) -> AnyView
    @State private var scroll = CarouselScroll()
    /// The carousel's width, measured whether or not its row scrolls.
    @State private var width: CGFloat = 0
    /// The item first in view: the buttons set it, and a swipe moves it.
    @State private var position: String?
    /// A move the buttons asked for, announced once the count has followed it there.
    @State private var announcing = false

    private var count: Int { items.count }
    private var layout: StaticCarousel.Layout {
        StaticCarousel.layout(width: width, gap: gap, visibleItems: visibleItems, count: count)
    }
    private var index: Int {
        StaticCarousel.index(offset: scroll.offset, maxOffset: scroll.maxOffset, step: layout.itemWidth + gap,
                             count: count, perView: layout.perView)
    }
    private var atEnd: Bool { scroll.maxOffset <= 1 || scroll.offset >= scroll.maxOffset - 1 }
    /// With every item in view nothing scrolls: no count, no arrows, nothing to announce.
    private var scrolls: Bool { layout.peeking }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            // With every item in view nothing scrolls, so the items sit in a plain row.
            if scrolls { row } else { still }
            if scrolls { controls }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(label)
        // Which item is first in view, as the count below says it to the eye.
        .accessibilityValue(scrolls ? StaticCarousel.itemLabel(index + 1, of: count) : "")
        // Announced from where the row is, as the count shows it: at the end of a row of two or
        // three in view, the first of them.
        .onChange(of: index) { _, now in
            guard announcing else { return }
            announcing = false
            StaticCarouselAnnouncer.announce(StaticCarousel.itemLabel(now + 1, of: count))
        }
        .accessibilityHint(StaticCarousel.roleDescription)
    }

    private func item(_ place: Int, _ node: StaticNode) -> some View {
        render(node)
            .frame(maxHeight: .infinity, alignment: .top)
            .accessibilityElement(children: .contain)
            .accessibilityLabel(StaticCarousel.itemLabel(place + 1, of: count))
    }

    /// Every item in view: each takes its share of the width, and the cards line up.
    private var still: some View {
        HStack(alignment: .top, spacing: gap) {
            ForEach(Array(items.enumerated()), id: \.element.id) { place, node in
                item(place, node).frame(width: layout.itemWidth)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private var row: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(alignment: .top, spacing: gap) {
                ForEach(Array(items.enumerated()), id: \.element.id) { place, item in
                    render(item)
                        .frame(maxHeight: .infinity, alignment: .top)
                        .containerRelativeFrame(.horizontal) { length, _ in
                            StaticCarousel.layout(width: length, gap: gap, visibleItems: visibleItems, count: count).itemWidth
                        }
                        .accessibilityElement(children: .contain)
                        .accessibilityLabel(StaticCarousel.itemLabel(place + 1, of: count))
                        .id(item.id)
                }
            }
            // Every item takes the height of the tallest, so the cards of one carousel line up.
            .fixedSize(horizontal: false, vertical: true)
            .scrollTargetLayout()
        }
        .scrollTargetBehavior(.viewAligned)
        .scrollPosition(id: $position, anchor: .leading)
        .onScrollGeometryChange(for: CarouselScroll.self) { geometry in
            CarouselScroll(offset: geometry.contentOffset.x + geometry.contentInsets.leading,
                           maxOffset: max(0, geometry.contentSize.width - geometry.containerSize.width),
                           width: geometry.containerSize.width)
        } action: { _, new in
            scroll = new
        }
    }

    @ViewBuilder private var controls: some View {
        HStack(spacing: 4) {
            Spacer(minLength: 0)
            if showArrows { arrow("chevron-left", StaticCarousel.previous, disabled: locked || index == 0) { go(index - 1) } }
            // Each item says its own place; the count is for the eye only, as on Web.
            Text("\(index + 1) / \(count)")
                .font(countFont).monospacedDigit()
                .foregroundStyle(colors.secondaryText)
                .accessibilityHidden(true)
            if showArrows { arrow("chevron-right", StaticCarousel.next, disabled: locked || atEnd) { go(index + 1) } }
            Spacer(minLength: 0)
        }
    }

    private func arrow(_ icon: String, _ name: String, disabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            (LucideIcon(icon, size: 18) ?? LucideIcon("chevron-right", size: 18))
                .foregroundStyle(colors.primaryText)
                .frame(width: minTouch, height: minTouch)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .opacity(disabled ? 0.35 : 1)
        .accessibilityLabel(name)
    }

    private func go(_ target: Int) {
        guard !locked, count > 0 else { return }
        let next = max(0, min(count - 1, target))
        let id = items[next].id
        // Already there, nothing moves and nothing is announced.
        guard next != index else { return }
        announcing = true
        if reduceMotion { position = id } else { withAnimation(.easeInOut(duration: 0.3)) { position = id } }
    }
}

/// The words of the image viewer, as Web's `ImagePreview.tsx` says them.
enum StaticImagePreview {
    static let open = "Open preview"
    static let close = "Close preview"
    /// The name of a tappable image with neither alt text nor a caption.
    static let action = "Open image"
    /// What a tappable image is called: its alt text, else its caption, else `action`.
    static func name(alt: String?, caption: String?) -> String {
        for words in [alt, caption] {
            let trimmed = words?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if !trimmed.isEmpty { return trimmed }
        }
        return action
    }
    /// The words under the image in the viewer: its caption, or else its alt text.
    static func text(alt: String, caption: String?) -> String {
        let trimmed = caption?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? alt.trimmingCharacters(in: .whitespacesAndNewlines) : trimmed
    }
}

/// An `lp.image` that answers a tap: `preview` opens the viewer below, `tapAction` runs its action
/// (a Host event from an answer). Only an interactive surface offers either; while the answer
/// streams the image is a disabled button. When the viewer closes, VoiceOver returns to the image.
@available(iOS 18.0, *)
@MainActor struct StaticTappableImage<Content: View>: View {
    enum Tap { case preview, action }
    let tap: Tap
    let alt: String
    let caption: String?
    let url: String?
    let images: [String: UIImage]
    let loader: (any WidgetImageLoader)?
    var resolvedImage: UIImage? = nil
    let enabled: Bool
    /// With Reduce Motion (the system's or the Host's), the viewer appears and goes without sliding.
    let reduceMotion: Bool
    let activate: () -> Void
    @ViewBuilder let content: Content
    @State private var open = false
    @AccessibilityFocusState private var focused: Bool

    private func show(_ shown: Bool) {
        var transaction = Transaction()
        transaction.disablesAnimations = reduceMotion
        withTransaction(transaction) { open = shown }
    }

    var body: some View {
        Button {
            if tap == .preview { show(true) } else { activate() }
        } label: { content.contentShape(Rectangle()) }
            .buttonStyle(.plain)
            .disabled(!enabled)
            // Never nameless: an answer requires alt text or a caption, and anything else gets a default.
            .accessibilityLabel(StaticImagePreview.name(alt: alt, caption: caption))
            .accessibilityAddTraits(.isImage)
            .accessibilityHint(tap == .preview ? StaticImagePreview.open : "")
            .accessibilityFocused($focused)
            .fullScreenCover(isPresented: $open, onDismiss: {
                // Back to the image the viewer opened from.
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                    focused = true
                    StaticImagePreviewFocus.returned(StaticImagePreview.name(alt: alt, caption: caption))
                }
            }) {
                StaticImageViewer(alt: alt, caption: caption, url: url, images: images, loader: loader, resolvedImage: resolvedImage) { show(false) }
            }
    }
}

/// The full-screen viewer: the whole image on black, its caption (or alt text) under it, and a
/// close button. The VoiceOver escape gesture closes it too.
@available(iOS 18.0, *)
@MainActor struct StaticImageViewer: View {
    let alt: String
    let caption: String?
    let url: String?
    let images: [String: UIImage]
    let loader: (any WidgetImageLoader)?
    var resolvedImage: UIImage? = nil
    /// Closes the viewer as its presenter asked to (with or without the slide).
    let close: () -> Void
    @Environment(\.dismiss) private var dismiss

    private func finish() {
        close()
        dismiss()
    }

    var body: some View {
        let words = StaticImagePreview.text(alt: alt, caption: caption)
        ZStack(alignment: .topTrailing) {
            Color.black.ignoresSafeArea()
            VStack(spacing: 12) {
                Group {
                    if let resolvedImage {
                        Image(uiImage: resolvedImage)
                            .resizable()
                            .aspectRatio(contentMode: .fit)
                    } else {
                        WidgetMediaImage(url: url, images: images, loader: loader, alt: alt, thumbnail: false, fit: true)
                    }
                }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(StaticImagePreview.name(alt: alt, caption: caption))
                    .accessibilityAddTraits(.isImage)
                if !words.isEmpty {
                    Text(words).font(.body).foregroundStyle(.white).multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityHidden(words == alt)
                }
            }
            .padding(.horizontal, 16).padding(.top, 60).padding(.bottom, 24)
            Button(action: finish) {
                (LucideIcon("x", size: 20) ?? LucideIcon("chevron-left", size: 20))
                    .foregroundStyle(.white)
                    .frame(width: 44, height: 44)
                    .background(Circle().fill(Color.white.opacity(0.16)))
            }
            .buttonStyle(.plain)
            .padding(12)
            .accessibilityLabel(StaticImagePreview.close)
        }
        .environment(\.colorScheme, .dark)
        .accessibilityAction(.escape, finish)
    }
}
#endif
