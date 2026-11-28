#if canImport(UIKit)
import UIKit

/// A Host can replace the optional network adapter with its own image library.
/// Pixel size is the drawn size at the current screen scale. Honour task cancellation.
@MainActor public protocol WidgetImageLoader: AnyObject {
    func loadImage(url: URL, pixelSize: CGSize) async -> UIImage?
}
#endif
