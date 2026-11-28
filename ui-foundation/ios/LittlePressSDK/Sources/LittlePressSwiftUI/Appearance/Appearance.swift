import Foundation

/// What a Host sets. A `nil` setting follows the system, or the enclosing `.littlePressAppearance`
/// (docs/architecture/host-appearance.md §3).
public struct Appearance: Hashable, Sendable {
    public var theme: Theme?
    public var colorMode: ColorMode?
    /// Multiplied with the system text size (Dynamic Type); clamped to 0.85–3.
    public var textScale: Double?
    public var contrast: Contrast?
    public var boldText: Bool?
    /// `true` turns motion off. A Host cannot turn motion back on once the system has turned it off.
    public var reducedMotion: Bool?
    /// Smallest tappable size in points; never below 44.
    public var minTouchTarget: Double?

    public init(theme: Theme? = nil, colorMode: ColorMode? = nil, textScale: Double? = nil, contrast: Contrast? = nil,
                boldText: Bool? = nil, reducedMotion: Bool? = nil, minTouchTarget: Double? = nil) {
        self.theme = theme
        self.colorMode = colorMode
        self.textScale = textScale
        self.contrast = contrast
        self.boldText = boldText
        self.reducedMotion = reducedMotion
        self.minTouchTarget = minTouchTarget
    }

    /// These settings, with every one left unset taken from `outer`.
    func merged(over outer: Appearance) -> Appearance {
        Appearance(theme: theme ?? outer.theme, colorMode: colorMode ?? outer.colorMode, textScale: textScale ?? outer.textScale,
                   contrast: contrast ?? outer.contrast, boldText: boldText ?? outer.boldText,
                   reducedMotion: reducedMotion ?? outer.reducedMotion, minTouchTarget: minTouchTarget ?? outer.minTouchTarget)
    }
}

public enum ColorMode: String, Hashable, Sendable, CaseIterable { case light, dark, system }
public enum Contrast: String, Hashable, Sendable, CaseIterable { case standard, high, system }

/// What the platform reports.
public struct SystemAppearance: Hashable, Sendable {
    public var dark: Bool
    /// System text size as a multiplier. On iOS Dynamic Type is applied per text style by the system
    /// (as `@ScaledMetric` does), so the SDK passes 1 here, as Compose does for `sp`.
    public var textScale: Double
    public var highContrast: Bool
    public var boldText: Bool
    public var reducedMotion: Bool

    public init(dark: Bool = false, textScale: Double = 1, highContrast: Bool = false, boldText: Bool = false, reducedMotion: Bool = false) {
        self.dark = dark
        self.textScale = textScale
        self.highContrast = highContrast
        self.boldText = boldText
        self.reducedMotion = reducedMotion
    }
}

public struct ShadowLayer: Hashable, Sendable {
    public let x: Double, y: Double, blur: Double, spread: Double
    public let color: String
}

public struct TypeStyle: Hashable, Sendable {
    public let size: Double
    public let lineHeight: Double
    public let weight: Int
    /// `display` or `text`: which of the theme's two fonts.
    public let font: String
}

public struct ThemeFont: Hashable, Sendable {
    /// A font the Host bundles in the App; `nil` uses the system font.
    public let name: String?
    /// `sans-serif` or `serif`: the system font used when `name` is missing on the device.
    public let generic: String
}

public struct ThemeControls: Hashable, Sendable {
    /// `underline` or `segmented`.
    public let tabs: String
    public let tabsFullWidth: Bool
    /// `standard` or `filled`.
    public let fields: String
    public let markRadius: Double, trackHeight: Double, thumbWidth: Double, thumbHeight: Double, thumbRadius: Double
    public let tabRadius: Double, tabTrackPadding: Double, tabSegmentRadius: Double, tabPaddingX: Double, tabGap: Double
    public let tabWeight: Int, tabActiveWeight: Int
}

/// One colour mode with every optional value filled in.
public struct CompleteModeValues: Hashable, Sendable {
    public var color: [String: String]
    public var highContrastColor: [String: String]
    public var controlColor: [String: String]
    public var shadowCard: [ShadowLayer]
    public var shadowControlTab: [ShadowLayer]
}

/// A theme with every optional value filled in.
public struct CompleteTheme: Hashable, Sendable {
    public let id: String
    public let light: CompleteModeValues
    public let dark: CompleteModeValues
    public let fontDisplay: ThemeFont
    public let fontText: ThemeFont
    public let type: [String: TypeStyle]
    public let tracking: [String: Double]
    public let space: [String: Double]
    public let size: [String: Double]
    public let radius: [String: Double]
    public let controls: ThemeControls
}

/// Everything a renderer needs, with the display settings already applied. Host screens read it
/// from the `littlePressAppearance` environment value so they match the cards.
public struct ResolvedAppearance: Hashable, Sendable {
    public let themeId: String
    public let dark: Bool
    public let highContrast: Bool
    /// Colours for the current mode, after high contrast; `#RRGGBB` or `#RRGGBBAA`.
    public let color: [String: String]
    public let controlColor: [String: String]
    public let shadowCard: [ShadowLayer]
    /// The raised segment of segmented tabs and the filled slider's thumb.
    public let shadowControlTab: [ShadowLayer]
    public let fontDisplay: ThemeFont
    public let fontText: ThemeFont
    /// Text styles at text scale 1 with bold text applied.
    public let type: [String: TypeStyle]
    public let space: [String: Double]
    public let size: [String: Double]
    public let radius: [String: Double]
    public let controls: ThemeControls
    /// The Host's multiplier, clamped to 0.85–3. Dynamic Type comes on top of it.
    public let textScale: Double
    public let boldText: Bool
    public let reducedMotion: Bool
    /// In points: the largest of the theme's, the Host's and the platform's 44.
    public let minTouchTarget: Double
}

public struct AppearanceResult: Hashable, Sendable {
    public let resolved: ResolvedAppearance
    /// The theme drawn with: the Host's, or the one kept when the Host's was refused.
    public let theme: Theme
    /// Every reason something was refused or ignored (the `appearance_rejected` diagnostic).
    public let problems: [AppearanceProblem]
}

public enum AppearancePlatform: String, Hashable, Sendable {
    case web, android, ios
    /// The platform's smallest touch target: 44 px on the Web, 48 dp on Android, 44 pt on iOS.
    public var touchFloor: Double { self == .android ? 48 : 44 }
}

let boldWeightIncrease = 300
let boldWeightCap = 800

private let defaultControls = ThemeControls(
    tabs: "underline", tabsFullWidth: false, fields: "standard",
    markRadius: 4, trackHeight: 4, thumbWidth: 18, thumbHeight: 18, thumbRadius: 999, tabRadius: 8,
    tabTrackPadding: 1, tabSegmentRadius: 7, tabPaddingX: 12, tabGap: 0, tabWeight: 400, tabActiveWeight: 600
)

private func shadowOf(_ value: [AppearanceJSON]) -> [ShadowLayer] {
    value.map {
        let o = $0.object!
        return ShadowLayer(x: o["x"]!.number!, y: o["y"]!.number!, blur: o["blur"]!.number!, spread: o["spread"]!.number!, color: o["color"]!.string!)
    }
}

private func completeMode(_ values: AppearanceJSON.Object, dark: Bool, controls: ThemeControls) -> CompleteModeValues {
    let c = values["color"]!.object!.colours
    let solid = solidColours(c)
    var color = c
    color["highlight"] = c["highlight"] ?? c["series4"]!
    color["surfaceDisabled"] = c["surfaceDisabled"] ?? AppearanceColour.mix(solid["text"]!, solid["surface"]!, 0.08)
    color["textDisabled"] = c["textDisabled"] ?? AppearanceColour.mix(solid["text"]!, solid["surface"]!, 0.45)
    color["onAccentVariant"] = c["onAccentVariant"] ?? AppearanceColour.mix(solid["onAccent"]!, solid["accent"]!, 0.75)
    color["hover"] = c["hover"] ?? AppearanceColour.withAlpha(solid["text"]!, 0.06)
    color["accentContainer"] = c["accentContainer"] ?? AppearanceColour.withAlpha(solid["accent"]!, dark ? 0.16 : 0.12)
    let given = values["controlColor"]?.object?.colours ?? [:]
    let active = given["active"] ?? c["accent"]!
    let control: [String: String] = [
        "fill": given["fill"] ?? c["surface"]!,
        "stroke": given["stroke"] ?? c["textVariant"]!,
        "active": active,
        "onActive": given["onActive"] ?? c["onAccent"]!,
        "tabSurface": given["tabSurface"] ?? AppearanceColour.withAlpha(solid["text"]!, dark ? 0.06 : 0.05),
        "tabActiveSurface": given["tabActiveSurface"] ?? (dark ? AppearanceColour.mix(solid["text"]!, solid["surface"]!, 0.14) : c["surface"]!),
        "tabText": given["tabText"] ?? c["textVariant"]!,
        "tabActiveText": given["tabActiveText"] ?? c["text"]!,
        "tabIndicator": given["tabIndicator"] ?? (controls.tabs == "underline" ? c["accent"]! : "#00000000"),
        "thumbFill": given["thumbFill"] ?? active,
    ]
    let shadow = values["shadow"]?.object
    return CompleteModeValues(
        color: color,
        highContrastColor: values["highContrastColor"]?.object?.colours ?? [:],
        controlColor: control,
        shadowCard: shadow?["card"]?.array.map(shadowOf) ?? (dark ? [] : [ShadowLayer(x: 0, y: 1, blur: 2, spread: 0, color: "#0000000A")]),
        shadowControlTab: shadow?["controlTab"]?.array.map(shadowOf) ?? [ShadowLayer(x: 0, y: 0, blur: 0, spread: 1, color: c["outline"]!)]
    )
}

private func fontOf(_ value: AppearanceJSON.Object?) -> ThemeFont? {
    value.map { ThemeFont(name: $0["name"]?.string, generic: $0["generic"]?.string ?? "sans-serif") }
}

/// Fill every optional value of a checked theme from the default theme or the fixed formulas.
public func completeTheme(_ theme: Theme) -> CompleteTheme {
    let t = theme.json
    let base = ThemePresets.neutral.json
    let c = t["controls"]?.object
    let controls = ThemeControls(
        tabs: c?["tabs"]?.string ?? defaultControls.tabs,
        tabsFullWidth: c?["tabsFullWidth"]?.bool ?? defaultControls.tabsFullWidth,
        fields: c?["fields"]?.string ?? defaultControls.fields,
        markRadius: c?["markRadius"]?.number ?? defaultControls.markRadius,
        trackHeight: c?["trackHeight"]?.number ?? defaultControls.trackHeight,
        thumbWidth: c?["thumbWidth"]?.number ?? defaultControls.thumbWidth,
        thumbHeight: c?["thumbHeight"]?.number ?? defaultControls.thumbHeight,
        thumbRadius: c?["thumbRadius"]?.number ?? defaultControls.thumbRadius,
        tabRadius: c?["tabRadius"]?.number ?? defaultControls.tabRadius,
        tabTrackPadding: c?["tabTrackPadding"]?.number ?? defaultControls.tabTrackPadding,
        tabSegmentRadius: c?["tabSegmentRadius"]?.number ?? defaultControls.tabSegmentRadius,
        tabPaddingX: c?["tabPaddingX"]?.number ?? defaultControls.tabPaddingX,
        tabGap: c?["tabGap"]?.number ?? defaultControls.tabGap,
        tabWeight: c?["tabWeight"]?.number.map { Int($0) } ?? defaultControls.tabWeight,
        tabActiveWeight: c?["tabActiveWeight"]?.number.map { Int($0) } ?? defaultControls.tabActiveWeight
    )
    var type: [String: TypeStyle] = [:]
    for role in ThemeRules.typeRoles {
        let o = t["type"]?.object?[role]?.object ?? base["type"]!.object![role]!.object!
        type[role] = TypeStyle(size: o["size"]!.number!, lineHeight: o["lineHeight"]!.number!, weight: Int(o["weight"]!.number!),
                               font: o["font"]?.string ?? "display")
    }
    func numbers(_ key: String) -> [String: Double] {
        var merged: [String: Double] = [:]
        for (k, v) in base[key]?.object?.members ?? [] { merged[k] = v.number }
        for (k, v) in t[key]?.object?.members ?? [] { merged[k] = v.number }
        return merged
    }
    var size = numbers("size")
    if size["minTouchTarget"] == nil { size["minTouchTarget"] = 0 }
    return CompleteTheme(
        id: theme.id,
        light: completeMode(t["light"]!.object!, dark: false, controls: controls),
        dark: completeMode(t["dark"]!.object!, dark: true, controls: controls),
        fontDisplay: fontOf(t["font"]?.object?["display"]?.object) ?? fontOf(base["font"]?.object?["display"]?.object)!,
        fontText: fontOf(t["font"]?.object?["text"]?.object) ?? fontOf(base["font"]?.object?["text"]?.object)!,
        type: type,
        tracking: numbers("tracking"),
        space: numbers("space"),
        size: size,
        radius: numbers("radius"),
        controls: controls
    )
}

/// High contrast (§5.3): secondary text takes the text colour, accent and button text reach 7:1, outlines 4.5:1.
func highContrastColours(_ values: CompleteModeValues, dark: Bool) -> CompleteModeValues {
    let c = values.color
    let solid = solidColours(c)
    let given = values.highContrastColor
    let direction = dark ? 1 : -1
    let textVariant = given["textVariant"] ?? c["text"]!
    let accent = given["accent"] ?? AppearanceColour.adjustForContrast(
        solid["accent"]!, against: [solid["surface"]!, solid["surfaceVariant"]!, solid["onAccent"]!],
        minimum: ThemeRules.minimumHighContrast, direction: direction
    )
    var onAccent = given["onAccent"] ?? c["onAccent"]!
    if given["onAccent"] == nil, AppearanceColour.contrastRatio(AppearanceColour.over(onAccent, accent), accent) < ThemeRules.minimumHighContrast {
        onAccent = AppearanceColour.contrastRatio("#FFFFFF", accent) >= AppearanceColour.contrastRatio("#000000", accent) ? "#FFFFFF" : "#000000"
    }
    let outline = given["outline"] ?? AppearanceColour.adjustForContrast(solid["outline"]!, against: [solid["surface"]!],
                                                                          minimum: ThemeRules.minimumContrast, direction: direction)
    let control = values.controlColor
    var result = values
    result.color["textVariant"] = textVariant
    result.color["accent"] = accent
    result.color["onAccent"] = onAccent
    result.color["outline"] = outline
    result.controlColor["stroke"] = textVariant
    result.controlColor["tabText"] = textVariant
    result.controlColor["active"] = accent
    result.controlColor["onActive"] = onAccent
    result.controlColor["thumbFill"] = control["thumbFill"] == control["active"] ? accent : control["thumbFill"]!
    result.controlColor["tabIndicator"] = control["tabIndicator"] == c["accent"] ? accent : control["tabIndicator"]!
    return result
}

/// Combine the Host's appearance with the system settings. Never throws; refused values are in `problems`.
///
/// - Parameter fallbackTheme: the theme in use before this change. It stands in only for a theme
///   that was given and refused; no theme given (never set, or taken away) means the default.
public func resolveAppearance(
    _ appearance: Appearance = Appearance(),
    system: SystemAppearance = SystemAppearance(),
    platform: AppearancePlatform = .ios,
    fallbackTheme: Theme? = nil
) -> AppearanceResult {
    var problems: [AppearanceProblem] = []
    var theme = ThemePresets.neutral
    if let given = appearance.theme {
        theme = fallbackTheme ?? theme
        let checked = checkTheme(given)
        // An unknown field (a token from a newer version) is ignored with a warning; anything else refuses the theme.
        if !checked.contains(where: refusesTheme) { theme = withoutUnknownFields(given, checked) }
        problems += checked.map {
            AppearanceProblem(path: $0.path.isEmpty ? "theme" : "theme.\($0.path)", code: $0.code,
                              against: $0.against.map { "theme.\($0)" }, ratio: $0.ratio, minimum: $0.minimum)
        }
    }
    let dark: Bool
    switch appearance.colorMode {
    case .light: dark = false
    case .dark: dark = true
    default: dark = system.dark
    }
    let high: Bool
    switch appearance.contrast {
    case .standard: high = false
    case .high: high = true
    default: high = system.highContrast
    }
    var hostScale = 1.0
    if let given = appearance.textScale {
        if !given.isFinite { problems.append(AppearanceProblem(path: "textScale", code: "type")) } else {
            hostScale = min(3, max(0.85, given))
            if hostScale != given { problems.append(AppearanceProblem(path: "textScale", code: "range")) }
        }
    }
    var hostTouch = 0.0
    if let given = appearance.minTouchTarget {
        if !given.isFinite { problems.append(AppearanceProblem(path: "minTouchTarget", code: "type")) } else {
            hostTouch = min(160, max(0, given))
            if hostTouch != given { problems.append(AppearanceProblem(path: "minTouchTarget", code: "range")) }
        }
    }
    let complete = completeTheme(theme)
    let standard = dark ? complete.dark : complete.light
    let values = high ? highContrastColours(standard, dark: dark) : standard
    let bold = appearance.boldText ?? system.boldText
    let touch = max(hostTouch, complete.size["minTouchTarget"]!, platform.touchFloor)
    let type = bold ? complete.type.mapValues { TypeStyle(size: $0.size, lineHeight: $0.lineHeight, weight: min(boldWeightCap, $0.weight + boldWeightIncrease), font: $0.font) }
        : complete.type
    var size = complete.size
    size["minTouchTarget"] = touch
    return AppearanceResult(
        resolved: ResolvedAppearance(
            themeId: complete.id, dark: dark, highContrast: high,
            color: values.color, controlColor: values.controlColor, shadowCard: values.shadowCard, shadowControlTab: values.shadowControlTab,
            fontDisplay: complete.fontDisplay, fontText: complete.fontText, type: type,
            space: complete.space, size: size, radius: complete.radius,
            controls: complete.controls, textScale: min(3, max(0.85, hostScale * system.textScale)), boldText: bold,
            reducedMotion: appearance.reducedMotion == true || system.reducedMotion, minTouchTarget: touch
        ),
        theme: theme,
        problems: problems
    )
}
