import Foundation
import LittlePressSurfaceSpec
import LittlePressSwiftUI

/// The Playground service emits one JSON data line per event. Only a completed event carries
/// the Report or Widget to present; a partial one can still be replaced or followed by a failure.
struct StudioReportClient {
    static let reportPath = "api/service/report-generations/stream"
    static let widgetPath = "api/service/widget-generations/stream"
    /// The catalog the SwiftUI SDK draws (the service's Atlas catalog).
    static let atlasCatalog = "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json"

    static func endpoint(_ address: String, path: String = reportPath) -> URL? {
        guard let parts = URLComponents(string: address.trimmingCharacters(in: .whitespacesAndNewlines)),
              ["https", "http"].contains(parts.scheme?.lowercased() ?? ""),
              let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil,
              parts.query == nil, parts.fragment == nil, ["", "/"].contains(parts.path),
              let origin = parts.url else { return nil }
        return origin.appendingPathComponent(path)
    }

    static func normalizedToken(_ input: String) -> String? {
        let token = input.trimmingCharacters(in: .whitespacesAndNewlines)
        return token.isEmpty || token.rangeOfCharacter(from: .newlines) != nil ? nil : token
    }

    static func generate(at url: URL, token: String, question: String, material: String,
                         requestId: String = UUID().uuidString) async throws -> ReportSample {
        let id = requestId
        var input: [String: Any] = ["contract_version": "1.0", "request_id": id, "question": question,
                                    "locale": cityWalkText("en-US", "zh-CN")]
        if !material.isEmpty { input["answer"] = material }
        return try await stream(at: url, token: token, body: input) { try completed($0, id: id) }
    }

    /// One Widget for `question`, drawn by this app's SwiftUI SDK: the request declares this
    /// renderer's catalog and capabilities, as a Host's backend would, and offers no Host actions,
    /// so the Widget's own controls work and nothing calls the app. Returns the completed
    /// `SurfaceArtifact` JSON for `LittlePressWidgetSurface(bundleJson:)`.
    /// `onPartial` gets the Widget so far each time an event brings one (`partialWidget`), as the
    /// web Playground draws it; the surface keeps its identity across them.
    static func generateWidget(at url: URL, token: String, question: String, material: String,
                               onPartial: @escaping @MainActor (String) -> Void = { _ in },
                               requestId: String = UUID().uuidString) async throws -> String {
        let id = requestId
        var input: [String: Any] = [
            "contract_version": "1.0", "request_id": id, "question": question,
            "actions": ["allowed": [Any](), "required": [Any]()],
            "locale": cityWalkText("en-US", "zh-CN"),
            "footprint": "narrow", "state": "success",
            "chrome": ["frame": "card", "section_dividers": "subtle", "item_dividers": "inset"],
            "render_target": [
                "protocol": "a2ui", "protocol_version": "1.0",
                "catalog": ["id": atlasCatalog, "version": StaticSurfaceDecoder.catalogVersion],
                "capabilities": LittlePressRendererCapabilities.all,
            ],
        ]
        if !material.isEmpty { input["answer"] = material }
        return try await stream(at: url, token: token, body: input) { data in
            if let partial = partialWidget(data, id: id) { await onPartial(partial) }
            return try completedWidget(data, id: id)
        }
    }

    private static func stream<T>(at url: URL, token: String, body: [String: Any],
                                  completed: @escaping (Data) async throws -> T?) async throws -> T {
        guard let token = normalizedToken(token) else { throw StudioReportError.invalidToken }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 300
        let session = URLSession(configuration: config, delegate: StudioOriginDelegate(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        return try await withTaskCancellationHandler {
            let (bytes, response) = try await session.bytes(for: request)
            guard let http = response as? HTTPURLResponse else { throw StudioReportError.invalid }
            guard http.statusCode == 200 else { throw StudioReportError.http(http.statusCode) }
            guard http.mimeType == "text/event-stream" else { throw StudioReportError.invalid }
            for try await line in bytes.lines where line.hasPrefix("data:") {
                try Task.checkCancellation()
                if let result = try await completed(Data(line.dropFirst(5).utf8)) { return result }
            }
            throw StudioReportError.incomplete
        } onCancel: {
            session.invalidateAndCancel()
        }
    }

    /// A `completed` event for `id`; nil for progress; an error for failed, cancelled or another request.
    private static func completedEvent(_ data: Data, id: String) throws -> [String: Any]? {
        guard let event = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let kind = event["event"] as? String else { throw StudioReportError.invalid }
        if kind == "failed" || kind == "cancelled" { throw StudioReportError.failed }
        guard kind == "completed" else { return nil }
        guard event["request_id"] as? String == id else { throw StudioReportError.invalid }
        return event
    }

    /// The Widget so far, as JSON: the artifact of any event of this request that carries one before
    /// the end, as the web Playground draws them (`progress` with stage `streaming` after each
    /// section, then `surface` once the whole Widget is checked). Nil for an event without one, for
    /// the final events, and for a partial artifact the SDK cannot read (the next one, or the
    /// completed one, replaces it).
    static func partialWidget(_ data: Data, id: String) -> String? {
        guard let event = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let kind = event["event"] as? String, !["completed", "failed", "cancelled"].contains(kind),
              event["request_id"] as? String == id,
              let artifact = event["artifact"] as? [String: Any],
              let json = try? JSONSerialization.data(withJSONObject: artifact),
              (try? WidgetSurfaceDecoder.decode(json)) != nil else { return nil }
        return String(data: json, encoding: .utf8)
    }

    /// The artifact of a `completed` Widget event for `id` as JSON; nil for any other progress event.
    static func completedWidget(_ data: Data, id: String) throws -> String? {
        guard let event = try completedEvent(data, id: id) else { return nil }
        guard let artifact = event["artifact"] as? [String: Any],
              let json = try? JSONSerialization.data(withJSONObject: artifact),
              // Read the way the surface will read it, so a broken artifact is an error here, not a blank card.
              (try? WidgetSurfaceDecoder.decode(json)) != nil,
              let text = String(data: json, encoding: .utf8) else { throw StudioReportError.invalid }
        return text
    }

    static func completed(_ data: Data, id: String) throws -> ReportSample? {
        guard let event = try completedEvent(data, id: id) else { return nil }
        guard let document = event["report"] as? [String: Any] else { throw StudioReportError.invalid }
        return try PlaygroundSamples.report(document, id: id, invalid: StudioReportError.invalid)
    }
}

// Send the token and prompt only to the origin the user entered.
private final class StudioOriginDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

enum StudioReportError: LocalizedError {
    case invalid, invalidToken, incomplete, failed, http(Int)

    var errorDescription: String? {
        switch self {
        case .invalidToken, .http(401), .http(403): return cityWalkText("Check the Playground token and try again.", "请核对 Playground 口令后重试。")
        case .http(422): return cityWalkText("Check the question and add source material for offline generation.", "请检查题目，离线生成还需要填写材料。")
        case .http(let code): return cityWalkText("Playground returned HTTP \(code). Check its address and model settings.", "Playground 返回 HTTP \(code)。请核对地址和模型设置。")
        case .invalid: return cityWalkText("Playground did not return a result this app can read.", "Playground 返回的结果无法读取。")
        case .incomplete: return cityWalkText("The connection closed before the result was ready.", "结果生成完成前连接已断开。")
        case .failed: return cityWalkText("Playground could not finish. Check its model settings and try again.", "Playground 未能生成完成。请检查模型设置后重试。")
        }
    }
}
