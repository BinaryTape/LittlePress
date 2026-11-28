import UIKit
import SwiftUI
import LittlePressSurfaceSpec
import LittlePressSwiftUI

@main @MainActor final class PreviewApplication: UIResponder, UIApplicationDelegate {
    var rootController: UIViewController?
    var controller: UIHostingController<AnyView>?
    var server: PreviewHTTPServer?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        #if !targetEnvironment(macCatalyst) || !DEBUG
        fputs("SwiftUI preview requires a local-debug Mac Catalyst build\n", stderr); exit(78)
        #endif
        let env = ProcessInfo.processInfo.environment
        guard env["LITTLEPRESS_PLAYGROUND_ENV"] == "local-debug", env["LITTLEPRESS_LOCAL_NATIVE_PREVIEW"] == "1",
              let port = UInt16(env["LITTLEPRESS_SWIFTUI_PREVIEW_PORT"] ?? "8211"), port >= 1024 else {
            fputs("SwiftUI preview requires explicit local-debug opt-in\n", stderr); exit(78)
        }
        // The window itself is made by PreviewSceneDelegate: UIKit on macOS 27 traps an app
        // that has not adopted the scene lifecycle, so the window can only exist once a scene does.
        let parent = UIViewController()
        let controller = UIHostingController(rootView: AnyView(EmptyView()))
        controller.safeAreaRegions = []
        parent.addChild(controller)
        parent.view.addSubview(controller.view)
        controller.didMove(toParent: parent)
        self.rootController = parent; self.controller = controller
        let server = PreviewHTTPServer(releaseVersion: StaticSurfaceDecoder.rendererVersion)
        if let override = env["LITTLEPRESS_SWIFTUI_WATCHDOG_DEADLINE_SECONDS"], let seconds = TimeInterval(override) {
            server.watchdogDeadline = seconds
        }
        self.server = server
        server.render = { [weak self] body, reply in
          DispatchQueue.global(qos: .userInitiated).async {
            do {
                let input = try PreviewInput(data: body)
                let surface = try StaticSurfaceDecoder.decode(input.surface)
                // The Host's images, decoded off the main thread; one that does not decode is
                // left out and drawn as the renderer's usual placeholder.
                let images = input.decodedImages().mapValues { UIImage(cgImage: $0) }
                Task { @MainActor in
                    guard let self else { return }
                    do {
                        let result = try await self.capture(surface, input: input, images: images)
                        reply(200, result.0, result.1)
                    } catch { reply(422, Self.errorData(error), ["Content-Type": "application/json"]) }
                }
            } catch { reply(422, Self.errorData(error), ["Content-Type": "application/json"]) }
          }
        }
        do { try server.start(port: port) }
        catch { fputs("Cannot bind local SwiftUI preview: \(error)\n", stderr); exit(1) }
        return true
    }

    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: "Default", sessionRole: session.role)
        configuration.delegateClass = PreviewSceneDelegate.self
        return configuration
    }

    nonisolated static func errorData(_ error: Error) -> Data {
        (try? JSONSerialization.data(withJSONObject: ["error": String(describing: error)])) ?? Data()
    }

    func preparePreview() {
        guard let controller, let server else { return }
        controller.rootView = AnyView(Text("LittlePress"))
        controller.view.frame = CGRect(x: 0, y: 0, width: 64, height: 64)
        controller.view.backgroundColor = .white
        controller.view.setNeedsLayout()
        controller.view.layoutIfNeeded()
        do {
            _ = try snapshot(controller.view, scale: 1, width: 64, height: 64)
            controller.rootView = AnyView(EmptyView())
            server.markReady()
        } catch {
            fputs("SwiftUI preview could not draw its first frame: \(error)\n", stderr)
            exit(1)
        }
    }

    func capture(_ surface: StaticSurface, input: PreviewInput, images: [String: UIImage]) async throws -> (Data, [String: String]) {
        guard let controller else { throw PreviewError.invalid("Native host unavailable") }
        // The renderer draws and diagnoses the built-in Atlas compositions itself. Images are the
        // SDK's Host asset registry, keyed by the URL in the surface data; nothing is fetched.
        var diagnostics = StaticSurfaceView.diagnostics(surface: surface, images: images)
        let content = StaticSurfaceView(surface: surface, images: images)
            .environment(\.colorScheme, .light)
            .environment(\.dynamicTypeSize, .large)
            .transaction { $0.animation = nil }
        let fitting: CGSize
        let height: CGFloat
        if input.fitContent {
            // A full page is measured after the tree has laid out once and settled, not before.
            // Some components size themselves in a second pass (a pinned comparison table
            // levels its two columns' rows through a preference), so a first-pass measurement
            // comes out short and the bottom of the report was cut off. The same view identity
            // is kept through the measurement, so that settled state is what gets measured.
            let identity = UUID()
            controller.rootView = AnyView(content.frame(width: input.width).fixedSize(horizontal: false, vertical: true)
                .frame(width: input.width, alignment: .topLeading).id(identity))
            controller.view.frame = CGRect(x: 0, y: 0, width: input.width, height: input.canvasHeight(fitting: .greatestFiniteMagnitude))
            controller.view.backgroundColor = .white
            controller.view.setNeedsLayout(); controller.view.layoutIfNeeded()
            await Task.yield()
            controller.view.layoutIfNeeded()
            fitting = controller.sizeThatFits(in: CGSize(width: input.width, height: 100_000))
            height = input.canvasHeight(fitting: fitting.height)
            // Give SwiftUI the capped height too; a width-only frame centers an oversized
            // fixed-size tree in UIKit's shorter view and loses the start of a long report.
            controller.rootView = AnyView(content.frame(width: input.width).fixedSize(horizontal: false, vertical: true)
                .frame(width: input.width, height: height, alignment: .topLeading).id(identity))
            controller.view.frame = CGRect(x: 0, y: 0, width: input.width, height: height)
            controller.view.setNeedsLayout(); controller.view.layoutIfNeeded()
            await Task.yield()
            controller.view.layoutIfNeeded()
        } else {
            controller.rootView = AnyView(content.frame(width: input.width, alignment: .topLeading).id(UUID()))
            fitting = controller.sizeThatFits(in: CGSize(width: input.width, height: 100_000))
            height = input.canvasHeight(fitting: fitting.height)
            controller.rootView = AnyView(content.frame(width: input.width).fixedSize(horizontal: false, vertical: true)
                .frame(width: input.width, height: height, alignment: .topLeading).clipped().id(UUID()))
            controller.view.frame = CGRect(x: 0, y: 0, width: input.width, height: height)
            controller.view.backgroundColor = .white
            controller.view.setNeedsLayout(); controller.view.layoutIfNeeded()
            await Task.yield()
            controller.view.layoutIfNeeded()
        }
        if fitting.height > input.height + 1 {
            diagnostics.insert(PreviewDiagnostic(code: "viewport_overset", componentId: "root", message: "Content exceeds fixed preview height"), at: 0)
        }
        let widthPx = input.pixelWidth
        let heightPx = input.pixelHeight(canvas: height)
        let png = try snapshot(controller.view, scale: input.scale, width: widthPx, height: heightPx)
        // Clear the previous request's values; a future snapshot starts with its own tree.
        controller.rootView = AnyView(EmptyView())
        let messages = diagnostics.prefix(20).map { "\($0.code): \($0.componentId) \($0.message)" }
        let diagnosticJSON = String(data: try JSONSerialization.data(withJSONObject: messages), encoding: .utf8)!
        let asciiJSON = diagnosticJSON.unicodeScalars.map { $0.isASCII ? String($0) : "?" }.joined()
        var headers = ["Content-Type": "image/png", "X-LittlePress-Preview-Width": String(widthPx),
                       "X-LittlePress-Preview-Height": String(heightPx), "X-LittlePress-Preview-Density": String(input.scale),
                       "X-LittlePress-Preview-Diagnostics": asciiJSON]
        if input.fitContent {
            // The page compares this with the image height to know the image is whole.
            headers["X-LittlePress-Preview-Content-Height"] = PreviewInput.contentHeightText(fitting.height)
        }
        return (png, headers)
    }

    private func snapshot(_ view: UIView, scale: CGFloat, width: Int, height: Int) throws -> Data {
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        format.opaque = true
        format.preferredRange = .standard
        var complete = false
        let image = UIGraphicsImageRenderer(bounds: view.bounds, format: format).image { _ in
            complete = view.drawHierarchy(in: view.bounds, afterScreenUpdates: true)
        }
        guard complete, let png = image.pngData(), let cg = image.cgImage,
              cg.width == width, cg.height == height else {
            throw PreviewError.invalid("Incomplete UIKit snapshot")
        }
        return png
    }
}

/// Hosts the capture controller in the app's one window, created when UIKit connects the scene.
@objc(PreviewSceneDelegate) @MainActor final class PreviewSceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene,
              let app = UIApplication.shared.delegate as? PreviewApplication else { return }
        let window = UIWindow(windowScene: windowScene)
        window.rootViewController = app.rootController
        window.overrideUserInterfaceStyle = .light
        CATransaction.begin()
        CATransaction.setCompletionBlock {
            Task { @MainActor in app.preparePreview() }
        }
        window.makeKeyAndVisible()
        self.window = window
        CATransaction.commit()
    }
}
