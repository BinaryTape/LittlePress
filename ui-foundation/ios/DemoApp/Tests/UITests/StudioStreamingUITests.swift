import Foundation
import Network
import XCTest

/// The Studio page draws a Widget while it is generated: a stand-in service in this test process
/// sends a `progress` event with the first part of the Widget and holds the final event back, so
/// the test can see what the page shows in between, then lets the run finish.
final class StudioStreamingUITests: XCTestCase {
    func testTheFirstPartIsDrawnBeforeTheWidgetIsFinished() throws {
        let artifact = try Self.sampleArtifact()
        let service = try HeldStream(artifact: artifact.json)
        defer { service.close() }
        let app = XCUIApplication()
        app.launchArguments += ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        app.openListRow("studio-report-entry")
        let address = app.textFields["studio-address"]
        address.tap()
        address.typeText("http://127.0.0.1:\(try service.port())")
        let token = app.secureTextFields["studio-token"]
        token.tap()
        token.typeText("stand-in-token-0123456789")
        let question = app.descendants(matching: .any).matching(identifier: "studio-question").firstMatch
        question.tap()
        question.typeText("What did the field team find?")
        app.swipeUp()
        app.buttons["studio-generate"].tap()

        // The final event is held back: the first part is on screen, and the page says it is not done.
        XCTAssertTrue(app.staticTexts[artifact.firstHeading].waitForExistence(timeout: 15))
        XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "studio-widget-partial").firstMatch.exists)
        XCTAssertFalse(app.buttons["studio-new-widget"].exists)

        service.finish()
        XCTAssertTrue(app.buttons["studio-new-widget"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts[artifact.firstHeading].exists)
    }

    /// The first packaged report's body, a surface artifact like a Widget's, and its first section title.
    private static func sampleArtifact() throws -> (json: String, firstHeading: String) {
        let bundle = Bundle(for: StudioStreamingUITests.self)
        let url = try XCTUnwrap(bundle.url(forResource: "field-ops-1.en", withExtension: "json")
            ?? Bundle.main.url(forResource: "field-ops-1.en", withExtension: "json", subdirectory: "reports")
            ?? URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
                .deletingLastPathComponent().appendingPathComponent("Resources/reports/field-ops-1.en.json"))
        let document = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let body = try JSONSerialization.data(withJSONObject: try XCTUnwrap(document["body"]))
        let sections = try XCTUnwrap(document["sections"] as? [[String: Any]])
        let title = try XCTUnwrap(sections.first?["title"] as? String)
        return (String(decoding: body, as: UTF8.self), title)
    }
}

/// A stand-in for the Playground service's Widget stream: `started`, then a `progress` event
/// (stage `streaming`) with the artifact, then nothing until `finish()`, which sends `completed`.
private final class HeldStream {
    private let listener: NWListener
    private let artifact: String
    private let queue = DispatchQueue(label: "held-stream")
    private let release = DispatchSemaphore(value: 0)
    private let ready = DispatchSemaphore(value: 0)

    init(artifact: String) throws {
        self.artifact = artifact
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: parameters)
        listener.stateUpdateHandler = { [ready] state in if case .ready = state { ready.signal() } }
        listener.newConnectionHandler = { [weak self] connection in self?.serve(connection) }
        listener.start(queue: queue)
    }

    func port() throws -> UInt16 {
        _ = ready.wait(timeout: .now() + 5)
        return try XCTUnwrap(listener.port?.rawValue)
    }

    func finish() { release.signal() }
    func close() { listener.cancel() }

    private func serve(_ connection: NWConnection) {
        connection.start(queue: queue)
        receiveRequest(connection, buffer: Data())
    }

    /// Reads headers and the body (Content-Length), then answers with the held stream.
    private func receiveRequest(_ connection: NWConnection, buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, done, _ in
            guard let self else { return }
            var received = buffer
            if let data { received.append(data) }
            let text = String(decoding: received, as: UTF8.self)
            if let split = text.range(of: "\r\n\r\n") {
                let headers = text[..<split.lowerBound].lowercased()
                let length = headers.split(separator: "\r\n").first { $0.hasPrefix("content-length:") }
                    .flatMap { Int($0.dropFirst("content-length:".count).trimmingCharacters(in: .whitespaces)) } ?? 0
                let body = text[split.upperBound...]
                if body.utf8.count >= length {
                    self.answer(connection, body: Data(body.utf8))
                    return
                }
            }
            if done { connection.cancel() } else { self.receiveRequest(connection, buffer: received) }
        }
    }

    private func answer(_ connection: NWConnection, body: Data) {
        let request = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
        let id = request?["request_id"] as? String ?? ""
        func event(_ json: String) -> Data { Data("data: \(json)\n\n".utf8) }
        var head = Data("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n".utf8)
        head.append(event(#"{"event":"started","request_id":"\#(id)","run_id":"run.stand_in","sequence":0,"stage":"started"}"#))
        head.append(event(#"{"event":"progress","request_id":"\#(id)","run_id":"run.stand_in","sequence":1,"stage":"streaming","artifact":\#(artifact)}"#))
        connection.send(content: head, completion: .contentProcessed { [weak self] _ in
            guard let self else { return }
            DispatchQueue.global().async {
                _ = self.release.wait(timeout: .now() + 60)
                let last = event(#"{"event":"completed","request_id":"\#(id)","run_id":"run.stand_in","sequence":2,"stage":"completed","artifact":\#(self.artifact)}"#)
                connection.send(content: last, isComplete: true, completion: .contentProcessed { _ in connection.cancel() })
            }
        })
    }
}
