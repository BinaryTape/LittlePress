#if canImport(UIKit)
import XCTest
import SwiftUI
import UIKit
@testable import LittlePressContracts
@testable import LittlePressSwiftUI

/// The Host draws its own `host:` component inside a mounted Widget (the node of `host-component.json`).
@available(iOS 18.0, *)
@MainActor final class HostComponentRegistrationTests: XCTestCase {
    private final class RecordingHandler: WidgetActionHandler, @unchecked Sendable {
        var sent: [WidgetAction] = []
        func canHandle(_ action: WidgetAction) throws -> Bool { true }
        func execute(_ invocation: WidgetActionInvocation) async throws -> ActionOutcome {
            await MainActor.run { self.sent.append(invocation.action) }
            return .succeeded(message: "Joined")
        }
    }

    private let bundle = """
    {"surface_id":"test","catalog":{"id":"base"},
     "protocol":{"version":"v1.0","schema":"agent_to_renderer","schema_commit":"05437cb7283a5f6e09eec4c4cd627d3f88072e48","media_type":"application/a2ui+json"},
     "messages":[{"version":"v1.0","createSurface":{"surfaceId":"test","catalogId":"base","components":[
       {"id":"root","component":"lp.stack","children":["title","host"]},
       {"id":"title","component":"lp.text","role":"title","text":{"path":"/data/v0"}},
       {"id":"host","component":"host:acme.sku-group-buy",
        "props":{"title":{"path":"/data/v0"},"joined":{"path":"/data/v2"},"target":{"path":"/data/v3"}},
        "fallback":{"strategy":"replace_with_text","text":"Open the app to join this group-buy offer."},
        "actions":{"group_buy.join":{"event":{"name":"group_buy.join","context":{"sku_id":{"path":"/data/v4"},
          "_littlepress":{"handler":"host","risk":"medium","loadingBehavior":"component","invokesModel":false}}}}},
        "accessibility":{"label":"Group buy"}}],
      "dataModel":{"data":{"v0":"Tea set","v2":3,"v3":5,"v4":"SKU-1"}}}}]}
    """

    private func mount<V: View>(_ view: V) -> (UIWindow, UIView) {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first!
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        let host = UIHostingController(rootView: view)
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.layoutIfNeeded()
        return (window, host.view)
    }

    func testARegisteredComponentDrawsInTheSurfaceAndItsHandlerSendsTheAction() async throws {
        var drawn: [HostComponentProps] = []
        let handler = RecordingHandler()
        let extensions = hostComponents(["host:acme.sku-group-buy": { host in
            drawn.append(host)
            return AnyView(Text("\(host.props["title"] as? String ?? ""): joined").accessibilityLabel(host.accessibilityLabel ?? ""))
        }])
        let (window, _) = mount(LittlePressWidgetSurface(bundleJson: bundle, extensions: [extensions], actionHandler: handler))
        defer { window.isHidden = true }

        for _ in 0..<50 where drawn.isEmpty { try await Task.sleep(for: .milliseconds(40)) }
        let host = try XCTUnwrap(drawn.last, "the registered renderer was never called")
        XCTAssertEqual(host.props["title"] as? String, "Tea set")
        XCTAssertEqual(host.props["joined"] as? Int, 3)
        XCTAssertEqual(host.accessibilityLabel, "Group buy")

        try XCTUnwrap(host.actions["group_buy.join"], "an interactive surface hands the renderer its action")()
        for _ in 0..<50 where handler.sent.isEmpty { try await Task.sleep(for: .milliseconds(40)) }
        XCTAssertEqual(handler.sent.map(\.name), ["group_buy.join"])
        XCTAssertEqual(handler.sent.first?.payload["sku_id"] as? String, "SKU-1")
    }

    func testANameOutsideTheHostNamespaceIsSkipped() {
        var skipped: [String] = []

        XCTAssertTrue(hostComponents(["LPText_Default": { _ in AnyView(EmptyView()) }], onSkippedName: { skipped.append($0) }).isEmpty)
        XCTAssertEqual(skipped, ["LPText_Default"])
    }

    private final class Model: ObservableObject {
        @Published var suffix = "first"
    }

    private struct Parent: View {
        @ObservedObject var model: Model
        let bundle: String
        let seen: (String) -> Void
        var body: some View {
            // The renderer captures a copy of the parent's state, as an inline closure usually does.
            let suffix = model.suffix
            LittlePressWidgetSurface(bundleJson: bundle, extensions: [hostComponents(["host:acme.sku-group-buy": { _ in
                seen(suffix)
                return AnyView(Text(suffix))
            }])])
        }
    }

    func testARendererThatCapturesParentStateStaysCurrent() async throws {
        let model = Model()
        var seen: [String] = []
        let (window, _) = mount(Parent(model: model, bundle: bundle, seen: { seen.append($0) }))
        defer { window.isHidden = true }
        for _ in 0..<50 where seen.isEmpty { try await Task.sleep(for: .milliseconds(40)) }
        XCTAssertEqual(seen.last, "first")

        model.suffix = "second"
        for _ in 0..<50 where seen.last != "second" { try await Task.sleep(for: .milliseconds(40)) }

        XCTAssertEqual(seen.last, "second")
    }
}
#endif
