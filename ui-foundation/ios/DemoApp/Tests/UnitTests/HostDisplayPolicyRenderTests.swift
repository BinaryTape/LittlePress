#if canImport(UIKit)
import XCTest
import SwiftUI
import UIKit
import Network
import LittlePressKingfisher
@testable import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

@available(iOS 18.0, *)
@MainActor final class HostDisplayPolicyRenderTests: XCTestCase {
    private final class RecordingActionHandler: WidgetActionHandler, @unchecked Sendable {
        var openedUrls: [String] = []
        var onEvent: ((String) -> Void)?

        func canHandle(_ action: WidgetAction) throws -> Bool {
            action.name == "openUrl"
        }

        func execute(_ invocation: WidgetActionInvocation) async throws -> ActionOutcome {
            let url = invocation.action.payload["url"] as? String ?? ""
            openedUrls.append(url)
            await MainActor.run { self.onEvent?("Host handled openUrl: \(url)") }
            return .succeeded(message: "Opened \(url)")
        }
    }

    private final class LocalHTTPImageServer: @unchecked Sendable {
        let listener: NWListener
        let queue = DispatchQueue(label: "ai.littlepress.test.http")
        let allowedPNG: Data
        let deniedPNG: Data
        private let lock = NSLock()
        private var _requestedPaths: [String] = []

        var requestedPaths: [String] {
            lock.lock()
            defer { lock.unlock() }
            return _requestedPaths
        }

        var port: UInt16 { listener.port?.rawValue ?? 0 }

        init(allowedPNG: Data, deniedPNG: Data) throws {
            self.allowedPNG = allowedPNG
            self.deniedPNG = deniedPNG
            let params = NWParameters.tcp
            params.requiredLocalEndpoint = NWEndpoint.hostPort(host: "127.0.0.1", port: .any)
            self.listener = try NWListener(using: params)
            let ready = DispatchSemaphore(value: 0)
            listener.stateUpdateHandler = { state in
                if case .ready = state { ready.signal() }
            }
            listener.newConnectionHandler = { [weak self] conn in
                self?.handle(conn)
            }
            listener.start(queue: queue)
            _ = ready.wait(timeout: .now() + 5)
        }

        private func handle(_ conn: NWConnection) {
            conn.start(queue: queue)
            conn.receive(minimumIncompleteLength: 1, maximumLength: 8192) { [weak self] data, _, _, _ in
                guard let self else { conn.cancel(); return }
                let text = data.flatMap { String(data: $0, encoding: .utf8) } ?? ""
                let firstLine = text.split(separator: "\r\n", maxSplits: 1).first ?? ""
                let parts = firstLine.split(separator: " ")
                let path = parts.count >= 2 ? String(parts[1]) : ""
                self.lock.lock()
                self._requestedPaths.append(path)
                self.lock.unlock()

                let body: Data? = path == "/allowed.png" ? self.allowedPNG : (path == "/denied.png" ? self.deniedPNG : nil)
                var response: Data
                if let body {
                    let header = "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: \(body.count)\r\nConnection: close\r\n\r\n"
                    response = Data(header.utf8)
                    response.append(body)
                } else {
                    response = Data("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".utf8)
                }
                conn.send(content: response, completion: .contentProcessed { _ in conn.cancel() })
            }
        }

        func stop() {
            listener.cancel()
        }
    }

    private func makePNG(bg: UIColor, dot: UIColor) -> Data {
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 320, height: 180))
        return renderer.pngData { ctx in
            bg.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 320, height: 180))
            dot.setFill()
            ctx.cgContext.fillEllipse(in: CGRect(x: 106, y: 36, width: 108, height: 108))
        }
    }

    private func makeBundleData(allowedUrl: String, deniedUrl: String) throws -> Data {
        let pin: [String: Any] = [
            "version": "v1.0",
            "schema": "agent_to_renderer",
            "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48",
            "media_type": "application/a2ui+json"
        ]
        let components: [[String: Any]] = [
            [
                "id": "root",
                "component": "LPStack_Default",
                "axis": "vertical",
                "gap": "md",
                "children": ["title", "allowed_img", "denied_img", "links", "tel_btn"]
            ],
            [
                "id": "title",
                "component": "LPRichText_Default",
                "role": "heading",
                "headingLevel": 2,
                "content": [["text": "Host Display Policy (iOS)"]]
            ],
            [
                "id": "allowed_img",
                "component": "LPImage_Default",
                "source": allowedUrl,
                "ratio": "wide",
                "alt": "Allowed HTTP image",
                "caption": "HTTP allowed.png via KingfisherWidgetImageLoader",
                "preview": true
            ],
            [
                "id": "denied_img",
                "component": "LPImage_Default",
                "source": deniedUrl,
                "ratio": "wide",
                "alt": "Denied HTTP image",
                "caption": "HTTP denied.png rejected by Host allowsURL",
                "preview": true
            ],
            [
                "id": "links",
                "component": "LPRichText_Default",
                "role": "body",
                "content": [
                    [
                        "text": "Call support",
                        "action": ["functionCall": ["call": "openUrl", "args": ["url": "tel:+12025550123"]]]
                    ],
                    ["text": "  |  "],
                    [
                        "text": "Inert target",
                        "action": ["functionCall": ["call": "openUrl", "args": ["url": "javascript:void(0)"]]]
                    ]
                ]
            ],
            [
                "id": "tel_btn",
                "component": "LPButton_Default",
                "label": "Dial tel:+12025550123",
                "intent": "accent",
                "action": ["functionCall": ["call": "openUrl", "args": ["url": "tel:+12025550123"]]]
            ]
        ]
        let payload: [String: Any] = [
            "surface_id": "host_policy_demo",
            "catalog": ["id": "https://littlepress.dev/catalogs/base/v1"],
            "protocol": pin,
            "messages": [[
                "version": "v1.0",
                "createSurface": [
                    "surfaceId": "host_policy_demo",
                    "catalogId": "https://littlepress.dev/catalogs/base/v1",
                    "components": components,
                    "dataModel": ["runtimeState": ["answerState": "done"]]
                ]
            ]]
        ]
        return try JSONSerialization.data(withJSONObject: payload)
    }

    func testHttpImageAllowedAndDeniedTelRoutedAndJavascriptInert() async throws {
        let server = try LocalHTTPImageServer(
            allowedPNG: makePNG(bg: UIColor(red: 0.09, green: 0.50, blue: 0.28, alpha: 1), dot: UIColor(white: 0.96, alpha: 1)),
            deniedPNG: makePNG(bg: UIColor(red: 0.71, green: 0.12, blue: 0.12, alpha: 1), dot: .white)
        )
        defer { server.stop() }
        XCTAssertGreaterThan(server.port, 0)

        let allowedUrl = "http://127.0.0.1:\(server.port)/allowed.png"
        let deniedUrl = "http://127.0.0.1:\(server.port)/denied.png"
        let data = try makeBundleData(allowedUrl: allowedUrl, deniedUrl: deniedUrl)

        let loader = KingfisherWidgetImageLoader(allowsURL: { url in
            !url.path.hasSuffix("/denied.png")
        })
        let handler = RecordingActionHandler()
        let state = try StaticSurfaceDecoder.decodeState(data)
        let surface = try StaticSurfaceDecoder.prepare(state, preserveInteractions: true)
        let session = WidgetActionSession()
        let context = StaticRenderContext(
            extensions: [:],
            images: [:],
            rendererHints: surface.rendererHints,
            surfaceId: "host_policy_demo",
            interactive: true,
            actionSession: session,
            actionRoot: surface.root,
            actionHandler: handler,
            imageLoader: loader
        )

        // Verify link routing directly: javascript:void(0) is inert, tel: reaches Host handler.
        let linksNode = try XCTUnwrap(surface.root.children.first(where: { $0.id == "links" }))
        XCTAssertFalse(context.activateLink(linksNode, actionKey: "content/2"))
        XCTAssertTrue(handler.openedUrls.isEmpty)
        XCTAssertTrue(context.activateLink(linksNode, actionKey: "content/0"))
        for _ in 0..<30 {
            if !handler.openedUrls.isEmpty { break }
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertEqual(handler.openedUrls, ["tel:+12025550123"])

        let rootView = VStack(alignment: .leading, spacing: 10) {
            context.render(surface.root)
            Text("Host handled openUrl: tel:+12025550123")
                .font(.caption)
                .foregroundStyle(.secondary)
                .padding(.horizontal, 16)
        }
        .padding(.vertical, 12)
        .frame(width: 390, alignment: .topLeading)
        .background(Color.white)

        let previousKey = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first?.windows.first(where: \.isKeyWindow)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        let host = UIHostingController(rootView: ScrollView { rootView })
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer { window.isHidden = true; previousKey?.makeKey() }
        host.view.layoutIfNeeded()

        for _ in 0..<100 {
            if server.requestedPaths.contains("/allowed.png") { break }
            try await Task.sleep(for: .milliseconds(50))
        }
        // Allow Kingfisher decode + SwiftUI redraw to finish.
        try await Task.sleep(for: .milliseconds(500))

        XCTAssertTrue(server.requestedPaths.contains("/allowed.png"), "Expected /allowed.png to be requested over HTTP")
        XCTAssertFalse(server.requestedPaths.contains("/denied.png"), "Host-rejected /denied.png must never be fetched")

        if let outPath = ProcessInfo.processInfo.environment["LP_HOST_POLICY_SCREENSHOT"] {
            let screenshot = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
                window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
            }
            if let png = screenshot.pngData() {
                try png.write(to: URL(fileURLWithPath: outPath))
            }
        }
    }
}
#endif
