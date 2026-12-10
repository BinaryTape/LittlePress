import Foundation
import XCTest
@testable import LittlePressLocalAnswers

@MainActor final class LocalAnswerCompilerTests: XCTestCase {
    func testGuideIsTheCompilersOwn() {
        XCTAssertTrue(LocalAnswerCompiler.authoringGuide.contains("LP-MDX"))
        XCTAssertEqual(LocalAnswerCompiler.authoringGuideSHA256.count, 64)
    }

    func testSessionWritesConsecutiveRevisionsOfOneSurface() throws {
        let session = LocalAnswerSession(surfaceId: "answer.test")
        let first = try object(session.artifact(for: "# Title\n\nHalf a **sen", done: false))
        let last = try object(session.artifact(for: "# Title\n\nHalf a **sentence**.", done: true))
        XCTAssertEqual(first["revision"] as? Int, 1)
        XCTAssertEqual(last["revision"] as? Int, 2)
        XCTAssertEqual(last["surface_id"] as? String, "answer.test")
        XCTAssertEqual(last["contract_version"] as? String, "1.0")
        let messages = try XCTUnwrap(last["messages"] as? [[String: Any]])
        XCTAssertNotNil(messages.first?["createSurface"])
    }

    func testRefusalBecomesATypedError() {
        XCTAssertThrowsError(try LocalAnswerCompiler.compileArtifact(text: "x", surfaceId: "s", revision: 0, done: true)) {
            XCTAssertEqual(($0 as? LocalAnswerError)?.path, "/revision")
        }
    }

    func testACheckedProgramShipsWithTheFinishedAnswer() async throws {
        let text = "Intro.\n\n<script-block fallback=\"A greeting.\">\nfunction App() { return <Text>Hi</Text>; }\n</script-block>\n"
        XCTAssertEqual(LocalAnswerCompiler.scriptPrograms(in: text, finalFrame: true).count, 1)
        let checker = StubChecker()
        let session = LocalAnswerSession(surfaceId: "answer.test", checker: checker)
        let last = try object(await session.finalArtifact(for: text))
        let scripts = try XCTUnwrap(last["scripts"] as? [[String: Any]])
        XCTAssertEqual(scripts.count, 1)
        XCTAssertEqual(checker.checked, 1)
        // Without a checker the same answer runs nothing.
        let plain = try object(LocalAnswerSession(surfaceId: "answer.plain").artifact(for: text, done: true))
        XCTAssertNil(plain["scripts"])
    }

    private func object(_ json: String) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
    }
}

@MainActor private final class StubChecker: LocalScriptChecker {
    private(set) var checked = 0

    func check(_ program: String) async -> LocalScriptVerdict {
        checked += 1
        return LocalScriptVerdict(
            status: "ok", code: "", compiled: Data("globalThis.App = 1;".utf8),
            runtime: .init(id: "aegis-quickjs-ui", version: "2.0.0", manifestSHA256: String(repeating: "a", count: 64))
        )
    }
}
