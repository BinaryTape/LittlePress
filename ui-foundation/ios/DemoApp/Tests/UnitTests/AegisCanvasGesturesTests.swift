import XCTest
import WebKit
@testable import LittlePressAegis

/// Exercises `AegisCanvasGestures.observe` inside a real `WKWebView` so region reporting enforces:
/// - Priority order & 16-region cap: draggable `<canvas>` -> mounted `<lp-scene3d orbit>` -> draggable root `<svg>`.
/// - Mounted interactive 3D canvas tracking across loading / failure / WebGL loss / recovery.
/// - Exclusion of `<lp-scene3d>` without `orbit` (even with pointer listeners), SVG child shapes,
///   click-only canvases, and hidden or `pointer-events: none` surfaces.
@MainActor
final class AegisCanvasGesturesTests: XCTestCase {
    private var window: UIWindow!
    private var previousKey: UIWindow?
    private var webView: WKWebView?

    override func setUp() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        previousKey = scene.windows.first(where: \.isKeyWindow)
        window = UIWindow(windowScene: scene)
        window.rootViewController = UIViewController()
        window.makeKeyAndVisible()
    }

    override func tearDown() async throws {
        webView?.configuration.userContentController.removeAllScriptMessageHandlers()
        webView?.removeFromSuperview()
        webView = nil
        window.isHidden = true
        previousKey?.makeKey()
    }

    private final class RegionBridge: NSObject, WKScriptMessageHandler {
        let gestures = AegisCanvasGestures()
        var updates = 0
        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let text = message.body as? String else { return }
            MainActor.assumeIsolated {
                gestures.update(from: text)
                updates += 1
            }
        }
    }

    private final class NavigationWaiter: NSObject, WKNavigationDelegate {
        private var continuation: CheckedContinuation<Void, Error>?
        func wait() async throws {
            try await withCheckedThrowingContinuation { continuation = $0 }
        }
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            continuation?.resume()
            continuation = nil
        }
        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            continuation?.resume(throwing: error)
            continuation = nil
        }
    }

    private func load(html: String) async throws -> (WKWebView, RegionBridge) {
        let bridge = RegionBridge()
        let config = WKWebViewConfiguration()
        config.userContentController.add(bridge, name: "littlepressCanvasRegions")
        let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 844), configuration: config)
        let waiter = NavigationWaiter()
        view.navigationDelegate = waiter
        window.rootViewController?.view.addSubview(view)
        webView = view
        view.loadHTMLString(html, baseURL: nil)
        try await waiter.wait()
        // `AegisCanvasGestures.observe` uses `.catch(() => {})` on the promise returned by
        // `WKScriptMessageHandlerWithReply`; with plain `WKScriptMessageHandler`, `postMessage` returns undefined.
        let script = AegisCanvasGestures.observe.replacingOccurrences(
            of: "window.webkit.messageHandlers.littlepressCanvasRegions.postMessage(next).catch(() => {});",
            with: "Promise.resolve(window.webkit.messageHandlers.littlepressCanvasRegions.postMessage(next)).catch(() => {});"
        )
        _ = try await view.evaluateJavaScript(script)
        return (view, bridge)
    }

    private func waitUntil(timeout: TimeInterval = 5, _ condition: () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition(), Date() < deadline {
            try await Task.sleep(nanoseconds: 30_000_000)
        }
    }

    func testScene3dRegionsTrackMountedInteractiveCanvasAndIgnoreNonOrbitScenes() async throws {
        let html = """
        <!doctype html><html><body style="margin:0">
          <div class="lp-root">
            <lp-scene3d id="no-orbit" data-lp-id="50" data-lp-on="pointerdown pointermove" style="display:block;position:relative;width:360px;height:120px">
              <canvas class="lp-scene-canvas" style="display:block;width:360px;height:120px"></canvas>
            </lp-scene3d>
            <lp-scene3d id="s" orbit style="display:block;position:relative;width:360px;height:240px"></lp-scene3d>
          </div>
          <script>
            const r = document.getElementById('no-orbit').getBoundingClientRect();
            globalThis.__lpInspect = () => [
              {id: 50, kind: 'scene3d', events: ['pointerdown', 'pointermove'], rect: {x: r.left, y: r.top, width: r.width, height: r.height}},
            ];
          </script>
        </body></html>
        """
        let (view, bridge) = try await load(html: html)
        // 1. Non-orbit Scene3D (even with pointer listeners) and loading orbit Scene3D must not register.
        try await Task.sleep(nanoseconds: 150_000_000)
        XCTAssertTrue(bridge.gestures.regions.isEmpty && bridge.gestures.sceneRegions.isEmpty, "Non-orbit and loading 3D scenes should not register gesture regions")

        // 2. Module load failure (unavailable note, no canvas) must not register.
        _ = try await view.evaluateJavaScript("""
            (() => {
              const s = document.getElementById('s');
              const note = document.createElement('p');
              note.className = 'lp-scene-note';
              note.textContent = 'The 3D view is not available on this device.';
              s.append(note);
            })();
        """)
        try await Task.sleep(nanoseconds: 150_000_000)
        XCTAssertTrue(bridge.gestures.regions.isEmpty && bridge.gestures.sceneRegions.isEmpty, "Failed 3D scene should not register a gesture region")

        // 3. Mounted interactive orbit 3D canvas registers exactly one region (still ignoring no-orbit).
        _ = try await view.evaluateJavaScript("""
            (() => {
              const s = document.getElementById('s');
              s.querySelector('.lp-scene-note')?.remove();
              const canvas = document.createElement('canvas');
              canvas.className = 'lp-scene-canvas';
              canvas.style.cssText = 'display:block;width:360px;height:240px;touch-action:none';
              s.append(canvas);
            })();
        """)
        try await waitUntil { bridge.gestures.sceneRegions.count == 1 }
        XCTAssertEqual(bridge.gestures.sceneRegions.count, 1, "Mounted interactive orbit 3D canvas should register 1 region")

        // 4. WebGL context lost adds `.lp-scene-note` over the canvas and clears the region.
        _ = try await view.evaluateJavaScript("""
            (() => {
              const s = document.getElementById('s');
              const note = document.createElement('p');
              note.className = 'lp-scene-note';
              note.textContent = 'The 3D view is not available on this device.';
              s.append(note);
            })();
        """)
        try await waitUntil { bridge.gestures.sceneRegions.isEmpty }
        XCTAssertTrue(bridge.gestures.regions.isEmpty && bridge.gestures.sceneRegions.isEmpty, "WebGL-lost 3D scene should clear its gesture region")

        // 5. WebGL context restored removes `.lp-scene-note` and restores the region.
        _ = try await view.evaluateJavaScript("""
            document.querySelector('#s .lp-scene-note')?.remove();
        """)
        try await waitUntil { bridge.gestures.sceneRegions.count == 1 }
        XCTAssertEqual(bridge.gestures.sceneRegions.count, 1, "Recovered 3D canvas should re-register its gesture region")
    }

    /// A three.js scene shares its touches with the list as a 3D scene does, once its canvas is there.
    func testAThreeSceneIsASceneRegionWhileItHasItsCanvas() async throws {
        let (view, bridge) = try await load(html: """
        <!doctype html><html><body style="margin:0"><div class="lp-root">
          <lp-three-scene id="s" style="display:block;position:relative;width:360px;height:240px"></lp-three-scene>
        </div></body></html>
        """)
        try await Task.sleep(nanoseconds: 150_000_000)
        XCTAssertTrue(bridge.gestures.sceneRegions.isEmpty, "a scene without its canvas has nothing to turn")
        _ = try await view.evaluateJavaScript("""
            (() => {
              const canvas = document.createElement('canvas');
              canvas.className = 'lp-scene-canvas lp-stage-canvas';
              canvas.style.cssText = 'display:block;width:360px;height:240px';
              document.getElementById('s').append(canvas);
            })();
        """)
        try await waitUntil { bridge.gestures.sceneRegions.count == 1 }
        XCTAssertEqual(bridge.gestures.sceneRegions.count, 1)
        XCTAssertTrue(bridge.gestures.regions.isEmpty)
        // A scene that was ended keeps only its note.
        _ = try await view.evaluateJavaScript("""
            (() => {
              document.querySelector('#s canvas').remove();
              const note = document.createElement('p');
              note.className = 'lp-scene-note';
              document.getElementById('s').append(note);
            })();
        """)
        try await waitUntil { bridge.gestures.sceneRegions.isEmpty }
        XCTAssertTrue(bridge.gestures.sceneRegions.isEmpty)
    }

    func testPriorityPreservesSixteenCanvasesAheadOfRootSvgAndScene3d() async throws {
        let html = """
        <!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0">
          <div class="lp-root" id="root">
            <svg id="early-svg" data-lp-id="1" data-lp-on="pointerdown pointermove" width="360" height="40" style="display:block;width:360px;height:40px"></svg>
            <lp-scene3d id="early-scene" orbit style="display:block;width:360px;height:40px">
              <canvas class="lp-scene-canvas" style="display:block;width:360px;height:40px;touch-action:none"></canvas>
            </lp-scene3d>
          </div>
          <script>
            const root = document.getElementById('root');
            const rectOf = el => {
              const r = el.getBoundingClientRect();
              return {x: r.left, y: r.top, width: r.width, height: r.height};
            };
            const canvases = [];
            for (let i = 0; i < 16; i++) {
              const c = document.createElement('canvas');
              c.setAttribute('data-lp-id', String(100 + i));
              c.setAttribute('data-lp-on', 'pointerdown pointermove');
              c.style.cssText = 'display:block;width:360px;height:20px';
              root.append(c);
              canvases.push(c);
            }
            globalThis.__lpInspect = () => [
              {id: 1, kind: 'shape', events: ['pointerdown', 'pointermove'], rect: rectOf(document.getElementById('early-svg'))},
              ...canvases.map((c, i) => ({id: 100 + i, kind: 'canvas', events: ['pointerdown', 'pointermove'], rect: rectOf(c)})),
            ];
          </script>
        </body></html>
        """
        let (view, bridge) = try await load(html: html)
        try await waitUntil { bridge.gestures.regions.count == 16 }
        XCTAssertEqual(bridge.gestures.regions.count, 16)
        // All 16 slots must belong to the 16 canvases (starting at y = 80px, normalized 80/390 ≈ 0.205),
        // NOT the earlier root SVG (y = 0) or earlier Scene3D (y = 40px).
        let firstCanvasTop = 80.0 / 390.0
        XCTAssertEqual(Double(bridge.gestures.regions[0].minY), firstCanvasTop, accuracy: 0.01,
                       "Early root SVG and Scene3D must not evict any of the 16 draggable canvases")
        XCTAssertEqual(Double(bridge.gestures.regions[15].minY), (80.0 + 15.0 * 20.0) / 390.0, accuracy: 0.01)

        // Remove 2 canvases (leaving 14) and add a second root SVG:
        // Priority order must yield 14 canvases -> 1 Scene3D -> 1st root SVG (2nd root SVG dropped cleanly).
        _ = try await view.evaluateJavaScript("""
            (() => {
              const root = document.getElementById('root');
              const all = [...root.querySelectorAll('canvas[data-lp-on]')];
              all[14].remove();
              all[15].remove();
              const svg2 = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
              svg2.setAttribute('data-lp-id', '2');
              svg2.setAttribute('data-lp-on', 'pointerdown pointermove');
              svg2.style.cssText = 'display:block;width:360px;height:40px';
              root.append(svg2);
              const rectOf = el => {
                const r = el.getBoundingClientRect();
                return {x: r.left, y: r.top, width: r.width, height: r.height};
              };
              const remaining = [...root.querySelectorAll('canvas[data-lp-on]')];
              globalThis.__lpInspect = () => [
                {id: 1, kind: 'shape', events: ['pointerdown', 'pointermove'], rect: rectOf(document.getElementById('early-svg'))},
                ...remaining.map(c => ({id: Number(c.getAttribute('data-lp-id')), kind: 'canvas', events: ['pointerdown', 'pointermove'], rect: rectOf(c)})),
                {id: 2, kind: 'shape', events: ['pointerdown', 'pointermove'], rect: rectOf(svg2)},
              ];
            })();
        """)
        try await waitUntil {
            bridge.gestures.regions.count == 15 && bridge.gestures.sceneRegions.count == 1
                && abs(Double(bridge.gestures.sceneRegions[0].minY) - (40.0 / 390.0)) < 0.01
        }
        // Sixteen rows in all: 14 canvases and the first root SVG (y = 0px) keep the touch from the
        // start; the Scene3D (y = 40px) is a scene region, decided by how the touch moves.
        XCTAssertEqual(bridge.gestures.regions.count + bridge.gestures.sceneRegions.count, 16)
        XCTAssertEqual(Double(bridge.gestures.sceneRegions[0].minY), 40.0 / 390.0, accuracy: 0.01)
        XCTAssertEqual(Double(bridge.gestures.regions[14].minY), 0.0, accuracy: 0.01)
    }

    func testNonHittableRootSvgAndSvgChildShapesAndClickOnlyCanvasAreExcluded() async throws {
        let html = """
        <!doctype html><html><body style="margin:0">
          <div class="lp-root">
            <svg id="static-svg" width="360" height="80" style="display:block"></svg>
            <canvas id="click-canvas" data-lp-id="100" data-lp-on="click" width="360" height="80" style="display:block;width:360px;height:80px"></canvas>
            <svg id="hidden-svg" data-lp-id="101" data-lp-on="pointerdown pointermove" width="360" height="80" style="display:block;visibility:hidden"></svg>
            <svg id="passthrough-svg" data-lp-id="102" data-lp-on="pointerdown pointermove" width="360" height="80" style="display:block;pointer-events:none"></svg>
          </div>
          <script>
            const ns = 'http://www.w3.org/2000/svg';
            const staticSvg = document.getElementById('static-svg');
            const circles = [];
            for (let i = 1; i <= 20; i++) {
              const c = document.createElementNS(ns, 'circle');
              c.setAttribute('cx', String(i * 15));
              c.setAttribute('cy', '40');
              c.setAttribute('r', '8');
              c.setAttribute('data-lp-id', String(i));
              c.setAttribute('data-lp-on', 'pointerdown');
              staticSvg.append(c);
              circles.push(c);
            }
            const rectOf = el => {
              const r = el.getBoundingClientRect();
              return {x: r.left, y: r.top, width: r.width, height: r.height};
            };
            globalThis.__lpInspect = () => [
              ...circles.map((c, idx) => ({id: idx + 1, kind: 'shape', events: ['pointerdown'], rect: rectOf(c)})),
              {id: 100, kind: 'canvas', events: ['click'], rect: rectOf(document.getElementById('click-canvas'))},
              {id: 101, kind: 'shape', events: ['pointerdown', 'pointermove'], rect: rectOf(document.getElementById('hidden-svg'))},
              {id: 102, kind: 'shape', events: ['pointerdown', 'pointermove'], rect: rectOf(document.getElementById('passthrough-svg'))},
            ];
          </script>
        </body></html>
        """
        let (view, bridge) = try await load(html: html)
        try await Task.sleep(nanoseconds: 150_000_000)
        XCTAssertTrue(bridge.gestures.regions.isEmpty,
                      "SVG child shapes, click-only canvas, visibility:hidden root SVG, and pointer-events:none root SVG must not register")

        // Making the root SVG visible and pointer-hittable registers it immediately.
        _ = try await view.evaluateJavaScript("""
            document.getElementById('hidden-svg').style.visibility = 'visible';
            document.getElementById('passthrough-svg').style.pointerEvents = 'auto';
        """)
        try await waitUntil { bridge.gestures.regions.count == 2 }
        XCTAssertEqual(bridge.gestures.regions.count, 2)

        // Toggling SVG presentation attributes (`pointer-events`, `visibility`, `display`) on a mounted
        // root SVG (with no inline style overriding them) must unregister and restore immediately.
        _ = try await view.evaluateJavaScript("""
            const svg = document.getElementById('passthrough-svg');
            svg.style.removeProperty('pointer-events');
            svg.style.removeProperty('visibility');
            svg.style.removeProperty('display');
        """)
        for (attr, offVal) in [("pointer-events", "none"), ("visibility", "hidden"), ("display", "none")] {
            _ = try await view.evaluateJavaScript("document.getElementById('passthrough-svg').setAttribute('\(attr)', '\(offVal)');")
            try await waitUntil { bridge.gestures.regions.count == 1 }
            XCTAssertEqual(bridge.gestures.regions.count, 1, "SVG attribute \(attr)=\(offVal) should unregister region")

            _ = try await view.evaluateJavaScript("document.getElementById('passthrough-svg').removeAttribute('\(attr)');")
            try await waitUntil { bridge.gestures.regions.count == 2 }
            XCTAssertEqual(bridge.gestures.regions.count, 2, "Removing SVG attribute \(attr) should restore region")
        }
    }

    /// A fifth value of 1 marks a 3D scene: its touches are decided by how they move.
    func testSceneRowsAreDecodedApartFromRegionsThatKeepTheTouch() {
        let gestures = AegisCanvasGestures()
        gestures.update(from: "[[0,0,1,0.5],[0,0.5,1,1,1]]")
        XCTAssertEqual(gestures.regions, [CGRect(x: 0, y: 0, width: 1, height: 0.5)])
        XCTAssertEqual(gestures.sceneRegions, [CGRect(x: 0, y: 0.5, width: 1, height: 0.5)])
        gestures.update(from: "[[0,0,1,0.5,2]]")
        XCTAssertTrue(gestures.regions.isEmpty && gestures.sceneRegions.isEmpty, "only 1 marks a scene")
    }
}
