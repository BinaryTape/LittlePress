import XCTest
@testable import LittlePressSwiftUI

/// How a resolved appearance reaches SwiftUI components: text sizes, weights, radii, gaps, chart
/// colours and touch targets. Compose's `ComposeAppearanceTest.kt` and `SurfaceAppearanceTest.kt`
/// assert the same rules.
final class AppearanceMetricsTests: XCTestCase {
    private func resolved(_ appearance: Appearance) -> ResolvedAppearance { resolveAppearance(appearance).resolved }

    func testWithoutAnAppearanceTheRendererKeepsItsOwnSizes() {
        XCTAssertEqual(textSizeFor(15, nil), 15)
        XCTAssertEqual(weightFor(500, nil), 500)
        XCTAssertEqual(minTouchFor(44, nil), 44)
        XCTAssertEqual(radiusFor(.surfaceLarge, 8, nil), 8)
        XCTAssertEqual(chipRadiusFor(14, nil), 14)
        XCTAssertEqual(sectionGapFor(36, nil), 36)
        XCTAssertNil(seriesColorFor(0, nil))
    }

    func testFixedSizesGrowOnlyWithTheTextScale() {
        // Web keeps display 24, captions 13 and field labels 14 fixed in chat widgets: a theme's body
        // size does not move them, only `--lp-text-zoom` (how much body text grows) does.
        let companion = resolved(Appearance(theme: ThemePresets.companion))
        XCTAssertEqual(textSizeFor(13, companion), 13)
        let large = resolved(Appearance(theme: ThemePresets.companion, textScale: 2))
        let zoom = TextScaleCurve.scale(18, 2) / 18
        XCTAssertEqual(textSizeFor(13, large), 13 * zoom, accuracy: 1e-9)
    }

    func testThemeRolesUseTheirOwnSizeWeightAndLineHeight() {
        XCTAssertEqual(roleSizeFor(.titleSmall, 18, nil), 18, "without an appearance the renderer's size stays")
        XCTAssertEqual(roleWeightFor(.titleSmall, 500, nil), 500)
        let companion = resolved(Appearance(theme: ThemePresets.companion))
        let body = companion.type["bodyMedium"]!
        XCTAssertEqual(roleSizeFor(.bodyMedium, 15, companion), body.size)
        XCTAssertEqual(roleLineHeightFor(.bodyMedium, 1.34, companion), body.lineHeight)
        let large = resolved(Appearance(theme: ThemePresets.companion, textScale: 2))
        XCTAssertEqual(roleSizeFor(.bodyMedium, 15, large), TextScaleCurve.scale(body.size, 2))
        let neutral = resolved(Appearance(theme: ThemePresets.neutral))
        XCTAssertEqual(roleSizeFor(.titleSmall, 0, neutral), 18, "neutral's heading is the 18 SwiftUI draws")
        XCTAssertEqual(roleSizeFor(.bodyMedium, 0, neutral), 15, "neutral's body is the 15 SwiftUI draws")
    }

    func testBoldTextIsAppliedOnceToARole() {
        let plain = resolved(Appearance(theme: ThemePresets.neutral)).type["bodyMedium"]!.weight
        let bold = resolved(Appearance(theme: ThemePresets.neutral, boldText: true))
        XCTAssertEqual(roleWeightFor(.bodyMedium, 400, bold), min(800, plain + 300))
    }

    func testRadiiSectionGapAndChartColoursComeFromTheTheme() {
        let companion = resolved(Appearance(theme: ThemePresets.companion))
        XCTAssertEqual(radiusFor(.surfaceLarge, 8, companion), 24)
        XCTAssertEqual(radiusFor(.surface, 8, companion), 12)
        // A chip's corner is capped at half its line plus padding, so a pill of 999 stays a capsule end.
        let label = companion.type["labelSmall"]!
        XCTAssertEqual(chipRadiusFor(14, companion), label.size * label.lineHeight / 2 + 6, accuracy: 1e-9)
        let neutral = resolved(Appearance(theme: ThemePresets.neutral))
        XCTAssertEqual(sectionGapFor(0, neutral), 36, "neutral's blockGap 28 + xs 8 is the 36 SwiftUI draws")
        XCTAssertEqual(seriesColorFor(0, neutral), "#171717", "neutral's series 1 is its accent")
        XCTAssertEqual(seriesColorFor(0, companion), seriesColorFor(4, companion), "a fifth series repeats the first")
    }

    func testBoldTextAndTouchTargets() {
        let bold = resolved(Appearance(boldText: true))
        XCTAssertEqual(weightFor(600, bold), 800)
        XCTAssertEqual(weightFor(400, bold), 700)
        XCTAssertEqual(minTouchFor(44, resolved(Appearance(minTouchTarget: 64))), 64)
        XCTAssertEqual(minTouchFor(44, resolved(Appearance(minTouchTarget: 30))), 44, "iOS never goes below 44pt")
        XCTAssertEqual(cssFontWeight(500), .medium)
        XCTAssertEqual(cssFontWeight(800), .heavy)
    }

    func testLargeTextCountsTheHostScaleAndDynamicType() {
        XCTAssertFalse(isLargeText(hostScale: 1, dynamicTypeFactor: 1))
        XCTAssertTrue(isLargeText(hostScale: 1.5, dynamicTypeFactor: 1))
        XCTAssertTrue(isLargeText(hostScale: 1.2, dynamicTypeFactor: 1.3), "only raising Dynamic Type also wraps")
    }

    // A surface inside a Host appearance follows the theme the Host's modifier actually draws with.

    /// Companion with light text the same colour as the background: fails the contrast check.
    private let unreadable = ThemePresets.companion.withColors(light: ["text": "#F4F1EC"])

    func testARefusedThemeKeepsTheModifiersThemeInsideSurfaces() {
        let host = resolveAppearance(Appearance(theme: unreadable), fallbackTheme: ThemePresets.companion)
        XCTAssertFalse(host.problems.isEmpty, "the broken theme is refused")
        XCTAssertEqual(host.resolved.themeId, "companion")
        for dark in [nil, false, true] as [Bool?] {
            let surface = surfaceAppearance(Appearance(theme: unreadable), dark: dark, system: SystemAppearance(), accepted: host.theme)
            XCTAssertEqual(surface.themeId, "companion", "surface dark=\(String(describing: dark))")
        }
    }

    func testASurfaceInItsOwnColourModeUsesTheHostTheme() {
        let surface = surfaceAppearance(Appearance(theme: ThemePresets.companion), dark: true, system: SystemAppearance(), accepted: ThemePresets.companion)
        XCTAssertEqual(surface.themeId, "companion")
        XCTAssertTrue(surface.dark)
        XCTAssertEqual(surface.color["surface"], "#211E1B")
        let following = surfaceAppearance(Appearance(theme: ThemePresets.companion), dark: nil, system: SystemAppearance(dark: true), accepted: nil)
        XCTAssertTrue(following.dark, "a surface without its own mode follows the system")
    }

    func testNestedSettingsOnlyChangeWhatTheyName() {
        let outer = Appearance(theme: ThemePresets.companion, colorMode: .dark, textScale: 2)
        let inner = Appearance(textScale: 1.5).merged(over: outer)
        XCTAssertEqual(inner, Appearance(theme: ThemePresets.companion, colorMode: .dark, textScale: 1.5))
    }

    func testAnInnerAppearanceDrawsWithTheThemeTheOuterOneKept() {
        // The outer appearance drew companion, then the Host switched it to a theme the check refuses.
        let outerOwn = Appearance(theme: unreadable, textScale: 5)
        let outerSettings = outerOwn.nested(in: nil, outerTheme: nil)
        let outer = resolveAppearance(outerSettings, fallbackTheme: ThemePresets.companion)
        XCTAssertEqual(outer.resolved.themeId, "companion")
        let outerReport = outerOwn.ownProblems(outer.problems)
        XCTAssertTrue(outerReport.contains { $0.code == "contrast" && $0.path.hasPrefix("theme.light.color.text") }, "\(outerReport)")
        XCTAssertTrue(outerReport.contains { $0.path == "textScale" }, "\(outerReport)")

        // An inner appearance that only changes the colour mode, applied for the first time now: it has
        // kept no theme of its own, and still draws with the outer one's and reports nothing.
        let innerOwn = Appearance(colorMode: .dark)
        let inner = resolveAppearance(innerOwn.nested(in: outerSettings, outerTheme: outer.theme))
        XCTAssertEqual(inner.resolved.themeId, "companion")
        XCTAssertTrue(inner.resolved.dark)
        XCTAssertEqual(inner.resolved.textScale, 3, "the outer text scale, clamped")
        XCTAssertEqual(innerOwn.ownProblems(inner.problems), [])

        // An inner appearance that sets a refused theme itself reports it; the first time it draws with
        // the default theme (host-appearance.md §7), as a Web surface does.
        let ownTheme = Appearance(theme: unreadable)
        let refused = resolveAppearance(ownTheme.nested(in: outerSettings, outerTheme: outer.theme))
        XCTAssertTrue(ownTheme.ownProblems(refused.problems).contains { $0.code == "contrast" })
        XCTAssertEqual(refused.resolved.themeId, "neutral")
        // Taking the outer theme away takes it away inside too.
        XCTAssertNil(innerOwn.nested(in: Appearance(textScale: 2), outerTheme: ThemePresets.neutral).theme)
    }

    func testTabWeightsFollowWeb() throws {
        // Segmented tabs read the theme's weights; full-width underline tabs are 500 whatever the theme says.
        let companion = resolved(Appearance(theme: ThemePresets.companion))
        XCTAssertEqual(companion.controls.tabs, "segmented")
        XCTAssertEqual(themedTabWeight(companion, selected: false), companion.controls.tabWeight)
        XCTAssertEqual(themedTabWeight(companion, selected: true), companion.controls.tabActiveWeight)
        let m3 = ThemePresets.m3.jsonString
        XCTAssertTrue(m3.contains(#""tabWeight":500,"tabActiveWeight":500"#))
        let custom = try Theme(json: m3.replacingOccurrences(of: #""tabWeight":500,"tabActiveWeight":500"#,
                                                               with: #""tabWeight":300,"tabActiveWeight":800"#))
        let underline = resolved(Appearance(theme: custom))
        XCTAssertEqual(underline.controls.tabs, "underline")
        XCTAssertTrue(underline.controls.tabsFullWidth)
        XCTAssertEqual(underline.controls.tabActiveWeight, 800)
        XCTAssertEqual(themedTabWeight(underline, selected: false), 500)
        XCTAssertEqual(themedTabWeight(underline, selected: true), 500)
        // Bold text does not add to tab weights on Web.
        let bold = resolved(Appearance(theme: ThemePresets.companion, boldText: true))
        XCTAssertEqual(themedTabWeight(bold, selected: true), companion.controls.tabActiveWeight)
    }

    func testTheAegisExportForTheHostMatchesTheCards() throws {
        let resolved = resolved(Appearance(theme: ThemePresets.companion, colorMode: .dark))
        let json = resolved.aegisAppearanceJSON()
        let color = try XCTUnwrap(json["color"] as? [String: String])
        XCTAssertEqual(color["bg"], "#211E1B")
        XCTAssertEqual(color["accent"], resolved.color["accent"])
        XCTAssertEqual(json["boldText"] as? Bool, false)
        XCTAssertEqual((json["text"] as? [String: Double])?["body"], 18)
        let decoded = try XCTUnwrap(JSONSerialization.jsonObject(with: resolved.aegisAppearanceJSONData()) as? [String: Any])
        XCTAssertEqual(Set(decoded.keys), ["color", "text", "boldText", "minTouchTarget", "controlHeight", "radius", "space"])
    }
}
