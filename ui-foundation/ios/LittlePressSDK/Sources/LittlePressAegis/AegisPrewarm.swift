struct AegisSparePool<T> {
    private var items: [T] = []
    private let destroy: (T) -> Void

    init(destroy: @escaping (T) -> Void) {
        self.destroy = destroy
    }

    var limit: Int = 2 {
        didSet {
            precondition(limit >= 0, "poolSize must be 0 or more")
            while items.count > limit { destroy(items.removeFirst()) }
        }
    }

    var count: Int { items.count }

    func contains(where predicate: (T) -> Bool) -> Bool {
        items.contains(where: predicate)
    }

    mutating func take(where predicate: (T) -> Bool) -> T? {
        guard let index = items.firstIndex(where: predicate) else { return nil }
        return items.remove(at: index)
    }

    @discardableResult
    mutating func addPrepared(_ item: T) -> Bool {
        guard limit > 0 else {
            destroy(item)
            return false
        }
        while !items.isEmpty && items.count >= limit { destroy(items.removeFirst()) }
        items.append(item)
        return true
    }

    @discardableResult
    mutating func recycle(_ item: T, reset: (T) -> Bool) -> Bool {
        guard limit > 0, items.count < limit, reset(item) else {
            destroy(item)
            return false
        }
        items.append(item)
        return true
    }

    @discardableResult
    mutating func removeFirst(where predicate: (T) -> Bool) -> Bool {
        guard let index = items.firstIndex(where: predicate) else { return false }
        let removed = items.remove(at: index)
        destroy(removed)
        return true
    }

    mutating func clear() {
        for item in items { destroy(item) }
        items.removeAll()
    }
}

#if os(iOS)
import Foundation
import LittlePressContracts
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
    // Loaded pages that hold no program: a prepared spare, and pages handed back by released or
    // disposed programs after `AegisProgramPage.recycle` gave them a new origin. Oldest first.
    private static var spares = AegisSparePool<AegisProgramPage> { $0.destroy() }

    /// How many program-free pages are kept for reuse, like a RecyclerView pool: a program that
    /// starts again takes one instead of creating a WebView and loading the bootstrap. 0 or more.
    public static var poolSize: Int {
        get { spares.limit }
        set {
            spares.limit = newValue
            if newValue > 0 { replenish() }
        }
    }
    private static var scheduled = false
    private static var memoryObserver: NSObjectProtocol?

    public static func prepare(runtime: AegisRuntimeReference, readRuntime: @escaping VerifiedAegisAssets.Reader) {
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
        spares.take { $0.manifestSha256 == manifestSha256 && $0.usable }
    }

    /// A program let go of `page` (released off the screen, or disposed). Keep it for the next
    /// program when there is room and it can take a new origin; otherwise destroy it.
    static func recycle(_ page: AegisProgramPage) {
        spares.recycle(page) { $0.recycle() }
    }

    /// The adopting controller finished starting: ready, failed, fell back or went away.
    static func adoptionSettled() { replenish() }

    /// The spare failed before adoption. It is not rebuilt at once, so a WebContent process that
    /// keeps failing is not restarted in a loop; the next settled start or `prepare` tries again.
    static func lost(_ page: AegisProgramPage) {
        spares.removeFirst { $0 === page }
    }

    private static func dropSpare() {
        spares.clear()
    }

    private static func replenish() {
        guard let wanted = target, poolSize > 0, !scheduled,
              !spares.contains(where: { $0.manifestSha256 == wanted.reference.manifestSha256 }) else { return }
        scheduled = true
        Task { @MainActor in
            let assets = try? await VerifiedAegisAssets.load(reference: wanted.reference, reader: wanted.reader)
            guard let assets, target === wanted, poolSize > 0 else { scheduled = false; return }
            // Default mode only: not while the user is scrolling.
            RunLoop.main.perform(inModes: [.default]) {
                MainActor.assumeIsolated {
                    scheduled = false
                    guard target === wanted, poolSize > 0,
                          !spares.contains(where: { $0.manifestSha256 == wanted.reference.manifestSha256 }),
                          let page = AegisProgramPage(assets: assets, manifestSha256: wanted.reference.manifestSha256) else { return }
                    spares.addPrepared(page)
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
    // The scheme is fixed for the WebView's life (WebKit takes scheme handlers only at creation);
    // every program gets a new host under it, and so a new origin, and a new nonce (see `recycle`).
    let scheme = "lp-program-\(UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased())"
    private(set) var nonce = ""
    private(set) var host = ""
    private let handler: VerifiedSchemeHandler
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
        handler = VerifiedSchemeHandler(scheme: scheme, assets: assets)
        config.setURLSchemeHandler(handler, forURLScheme: scheme)
        webView = AegisPageWebView(frame: .zero, configuration: config)
        super.init()
        renew()
        guard let url = bootstrapURL else { return nil }
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "littlepressProgram")
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "littlepressCanvasRegions")
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isOpaque = false
        webView.scrollView.isScrollEnabled = true
        webView.load(URLRequest(url: url))
    }

    private var bootstrapURL: URL? { URL(string: "\(scheme)://\(host)/bootstrap.html#nonce=\(nonce)&transport=ios") }

    private func renew() {
        nonce = UUID().uuidString.lowercased()
        host = "p-\(nonce)"
        handler.expect(host: host, nonce: nonce)
    }

    /// Ready the page for another program, like a reused RecyclerView holder: a new host under the
    /// page's scheme (so a new origin) and a new nonce, the view's state reset, and a fresh load of
    /// the verified bootstrap. The navigation discards the previous document, its program and its
    /// WebGL contexts; messages it still sends are refused by origin. False when it cannot be reused.
    func recycle() -> Bool {
        guard !destroyed, !broken else { return false }
        owner = nil
        adopted = false
        early?.reply(nil, "disposed")
        early = nil
        webView.removeFromSuperview()
        if let canvasGestures { webView.removeGestureRecognizer(canvasGestures) }
        canvasGestures = nil
        webView.scrollView.isScrollEnabled = true
        webView.scrollView.contentOffset = .zero
        // The text size of the last program (`Coordinator.update`), which would run in the next page too.
        webView.configuration.userContentController.removeAllUserScripts()
        renew()
        guard let url = bootstrapURL else { broken = true; return false }
        webView.load(URLRequest(url: url))
        return true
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
        return url.scheme == scheme && url.host == host && url.path == "/bootstrap.html"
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
                  message.frameInfo.securityOrigin.host == host else {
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
    // The page's current host and nonce; a recycled page moves both (main thread only).
    private var host = ""
    private var nonce = ""
    private let assets: VerifiedAegisAssets

    init(scheme: String, assets: VerifiedAegisAssets) {
        self.scheme = scheme
        self.assets = assets
    }

    func expect(host: String, nonce: String) {
        self.host = host
        self.nonce = nonce
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url, url.scheme == scheme, !host.isEmpty, url.host == host,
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
