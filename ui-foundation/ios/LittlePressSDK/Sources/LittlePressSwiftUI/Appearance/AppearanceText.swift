#if canImport(UIKit)
import SwiftUI
import UIKit

/// The text a component draws, with or without a Host appearance (docs/architecture/host-appearance.md
/// §5.2). Each size starts from the value the renderer already draws: an `@ScaledMetric`, which is the
/// Web widget size with Dynamic Type applied for its text style. Dynamic Type is kept, and the Host's
/// text scale comes on top:
///
/// - a **role** (where Web reads a theme role: body, heading, dek, kicker, chips, buttons, field
///   values) takes the theme's size through the text scale curve, and the theme's weight and line height;
/// - a **fixed** size (where Web keeps a fixed size in chat widgets: display, title, captions, field
///   labels, code) grows only by how much body text grows, and gets bold text.
///
/// Without an appearance both give the renderer's own size and weight, unchanged.
struct AppearanceText {
    let appearance: ResolvedAppearance?
    /// The renderer's own size: an `@ScaledMetric` value, Dynamic Type already applied.
    let scaled: CGFloat
    /// That `@ScaledMetric`'s base, the Web size before Dynamic Type.
    let base: CGFloat

    init(_ appearance: ResolvedAppearance?, scaled: CGFloat, base: CGFloat) {
        self.appearance = appearance
        self.scaled = scaled
        self.base = base
    }

    struct Style {
        let size: CGFloat
        /// A CSS weight (400 regular, 500 medium, …).
        let weight: Int
        /// Extra space between lines for the theme's line height; nil without an appearance, where
        /// each component keeps its own spacing.
        let lineSpacing: CGFloat?

        var font: Font { .system(size: size, weight: cssFontWeight(weight)) }
        var uiFont: UIFont { .systemFont(ofSize: size, weight: uiFontWeight(weight)) }
    }

    /// Dynamic Type's factor for the text style the size is drawn relative to.
    private var dynamicType: CGFloat { base > 0 ? scaled / base : 1 }

    /// A theme role; `weight` is what the renderer draws without an appearance.
    func role(_ role: TypeRole, weight: Int = 400) -> Style {
        guard let appearance else { return Style(size: scaled, weight: weight, lineSpacing: nil) }
        let size = CGFloat(roleSizeFor(role, Double(base), appearance)) * dynamicType
        let lineHeight = CGFloat(roleLineHeightFor(role, 1.34, appearance)) * size
        return Style(size: size, weight: roleWeightFor(role, weight, appearance),
                     lineSpacing: max(0, lineHeight - UIFont.systemFont(ofSize: size).lineHeight))
    }

    /// A size Web keeps fixed in chat widgets: it grows only with the text scale, and gets bold text.
    func fixed(weight: Int = 400) -> Style {
        guard let appearance else { return Style(size: scaled, weight: weight, lineSpacing: nil) }
        return Style(size: scaled * CGFloat(textZoom(appearance)), weight: weightFor(weight, appearance), lineSpacing: nil)
    }
}

/// The UIKit weight nearest a CSS weight, for measuring text as SwiftUI draws it.
func uiFontWeight(_ weight: Int) -> UIFont.Weight {
    switch cssFontWeight(weight) {
    case .ultraLight: return .ultraLight
    case .thin: return .thin
    case .light: return .light
    case .medium: return .medium
    case .semibold: return .semibold
    case .bold: return .bold
    case .heavy: return .heavy
    case .black: return .black
    default: return .regular
    }
}

extension View {
    /// Draws `text` in `style`, with the theme's line spacing when there is one, else `fallback`.
    func appearanceText(_ style: AppearanceText.Style, lineSpacing fallback: CGFloat = 0) -> some View {
        font(style.font).lineSpacing(style.lineSpacing ?? fallback)
    }
}
#endif
