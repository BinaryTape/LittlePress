import XCTest
import ImageIO
import UniformTypeIdentifiers
@testable import PreviewRequest

final class PreviewRequestTests: XCTestCase {
    func testFixedProfileAndInternalSize() throws {
        let phone = try PreviewInput(data: Data(#"{"surface":{},"device_profile":"iphone-17-pro"}"#.utf8))
        XCTAssertEqual(phone.pixelWidth, 1206)
        XCTAssertEqual(phone.pixelHeight, 2622)
        let narrow = try PreviewInput(data: Data(#"{"surface":{},"width_pt":320,"height_pt":600,"scale":2}"#.utf8))
        XCTAssertEqual(narrow.pixelWidth, 640)
    }
    func testFullPageIsAsTallAsTheContentAt2xUpTo4000() throws {
        let page = try PreviewInput(data: Data(#"{"surface":{},"width_pt":402,"fit_content":true}"#.utf8))
        XCTAssertTrue(page.fitContent)
        XCTAssertEqual(page.scale, 2)
        XCTAssertEqual(page.height, 4000)
        XCTAssertEqual(page.pixelWidth, 804)
        // Taller than a phone screen: the canvas follows the content, rounded up to whole points.
        XCTAssertEqual(page.canvasHeight(fitting: 3140.3), 3141)
        XCTAssertEqual(page.pixelHeight(canvas: page.canvasHeight(fitting: 3140.3)), 6282)
        // Above the cap the canvas stops at 4000 pt; the caller reports the cut.
        XCTAssertEqual(page.canvasHeight(fitting: 5000), 4000)
        XCTAssertEqual(page.pixelHeight(canvas: page.canvasHeight(fitting: 5000)), 8000)
        let capped = try PreviewInput(data: Data(#"{"surface":{},"fit_content":true,"height_pt":1200}"#.utf8))
        XCTAssertEqual(capped.canvasHeight(fitting: 3000), 1200)
        XCTAssertEqual(PreviewInput.contentHeightText(1570), "1570")
        XCTAssertEqual(PreviewInput.contentHeightText(3140.5), "3140.5")
        XCTAssertEqual(PreviewInput.contentHeightText(2999.666), "2999.67")
    }
    func testWithoutFitContentTheCanvasIsUnchanged() throws {
        let phone = try PreviewInput(data: Data(#"{"surface":{},"device_profile":"iphone-17-pro"}"#.utf8))
        XCTAssertFalse(phone.fitContent)
        XCTAssertEqual(phone.canvasHeight(fitting: 3000), 874)
        XCTAssertEqual(phone.canvasHeight(fitting: 100), 874)
        let custom = try PreviewInput(data: Data(#"{"surface":{},"width_pt":402,"height_pt":1600,"scale":2}"#.utf8))
        XCTAssertEqual(custom.canvasHeight(fitting: 3000), 1600)
        XCTAssertEqual(custom.pixelHeight, 3200)
    }
    func testRejectsInvalidFullPages() {
        for raw in [#"{"surface":{},"device_profile":"iphone-17-pro","fit_content":true}"#,
                    #"{"surface":{},"fit_content":true,"scale":3}"#, #"{"surface":{},"fit_content":true,"height_pt":4001}"#,
                    #"{"surface":{},"fit_content":1}"#, #"{"surface":{},"fit_content":"true"}"#, #"{"surface":{},"height_pt":1601}"#] {
            XCTAssertThrowsError(try PreviewInput(data: Data(raw.utf8)), raw)
        }
    }
    func testRejectsInvalidDimensionsAndDeepJSON() {
        for raw in [#"{"surface":{},"width_pt":true}"#, #"{"surface":{},"scale":4}"#,
                    #"{"surface":{},"device_profile":"iphone-17-pro","scale":2}"#,
                    #"{"surface":{},"width_pt":801}"#, #"{"surface":{},"unexpected":1}"#] {
            XCTAssertThrowsError(try PreviewInput(data: Data(raw.utf8)), raw)
        }
        XCTAssertThrowsError(try PreviewInput(data: Data((String(repeating: "[", count: 49) + "0" + String(repeating: "]", count: 49)).utf8)))
    }
    func testIncrementalHTTPAndExactBody() throws {
        let header = "POST /render HTTP/1.1\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n"
        XCTAssertNil(try HTTPRequest.parse(Data(header.utf8)))
        XCTAssertNil(try HTTPRequest.parse(Data((header + "{").utf8)))
        let request = try XCTUnwrap(HTTPRequest.parse(Data((header + "{}").utf8)))
        XCTAssertEqual(request.path, "/render")
        XCTAssertEqual(request.body, Data("{}".utf8))
        XCTAssertThrowsError(try HTTPRequest.parse(Data((header + "{}x").utf8)))
    }
    func testRejectsAmbiguousOrUnboundedHTTP() {
        for fields in ["Content-Length: 0\r\nContent-Length: 0", "Content-Length: 2097153",
                       "Transfer-Encoding: chunked", "Content-Length: -1", "Content-Length: 2x"] {
            let request = "POST /render HTTP/1.1\r\nContent-Type: application/json\r\n\(fields)\r\n\r\n"
            XCTAssertThrowsError(try HTTPRequest.parse(Data(request.utf8)))
        }
        XCTAssertThrowsError(try HTTPRequest.parse(Data(repeating: 65, count: 8193)))
    }

    // MARK: Host-supplied images

    static let hotel = "https://littlepress.ai/samples/images/hotel-1.webp"
    /// A 1 x 1 lossless WebP.
    static let webp = Data(base64Encoded: "UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==")!

    /// An encoded `width` x `height` grey image of the given type.
    func encoded(_ type: UTType, width: Int = 3, height: Int = 2) throws -> Data {
        let context = try XCTUnwrap(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                              space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue))
        context.setFillColor(gray: 0.5, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let output = NSMutableData()
        let destination = try XCTUnwrap(CGImageDestinationCreateWithData(output, type.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(destination, try XCTUnwrap(context.makeImage()), nil)
        XCTAssertTrue(CGImageDestinationFinalize(destination))
        return output as Data
    }

    func body(_ fields: [String: Any], images: Any? = nil) throws -> Data {
        var object = fields.merging(["surface": [String: Any]()]) { $1 }
        if let images { object["images"] = images }
        return try JSONSerialization.data(withJSONObject: object)
    }

    static let viewports: [[String: Any]] = [
        ["device_profile": "iphone-17-pro"],
        ["width_pt": 402, "height_pt": 874, "scale": 3],
        ["width_pt": 402, "fit_content": true],
        [:],
    ]

    func testImagesAreAcceptedWithEveryViewport() throws {
        let png = try encoded(.png)
        for viewport in Self.viewports {
            let plain = try PreviewInput(data: try body(viewport))
            XCTAssertEqual(plain.images, [:], "\(viewport)")
            let input = try PreviewInput(data: try body(viewport, images: [Self.hotel: png.base64EncodedString()]))
            XCTAssertEqual(input.images, [Self.hotel: png], "\(viewport)")
            // Images change nothing about the canvas.
            XCTAssertEqual([input.width, input.height, input.scale], [plain.width, plain.height, plain.scale], "\(viewport)")
            XCTAssertEqual(input.fitContent, plain.fitContent, "\(viewport)")
            XCTAssertEqual(try PreviewInput(data: try body(viewport, images: [String: Any]())).images, [:], "\(viewport)")
        }
    }

    func testImagesAtTheLimitsAreAccepted() throws {
        let png = try encoded(.png).base64EncodedString()
        let sixteen = Dictionary(uniqueKeysWithValues: (0..<16).map { ("https://example.com/\($0).png", png) })
        XCTAssertEqual(try PreviewInput(data: try body(["device_profile": "iphone-17-pro"], images: sixteen)).images.count, 16)
        let longest = "https://example.com/" + String(repeating: "a", count: 2048 - 20)
        XCTAssertEqual(try PreviewInput(data: try body([:], images: [longest: png])).images.keys.first, longest)
        let largest = Data(repeating: 7, count: 512 * 1024)
        XCTAssertEqual(try PreviewInput(data: try body([:], images: ["x": largest.base64EncodedString()])).images["x"], largest)
    }

    func testRejectsImagesOutsideTheLimits() throws {
        let png = try encoded(.png).base64EncodedString()
        let tooLarge = Data(repeating: 7, count: 512 * 1024 + 1).base64EncodedString()
        let quarter = Data(repeating: 7, count: 512 * 1024).base64EncodedString()
        let invalid: [Any] = [
            Dictionary(uniqueKeysWithValues: (0..<17).map { ("https://example.com/\($0).png", png) }),
            [Self.hotel: tooLarge],
            [Self.hotel: 1], [Self.hotel: NSNull()], [Self.hotel: ["base64": png]], [Self.hotel: true],
            [Self.hotel: "not base64!"], [Self.hotel: "QUJD="], [Self.hotel: png + "\n"],
            ["": png], [String(repeating: "a", count: 2049): png],
            [png], png, NSNull(),
            // Four entries of 512 KiB are within every per-image limit but not the 2 MiB request.
            Dictionary(uniqueKeysWithValues: (0..<4).map { ("https://example.com/\($0).png", quarter) }),
        ]
        for images in invalid {
            for viewport in Self.viewports {
                XCTAssertThrowsError(try PreviewInput(data: try body(viewport, images: images)), "\(viewport)") { error in
                    XCTAssertTrue(error is PreviewError, "\(error)")
                }
            }
        }
    }

    func testImagesThatDoNotDecodeAreLeftOut() throws {
        let images = [
            "png": try encoded(.png), "jpeg": try encoded(.jpeg), "webp": Self.webp,
            "garbage": Data("not an image".utf8), "empty": Data(),
            "truncated": try encoded(.png).prefix(40),
        ]
        let input = try PreviewInput(data: try body([:], images: images.mapValues { $0.base64EncodedString() }))
        XCTAssertEqual(input.images.count, 6)
        let decoded = input.decodedImages()
        XCTAssertEqual(Set(decoded.keys), ["png", "jpeg", "webp"])
        XCTAssertEqual(decoded["png"].map { [$0.width, $0.height] }, [3, 2])
        XCTAssertEqual(decoded["webp"].map { [$0.width, $0.height] }, [1, 1])
        XCTAssertEqual(try PreviewInput(data: try body([:])).decodedImages().count, 0)
    }

    func testLargeImagesAreBounded() throws {
        // Wider than the widest canvas at 3x: drawn no sharper than that.
        let wide = try PreviewInput(data: try body([:], images: ["wide": try encoded(.png, width: 3000, height: 30).base64EncodedString()]))
        XCTAssertEqual(wide.decodedImages()["wide"].map { [$0.width, $0.height] }, [2400, 24])
        // More source pixels than the budget: left out rather than decoded.
        let huge = try encoded(.png, width: 7072, height: 7072)
        XCTAssertLessThanOrEqual(huge.count, PreviewInput.maxImageBytes)
        XCTAssertEqual(try PreviewInput(data: try body([:], images: ["huge": huge.base64EncodedString()])).decodedImages().count, 0)
    }
}
