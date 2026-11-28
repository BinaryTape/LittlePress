#if os(iOS)
import Foundation
import LittlePressSurfaceSpec
import UIKit
import WebKit

/// Prepares a program container before a program arrives, so the first frame does not wait for
/// WebKit start-up or the fixed bootstrap page.
///
/// `prepare` verifies the installed runtime in the background, then, when the main run loop is
/// not tracking a gesture, keeps one spare `WKWebView` that has loaded only the verified fixed
/// bootstrap page. The next `AegisController` for the same runtime adopts it instead of creating a
/// WebView. Once that controller is ready, fails or falls back, another spare is prepared; building
/// it earlier would slow that start down. A spare holds no program, state or Host data. It costs
/// one extra WebView and its WebContent process.
///
/// Call `prepare` when programs are likely, for example when a conversation opens, and `release`
/// when leaving it. On a memory warning the spare is dropped and prepared again after the next
/// program start. Without `prepare`, every controller creates its own WebView.
@available(iOS 18.0, *) @MainActor
public enum AegisPrewarm {
    private final class Target: Sendable {
        let reference: AegisRuntimeReference
        let reader: VerifiedAegisAssets.Reader
        init(reference: AegisRuntimeReference, reader: @escaping VerifiedAegisAssets.Reader) {
            self.reference = reference
            self.reader = reader
        }
    }

    private static var target: Target?
    private static var spare: AegisProgramPage?
    private static var scheduled = false
    private static var memoryObserver: NSObjectProtocol?

    public static func prepare(runtime: AegisRuntimeReference, readRuntime: @escaping VerifiedAegisAssets.Reader) {
        if target?.reference.manifestSha256 != runtime.manifestSha256 { dropSpare() }
        target = Target(reference: runtime, reader: readRuntime)
        if memoryObserver == nil {
            memoryObserver = NotificationCenter.default.addObserver(
                forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: .main
            ) { _ in MainActor.assumeIsolated { dropSpare() } }
        }
        replenish()
    }

    public static func release() {
        target = nil
        dropSpare()
        if let memoryObserver { NotificationCenter.default.removeObserver(memoryObserver) }
        memoryObserver = nil
    }

    /// A loaded spare for exactly this runtime, or nil. The caller owns the returned page.
    static func take(manifestSha256: String) -> AegisProgramPage? {
        guard let page = spare, page.manifestSha256 == manifestSha256, page.usable else { return nil }
        spare = nil
        return page
    }

    /// The adopting controller finished starting: ready, failed, fell back or went away.
    static func adoptionSettled() { replenish() }

    /// The spare failed before adoption. It is not rebuilt at once, so a WebContent process that
    /// keeps failing is not restarted in a loop; the next settled start or `prepare` tries again.
    static func lost(_ page: AegisProgramPage) {
        guard spare === page else { return }
        spare = nil
        page.destroy()
    }

    private static func dropSpare() {
        spare?.destroy()
        spare = nil
    }

    private static func replenish() {
        guard let wanted = target, spare == nil, !scheduled else { return }
        scheduled = true
        Task { @MainActor in
            let assets = try? await VerifiedAegisAssets.load(reference: wanted.reference, reader: wanted.reader)
            guard let assets, target === wanted else { scheduled = false; return }
            // Default mode only: not while the user is scrolling.
            RunLoop.main.perform(inModes: [.default]) {
                MainActor.assumeIsolated {
                    scheduled = false
                    guard target === wanted, spare == nil else { return }
                    spare = AegisProgramPage(assets: assets, manifestSha256: wanted.reference.manifestSha256)
                }
            }
        }
    }
}

@available(iOS 18.0, *) @MainActor
protocol AegisProgramPageOwner: AnyObject {
    func pageMessage(_ message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void)
    func pageFailed()
}

/// One `WKWebView` serving only the verified fixed bootstrap page from a fresh, single-use scheme
/// and nonce, with a non-persistent data store. Until a controller adopts it, it keeps at most the
/// bootstrap's ready message; anything else, a navigation away or a WebContent crash makes it
/// unusable.
@available(iOS 18.0, *) @MainActor
final class AegisProgramPage: NSObject {
    let manifestSha256: String
    let nonce = UUID().uuidString.lowercased()
    let scheme = "lp-program-\(UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased())"
    let webView: AegisPageWebView
    private var canvasGestures: AegisCanvasGestures?
    private weak var owner: AegisProgramPageOwner?
    private var adopted = false
    private var early: (message: WKScriptMessage, reply: (Any?, String?) -> Void)?
    private var broken = false
    private var destroyed = false

    var usable: Bool { !broken && !destroyed && !adopted }

    init?(assets: VerifiedAegisAssets, manifestSha256: String) {
        self.manifestSha256 = manifestSha256
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.setURLSchemeHandler(VerifiedSchemeHandler(scheme: scheme, nonce: nonce, assets: assets), forURLScheme: scheme)
        webView = AegisPageWebView(frame: .zero, configuration: config)
        super.init()
        guard let url = URL(string: "\(scheme)://runtime/bootstrap.html#nonce=\(nonce)&transport=ios") else { return nil }
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "littlepressProgram")
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "littlepressCanvasRegions")
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isOpaque = false
        webView.scrollView.isScrollEnabled = true
        webView.load(URLRequest(url: url))
    }

    /// Hands the page to a controller and replays the bootstrap's ready message if it came already.
    func adopt(_ newOwner: AegisProgramPageOwner) {
        adopted = true
        owner = newOwner
        if broken { newOwner.pageFailed(); return }
        guard early != nil else { return }
        // A prepared page has no size until the Host lays it out, and the program measures its
        // viewport when it launches. Answer the ready message once the view is placed.
        webView.whenPlaced { [weak self, weak newOwner] in
            guard let self, let newOwner, !self.destroyed, self.owner === newOwner, let ready = self.early else { return }
            self.early = nil
            newOwner.pageMessage(ready.message, replyHandler: ready.reply)
        }
    }

    func destroy() {
        guard !destroyed else { return }
        destroyed = true
        owner = nil
        early?.reply(nil, "disposed")
        early = nil
        webView.stopLoading()
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "littlepressProgram", contentWorld: .page)
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "littlepressCanvasRegions", contentWorld: .page)
    }

    private func failed() {
        guard !destroyed, !broken else { return }
        broken = true
        early?.reply(nil, "unavailable")
        early = nil
        if adopted { owner?.pageFailed() } else { AegisPrewarm.lost(self) }
    }

    fileprivate func isBootstrap(_ url: URL?) -> Bool {
        guard let url else { return false }
        return url.scheme == scheme && url.host == "runtime" && url.path == "/bootstrap.html"
            && url.fragment == "nonce=\(nonce)&transport=ios"
    }
}

@available(iOS 18.0, *)
extension AegisProgramPage: WKScriptMessageHandlerWithReply {
    nonisolated func userContentController(_ userContentController: WKUserContentController,
                                           didReceive message: WKScriptMessage,
                                           replyHandler: @escaping (Any?, String?) -> Void) {
        MainActor.assumeIsolated {
            guard !destroyed, !broken, message.webView === webView, message.frameInfo.isMainFrame,
                  message.frameInfo.securityOrigin.protocol == scheme,
                  message.frameInfo.securityOrigin.host == "runtime" else {
                replyHandler(nil, "invalid_origin"); return
            }
            if message.name == "littlepressCanvasRegions" {
                guard let text = message.body as? String else { replyHandler(nil, "invalid_message"); return }
                if canvasGestures == nil {
                    let recognizer = AegisCanvasGestures()
                    webView.addGestureRecognizer(recognizer)
                    canvasGestures = recognizer
                }
                canvasGestures?.update(from: text)
                replyHandler(nil, nil)
                return
            }
            if adopted && early == nil {
                if let owner { owner.pageMessage(message, replyHandler: replyHandler) }
                else { replyHandler(nil, "disposed") }
            } else if early == nil {
                // Before adoption only the bootstrap's single ready message is expected.
                early = (message, replyHandler)
            } else {
                replyHandler(nil, "invalid_message")
                failed()
            }
        }
    }
}

@available(iOS 18.0, *)
extension AegisProgramPage: WKNavigationDelegate, WKUIDelegate {
    nonisolated func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                             decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        MainActor.assumeIsolated {
            guard !destroyed, navigationAction.targetFrame?.isMainFrame == true,
                  isBootstrap(navigationAction.request.url) else {
                decisionHandler(.cancel); return
            }
            decisionHandler(.allow)
        }
    }

    nonisolated func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                             decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        decisionHandler(.allow)
    }

    nonisolated func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        MainActor.assumeIsolated { failed() }
    }

    nonisolated func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        MainActor.assumeIsolated {
            guard !destroyed, !broken, isBootstrap(webView.url) else { return }
            webView.evaluateJavaScript(AegisCanvasGestures.observe, completionHandler: nil)
        }
    }

    nonisolated func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        MainActor.assumeIsolated { failed() }
    }

    nonisolated func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        MainActor.assumeIsolated { failed() }
    }

    nonisolated func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                             initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                             decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(.deny)
    }
}

/// Runs one callback once the view is in a window and has a non-empty size.
@available(iOS 18.0, *)
final class AegisPageWebView: WKWebView {
    private var placed: (() -> Void)?

    func whenPlaced(_ action: @escaping () -> Void) {
        placed = action
        firePlacedIfReady()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        firePlacedIfReady()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        firePlacedIfReady()
    }

    private func firePlacedIfReady() {
        guard window != nil, !bounds.isEmpty, let action = placed else { return }
        placed = nil
        // After the current layout pass, so the page sees the final viewport.
        DispatchQueue.main.async(execute: action)
    }
}

final class VerifiedSchemeHandler: NSObject, WKURLSchemeHandler {
    private let scheme: String
    private let nonce: String
    private let assets: VerifiedAegisAssets

    init(scheme: String, nonce: String, assets: VerifiedAegisAssets) {
        self.scheme = scheme
        self.nonce = nonce
        self.assets = assets
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url, url.scheme == scheme, url.host == "runtime",
              url.query == nil, url.user == nil, url.password == nil else {
            urlSchemeTask.didFailWithError(AegisRuntimeLoadError.invalidAsset); return
        }
        // Only the page itself carries the nonce fragment; every other file is asked for without one.
        let expectedFragment = url.path == "/bootstrap.html" ? "nonce=\(nonce)&transport=ios" : nil
        guard url.fragment == expectedFragment, let served = assets.served(path: url.path) else {
            urlSchemeTask.didFailWithError(AegisRuntimeLoadError.invalidAsset); return
        }
        // The fixed headers win: a served file adds headers but never replaces these.
        let headers = served.headers.merging(["Content-Type": "\(served.media); charset=utf-8",
                                              "Cache-Control": "no-store"]) { _, fixed in fixed }
        let bytes = served.bytes
        guard let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                             headerFields: headers) else {
            urlSchemeTask.didFailWithError(AegisRuntimeLoadError.invalidAsset); return
        }
        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(bytes)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}
}
#endif
