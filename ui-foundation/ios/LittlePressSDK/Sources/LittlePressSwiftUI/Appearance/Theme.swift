import Foundation

/// A theme: explicit values a Host gives the SDK (docs/architecture/host-appearance.md §4). The shape
/// is `ui-foundation/surface/contracts/schema/appearance.json`; the rules are the Web renderer's
/// `src/appearance/theme.ts`, checked against the shared `appearance.json` cases, as Compose's
/// `Theme.kt` is.
///
/// A theme keeps its JSON, so a Host can load one it stored (`Theme(json:)`) and check exactly what
/// it would set. Use a preset from `ThemePresets` as it is, or change colours with `withColors`.
public struct Theme: Hashable, Sendable, CustomStringConvertible {
    let json: AppearanceJSON.Object

    init(object: AppearanceJSON.Object) { json = object }

    /// A preset embedded by the generator; it is checked by the conformance tests.
    init(preset: String) {
        guard let object = try? AppearanceJSON.parse(preset).object else { preconditionFailure("invalid preset theme") }
        json = object
    }

    /// The JSON is not an object.
    public struct NotAnObject: Error, CustomStringConvertible {
        public var description: String { "A theme is a JSON object" }
    }

    /// Reads a theme from JSON text. The theme is checked when it is set with `.littlePressAppearance`
    /// (or with `checkTheme`); this only requires a JSON object.
    public init(json text: String) throws { try self.init(jsonData: Data(text.utf8)) }

    /// Reads a theme from JSON bytes; see `init(json:)`.
    public init(jsonData: Data) throws {
        guard let object = try AppearanceJSON.parse(jsonData).object else { throw NotAnObject() }
        json = object
    }

    /// The theme as compact JSON, keys in the order they were written; store it and read it back with `init(json:)`.
    public var jsonString: String { AppearanceJSON.object(json).text }

    /// The `id` the Host chose; only used in logs and diagnostics.
    public var id: String { json["id"]?.string ?? "custom" }

    /// A copy with some colours replaced, for example `light: ["accent": "#A94C2A"]`.
    public func withColors(light: [String: String] = [:], dark: [String: String] = [:]) -> Theme {
        func mode(_ name: String, _ colours: [String: String]) -> AppearanceJSON {
            guard var values = json[name]?.object else { return .object(.init()) }
            var color = values["color"]?.object ?? .init()
            for key in colours.keys.sorted() { color[key] = .string(colours[key]!) }
            values["color"] = .object(color)
            return .object(values)
        }
        var next = json
        next["light"] = mode("light", light)
        next["dark"] = mode("dark", dark)
        return Theme(object: next)
    }

    public var description: String { "Theme(\(id))" }
}

/// One reason a theme or setting was refused; reported as the `appearance_rejected` diagnostic.
public struct AppearanceProblem: Hashable, Sendable, CustomStringConvertible {
    /// Where, for example `theme.light.color.accent` or `textScale`.
    public let path: String
    /// `missing`, `type`, `format`, `range`, `contrast` or `unknown`.
    public let code: String
    /// For `contrast`: the colour it was measured against.
    public let against: String?
    /// For `contrast`: the ratio measured, rounded to two decimals.
    public let ratio: Double?
    /// For `contrast`: the ratio required.
    public let minimum: Double?

    public init(path: String, code: String, against: String? = nil, ratio: Double? = nil, minimum: Double? = nil) {
        self.path = path
        self.code = code
        self.against = against
        self.ratio = ratio
        self.minimum = minimum
    }

    public var description: String {
        var text = "\(path): \(code)"
        if let against, let ratio, let minimum { text += " against \(against), \(ratio):1 below \(minimum):1" }
        return text
    }
}

enum ThemeRules {
    static let schema = "littlepress.theme/1"
    static let requiredColours = [
        "background", "surface", "surfaceVariant", "text", "textVariant", "accent", "onAccent", "outline",
        "positive", "warning", "danger", "info", "series1", "series2", "series3", "series4",
    ]
    static let optionalColours = ["highlight", "surfaceDisabled", "textDisabled", "onAccentVariant", "hover", "accentContainer"]
    static let controlColours = [
        "fill", "stroke", "active", "onActive", "tabSurface", "tabActiveSurface", "tabText", "tabActiveText", "tabIndicator", "thumbFill",
    ]
    static let typeRoles = ["display", "headline", "titleLarge", "titleSmall", "bodyLarge", "bodyMedium", "bodySmall", "labelLarge", "labelSmall"]
    static let contrastPairs: [(String, String)] = [
        ("text", "background"), ("text", "surface"), ("text", "surfaceVariant"),
        ("textVariant", "surface"), ("textVariant", "surfaceVariant"),
        ("accent", "surface"), ("accent", "surfaceVariant"),
        ("onAccent", "accent"),
    ]
    static let minimumContrast = 4.5
    static let minimumHighContrast = 7.0
}

private typealias Rule = (AppearanceJSON, String, inout [AppearanceProblem]) -> Void

private func join(_ path: String, _ key: String) -> String { path.isEmpty ? key : "\(path).\(key)" }

private func number(_ low: Double, _ high: Double, integer: Bool = false) -> Rule {
    { value, path, problems in
        guard let n = value.number, n.isFinite, !integer || n == n.rounded(.down) else {
            problems.append(AppearanceProblem(path: path, code: "type")); return
        }
        if n < low || n > high { problems.append(AppearanceProblem(path: path, code: "range")) }
    }
}

private func oneOf(_ values: String...) -> Rule {
    { value, path, problems in
        guard let text = value.string, values.contains(text) else { problems.append(AppearanceProblem(path: path, code: "format")); return }
    }
}

private let hex: Rule = { value, path, problems in
    if !AppearanceColour.isHex(value.string) { problems.append(AppearanceProblem(path: path, code: "format")) }
}
private let hexAlpha: Rule = { value, path, problems in
    if !AppearanceColour.isHexAlpha(value.string) { problems.append(AppearanceProblem(path: path, code: "format")) }
}
private func text(_ max: Int) -> Rule {
    { value, path, problems in
        guard let content = value.string, !content.isEmpty, content.utf16.count <= max else {
            problems.append(AppearanceProblem(path: path, code: "format")); return
        }
    }
}
private let boolean: Rule = { value, path, problems in
    if value.bool == nil { problems.append(AppearanceProblem(path: path, code: "type")) }
}

private func obj(_ fields: [String: Rule], _ required: [String] = []) -> Rule {
    { value, path, problems in
        guard let object = value.object else { problems.append(AppearanceProblem(path: path, code: "type")); return }
        for key in required where !object.contains(key) { problems.append(AppearanceProblem(path: join(path, key), code: "missing")) }
        for (key, item) in object.members {
            if let rule = fields[key] { rule(item, join(path, key), &problems) } else { problems.append(AppearanceProblem(path: join(path, key), code: "unknown")) }
        }
    }
}

private func each(_ keys: [String], _ rule: @escaping Rule) -> [String: Rule] {
    Dictionary(uniqueKeysWithValues: keys.map { ($0, rule) })
}

private func merging(_ maps: [String: Rule]...) -> [String: Rule] {
    maps.reduce(into: [:]) { result, map in result.merge(map) { _, new in new } }
}

private let shadowLayer = obj(
    ["x": number(-16, 16), "y": number(-16, 16), "blur": number(0, 48), "spread": number(-16, 16), "color": hexAlpha],
    ["x", "y", "blur", "spread", "color"]
)

private let shadow: Rule = { value, path, problems in
    guard let layers = value.array, layers.count <= 3 else { problems.append(AppearanceProblem(path: path, code: "type")); return }
    for (index, item) in layers.enumerated() { shadowLayer(item, "\(path).\(index)", &problems) }
}

private let modeValues = obj(
    [
        "color": obj(merging(each(ThemeRules.requiredColours, hexAlpha), ["background": hex], each(ThemeRules.optionalColours, hexAlpha)), ThemeRules.requiredColours),
        "highContrastColor": obj(each(["textVariant", "accent", "onAccent", "outline"], hex)),
        "controlColor": obj(each(ThemeRules.controlColours, hexAlpha)),
        "shadow": obj(["card": shadow, "controlTab": shadow]),
    ],
    ["color"]
)

private let themeShape = obj(
    [
        "schema": oneOf(ThemeRules.schema),
        "id": text(80),
        "light": modeValues,
        "dark": modeValues,
        "font": obj(each(["display", "text"], obj(["name": text(80), "generic": oneOf("sans-serif", "serif")], ["generic"]))),
        "type": obj(each(ThemeRules.typeRoles, obj(
            ["size": number(10, 72), "lineHeight": number(1, 2), "weight": number(300, 800, integer: true), "font": oneOf("display", "text")],
            ["size", "lineHeight", "weight"]
        ))),
        "tracking": obj(each(["overline", "meta"], number(0, 0.3))),
        "space": obj(each(["2xs", "xs", "sm", "md", "lg", "xl", "2xl", "blockGap"], number(0, 64))),
        "size": obj([
            "control": number(32, 96), "row": number(32, 120), "avatar": number(16, 96), "icon": number(12, 48),
            "minTouchTarget": number(0, 160),
        ]),
        "radius": obj(each(["control", "surface", "surfaceLarge", "pill"], number(0, 999))),
        "controls": obj([
            "tabs": oneOf("underline", "segmented"), "tabsFullWidth": boolean, "fields": oneOf("standard", "filled"),
            "markRadius": number(0, 999), "trackHeight": number(1, 16), "thumbWidth": number(4, 40),
            "thumbHeight": number(4, 40), "thumbRadius": number(0, 999), "tabRadius": number(0, 999),
            "tabTrackPadding": number(0, 8), "tabSegmentRadius": number(0, 999), "tabPaddingX": number(0, 32),
            "tabGap": number(0, 16), "tabWeight": number(300, 800, integer: true), "tabActiveWeight": number(300, 800, integer: true),
        ]),
    ],
    ["schema", "light", "dark"]
)

extension AppearanceJSON.Object {
    /// A checked colour group as role → hex.
    var colours: [String: String] {
        var result: [String: String] = [:]
        for (key, value) in members { result[key] = value.string }
        return result
    }
}

/// The required colours as the screen shows them: the surface over the page background, the variant
/// surface over the surface, the accent over the surface, button text over the accent, and every other
/// colour over the surface.
func solidColours(_ color: [String: String]) -> [String: String] {
    let background = color["background"]!
    let surface = AppearanceColour.over(color["surface"]!, background)
    let accent = AppearanceColour.over(color["accent"]!, surface)
    var solid: [String: String] = [
        "background": background, "surface": surface,
        "surfaceVariant": AppearanceColour.over(color["surfaceVariant"]!, surface),
        "accent": accent, "onAccent": AppearanceColour.over(color["onAccent"]!, accent),
    ]
    for name in ThemeRules.requiredColours where solid[name] == nil { solid[name] = AppearanceColour.over(color[name]!, surface) }
    return solid
}

private func shown(_ solid: [String: String], _ raw: [String: String], _ foreground: String, _ background: String) -> String {
    foreground == "onAccent" ? solid["onAccent"]! : AppearanceColour.over(raw[foreground]!, solid[background]!)
}

private func contrastProblems(_ theme: AppearanceJSON.Object) -> [AppearanceProblem] {
    var problems: [AppearanceProblem] = []
    for mode in ["light", "dark"] {
        let values = theme[mode]!.object!
        let raw = values["color"]!.object!.colours
        let solid = solidColours(raw)
        for (foreground, background) in ThemeRules.contrastPairs {
            let ratio = AppearanceColour.contrastRatio(shown(solid, raw, foreground, background), solid[background]!)
            if ratio < ThemeRules.minimumContrast {
                problems.append(AppearanceProblem(path: "\(mode).color.\(foreground)", code: "contrast", against: "\(mode).color.\(background)",
                                                  ratio: AppearanceColour.round2(ratio), minimum: ThemeRules.minimumContrast))
            }
        }
        guard let high = values["highContrastColor"]?.object?.colours else { continue }
        let merged = raw.merging(high) { _, given in given }
        let resolved = solidColours(merged)
        for (foreground, background) in ThemeRules.contrastPairs where high[foreground] != nil || high[background] != nil {
            let ratio = AppearanceColour.contrastRatio(shown(resolved, merged, foreground, background), resolved[background]!)
            if ratio < ThemeRules.minimumHighContrast {
                let (own, other) = high[foreground] != nil ? (foreground, background) : (background, foreground)
                problems.append(AppearanceProblem(
                    path: "\(mode).highContrastColor.\(own)", code: "contrast",
                    against: "\(mode).\(high[other] != nil ? "highContrastColor" : "color").\(other)",
                    ratio: AppearanceColour.round2(ratio), minimum: ThemeRules.minimumHighContrast
                ))
            }
        }
    }
    return problems
}

/// Every problem with `theme`; an empty list means it is clean. `unknown` (a field this version does
/// not know, for example a token a newer version added) does not stop the theme from being used:
/// the SDK ignores the field and reports it as a warning. Every other code refuses the theme. Tools
/// that write themes treat any problem, `unknown` included, as an error.
///
/// Use it in a settings screen (for example where a user picks a brand colour) to check a theme
/// before setting it.
public func checkTheme(_ theme: Theme) -> [AppearanceProblem] { checkTheme(.object(theme.json)) }

/// Every problem with the theme written in `json`, which may be any JSON value; see `checkTheme(_:)`.
/// Text that is not JSON at all is one `type` problem at the root.
public func checkTheme(json: String) -> [AppearanceProblem] {
    guard let value = try? AppearanceJSON.parse(json) else { return [AppearanceProblem(path: "", code: "type")] }
    return checkTheme(value)
}

func checkTheme(_ value: AppearanceJSON) -> [AppearanceProblem] {
    var problems: [AppearanceProblem] = []
    themeShape(value, "", &problems)
    return problems.contains(where: refusesTheme) ? problems : problems + contrastProblems(value.object!)
}

/// Whether a problem stops the theme from being used. Only `unknown` does not.
public func refusesTheme(_ problem: AppearanceProblem) -> Bool { problem.code != "unknown" }

/// `theme` without the fields `checkTheme` reported as `unknown`, so nothing unknown reaches drawing.
func withoutUnknownFields(_ theme: Theme, _ problems: [AppearanceProblem]) -> Theme {
    let unknown = problems.filter { $0.code == "unknown" }.map(\.path)
    guard !unknown.isEmpty else { return theme }
    var json = AppearanceJSON.object(theme.json)
    for path in unknown { json = removing(path, from: json) ?? json }
    return Theme(object: json.object!)
}

/// `element` without the field `path` names, following its own keys level by level: a key that itself
/// contains dots (`"radius.control"` at the top) is that one key, not the nested `radius.control`.
/// Nil when there is no such field.
private func removing(_ path: String, from element: AppearanceJSON) -> AppearanceJSON? {
    switch element {
    case .object(var object):
        if object.contains(path) {
            object[path] = nil
            return .object(object)
        }
        for (key, value) in object.members where path.hasPrefix("\(key).") {
            if let changed = removing(String(path.dropFirst(key.count + 1)), from: value) {
                object[key] = changed
                return .object(object)
            }
        }
        return nil
    case .array(var items):
        for (index, value) in items.enumerated() where path.hasPrefix("\(index).") {
            if let changed = removing(String(path.dropFirst("\(index).".count)), from: value) {
                items[index] = changed
                return .array(items)
            }
        }
        return nil
    default:
        return nil
    }
}
