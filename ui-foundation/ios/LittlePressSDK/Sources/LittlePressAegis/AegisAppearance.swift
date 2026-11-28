import Foundation
import LittlePressSurfaceSpec

/// `aegis-quickjs-ui` only. How the program area looks: the Host's colours, text sizes, corners,
/// gaps and control sizes, as values the runtime uses directly. Sizes are CSS px (1 CSS px is
/// 1 pt). Give text sizes that already include the user's Dynamic Type setting, for example
/// `UIFontMetrics.default.scaledValue(for: 16)`; with an appearance the SDK no longer scales the
/// program's text itself.
///
/// A field out of range makes the program fail with `invalid_environment`. Colours whose text
/// contrast is below 4.5:1 (text on `bg` and on `surface`, `muted` on `bg`, `accentText` on
/// `accent`) make the runtime use its built-in look instead. See
/// docs/architecture/surface-pipeline.md. The same values as Android's `AegisAppearance`.
public struct AegisAppearance: Sendable, Equatable {
    /// Each `#RRGGBB` or `#RRGGBBAA`, already chosen for light or dark.
    public struct Colors: Sendable, Equatable {
        public var bg, surface, border, text, muted, accent, accentText, positive, danger, warning, track: String

        public init(bg: String, surface: String, border: String, text: String, muted: String, accent: String,
                    accentText: String, positive: String, danger: String, warning: String, track: String) {
            self.bg = bg; self.surface = surface; self.border = border; self.text = text; self.muted = muted
            self.accent = accent; self.accentText = accentText; self.positive = positive; self.danger = danger
            self.warning = warning; self.track = track
        }
    }

    /// Final font sizes in CSS px, 8–96 each.
    public struct Text: Sendable, Equatable {
        public var body, title, heading, caption: Double

        public init(body: Double, title: Double, heading: Double, caption: Double) {
            self.body = body; self.title = title; self.heading = heading; self.caption = caption
        }
    }

    /// Corners in CSS px, 0–999: buttons and inputs, cards, badges.
    public struct Radius: Sendable, Equatable {
        public var control, card, pill: Double

        public init(control: Double = 8, card: Double = 12, pill: Double = 999) {
            self.control = control; self.card = card; self.pill = pill
        }
    }

    /// Gaps in CSS px, 0–64: between items, inside a card, between a card's items.
    public struct Space: Sendable, Equatable {
        public var gap, cardPadding, cardGap: Double

        public init(gap: Double = 12, cardPadding: Double = 14, cardGap: Double = 10) {
            self.gap = gap; self.cardPadding = cardPadding; self.cardGap = cardGap
        }
    }

    public var colors: Colors
    public var text: Text
    public var boldText: Bool
    /// 16–128. Buttons and inputs are at least this tall; 44 is the iOS touch target.
    public var minTouchTarget: Double
    /// 16–128.
    public var controlHeight: Double
    public var radius: Radius
    public var space: Space

    public init(colors: Colors, text: Text, boldText: Bool = false, minTouchTarget: Double = 44,
                controlHeight: Double = 40, radius: Radius = Radius(), space: Space = Space()) {
        self.colors = colors
        self.text = text
        self.boldText = boldText
        self.minTouchTarget = minTouchTarget
        self.controlHeight = controlHeight
        self.radius = radius
        self.space = space
    }

    /// An appearance from its wire form (`environment.appearance`), so a Host can share one
    /// appearance between its own renderer and programs. Throws when a field is missing or has
    /// the wrong type; a number or a boolean written as a string is the wrong type.
    public init(json: [String: Any]) throws {
        func object(_ parent: [String: Any], _ key: String) throws -> [String: Any] {
            guard let value = parent[key] as? [String: Any] else { throw AegisAppearanceError.field("appearance.\(key)") }
            return value
        }
        func number(_ parent: [String: Any], _ key: String) throws -> Double {
            guard let value = parent[key] as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID(),
                  value.doubleValue.isFinite else { throw AegisAppearanceError.field("appearance.\(key)") }
            return value.doubleValue
        }
        func string(_ parent: [String: Any], _ key: String) throws -> String {
            guard let value = parent[key] as? String else { throw AegisAppearanceError.field("appearance.color.\(key)") }
            return value
        }
        let color = try object(json, "color"), text = try object(json, "text")
        let radius = try object(json, "radius"), space = try object(json, "space")
        guard let bold = json["boldText"] as? NSNumber, CFGetTypeID(bold) == CFBooleanGetTypeID() else {
            throw AegisAppearanceError.field("appearance.boldText")
        }
        self.init(
            colors: Colors(bg: try string(color, "bg"), surface: try string(color, "surface"),
                           border: try string(color, "border"), text: try string(color, "text"),
                           muted: try string(color, "muted"), accent: try string(color, "accent"),
                           accentText: try string(color, "accentText"), positive: try string(color, "positive"),
                           danger: try string(color, "danger"), warning: try string(color, "warning"),
                           track: try string(color, "track")),
            text: Text(body: try number(text, "body"), title: try number(text, "title"),
                       heading: try number(text, "heading"), caption: try number(text, "caption")),
            boldText: bold.boolValue,
            minTouchTarget: try number(json, "minTouchTarget"),
            controlHeight: try number(json, "controlHeight"),
            radius: Radius(control: try number(radius, "control"), card: try number(radius, "card"),
                           pill: try number(radius, "pill")),
            space: Space(gap: try number(space, "gap"), cardPadding: try number(space, "cardPadding"),
                         cardGap: try number(space, "cardGap")))
    }

    /// The wire form: `environment.appearance`.
    public var json: [String: Any] {
        [
            "color": ["bg": colors.bg, "surface": colors.surface, "border": colors.border, "text": colors.text,
                      "muted": colors.muted, "accent": colors.accent, "accentText": colors.accentText,
                      "positive": colors.positive, "danger": colors.danger, "warning": colors.warning,
                      "track": colors.track],
            "text": ["body": text.body, "title": text.title, "heading": text.heading, "caption": text.caption],
            "boldText": boldText,
            "minTouchTarget": minTouchTarget,
            "controlHeight": controlHeight,
            "radius": ["control": radius.control, "card": radius.card, "pill": radius.pill],
            "space": ["gap": space.gap, "cardPadding": space.cardPadding, "cardGap": space.cardGap]
        ]
    }

    /// Whether every field is in range, by the contract's schema. Contrast is the runtime's check.
    public var isValid: Bool {
        (try? AegisUiRuntimeDecoder.environment(
            AegisEnvironmentWire.json(theme: "light", locale: "en", reducedMotion: false, appearance: self))) != nil
    }

    /// Whether the four text/background pairs reach 4.5:1 contrast, matching
    /// `ui-foundation/aegis/runtime/src/ui/appearance.js` (`appearanceProblem`). When this is false the runtime
    /// falls back to its built-in look, so the SDK keeps Dynamic Type scaling on.
    func passesContrast(dark: Bool) -> Bool {
        typealias RGB = (Double, Double, Double)
        func channels(_ hex: String) -> (Double, Double, Double, Double)? {
            guard hex.first == "#" else { return nil }
            let digits = Array(hex.dropFirst())
            guard digits.count == 6 || digits.count == 8 else { return nil }
            func pair(_ index: Int) -> Double? {
                UInt8(String(digits[index..<(index + 2)]), radix: 16).map { Double($0) / 255.0 }
            }
            guard let r = pair(0), let g = pair(2), let b = pair(4) else { return nil }
            let a: Double
            if digits.count == 8 {
                guard let alpha = pair(6) else { return nil }
                a = alpha
            } else {
                a = 1.0
            }
            return (r, g, b, a)
        }
        func over(_ color: String, _ under: RGB) -> RGB? {
            guard let (r, g, b, a) = channels(color) else { return nil }
            return (r * a + under.0 * (1 - a), g * a + under.1 * (1 - a), b * a + under.2 * (1 - a))
        }
        func linear(_ channel: Double) -> Double {
            channel <= 0.04045 ? channel / 12.92 : pow((channel + 0.055) / 1.055, 2.4)
        }
        func luminance(_ rgb: RGB) -> Double {
            0.2126 * linear(rgb.0) + 0.7152 * linear(rgb.1) + 0.0722 * linear(rgb.2)
        }
        func ratio(_ one: RGB, _ two: RGB) -> Double {
            let l1 = luminance(one), l2 = luminance(two)
            return (max(l1, l2) + 0.05) / (min(l1, l2) + 0.05)
        }
        let backdrop: RGB = dark ? (0, 0, 0) : (1, 1, 1)
        guard let page = over(colors.bg, backdrop),
              let surface = over(colors.surface, page),
              let accent = over(colors.accent, page) else { return false }
        let pairs: [(String, RGB)] = [
            (colors.text, page),
            (colors.text, surface),
            (colors.muted, page),
            (colors.accentText, accent)
        ]
        for (foreground, under) in pairs {
            guard let composed = over(foreground, under), ratio(composed, under) >= 4.5 else { return false }
        }
        return true
    }
}

public enum AegisAppearanceError: Error, Sendable, Equatable {
    /// The named field is missing or has the wrong type.
    case field(String)
}

/// The environment as the runtime receives it, at launch and in an `environment` message.
enum AegisEnvironmentWire {
    static func json(theme: String, locale: String, reducedMotion: Bool,
                     appearance: AegisAppearance?) -> [String: Any] {
        var value: [String: Any] = ["theme": theme == "dark" ? "dark" : "light",
                                    "locale": String(locale.prefix(80)),
                                    "reducedMotion": reducedMotion]
        if let appearance { value["appearance"] = appearance.json }
        return value
    }
}
