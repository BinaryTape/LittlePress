import XCTest
import SwiftUI
import WebKit
import LittlePressSurfaceSpec
@testable import LittlePressAegis
@testable import LittlePressDemo

/// The SDK panel on a real surface: the city walk program with a fake consequential `place.plan`.
@MainActor
final class AegisConfirmationSurfaceTests: XCTestCase {
    private func controller() throws -> AegisController {
        let bundle = try AegisExampleBundle.load()
        let artifact = try AegisArtifactDecoder.decode(bundle.artifactBytes)
        let state = try XCTUnwrap(JSONSerialization.jsonObject(with: bundle.stateBytes) as? [String: Any])
        let example = bundle.root.appendingPathComponent("example", isDirectory: true)
        let root = bundle.root
        let registration = try AegisActionRegistration(consequence: .confirm, decode: { $0 }, authorize: { _ in true },
            describe: { _ in AegisConfirmation(title: "Book this stop",
                                               fields: [.init(arg: "placeId", label: "Place", value: "Coffee")]) },
            handle: { _ in .succeeded(true) })
        return AegisController(configuration: AegisConfiguration(
            artifactBytes: bundle.artifactBytes,
            policy: AegisHostPolicy(enabled: true, runtimes: [artifact.runtime], surfaceActions: ["place.plan"],
                                    registeredActions: ["place.plan"], clientEffects: [], fallbackText: "Unavailable"),
            readSource: { key, _ in try Data(contentsOf: example.appendingPathComponent(key)) },
            readRuntime: { key in try Data(contentsOf: root.appendingPathComponent(key)) },
            initialState: AegisSnapshot(revision: try XCTUnwrap(state["revision"] as? Int),
                                        inputs: try XCTUnwrap(state["inputs"] as? [String: Any])),
            actions: ["place.plan": registration],
            setOutput: { _, _, _, _ in .rejected("unused") }, openURL: { _ in false }))
    }

    private func mount(_ controller: AegisController, size: DynamicTypeSize) throws -> (UIWindow, () -> Void) {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let previousKey = scene.windows.first(where: \.isKeyWindow)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView:
            VStack { AegisSurface(controller: controller).frame(height: 240) }
                .padding(.horizontal, 16)
                .environment(\.dynamicTypeSize, size))
        window.makeKeyAndVisible()
        return (window, {
            controller.dispose()
            window.isHidden = true
            previousKey?.makeKey()
        })
    }

    private func waitUntil(_ condition: () -> Bool, timeout: TimeInterval = 15) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition(), Date() < deadline { try await Task.sleep(nanoseconds: 50_000_000) }
    }

    private func askToBook(_ controller: AegisController) async throws -> WKWebView {
        try await waitUntil { controller.phase == .ready && controller.webView?.window != nil }
        XCTAssertEqual(controller.phase, .ready)
        let webView = try XCTUnwrap(controller.webView)
        controller.receiveForTesting(["request_id": "book", "kind": "invoke", "payload": [
            "name": "place.plan", "args": ["placeId": "coffee"], "invocation_id": "book-1"]])
        XCTAssertNotNil(controller.confirmationPrompt)
        return webView
    }

    private func status(_ controller: AegisController) -> String? {
        (controller.invocationResultForTesting("book-1")?["value"] as? [String: Any])?["status"] as? String
    }

    func testPanelCoversTheProgramAndTheWebViewGetsNoFocusUntilItCloses() async throws {
        let controller = try controller()
        let (window, teardown) = try mount(controller, size: .large)
        defer { teardown() }
        let webView = try await askToBook(controller)
        try await Task.sleep(nanoseconds: 500_000_000)
        XCTAssertNil(window.rootViewController?.presentedViewController, "the title, first line and buttons fit inline")
        XCTAssertTrue(webView.accessibilityElementsHidden, "VoiceOver cannot reach the program behind the panel")
        XCTAssertFalse(webView.isUserInteractionEnabled, "touches and keyboard focus cannot reach the program")
        controller.confirmationPrompt?.cancel()
        try await waitUntil { webView.isUserInteractionEnabled }
        XCTAssertFalse(webView.accessibilityElementsHidden)
        XCTAssertTrue(webView.isUserInteractionEnabled)
        XCTAssertEqual(status(controller), "cancelled")
    }

    func testSurfaceTooShortForThePanelAsksInASheetAndDismissingItIsCancel() async throws {
        let controller = try controller()
        let (window, teardown) = try mount(controller, size: .accessibility3)
        defer { teardown() }
        let webView = try await askToBook(controller)
        try await waitUntil { window.rootViewController?.presentedViewController != nil }
        let sheet = try XCTUnwrap(window.rootViewController?.presentedViewController,
                                  "a 240 pt surface cannot show the title, first line and buttons at this text size")
        XCTAssertTrue(webView.accessibilityElementsHidden)
        XCTAssertFalse(webView.isUserInteractionEnabled)
        XCTAssertNil(status(controller), "nothing is answered by moving the panel into a sheet")
        sheet.dismiss(animated: false)
        try await waitUntil { controller.confirmationPrompt == nil }
        XCTAssertEqual(status(controller), "cancelled", "dismissing the sheet is Cancel")
        try await waitUntil { webView.isUserInteractionEnabled }
        XCTAssertTrue(webView.isUserInteractionEnabled)
    }

    func testSheetArmsConfirmOnlyOnceItHasFinishedPresenting() async throws {
        let controller = try controller()
        let (window, teardown) = try mount(controller, size: .accessibility3)
        defer { teardown() }
        _ = try await askToBook(controller)
        try await waitUntil {
            guard let sheet = window.rootViewController?.presentedViewController else { return false }
            return !sheet.isBeingPresented && sheet.transitionCoordinator == nil
        }
        let prompt = try XCTUnwrap(controller.confirmationPrompt)
        // Measured from the start of the slide-in, the 500 ms would be nearly gone by now.
        try await Task.sleep(nanoseconds: 200_000_000)
        prompt.confirm()
        XCTAssertTrue(controller.confirmationPrompt === prompt, "Confirm is armed from when the sheet is fully shown")
        XCTAssertNil(status(controller))
        try await Task.sleep(nanoseconds: 450_000_000)
        prompt.confirm()
        try await waitUntil { status(controller) != nil }
        XCTAssertEqual(status(controller), "succeeded")
    }

    func testBackgroundingClosesTheSheetWithoutAnswering() async throws {
        let controller = try controller()
        let (window, teardown) = try mount(controller, size: .accessibility3)
        defer { teardown() }
        _ = try await askToBook(controller)
        try await waitUntil { window.rootViewController?.presentedViewController != nil }
        XCTAssertNotNil(window.rootViewController?.presentedViewController)
        let code = { (controller.invocationResultForTesting("book-1")?["value"] as? [String: Any])?["code"] as? String }
        controller.setSceneActiveForTesting(false)
        XCTAssertEqual(code(), "confirmation_revoked")
        try await waitUntil { window.rootViewController?.presentedViewController == nil }
        XCTAssertNil(window.rootViewController?.presentedViewController)
        XCTAssertEqual(code(), "confirmation_revoked", "closing the sheet did not turn into Cancel")
        controller.setSceneActiveForTesting(true)
    }
}
