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
        // Chat, Aegis and Examples, switched from a side menu.
        let environment = ProcessInfo.processInfo.environment
        if let path = environment["LP_WIDGET_BUNDLE_FILE"] {
            // UI tests only: one bundle from a file (see `BundleFileScreen`).
            window.rootViewController = UIHostingController(rootView: BundleFileScreen(path: path, hostTakesLinks: environment["LP_HOST_TAKES_LINKS"] == "1"))
        } else {
            // `LP_EXAMPLE=program/orbits` (or `widget/…`, `answer/…`, `report/…`) opens on that example.
            window.rootViewController = UIHostingController(rootView: DemoRootView(example: ExampleRef(environment["LP_EXAMPLE"])))
        }
        DemoLook.Mode.saved.apply(to: [window])
        window.makeKeyAndVisible()
        self.window = window
    }
}
