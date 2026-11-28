import Foundation
import LittlePressSurfaceSpec

/// Reads one answer-authorized raster image by opaque key (never a URL or path).
public typealias AegisImageReader = @Sendable (String, Int) async throws -> Data?

/// Saves one user-initiated canvas PNG export on the Host without returning a path or outcome to the program.
public typealias AegisImageSaver = @MainActor (_ filename: String, _ mediaType: String, _ data: Data) async throws -> Void

/// Answer-scoped Host image save capability for `aegis-quickjs-ui` 2.1.0+.
/// Carries an explicit `scope` identity so `AegisViewStore` invalidates a cached controller when
/// saving is enabled/disabled or switches to a different owning answer/playback scope.
public struct AegisImageSaveAccess {
    public let scope: AnyHashable
    public let save: AegisImageSaver

    public init(scope: AnyHashable, save: @escaping AegisImageSaver) {
        self.scope = scope
        self.save = save
    }
}

/// Answer-scoped Host image authorization for `aegis-quickjs-ui` 2.1.0+.
/// Requires an explicit `scope` identity (for example the owning answer or playback ID) so
/// `AegisViewStore` never reuses a cached controller across different image authorization scopes.
public struct AegisImageAccess {
    public let scope: AnyHashable
    public let allowedKeys: Set<String>?
    public let read: AegisImageReader

    public init(scope: AnyHashable, allowedKeys: Set<String>? = nil, read: @escaping AegisImageReader) {
        self.scope = scope
        self.allowedKeys = allowedKeys
        self.read = read
    }
}

/// Metadata verified directly from binary raster headers without decoding pixels.
public struct VerifiedAegisHostImage: Sendable, Equatable {
    public let mediaType: String
    public let width: Int
    public let height: Int

    public init(mediaType: String, width: Int, height: Int) {
        self.mediaType = mediaType
        self.width = width
        self.height = height
    }
}

/// Pure binary header inspector for Host-authorized raster images (`aegis-quickjs-ui` 2.1.0+).
/// Sniffs PNG/JPEG/WebP magic bytes and pixel dimensions without decoding pixels, rejecting SVG,
/// unsupported formats, malformed headers and decompression bombs against the verified manifest limits.
public enum AegisHostImageValidator {
    public static func isValidKey(_ key: String) -> Bool {
        guard !key.isEmpty, key.utf8.count <= 64 else { return false }
        var iterator = key.utf8.makeIterator()
        guard let first = iterator.next(), isAlnum(first) else { return false }
        while let byte = iterator.next() {
            if !(isAlnum(byte) || byte == 0x2e || byte == 0x5f || byte == 0x2d) { return false }
        }
        return true
    }

    public static func inspect(_ data: Data, limits: AegisUiImageLimits) -> VerifiedAegisHostImage? {
        guard !data.isEmpty, data.count <= limits.maxBytes else { return nil }
        let bytes = [UInt8](data)
        guard let parsed = parsePng(bytes) ?? parseJpeg(bytes) ?? parseWebp(bytes) else { return nil }
        guard limits.mediaTypes.contains(parsed.mediaType),
              parsed.width >= 1, parsed.width <= limits.maxSide,
              parsed.height >= 1, parsed.height <= limits.maxSide,
              Int64(parsed.width) * Int64(parsed.height) <= Int64(limits.maxPixels) else {
            return nil
        }
        return parsed
    }

    /// Strictly verifies an exported canvas PNG (`image/png` only) against manifest `image_limits`.
    public static func inspectPng(_ data: Data, limits: AegisUiImageLimits) -> VerifiedAegisHostImage? {
        guard let parsed = inspect(data, limits: limits), parsed.mediaType == "image/png" else { return nil }
        return parsed
    }

    public static func maxSaveBase64Length(_ limits: AegisUiImageLimits) -> Int {
        ((limits.maxBytes + 2) / 3) * 4
    }

    /// Sanitizes a suggested PNG filename: keeps only safe characters, strips control/bidi/path
    /// separators, caps the base name at 80 Unicode scalars, and always forces `.png`.
    public static func sanitizePngFilename(_ raw: String?) -> String {
        var scalars = Array((raw ?? "").unicodeScalars.lazy.filter(allowedInFilename))
        if scalars.count >= 4 {
            let tail = scalars.suffix(4).map { scalar -> UInt32 in
                (0x41...0x5A).contains(scalar.value) ? scalar.value + 0x20 : scalar.value
            }
            if tail == [0x2E, 0x70, 0x6E, 0x67] { // ".png"
                scalars.removeLast(4)
            }
        }
        scalars = trimFilenameEdges(scalars, leading: true)
        scalars = trimFilenameEdges(Array(scalars.prefix(80)), leading: false)
        let base = String(String.UnicodeScalarView(scalars))
        return (base.isEmpty ? "image" : base) + ".png"
    }

    private static func allowedInFilename(_ scalar: Unicode.Scalar) -> Bool {
        let v = scalar.value
        switch v {
        case 0x41...0x5A, 0x61...0x7A, 0x30...0x39: return true
        case 0x20, 0x2E, 0x5F, 0x2D, 0x28, 0x29: return true
        case 0x200B...0x200F, 0x2028, 0x2029, 0x202A...0x202E, 0x2066...0x2069, 0xFEFF: return false
        case 0xD800...0xDFFF: return false
        default: return v >= 0xA0
        }
    }

    private static func trimFilenameEdges(_ scalars: [Unicode.Scalar], leading: Bool) -> [Unicode.Scalar] {
        var slice = scalars[...]
        if leading { while let first = slice.first, first == " " || first == "." { slice = slice.dropFirst() } }
        while let last = slice.last, last == " " || last == "." { slice = slice.dropLast() }
        return Array(slice)
    }

    private static func isAlnum(_ byte: UInt8) -> Bool {
        (byte >= 0x30 && byte <= 0x39) || (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a)
    }

    private static func u16be(_ bytes: [UInt8], _ offset: Int) -> Int {
        (Int(bytes[offset]) << 8) | Int(bytes[offset + 1])
    }

    private static func u16le(_ bytes: [UInt8], _ offset: Int) -> Int {
        Int(bytes[offset]) | (Int(bytes[offset + 1]) << 8)
    }

    private static func u24le(_ bytes: [UInt8], _ offset: Int) -> Int {
        Int(bytes[offset]) | (Int(bytes[offset + 1]) << 8) | (Int(bytes[offset + 2]) << 16)
    }

    private static func u32be(_ bytes: [UInt8], _ offset: Int) -> UInt32 {
        (UInt32(bytes[offset]) << 24)
            | (UInt32(bytes[offset + 1]) << 16)
            | (UInt32(bytes[offset + 2]) << 8)
            | UInt32(bytes[offset + 3])
    }

    private static func parsePng(_ bytes: [UInt8]) -> VerifiedAegisHostImage? {
        guard bytes.count >= 24,
              bytes[0] == 0x89, bytes[1] == 0x50, bytes[2] == 0x4e, bytes[3] == 0x47,
              bytes[4] == 0x0d, bytes[5] == 0x0a, bytes[6] == 0x1a, bytes[7] == 0x0a,
              u32be(bytes, 8) == 13,
              bytes[12] == 0x49, bytes[13] == 0x48, bytes[14] == 0x44, bytes[15] == 0x52 else {
            return nil
        }
        let width = u32be(bytes, 16)
        let height = u32be(bytes, 20)
        guard width >= 1, height >= 1, width <= 65_536, height <= 65_536 else { return nil }
        return VerifiedAegisHostImage(mediaType: "image/png", width: Int(width), height: Int(height))
    }

    private static func parseJpeg(_ bytes: [UInt8]) -> VerifiedAegisHostImage? {
        guard bytes.count >= 4, bytes[0] == 0xff, bytes[1] == 0xd8 else { return nil }
        var offset = 2
        while offset + 1 < bytes.count {
            guard bytes[offset] == 0xff else { return nil }
            while offset < bytes.count && bytes[offset] == 0xff { offset += 1 }
            guard offset < bytes.count else { return nil }
            let marker = bytes[offset]
            offset += 1
            if marker == 0x00 || marker == 0x01 || (marker >= 0xd0 && marker <= 0xd8) { continue }
            if marker == 0xd9 || marker == 0xda { return nil }
            guard offset + 2 <= bytes.count else { return nil }
            let length = u16be(bytes, offset)
            guard length >= 2, offset + length <= bytes.count else { return nil }
            let isSof = (marker >= 0xc0 && marker <= 0xc3)
                || (marker >= 0xc5 && marker <= 0xc7)
                || (marker >= 0xc9 && marker <= 0xcb)
                || (marker >= 0xcd && marker <= 0xcf)
            if isSof {
                guard length >= 7, offset + 7 <= bytes.count else { return nil }
                let height = u16be(bytes, offset + 3)
                let width = u16be(bytes, offset + 5)
                guard width >= 1, height >= 1 else { return nil }
                return VerifiedAegisHostImage(mediaType: "image/jpeg", width: width, height: height)
            }
            offset += length
        }
        return nil
    }

    private static func parseWebp(_ bytes: [UInt8]) -> VerifiedAegisHostImage? {
        guard bytes.count >= 30,
              bytes[0] == 0x52, bytes[1] == 0x49, bytes[2] == 0x46, bytes[3] == 0x46,
              bytes[8] == 0x57, bytes[9] == 0x45, bytes[10] == 0x42, bytes[11] == 0x50 else {
            return nil
        }
        let c0 = bytes[12], c1 = bytes[13], c2 = bytes[14], c3 = bytes[15]
        if c0 == 0x56 && c1 == 0x50 && c2 == 0x38 && c3 == 0x20 {
            guard bytes[23] == 0x9d, bytes[24] == 0x01, bytes[25] == 0x2a else { return nil }
            let width = u16le(bytes, 26) & 0x3fff
            let height = u16le(bytes, 28) & 0x3fff
            return (width >= 1 && height >= 1) ? VerifiedAegisHostImage(mediaType: "image/webp", width: width, height: height) : nil
        }
        if c0 == 0x56 && c1 == 0x50 && c2 == 0x38 && c3 == 0x4c {
            guard bytes.count >= 25, bytes[20] == 0x2f else { return nil }
            let bits = UInt32(bytes[21])
                | (UInt32(bytes[22]) << 8)
                | (UInt32(bytes[23]) << 16)
                | (UInt32(bytes[24]) << 24)
            let width = Int(bits & 0x3fff) + 1
            let height = Int((bits >> 14) & 0x3fff) + 1
            return (width >= 1 && height >= 1) ? VerifiedAegisHostImage(mediaType: "image/webp", width: width, height: height) : nil
        }
        if c0 == 0x56 && c1 == 0x50 && c2 == 0x38 && c3 == 0x58 {
            let width = u24le(bytes, 24) + 1
            let height = u24le(bytes, 27) + 1
            return (width >= 1 && height >= 1) ? VerifiedAegisHostImage(mediaType: "image/webp", width: width, height: height) : nil
        }
        return nil
    }
}
