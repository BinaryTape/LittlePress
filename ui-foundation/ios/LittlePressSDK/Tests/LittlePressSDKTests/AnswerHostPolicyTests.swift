import XCTest
@testable import LittlePressSwiftUI

final class AnswerHostPolicyTests: XCTestCase {
    func testImageUrlsAllowHttpHttpsAndDataImageWhileBlockingExecutableSchemes() {
        let longRasterData = "data:image/png;base64," + String(repeating: "A", count: 3000)
        XCTAssertEqual(validImageUrl("http://127.0.0.1:8080/allowed.png"), "http://127.0.0.1:8080/allowed.png")
        XCTAssertEqual(validImageUrl("https://cdn.example.com/a.webp"), "https://cdn.example.com/a.webp")
        XCTAssertEqual(
            validImageUrl("data:image/png;base64,iVBORw0KGgo="),
            "data:image/png;base64,iVBORw0KGgo="
        )
        XCTAssertEqual(validImageUrl(longRasterData), longRasterData)
        XCTAssertNil(validImageUrl("javascript:alert(1)"))
        XCTAssertNil(validImageUrl("vbscript:msgbox(1)"))
        XCTAssertNil(validImageUrl("data:text/html,<script>1</script>"))
        XCTAssertNil(validImageUrl("file:///etc/passwd"))
    }

    func testLinkUrlsAllowTelCustomSchemesAndRasterDataImageToHostAndBlockExecutableSchemes() {
        let longRasterData = "data:image/png;base64," + String(repeating: "A", count: 3000)
        XCTAssertEqual(validLinkUrl("http://127.0.0.1:8080/page"), "http://127.0.0.1:8080/page")
        XCTAssertEqual(validLinkUrl("tel:+12025550123"), "tel:+12025550123")
        XCTAssertEqual(validLinkUrl("myapp://open/123"), "myapp://open/123")
        for subtype in ["png", "jpeg", "gif", "webp", "avif", "bmp"] {
            let uri = "data:image/\(subtype);base64,AAAA"
            XCTAssertEqual(validLinkUrl(uri), uri)
            XCTAssertFalse(isDefaultOpenableLinkUrl(uri))
            XCTAssertNil(answerLinkURL(["url": uri]))
        }
        XCTAssertEqual(validLinkUrl(longRasterData), longRasterData)
        XCTAssertFalse(isDefaultOpenableLinkUrl(longRasterData))
        XCTAssertNil(answerLinkURL(["url": longRasterData]))

        XCTAssertTrue(isDefaultOpenableLinkUrl("tel:+12025550123"))
        XCTAssertTrue(isDefaultOpenableLinkUrl("http://127.0.0.1:8080/page"))
        XCTAssertFalse(isDefaultOpenableLinkUrl("myapp://open/123"))

        for bad in [
            "javascript:void(0)",
            "vbscript:msgbox(1)",
            "data:text/html,<script>1</script>",
            "data:image/svg+xml,<svg onload=alert(1)/>",
        ] {
            XCTAssertNil(validLinkUrl(bad))
            XCTAssertFalse(isDefaultOpenableLinkUrl(bad))
            XCTAssertNil(answerLinkURL(["url": bad]))
        }
    }
}
