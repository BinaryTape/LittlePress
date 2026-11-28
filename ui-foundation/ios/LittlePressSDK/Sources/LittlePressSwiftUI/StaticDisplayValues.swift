import CoreGraphics
import Foundation
import CoreFoundation

/// `lp.image` frame ratios, width over height, as Web's `CoreMedia` draws them:
/// wide 16:9, feature 3:2, square 1:1, portrait 4:5. A missing ratio falls back to
/// `feature`, Web's default. Compose uses the same table.
func staticImageAspectRatio(_ ratio: String?) -> CGFloat {
    switch ratio {
    case "wide": return 16 / 9
    case "square": return 1
    case "portrait": return 4 / 5
    default: return 3 / 2
    }
}

/// The visible and spoken name of `lp.progress`; Web and Compose use the same fallback.
func staticProgressLabel(_ label: String?) -> String { label ?? "Progress" }

/// Whole percent drawn beside `lp.progress`, as Web's `progressPercent`: the value is clamped
/// to 0...total (a total below 1 counts as 1) and rounded down, so an unfinished task never
/// reads 100%. Multiplying before dividing keeps 29 of 100 at 29; the epsilon absorbs the
/// same floating-point error for fractional values. Compose uses the same rule.
func staticProgressPercent(value: Double, total: Double) -> Int {
    let maximum = max(1, total)
    return Int((min(max(0, value), maximum) * 100 / maximum + 1e-9).rounded(.down))
}

/// What goes between an `lp.stat` value and its unit: one normal space ("148 USD", "240 g"), or
/// nothing when the unit starts with a sign written against the number ("45%", "30°C", "2×").
/// Web and Compose join the same way.
func staticStatUnitSeparator(_ unit: String) -> String {
    guard let first = unit.unicodeScalars.first, "%‰°×′″".unicodeScalars.contains(first) else { return " " }
    return ""
}

/// An `lp.stat` value and its unit as one string (`staticStatUnitSeparator`), or whichever of
/// the two is present.
func staticStatText(value: String?, unit: String?) -> String {
    guard let value else { return unit ?? "" }
    guard let unit else { return value }
    return value + staticStatUnitSeparator(unit) + unit
}

/// The tones the base catalog gives `lp.chip`.
private let chipTones: Set<String> = ["default", "accent", "info", "positive", "warning", "danger"]

/// The tone an `lp.chip` draws. A bound tone resolves to whatever the data holds, so a value
/// outside the catalog's six (another word, `success`, the old `neutral`, a different case, a
/// number, or null for a missing field) draws `default` rather than failing, as on Web and Compose.
func staticChipTone(_ tone: Any?) -> String {
    guard let tone = tone as? String, chipTones.contains(tone) else { return "default" }
    return tone
}

/// The icon before an `lp.chip` label. The author's `leadingIcon` always wins; otherwise the
/// drawn tone brings its own, so a refreshed tone changes the icon along with the colour.
func staticChipIcon(tone: String, leadingIcon: String?) -> String? {
    if let leadingIcon { return leadingIcon }
    switch tone {
    case "info": return "info"
    case "positive": return "circle-check"
    case "warning": return "triangle-alert"
    case "danger": return "circle-x"
    default: return nil
    }
}

/// Web `--tone-*-text`, as 0xRRGGBB: the colour of words and icons drawn straight on the surface
/// in `info`, `positive`, `warning` or `danger` (icons, the danger button, field errors, the
/// required mark), or nil for any other tone. A dark theme gets light tints, each at least 8.6:1
/// on its surfaces; a chip (or an extension's status pill) is a light pill in every mode and keeps
/// its own colours (`StaticPreviewColors.chip`). Compose's `staticToneTextColor` holds the same table.
func staticToneTextHex(_ tone: String?, dark: Bool) -> UInt32? {
    switch tone {
    case "info": return dark ? 0xA8C7FA : 0x174A91
    case "positive": return dark ? 0x8FD6B0 : 0x175B37
    case "warning": return dark ? 0xF6BD72 : 0x754006
    case "danger": return dark ? 0xFFB4AB : 0x8F1B13
    default: return nil
    }
}

/// A surface tinted by a status, as Web's `--tone-*-surface` and `--tone-*-edge` draw it: the
/// background, and the border colour drawn at `staticToneEdgeAlpha`. Colours are 0xRRGGBB.
struct StaticToneSurface: Equatable {
    let background: UInt32
    let border: UInt32
}

/// The statuses a card or a stack can be tinted with.
let staticToneSurfaceTones: Set<String> = ["info", "positive", "warning", "danger"]
/// How much of the status colour a tinted surface holds, and how opaque its border is.
let staticToneSurfaceMix = 0.10
let staticToneEdgeAlpha = 0.40

/// A status colour without a Host appearance: the neutral theme's, which only lightens `info` in dark mode.
func staticToneBaseHex(_ tone: String, dark: Bool) -> UInt32 {
    switch tone {
    case "info": return dark ? 0x6F9BE8 : 0x3B6FD4
    case "positive": return 0x2E7D4F
    case "warning": return 0xB45309
    default: return 0xD92D20
    }
}

/// The status colour `base` mixed into the opaque `surface` in sRGB (`staticToneSurfaceMix` of it):
/// light on a light theme, dark on a dark one, so the surface's own text stays readable. The shared
/// cases are `ui-foundation/surface/contracts/fixtures/renderer/tone-surfaces.json`.
func staticToneSurface(base: UInt32, surface: UInt32) -> StaticToneSurface {
    func channel(_ shift: UInt32) -> UInt32 {
        let mixed = Double((base >> shift) & 255) * staticToneSurfaceMix + Double((surface >> shift) & 255) * (1 - staticToneSurfaceMix)
        return UInt32(mixed.rounded()) << shift
    }
    return StaticToneSurface(background: channel(16) | channel(8) | channel(0), border: base)
}

/// The RGB of a theme colour written `#RRGGBB` or `#RRGGBBAA`.
func staticHexRGB(_ value: String) -> UInt32? {
    let digits = value.hasPrefix("#") ? value.dropFirst() : Substring(value)
    guard digits.count == 6 || digits.count == 8 else { return nil }
    return UInt32(digits.prefix(6), radix: 16)
}

/// The palette role an `lp.icon` tone draws with, named by its catalog value. `default`
/// follows the surrounding ink, as Web's `color: inherit` does inside a stack; `muted` is the
/// muted text colour; the rest use their `staticToneTextHex` colour.
enum StaticIconTone: String, Equatable {
    case ink = "default", muted, accent, info, positive, warning, danger

    /// Only the catalog's seven values (the chip's six plus `muted`) count. Anything else draws
    /// `default`, as on Web and Compose.
    init(_ tone: Any?) {
        self = (tone as? String).flatMap(StaticIconTone.init(rawValue:)) ?? .ink
    }
}


/// Display only scalar text, using Web's true/false spelling for JSON booleans.
/// JSONSerialization bridges booleans and numbers to NSNumber; its CF type keeps them distinct.
func staticDisplayText(_ value: Any?) -> String? {
    if let value = value as? String { return value }
    guard let number = value as? NSNumber else { return nil }
    if CFGetTypeID(number) == CFBooleanGetTypeID() { return number.boolValue ? "true" : "false" }
    return number.doubleValue.isFinite ? staticNumberText(number.doubleValue) : nil
}
