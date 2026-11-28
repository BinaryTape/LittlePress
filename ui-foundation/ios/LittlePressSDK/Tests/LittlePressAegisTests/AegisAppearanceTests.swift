import Foundation
@testable import LittlePressAegis
import LittlePressSurfaceSpec
import XCTest

/// The Host's look for `aegis-quickjs-ui` programs: its wire form and the contract's ranges.
final class AegisAppearanceTests: XCTestCase {
    static func sample(body: Double = 17, bg: String = "#101418") -> AegisAppearance {
        AegisAppearance(
            colors: .init(bg: bg, surface: "#1B2128", border: "#2E3742", text: "#F2F5F8", muted: "#B4BEC9",
                          accent: "#7CC4FF", accentText: "#06121C", positive: "#5BD49A", danger: "#FF8A80",
                          warning: "#FFC46B", track: "#2A323C"),
            text: .init(body: body, title: 20, heading: 26, caption: 13),
            boldText: true)
    }

    func testTheWireFormRoundTrips() throws {
        let appearance = Self.sample()
        let wire = appearance.json
        XCTAssertEqual((wire["color"] as? [String: String])?["accentText"], "#06121C")
        XCTAssertEqual((wire["text"] as? [String: Double])?["body"], 17)
        XCTAssertEqual(wire["boldText"] as? Bool, true)
        // iOS's touch target, where Android's default is 48.
        XCTAssertEqual(wire["minTouchTarget"] as? Double, 44)
        // Through JSON text, as a Host would hand it over.
        let parsed = try JSONSerialization.jsonObject(with: JSONSerialization.data(withJSONObject: wire)) as? [String: Any]
        XCTAssertEqual(try AegisAppearance(json: XCTUnwrap(parsed)), appearance)
    }

    func testAFieldOfTheWrongTypeIsRefused() throws {
        var wire = Self.sample().json
        wire["minTouchTarget"] = "48"
        XCTAssertThrowsError(try AegisAppearance(json: wire)) {
            XCTAssertEqual($0 as? AegisAppearanceError, .field("appearance.minTouchTarget"))
        }
        wire = Self.sample().json
        wire["boldText"] = 1
        XCTAssertThrowsError(try AegisAppearance(json: wire))
        wire = Self.sample().json
        wire["radius"] = nil
        XCTAssertThrowsError(try AegisAppearance(json: wire))
    }

    func testRangesComeFromTheContract() {
        XCTAssertTrue(Self.sample().isValid)
        XCTAssertFalse(Self.sample(body: 4).isValid, "text sizes are 8–96")
        XCTAssertFalse(Self.sample(bg: "navy").isValid, "colours are #RRGGBB or #RRGGBBAA")
        var tall = Self.sample()
        tall.minTouchTarget = 200
        XCTAssertFalse(tall.isValid, "touch targets are 16–128")
        var wide = Self.sample()
        wide.space.gap = 65
        XCTAssertFalse(wide.isValid, "gaps are 0–64")
    }

    func testTheEnvironmentCarriesTheAppearanceOnlyWhenThereIsOne() throws {
        let plain = AegisEnvironmentWire.json(theme: "dark", locale: "zh-CN", reducedMotion: true, appearance: nil)
        XCTAssertNil(plain["appearance"])
        XCTAssertEqual(plain["theme"] as? String, "dark")
        XCTAssertNoThrow(try AegisUiRuntimeDecoder.environment(plain))
        let styled = AegisEnvironmentWire.json(theme: "sepia", locale: "en", reducedMotion: false, appearance: Self.sample())
        XCTAssertEqual(styled["theme"] as? String, "light", "anything but dark is light")
        XCTAssertNotNil(styled["appearance"])
        XCTAssertNoThrow(try AegisUiRuntimeDecoder.environment(styled))
    }

    func testContrastMatchesRuntimeRules() {
        XCTAssertTrue(Self.sample().passesContrast(dark: false))
        XCTAssertTrue(Self.sample().passesContrast(dark: true))

        var sameTextAndBg = Self.sample()
        sameTextAndBg.colors.text = sameTextAndBg.colors.bg
        XCTAssertTrue(sameTextAndBg.isValid, "contrast is separate from schema range checks")
        XCTAssertFalse(sameTextAndBg.passesContrast(dark: false))

        var lowSurface = Self.sample()
        lowSurface.colors.surface = lowSurface.colors.text
        XCTAssertFalse(lowSurface.passesContrast(dark: false))

        var lowMuted = Self.sample()
        lowMuted.colors.muted = lowMuted.colors.bg
        XCTAssertFalse(lowMuted.passesContrast(dark: false))

        var lowAccent = Self.sample()
        lowAccent.colors.accentText = lowAccent.colors.accent
        XCTAssertFalse(lowAccent.passesContrast(dark: false))

        // Translucent bg composites over white in light mode and black in dark mode, matching appearance.js.
        var translucent = Self.sample(bg: "#00000080")
        translucent.colors.surface = "#FFFFFF"
        translucent.colors.text = "#000000"
        translucent.colors.muted = "#000000"
        XCTAssertTrue(translucent.passesContrast(dark: false), "black over 50% black on white (#808080) reaches 4.5:1")
        XCTAssertFalse(translucent.passesContrast(dark: true), "black over 50% black on black (#000000) is 1:1")
    }
}
