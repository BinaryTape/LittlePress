import XCTest
@testable import LittlePressAegisCheck

/// Writes programs with a scripted model, the real loop and the real checker in a web view.
@MainActor
final class AegisProgramWriterTests: XCTestCase {
    /// The prompts sent, and the answers given in order.
    private actor Model {
        private(set) var systems: [String] = []
        private(set) var prompts: [String] = []
        private(set) var limits: [Int] = []
        private var left: [String]

        init(_ answers: String...) { left = answers }

        func answer(_ system: String, _ prompt: String, _ maxTokens: Int) -> String {
            systems.append(system)
            prompts.append(prompt)
            limits.append(maxTokens)
            return left.removeFirst()
        }
    }

    private let counter = "function App() {\n  const { count } = useHostState();\n  return <p>{count}</p>;\n}"

    private func answer(_ source: String, title: String = "Counter") -> String {
        "```json\n{\"title\": \"\(title)\", \"usage\": \"Look.\", \"inputs\": {\"count\": {\"type\": \"number\", \"value\": 2, \"max\": 0.1}}}\n```\n```jsx\n\(source)\n```"
    }

    private func write(_ request: AegisProgramWriter.Request, _ model: Model) async throws -> AegisProgramWriter.Program {
        try await AegisProgramWriter(checker: WebAegisScriptChecker()).write(request) { await model.answer($0, $1, $2) }
    }

    func testABrokenProgramIsRepairedOnceAndHandedOverPinned() async throws {
        let model = Model(answer("function App() { return <p>{missing}</p>; }"), answer(counter))
        let program = try await write(.init(request: "a counter", words: "数到二", language: "zh"), model)
        let systems = await model.systems, prompts = await model.prompts, limits = await model.limits
        XCTAssertTrue(systems[0].contains("useHostState") && systems[0].contains("## In this conversation"))
        XCTAssertTrue(prompts[0].hasPrefix("a counter\n\nThe person's language: Chinese. Their own words: \"数到二\""), prompts[0])
        XCTAssertTrue(prompts[1].contains("'missing' is not defined"))
        // The model gets its own description back: the same order, the same numbers.
        XCTAssertTrue(prompts[1].contains(#"{"title":"Counter","usage":"Look.","inputs":{"count":{"type":"number","value":2,"max":0.1}}}"#), prompts[1])
        XCTAssertEqual(limits, [32000, 32000])
        XCTAssertEqual(program.title, "Counter")
        XCTAssertEqual(program.usage, ["Look."])
        XCTAssertEqual(program.inputs, #"[{"name":"count","type":"number","value":2,"description":"","max":0.1}]"#)
        XCTAssertTrue(program.hostMeta.contains(#""state":{"revision":0,"inputs":{"count":2}}"#), program.hostMeta)
        XCTAssertEqual(program.source, counter)
        XCTAssertFalse(program.compiled.isEmpty)
        XCTAssertEqual(program.runtime.id, "aegis-quickjs-ui")
        XCTAssertFalse(program.sceneScripts)
    }

    func testAChangeCarriesTheProgramOnScreen() async throws {
        let model = Model(answer(counter, title: "Blue"))
        let spec = #"{"title":"T","inputs":{},"about":"z"}"#
        let program = try await write(.init(request: "make it blue", base: .init(spec: spec, source: counter, sceneScripts: false)), model)
        XCTAssertEqual(program.title, "Blue")
        let prompt = await model.prompts[0]
        XCTAssertTrue(prompt.contains("```json\n\(spec)\n```\n```jsx\n\(counter)\n```"), prompt)
    }

    func testAThreeJsSceneIsWrittenWithItsGuideOnlyWhenTheHostAllowsIt() async throws {
        let scene = "function scene() {\n  const stage = createStage();\n  stage.add(new THREE.Mesh(shape.box(1, 1, 1), material('metal')));\n  stage.start();\n}\nfunction App() { return <ThreeScene draw={scene} label=\"A box\" />; }"
        let allowed = Model(answer(scene))
        let program = try await write(.init(request: "a box", sceneScripts: true), allowed)
        let system = await allowed.systems[0]
        XCTAssertTrue(system.contains("createStage"))
        XCTAssertTrue(program.sceneScripts)
        XCTAssertEqual(program.runtime.version, "2.3.0")
        do {
            _ = try await write(.init(request: "a box"), Model(answer(scene), answer(scene)))
            XCTFail("a scene needs the Host's permission")
        } catch let failure as AegisProgramWriter.Failure {
            XCTAssertTrue(failure.message.hasPrefix("the program did not pass the check: "), failure.message)
        }
    }

    func testAnAnswerWithoutAProgramSaysSo() async throws {
        do {
            _ = try await write(.init(request: "a counter"), Model("Sorry."))
            XCTFail("there is no program")
        } catch let failure as AegisProgramWriter.Failure {
            XCTAssertEqual(failure.message, "the model wrote no program")
        }
    }

    func testWhatTheModelThrowsEndsTheWriting() async throws {
        struct Refused: Error {}
        do {
            _ = try await AegisProgramWriter(checker: WebAegisScriptChecker()).write(.init(request: "x")) { _, _, _ in throw Refused() }
            XCTFail("the model refused")
        } catch is Refused {}
    }
}
