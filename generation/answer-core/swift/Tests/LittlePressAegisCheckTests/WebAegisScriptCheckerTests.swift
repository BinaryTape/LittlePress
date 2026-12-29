import Foundation
import XCTest
import LittlePressLocalAnswers
@testable import LittlePressAegisCheck

/// Runs the real browser checker in a WKWebView (macOS here, the same WebKit as iOS).
@MainActor final class WebAegisScriptCheckerTests: XCTestCase {
    func testAProgramThatRendersPassesAndIsPinned() async throws {
        let checker = WebAegisScriptChecker()
        let loaded = await checker.prepare()
        XCTAssertTrue(loaded)
        let verdict = await checker.check("function App() {\n  const [n, setN] = useState(0);\n  return <Button onClick={() => setN(n + 1)}>Tapped {n}</Button>;\n}")
        XCTAssertEqual(verdict.status, "ok", verdict.code)
        XCTAssertEqual(verdict.runtime?.id, "aegis-quickjs-ui")
        XCTAssertEqual(verdict.runtime?.manifestSHA256.count, 64)
        XCTAssertFalse(verdict.compiled?.isEmpty ?? true)
    }

    func testAProgramThatUsesTheNetworkIsRefused() async {
        let checker = WebAegisScriptChecker()
        let verdict = await checker.check("function App() { fetch('https://example.com'); return <Text>x</Text>; }")
        XCTAssertEqual(verdict.status, "invalid")
        XCTAssertFalse(verdict.code.isEmpty)
    }

    func testAThreeDSceneIsPinnedToTheSceneRuntime() async {
        let checker = WebAegisScriptChecker()
        let verdict = await checker.check("""
        function App() {
          return (
            <Scene3D height={240} camera={{ position: [0, 1.5, 4] }}>
              <Mesh geometry="box" color="#4f8ef7" rotation={[0.4, 0.6, 0]} />
            </Scene3D>
          );
        }
        """)
        XCTAssertEqual(verdict.status, "ok", verdict.code)
        XCTAssertNotNil(verdict.runtime)
    }

    func testAWrittenProgramReadsItsStartingValues() async {
        let checker = WebAegisScriptChecker()
        let source = """
        function App() {
          const { angle_deg: angle } = useHostState();
          return <h2>Angle: {angle.toFixed(0)}°</h2>;
        }
        """
        let ok = await checker.checkProgram(source, state: ["revision": 0, "inputs": ["angle_deg": 30]])
        XCTAssertEqual(ok.status, "ok", ok.problems.joined(separator: "\n"))
        XCTAssertFalse(ok.compiled?.isEmpty ?? true)
        XCTAssertNotNil(ok.runtime)
    }

    func testAFailingProgramComesBackWithProblemsForARepair() async {
        let checker = WebAegisScriptChecker()
        let broken = await checker.checkProgram("function App() {\n  fetch('https://example.com');\n  return <p>Hi</p>;\n}")
        XCTAssertEqual(broken.status, "invalid")
        XCTAssertFalse(broken.problems.isEmpty)
        XCTAssertNil(broken.compiled)
    }

    func testTheCheckerLoadsAgainAfterItsContentProcessTerminates() async throws {
        let checker = WebAegisScriptChecker()
        let loaded = await checker.prepare()
        XCTAssertTrue(loaded)
        let view = try XCTUnwrap(checker.webView)
        // Kill the content process as the system does when it reclaims the memory.
        let pid = (view.value(forKey: "_webProcessIdentifier") as? NSNumber)?.int32Value ?? 0
        try XCTSkipUnless(pid > 0, "this WebKit does not tell the content process")
        XCTAssertEqual(kill(pid, SIGKILL), 0)
        for _ in 0..<100 where checker.webView === view {
            try await Task.sleep(for: .milliseconds(50))
        }
        XCTAssertNil(checker.webView, "the terminated web view is still in use")
        let verdict = await checker.check("function App() { fetch('https://example.com'); return <Text>x</Text>; }")
        XCTAssertEqual(verdict.status, "invalid", verdict.code)
        XCTAssertFalse(checker.webView === view)
    }

    func testATimeoutReturnsEvenWhenTheCheckNeverAnswersAndIgnoresCancellation() async {
        let start = ContinuousClock.now
        let result = await WebAegisScriptChecker.race(timeout: .milliseconds(200), fallback: "timeout") { @MainActor in
            // Never resumed, and deaf to cancellation, like a web view that never answers.
            await withUnsafeContinuation { (_: UnsafeContinuation<String, Never>) in }
        }
        XCTAssertEqual(result, "timeout")
        XCTAssertLessThan(ContinuousClock.now - start, .seconds(2))
    }

    func testAnAnswerBeforeTheTimeoutReturnsAtOnce() async {
        let start = ContinuousClock.now
        let result = await WebAegisScriptChecker.race(timeout: .seconds(20), fallback: "timeout") { @MainActor in
            "answer"
        }
        XCTAssertEqual(result, "answer")
        XCTAssertLessThan(ContinuousClock.now - start, .seconds(2))
    }

    func testACancelledCallerGetsTheFallbackAtOnce() async {
        let start = ContinuousClock.now
        let waiting = Task { @MainActor in
            await WebAegisScriptChecker.race(timeout: .seconds(20), fallback: "timeout") { @MainActor in
                await withUnsafeContinuation { (_: UnsafeContinuation<String, Never>) in }
            }
        }
        try? await Task.sleep(for: .milliseconds(50))
        waiting.cancel()
        let result = await waiting.value
        XCTAssertEqual(result, "timeout")
        XCTAssertLessThan(ContinuousClock.now - start, .seconds(2))
    }

    func testAThreeJsSceneNeedsTheHostsPermissionAndItsRuntime() async {
        let checker = WebAegisScriptChecker()
        let source = """
        function scene() {
          const stage = createStage();
          stage.add(new THREE.Mesh(shape.box(1, 1, 1), material('metal')));
          stage.start();
        }
        function App() { return <ThreeScene draw={scene} label="A box" />; }
        """
        let refused = await checker.checkProgram(source)
        XCTAssertEqual(refused.status, "invalid")
        let ok = await checker.checkProgram(source, sceneScripts: true)
        XCTAssertEqual(ok.status, "ok", ok.problems.joined(separator: "\n"))
        XCTAssertTrue(ok.sceneScripts)
        XCTAssertEqual(ok.runtime?.version, "2.3.0")
    }

    func testTheGuideAndRulesShipWithTheChecker() {
        XCTAssertTrue(WebAegisScriptChecker.sceneAuthoringGuide?.contains("useHostState") ?? false)
        XCTAssertTrue(WebAegisScriptChecker.sceneAuthoringGuide?.contains("createStage") ?? false)
        XCTAssertFalse(WebAegisScriptChecker.authoringGuide?.contains("createStage") ?? true)
        XCTAssertTrue(WebAegisScriptChecker.authoringGuide?.contains("useHostState") ?? false)
        XCTAssertTrue(WebAegisScriptChecker.liveProgramRules?.hasPrefix("## In this conversation") ?? false)
        XCTAssertTrue(WebAegisScriptChecker.liveSceneRule?.contains("<ThreeScene>") ?? false)
    }
}
