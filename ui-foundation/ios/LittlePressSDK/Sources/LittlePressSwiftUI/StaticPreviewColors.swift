#if canImport(UIKit)
import SwiftUI

/// The palette a surface draws with, shared with registered native extensions: the Host's
/// appearance (`.littlePressAppearance`) when it set one, otherwise Foundation's neutral preview
/// palette. Semantic emphasis and status colors must not inherit the Mac user's accent color.
public struct StaticPreviewColors {
    public let surface: Color
    public let mutedSurface: Color
    public let primaryText: Color
    public let secondaryText: Color
    public let border: Color
    /// Kicker, links, progress, checked controls and the `accent` button.
    public let accent: Color
    /// A default (filled) button's background: Web's `--ink`.
    public let actionBackground: Color
    /// Text on a filled button: Web's `--bg`.
    public let actionText: Color
    /// Text and marks on an accent fill (the `accent` button, the current step): Web's `--accent-ink`,
    /// the theme's `onAccent`, which the theme check holds to 4.5:1 against the accent. Without an
    /// appearance, `actionText`, which the neutral palette pairs with its accent.
    public let onAccent: Color
    /// The tinted background of accent chips, finished steps and highlighted cells.
    public let accentContainer: Color
    private let dark: Bool
    private let series: [Color]?
    /// The surface and status colours a tinted surface mixes (`toneSurface(_:)`), as 0xRRGGBB.
    private let surfaceHex: UInt32
    private let toneHexes: [String: UInt32]

    private init(
        surface: Color,
        mutedSurface: Color,
        primaryText: Color,
        secondaryText: Color,
        border: Color,
        accent: Color,
        actionBackground: Color,
        actionText: Color,
        onAccent: Color,
        accentContainer: Color,
        dark: Bool,
        series: [Color]?,
        surfaceHex: UInt32,
        toneHexes: [String: UInt32]
    ) {
        self.surface = surface
        self.mutedSurface = mutedSurface
        self.primaryText = primaryText
        self.secondaryText = secondaryText
        self.border = border
        self.accent = accent
        self.actionBackground = actionBackground
        self.actionText = actionText
        self.onAccent = onAccent
        self.accentContainer = accentContainer
        self.dark = dark
        self.series = series
        self.surfaceHex = surfaceHex
        self.toneHexes = toneHexes
    }

    func withTextColor(_ color: Color) -> StaticPreviewColors {
        StaticPreviewColors(
            surface: surface,
            mutedSurface: mutedSurface,
            primaryText: color,
            secondaryText: color,
            border: border,
            accent: accent,
            actionBackground: actionBackground,
            actionText: actionText,
            onAccent: onAccent,
            accentContainer: accentContainer,
            dark: dark,
            series: series,
            surfaceHex: surfaceHex,
            toneHexes: toneHexes
        )
    }

    init(dark: Bool, appearance: ResolvedAppearance? = nil) {
        guard let appearance else {
            self.dark = dark
            surface = Self.color(dark ? 0x18181B : 0xFFFFFF)
            mutedSurface = Self.color(dark ? 0x27272A : 0xF4F4F5)
            primaryText = Self.color(dark ? 0xF2F2F3 : 0x171717)
            // Web neutral pack composited on white: ink-2 rgba(0,0,0,.733), hairline rgba(0,0,0,.106).
            secondaryText = Self.color(dark ? 0xC7C7CC : 0x444444)
            border = Self.color(dark ? 0x45454A : 0xE4E4E4)
            accent = primaryText
            actionBackground = primaryText
            actionText = surface
            onAccent = actionText
            accentContainer = accent.opacity(0.06)
            series = nil
            surfaceHex = dark ? 0x18181B : 0xFFFFFF
            toneHexes = [:]
            return
        }
        // The theme's colours keep their alpha, as Web and Compose draw them; neutral's text is
        // translucent black over the card.
        func role(_ name: String) -> Color { appearance.swiftUIColor(name) ?? .clear }
        self.dark = appearance.dark
        surface = role("surface")
        mutedSurface = role("surfaceVariant")
        primaryText = role("text")
        secondaryText = role("textVariant")
        border = role("outline")
        accent = role("accent")
        actionBackground = role("text")
        actionText = role("background")
        onAccent = role("onAccent")
        accentContainer = role("accentContainer")
        series = (1...4).map { role("series\($0)") }
        surfaceHex = appearance.color["surface"].flatMap(staticHexRGB) ?? (appearance.dark ? 0x18181B : 0xFFFFFF)
        toneHexes = Dictionary(uniqueKeysWithValues: staticToneSurfaceTones.compactMap { tone in
            appearance.color[tone].flatMap(staticHexRGB).map { (tone, $0) }
        })
    }

    /// A card or stack tinted by `info`, `positive`, `warning` or `danger` (`staticToneSurface`), from the
    /// Host appearance's status colour, or the neutral theme's without one; nil for any other value.
    public func toneSurface(_ tone: String?) -> (background: Color, border: Color)? {
        guard let tone, staticToneSurfaceTones.contains(tone) else { return nil }
        let surface = staticToneSurface(base: toneHexes[tone] ?? staticToneBaseHex(tone, dark: dark), surface: surfaceHex)
        return (Self.color(surface.background), Self.color(surface.border).opacity(staticToneEdgeAlpha))
    }

    /// Chart series `index` (0-based): the theme's `series1`…`series4`, repeating; nil without an
    /// appearance, where Atlas keeps its own neutral series colours.
    func seriesColor(_ index: Int) -> Color? { series.map { $0[((index % 4) + 4) % 4] } }

    /// Words and icons drawn straight on the surface in a tone: lighter on a dark theme
    /// (`staticToneTextHex`). A chip's pill uses `chip(_:)`, which stays light in every mode.
    public func tone(_ name: String?) -> Color {
        if name == "accent" { return accent }
        guard let hex = staticToneTextHex(name, dark: dark) else { return secondaryText }
        return Self.color(hex)
    }

    /// `lp.icon` tone; see `StaticIconTone`. Compose's `staticIconToneColor` matches it.
    public func icon(_ tone: String?) -> Color {
        switch StaticIconTone(tone) {
        case .ink: return primaryText
        case .muted: return secondaryText
        case .accent: return accent
        case .info: return self.tone("info")
        case .positive: return self.tone("positive")
        case .warning: return self.tone("warning")
        case .danger: return self.tone("danger")
        }
    }

    public struct ChipColors { public let foreground: Color; public let background: Color; public let border: Color }

    /// Web `.lp-pill` / `.lp-chip.<tone>` tokens from the neutral pack. `default`, like any value
    /// outside the catalog's chip tones, is the outlined muted pill, as `staticChipTone` draws it.
    public func chip(_ tone: String?) -> ChipColors {
        switch tone {
        case "accent": return ChipColors(foreground: accent, background: accentContainer, border: .clear)
        case "info": return ChipColors(foreground: Self.color(0x174A91), background: Self.color(0xEAF1FC), border: Self.color(0x9CB9E5))
        case "positive": return ChipColors(foreground: Self.color(0x175B37), background: Self.color(0xE9F5EE), border: Self.color(0x91C7A6))
        case "warning": return ChipColors(foreground: Self.color(0x754006), background: Self.color(0xFFF3DF), border: Self.color(0xD8AA68))
        case "danger": return ChipColors(foreground: Self.color(0x8F1B13), background: Self.color(0xFFF0EE), border: Self.color(0xDF9A94))
        default: return ChipColors(foreground: secondaryText, background: .clear, border: border)
        }
    }

    static func color(_ hex: UInt32) -> Color {
        Color(.sRGB, red: Double((hex >> 16) & 255) / 255,
              green: Double((hex >> 8) & 255) / 255, blue: Double(hex & 255) / 255, opacity: 1)
    }
}
#endif
