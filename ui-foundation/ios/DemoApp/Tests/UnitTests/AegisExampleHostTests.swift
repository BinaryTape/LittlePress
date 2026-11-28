import XCTest
import SwiftUI
import WebKit
@testable import LittlePressAegis
@testable import LittlePressDemo

@MainActor
final class AegisExampleHostTests: XCTestCase {
    func testMaximumDynamicTypeKeepsRuntimeControlsWithinContainer() async throws {
        let host = try AegisExampleHost(bundle: AegisExampleBundle.load())
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let previousKey = scene.windows.first(where: \.isKeyWindow)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView:
            AegisSurface(controller: host.controller)
                .environment(\.dynamicTypeSize, .accessibility5))
        window.makeKeyAndVisible()
        defer {
            host.controller.dispose()
            window.isHidden = true
            previousKey?.makeKey()
        }

        let deadline = Date().addingTimeInterval(15)
        while Date() < deadline {
            window.rootViewController?.view.layoutIfNeeded()
            window.layoutIfNeeded()
            if host.controller.phase == .ready,
               let view = host.controller.webView, view.superview != nil, view.bounds.width > 100 {
                break
            }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        XCTAssertEqual(host.controller.phase, .ready)
        let webView = try XCTUnwrap(host.controller.webView)
        XCTAssertGreaterThan(webView.bounds.width, 100, "Wait for the ready WebView to join native layout")
        let metrics: [String: NSNumber] = try await withCheckedThrowingContinuation { continuation in
            webView.__callAsyncJavaScript("""
                const buttons = [...document.querySelectorAll('button')];
                return {
                    right: Math.max(...buttons.map(button => button.getBoundingClientRect().right)),
                    font: parseFloat(getComputedStyle(buttons[0]).fontSize)
                };
                """, arguments: [:], inFrame: nil, in: .page) { value, error in
                    if let error { continuation.resume(throwing: error) }
                    else if let value = value as? [String: NSNumber] { continuation.resume(returning: value) }
                    else { continuation.resume(throwing: NSError(domain: "RuntimeLayout", code: 1)) }
                }
        }
        let right = try XCTUnwrap(metrics["right"]).doubleValue * webView.pageZoom
        let font = try XCTUnwrap(metrics["font"]).doubleValue * webView.pageZoom
        XCTAssertGreaterThanOrEqual(font, 28, "Maximum Dynamic Type must still enlarge text")
        XCTAssertLessThanOrEqual(right, webView.bounds.width + 1,
                                 "Runtime controls extend horizontally beyond the native container")

        // The first runtime ignores host appearance, even when a field is out of range.
        let invalid = AegisAppearance(
            colors: .init(bg: "#0B1F33", surface: "#13304D", border: "#2A4A6B", text: "#FFFFFF", muted: "#C7D3E0",
                          accent: "#7CC4FF", accentText: "#06121F", positive: "#6EE7A8", danger: "#FF9A9A",
                          warning: "#FFD27A", track: "#2A4A6B"),
            text: .init(body: 4, title: 24, heading: 21, caption: 15))
        host.controller.updateAppearance(invalid)
        XCTAssertEqual(host.controller.phase, .ready)
        XCTAssertNil(host.controller.failureCode)
        XCTAssertTrue(host.controller.webView === webView)
    }

    func testOnlyCurrentSelectedPlaceCanOpenNativeDetail() async throws {
        let host = try AegisExampleHost(bundle: AegisExampleBundle.load())
        XCTAssertTrue(host.authorizesOpen("coffee"))
        XCTAssertFalse(host.authorizesOpen("garden"))
        XCTAssertFalse(host.authorizesOpen("missing"))
        guard case .rejected("detail_unavailable") = await host.openDetail("garden") else {
            return XCTFail("Unselected place reached the Native detail")
        }

        host.selectExternally("garden")
        XCTAssertTrue(host.authorizesOpen("garden"))
        XCTAssertFalse(host.authorizesOpen("coffee"))
        guard case .rejected("detail_unavailable") = await host.openDetail("coffee") else {
            return XCTFail("Previous selection reached the Native detail")
        }
    }
    func testConfirmedPlanUpdatesOnceAndCancelPreservesItinerary() async throws {
        let host = try AegisExampleHost(bundle: AegisExampleBundle.load())
        defer { host.controller.dispose() }
        let first = Task { await host.openDetail("coffee") }
        for _ in 0..<100 { if host.activeDetail != nil { break }; await Task.yield() }
        XCTAssertNotNil(host.activeDetail)
        host.period = "afternoon"
        host.addToItinerary()
        _ = await first.value
        XCTAssertEqual(host.itinerary, [["placeId": "coffee", "period": "afternoon"]])
        let second = Task { await host.openDetail("coffee") }
        for _ in 0..<100 { if host.activeDetail != nil { break }; await Task.yield() }
        host.period = "morning"
        host.addToItinerary()
        _ = await second.value
        XCTAssertEqual(host.itinerary, [["placeId": "coffee", "period": "morning"]])
        let cancelled = Task { await host.openDetail("coffee") }
        for _ in 0..<100 { if host.activeDetail != nil { break }; await Task.yield() }
        host.selectExternally("garden")
        _ = await cancelled.value
        host.addToItinerary()
        XCTAssertEqual(host.itinerary, [["placeId": "coffee", "period": "morning"]])
    }
}
