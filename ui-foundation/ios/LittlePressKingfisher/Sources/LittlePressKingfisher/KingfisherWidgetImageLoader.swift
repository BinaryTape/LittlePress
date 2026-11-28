#if canImport(UIKit)
import UIKit
import Combine
import ImageIO
import Kingfisher
import LittlePressSwiftUI

/// Optional iOS adapter. Keep one instance per Host; it never changes Kingfisher's global defaults.
@available(iOS 18.0, *)
@MainActor public final class KingfisherWidgetImageLoader: WidgetImageLoader, ObservableObject {
    private let allowsURL: @Sendable (URL) -> Bool
    private let allowedSchemes: Set<String>
    private let manager: KingfisherManager

    public init(
        allowedSchemes: Set<String> = ["http", "https"],
        allowsURL: @escaping @Sendable (URL) -> Bool = { _ in true }
    ) {
        self.allowsURL = allowsURL
        self.allowedSchemes = Set(allowedSchemes.map { $0.lowercased() })
        let cache = ImageCache(name: "ai.littlepress.widget-images")
        cache.memoryStorage.config.totalCostLimit = 32 * 1024 * 1024
        cache.diskStorage.config.sizeLimit = 64 * 1024 * 1024
        let downloader = ImageDownloader(name: "ai.littlepress.widget-images")
        downloader.downloadTimeout = 20
        self.manager = KingfisherManager(downloader: downloader, cache: cache)
    }

    public func loadImage(url: URL, pixelSize: CGSize) async -> UIImage? {
        guard Self.allowed(url, allowedSchemes: allowedSchemes, predicate: allowsURL), pixelSize.width > 0, pixelSize.height > 0 else { return nil }
        let policy = allowsURL
        let schemes = allowedSchemes
        let redirect = AnyRedirectHandler { _, _, request, done in
            done(request.url.map { Self.allowed($0, allowedSchemes: schemes, predicate: policy) } == true ? request : nil)
        }
        let size = CGSize(width: min(2048, pixelSize.width), height: min(2048, pixelSize.height))
        do {
            let result = try await manager.retrieveImage(with: url, options: [
                .processor(CoverDownsamplingProcessor(pixelSize: size)), .scaleFactor(1),
                .onlyLoadFirstFrame, .cacheOriginalImage, .redirectHandler(redirect)
            ])
            guard !Task.isCancelled else { return nil }
            return result.image
        } catch { return nil }
    }

    nonisolated private static func allowed(
        _ url: URL,
        allowedSchemes: Set<String>,
        predicate: @Sendable (URL) -> Bool
    ) -> Bool {
        guard let scheme = url.scheme?.lowercased(), allowedSchemes.contains(scheme) else { return false }
        return url.host?.isEmpty == false && url.user == nil && url.password == nil && predicate(url)
    }
}
/// The short edge must cover the drawn rectangle before it is cropped to fill.
struct CoverDownsamplingProcessor: ImageProcessor {
    let pixelSize: CGSize
    var identifier: String { "ai.littlepress.cover.\(pixelSize.width)x\(pixelSize.height).v1" }

    func process(item: ImageProcessItem, options: KingfisherParsedOptionsInfo) -> UIImage? {
        switch item {
        case .image(let image):
            let width = image.size.width * image.scale
            let height = image.size.height * image.scale
            guard width > 0, height > 0 else { return nil }
            let scale = min(1, max(pixelSize.width / width, pixelSize.height / height), 2048 / max(width, height))
            guard scale < 1 else { return image }
            let size = CGSize(width: min(2048, ceil(width * scale)), height: min(2048, ceil(height * scale)))
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            return UIGraphicsImageRenderer(size: size, format: format).image { _ in
                image.draw(in: CGRect(origin: .zero, size: size))
            }
        case .data(let data):
            guard let source = CGImageSourceCreateWithData(data as CFData, nil),
                  let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
                  let rawWidth = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue,
                  let rawHeight = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue,
                  rawWidth > 0, rawHeight > 0 else { return nil }
            let orientation = (properties[kCGImagePropertyOrientation] as? NSNumber)?.intValue ?? 1
            let rotated = (5...8).contains(orientation)
            let width = rotated ? rawHeight : rawWidth
            let height = rotated ? rawWidth : rawHeight
            let scale = min(1, max(pixelSize.width / width, pixelSize.height / height))
            let longest = min(2048, ceil(max(width, height) * scale))
            let options: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceShouldCacheImmediately: true,
                kCGImageSourceThumbnailMaxPixelSize: longest
            ]
            guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
            return UIImage(cgImage: image)
        }
    }
}
#endif
