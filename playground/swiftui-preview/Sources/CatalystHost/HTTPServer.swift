import Foundation
import Network

/// Network I/O and deadlines never depend on UIKit's main actor being responsive.
final class PreviewHTTPServer {
    private let releaseVersion: String
    let queue = DispatchQueue(label: "littlepress.swiftui-preview.http")
    var listener: NWListener?
    var clients: [UUID: HTTPClient] = [:]
    var rendering = false
    var healthy = true
    private var ready = false
    var render: ((Data, @escaping (Int, Data, [String: String]) -> Void) -> Void)?
    /// Seconds before an in-flight /render is treated as a hung native stall. Defaults to the
    /// production value; the watchdog correctness probe (Tests/WatchdogProbe.swift, driven by
    /// Tests/check_watchdog.py) overrides this to a short value so CI doesn't sit through a full
    /// 15s stall just to prove the deadline fires.
    var watchdogDeadline: TimeInterval = 15

    init(releaseVersion: String) {
        self.releaseVersion = releaseVersion
    }

    func markReady() {
        queue.async { self.ready = true }
    }

    func start(port: UInt16, onListening: ((UInt16) -> Void)? = nil) throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: port)!)
        let listener = try NWListener(using: parameters)
        self.listener = listener
        listener.stateUpdateHandler = { [weak listener] state in
            switch state {
            case .ready:
                if let port = listener?.port { onListening?(port.rawValue) }
            case .failed(let error):
                fputs("SwiftUI listener failed: \(error)\n", stderr)
                exit(1)
            default:
                break
            }
        }
        listener.newConnectionHandler = { [weak self] connection in
            guard let self else { connection.cancel(); return }
            guard self.clients.count < 4 else { connection.cancel(); return }
            let client = HTTPClient(connection: connection, server: self)
            self.clients[client.id] = client
            client.start()
        }
        listener.start(queue: queue)
    }

    func handle(_ request: HTTPRequest, client: HTTPClient) {
        if request.method == "GET" && request.path == "/health" {
            let status = healthy ? (ready ? "ok" : "starting") : "unhealthy"
            client.reply(ready && healthy ? 200 : 503, json: ["status": status, "renderer": "swiftui-catalyst", "version": releaseVersion])
            return
        }
        guard request.method == "POST" && request.path == "/render" else { client.reply(404, json: ["error": "Unknown preview endpoint"]); return }
        guard ready else { client.reply(503, json: ["error": "SwiftUI preview is starting"]); return }
        guard healthy && !rendering else { client.reply(503, json: ["error": "SwiftUI preview busy or unhealthy"]); return }
        rendering = true
        // A main-thread native stall cannot be cancelled by cancelling a Swift Task.
        // Mark unhealthy and fail-stop the dedicated App after returning a deadline error.
        let watchdog = DispatchWorkItem { [weak self, weak client] in
            guard let self else { return }
            self.healthy = false
            client?.reply(504, json: ["error": "Native rendering deadline exceeded; restart the local SwiftUI worker"])
            self.queue.asyncAfter(deadline: .now() + 0.25) { exit(70) }
        }
        queue.asyncAfter(deadline: .now() + watchdogDeadline, execute: watchdog)
        render?(request.body) { [weak self, weak client] status, data, headers in
            self?.queue.async {
                watchdog.cancel()
                guard let self, self.healthy else { return }
                self.rendering = false
                client?.reply(status, data: data, headers: headers)
            }
        }
    }
}

final class HTTPClient {
    let id = UUID()
    let connection: NWConnection
    unowned let server: PreviewHTTPServer
    var input = Data()
    var handled = false
    var replied = false
    var uploadDeadline: DispatchWorkItem?
    init(connection: NWConnection, server: PreviewHTTPServer) { self.connection = connection; self.server = server }
    func start() {
        connection.start(queue: server.queue)
        let timeout = DispatchWorkItem { [weak self] in self?.reply(408, json: ["error": "Upload deadline exceeded"]) }
        uploadDeadline = timeout
        server.queue.asyncAfter(deadline: .now() + 10, execute: timeout)
        receive()
    }
    func receive() {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, complete, error in
            guard let self, !self.handled, !self.replied else { return }
            if let data { self.input.append(data) }
            do {
                if let request = try HTTPRequest.parse(self.input) {
                    self.handled = true
                    self.input = Data()
                    self.uploadDeadline?.cancel()
                    self.server.handle(request, client: self)
                } else if complete || error != nil { self.reply(400, json: ["error": "Incomplete request"]) }
                else { self.receive() }
            } catch { self.reply(400, json: ["error": String(describing: error)]) }
        }
    }
    func reply(_ status: Int, json: [String: String]) {
        reply(status, data: (try? JSONSerialization.data(withJSONObject: json)) ?? Data(), headers: ["Content-Type": "application/json"])
    }
    func reply(_ status: Int, data: Data, headers: [String: String]) {
        guard !replied else { return }
        replied = true
        uploadDeadline?.cancel()
        // A client that stops reading must not permanently consume a connection slot.
        let sendDeadline = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.connection.cancel()
            self.server.clients.removeValue(forKey: self.id)
        }
        server.queue.asyncAfter(deadline: .now() + 10, execute: sendDeadline)
        let header = "HTTP/1.1 \(status) \(status == 200 ? "OK" : "Error")\r\nContent-Length: \(data.count)\r\nConnection: close\r\nCache-Control: no-store\r\n" + headers.sorted(by: { $0.key < $1.key }).map { "\($0.key): \($0.value)\r\n" }.joined() + "\r\n"
        connection.send(content: Data(header.utf8) + data, completion: .contentProcessed { [weak self] _ in
            guard let self else { return }
            sendDeadline.cancel()
            self.connection.cancel()
            self.server.clients.removeValue(forKey: self.id)
        })
    }
}
