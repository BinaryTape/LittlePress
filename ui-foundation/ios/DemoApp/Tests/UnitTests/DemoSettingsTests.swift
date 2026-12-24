import LittlePressAegis
import LittlePressSwiftUI
import SwiftUI
import XCTest
@testable import LittlePressDemo

/// What the settings sheet keeps together, and the look it sets.
@available(iOS 18.0, *)
final class DemoSettingsTests: XCTestCase {
    private let kept = ["http://a.example": "secret-a", "http://b.example": "secret-b"]
    private func fields() -> AddressAndSecret { AddressAndSecret("http://a.example") { self.kept[$0] ?? "" } }

    // MARK: - No service is sent another one's secret

    func testAStoredSecretStaysWithItsAddress() {
        let fields = fields()
        XCTAssertEqual(fields.secret, "secret-a")
        fields.enterAddress("http://new.example")
        XCTAssertEqual(fields.secret, "")
        fields.enterAddress("http://b.example")
        XCTAssertEqual(fields.secret, "secret-b")
        fields.enterAddress("http://a.example")
        XCTAssertEqual(fields.secret, "secret-a")
    }

    func testATypedSecretStaysWhileTheAddressIsCorrected() {
        let fields = fields()
        fields.enterAddress("http://new.exampl")
        fields.enterSecret("typed")
        fields.enterAddress("http://new.example")
        XCTAssertEqual(fields.secret, "typed")
        fields.enterSecret("")
        fields.enterAddress("http://b.example")
        XCTAssertEqual(fields.secret, "secret-b")
    }

    func testChoosingAKnownAddressTakesWhatWasKeptForIt() {
        let fields = fields()
        fields.enterSecret("typed")
        fields.choose("http://b.example")
        XCTAssertEqual(fields.address, "http://b.example")
        XCTAssertEqual(fields.secret, "secret-b")
    }

    // MARK: - The look

    func testTheDefaultPaletteIsAThemeTheSdkAccepts() {
        // A refused theme falls back to the SDK's neutral one, which only a look at the screen would show.
        XCTAssertEqual(checkTheme(DemoLook.defaultTheme).count, 0, "\(checkTheme(DemoLook.defaultTheme))")
        for id in ThemePresets.ids { XCTAssertNotNil(ThemePresets.all[id], id) }
    }

    func testEveryChoiceGivesProgramsAnAppearance() throws {
        for id in [""] + ThemePresets.ids {
            for dark in [false, true] {
                let system = SystemAppearance(dark: dark)
                let normal = try XCTUnwrap(DemoLook.programAppearance(id, system: system, typeSize: .large), "\(id) dark=\(dark)")
                let larger = try XCTUnwrap(DemoLook.programAppearance(id, system: system, typeSize: .accessibility3), "\(id) dark=\(dark)")
                XCTAssertGreaterThan(larger.text.body, normal.text.body, "\(id) dark=\(dark)")
            }
        }
    }

    func testTheAppsTextSizeMultipliesThePhones() {
        XCTAssertEqual(DynamicTypeSize.large.scaled(by: 1), .large)
        XCTAssertEqual(DynamicTypeSize.accessibility2.scaled(by: 1), .accessibility2)
        var last = DynamicTypeSize.large
        for scale in DemoLook.textScales.dropFirst() {
            let next = DynamicTypeSize.large.scaled(by: scale)
            XCTAssertGreaterThan(next, last, "\(scale)")
            last = next
        }
        // Past the largest size there is, it stays there.
        XCTAssertEqual(DynamicTypeSize.accessibility5.scaled(by: 2), .accessibility5)
    }

    // MARK: - The composer

    /// The screen's Return key sends; a pasted text with lines in it does not.
    func testOnlyABareReturnCountsAsSend() {
        XCTAssertTrue(isBareNewlineInsertion("hello", "hello\n"))
        XCTAssertTrue(isBareNewlineInsertion("hello", "he\nllo"))
        XCTAssertTrue(isBareNewlineInsertion("a\n", "a\n\n"))
        XCTAssertFalse(isBareNewlineInsertion("hello", "hello!"))
        XCTAssertFalse(isBareNewlineInsertion("", "one\ntwo"))
        XCTAssertFalse(isBareNewlineInsertion("hello", "hello"))
        XCTAssertFalse(isBareNewlineInsertion("hello\n", "hello"))
    }
}
