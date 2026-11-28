import CryptoKit
import SwiftUI
import WebKit
import XCTest
@testable import LittlePressAegis
import LittlePressSurfaceSpec

/// Real `WKWebView` regression tests for `<CanvasExport>` under `aegis-quickjs-ui` 2.1.0:
/// - Hidden automatically when the Host does not supply `imageSaveAccess`.
/// - Program-synthetic `.click()` (`isTrusted === false`) never triggers `imageSaveAccess.save`.
/// - With `imageSaveAccess` provided, Display renders the real button inside `<lp-canvas-export>`
///   without leaking any click event to QuickJS.
@MainActor
final class AegisCanvasExportTests: XCTestCase {
    private func runtime210Root() throws -> URL {
        try XCTUnwrap(Bundle.main.resourceURL).appendingPathComponent("2.1.0", isDirectory: true)
    }

    private func makeController(source: String, imageSaveAccess: AegisImageSaveAccess?) throws -> AegisController {
        let root = try runtime210Root()
        let manifestBytes = try Data(contentsOf: root.appendingPathComponent("manifest.json"))
        let manifest = try AegisUiRuntimeDecoder.manifest(manifestBytes)
        let manifestHash = SHA256.hash(data: manifestBytes).map { String(format: "%02x", $0) }.joined()
        let sourceBytes = Data(source.utf8)
        let sourceHash = SHA256.hash(data: sourceBytes).map { String(format: "%02x", $0) }.joined()
        let artifact: [String: Any] = [
            "schema_version": "1.0",
            "artifact_id": "canvas-export-test",
            "artifact_revision": 1,
            "bridge_version": 1,
            "runtime": [
                "id": manifest.runtimeId,
                "version": manifest.runtimeVersion,
                "manifest_sha256": manifestHash,
            ],
            "source": [
                "asset_key": "program.js",
                "media_type": "text/javascript",
                "size_bytes": sourceBytes.count,
                "sha256": sourceHash,
            ],
            "dependencies": [],
            "inputs": [:],
            "outputs": [:],
            "required_actions": [],
            "client_effects": [],
            "fallback": ["text": "Unavailable"],
        ]
        let artifactBytes = try JSONSerialization.data(withJSONObject: artifact)
        let pin = AegisRuntimeReference(id: manifest.runtimeId, version: manifest.runtimeVersion, manifestSha256: manifestHash)
        let allowed = Set(["manifest.json", "bootstrap.html", "bootstrap.js", "display.js", "worker.js"] + manifest.modules.map(\.assetKey))
        let config = AegisConfiguration(
            artifactBytes: artifactBytes,
            policy: AegisHostPolicy(
                enabled: true,
                runtimes: [pin],
                surfaceActions: [],
                registeredActions: [],
                clientEffects: [],
                fallbackText: "Unavailable"
            ),
            readSource: { _, _ in sourceBytes },
            readRuntime: { key in
                guard allowed.contains(key) else { throw CocoaError(.fileReadNoSuchFile) }
                return try Data(contentsOf: root.appendingPathComponent(key))
            },
            initialState: AegisSnapshot(revision: 0, inputs: [:]),
            actions: [:],
            setOutput: { _, _, _, _ in .rejected("none") },
            openURL: { _ in false },
            imageSaveAccess: imageSaveAccess
        )
        return AegisController(configuration: config)
    }

    private func evaluate(_ webView: WKWebView, _ script: String) async throws -> Any? {
        try await withCheckedThrowingContinuation { continuation in
            webView.__callAsyncJavaScript(script, arguments: [:], inFrame: nil, in: .page) { value, error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume(returning: value) }
            }
        }
    }

    private func host(_ controller: AegisController) throws -> (UIWindow, UIWindow?) {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let previousKey = scene.windows.first(where: \.isKeyWindow)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: ScrollView { AegisSurface(controller: controller) })
        window.makeKeyAndVisible()
        return (window, previousKey)
    }

    private func wait(_ seconds: TimeInterval, window: UIWindow, until done: () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline, !done() {
            window.rootViewController?.view.layoutIfNeeded()
            try await Task.sleep(nanoseconds: 50_000_000)
        }
    }

    func testCanvasExportHiddenWithoutSaveAccessAndBlocksUntrustedClicks() async throws {
        guard #available(iOS 18.0, *) else { throw XCTSkip("AegisController needs iOS 18") }
        let source = """
            function App() {
              const ref = useRef(null);
              useEffect(() => {
                const ctx = ref.current?.getContext("2d");
                if (!ctx) return;
                ctx.fillStyle = "#1d4ed8";
                ctx.fillRect(10, 10, 60, 60);
              }, []);
              return globalThis.React.createElement(Column, { gap: 8 },
                globalThis.React.createElement("canvas", {
                  id: "sketch", ref, width: 120, height: 80,
                  style: { width: "120px", height: "80px", background: "#ffffff" },
                }),
                globalThis.React.createElement(CanvasExport, {
                  target: "sketch", filename: "test.png", label: "Export PNG",
                })
              );
            }
            ;globalThis.__lpMount(typeof App === "undefined" ? undefined : App);
            """

        // 1. Without imageSaveAccess, `<lp-canvas-export>` stays hidden with no button rendered.
        let hiddenController = try makeController(source: source, imageSaveAccess: nil)
        let (hiddenWindow, prevHidden) = try host(hiddenController)
        defer {
            hiddenController.dispose()
            hiddenWindow.isHidden = true
            prevHidden?.makeKey()
        }
        try await wait(25, window: hiddenWindow) { hiddenController.phase == .ready }
        XCTAssertEqual(hiddenController.phase, .ready)
        let hiddenWeb = try XCTUnwrap(hiddenController.webView)
        let hiddenState = try await evaluate(hiddenWeb, """
            const el = document.querySelector('lp-canvas-export');
            return {
              exists: Boolean(el),
              hidden: Boolean(el?.hidden),
              buttons: el ? el.querySelectorAll('button').length : -1,
            };
            """) as? [String: Any]
        XCTAssertEqual(hiddenState?["exists"] as? Bool, true)
        XCTAssertEqual(hiddenState?["hidden"] as? Bool, true)
        XCTAssertEqual(hiddenState?["buttons"] as? Int, 0)

        // 2. With imageSaveAccess, button renders visibly, and untrusted JS `.click()` is ignored.
        var saveCalls = 0
        let access = AegisImageSaveAccess(scope: "test-scope") { _, _, _ in
            saveCalls += 1
        }
        let activeController = try makeController(source: source, imageSaveAccess: access)
        let (activeWindow, prevActive) = try host(activeController)
        defer {
            activeController.dispose()
            activeWindow.isHidden = true
            prevActive?.makeKey()
        }
        try await wait(25, window: activeWindow) { activeController.phase == .ready }
        XCTAssertEqual(activeController.phase, .ready)
        let activeWeb = try XCTUnwrap(activeController.webView)
        let activeState = try await evaluate(activeWeb, """
            const el = document.querySelector('lp-canvas-export');
            const btn = el?.querySelector('button');
            btn?.click();
            return {
              hidden: Boolean(el?.hidden),
              label: String(btn?.textContent ?? ''),
            };
            """) as? [String: Any]
        XCTAssertEqual(activeState?["hidden"] as? Bool, false)
        XCTAssertEqual(activeState?["label"] as? String, "Export PNG")
        try await Task.sleep(nanoseconds: 500_000_000)
        XCTAssertEqual(saveCalls, 0, "Untrusted programmatic click() must not invoke imageSaveAccess.save")
    }
}
