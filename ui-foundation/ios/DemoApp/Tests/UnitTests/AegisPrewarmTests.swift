import XCTest
import SwiftUI
import WebKit
@testable import LittlePressAegis
@testable import LittlePressDemo

/// Programs mounted after `AegisPrewarm.prepare` start and behave like any other mount.
@MainActor
final class AegisPrewarmTests: XCTestCase {
    private var window: UIWindow!
    private var previousKey: UIWindow?
    private var hosts: [AegisExampleHost] = []

    override func setUp() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        previousKey = scene.windows.first(where: \.isKeyWindow)
        window = UIWindow(windowScene: scene)
        window.rootViewController = UIViewController()
        window.makeKeyAndVisible()
    }

    override func tearDown() async throws {
        for host in hosts { host.controller.dispose() }
        hosts.removeAll()
        AegisPrewarm.release()
        window.isHidden = true
        previousKey?.makeKey()
    }

    private func mount() throws -> AegisExampleHost {
        let host = try AegisExampleHost(bundle: AegisExampleBundle.load())
        hosts.append(host)
        let hosting = UIHostingController(rootView: AegisSurface(controller: host.controller).frame(height: 260))
        hosting.view.frame = CGRect(x: 0, y: 80, width: window.bounds.width, height: 260)
        window.rootViewController?.addChild(hosting)
        window.rootViewController?.view.addSubview(hosting.view)
        hosting.didMove(toParent: window.rootViewController)
        return host
    }

    private func waitUntilStarted(_ host: AegisExampleHost) async throws {
        let deadline = Date().addingTimeInterval(20)
        while host.controller.phase == .loading, Date() < deadline {
            try await Task.sleep(nanoseconds: 20_000_000)
        }
    }

    private func summary(_ host: AegisExampleHost) async throws -> String {
        let webView = try XCTUnwrap(host.controller.webView)
        return try await withCheckedThrowingContinuation { continuation in
            webView.__callAsyncJavaScript("return document.querySelector('.lp-summary')?.textContent ?? ''",
                                          arguments: [:], inFrame: nil, in: .page) { value, error in
                if let error { continuation.resume(throwing: error) }
                else { continuation.resume(returning: value as? String ?? "") }
            }
        }
    }

    func testPreparedMountsStartAndDrawTheProgram() async throws {
        try prepareDemoPrograms()
        try await Task.sleep(nanoseconds: 2_000_000_000)
        // Three in a row: each adoption is followed by a new spare once the previous one is ready.
        var pages: [ObjectIdentifier] = []
        for index in 0..<3 {
            let host = try mount()
            try await waitUntilStarted(host)
            XCTAssertEqual(host.controller.phase, .ready, "mount \(index)")
            let text = try await summary(host)
            XCTAssertFalse(text.trimmingCharacters(in: .whitespaces).isEmpty, "mount \(index) shows the program's summary")
            pages.append(ObjectIdentifier(try XCTUnwrap(host.controller.webView)))
            try await Task.sleep(nanoseconds: 1_500_000_000)
        }
        XCTAssertEqual(Set(pages).count, 3, "Each program gets its own WebView")
    }

    func testDisposingBeforeTheFirstFrameStillLetsTheNextMountStart() async throws {
        try prepareDemoPrograms()
        try await Task.sleep(nanoseconds: 2_000_000_000)
        let early = try mount()
        early.controller.start()
        early.controller.dispose()
        try await Task.sleep(nanoseconds: 1_500_000_000)
        let host = try mount()
        try await waitUntilStarted(host)
        XCTAssertEqual(host.controller.phase, .ready)
    }

    func testReleasedPrewarmFallsBackToOrdinaryMounts() async throws {
        try prepareDemoPrograms()
        try await Task.sleep(nanoseconds: 2_000_000_000)
        AegisPrewarm.release()
        let host = try mount()
        try await waitUntilStarted(host)
        XCTAssertEqual(host.controller.phase, .ready)
    }

    func testRetryAfterAdoptionStartsAgain() async throws {
        try prepareDemoPrograms()
        try await Task.sleep(nanoseconds: 2_000_000_000)
        let host = try mount()
        try await waitUntilStarted(host)
        XCTAssertEqual(host.controller.phase, .ready)
        let first = try XCTUnwrap(host.controller.webView)
        host.controller.retry()
        try await Task.sleep(nanoseconds: 100_000_000)
        try await waitUntilStarted(host)
        XCTAssertEqual(host.controller.phase, .ready)
        XCTAssertFalse(host.controller.webView === first, "Retry never reuses the previous page")
    }
}
