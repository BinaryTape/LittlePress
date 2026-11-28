#if canImport(UIKit)
import SwiftUI
import UIKit

/// Scrolls the Host's scroll views so the view it sits behind is fully on screen, each time
/// `token` changes to a new non-nil value, and again once the keyboard has appeared while
/// `followsKeyboard` is on.
///
/// A Widget measures at its natural height and the Host owns scrolling, so the renderer has
/// no `ScrollViewReader` to call. Focus alone does not help a sighted user: VoiceOver scrolls
/// to what it focuses, and a text field scrolls itself above the keyboard, but a toggle or
/// picker at the bottom of a just-opened tab can stay behind a Host's bottom bar. This walks
/// up to every enclosing `UIScrollView` (a SwiftUI `ScrollView` is one) and moves its offset,
/// honouring `adjustedContentInset`, which includes a SwiftUI `safeAreaInset` bar and the
/// keyboard. UIKit only lifts the one-line text field itself above the keyboard; this keeps
/// the whole box and the message under it visible too.
@available(iOS 18.0, *)
struct StaticScrollIntoView: UIViewRepresentable {
    let token: String?
    let followsKeyboard: Bool

    func makeUIView(context: Context) -> StaticScrollAnchorView { StaticScrollAnchorView() }

    func updateUIView(_ view: StaticScrollAnchorView, context: Context) {
        view.followsKeyboard = followsKeyboard
        if let token { view.reveal(token: token) }
    }
}

@available(iOS 18.0, *)
final class StaticScrollAnchorView: UIView {
    /// Room left above and below the revealed field, so it does not touch the bars.
    private static let margin: CGFloat = 12
    private var revealedToken: String?
    private var keyboardObserver: NSObjectProtocol?

    var followsKeyboard = false {
        didSet {
            guard followsKeyboard != oldValue else { return }
            if followsKeyboard {
                keyboardObserver = NotificationCenter.default.addObserver(
                    forName: UIResponder.keyboardDidShowNotification, object: nil, queue: .main
                ) { [weak self] _ in
                    MainActor.assumeIsolated { self?.scrollIntoView() }
                }
            } else if let keyboardObserver {
                NotificationCenter.default.removeObserver(keyboardObserver)
                self.keyboardObserver = nil
            }
        }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        isAccessibilityElement = false
        accessibilityElementsHidden = true
    }

    required init?(coder: NSCoder) { nil }

    deinit {
        if let keyboardObserver { NotificationCenter.default.removeObserver(keyboardObserver) }
    }

    func reveal(token: String) {
        guard token != revealedToken else { return }
        revealedToken = token
        // A field in a tab that just opened for it is laid out in this same update; its final
        // frame and the scroll view's content size are known on the next turn of the run loop.
        DispatchQueue.main.async { [weak self] in self?.scrollIntoView() }
    }

    private func scrollIntoView() {
        guard window != nil else { return }
        let animated = !UIAccessibility.isReduceMotionEnabled
        var ancestor = superview
        while let current = ancestor {
            if let scroll = current as? UIScrollView { reveal(in: scroll, animated: animated) }
            ancestor = current.superview
        }
    }

    private func reveal(in scroll: UIScrollView, animated: Bool) {
        scroll.layoutIfNeeded()
        let target = convert(bounds, to: scroll).insetBy(dx: 0, dy: -Self.margin)
        let visible = scroll.bounds.inset(by: scroll.adjustedContentInset)
        guard visible.height > 0 else { return }
        var offset = scroll.contentOffset
        if target.height > visible.height || target.minY < visible.minY {
            // Too tall to fit, or above the fold: show its top, where the label is.
            offset.y += target.minY - visible.minY
        } else if target.maxY > visible.maxY {
            offset.y += target.maxY - visible.maxY
        } else {
            return
        }
        let inset = scroll.adjustedContentInset
        let lowest = -inset.top
        let highest = max(lowest, scroll.contentSize.height + inset.bottom - scroll.bounds.height)
        offset.y = min(max(offset.y, lowest), highest)
        scroll.setContentOffset(offset, animated: animated)
    }
}
#endif
