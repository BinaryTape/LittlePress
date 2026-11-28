#if canImport(UIKit)
import XCTest
import UIKit
import Kingfisher
@testable import LittlePressKingfisher

final class CoverDownsamplingTests: XCTestCase {
    func testDecodedOriginalIsResizedForEachRequestedSizeAndCapped() throws {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let source = CGSize(width: 3000, height: 2000)
        let original = UIGraphicsImageRenderer(size: source, format: format).image { UIColor.red.setFill(); $0.fill(CGRect(origin: .zero, size: source)) }
        for (requested, expected) in [(168, 252), (336, 504), (3000, 2048)] {
            let processor = CoverDownsamplingProcessor(pixelSize: CGSize(width: requested, height: requested))
            let result = try XCTUnwrap(processor.process(item: .image(original), options: KingfisherParsedOptionsInfo([])))
            let bitmap = try XCTUnwrap(result.cgImage)
            XCTAssertGreaterThanOrEqual(max(bitmap.width, bitmap.height), expected)
            XCTAssertLessThanOrEqual(max(bitmap.width, bitmap.height), expected + 1)
            XCTAssertLessThanOrEqual(max(bitmap.width, bitmap.height), 2048)
        }
    }
    func testLandscapeAndPortraitShortEdgesCoverASquareWithoutExceedingTheDecodeCap() throws {
        for size in [CGSize(width: 1200, height: 800), CGSize(width: 800, height: 1200)] {
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            let photo = UIGraphicsImageRenderer(size: size, format: format).image { UIColor.red.setFill(); $0.fill(CGRect(origin: .zero, size: size)) }
            let data = try XCTUnwrap(photo.pngData())
            let processor = CoverDownsamplingProcessor(pixelSize: CGSize(width: 168, height: 168))
            let result = try XCTUnwrap(processor.process(item: .data(data), options: KingfisherParsedOptionsInfo([])))
            let bitmap = try XCTUnwrap(result.cgImage)
            XCTAssertGreaterThanOrEqual(min(bitmap.width, bitmap.height), 168)
            XCTAssertEqual(max(bitmap.width, bitmap.height), 252)
        }
    }
}
#endif
