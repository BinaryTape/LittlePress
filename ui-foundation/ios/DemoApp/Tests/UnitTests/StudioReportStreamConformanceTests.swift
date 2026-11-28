import Darwin
import Foundation
import XCTest
@testable import LittlePressDemo
@testable import LittlePressSurfaceSpec

/// Shared generation-stream conformance tests for iOS `StudioReportClient`, reading the recorded
/// server responses from `server/contracts/fixtures/generation-stream-conformance.json`.
final class StudioReportStreamConformanceTests: XCTestCase {
    private static let consumer = "ios_studio"
    private var servers: [ConformanceLoopbackServer] = []

    override func tearDown() {
        for server in servers { server.close() }
        servers.removeAll()
        super.tearDown()
    }

    private func loadFixture() throws -> [String: Any] {
        let bundle = Bundle(for: Self.self)
        let url = try XCTUnwrap(
            bundle.url(forResource: "generation-stream-conformance", withExtension: "json"),
            "generation-stream-conformance.json must be packaged in LittlePressDemoTests"
        )
        let data = try Data(contentsOf: url)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    private func serve(_ record: [String: Any]) throws -> URL {
        let status = try XCTUnwrap(record["status"] as? Int)
        let contentType = try XCTUnwrap(record["content_type"] as? String)
        let body = try XCTUnwrap(record["body"] as? String)
        let server = try ConformanceLoopbackServer(status: status, contentType: contentType, body: body)
        servers.append(server)
        return server.url
    }

    func testWidgetNormalAndKeepaliveStreamsDecodeRealArtifact() async throws {
        let fixture = try loadFixture()
        let streams = try XCTUnwrap(fixture["streams"] as? [String: [String: Any]])

        for name in ["widget_normal", "widget_keepalive_and_empty_fields"] {
            let entry = try XCTUnwrap(streams[name])
            let exceptions = try XCTUnwrap(entry["exceptions"] as? [String: String])
            XCTAssertNil(exceptions[Self.consumer], "\(name) must not be excepted for \(Self.consumer)")
            let expect = try XCTUnwrap(entry["expect"] as? [String: Any])
            let requestId = try XCTUnwrap(expect["request_id"] as? String)
            let expectedArtifactId = try XCTUnwrap(expect["artifact_id"] as? String)
            let url = try serve(try XCTUnwrap(entry["stream_response"] as? [String: Any]))

            let artifactJson = try await StudioReportClient.generateWidget(
                at: url,
                token: "test-token",
                question: "Check health",
                material: "Healthy",
                requestId: requestId
            )
            let artifactObj = try XCTUnwrap(
                JSONSerialization.jsonObject(with: Data(artifactJson.utf8)) as? [String: Any]
            )
            XCTAssertEqual(artifactObj["artifact_id"] as? String, expectedArtifactId, name)
            XCTAssertNotNil(try? WidgetSurfaceDecoder.decode(Data(artifactJson.utf8)), name)
        }
    }

    func testWidgetPartialStreamDeliversPartialsAndCompletedArtifact() async throws {
        let fixture = try loadFixture()
        let streams = try XCTUnwrap(fixture["streams"] as? [String: [String: Any]])
        let entry = try XCTUnwrap(streams["widget_partial"])
        let exceptions = try XCTUnwrap(entry["exceptions"] as? [String: String])
        XCTAssertNil(exceptions[Self.consumer], "widget_partial must not be excepted for \(Self.consumer)")
        let expect = try XCTUnwrap(entry["expect"] as? [String: Any])
        let requestId = try XCTUnwrap(expect["request_id"] as? String)
        let expectedArtifactId = try XCTUnwrap(expect["artifact_id"] as? String)
        let expectedPreTerminalCount = try XCTUnwrap(expect["pre_terminal_artifact_count"] as? Int)
        let url = try serve(try XCTUnwrap(entry["stream_response"] as? [String: Any]))

        var partials: [String] = []
        let artifactJson = try await StudioReportClient.generateWidget(
            at: url,
            token: "test-token",
            question: "Summarize service health",
            material: "Healthy",
            onPartial: { partial in partials.append(partial) },
            requestId: requestId
        )

        XCTAssertEqual(partials.count, expectedPreTerminalCount)
        for partial in partials {
            XCTAssertNotNil(try? WidgetSurfaceDecoder.decode(Data(partial.utf8)))
        }
        let artifactObj = try XCTUnwrap(
            JSONSerialization.jsonObject(with: Data(artifactJson.utf8)) as? [String: Any]
        )
        XCTAssertEqual(artifactObj["artifact_id"] as? String, expectedArtifactId)
        XCTAssertNotNil(try? WidgetSurfaceDecoder.decode(Data(artifactJson.utf8)))
    }

    func testReportNormalStreamDecodesRealReport() async throws {
        let fixture = try loadFixture()
        let streams = try XCTUnwrap(fixture["streams"] as? [String: [String: Any]])
        let entry = try XCTUnwrap(streams["report_normal"])
        let exceptions = try XCTUnwrap(entry["exceptions"] as? [String: String])
        XCTAssertNil(exceptions[Self.consumer])
        let expect = try XCTUnwrap(entry["expect"] as? [String: Any])
        let requestId = try XCTUnwrap(expect["request_id"] as? String)
        let expectedTitle = try XCTUnwrap(expect["report_title"] as? String)
        let url = try serve(try XCTUnwrap(entry["stream_response"] as? [String: Any]))

        let sample = try await StudioReportClient.generate(
            at: url,
            token: "test-token",
            question: "How did each channel perform yesterday?",
            material: "Search 12000",
            requestId: requestId
        )
        XCTAssertEqual(sample.id, requestId)
        XCTAssertEqual(sample.title, expectedTitle)
        XCTAssertFalse(sample.sections.isEmpty)
    }

    func testCancelledAndTruncatedStreamsMatchContractAndRecordExceptions() async throws {
        let fixture = try loadFixture()
        let streams = try XCTUnwrap(fixture["streams"] as? [String: [String: Any]])

        // Cancelled streams throw StudioReportError.failed
        for name in ["widget_cancelled", "report_cancelled"] {
            let entry = try XCTUnwrap(streams[name])
            let exceptions = try XCTUnwrap(entry["exceptions"] as? [String: String])
            XCTAssertNotNil(exceptions[Self.consumer], "\(name) must document \(Self.consumer) exception")
            let expect = try XCTUnwrap(entry["expect"] as? [String: Any])
            let requestId = try XCTUnwrap(expect["request_id"] as? String)
            let url = try serve(try XCTUnwrap(entry["stream_response"] as? [String: Any]))
            do {
                if entry["product"] as? String == "widget" {
                    _ = try await StudioReportClient.generateWidget(
                        at: url, token: "test-token", question: "q", material: "m", requestId: requestId
                    )
                } else {
                    _ = try await StudioReportClient.generate(
                        at: url, token: "test-token", question: "q", material: "m", requestId: requestId
                    )
                }
                XCTFail("\(name): expected StudioReportError.failed")
            } catch StudioReportError.failed {
                // expected
            }
        }

        // Truncated first_attempt_response throws StudioReportError.incomplete
        for name in ["widget_resume_last_event_id", "report_resume_last_event_id"] {
            let entry = try XCTUnwrap(streams[name])
            let exceptions = try XCTUnwrap(entry["exceptions"] as? [String: String])
            XCTAssertNotNil(exceptions[Self.consumer], "\(name) must document \(Self.consumer) exception")
            let expect = try XCTUnwrap(entry["expect"] as? [String: Any])
            let requestId = try XCTUnwrap(expect["request_id"] as? String)
            let url = try serve(try XCTUnwrap(entry["first_attempt_response"] as? [String: Any]))
            do {
                if entry["product"] as? String == "widget" {
                    _ = try await StudioReportClient.generateWidget(
                        at: url, token: "test-token", question: "q", material: "m", requestId: requestId
                    )
                } else {
                    _ = try await StudioReportClient.generate(
                        at: url, token: "test-token", question: "q", material: "m", requestId: requestId
                    )
                }
                XCTFail("\(name): expected StudioReportError.incomplete")
            } catch StudioReportError.incomplete {
                // expected
            }
        }

        // Idempotency replay exception is explicitly recorded
        let replay = try XCTUnwrap(streams["widget_idempotency_replay"])
        let replayExceptions = try XCTUnwrap(replay["exceptions"] as? [String: String])
        XCTAssertNotNil(replayExceptions[Self.consumer])
    }

    func testHttpErrorRefusalsSurfaceExactStatusCode() async throws {
        let fixture = try loadFixture()
        let errors = try XCTUnwrap(fixture["http_errors"] as? [String: [String: Any]])

        for name in [
            "unauthorized_401",
            "idempotency_conflict_409",
            "missing_material_422",
            "engine_not_configured_501",
        ] {
            let entry = try XCTUnwrap(errors[name])
            let exceptions = try XCTUnwrap(entry["exceptions"] as? [String: String])
            XCTAssertNotNil(exceptions[Self.consumer], "\(name) must document \(Self.consumer) exception")
            let expect = try XCTUnwrap(entry["expect"] as? [String: Any])
            let expectedStatus = try XCTUnwrap(expect["status"] as? Int)
            let url = try serve(try XCTUnwrap(entry["response"] as? [String: Any]))

            do {
                _ = try await StudioReportClient.generateWidget(
                    at: url,
                    token: "test-token",
                    question: "q",
                    material: "m",
                    requestId: "req.err.\(expectedStatus)"
                )
                XCTFail("\(name): expected StudioReportError.http(\(expectedStatus))")
            } catch StudioReportError.http(let status) {
                XCTAssertEqual(status, expectedStatus, name)
            }
        }
    }
}

/// Minimal POSIX loopback HTTP/1.1 server returning one recorded status, content-type, and body.
private final class ConformanceLoopbackServer: @unchecked Sendable {
    let url: URL
    private let listenFD: Int32
    private let queue = DispatchQueue(label: "ai.littlepress.demo.conformance-loopback")
    private var closed = false

    init(status: Int, contentType: String, body: String) throws {
        let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno)) }
        var reuse: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))

        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = 0
        addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))
        let bindResult = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard bindResult == 0, Darwin.listen(fd, 8) == 0 else {
            let err = Int(errno)
            Darwin.close(fd)
            throw NSError(domain: NSPOSIXErrorDomain, code: err)
        }

        var bound = sockaddr_in()
        var boundLen = socklen_t(MemoryLayout<sockaddr_in>.size)
        _ = withUnsafeMutablePointer(to: &bound) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                getsockname(fd, $0, &boundLen)
            }
        }
        let port = Int(UInt16(bigEndian: bound.sin_port))
        self.listenFD = fd
        self.url = URL(string: "http://127.0.0.1:\(port)/stream")!

        let bodyBytes = Data(body.utf8)
        let header = "HTTP/1.1 \(status) Status\r\nContent-Type: \(contentType)\r\nContent-Length: \(bodyBytes.count)\r\nConnection: close\r\n\r\n"
        var payload = Data(header.utf8)
        payload.append(bodyBytes)

        queue.async { [weak self] in
            while let self, !self.closed {
                let clientFD = Darwin.accept(fd, nil, nil)
                if clientFD < 0 { break }
                // Drain request headers/body before sending the response.
                var sink = [UInt8](repeating: 0, count: 4096)
                _ = Darwin.recv(clientFD, &sink, sink.count, 0)
                payload.withUnsafeBytes { raw in
                    guard let base = raw.baseAddress else { return }
                    var sent = 0
                    while sent < payload.count {
                        let n = Darwin.send(clientFD, base.advanced(by: sent), payload.count - sent, 0)
                        if n <= 0 { break }
                        sent += n
                    }
                }
                Darwin.close(clientFD)
            }
        }
    }

    func close() {
        guard !closed else { return }
        closed = true
        Darwin.shutdown(listenFD, SHUT_RDWR)
        Darwin.close(listenFD)
    }

    deinit {
        close()
    }
}
