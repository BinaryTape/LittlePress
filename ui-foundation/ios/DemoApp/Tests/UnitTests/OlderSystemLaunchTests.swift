import XCTest

/// The app starts on iOS 18, its oldest system, although CI runs it on a newer one.
final class OlderSystemLaunchTests: XCTestCase {
    /// `libswiftWebKit.dylib` came after iOS 18, and an app that links it is stopped at launch there.
    /// WebKit's Swift-only methods, such as `callAsyncJavaScript`, link it; their Objective-C
    /// versions (`__callAsyncJavaScript`) do not.
    func testTheAppDoesNotLinkTheWebKitOverlay() throws {
        let app = Bundle.main.bundleURL
        // A Debug build keeps the app's code in a library beside the executable.
        let binaries = ["LittlePressDemo", "LittlePressDemo.debug.dylib"].map(app.appendingPathComponent)
            .filter { FileManager.default.fileExists(atPath: $0.path) }
        XCTAssertFalse(binaries.isEmpty)
        for binary in binaries {
            let linked = try Data(contentsOf: binary, options: .mappedIfSafe).range(of: Data("/usr/lib/swift/libswiftWebKit.dylib".utf8)) != nil
            XCTAssertFalse(linked, "\(binary.lastPathComponent) links libswiftWebKit.dylib")
        }
    }
}
