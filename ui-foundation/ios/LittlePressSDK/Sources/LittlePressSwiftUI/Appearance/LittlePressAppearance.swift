import SwiftUI

private struct ResolvedAppearanceKey: EnvironmentKey { static let defaultValue: ResolvedAppearance? = nil }
private struct AppearanceSettingsKey: EnvironmentKey { static let defaultValue: Appearance? = nil }
private struct AcceptedThemeKey: EnvironmentKey { static let defaultValue: Theme? = nil }
private struct ProblemHandlerKey: EnvironmentKey { static let defaultValue: (([AppearanceProblem]) -> Void)? = nil }

public extension EnvironmentValues {
    /// The appearance set by the nearest `.littlePressAppearance`, with the display settings applied;
    /// `nil` when the Host set none. Host screens read colours, text styles and touch sizes from here
    /// so they match the cards (docs/architecture/host-appearance.md §6).
    internal(set) var littlePressAppearance: ResolvedAppearance? {
        get { self[ResolvedAppearanceKey.self] }
        set { self[ResolvedAppearanceKey.self] = newValue }
    }
}

extension EnvironmentValues {
    /// What the Host set, merged through nested `.littlePressAppearance`s (`Appearance.nested(in:outerTheme:)`).
    var lpAppearanceSettings: Appearance? {
        get { self[AppearanceSettingsKey.self] }
        set { self[AppearanceSettingsKey.self] = newValue }
    }
    /// The theme the nearest appearance actually draws with: the Host's, or the last one that passed when it was refused.
    var lpAcceptedTheme: Theme? {
        get { self[AcceptedThemeKey.self] }
        set { self[AcceptedThemeKey.self] = newValue }
    }
    /// The nearest appearance's `onProblems`; an inner one without its own reports here, as Web does.
    var lpAppearanceProblemHandler: (([AppearanceProblem]) -> Void)? {
        get { self[ProblemHandlerKey.self] }
        set { self[ProblemHandlerKey.self] = newValue }
    }
}

extension Appearance {
    /// The settings a `.littlePressAppearance` resolves: these over the outer appearance's. A theme
    /// this one does not set is the one the outer appearance draws with (`outerTheme`), so a theme the
    /// outer one refused is neither checked again nor swapped for the default here
    /// (docs/architecture/host-appearance.md §6, §7).
    func nested(in outer: Appearance?, outerTheme: Theme?) -> Appearance {
        var inherited = outer ?? Appearance()
        if inherited.theme != nil, let outerTheme { inherited.theme = outerTheme }
        return merged(over: inherited)
    }

    /// The problems an appearance reports: those of the settings it sets itself. An inherited
    /// setting was reported by the appearance that set it.
    func ownProblems(_ problems: [AppearanceProblem]) -> [AppearanceProblem] {
        problems.filter { problem in
            switch problem.path.prefix(while: { $0 != "." }) {
            case "theme": return theme != nil
            case "textScale": return textScale != nil
            case "minTouchTarget": return minTouchTarget != nil
            default: return true
            }
        }
    }
}

@available(iOS 17.0, macOS 14.0, *)
public extension View {
    /// Sets how every LittlePress surface inside this view looks. Apply it once around the App, or
    /// again on part of a screen: an inner one only needs the settings it changes, the rest come
    /// from the outer one. A `nil` setting follows the system.
    ///
    /// Changing any setting redraws in place: cards are not rebuilt, so form drafts, chosen options
    /// and open tabs stay.
    ///
    /// A theme that fails `checkTheme` is not used: the theme in use before stays (the default theme
    /// the first time) and `onProblems` receives every reason, the `appearance_rejected` diagnostic.
    /// A field the SDK does not know is ignored with an `unknown` problem and the theme is used.
    /// Without `onProblems` the nearest outer appearance's receives them; without any, debug builds
    /// print the problems.
    ///
    /// An inner appearance draws with the theme the outer one draws with unless it sets its own, so a
    /// theme the outer one refused is not checked or reported again inside it. Each appearance
    /// reports only the settings it sets itself.
    ///
    /// Text scale multiplies Dynamic Type: body text grows most and large figures least.
    func littlePressAppearance(
        theme: Theme? = nil,
        colorMode: ColorMode? = nil,
        textScale: Double? = nil,
        contrast: Contrast? = nil,
        boldText: Bool? = nil,
        reducedMotion: Bool? = nil,
        minTouchTarget: Double? = nil,
        onProblems: (([AppearanceProblem]) -> Void)? = nil
    ) -> some View {
        littlePressAppearance(Appearance(theme: theme, colorMode: colorMode, textScale: textScale, contrast: contrast,
                                         boldText: boldText, reducedMotion: reducedMotion, minTouchTarget: minTouchTarget),
                              onProblems: onProblems)
    }

    /// The same, with the settings in one value (for example one a settings screen keeps).
    func littlePressAppearance(_ appearance: Appearance, onProblems: (([AppearanceProblem]) -> Void)? = nil) -> some View {
        modifier(LittlePressAppearanceModifier(appearance: appearance, onProblems: onProblems))
    }
}

/// Remembers the theme in use and the last result between body evaluations. Mutated while the body
/// runs, which is not a state change: it only feeds the next resolution, as Compose's `remember` does.
private final class AppearanceMemory {
    var key: (Appearance, SystemAppearance)?
    var result: AppearanceResult?

    func resolve(_ settings: Appearance, _ system: SystemAppearance) -> AppearanceResult {
        if let key, let result, key.0 == settings, key.1 == system { return result }
        let next = resolveAppearance(settings, system: system, platform: .ios, fallbackTheme: result?.theme)
        key = (settings, system)
        result = next
        return next
    }
}

@available(iOS 17.0, macOS 14.0, *)
private struct LittlePressAppearanceModifier: ViewModifier {
    let appearance: Appearance
    let onProblems: (([AppearanceProblem]) -> Void)?

    @Environment(\.lpAppearanceSettings) private var outer
    @Environment(\.lpAcceptedTheme) private var outerTheme
    @Environment(\.lpAppearanceProblemHandler) private var outerHandler
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast
    @Environment(\.legibilityWeight) private var legibilityWeight
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var memory = AppearanceMemory()

    func body(content: Content) -> some View {
        let settings = appearance.nested(in: outer, outerTheme: outerTheme)
        let result = memory.resolve(settings, systemAppearance(colorScheme: colorScheme, contrast: colorSchemeContrast,
                                                               legibilityWeight: legibilityWeight, reduceMotion: reduceMotion))
        let handler = onProblems ?? outerHandler
        // No branch here: the content keeps its identity, so switching never resets its state.
        content
            .environment(\.lpAppearanceSettings, settings)
            .environment(\.lpAcceptedTheme, result.theme)
            .environment(\.lpAppearanceProblemHandler, handler)
            .environment(\.littlePressAppearance, result.resolved)
            .onChange(of: appearance.ownProblems(result.problems), initial: true) { _, problems in
                guard !problems.isEmpty else { return }
                if let handler { handler(problems) } else {
                    #if DEBUG
                    print("LittlePress appearance_rejected \(problems)")
                    #endif
                }
            }
    }
}

/// Dark mode, Increase Contrast, Bold Text and Reduce Motion as SwiftUI reports them. Text size stays
/// 1: Dynamic Type is applied per text style when the sizes are drawn.
func systemAppearance(colorScheme: ColorScheme, contrast: ColorSchemeContrast, legibilityWeight: LegibilityWeight?, reduceMotion: Bool) -> SystemAppearance {
    SystemAppearance(dark: colorScheme == .dark, textScale: 1, highContrast: contrast == .increased,
                     boldText: legibilityWeight == .bold, reducedMotion: reduceMotion)
}

public extension Color {
    /// A colour of a resolved appearance (`#RRGGBB` or `#RRGGBBAA`), keeping its alpha; nil for any other text.
    init?(littlePressHex value: String) {
        guard AppearanceColour.isHexAlpha(value) else { return nil }
        let c = AppearanceColour.parse(value)
        self.init(.sRGB, red: c[0] / 255, green: c[1] / 255, blue: c[2] / 255, opacity: c[3])
    }
}

public extension ResolvedAppearance {
    /// A colour role (`surface`, `text`, `accent`, …) as a SwiftUI colour; nil for a role the theme does not have.
    func swiftUIColor(_ role: String) -> Color? { color[role].flatMap { Color(littlePressHex: $0) } }
}

/// The SwiftUI weight nearest a CSS weight (100…900).
func cssFontWeight(_ weight: Int) -> Font.Weight {
    switch weight {
    case ..<150: return .ultraLight
    case ..<250: return .thin
    case ..<350: return .light
    case ..<450: return .regular
    case ..<550: return .medium
    case ..<650: return .semibold
    case ..<750: return .bold
    case ..<850: return .heavy
    default: return .black
    }
}
