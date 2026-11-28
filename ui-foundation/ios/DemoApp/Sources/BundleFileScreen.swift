import LittlePressSurfaceSpec
import LittlePressSwiftUI
import SwiftUI

/// For UI tests only: with `LP_WIDGET_BUNDLE_FILE=<path>` the app shows that one Widget bundle
/// instead of the sample browser. With `LP_HOST_TAKES_LINKS=1` the demo Host takes `openUrl` and
/// reports it on screen; otherwise links fall back to the system, as in an app whose Host does
/// not take them.
struct BundleFileScreen: View {
    let path: String
    let hostTakesLinks: Bool
    @State private var lastAction: WidgetAction?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let bundle = try? String(contentsOfFile: path, encoding: .utf8) {
                    LittlePressWidgetSurface(bundleJson: bundle, actionHandler: LinkHost(takesLinks: hostTakesLinks, lastAction: $lastAction))
                } else {
                    Text("No bundle at \(path)")
                }
                if let lastAction {
                    Text("Host got \(lastAction.name) \(lastAction.payload["url"] as? String ?? "")").font(.caption)
                }
            }
            .padding(16)
        }
    }
}

@MainActor private final class LinkHost: WidgetActionHandler {
    let takesLinks: Bool
    let lastAction: Binding<WidgetAction?>
    init(takesLinks: Bool, lastAction: Binding<WidgetAction?>) {
        self.takesLinks = takesLinks
        self.lastAction = lastAction
    }
    func canHandle(_ action: WidgetAction) -> Bool { takesLinks && action.name == "openUrl" }
    func execute(_ invocation: WidgetActionInvocation) async throws -> ActionOutcome {
        lastAction.wrappedValue = invocation.action
        return .succeeded(message: "The demo Host opened it.")
    }
}
