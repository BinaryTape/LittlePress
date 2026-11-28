#if os(iOS)
import Foundation
import SwiftUI
import UIKit

enum AegisConfirmationAnswer {
    /// `failed`: the Host's own confirmation threw.
    case confirmed, cancelled, expired, revoked, failed
}

/// One confirmation the SDK shows outside the program frame. Only the panel's native buttons call
/// `cancel()` and `confirm()`; nothing in the WKWebView can reach this object.
@MainActor
final class AegisConfirmationPrompt: Identifiable {
    enum Content: Equatable {
        case action(AegisShownConfirmation)
        case link(URL)
    }

    let content: Content
    /// The Host draws this one through `AegisConfiguration.confirmAction`; the SDK draws nothing.
    let drawnByHost: Bool
    private var armedAt: UInt64
    /// 25 s after the panel was shown or the Host was asked, on the monotonic clock.
    let expiresAt: UInt64
    private let now: @MainActor () -> UInt64
    /// Receives exactly one answer: a button, expiry or revocation.
    var onAnswer: (@MainActor (AegisConfirmationAnswer) -> Void)?
    private(set) var answer: AegisConfirmationAnswer?
    /// Whether VoiceOver focus is on an element of the panel, as the panel reports it.
    var focusInside = false

    /// Give focus back to the program when the panel closed under it, unless the close came from
    /// pausing, backgrounding, retry or teardown.
    var returnsFocus: Bool {
        guard let answer, answer != .revoked else { return false }
        return focusInside
    }

    init(content: Content, drawnByHost: Bool = false, now: @escaping @MainActor () -> UInt64) {
        self.content = content
        self.drawnByHost = drawnByHost
        self.now = now
        let shownAt = now()
        armedAt = shownAt + AegisConfirmationLimits.armNanoseconds
        expiresAt = shownAt + AegisConfirmationLimits.expiryNanoseconds
    }

    /// The buttons appeared, inline or in a sheet: Confirm waits the full delay from here.
    func appeared() {
        armedAt = max(armedAt, now() + AegisConfirmationLimits.armNanoseconds)
    }

    func cancel() { finish(.cancelled) }

    /// A tap within the arming delay is ignored, so a tap meant for the program cannot accept it.
    func confirm() {
        guard now() >= armedAt else { return }
        finish(.confirmed)
    }

    func finish(_ answer: AegisConfirmationAnswer) {
        guard let onAnswer else { return }
        // The expiry timer may not have run yet on a busy main actor; the clock decides.
        let answer: AegisConfirmationAnswer = answer == .confirmed && now() >= expiresAt ? .expired : answer
        self.onAnswer = nil
        self.answer = answer
        onAnswer(answer)
    }
}

@available(iOS 18.0, *)
enum AegisConfirmationText {
    private static var chinese: Bool { Locale.current.language.languageCode?.identifier == "zh" }
    static var heading: String { chinese ? "需要你确认" : "Your confirmation is needed" }
    static var cancel: String { chinese ? "取消" : "Cancel" }
    static var confirm: String { chinese ? "确认" : "Confirm" }
    static var programContent: String { chinese ? "来自程序的内容" : "From the program" }
    static var openLinkTitle: String { chinese ? "打开这个链接？" : "Open this link?" }
    static var openLink: String { chinese ? "打开链接" : "Open link" }
}

/// The SDK's own look, set apart from anything the program draws: a tinted, bordered panel with its
/// own heading and a filled primary button (the same values as the Web panel).
@available(iOS 18.0, *)
enum AegisPanelColor {
    static let tint = dynamic(0xf4f4f5, 0x27272a)
    static let border = dynamic(0x3f3f46, 0xa1a1aa)
    static let ink = dynamic(0x18181b, 0xfafafa)
    static let onInk = dynamic(0xffffff, 0x18181b)
    static let quote = dynamic(0xffffff, 0x18181b)

    private static func dynamic(_ light: UInt32, _ dark: UInt32) -> Color {
        func color(_ rgb: UInt32) -> UIColor {
            UIColor(red: CGFloat(rgb >> 16 & 0xff) / 255, green: CGFloat(rgb >> 8 & 0xff) / 255,
                    blue: CGFloat(rgb & 0xff) / 255, alpha: 1)
        }
        return Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? color(dark) : color(light) })
    }
}

@available(iOS 18.0, *)
private struct AegisPanelButtonStyle: ButtonStyle {
    let primary: Bool

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: 4)
        configuration.label
            .font(.body.weight(primary ? .semibold : .regular))
            .foregroundStyle(primary ? AegisPanelColor.onInk : AegisPanelColor.ink)
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(primary ? AegisPanelColor.ink : Color.clear, in: shape)
            .overlay(shape.strokeBorder(AegisPanelColor.ink, lineWidth: 1))
            .contentShape(shape)
            .opacity(configuration.isPressed ? 0.75 : 1)
    }
}

/// Host text only, as plain `Text`; program text sits in its own quoted block. The heading, title,
/// first line and both buttons are always on screen together: inline, when they do not fit over the
/// program area the panel asks the surface for a sheet instead; in the sheet, when they still do not
/// fit, the whole panel scrolls and the buttons come after the full text.
@available(iOS 18.0, *)
struct AegisConfirmationPanel: View {
    enum Placement { case inline, sheet }
    enum Focus: Hashable { case heading, content, cancel, confirm }

    let prompt: AegisConfirmationPrompt
    let placement: Placement
    var overflow: () -> Void = {}
    @AccessibilityFocusState private var focus: Focus?
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        ViewThatFits(in: .vertical) {
            pinned
            if placement == .sheet {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        header
                        rest
                        buttonRow
                    }
                }
                .scrollIndicators(.visible)
            } else {
                Color.clear.onAppear(perform: overflow)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .foregroundStyle(AegisPanelColor.ink)
        .background(AegisPanelColor.tint, in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(AegisPanelColor.border, lineWidth: 2))
        .background {
            switch placement {
            case .inline: AegisRevealInScrollView()
            // The user sees a sheet only once it has slid in: arm Confirm from then.
            case .sheet: AegisPresentationProbe(presented: prompt.appeared)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("aegis-confirmation")
        .onChange(of: focus) { _, next in prompt.focusInside = next != nil }
        .task {
            // Start VoiceOver on the panel's heading, never on Confirm.
            try? await Task.sleep(nanoseconds: 100_000_000)
            focus = .heading
        }
    }

    private var pinned: some View {
        VStack(alignment: .leading, spacing: 12) {
            header.fixedSize(horizontal: false, vertical: true)
            if hasRest {
                // Offered whatever height is left; it does not count toward fitting.
                ScrollView { rest }
                    .frame(minHeight: 0, idealHeight: 0, maxHeight: .infinity)
                    .scrollIndicators(.visible)
                    .scrollIndicatorsFlash(onAppear: true)
                    .scrollBounceBehavior(.basedOnSize)
            } else {
                Spacer(minLength: 0)
            }
            buttonRow.fixedSize(horizontal: false, vertical: true)
        }
    }

    private var title: String {
        switch prompt.content {
        case .action(let shown): return shown.title
        case .link: return AegisConfirmationText.openLinkTitle
        }
    }

    private var hasRest: Bool {
        guard case .action(let shown) = prompt.content else { return false }
        return shown.fields.count > 1 || !shown.programText.isEmpty
    }

    /// The heading, the title and the first line, which must be visible whenever Confirm is.
    private var header: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: AegisConfirmationText.heading)
                .font(.subheadline.weight(.semibold))
                .accessibilityAddTraits(.isHeader)
                .accessibilityFocused($focus, equals: .heading)
            Text(verbatim: title)
                .font(.headline)
                .accessibilityAddTraits(.isHeader)
                .accessibilityFocused($focus, equals: .content)
            switch prompt.content {
            case .action(let shown):
                if let first = shown.fields.first { fieldLine(first) }
            case .link(let url):
                Text(verbatim: url.absoluteString)
                    .accessibilityFocused($focus, equals: .content)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var rest: some View {
        if case .action(let shown) = prompt.content {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(shown.fields.indices.dropFirst(), id: \.self) { index in
                    fieldLine(shown.fields[index])
                }
                if !shown.programText.isEmpty { programBlock(shown.programText) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func fieldLine(_ field: AegisShownConfirmation.Line) -> some View {
        Text(verbatim: "\(field.label): \(field.text)")
            .accessibilityFocused($focus, equals: .content)
    }

    private var buttonRow: some View {
        Group {
            if dynamicTypeSize.isAccessibilitySize {
                VStack(spacing: 8) { buttons }
            } else {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 12) { buttons }
                    VStack(spacing: 8) { buttons }
                }
            }
        }
        .onAppear(perform: prompt.appeared)
    }

    private func programBlock(_ lines: [AegisShownConfirmation.Line]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: AegisConfirmationText.programContent)
                .font(.subheadline.weight(.semibold))
                .accessibilityAddTraits(.isHeader)
                .accessibilityFocused($focus, equals: .content)
            ForEach(lines.indices, id: \.self) { index in
                Text(verbatim: lines[index].label).font(.subheadline.weight(.semibold))
                    .accessibilityFocused($focus, equals: .content)
                Text(verbatim: lines[index].text)
                    .accessibilityFocused($focus, equals: .content)
            }
        }
        .padding(EdgeInsets(top: 8, leading: 12, bottom: 8, trailing: 8))
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(AegisPanelColor.quote)
        .overlay(alignment: .leading) { Rectangle().fill(AegisPanelColor.border).frame(width: 3) }
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder private var buttons: some View {
        // Cancel first, the primary action last, for actions and links alike.
        Button(action: prompt.cancel) {
            Text(verbatim: AegisConfirmationText.cancel)
        }
        .buttonStyle(AegisPanelButtonStyle(primary: false))
        .keyboardShortcut(.cancelAction)
        .accessibilityFocused($focus, equals: .cancel)
        .accessibilityIdentifier("aegis-confirmation-cancel")
        Button(action: prompt.confirm) {
            Text(verbatim: prompt.content.isLink ? AegisConfirmationText.openLink : AegisConfirmationText.confirm)
        }
        .buttonStyle(AegisPanelButtonStyle(primary: true))
        .accessibilityFocused($focus, equals: .confirm)
        .accessibilityIdentifier("aegis-confirmation-confirm")
    }
}

/// Scrolls the Host's enclosing scroll view so the whole inline panel, title first, is on screen.
@available(iOS 18.0, *)
private struct AegisRevealInScrollView: UIViewRepresentable {
    func makeUIView(context: Context) -> RevealView { RevealView() }
    func updateUIView(_ view: RevealView, context: Context) {}

    final class RevealView: UIView {
        private var revealed = false

        override func layoutSubviews() {
            super.layoutSubviews()
            guard !revealed, window != nil, bounds.height > 0 else { return }
            revealed = true
            var ancestor = superview
            while let view = ancestor, !(view is UIScrollView) { ancestor = view.superview }
            guard let scroll = ancestor as? UIScrollView else { return }
            scroll.scrollRectToVisible(convert(bounds, to: scroll), animated: true)
        }
    }
}

/// Calls `presented` once the sheet holding it has finished its presentation transition, or at
/// once when there is no transition.
@available(iOS 18.0, *)
private struct AegisPresentationProbe: UIViewRepresentable {
    let presented: @MainActor () -> Void

    func makeUIView(context: Context) -> ProbeView { ProbeView(presented: presented) }
    func updateUIView(_ view: ProbeView, context: Context) {}

    final class ProbeView: UIView {
        private let presented: @MainActor () -> Void
        private var waiting = true

        init(presented: @escaping @MainActor () -> Void) {
            self.presented = presented
            super.init(frame: .zero)
        }

        required init?(coder: NSCoder) { nil }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard waiting, window != nil else { return }
            waiting = false
            // The transition is set up on this turn of the run loop; look for it on the next.
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                var responder: UIResponder? = self.next
                while let current = responder, !(current is UIViewController) { responder = current.next }
                let presented = self.presented
                if let coordinator = (responder as? UIViewController)?.transitionCoordinator {
                    coordinator.animate(alongsideTransition: nil) { _ in presented() }
                } else {
                    presented()
                }
            }
        }
    }
}

extension AegisConfirmationPrompt.Content {
    var isLink: Bool {
        if case .link = self { return true }
        return false
    }
}
#endif
