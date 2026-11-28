import Foundation

/// Colour maths for the appearance contract, step for step the same as the Web renderer's
/// `src/appearance/colour.ts` and Compose's `AppearanceColour.kt`, so all three reach the same hex
/// values for `ui-foundation/surface/contracts/fixtures/renderer/appearance.json`. Channels are 8-bit sRGB;
/// rounding is half up, as JavaScript's `Math.round` does for these non-negative values.
enum AppearanceColour {
    private static let digits = Set("0123456789abcdefABCDEF")

    /// `#RRGGBB`.
    static func isHex(_ value: String?) -> Bool {
        guard let value, value.count == 7, value.first == "#" else { return false }
        return value.dropFirst().allSatisfy(digits.contains)
    }

    /// `#RRGGBB` or `#RRGGBBAA`.
    static func isHexAlpha(_ value: String?) -> Bool {
        guard let value, value.count == 7 || value.count == 9, value.first == "#" else { return false }
        return value.dropFirst().allSatisfy(digits.contains)
    }

    /// Red, green, blue in 0...255 and alpha in 0...1.
    static func parse(_ value: String) -> [Double] {
        precondition(isHexAlpha(value), "not a colour: \(value)")
        let hex = Array(value.dropFirst())
        func byte(_ at: Int) -> Double { Double(UInt8(String(hex[at..<at + 2]), radix: 16)!) }
        return [byte(0), byte(2), byte(4), hex.count == 8 ? byte(6) / 255 : 1]
    }

    private static func roundHalfUp(_ x: Double) -> Int { Int((x + 0.5).rounded(.down)) }
    private static func channel(_ x: Double) -> String { String(format: "%02X", roundHalfUp(max(0, min(255, x)))) }

    static func toHex(_ c: [Double]) -> String {
        let rgb = "#" + channel(c[0]) + channel(c[1]) + channel(c[2])
        return c[3] >= 0.9995 ? rgb : rgb + channel(c[3] * 255)
    }

    /// `amount` of `top` over `base`: CSS `color-mix(in srgb, top amount%, base)`.
    static func mix(_ top: String, _ base: String, _ amount: Double) -> String {
        let a = parse(top), b = parse(base)
        return toHex([a[0] * amount + b[0] * (1 - amount), a[1] * amount + b[1] * (1 - amount), a[2] * amount + b[2] * (1 - amount), 1])
    }

    /// `top` painted over the opaque `base`, as a browser composites a translucent colour.
    static func over(_ top: String, _ base: String) -> String {
        let a = parse(top), b = parse(base)
        return toHex([a[0] * a[3] + b[0] * (1 - a[3]), a[1] * a[3] + b[1] * (1 - a[3]), a[2] * a[3] + b[2] * (1 - a[3]), 1])
    }

    static func withAlpha(_ colour: String, _ alpha: Double) -> String {
        let c = parse(colour)
        return toHex([c[0], c[1], c[2], alpha])
    }

    private static func luminance(_ colour: String) -> Double {
        let c = parse(colour)
        let linear = (0..<3).map { i -> Double in
            let x = c[i] / 255
            return x <= 0.03928 ? x / 12.92 : pow((x + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
    }

    static func contrastRatio(_ a: String, _ b: String) -> Double {
        let x = luminance(a), y = luminance(b)
        return (max(x, y) + 0.05) / (min(x, y) + 0.05)
    }

    private static func toHsl(_ colour: String) -> (h: Double, s: Double, l: Double) {
        let c = parse(colour)
        let r = c[0] / 255, g = c[1] / 255, b = c[2] / 255
        let mx = max(r, max(g, b)), mn = min(r, min(g, b))
        let l = (mx + mn) / 2
        if mx == mn { return (0, 0, l) }
        let d = mx - mn
        let s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn)
        let h: Double
        switch mx {
        case r: h = (g - b) / d + (g < b ? 6 : 0)
        case g: h = (b - r) / d + 2
        default: h = (r - g) / d + 4
        }
        return (h / 6, s, l)
    }

    private static func fromHsl(_ h: Double, _ s: Double, _ l: Double) -> String {
        if s == 0 { return toHex([l * 255, l * 255, l * 255, 1]) }
        let q = l < 0.5 ? l * (1 + s) : l + s - l * s
        let p = 2 * l - q
        func hue(_ t: Double) -> Double {
            let u = t < 0 ? t + 1 : t > 1 ? t - 1 : t
            if u < 1.0 / 6 { return p + (q - p) * 6 * u }
            if u < 1.0 / 2 { return q }
            if u < 2.0 / 3 { return p + (q - p) * (2.0 / 3 - u) * 6 }
            return p
        }
        return toHex([hue(h + 1.0 / 3) * 255, hue(h) * 255, hue(h - 1.0 / 3) * 255, 1])
    }

    /// Darken (-1) or lighten (+1) in HSL lightness steps of 0.01 until `minimum` against every colour in `against`.
    static func adjustForContrast(_ colour: String, against: [String], minimum: Double, direction: Int) -> String {
        let (h, s, l) = toHsl(colour)
        var candidate = colour
        for step in 0...100 {
            let lightness = max(0, min(1, l + Double(direction * step) * 0.01))
            candidate = step == 0 ? colour : fromHsl(h, s, lightness)
            if against.allSatisfy({ contrastRatio(candidate, $0) >= minimum }) { return candidate }
            if lightness == 0 || lightness == 1 { break }
        }
        return candidate
    }

    /// Round to two decimals, half up.
    static func round2(_ x: Double) -> Double { (x * 100 + 0.5).rounded(.down) / 100 }
}
