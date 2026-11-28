import XCTest
@testable import LittlePressDemo

@MainActor final class WidgetPhotoResourcesTests: XCTestCase {
    func testEverySavedPhotoHasAnExactBundledURL() throws {
        let repository = WidgetPresetRepository()
        let catalog = try repository.loadCatalog()
        for (id, count) in [("hotels-with-photos", 4), ("restaurant-with-photos", 4), ("headphones-with-photos", 3)] {
            let entry = try XCTUnwrap(catalog.entries.first { $0.id == id })
            let json = try repository.loadBundle(entry)
            let images = try repository.loadImages(for: json)
            XCTAssertEqual(images.count, count, id)
            XCTAssertTrue(images.keys.allSatisfy { $0.hasPrefix("https://littlepress.ai/samples/images/") })
        }
        for value in ["https://other.example/hotel-1.webp", "https://littlepress.ai/samples/images/hotel-1.webp?x=1", "https://littlepress.ai/samples/images/../hotel-1.webp", "/samples/images/hotel-1.webp"] {
            XCTAssertTrue(try repository.loadImages(for: "{\"url\":\"\(value)\"}").isEmpty)
        }
    }
}
