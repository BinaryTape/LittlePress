#if canImport(UIKit)
import LittlePressSwiftUI
import SwiftUI
import XCTest

final class LittlePressReportPageTests: XCTestCase {
    @available(iOS 18.0, *)
    @MainActor func testHostCanUseThePageWithOrWithoutAHeader() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "surface-artifact", withExtension: "json", subdirectory: "Fixtures"))
        let surface = LittlePressWidgetSurface(bundleJson: try String(contentsOf: url, encoding: .utf8))
        let section = LittlePressReportSection(id: "overview", title: "Overview", componentId: "heading")
        XCTAssertEqual(section.id, "overview")
        let page = LittlePressReportPage(title: "Report", sections: [section], surface: surface)
        let withHeader = LittlePressReportPage(title: "Report", sections: [section], surface: surface) {
            Text("Sample")
        }
        // A Host can mount either page as the root of a view controller.
        XCTAssertNotNil(UIHostingController(rootView: page).view)
        XCTAssertNotNil(UIHostingController(rootView: withHeader).view)
    }
}
#endif
