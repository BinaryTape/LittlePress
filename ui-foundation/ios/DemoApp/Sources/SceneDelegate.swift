import SwiftUI
import UIKit

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        guard let windowScene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: windowScene)
        // The sample browser separates Aegis mini apps from saved Widget examples.
        let environment = ProcessInfo.processInfo.environment
        if let path = environment["LP_WIDGET_BUNDLE_FILE"] {
            // UI tests only: one bundle from a file (see `BundleFileScreen`).
            window.rootViewController = UIHostingController(rootView: BundleFileScreen(path: path, hostTakesLinks: environment["LP_HOST_TAKES_LINKS"] == "1"))
        } else {
            window.rootViewController = UIHostingController(rootView: WidgetSampleScreen())
        }
        window.makeKeyAndVisible()
        self.window = window
    }
}
