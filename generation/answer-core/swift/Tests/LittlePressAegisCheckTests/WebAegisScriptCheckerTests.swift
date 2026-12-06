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

    func testTheGuideAndRulesShipWithTheChecker() {
        XCTAssertTrue(WebAegisScriptChecker.authoringGuide?.contains("useHostState") ?? false)
        XCTAssertTrue(WebAegisScriptChecker.liveProgramRules?.hasPrefix("## In this conversation") ?? false)
    }
}
