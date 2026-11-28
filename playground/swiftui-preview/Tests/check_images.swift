import AppKit
import ImageIO
import UniformTypeIdentifiers

// Check Host-supplied images against a running Catalyst worker. SwiftPM only covers parsing and
// decoding; only the app shows the image reaching the renderer in place of its placeholder.
// Start the worker first (./playground/swiftui-preview/scripts/dev-swiftui-preview.sh), then from the repo root run:
//   xcrun swift -module-cache-path playground/swiftui-preview/build/module-cache playground/swiftui-preview/Tests/check_images.swift
// It reads LITTLEPRESS_SWIFTUI_PREVIEW_PORT (default 8211), fetches nothing and calls no model.

func fail(_ message: String) -> Never { fputs("\(message)\n", stderr); exit(1) }
func require(_ condition: Bool, _ message: @autoclosure () -> String) { if !condition { fail(message()) } }

let port = ProcessInfo.processInfo.environment["LITTLEPRESS_SWIFTUI_PREVIEW_PORT"] ?? "8211"
let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
let evidence = root.appendingPathComponent("build/images")
try FileManager.default.createDirectory(at: evidence, withIntermediateDirectories: true)

let swatchURL = "https://example.test/swatch.png"
let hotelURL = "https://littlepress.ai/samples/images/hotel-1.webp"
let brokenURL = "https://example.test/broken.png"

/// A solid magenta PNG: a colour no part of the neutral renderer draws.
func swatch() -> Data {
    let context = CGContext(data: nil, width: 300, height: 200, bitsPerComponent: 8, bytesPerRow: 0,
                            space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    context.setFillColor(red: 1, green: 0, blue: 1, alpha: 1)
    context.fill(CGRect(x: 0, y: 0, width: 300, height: 200))
    let output = NSMutableData()
    let destination = CGImageDestinationCreateWithData(output, UTType.png.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(destination, context.makeImage()!, nil)
    require(CGImageDestinationFinalize(destination), "Cannot encode the swatch")
    return output as Data
}

// The site's own sample photo, as the Host would hand it over: a real WebP.
let hotel = try Data(contentsOf: root.deletingLastPathComponent().deletingLastPathComponent()
    .appendingPathComponent("website/public/samples/images/hotel-1.webp"))
let images: [String: String] = [
    swatchURL: swatch().base64EncodedString(),
    hotelURL: hotel.base64EncodedString(),
    // Valid base64, not an image: left out, so this one keeps its placeholder.
    brokenURL: Data("not an image".utf8).base64EncodedString(),
]

let surface: [String: Any] = [
    "surface_id": "images", "catalog": ["id": "base"],
    "protocol": [
        "version": "v1.0", "schema": "agent_to_renderer",
        "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48", "media_type": "application/a2ui+json",
    ],
    "messages": [["version": "v1.0", "createSurface": ["surfaceId": "images", "catalogId": "base", "components": [
        ["id": "root", "component": "LPStack_Default", "axis": "vertical", "children": ["swatch", "hotel", "broken"]],
        ["id": "swatch", "component": "LPImage_Default", "source": swatchURL, "alt": "Swatch", "ratio": "wide"],
        ["id": "hotel", "component": "LPImage_Default", "source": hotelURL, "alt": "Hotel", "ratio": "wide"],
        ["id": "broken", "component": "LPImage_Default", "source": brokenURL, "alt": "Broken", "ratio": "wide"],
    ]]]],
]

let session = URLSession(configuration: {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.connectionProxyDictionary = [:]
    configuration.timeoutIntervalForRequest = 30
    return configuration
}())
var captures = 0

func post(_ body: [String: Any]) async throws -> (Int, Data, [String: String]) {
    var request = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/render")!)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONSerialization.data(withJSONObject: body)
    let (data, response) = try await session.data(for: request)
    let http = response as! HTTPURLResponse
    var headers: [String: String] = [:]
    for (key, value) in http.allHeaderFields { headers[String(describing: key).lowercased()] = String(describing: value) }
    return (http.statusCode, data, headers)
}

/// The components the worker reports as missing from the Host asset registry.
func missing(_ headers: [String: String]) -> Set<String> {
    let messages = (try? JSONSerialization.jsonObject(with: Data((headers["x-littlepress-preview-diagnostics"] ?? "[]").utf8))) as? [String] ?? []
    return Set(messages.compactMap { message in
        guard message.hasPrefix("missing_asset: ") else { return nil }
        return message.dropFirst("missing_asset: ".count).split(separator: " ").first.map(String.init)
    })
}

func magentaPixels(_ png: Data) -> Int {
    guard let image = NSImage(data: png)?.cgImage(forProposedRect: nil, context: nil, hints: nil) else { fail("Invalid PNG") }
    let width = image.width, height = image.height
    var pixels = [UInt8](repeating: 0, count: width * height * 4)
    pixels.withUnsafeMutableBytes { data in
        let context = CGContext(data: data.baseAddress, width: width, height: height, bitsPerComponent: 8,
                                bytesPerRow: width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    }
    var count = 0
    for index in stride(from: 0, to: pixels.count, by: 4) where pixels[index] > 230 && pixels[index + 1] < 40 && pixels[index + 2] > 230 {
        count += 1
    }
    return count
}

@MainActor func render(_ viewport: [String: Any], images: [String: String]?) async throws -> (missing: Set<String>, magenta: Int, headers: [String: String]) {
    var body = viewport
    body["surface"] = surface
    if let images { body["images"] = images }
    let (status, data, headers) = try await post(body)
    require(status == 200, "Render failed with \(status): \(String(decoding: data.prefix(200), as: UTF8.self))")
    try data.write(to: evidence.appendingPathComponent("capture-\(captures).png"))
    captures += 1
    return (missing(headers), magentaPixels(data), headers)
}

let viewports: [(String, [String: Any])] = [
    ("device profile", ["device_profile": "iphone-17-pro"]),
    ("custom size", ["width_pt": 402, "height_pt": 1600, "scale": 2]),
    ("full page", ["width_pt": 402, "fit_content": true]),
]

// Without images every image is the placeholder, as before.
let plain = try await render(["device_profile": "iphone-17-pro"], images: nil)
require(plain.missing == ["swatch", "hotel", "broken"], "Without images all three must be missing: \(plain.missing)")
require(plain.magenta == 0, "Without images nothing may draw the swatch: \(plain.magenta) px")

for (name, viewport) in viewports {
    let result = try await render(viewport, images: images)
    // The swatch and the WebP photo are drawn; only the undecodable entry keeps its placeholder.
    require(result.missing == ["broken"], "\(name): only the undecodable image may be missing: \(result.missing)")
    require(result.magenta > 10_000, "\(name): the supplied swatch must be drawn: \(result.magenta) px")
    if viewport["fit_content"] != nil { require(result.headers["x-littlepress-preview-content-height"] != nil, "\(name): content height missing") }
}

// Too many images is invalid input, rejected before rendering; the worker stays healthy.
let seventeen = Dictionary(uniqueKeysWithValues: (0..<17).map { ("https://example.test/\($0).png", images[swatchURL]!) })
let (status, _, _) = try await post(["surface": surface, "device_profile": "iphone-17-pro", "images": seventeen])
require(status == 422, "17 images must be rejected as invalid input: \(status)")
let (health, _) = try await session.data(from: URL(string: "http://127.0.0.1:\(port)/health")!)
require((try JSONSerialization.jsonObject(with: health) as? [String: String])?["status"] == "ok", "Worker must stay healthy")

print("SwiftUI images: PNG and WebP drawn in place of the placeholder at every viewport, undecodable entry skipped, 17 images rejected (PNGs in build/images)")
