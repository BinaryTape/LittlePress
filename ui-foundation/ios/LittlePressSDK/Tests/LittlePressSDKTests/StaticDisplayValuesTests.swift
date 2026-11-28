import XCTest
@testable import LittlePressSwiftUI

/// Display rules shared with Web (`CoreMedia`, `renderProgress`, `.lp-icon-slot`) and
/// Compose (`StaticDisplayValues.kt`), which carries the same table.
final class StaticDisplayValuesTests: XCTestCase {
    func testEmptyTextKeepsItsExistingNativeValueAlongsideBooleanText() {
        XCTAssertEqual(staticDisplayText(""), "")
        XCTAssertEqual(staticDisplayText(false), "false")
        XCTAssertEqual(staticDisplayText(true), "true")
    }

    func testImageRatiosMatchWeb() {
        XCTAssertEqual(staticImageAspectRatio("wide"), 16 / 9)
        XCTAssertEqual(staticImageAspectRatio("feature"), 1.5)
        XCTAssertEqual(staticImageAspectRatio("square"), 1)
        XCTAssertEqual(staticImageAspectRatio("portrait"), 0.8)
        XCTAssertEqual(staticImageAspectRatio(nil), 1.5)
    }

    func testAStatUnitFollowsItsValueAfterOneSpaceUnlessItIsASign() {
        XCTAssertEqual(staticStatText(value: "148", unit: "USD"), "148 USD")
        XCTAssertEqual(staticStatText(value: "240", unit: "g"), "240 g")
        XCTAssertEqual(staticStatText(value: "45", unit: "%"), "45%")
        XCTAssertEqual(staticStatText(value: "30", unit: "°C"), "30°C")
        XCTAssertEqual(staticStatText(value: "2", unit: "×"), "2×")
        XCTAssertEqual(staticStatText(value: "3", unit: "‰"), "3‰")
        XCTAssertEqual(staticStatText(value: "12", unit: "′"), "12′")
        XCTAssertEqual(staticStatText(value: "8", unit: "″"), "8″")
        // Only the first character counts; either part alone is drawn as it is.
        XCTAssertEqual(staticStatText(value: "5", unit: "pp %"), "5 pp %")
        XCTAssertEqual(staticStatText(value: "$1,295", unit: nil), "$1,295")
        XCTAssertEqual(staticStatText(value: nil, unit: "USD"), "USD")
        XCTAssertEqual(staticStatText(value: nil, unit: nil), "")
    }

    func testProgressFallsBackToProgress() {
        XCTAssertEqual(staticProgressLabel(nil), "Progress")
        XCTAssertEqual(staticProgressLabel("Setup"), "Setup")
    }

    func testProgressPercentRoundsDownLikeWeb() {
        // The same table as Web's display-components.test.mjs and Compose's StaticDisplayValuesTest.
        let cases: [(Double, Double, Int)] = [
            (3, 5, 60), (2, 3, 66), (29, 100, 29), (199, 200, 99),
            (7, 5, 100), (-1, 5, 0), (0.29, 1, 29), (1, 0.5, 100),
        ]
        for (value, total, expected) in cases {
            XCTAssertEqual(staticProgressPercent(value: value, total: total), expected, "\(value) of \(total)")
        }
    }

    func testIconTonesFollowTheVisualContract() {
        XCTAssertEqual(StaticIconTone("default"), .ink)
        XCTAssertEqual(StaticIconTone(nil), .ink)
        XCTAssertEqual(StaticIconTone("muted"), .muted)
        XCTAssertEqual(StaticIconTone("accent"), .accent)
        XCTAssertEqual(StaticIconTone("info"), .info)
        XCTAssertEqual(StaticIconTone("positive"), .positive)
        XCTAssertEqual(StaticIconTone("warning"), .warning)
        XCTAssertEqual(StaticIconTone("danger"), .danger)
    }

    func testToneWordsAndIconsLightenOnADarkTheme() {
        // The same table as Web's --tone-*-text and Compose's staticToneTextColor.
        XCTAssertEqual(staticToneTextHex("info", dark: false), 0x174A91)
        XCTAssertEqual(staticToneTextHex("positive", dark: false), 0x175B37)
        XCTAssertEqual(staticToneTextHex("warning", dark: false), 0x754006)
        XCTAssertEqual(staticToneTextHex("danger", dark: false), 0x8F1B13)
        XCTAssertEqual(staticToneTextHex("info", dark: true), 0xA8C7FA)
        XCTAssertEqual(staticToneTextHex("positive", dark: true), 0x8FD6B0)
        XCTAssertEqual(staticToneTextHex("warning", dark: true), 0xF6BD72)
        XCTAssertEqual(staticToneTextHex("danger", dark: true), 0xFFB4AB)
        for tone in ["accent", "muted", "default", "success", nil] as [String?] {
            XCTAssertNil(staticToneTextHex(tone, dark: true), String(describing: tone))
        }
    }
}
