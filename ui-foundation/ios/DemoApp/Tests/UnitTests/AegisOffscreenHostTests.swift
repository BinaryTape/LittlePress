import XCTest
import SwiftUI
import WebKit
@testable import LittlePressAegis
import LittlePressContracts
@testable import LittlePressDemo

/// Real-WKWebView lifecycle tests for `AegisOffscreen` and `AegisViewStore`, mirroring Android's
/// `AegisOffscreen` / `AegisViewStore` / `AegisUiLifecycleTest`.
@MainActor
final class AegisOffscreenHostTests: XCTestCase {
    private final class StatusLog {
        var statuses: [String] = []
    }

    override func tearDown() async throws {
        if #available(iOS 18.0, *) {
            AegisOffscreen.resetForTesting()
        }
        try await super.tearDown()
    }

    private func uiRoot() throws -> URL {
        try XCTUnwrap(Bundle.main.resourceURL).appendingPathComponent("2.0.0", isDirectory: true)
    }

    private func uiConfiguration(
        _ name: String,
        log: StatusLog = StatusLog(),
        autoHeight: Bool = true,
        appearance: AegisAppearance? = nil,
        actions: [String: AegisActionRegistration] = [:],
        sourceDelayNs: UInt64 = 0
    ) throws -> AegisConfiguration {
        let root = try uiRoot()
        let example = root.appendingPathComponent("example", isDirectory: true)
        let artifactBytes = try Data(contentsOf: example.appendingPathComponent("\(name)-artifact.json"))
        let artifact = try AegisArtifactDecoder.decode(artifactBytes)
        let state = try XCTUnwrap(JSONSerialization.jsonObject(
            with: Data(contentsOf: example.appendingPathComponent("\(name)-state.json"))) as? [String: Any])
        let manifest = try AegisUiRuntimeDecoder.manifest(Data(contentsOf: root.appendingPathComponent("manifest.json")))
        let allowed = Set(["manifest.json", "bootstrap.html", "bootstrap.js", "display.js", "worker.js"] + manifest.modules.map(\.assetKey))
        var revision = try XCTUnwrap(state["revision"] as? Int)
        var inputs = try XCTUnwrap(state["inputs"] as? [String: Any])
        return AegisConfiguration(
            artifactBytes: artifactBytes,
            policy: AegisHostPolicy(
                enabled: true,
                runtimes: [artifact.runtime],
                surfaceActions: Set(artifact.requiredActions),
                registeredActions: Set(artifact.requiredActions),
                clientEffects: [],
                fallbackText: "Unavailable"
            ),
            readSource: { key, _ in
                if sourceDelayNs > 0 { try? await Task.sleep(nanoseconds: sourceDelayNs) }
                return try Data(contentsOf: example.appendingPathComponent(key))
            },
            readRuntime: { key in
                guard allowed.contains(key) else { throw CocoaError(.fileNoSuchFile) }
                return try Data(contentsOf: root.appendingPathComponent(key))
            },
            initialState: AegisSnapshot(revision: revision, inputs: inputs),
            actions: actions,
            setOutput: { outputName, value, expected, _ in
                guard expected == revision, artifact.outputs[outputName] != nil else { return .rejected("stale") }
                inputs[outputName] = value
                revision += 1
                return .committed(AegisSnapshot(revision: revision, inputs: inputs))
            },
            openURL: { _ in false },
            onStatus: { log.statuses.append($0) },
            autoHeight: autoHeight,
            appearance: appearance
        )
    }

    private func cityWalkConfiguration(log: StatusLog = StatusLog()) throws -> AegisConfiguration {
        let root = try XCTUnwrap(Bundle.main.resourceURL).appendingPathComponent("1.0.0", isDirectory: true)
        let example = root.appendingPathComponent("example", isDirectory: true)
        let artifactBytes = try Data(contentsOf: example.appendingPathComponent("city-walk-artifact.json"))
        let artifact = try AegisArtifactDecoder.decode(artifactBytes)
        let state = try XCTUnwrap(JSONSerialization.jsonObject(
            with: Data(contentsOf: example.appendingPathComponent("city-walk-state.json"))) as? [String: Any])
        let revision = try XCTUnwrap(state["revision"] as? Int)
        let inputs = try XCTUnwrap(state["inputs"] as? [String: Any])
        let action = try AegisActionRegistration(
            consequence: .none,
            decode: { $0 },
            authorize: { _ in true },
            handle: { _ in .succeeded(["ok": true]) }
        )
        return AegisConfiguration(
            artifactBytes: artifactBytes,
            policy: AegisHostPolicy(
                enabled: true,
                runtimes: [artifact.runtime],
                surfaceActions: Set(artifact.requiredActions),
                registeredActions: Set(artifact.requiredActions),
                clientEffects: [],
                fallbackText: "Unavailable"
            ),
            readSource: { key, _ in try Data(contentsOf: example.appendingPathComponent(key)) },
            readRuntime: { key in try Data(contentsOf: root.appendingPathComponent(key)) },
            initialState: AegisSnapshot(revision: revision, inputs: inputs),
            actions: ["place.plan": action],
            setOutput: { _, _, _, _ in .rejected("unused") },
            openURL: { _ in false },
            onStatus: { log.statuses.append($0) }
        )
    }

    private func evaluate(_ webView: WKWebView, _ script: String) async throws -> Any? {
        try await withCheckedThrowingContinuation { continuation in
            webView.__callAsyncJavaScript(script, arguments: [:], inFrame: nil, in: .page) { value, error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume(returning: value) }
            }
        }
    }

    private func makeWindow() throws -> (UIWindow, () -> Void) {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let previousKey = scene.windows.first(where: \.isKeyWindow)
        let window = UIWindow(windowScene: scene)
        window.makeKeyAndVisible()
        return (window, {
            window.isHidden = true
            previousKey?.makeKey()
        })
    }

    private func wait(_ window: UIWindow, seconds: TimeInterval, until done: () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline, !done() {
            window.rootViewController?.view.layoutIfNeeded()
            try await Task.sleep(nanoseconds: 50_000_000)
        }
    }

    /// Programs within `AegisOffscreen.keep` stay alive & paused when scrolled offscreen and resume
    /// with their JS state intact; exceeding `keep` releases the earliest leaver, preserves its
    /// height while restarting, and reloads from Host state on return.
    func testKeptProgramSurvivesOffscreenAndOverLimitEvictsEarliestWithPlaceholderHeight() async throws {
        guard #available(iOS 18.0, *) else { throw XCTSkip("AegisController needs iOS 18") }
        AegisOffscreen.keep = 2
        let (window, cleanup) = try makeWindow()
        let store = AegisViewStore()
        defer {
            store.clear()
            cleanup()
        }

        let logs = [StatusLog(), StatusLog(), StatusLog()]
        let configs = [
            try uiConfiguration("budget", log: logs[0]),
            try uiConfiguration("bounce", log: logs[1]),
            try uiConfiguration("projectile", log: logs[2]),
        ]

        final class VisibleState: ObservableObject {
            @Published var keys: [Int] = [0, 1, 2]
        }
        struct HostView: View {
            @ObservedObject var visible: VisibleState
            let store: AegisViewStore
            let configs: [AegisConfiguration]
            var body: some View {
                ScrollView {
                    VStack(spacing: 12) {
                        ForEach(visible.keys, id: \.self) { key in
                            AegisSurface(store: store, key: key, configuration: configs[key])
                                .id(key)
                        }
                    }
                }
            }
        }

        let visible = VisibleState()
        window.rootViewController = UIHostingController(rootView: HostView(visible: visible, store: store, configs: configs))

        let c0 = store.controller(for: 0, configuration: configs[0])
        let c1 = store.controller(for: 1, configuration: configs[1])
        let c2 = store.controller(for: 2, configuration: configs[2])

        try await wait(window, seconds: 25) {
            c0.phase == .ready && c1.phase == .ready && c2.phase == .ready &&
                (c0.contentHeight ?? 0) > 250 && (c1.contentHeight ?? 0) > 250 && (c2.contentHeight ?? 0) > 250
        }
        XCTAssertEqual(c0.phase, .ready)
        XCTAssertEqual(c1.phase, .ready)
        XCTAssertEqual(c2.phase, .ready)

        let w0 = try XCTUnwrap(c0.webView)

        let w0Host = w0.url?.host
        let w1 = try XCTUnwrap(c1.webView)
        let h0 = try XCTUnwrap(c0.contentHeight)
        _ = try await evaluate(w0, "window.__offscreenMarker = 'p0'; return true")
        _ = try await evaluate(w1, "window.__offscreenMarker = 'p1'; return true")

        // Leave 0 -> kept (1 of 2).
        visible.keys = [1, 2]
        try await wait(window, seconds: 5) { c0.status == "suspended" }
        XCTAssertEqual(c0.status, "suspended")
        XCTAssertTrue(c0.webView === w0)

        // Leave 1 -> kept (2 of 2).
        visible.keys = [2]
        try await wait(window, seconds: 5) { c1.status == "suspended" }
        XCTAssertEqual(c1.status, "suspended")
        XCTAssertTrue(c1.webView === w1)
        XCTAssertTrue(c0.webView === w0)

        // Leave 2 -> exceeds keep=2, so earliest leaver (0) is released while 1 and 2 stay kept.
        visible.keys = []
        try await wait(window, seconds: 5) { c0.status == "released" && c2.status == "suspended" }
        XCTAssertEqual(c0.status, "released")
        XCTAssertNil(c0.webView, "released program must destroy its WKWebView")
        XCTAssertEqual(c0.placeholderHeight ?? 0, h0, accuracy: 1, "released program must remember its height")
        XCTAssertTrue(c1.webView === w1, "second leaver must remain kept")
        XCTAssertNotNil(c2.webView, "latest leaver must remain kept")

        // Return 1 -> exact same WKWebView and JS marker survive without restart.
        visible.keys = [1]
        try await wait(window, seconds: 5) { c1.status == "ready" }
        XCTAssertTrue(c1.webView === w1)
        let marker1 = try await evaluate(w1, "return String(window.__offscreenMarker ?? '')") as? String
        XCTAssertEqual(marker1, "p1", "kept program lost its in-memory state")

        // Return 0 -> restarts with its previous height reserved, then reaches ready fresh.
        visible.keys = [0, 1]
        try await wait(window, seconds: 25) { c0.phase == .ready && c0.webView != nil }
        XCTAssertEqual(c0.status, "ready")
        XCTAssertNil(c0.placeholderHeight)
        let newW0 = try XCTUnwrap(c0.webView)
        // The restart may reuse a pooled WebView, but always under a new origin (AegisPrewarm.recycle).
        XCTAssertNotEqual(newW0.url?.host, w0Host, "released program must restart under a new origin")
        let marker0 = try await evaluate(newW0, "return String(window.__offscreenMarker ?? '')") as? String
        XCTAssertEqual(marker0, "", "restarted program must start fresh")
    }

    /// Backgrounding and memory warnings release offscreen kept programs while leaving on-screen
    /// programs untouched.
    func testBackgroundAndMemoryWarningReleaseOnlyOffscreenPrograms() async throws {
        guard #available(iOS 18.0, *) else { throw XCTSkip("AegisController needs iOS 18") }
        AegisOffscreen.keep = 3
        let (window, cleanup) = try makeWindow()
        let store = AegisViewStore()
        defer {
            store.clear()
            cleanup()
        }

        let cfgA = try uiConfiguration("budget")
        let cfgB = try uiConfiguration("bounce")

        final class VisibleState: ObservableObject {
            @Published var showB = true
        }
        struct HostView: View {
            @ObservedObject var state: VisibleState
            let store: AegisViewStore
            let cfgA: AegisConfiguration
            let cfgB: AegisConfiguration
            var body: some View {
                VStack {
                    AegisSurface(store: store, key: "a", configuration: cfgA)
                    if state.showB {
                        AegisSurface(store: store, key: "b", configuration: cfgB)
                    }
                }
            }
        }

        let state = VisibleState()
        window.rootViewController = UIHostingController(rootView: HostView(state: state, store: store, cfgA: cfgA, cfgB: cfgB))
        let cA = store.controller(for: "a", configuration: cfgA)
        let cB = store.controller(for: "b", configuration: cfgB)
        try await wait(window, seconds: 25) { cA.phase == .ready && cB.phase == .ready }
        let webA = try XCTUnwrap(cA.webView)

        state.showB = false
        try await wait(window, seconds: 5) { cB.status == "suspended" }

        NotificationCenter.default.post(name: UIApplication.didEnterBackgroundNotification, object: UIApplication.shared)
        try await wait(window, seconds: 5) { cB.status == "released" }
        XCTAssertEqual(cB.status, "released")
        XCTAssertNil(cB.webView)
        XCTAssertTrue(cA.webView === webA, "on-screen program must not be released on background notification")

        // Bring B back, move offscreen again, and verify memory warning releases B only.
        state.showB = true
        try await wait(window, seconds: 25) { cB.phase == .ready && cB.webView != nil }
        state.showB = false
        try await wait(window, seconds: 5) { cB.status == "suspended" }
        NotificationCenter.default.post(name: UIApplication.didReceiveMemoryWarningNotification, object: UIApplication.shared)
        try await wait(window, seconds: 5) { cB.status == "released" }
        XCTAssertEqual(cB.status, "released")
        XCTAssertTrue(cA.webView === webA)
    }

    /// Mirrors Android's `anActionStillRunningKeepsItsProgramUntilItAnswers`: an in-flight action
    /// delays offscreen release so the Host result still reaches the program.
    func testInFlightActionDelaysOffscreenReleaseUntilHostAnswers() async throws {
        guard #available(iOS 18.0, *) else { throw XCTSkip("AegisController needs iOS 18") }
        let (window, cleanup) = try makeWindow()
        let store = AegisViewStore()
        defer {
            store.clear()
            cleanup()
        }

        var handled = false
        let registration = try AegisActionRegistration(
            consequence: .none,
            timeoutMs: 30_000,
            decode: { $0 },
            authorize: { _ in true },
            handle: { _ in
                try? await Task.sleep(nanoseconds: 1_500_000_000)
                handled = true
                return .succeeded(["applied": true])
            }
        )
        let log = StatusLog()
        let config = try uiConfiguration("budget", log: log, actions: ["budget.apply": registration])

        final class VisibleState: ObservableObject { @Published var shown = true }
        struct HostView: View {
            @ObservedObject var state: VisibleState
            let store: AegisViewStore
            let config: AegisConfiguration
            var body: some View {
                ScrollView {
                    if state.shown { AegisSurface(store: store, key: "budget", configuration: config) }
                }
            }
        }
        let state = VisibleState()
        window.rootViewController = UIHostingController(rootView: HostView(state: state, store: store, config: config))
        let controller = store.controller(for: "budget", configuration: config)
        try await wait(window, seconds: 25) { controller.phase == .ready }
        let webView = try XCTUnwrap(controller.webView)

        let clicked = try await evaluate(webView, """
            const button = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Apply to account'));
            if (!button) return false;
            button.click();
            return true;
            """) as? Bool
        XCTAssertEqual(clicked, true)
        try await Task.sleep(nanoseconds: 300_000_000)

        // Leave screen and ask AegisOffscreen to release everything while the action is running.
        state.shown = false
        try await wait(window, seconds: 3) { !controller.isOnScreen }
        AegisOffscreen.releaseAll()
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertFalse(log.statuses.contains("released"), "must not release while an action is still running: \(log.statuses)")
        XCTAssertTrue(controller.webView === webView)

        try await wait(window, seconds: 5) { handled }
        state.shown = true
        try await wait(window, seconds: 5) { controller.status == "ready" }
        var bodyText = ""
        for _ in 0..<40 where !bodyText.contains("Budget applied") {
            try await Task.sleep(nanoseconds: 100_000_000)
            bodyText = try await evaluate(webView, "return document.body.innerText") as? String ?? ""
        }
        XCTAssertTrue(bodyText.contains("Budget applied"), "action result did not reach program: \(bodyText)")
    }

    /// Store keeps at most 8 released controllers, disposes older ones while remembering their
    /// height, reuses on appearance-only changes, replaces on config changes, and stops 1st-runtime
    /// programs without taking an `AegisOffscreen` keep slot.
    func testStoreCapsReleasedEntriesAtEightRemembersHeightAndKeepsAndReleases2DPrograms() async throws {
        guard #available(iOS 18.0, *) else { throw XCTSkip("AegisController needs iOS 18") }
        AegisOffscreen.keep = 0
        let (window, cleanup) = try makeWindow()
        let store = AegisViewStore()
        defer {
            store.clear()
            cleanup()
        }

        // 1. 9 released entries -> earliest (key 0) is disposed and its height remembered.
        let baseConfig = try uiConfiguration("bounce")
        let first = store.controller(for: 0, configuration: baseConfig)
        first.prepareInvocationsForTesting(artifact: try AegisArtifactDecoder.decode(baseConfig.artifactBytes), active: true)
        // The surface takes the page's height from its first frame on.
        first.receiveForTesting(["request_id": "ready0", "kind": "ready", "payload": [String: Any]()])
        first.receiveForTesting(["request_id": "frame0", "kind": "first_frame", "payload": ["state_revision": baseConfig.initialState.revision]])
        first.receiveForTesting(["request_id": "sz0", "kind": "content_size", "payload": ["height": 420, "width": 320]])
        XCTAssertEqual(first.contentHeight, 420)
        first.stopOffscreen()
        first.onReleasedOffscreen?()

        for key in 1...8 {
            let c = store.controller(for: key, configuration: baseConfig)
            c.stopOffscreen()
            c.onReleasedOffscreen?()
        }
        XCTAssertTrue(first.isDisposed, "9th released entry must dispose the earliest released controller")
        XCTAssertEqual(store.releasedCountForTesting(), 8)
        XCTAssertEqual(store.rememberedHeightForTesting(for: 0), 420)

        // Asking for key 0 again creates a new controller pre-sized to 420 pt.
        let recreated = store.controller(for: 0, configuration: baseConfig)
        XCTAssertFalse(recreated === first)
        XCTAssertEqual(recreated.placeholderHeight, 420)
        XCTAssertNil(store.rememberedHeightForTesting(for: 0))

        // 2. Appearance-only change reuses the controller in place; autoHeight change replaces it.
        let night = AegisAppearance(
            colors: .init(bg: "#0B1F33", surface: "#13304D", border: "#2A4A6B", text: "#FFFFFF", muted: "#C7D3E0",
                          accent: "#7CC4FF", accentText: "#06121F", positive: "#6EE7A8", danger: "#FF9A9A",
                          warning: "#FFD27A", track: "#2A4A6B"),
            text: .init(body: 18, title: 24, heading: 21, caption: 14)
        )
        let withAppearance = try uiConfiguration("bounce", appearance: night)
        let reused = store.controller(for: 0, configuration: withAppearance)
        XCTAssertTrue(reused === recreated, "appearance-only change must reuse controller in place")
        XCTAssertEqual(reused.appearance, night)

        let fixedHeight = try uiConfiguration("bounce", autoHeight: false)
        let replaced = store.controller(for: 0, configuration: fixedHeight)
        XCTAssertFalse(replaced === reused, "autoHeight change must replace controller")
        XCTAssertTrue(reused.isDisposed)

        // 3. A 2D program is kept and released like a UI program.
        AegisOffscreen.keep = 1
        let walkLog = StatusLog()
        let walkConfig = try cityWalkConfiguration(log: walkLog)
        final class WalkState: ObservableObject { @Published var shown = true }
        struct WalkHost: View {
            @ObservedObject var state: WalkState
            let store: AegisViewStore
            let config: AegisConfiguration
            var body: some View {
                if state.shown { AegisSurface(store: store, key: "walk", configuration: config).frame(height: 260) }
            }
        }
        let walkState = WalkState()
        window.rootViewController = UIHostingController(rootView: WalkHost(state: walkState, store: store, config: walkConfig))
        let walkController = store.controller(for: "walk", configuration: walkConfig)
        try await wait(window, seconds: 25) { walkController.phase == .ready }
        walkState.shown = false
        // Within `keep`: paused with its WKWebView, and it takes a slot.
        try await wait(window, seconds: 5) { walkController.status == "suspended" }
        XCTAssertEqual(walkController.status, "suspended")
        XCTAssertEqual(AegisOffscreen.trackedCountForTesting, 1, "a kept 2D program takes an AegisOffscreen slot")
        let keptWebView = try XCTUnwrap(walkController.webView)
        walkState.shown = true
        try await wait(window, seconds: 10) { walkController.status == "ready" }
        XCTAssertEqual(walkController.status, "ready")
        XCTAssertTrue(walkController.webView === keptWebView, "a kept 2D program returns with the same WKWebView")
        XCTAssertEqual(AegisOffscreen.trackedCountForTesting, 0)

        // Over `keep`: released, at the same height, and restarted from Host state on return.
        let walkHeight = keptWebView.bounds.height
        XCTAssertGreaterThan(walkHeight, 0)
        AegisOffscreen.keep = 0
        walkState.shown = false
        try await wait(window, seconds: 5) { walkController.status == "released" }
        XCTAssertEqual(walkController.status, "released")
        XCTAssertNil(walkController.webView, "a released 2D program holds no WKWebView")
        XCTAssertEqual(AegisOffscreen.trackedCountForTesting, 0)
        XCTAssertEqual(try XCTUnwrap(walkController.placeholderHeight), walkHeight, accuracy: 1)
        walkState.shown = true
        try await wait(window, seconds: 25) { walkController.phase == .ready }
        XCTAssertEqual(walkController.status, "ready")
        XCTAssertFalse(walkController.webView === keptWebView, "a released 2D program restarts on a new page")

        store.clear()
        XCTAssertTrue(walkController.isDisposed)
        XCTAssertEqual(store.entryCountForTesting(), 0)
    }

    /// Replacing a program's configuration (different artifact or `autoHeight`) in a visible store
    /// row with the same key disposes the old controller outside view construction and hands off
    /// mounting to the replacement so it reaches `.ready` without requiring a new `onAppear`.
    /// Also verifies appearance-only changes between two non-nil appearances update in place.
    func testReplacingProgramInVisibleStoreRowHandsOffMountAndBecomesReady() async throws {
        guard #available(iOS 18.0, *) else { throw XCTSkip("AegisController needs iOS 18") }
        let (window, cleanup) = try makeWindow()
        let store = AegisViewStore()
        defer {
            store.clear()
            cleanup()
        }

        let budgetLog = StatusLog()
        let bounceLog = StatusLog()
        let budgetConfig = try uiConfiguration("budget", log: budgetLog)
        let bounceConfig = try uiConfiguration("bounce", log: bounceLog)
        let night = AegisAppearance(
            colors: .init(bg: "#0B1F33", surface: "#13304D", border: "#2A4A6B", text: "#FFFFFF", muted: "#C7D3E0",
                          accent: "#7CC4FF", accentText: "#06121F", positive: "#6EE7A8", danger: "#FF9A9A",
                          warning: "#FFD27A", track: "#2A4A6B"),
            text: .init(body: 18, title: 24, heading: 21, caption: 14)
        )
        let sand = AegisAppearance(
            colors: .init(bg: "#FFF8E7", surface: "#FFFFFF", border: "#E0D6BF", text: "#1A1A1A", muted: "#4A4A4A",
                          accent: "#7A3E00", accentText: "#FFFFFF", positive: "#116B3A", danger: "#A11A1A",
                          warning: "#7A4B00", track: "#E8DFC8"),
            text: .init(body: 20, title: 26, heading: 22, caption: 15)
        )
        let bounceNight = try uiConfiguration("bounce", log: bounceLog, appearance: night)
        let bounceSand = try uiConfiguration("bounce", log: bounceLog, appearance: sand)

        final class RowState: ObservableObject {
            @Published var config: AegisConfiguration
            init(_ config: AegisConfiguration) { self.config = config }
        }
        struct SingleRowHost: View {
            @ObservedObject var state: RowState
            let store: AegisViewStore
            var body: some View {
                ScrollView {
                    // Same visible row and same store key throughout: SwiftUI does not fire a new onAppear.
                    AegisSurface(store: store, key: "same-row", configuration: state.config)
                }
            }
        }

        let row = RowState(budgetConfig)
        window.rootViewController = UIHostingController(rootView: SingleRowHost(state: row, store: store))
        let first = store.controller(for: "same-row", configuration: budgetConfig)
        try await wait(window, seconds: 25) { first.phase == .ready && first.contentHeight != nil }
        XCTAssertEqual(first.phase, .ready)
        let firstWebView = try XCTUnwrap(first.webView)
        let firstHost = firstWebView.url?.host
        let firstText = try await evaluate(firstWebView, "return document.body.innerText") as? String ?? ""
        XCTAssertTrue(firstText.contains("Apply to account"), "expected budget content, got: \(firstText)")

        // Swap the configuration in place on the same visible row.
        row.config = bounceConfig
        var replacement: AegisController?
        try await wait(window, seconds: 25) {
            let current = store.controller(for: "same-row", configuration: bounceConfig)
            replacement = current
            return current !== first && first.isDisposed && current.phase == .ready && current.contentHeight != nil
        }
        let second = try XCTUnwrap(replacement)
        XCTAssertFalse(second === first, "store must create a replacement controller for the new artifact")
        XCTAssertTrue(first.isDisposed, "replaced controller must be disposed")
        XCTAssertTrue(second.isOnScreen, "replacement controller must be mounted on screen")
        XCTAssertEqual(second.phase, .ready, "replacement stayed in \(second.status) instead of reaching ready")
        let secondWebView = try XCTUnwrap(second.webView)
        XCTAssertNotEqual(secondWebView.url?.host, firstHost, "the replacement runs under a new origin")

        // Switching between two non-nil appearances on the same visible row must update in place.
        row.config = bounceNight
        try await wait(window, seconds: 8) { second.appearance == night }
        XCTAssertEqual(second.appearance, night)
        row.config = bounceSand
        try await wait(window, seconds: 8) { second.appearance == sand }
        XCTAssertEqual(second.appearance, sand)
        XCTAssertTrue(second.webView === secondWebView, "appearance-only update must keep the same WKWebView")
    }

    /// Captures review screenshots of the rendered last frame and the height-preserving placeholder
    /// on return after offscreen release when `TEST_RUNNER_AEGIS_OFFSCREEN_SHOTS` is set.
    func testReleasedProgramPlaceholderPreservesVisualHeightWhileRestarting() async throws {
        guard #available(iOS 18.0, *) else { throw XCTSkip("AegisController needs iOS 18") }
        AegisOffscreen.keep = 0
        let (window, cleanup) = try makeWindow()
        let store = AegisViewStore()
        defer {
            store.clear()
            cleanup()
        }

        var delaySource = false
        let root = try uiRoot()
        let example = root.appendingPathComponent("example", isDirectory: true)
        let artifactBytes = try Data(contentsOf: example.appendingPathComponent("budget-artifact.json"))
        let artifact = try AegisArtifactDecoder.decode(artifactBytes)
        let stateJson = try XCTUnwrap(JSONSerialization.jsonObject(
            with: Data(contentsOf: example.appendingPathComponent("budget-state.json"))) as? [String: Any])
        let manifest = try AegisUiRuntimeDecoder.manifest(Data(contentsOf: root.appendingPathComponent("manifest.json")))
        let allowed = Set(["manifest.json", "bootstrap.html", "bootstrap.js", "display.js", "worker.js"] + manifest.modules.map(\.assetKey))
        var revision = try XCTUnwrap(stateJson["revision"] as? Int)
        var inputs = try XCTUnwrap(stateJson["inputs"] as? [String: Any])
        let config = AegisConfiguration(
            artifactBytes: artifactBytes,
            policy: AegisHostPolicy(
                enabled: true,
                runtimes: [artifact.runtime],
                surfaceActions: Set(artifact.requiredActions),
                registeredActions: Set(artifact.requiredActions),
                clientEffects: [],
                fallbackText: "Unavailable"
            ),
            readSource: { key, _ in
                if delaySource { try? await Task.sleep(nanoseconds: 1_500_000_000) }
                return try Data(contentsOf: example.appendingPathComponent(key))
            },
            readRuntime: { key in
                guard allowed.contains(key) else { throw CocoaError(.fileNoSuchFile) }
                return try Data(contentsOf: root.appendingPathComponent(key))
            },
            initialState: AegisSnapshot(revision: revision, inputs: inputs),
            actions: [:],
            setOutput: { outputName, value, expected, _ in
                guard expected == revision, artifact.outputs[outputName] != nil else { return .rejected("stale") }
                inputs[outputName] = value
                revision += 1
                return .committed(AegisSnapshot(revision: revision, inputs: inputs))
            },
            openURL: { _ in false }
        )

        final class VisibleState: ObservableObject { @Published var shown = true }
        struct HostView: View {
            @ObservedObject var state: VisibleState
            let store: AegisViewStore
            let config: AegisConfiguration
            var body: some View {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        Text("Header above program").font(.headline)
                        if state.shown {
                            AegisSurface(store: store, key: "shot", configuration: config)
                                .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.gray.opacity(0.3)))
                        }
                        Text("Footer below program").font(.subheadline).foregroundStyle(.secondary)
                    }
                    .padding(16)
                }
            }
        }

        let visible = VisibleState()
        window.rootViewController = UIHostingController(rootView: HostView(state: visible, store: store, config: config))
        let controller = store.controller(for: "shot", configuration: config)
        try await wait(window, seconds: 25) { controller.phase == .ready && (controller.contentHeight ?? 0) > 400 }
        let originalHeight = try XCTUnwrap(controller.contentHeight)
        try await Task.sleep(nanoseconds: 300_000_000)
        window.rootViewController?.view.layoutIfNeeded()

        let shotsDir = ProcessInfo.processInfo.environment["AEGIS_OFFSCREEN_SHOTS"].map { URL(fileURLWithPath: $0) }
        func saveWindowShot(_ filename: String) throws {
            guard let shotsDir else { return }
            try FileManager.default.createDirectory(at: shotsDir, withIntermediateDirectories: true)
            let renderer = UIGraphicsImageRenderer(bounds: window.bounds)
            let image = renderer.image { _ in
                window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
            }
            try image.pngData()?.write(to: shotsDir.appendingPathComponent(filename))
        }
        try saveWindowShot("01-ready-last-frame.png")

        // Leave screen -> keep=0 releases immediately, capturing last frame and remembering height.
        delaySource = true
        visible.shown = false
        try await wait(window, seconds: 5) { controller.status == "released" }
        XCTAssertEqual(controller.placeholderHeight ?? 0, originalHeight, accuracy: 1)
        XCTAssertNotNil(controller.snapshotImage, "non-blank budget program should capture a last-frame snapshot")

        // Return -> restarts slowly while placeholder holds the exact original height and snapshot.
        visible.shown = true
        try await wait(window, seconds: 2) { controller.isOnScreen && controller.phase == .loading && controller.placeholderHeight != nil }
        XCTAssertEqual(controller.placeholderHeight ?? 0, originalHeight, accuracy: 1)
        try await Task.sleep(nanoseconds: 250_000_000)
        window.rootViewController?.view.layoutIfNeeded()
        try saveWindowShot("02-placeholder-on-return.png")

        // Finish restarting cleanly to .ready.
        try await wait(window, seconds: 25) { controller.phase == .ready }
        XCTAssertEqual(controller.status, "ready")
        XCTAssertNil(controller.placeholderHeight)
    }
}
