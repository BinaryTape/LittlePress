import XCTest
@testable import LittlePressSwiftUI

/// The shared appearance cases from `ui-foundation/surface/contracts/fixtures/renderer/appearance.json` and the
/// presets from `contracts/catalog/generated/theme-presets.json`, copied into this bundle by
/// `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`. The Web renderer (`test/appearance.test.mjs`)
/// and Compose (`AppearanceConformanceTest.kt`) assert the same cases, so a Host's theme resolves to
/// the same values on all three.
final class AppearanceConformanceTests: XCTestCase {
    private func resource(_ name: String) throws -> AppearanceJSON.Object {
        let url = try XCTUnwrap(Bundle.module.url(forResource: name, withExtension: nil, subdirectory: "Fixtures"), "Missing synced Foundation fixture \(name)")
        return try XCTUnwrap(AppearanceJSON.parse(Data(contentsOf: url)).object)
    }

    private lazy var fixture = try! resource("appearance.json")
    private lazy var presets = try! resource("theme-presets.json")["presets"]!.object!

    /// RFC 7396: `null` removes a value.
    private func mergePatch(_ target: AppearanceJSON?, _ patch: AppearanceJSON) -> AppearanceJSON {
        guard let changes = patch.object else { return patch }
        var result = target?.object ?? .init()
        for (key, value) in changes.members { result[key] = value == .null ? nil : mergePatch(result[key], value) }
        return .object(result)
    }

    private func themeOf(_ reference: AppearanceJSON) -> Theme {
        if let id = reference.string { return Theme(object: presets[id]!.object!) }
        let o = reference.object!
        return Theme(object: mergePatch(presets[o["base"]!.string!], o["patch"]!).object!)
    }

    private func problem(_ o: AppearanceJSON.Object) -> AppearanceProblem {
        AppearanceProblem(path: o["path"]!.string!, code: o["code"]!.string!, against: o["against"]?.string,
                          ratio: o["ratio"]?.number, minimum: o["minimum"]?.number)
    }

    private func strings(_ value: AppearanceJSON?) -> [String: String] { value?.object?.colours ?? [:] }

    func testTheShippedPresetsAreTheFoundationExport() {
        XCTAssertEqual(ThemePresets.ids, presets.keys)
        XCTAssertEqual(Set(ThemePresets.all.keys), Set(presets.keys))
        for id in ThemePresets.ids {
            XCTAssertEqual(ThemePresets.all[id]?.json, presets[id]?.object, id)
            XCTAssertEqual(ThemePresets.all[id]?.id, id)
        }
    }

    func testTheFixturesContrastRuleIsTheOneTheSDKApplies() {
        let contrast = fixture["contrast"]!.object!
        XCTAssertEqual(contrast["minimum"]?.number, ThemeRules.minimumContrast)
        XCTAssertEqual(contrast["highMinimum"]?.number, ThemeRules.minimumHighContrast)
        XCTAssertEqual(contrast["pairs"]?.array?.map { $0.array!.map(\.string!) }, ThemeRules.contrastPairs.map { [$0.0, $0.1] })
    }

    func testThemeChecksMatchTheSharedCases() {
        let cases = fixture["themeChecks"]!.array!.map(\.object!)
        XCTAssertEqual(cases.count, 17)
        for entry in cases {
            let theme = mergePatch(presets[entry["base"]!.string!], entry["patch"]!)
            let expected = entry["problems"]!.array!.map { problem($0.object!) }
            XCTAssertEqual(checkTheme(theme), expected, entry["name"]!.string!)
        }
    }

    func testCompletionMatchesTheSharedCases() {
        for entry in fixture["completion"]!.array!.map(\.object!) {
            let name = entry["name"]!.string!
            let complete = completeTheme(Theme(object: mergePatch(presets[entry["base"]!.string!], entry["patch"]!).object!))
            let mode = entry["mode"]!.string! == "dark" ? complete.dark : complete.light
            let expect = entry["expect"]!.object!
            XCTAssertEqual(mode.color, strings(expect["color"]), "\(name) color")
            XCTAssertEqual(mode.controlColor, strings(expect["controlColor"]), "\(name) controlColor")
            let shadow = expect["shadow"]!.object!
            func layers(_ key: String) -> [ShadowLayer] {
                shadow[key]!.array!.map {
                    let l = $0.object!
                    return ShadowLayer(x: l["x"]!.number!, y: l["y"]!.number!, blur: l["blur"]!.number!, spread: l["spread"]!.number!, color: l["color"]!.string!)
                }
            }
            XCTAssertEqual(mode.shadowCard, layers("card"), "\(name) shadow card")
            XCTAssertEqual(mode.shadowControlTab, layers("controlTab"), "\(name) shadow controlTab")
            let controls = expect["controls"]!.object!
            XCTAssertEqual(complete.controls.tabs, controls["tabs"]?.string, name)
            XCTAssertEqual(complete.controls.tabsFullWidth, controls["tabsFullWidth"]?.bool, name)
            XCTAssertEqual(complete.controls.fields, controls["fields"]?.string, name)
        }
    }

    func testTextScaleFollowsTheSharedCurve() {
        let table = fixture["textScale"]!.object!
        let sizes = table["sizes"]!.array!.map(\.number!)
        let scales = table["scales"]!.array!.map(\.number!)
        let expect = table["expect"]!.array!
        for (row, scale) in scales.enumerated() {
            for (column, size) in sizes.enumerated() {
                XCTAssertEqual(TextScaleCurve.scale(size, scale), expect[row].array![column].number!, "\(size) at \(scale)")
            }
        }
    }

    func testResolutionMatchesTheSharedCases() throws {
        let cases = fixture["resolution"]!.array!.map(\.object!)
        XCTAssertEqual(cases.count, 22)
        for entry in cases {
            let name = entry["name"]!.string!
            let a = entry["appearance"]!.object!
            let s = entry["system"]!.object!
            let appearance = Appearance(
                theme: a["theme"].map(themeOf),
                colorMode: a["colorMode"]?.string.flatMap(ColorMode.init(rawValue:)),
                textScale: a["textScale"]?.number,
                contrast: a["contrast"]?.string.flatMap(Contrast.init(rawValue:)),
                boldText: a["boldText"]?.bool,
                reducedMotion: a["reducedMotion"]?.bool,
                minTouchTarget: a["minTouchTarget"]?.number
            )
            let system = SystemAppearance(dark: s["dark"]?.bool ?? false, textScale: s["textScale"]?.number ?? 1,
                                          highContrast: s["highContrast"]?.bool ?? false, boldText: s["boldText"]?.bool ?? false,
                                          reducedMotion: s["reducedMotion"]?.bool ?? false)
            let platform = try XCTUnwrap(AppearancePlatform(rawValue: entry["platform"]!.string!), name)
            // `fallbackTheme`: the theme in use before this change (the modifier passes it back in).
            let result = resolveAppearance(appearance, system: system, platform: platform, fallbackTheme: entry["fallbackTheme"].map(themeOf))
            let r = result.resolved
            let expect = entry["expect"]!.object!
            XCTAssertEqual(r.themeId, expect["themeId"]?.string, "\(name) themeId")
            XCTAssertEqual(r.dark, expect["mode"]?.string == "dark", "\(name) mode")
            XCTAssertEqual(r.highContrast, expect["contrast"]?.string == "high", "\(name) contrast")
            XCTAssertEqual(r.textScale, expect["textScale"]?.number, "\(name) textScale")
            XCTAssertEqual(r.boldText, expect["boldText"]?.bool, "\(name) boldText")
            XCTAssertEqual(r.reducedMotion, expect["reducedMotion"]?.bool, "\(name) reducedMotion")
            XCTAssertEqual(r.minTouchTarget, expect["minTouchTarget"]?.number, "\(name) minTouchTarget")
            XCTAssertEqual(r.type.mapValues(\.weight), expect["weights"]!.object!.members.reduce(into: [:]) { $0[$1.key] = Int($1.value.number!) }, "\(name) weights")
            XCTAssertEqual(r.color, strings(expect["color"]), "\(name) color")
            XCTAssertEqual(r.controlColor, strings(expect["controlColor"]), "\(name) controlColor")
            XCTAssertEqual(result.problems, expect["problems"]!.array!.map { problem($0.object!) }, "\(name) problems")
            // The JSON an Aegis program receives, compared as JSON: Web's `128` and Swift's `128.0` are equal.
            let aegis = try AppearanceJSON.parse(r.aegisAppearanceJSONData())
            XCTAssertEqual(aegis, expect["aegis"], "\(name) aegis")
        }
    }

    // Cases the Web renderer's test/appearance.test.mjs asserts beside the shared fixture.

    func testARefusedThemeKeepsTheThemeInUseBefore() {
        let refused = Theme(object: mergePatch(.object(ThemePresets.editorial.json), .object(.init([("dark", .null)]))).object!)
        let result = resolveAppearance(Appearance(theme: refused), fallbackTheme: ThemePresets.companion)
        XCTAssertEqual(result.theme, ThemePresets.companion)
        XCTAssertEqual(result.resolved.themeId, "companion")
        XCTAssertEqual(result.problems, [AppearanceProblem(path: "theme.dark", code: "missing")])
    }

    func testResolvingNeverFailsOnValuesThatAreNotNumbers() {
        let result = resolveAppearance(Appearance(textScale: .nan, minTouchTarget: .infinity))
        XCTAssertEqual(result.resolved.textScale, 1)
        XCTAssertEqual(result.resolved.minTouchTarget, 44)
        XCTAssertEqual(result.problems.map(\.path), ["textScale", "minTouchTarget"])
        XCTAssertEqual(result.problems.map(\.code), ["type", "type"])
        XCTAssertEqual(checkTheme(json: "not json"), [AppearanceProblem(path: "", code: "type")])
        XCTAssertEqual(checkTheme(json: "\"companion\""), [AppearanceProblem(path: "", code: "type")])
        XCTAssertThrowsError(try Theme(json: "[1, 2]"))
    }

    func testAnAegisProgramsAppearanceStaysInsideTheRuntimesRanges() throws {
        let resolved = resolveAppearance(Appearance(theme: ThemePresets.companion, textScale: 3), platform: .web).resolved
        let values = resolved.aegisAppearanceJSON()
        // Companion's 56 pt control at scale 3 would be 140; the runtime accepts at most 128.
        XCTAssertEqual(values["controlHeight"] as? Double, 128)
        let text = try XCTUnwrap(values["text"] as? [String: Double])
        for size in text.values { XCTAssertTrue(size >= 8 && size <= 96, "\(size)") }
        // A Host's own conversion (for example Dynamic Type) is still kept in range.
        let scaled = try XCTUnwrap(resolved.aegisAppearanceJSON(cssPx: { $0 * 4 })["text"] as? [String: Double])
        XCTAssertEqual(scaled["body"], 96)
    }

    func testAnUnknownFieldIsAWarningAndOtherProblemsStillRefuseTheTheme() {
        let newer = Theme(object: mergePatch(.object(ThemePresets.companion.json), try! AppearanceJSON.parse(#"{"radius":{"chip":10}}"#)).object!)
        let before = newer.jsonString
        let used = resolveAppearance(Appearance(theme: newer), fallbackTheme: ThemePresets.neutral)
        XCTAssertEqual(used.resolved.themeId, "companion")
        XCTAssertNil(used.theme.json["radius"]?.object?["chip"], "the unknown field does not reach drawing")
        XCTAssertEqual(newer.jsonString, before, "the Host's theme is not changed")
        XCTAssertEqual(used.problems, [AppearanceProblem(path: "theme.radius.chip", code: "unknown")])
        // Tools that write themes still see it.
        XCTAssertEqual(checkTheme(newer), [AppearanceProblem(path: "radius.chip", code: "unknown")])
        // An unknown field does not hide a contrast failure.
        let unreadable = newer.withColors(light: ["text": ThemePresets.companion.json["light"]!.object!["color"]!.object!["background"]!.string!])
        let refused = resolveAppearance(Appearance(theme: unreadable), fallbackTheme: ThemePresets.neutral)
        XCTAssertEqual(refused.resolved.themeId, "neutral")
        XCTAssertTrue(refused.problems.contains { $0.code == "contrast" })
    }

    func testAThemeReadsBackFromItsOwnJSON() throws {
        for id in ThemePresets.ids {
            let preset = try XCTUnwrap(ThemePresets.all[id])
            XCTAssertEqual(try Theme(json: preset.jsonString), preset, id)
            XCTAssertEqual(try Theme(jsonData: Data(preset.jsonString.utf8)).jsonString, preset.jsonString, "\(id) keeps its key order")
        }
        let warm = ThemePresets.neutral.withColors(light: ["accent": "#A94C2A"])
        XCTAssertEqual(warm.json["light"]?.object?["color"]?.object?["accent"], .string("#A94C2A"))
        XCTAssertEqual(warm.json["dark"], ThemePresets.neutral.json["dark"])
        XCTAssertEqual(try Theme(json: #"{"id":"café 🍵","schema":"x"}"#).id, "café 🍵")
    }
}
