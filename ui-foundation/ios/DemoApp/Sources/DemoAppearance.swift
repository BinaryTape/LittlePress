import LittlePressAegis
import LittlePressSwiftUI
import SwiftUI
import UIKit

/// The app's own colours: black, white and grey in every theme, so the only colour on a screen is
/// what was generated or packaged. Secondary text and lines darken with Increase Contrast.
enum Shell {
    static let page = colour(0xFFFFFF, 0x111112)
    static let ink = colour(0x151515, 0xF3F3F4)
    static let quiet = colour(0x626367, 0xA3A4A9, contrast: (0x3A3B3E, 0xDADBDF))
    /// The fill of fields and rows.
    static let fill = colour(0xF3F3F4, 0x1D1D1F)
    /// The fill of a chosen or spoken thing.
    static let strongFill = colour(0xE9E9EB, 0x2A2A2D)
    static let line = colour(0xE4E4E6, 0x2E2E31, contrast: (0x5A5B60, 0xA3A4A9))
    /// A switch that is on: its knob is white in both modes, so the ink would hide it in dark mode.
    static let on = colour(0x151515, 0x85868B)
    static let problem = colour(0x8E1420, 0xFFC4BF)
    static let problemFill = colour(0xFBE9EA, 0x3A1619)
    /// The colour phones use for ending a call; white on it is 5:1.
    static let hangUp = colour(0xC4432F, 0xC4432F)

    /// The widest a conversation's lines get, on a tablet or in landscape.
    static let readingWidth: CGFloat = 720

    private static func colour(_ light: UInt32, _ dark: UInt32, contrast: (UInt32, UInt32)? = nil) -> Color {
        Color(UIColor { traits in
            let pair = traits.accessibilityContrast == .high ? contrast ?? (light, dark) : (light, dark)
            let value = traits.userInterfaceStyle == .dark ? pair.1 : pair.0
            return UIColor(red: CGFloat(value >> 16 & 0xFF) / 255, green: CGFloat(value >> 8 & 0xFF) / 255, blue: CGFloat(value & 0xFF) / 255, alpha: 1)
        })
    }
}

/// How the app looks, as the settings keep it in `UserDefaults`.
enum DemoLook {
    enum Mode: String, CaseIterable {
        case system, light, dark

        /// Set on the windows, so sheets and menus that are open change with the app.
        @MainActor func apply(to windows: [UIWindow]? = nil) {
            let style: UIUserInterfaceStyle = switch self {
            case .system: .unspecified
            case .light: .light
            case .dark: .dark
            }
            let all = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
            for window in windows ?? all { window.overrideUserInterfaceStyle = style }
        }

        static var saved: Mode { UserDefaults.standard.string(forKey: DemoLook.modeKey).flatMap(Mode.init) ?? .system }
    }

    static let modeKey = "demo.look.mode"
    /// The id of an SDK preset, or empty for the app's own theme.
    static let themeKey = "demo.look.theme"
    static let textScaleKey = "demo.look.textScale"
    static let detailsKey = "demo.showDetails"
    /// Multiplied with the phone's own text size.
    static let textScales = [1, 1.3, 1.6, 2]

    /// What answers, programs and examples draw with when no theme is chosen: the app's own black,
    /// white and grey with a red accent, on the `neutral` preset's sizes and shapes. The red is the
    /// brand's `#E31C2D` moved just far enough to reach 4.5:1 on `surfaceVariant`: the SDK replaces a
    /// theme that misses it with `neutral`. The Android demo's `DefaultContentTheme` has the same colours.
    static let defaultTheme = ThemePresets.neutral.withColors(
        light: [
            "background": "#FFFFFF", "surface": "#FFFFFF", "surfaceVariant": "#F3F3F4",
            "text": "#151515", "textVariant": "#5F6064", "accent": "#D91B2B", "onAccent": "#FFFFFF",
            "outline": "#E4E4E6", "positive": "#1B7A43", "warning": "#8A5300", "danger": "#B3261E",
            "info": "#1F5FAE", "series1": "#D91B2B", "series2": "#2A78D6", "series3": "#B36B00",
            "series4": "#7A4E9E", "accentContainer": "#FCE8EA",
        ],
        dark: [
            "background": "#111112", "surface": "#111112", "surfaceVariant": "#1D1D1F",
            "text": "#F3F3F4", "textVariant": "#A3A4A9", "accent": "#E65158", "onAccent": "#140203",
            "outline": "#2E2E31", "positive": "#6FD39A", "warning": "#F0B45A", "danger": "#FF9A92",
            "info": "#8FB8F0", "series1": "#E65158", "series2": "#3987E5", "series3": "#C98500",
            "series4": "#A67BD0", "accentContainer": "#3A1619",
        ]
    )

    static func theme(_ id: String) -> Theme { ThemePresets.all[id] ?? defaultTheme }

    /// What a program draws with under `theme(id)`: the resolved colours, sizes and shapes through the
    /// SDK's own mapping, with its text grown by Dynamic Type at `typeSize` as the cards' text is. A
    /// program also draws the edge of its controls with `border`, so the app's own theme, whose
    /// outline is a hairline, gives programs a 3:1 edge instead.
    static func programAppearance(_ id: String, system: SystemAppearance, typeSize: DynamicTypeSize) -> AegisAppearance? {
        let resolved = resolveAppearance(Appearance(theme: theme(id)), system: system, platform: .ios).resolved
        let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(typeSize))
        let metrics = UIFontMetrics(forTextStyle: .body)
        let json = resolved.aegisAppearanceJSON { metrics.scaledValue(for: $0, compatibleWith: traits) }
        guard var appearance = try? AegisAppearance(json: json) else { return nil }
        if ThemePresets.all[id] == nil {
            appearance.colors.border = resolved.dark ? "#74757B" : "#85868B"
            appearance.colors.track = appearance.colors.border
        }
        return appearance
    }
}

extension DynamicTypeSize {
    /// The size whose body text is nearest to `scale` times this one's, so everything drawn with
    /// Dynamic Type (the app, the SDK's cards) grows together.
    func scaled(by scale: Double) -> DynamicTypeSize {
        guard scale != 1 else { return self }
        func body(_ size: DynamicTypeSize) -> Double {
            UIFont.preferredFont(forTextStyle: .body, compatibleWith: UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(size))).pointSize
        }
        let wanted = body(self) * scale
        return Self.allCases.min { abs(body($0) - wanted) < abs(body($1) - wanted) } ?? self
    }
}

private struct ProgramAppearanceKey: EnvironmentKey {
    static let defaultValue: AegisAppearance? = nil
}

extension EnvironmentValues {
    /// What a program shown here draws with; nil outside `demoLook()`.
    var programAppearance: AegisAppearance? {
        get { self[ProgramAppearanceKey.self] }
        set { self[ProgramAppearanceKey.self] = newValue }
    }
}

@available(iOS 18.0, *)
extension View {
    /// The whole app in the look the settings chose: light or dark, the text size, and the theme of
    /// answers, programs and examples. Changing it redraws in place.
    func demoLook() -> some View { modifier(DemoLookModifier()) }
}

@available(iOS 18.0, *)
private struct DemoLookModifier: ViewModifier {
    @AppStorage(DemoLook.modeKey) private var mode = DemoLook.Mode.system
    @AppStorage(DemoLook.themeKey) private var theme = ""
    @AppStorage(DemoLook.textScaleKey) private var textScale = 1.0
    @Environment(\.dynamicTypeSize) private var systemSize

    func body(content: Content) -> some View {
        content
            .modifier(ContentLook(theme: theme))
            .dynamicTypeSize(systemSize.scaled(by: textScale))
            .foregroundStyle(Shell.ink)
            .tint(Shell.ink)
            .onChange(of: mode) { _, next in next.apply() }
    }
}

/// Resolves the theme with the phone's settings where the app's own light/dark and text size already apply.
@available(iOS 18.0, *)
private struct ContentLook: ViewModifier {
    let theme: String
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.legibilityWeight) private var weight
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize

    func body(content: Content) -> some View {
        let system = SystemAppearance(dark: colorScheme == .dark, highContrast: contrast == .increased, boldText: weight == .bold, reducedMotion: reduceMotion)
        content
            .littlePressAppearance(theme: DemoLook.theme(theme))
            .environment(\.programAppearance, DemoLook.programAppearance(theme, system: system, typeSize: typeSize))
    }
}
