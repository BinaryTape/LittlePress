import Foundation
import CoreFoundation
import ImageIO

/// With `fitContent` the image is as tall as the content, up to `height`; without it the
/// canvas is exactly `height` tall.
public struct PreviewInput {
    /// Tallest full-page image; longer content is cut here and reported as overset.
    public static let fullPageMaxHeight = 4000.0
    /// Full-page images are always 2x: sharp enough, and under half the memory of 3x.
    public static let fullPageScale = 2.0
    public static let maxImages = 16
    public static let maxImageBytes = 512 * 1024
    public static let maxImageURLLength = 2048
    /// Longest edge of a decoded image: the widest canvas (800 pt) at the highest scale (3x).
    public static let maxImagePixelSize = 2400
    /// A larger source is left out rather than decoded, so a small file cannot claim gigabytes.
    public static let maxImageSourcePixels = 50_000_000

    public let surface: Data
    public let width: Double
    public let height: Double
    public let scale: Double
    public let fitContent: Bool
    /// `images`: the URL each image has in the surface data, mapped to its encoded bytes
    /// (sent as standard base64). The worker never downloads an image; like an app using the
    /// SDK, the caller hands over the ones it has.
    public let images: [String: Data]
    public var pixelWidth: Int { Int((width * scale).rounded()) }
    public var pixelHeight: Int { pixelHeight(canvas: height) }
    public func pixelHeight(canvas: Double) -> Int { Int((canvas * scale).rounded()) }

    /// The canvas height for content that measured `fitting` points tall.
    public func canvasHeight(fitting: Double) -> Double {
        guard fitContent else { return height }
        return min(max(fitting.rounded(.up), 1), height)
    }

    /// The measured content height in points, as the response header carries it: "1570" or "1570.33".
    public static func contentHeightText(_ value: Double) -> String {
        var text = String(format: "%.2f", locale: Locale(identifier: "en_US_POSIX"), value)
        while text.hasSuffix("0") { text.removeLast() }
        if text.hasSuffix(".") { text.removeLast() }
        return text
    }

    public init(data: Data) throws {
        guard data.count <= 2 * 1024 * 1024 else { throw PreviewError.invalid("Request exceeds 2 MiB") }
        // Bound nesting before the Foundation parser touches untrusted JSON.
        var depth = 0, quoted = false, escaped = false
        for byte in data {
            if quoted {
                if escaped { escaped = false }
                else if byte == 92 { escaped = true }
                else if byte == 34 { quoted = false }
            } else if byte == 34 { quoted = true }
            else if byte == 91 || byte == 123 {
                depth += 1
                guard depth <= 48 else { throw PreviewError.invalid("JSON nesting limit") }
            } else if byte == 93 || byte == 125 { depth -= 1 }
        }
        guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(object.keys).isSubset(of: ["surface", "device_profile", "width_pt", "height_pt", "scale", "fit_content", "images"]),
              let surface = object["surface"] as? [String: Any] else {
            throw PreviewError.invalid("Expected surface and preview dimensions")
        }
        self.surface = try JSONSerialization.data(withJSONObject: surface)
        images = try Self.images(object["images"])
        if let value = object["fit_content"] {
            guard let flag = value as? NSNumber, CFGetTypeID(flag) == CFBooleanGetTypeID() else {
                throw PreviewError.invalid("fit_content must be a boolean")
            }
            fitContent = flag.boolValue
        } else { fitContent = false }
        if let profile = object["device_profile"] {
            guard profile as? String == "iphone-17-pro", object["fit_content"] == nil,
                  object["width_pt"] == nil, object["height_pt"] == nil, object["scale"] == nil else {
                throw PreviewError.invalid("Fixed profile cannot override dimensions")
            }
            width = 402; height = 874; scale = 3
        } else {
            func number(_ key: String, _ fallback: Double) throws -> Double {
                guard let value = object[key] else { return fallback }
                guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), n.doubleValue.isFinite else {
                    throw PreviewError.invalid("Invalid dimension")
                }
                return n.doubleValue
            }
            width = try number("width_pt", 402)
            if fitContent {
                height = try number("height_pt", Self.fullPageMaxHeight)
                scale = try number("scale", Self.fullPageScale)
                guard (320...800).contains(width), (200...Self.fullPageMaxHeight).contains(height), scale == Self.fullPageScale else {
                    throw PreviewError.invalid("Unsupported full-page dimensions")
                }
            } else {
                height = try number("height_pt", 874)
                scale = try number("scale", 3)
                guard (320...800).contains(width), (200...1600).contains(height), [1.0, 2.0, 3.0].contains(scale) else {
                    throw PreviewError.invalid("Unsupported preview dimensions")
                }
            }
        }
    }

    private static func images(_ value: Any?) throws -> [String: Data] {
        guard let value else { return [:] }
        guard let entries = value as? [String: Any], entries.count <= maxImages else {
            throw PreviewError.invalid("images must be an object of at most \(maxImages) entries")
        }
        var images: [String: Data] = [:]
        for (url, encoded) in entries {
            guard (1...maxImageURLLength).contains(url.utf16.count) else { throw PreviewError.invalid("Invalid image URL") }
            // Standard, padded base64 only: Foundation alone would also take surplus "=".
            guard let text = encoded as? String, let bytes = Data(base64Encoded: text), bytes.base64EncodedString() == text else {
                throw PreviewError.invalid("Image data must be base64 text")
            }
            guard bytes.count <= maxImageBytes else { throw PreviewError.invalid("Image exceeds 512 KiB") }
            images[url] = bytes
        }
        return images
    }

    /// The supplied images that decode (WebP, PNG, JPEG), by URL. One that does not decode is
    /// left out, so the renderer draws its usual placeholder for it instead of failing the render.
    /// Decoding happens here, on the caller's thread, not lazily while UIKit draws.
    public func decodedImages() -> [String: CGImage] {
        images.compactMapValues { bytes in
            guard let source = CGImageSourceCreateWithData(bytes as CFData, nil), CGImageSourceGetCount(source) > 0,
                  let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
                  let width = properties[kCGImagePropertyPixelWidth] as? Int,
                  let height = properties[kCGImagePropertyPixelHeight] as? Int,
                  width > 0, height > 0, width * height <= Self.maxImageSourcePixels else { return nil }
            let options: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: Self.maxImagePixelSize,
                kCGImageSourceShouldCacheImmediately: true,
            ]
            return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
        }
    }
}

public enum PreviewError: Error, CustomStringConvertible {
    case invalid(String)
    public var description: String { switch self { case let .invalid(message): return message } }
}

public struct HTTPRequest {
    public let method: String
    public let path: String
    public let body: Data

    /// Only the small, non-chunked HTTP subset used by the loopback Python proxy.
    public static func parse(_ data: Data) throws -> HTTPRequest? {
        guard data.count <= 2 * 1024 * 1024 + 8192 else { throw PreviewError.invalid("HTTP request too large") }
        guard let end = data.range(of: Data("\r\n\r\n".utf8)) else {
            guard data.count <= 8192 else { throw PreviewError.invalid("HTTP headers too large") }
            return nil
        }
        guard end.lowerBound <= 8192,
              let header = String(data: data[..<end.lowerBound], encoding: .ascii) else {
            throw PreviewError.invalid("Invalid HTTP headers")
        }
        let lines = header.components(separatedBy: "\r\n")
        let first = lines[0].split(separator: " ")
        guard first.count == 3, first[2] == "HTTP/1.1" else { throw PreviewError.invalid("Expected HTTP/1.1") }
        var fields: [String: String] = [:]
        for line in lines.dropFirst() {
            guard !line.hasPrefix(" "), !line.hasPrefix("\t"), let separator = line.firstIndex(of: ":") else {
                throw PreviewError.invalid("Invalid HTTP field")
            }
            let key = line[..<separator].lowercased()
            guard fields[key] == nil else { throw PreviewError.invalid("Duplicate HTTP field") }
            fields[key] = String(line[line.index(after: separator)...]).trimmingCharacters(in: .whitespaces)
        }
        guard fields["transfer-encoding"] == nil else { throw PreviewError.invalid("Chunked requests are not supported") }
        let rawLength = fields["content-length"] ?? "0"
        guard !rawLength.isEmpty, rawLength.allSatisfy({ $0.isASCII && $0.isNumber }),
              let length = Int(rawLength), length <= 2 * 1024 * 1024 else { throw PreviewError.invalid("Invalid Content-Length") }
        if first[0] == "POST" {
            guard fields["content-type"]?.split(separator: ";").first?.lowercased() == "application/json",
                  fields["content-length"] != nil else { throw PreviewError.invalid("Expected JSON with Content-Length") }
        }
        let available = data.count - end.upperBound
        guard available <= length else { throw PreviewError.invalid("Pipelined requests are not supported") }
        guard available == length else { return nil }
        return HTTPRequest(method: String(first[0]), path: String(first[1]), body: data[end.upperBound...])
    }
}
