#if os(iOS)
import Combine
import Foundation
import LittlePressContracts
import SwiftUI
import UIKit
import WebKit

public struct AegisSnapshot {
    public let revision: Int
    public let inputs: [String: Any]

    public init(revision: Int, inputs: [String: Any]) {
        self.revision = revision
        self.inputs = inputs
    }
}

public enum AegisOutputDecision {
    case committed(AegisSnapshot)
    case rejected(String)
}

@MainActor
public final class AegisOutputContext {
    private let deadlineNanoseconds: UInt64
    private let now: () -> UInt64
    private var revoked = false
    public var isCancelled: Bool { revoked || now() >= deadlineNanoseconds }
    init(now: @escaping () -> UInt64 = { DispatchTime.now().uptimeNanoseconds }) {
        self.now = now
        deadlineNanoseconds = now() + 29_000_000_000
    }
    func cancel() { revoked = true }
}

public enum AegisActionOutcome {
    case succeeded(Any)
    case cancelled
    case rejected(String)
    case failed(String)
    case unknown(String)

    fileprivate var wireValue: [String: Any] {
        switch self {
        case .succeeded(let value): return ["status": "succeeded", "value": value]
        case .cancelled: return ["status": "cancelled"]
        case .rejected(let code): return ["status": "rejected", "code": code]
        case .failed(let code): return ["status": "failed", "code": code]
        case .unknown(let code): return ["status": "unknown", "code": code]
        }
    }
}

public struct AegisActionRegistration {
    public enum RegistrationError: Error, Equatable {
        case invalidTimeoutMs
        /// A `.confirm` action must describe what the user confirms.
        case missingDescribe
    }

    public let consequence: AegisConsequence
    /// One budget for decoding, both authorizations, describing and handling; 1–60000 ms. It is
    /// paused while the confirmation waits for the user.
    public let timeoutMs: Int
    /// Called once per invocation. It may read Host data (a trusted quote, a recipient and their
    /// versions) into the decoded value, but must never write anything. Return a struct.
    public let decode: @MainActor (Any) -> Any?
    /// Called before the confirmation, and again after the user confirms.
    public let authorize: @MainActor (Any) -> Bool
    /// Required for `.confirm`. Builds the confirmation from the decoded value only.
    public let describe: (@MainActor (Any) -> AegisConfirmation)?
    /// Executes with the same decoded value that was shown; return `confirmation_stale` if its versions changed.
    public let handle: @MainActor (Any) async -> AegisActionOutcome

    public init(consequence: AegisConsequence, timeoutMs: Int = 10_000,
                decode: @escaping @MainActor (Any) -> Any?,
                authorize: @escaping @MainActor (Any) -> Bool,
                describe: (@MainActor (Any) -> AegisConfirmation)? = nil,
                handle: @escaping @MainActor (Any) async -> AegisActionOutcome) throws {
        guard AegisActionDeadline.validTimeoutMs.contains(timeoutMs) else {
            throw RegistrationError.invalidTimeoutMs
        }
        guard consequence == .none || describe != nil else { throw RegistrationError.missingDescribe }
        self.consequence = consequence
        self.timeoutMs = timeoutMs
        self.decode = decode
        self.authorize = authorize
        self.describe = describe
        self.handle = handle
    }
}

public struct AegisConfiguration {
    /// Reads one answer-authorized raster image by opaque key (never a URL or path).
    public typealias ImageReader = AegisImageReader

    public let artifactBytes: Data
    public let policy: AegisHostPolicy
    public let readSource: AegisAdmission.SourceReader
    public let readRuntime: VerifiedAegisAssets.Reader
    public let initialState: AegisSnapshot
    public let actions: [String: AegisActionRegistration]
    public let setOutput: @MainActor (String, Any, Int, AegisOutputContext) async -> AegisOutputDecision
    public let allowedOpenURLOrigins: Set<String>
    /// Called only after the user confirms the link in the SDK's panel. Open it and return whether
    /// the platform accepted, e.g. `await UIApplication.shared.open(url)`.
    public let openURL: @MainActor (URL) async -> Bool
    /// Optional. When set, the SDK draws nothing for `.confirm` actions and asks this instead:
    /// return `true` only after a real tap on the Host's own Confirm, `false` for Cancel. The SDK
    /// cancels the task when the request ends (expiry, pause, backgrounding, retry, teardown);
    /// dismiss the Host's confirmation then. A thrown error is `confirmation_failed`. Links keep
    /// the SDK's panel.
    public let confirmAction: (@MainActor (AegisConfirmationRequest) async throws -> Bool)?
    /// `aegis-quickjs-ui` only. A small notice the program sent with `lp.report(name, data)`: the
    /// name and JSON data (at most `AegisUiRuntimeLimits.reportBytes` bytes). It asks for nothing.
    public let onReport: (@MainActor (String, Any) -> Void)?
    /// `aegis-quickjs-ui` only. An on-demand module (asset key) could not be given to the page, and
    /// why, as the Web and Android hosts name it: `module_unavailable`, `asset_read_failed`,
    /// `asset_timeout`, `asset_too_large`, `asset_length_mismatch`, `asset_hash_mismatch` or
    /// `asset_encoding`.
    public let onModuleFailure: (@MainActor (String, String) -> Void)?
    /// The same strings Android's `onStatus` reports: `loading`, `ready`, `suspended`, `released`,
    /// `fallback`, `failed` or `failed:<code>`, and `disposed`.
    public let onStatus: (@MainActor (String) -> Void)?
    /// `aegis-quickjs-ui` only. When `true` (default), the surface follows the height the program
    /// reports, up to `maxContentHeight`. Set to `false` to keep the height the Host's layout gives.
    public let autoHeight: Bool
    /// `aegis-quickjs-ui` only. The tallest the surface grows to follow its content, in points
    /// (at least 1). The same default as Android's `maxContentHeightDp`.
    public let maxContentHeight: CGFloat
    /// The default for `maxContentHeight`: the same number as Android's 4000 dp.
    public static let defaultMaxContentHeight: CGFloat = 4000
    /// `aegis-quickjs-ui` only. The Host's look for the program area at launch; change it later with
    /// `AegisController.updateAppearance`. Nil: the runtime's built-in light or dark look.
    public let appearance: AegisAppearance?
    /// `aegis-quickjs-ui` 2.1.0+ only. Answer-scoped Host image authorization pairing an explicit
    /// `scope` identity, optional `allowedKeys`, and `read` callback. Nil disables Host image reads.
    /// Changing `imageAccess` (its scope, allowlist, or nil/non-nil state) invalidates a cached
    /// controller in `AegisViewStore`.
    public let imageAccess: AegisImageAccess?
    /// `aegis-quickjs-ui` 2.1.0+ only. Answer-scoped Host image save capability for user-initiated
    /// `<CanvasExport>` PNG exports. Nil hides export buttons. Changing `imageSaveAccess` (its scope
    /// or nil/non-nil state) invalidates a cached controller in `AegisViewStore`.
    public let imageSaveAccess: AegisImageSaveAccess?
    /// `aegis-quickjs-ui` 2.3.0+ only, off by default. Lets a program's `<ThreeScene>` run its `draw`
    /// function, which draws with three.js. Unlike the rest of a program, which QuickJS interprets,
    /// that function is a browser script: it runs in a Worker of the program's own web view page, with
    /// no network, page or Host access, and is ended when it stops answering. Its memory cannot be
    /// limited. Without it the scene shows a short note and the rest of the program works. Changing it
    /// invalidates a cached controller in `AegisViewStore`.
    public let sceneScripts: Bool

    public init(artifactBytes: Data, policy: AegisHostPolicy,
                readSource: @escaping AegisAdmission.SourceReader,
                readRuntime: @escaping VerifiedAegisAssets.Reader,
                initialState: AegisSnapshot,
                actions: [String: AegisActionRegistration],
                setOutput: @escaping @MainActor (String, Any, Int, AegisOutputContext) async -> AegisOutputDecision,
                allowedOpenURLOrigins: Set<String> = [],
                openURL: @escaping @MainActor (URL) async -> Bool,
                confirmAction: (@MainActor (AegisConfirmationRequest) async throws -> Bool)? = nil,
                onReport: (@MainActor (String, Any) -> Void)? = nil,
                onModuleFailure: (@MainActor (String, String) -> Void)? = nil,
                onStatus: (@MainActor (String) -> Void)? = nil,
                autoHeight: Bool = true,
                maxContentHeight: CGFloat = AegisConfiguration.defaultMaxContentHeight,
                appearance: AegisAppearance? = nil,
                imageAccess: AegisImageAccess? = nil,
                imageSaveAccess: AegisImageSaveAccess? = nil,
                sceneScripts: Bool = false) {
        self.artifactBytes = artifactBytes
        self.policy = policy
        self.readSource = readSource
        self.readRuntime = readRuntime
        self.initialState = initialState
        self.actions = actions
        self.setOutput = setOutput
        self.allowedOpenURLOrigins = allowedOpenURLOrigins
        self.openURL = openURL
        self.confirmAction = confirmAction
        self.onReport = onReport
        self.onModuleFailure = onModuleFailure
        self.onStatus = onStatus
        self.autoHeight = autoHeight
        self.maxContentHeight = maxContentHeight
        self.appearance = appearance
        self.imageAccess = imageAccess
        self.imageSaveAccess = imageSaveAccess
        self.sceneScripts = sceneScripts
    }
}

public enum AegisPhase: Equatable {
    case loading
    case ready
    case fallback(String)
    case failed(String)
}

/// One mounted program owns its WebKit process, host state and action dedupe table.
@MainActor @available(iOS 18.0, *)
public final class AegisController: NSObject, ObservableObject {
    @Published public private(set) var phase: AegisPhase = .loading {
        didSet {
            if phase != .loading { settleAdoption() }
            switch phase {
            case .ready:
                snapshotGeneration &+= 1
                snapshotTask?.cancel()
                snapshotTask = nil
                snapshotImage = nil
                releasedHeight = nil
                placeholderHeight = nil
            case .fallback, .failed:
                snapshotGeneration &+= 1
                snapshotTask?.cancel()
                snapshotTask = nil
                snapshotImage = nil
                placeholderHeight = nil
            case .loading:
                break
            }
            if phase != oldValue || failureCode != reportedFailureCode { notifyStatus() }
        }
    }
    /// Why the program failed, as the Web and Android hosts name it (`first_frame_timeout`,
    /// `request_conflict`, a code the page reported...). Nil unless `phase` is `.failed`, and
    /// nil when no code applies.
    @Published public private(set) var failureCode: String?
    /// `aegis-quickjs-ui` only: the content height the page last reported, in points, already
    /// limited to `AegisConfiguration.maxContentHeight`. Nil until the first report or when
    /// `AegisConfiguration.autoHeight` is `false`.
    @Published public private(set) var contentHeight: CGFloat?
    /// Height reserved while a released program restarts, so a list does not jump.
    @Published private(set) var placeholderHeight: CGFloat?
    /// Last-frame snapshot captured before an offscreen release, shown while restarting.
    @Published private(set) var snapshotImage: UIImage?
    /// The surface's minimum height before the page reports a content height, or when auto-sizing
    /// is disabled or unsupported by the runtime.
    public static let minimumContentHeight: CGFloat = 220
    /// `aegis-quickjs-ui` only: the Host's look in use, from `AegisConfiguration.appearance` or
    /// the last `updateAppearance`.
    @Published public private(set) var appearance: AegisAppearance?
    private var reportedFailureCode: String?
    private var reportedStatus: String?
    /// A content height that arrived while a confirmation covered the program; applied when it closes.
    private var deferredContentHeight: CGFloat?
    /// Latest `content_size` received before `first_frame`; retained so pre-paint heights do not flash
    /// and a sole early height report is never lost.
    private var pendingFirstFrameHeight: CGFloat?
    /// Unclamped content height last reported by `aegis-quickjs-ui`, used to decide internal scrolling.
    private var lastReportedRawHeight: CGFloat?
    private var releasedHeight: CGFloat?
    private var lastRenderedHeight: CGFloat?
    private var releasedOffscreen = false
    private var releaseWaitTask: Task<Void, Never>?
    private var snapshotTask: Task<Void, Never>?
    private var snapshotGeneration = 0
    private var mountTokens = Set<UUID>()
    var onReleasedOffscreen: (() -> Void)?
    var onLeftUnkept: (() -> Void)?
    var onAttached: (() -> Void)?
    private var moduleTasks: [Task<Void, Never>] = []
    private var requestedImageKeys = Set<String>()
    private var deliveredImageBytes = 0
    private var savingImage = false
    private var saveGeneration: UInt64 = 0
    private var lastSavedImageNs: UInt64 = 0
    @Published private(set) var webView: WKWebView?
    /// The one pending confirmation, for an action or a link.
    @Published private(set) var confirmationPrompt: AegisConfirmationPrompt?
    /// What `AegisSurface` draws over the program area, outside the WKWebView: nothing when the
    /// Host draws its own action confirmations.
    var drawnPrompt: AegisConfirmationPrompt? {
        confirmationPrompt?.drawnByHost == false ? confirmationPrompt : nil
    }

    private let configuration: AegisConfiguration
    private let clock: AegisClock
    private let instanceID = UUID().uuidString.lowercased()
    private let sessionID = UUID().uuidString.lowercased()
    private var nonce = ""
    private var scheme = ""
    // The page's host for this program: a recycled page serves each program from a new host.
    private var pageHost = ""
    private var launched = false
    private var runnerReady = false
    private var pendingFirstFrameRevision: Int?
    private var epoch = 0
    private var sequence = 0
    private var active = false
    private var activity = AegisActivityState()
    private var disposed = false
    private var started = false
    private var admissionTask: Task<Void, Never>?
    private var frameTimer: Task<Void, Never>?
    private var artifact: AegisArtifact?
    private var sourceText: String?
    private var assets: VerifiedAegisAssets?
    private var page: AegisProgramPage?
    /// This start took a prepared page; tell `AegisPrewarm` once it settles.
    private var adoptedSpare = false
    private var snapshot: AegisSnapshot
    private var requestHistory = AegisRequestHistory()
    private var invocations: [String: Invocation] = [:]
    private var pendingActions = 0
    private var actionTasks: [String: Task<Void, Never>] = [:]
    private var actionTimers: [String: Task<Void, Never>] = [:]
    private var startedActions = Set<String>()
    private var invocationWaiters: [String: [(String, Int)]] = [:]
    private var confirmationTimer: Task<Void, Never>?
    private var hostConfirmation: Task<Void, Never>?
    /// Consecutive cancellations or expiries of action confirmations in this execution attempt.
    private var confirmationRefusals = 0
#if DEBUG
    // Exercise the controller's RPC and lifecycle boundary without loading a WebView.
    var resultObserverForTesting: ((String, [String: Any]) -> Void)?
    func prepareInvocationsForTesting(artifact: AegisArtifact, active: Bool = true) {
        self.artifact = artifact
        started = true
        activity.sceneActive = active
        self.active = active
    }
    /// The owning scene going to the background or returning, as its notifications report it.
    func setSceneActiveForTesting(_ sceneActive: Bool) {
        activity.sceneActive = sceneActive
        applyActivity()
    }
    func receiveForTesting(_ body: [String: Any]) { receive(body) }
    /// Validates a raw envelope against the active runtime's contract before routing it to
    /// `receive`, matching `pageMessage` without requiring a `WKScriptMessage`.
    func receivePageEnvelopeForTesting(_ raw: Any) {
        guard let envelope = validatePageEnvelope(raw, ui: uiRuntime) else { return }
        receive(envelope)
    }
    var actionWorkCountForTesting: Int { actionTasks.count + actionTimers.count }
    func invocationResultForTesting(_ id: String) -> [String: Any]? {
        guard case .finished(_, let result) = invocations[id] else { return nil }
        return result
    }
#endif
    private var outputTasks: [String: Task<Void, Never>] = [:]
    private var outputTimers: [String: Task<Void, Never>] = [:]
    private var outputContexts: [String: AegisOutputContext] = [:]
    private var outputQueue = AegisOutputQueue()
    private var pendingOutputs: [String: (name: String, value: Any, revision: Int, artifact: AegisArtifact)] = [:]
    private var effectTasks: [String: Task<Void, Never>] = [:]
    private var effectTimers: [String: Task<Void, Never>] = [:]
    private var pendingEffects = Set<String>()
    private weak var sceneActivityView: AegisSceneActivityView?

    private enum Invocation {
        case running(String)
        case finished(String, [String: Any])
    }

    public convenience init(configuration: AegisConfiguration) {
        self.init(configuration: configuration, clock: .system, startHeight: nil)
    }

    init(configuration: AegisConfiguration, clock: AegisClock, startHeight: CGFloat? = nil) {
        self.configuration = configuration
        self.clock = clock
        self.snapshot = configuration.initialState
        self.appearance = configuration.appearance
        if let startHeight, startHeight > 0 {
            self.releasedHeight = startHeight
            self.placeholderHeight = startHeight
        }
        super.init()
    }

    var isDisposed: Bool { disposed }
    var isOnScreen: Bool { !mountTokens.isEmpty }
    var currentRevision: Int { snapshot.revision }
    private var isBusy: Bool { pendingActions > 0 || !outputContexts.isEmpty }
    /// The runtime the artifact names before it is verified; nil when it names none.
    private lazy var preloadedRuntimeID: String? = {
        guard let json = try? JSONSerialization.jsonObject(with: configuration.artifactBytes) as? [String: Any],
              let runtime = json["runtime"] as? [String: Any] else { return nil }
        return runtime["id"] as? String
    }()
    private var artifactRuntimeID: String? { artifact?.runtime.id ?? preloadedRuntimeID }
    private var isUiArtifact: Bool { artifactRuntimeID == AegisUiRuntimeDecoder.runtimeId }
    /// Whether `AegisOffscreen` keeps and releases programs of `runtimeID`: both Aegis runtimes.
    static func isOffscreenRuntime(_ runtimeID: String?) -> Bool {
        runtimeID == AegisUiRuntimeDecoder.runtimeId || runtimeID == "aegis-quickjs-2d"
    }
    /// A program of either runtime that runs or is still starting. A failed one or a fallback
    /// holds no `WKWebView` and is not counted.
    private var isReleasable: Bool {
        !disposed && !releasedOffscreen && Self.isOffscreenRuntime(artifactRuntimeID) && (webView != nil || admissionTask != nil)
    }

    public func start() {
        guard !started, !disposed else { return }
        started = true
        activity.sceneActive = sceneActivityView?.isSceneActive == true
        applyActivity()
        retry(preservingPlaceholder: releasedHeight != nil)
    }

    fileprivate func enterScreen(token: UUID) {
        guard !disposed else { return }
        mountTokens.insert(token)
        activity.onScreen = true
        releaseWaitTask?.cancel()
        releaseWaitTask = nil
        AegisOffscreen.returned(self)
        onAttached?()
        if !started {
            start()
            return
        }
        activity.sceneActive = sceneActivityView?.isSceneActive == true
        if releasedOffscreen {
            releasedOffscreen = false
            applyActivity()
            retry(preservingPlaceholder: true)
            return
        }
        if phase == .ready {
            snapshotGeneration &+= 1
            snapshotTask?.cancel()
            snapshotTask = nil
            snapshotImage = nil
            releasedHeight = nil
            placeholderHeight = nil
        }
        applyActivity()
    }

    fileprivate func leaveScreen(token: UUID) {
        mountTokens.remove(token)
        guard mountTokens.isEmpty, !disposed else { return }
        activity.onScreen = false
        let drawn = phase == .ready
        // A program that has not drawn its first frame yet keeps starting: AegisOffscreen
        // releases it at once (taking no slot), or it returns before that turn runs.
        if drawn || !isReleasable {
            applyActivity()
        }
        guard isReleasable else {
            if let onLeftUnkept {
                onLeftUnkept()
            } else if !isUiArtifact {
                // A 2D program that failed or fell back holds nothing worth keeping.
                unmount()
            }
            return
        }
        let height = placeHeight()
        if height > 0 { releasedHeight = height }
        if drawn { captureOffscreenSnapshot() }
        AegisOffscreen.left(self, drawn: drawn)
    }

    /// The height the program occupies in its list: current content height, rendered bounds height,
    /// or the last height remembered before release.
    func placeHeight() -> CGFloat {
        if let contentHeight, contentHeight > 0 { return contentHeight }
        if let viewHeight = webView?.bounds.height, viewHeight > 0 { return viewHeight }
        if let lastRenderedHeight, lastRenderedHeight > 0 { return lastRenderedHeight }
        return releasedHeight ?? 0
    }

    /// Releases this program while it is off the screen: destroys its `WKWebView` and marks it to
    /// restart when its surface returns. Waits for in-flight actions or output commits unless
    /// `forGood` is `true`.
    func releaseOffscreen(forGood: Bool) {
        guard !disposed, !isOnScreen, !releasedOffscreen else { return }
        guard isReleasable else {
            onLeftUnkept?()
            return
        }
        if !forGood && isBusy {
            waitToRelease()
            return
        }
        releaseWaitTask?.cancel()
        releaseWaitTask = nil
        if !forGood, let pending = snapshotTask {
            let generation = snapshotGeneration
            releaseWaitTask = Task { @MainActor [weak self] in
                await pending.value
                guard !Task.isCancelled, let self else { return }
                self.releaseWaitTask = nil
                guard !self.disposed, !self.isOnScreen, !self.releasedOffscreen,
                      self.snapshotGeneration == generation else { return }
                self.finishReleaseOffscreen(forGood: false)
            }
            return
        }
        finishReleaseOffscreen(forGood: forGood)
    }

    private func finishReleaseOffscreen(forGood: Bool) {
        guard !disposed, !isOnScreen, !releasedOffscreen else { return }
        guard isReleasable else {
            onLeftUnkept?()
            return
        }
        if !forGood && isBusy {
            waitToRelease()
            return
        }
        snapshotTask?.cancel()
        snapshotTask = nil
        let height = placeHeight()
        if height > 0 { releasedHeight = height }
        releasedOffscreen = true
        invalidateCurrent()
        if forGood {
            snapshotGeneration &+= 1
            snapshotImage = nil
            releasedHeight = nil
            placeholderHeight = nil
        } else {
            placeholderHeight = releasedHeight
        }
        failureCode = nil
        phase = .loading
        notifyStatus()
        onReleasedOffscreen?()
    }

    /// Stops an unkept program (one that failed or fell back) once it leaves
    /// the screen in an `AegisViewStore`, keeping the controller reusable for a later return.
    func stopOffscreen() {
        guard !disposed, !isOnScreen, !releasedOffscreen else { return }
        snapshotGeneration &+= 1
        snapshotTask?.cancel()
        snapshotTask = nil
        let height = placeHeight()
        if height > 0 { releasedHeight = height }
        releasedOffscreen = true
        snapshotImage = nil
        invalidateCurrent()
        placeholderHeight = releasedHeight
        failureCode = nil
        phase = .loading
        notifyStatus()
    }

    private func waitToRelease() {
        guard releaseWaitTask == nil else { return }
        let activeClock = clock
        releaseWaitTask = Task { [weak self] in
            await activeClock.sleep(500_000_000)
            guard !Task.isCancelled, let self else { return }
            self.releaseWaitTask = nil
            guard !self.disposed, !self.isOnScreen, !self.releasedOffscreen else { return }
            if self.isBusy {
                self.waitToRelease()
            } else {
                AegisOffscreen.left(self, drawn: self.phase == .ready)
            }
        }
    }

    private func captureOffscreenSnapshot() {
        guard let webView, webView.bounds.width > 0, webView.bounds.height > 0 else { return }
        snapshotTask?.cancel()
        snapshotGeneration &+= 1
        let generation = snapshotGeneration
        let width = webView.bounds.width
        let height = webView.bounds.height
        let scale = min(1.0, sqrt(2_000_000.0 / Double(width * height)))
        let config = WKSnapshotConfiguration()
        config.snapshotWidth = NSNumber(value: max(1.0, Double(width) * scale))
        config.afterScreenUpdates = false
        snapshotTask = Task { @MainActor [weak self, weak webView] in
            defer {
                if let self, self.snapshotGeneration == generation {
                    self.snapshotTask = nil
                }
            }
            guard let webView else { return }
            let image: UIImage? = await withCheckedContinuation { continuation in
                var resumed = false
                let resumeOnce: (UIImage?) -> Void = { img in
                    guard !resumed else { return }
                    resumed = true
                    continuation.resume(returning: img)
                }
                Task { @MainActor in
                    try? await Task.sleep(nanoseconds: 250_000_000)
                    resumeOnce(nil)
                }
                webView.takeSnapshot(with: config) { img, _ in
                    Task { @MainActor in
                        resumeOnce(img)
                    }
                }
            }
            guard !Task.isCancelled, let self, !self.disposed, !self.isOnScreen,
                  self.snapshotGeneration == generation,
                  let image, Self.snapshotHasContent(image) else { return }
            self.snapshotImage = image
        }
    }

    /// Whether a captured snapshot shows anything: 64 samples across an 8x8 grid are not all one colour.
    static func snapshotHasContent(_ image: UIImage) -> Bool {
        guard let cgImage = image.cgImage, cgImage.width > 0, cgImage.height > 0 else { return false }
        let w = min(cgImage.width, 64)
        let h = min(cgImage.height, 64)
        var bytes = [UInt8](repeating: 0, count: w * h * 4)
        guard let ctx = CGContext(
            data: &bytes, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return false }
        ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: w, height: h))
        let r0 = bytes[0], g0 = bytes[1], b0 = bytes[2], a0 = bytes[3]
        for row in 0..<8 {
            let y = h > 1 ? (h - 1) * row / 7 : 0
            for col in 0..<8 {
                let x = w > 1 ? (w - 1) * col / 7 : 0
                let idx = (y * w + x) * 4
                if bytes[idx] != r0 || bytes[idx + 1] != g0 || bytes[idx + 2] != b0 || bytes[idx + 3] != a0 {
                    return true
                }
            }
        }
        return false
    }

    fileprivate func recordRenderedHeight(_ height: CGFloat) {
        if height > 0 { lastRenderedHeight = height }
    }

    fileprivate func bindSceneActivityView(_ view: AegisSceneActivityView) {
        sceneActivityView = view
        sceneActivityChanged(from: view)
    }

    fileprivate func sceneActivityChanged(from view: AegisSceneActivityView) {
        guard sceneActivityView === view, started, !disposed else { return }
        activity.sceneActive = view.isSceneActive
        applyActivity()
    }

    fileprivate func sceneWillDeactivate(from view: AegisSceneActivityView) {
        guard sceneActivityView === view, started, !disposed else { return }
        activity.sceneActive = false
        applyActivity()
    }

    fileprivate var isOwningSceneActive: Bool { sceneActivityView?.isSceneActive == true }

    /// `loading`, `ready`, `suspended`, `released`, `fallback`, `failed` or `failed:<code>`, `disposed`.
    public var status: String {
        if disposed { return "disposed" }
        if releasedOffscreen { return "released" }
        switch phase {
        case .loading: return "loading"
        case .ready: return active ? "ready" : "suspended"
        case .fallback: return "fallback"
        case .failed: return failureCode.map { "failed:\($0)" } ?? "failed"
        }
    }

    private func notifyStatus() {
        reportedFailureCode = failureCode
        let next = status
        guard next != reportedStatus else { return }
        reportedStatus = next
        configuration.onStatus?(next)
    }

    /// Every failure goes through here so the code is set before observers see the phase.
    private func fail(_ text: String, code: String? = nil) {
        failureCode = code
        phase = .failed(text)
    }

    private var uiRuntime: Bool { artifact?.runtime.id == AegisUiRuntimeDecoder.runtimeId }

    /// `aegis-quickjs-ui` with `autoHeight == false`: the Host's layout decides the height directly
    /// without imposing `minimumContentHeight`.
    var hostControlsHeight: Bool { uiRuntime && !configuration.autoHeight }
    /// Under `autoHeight`, an `aegis-quickjs-ui` program lets the outer scroll view handle vertical
    /// scrolling until its content exceeds `maxContentHeight`.
    var isInternalScrollEnabled: Bool {
        guard uiRuntime && configuration.autoHeight else { return true }
        guard let raw = lastReportedRawHeight else { return false }
        return raw > configuration.maxContentHeight
    }

    /// Each runtime checks bridge messages against its own generated schemas.
    private func checkedEnvelope(_ value: Any, ui: Bool) -> [String: Any]? {
        ui ? try? AegisUiRuntimeDecoder.envelope(value) : try? AegisRuntimeDecoder.envelope(value)
    }

    /// Checks a message arriving from the page against the runtime contract. For `aegis-quickjs-ui`,
    /// a message the contract refuses stops the program with `invalid_message`, as on Web and Android.
    private func validatePageEnvelope(_ raw: Any, ui: Bool) -> [String: Any]? {
        guard let envelope = checkedEnvelope(raw, ui: ui) else {
            if ui {
                fail(artifact?.fallback.text ?? "Program unavailable.", code: "invalid_message")
                invalidateCurrent()
            }
            return nil
        }
        return envelope
    }

    /// Whether the program's text sizes come from the Host's appearance. When the runtime would
    /// fall back to its built-in look (contrast below 4.5:1), the SDK keeps Dynamic Type scaling
    /// active so accessibility text sizes do not shrink to the built-in 15 px.
    var textSizedByHost: Bool {
        guard uiRuntime, let appearance, appearance.isValid else { return false }
        return appearance.passesContrast(dark: currentThemeIsDark)
    }

    private struct SentEnvironment: Equatable {
        let theme: String
        let locale: String
        let reducedMotion: Bool
        let appearance: AegisAppearance?

        var wireJSON: [String: Any] {
            AegisEnvironmentWire.json(theme: theme, locale: locale, reducedMotion: reducedMotion,
                                      appearance: appearance)
        }
    }

    private var lastSentEnvironment: SentEnvironment?

    private var currentThemeIsDark: Bool {
        webView?.traitCollection.userInterfaceStyle == .dark
    }

    private func currentEnvironment() -> SentEnvironment {
        SentEnvironment(
            theme: currentThemeIsDark ? "dark" : "light",
            locale: Locale.current.identifier,
            reducedMotion: UIAccessibility.isReduceMotionEnabled,
            appearance: uiRuntime ? appearance : nil)
    }

    /// `aegis-quickjs-ui` only. Changes the Host's look while the program runs: the program keeps
    /// its state and is not restarted. Nil returns to the runtime's built-in look (and re-sends
    /// the current light/dark theme when the window's style changed). An appearance with a field
    /// out of range fails a UI program with `invalid_environment`. The first runtime has no
    /// appearance and ignores this.
    public func updateAppearance(_ next: AegisAppearance?) {
        guard !disposed else { return }
        if artifact != nil && !uiRuntime { return }
        if uiRuntime, let next, !next.isValid {
            appearance = next
            fail(artifact?.fallback.text ?? "Program unavailable.", code: "invalid_environment")
            invalidateCurrent()
            return
        }
        let appearanceChanged = next != appearance
        if appearanceChanged { appearance = next }
        // Not launched yet: the launch carries the new appearance.
        guard uiRuntime, launched else { return }
        let env = currentEnvironment()
        guard appearanceChanged || env != lastSentEnvironment else { return }
        if !appearanceChanged { objectWillChange.send() }
        lastSentEnvironment = env
        send(kind: "environment", payload: env.wireJSON)
    }

    public func retry() {
        retry(preservingPlaceholder: false)
    }

    private func retry(preservingPlaceholder: Bool) {
        guard !disposed else { return }
        // Released off the screen: wait until the surface returns so AegisOffscreen's count holds.
        if releasedOffscreen && !isOnScreen { return }
        releasedOffscreen = false
        if !preservingPlaceholder {
            snapshotImage = nil
            releasedHeight = nil
            placeholderHeight = nil
        } else if let releasedHeight, releasedHeight > 0 {
            placeholderHeight = releasedHeight
        }
        invalidateCurrent(recycle: false)
        let currentEpoch = epoch
        failureCode = nil
        phase = .loading
        admissionTask = Task { [weak self] in
            guard let self else { return }
            let result = await AegisAdmission.prepare(
                artifactBytes: configuration.artifactBytes,
                policy: configuration.policy,
                readSource: configuration.readSource
            )
            guard !Task.isCancelled, currentEpoch == self.epoch, !self.disposed else { return }
            switch result {
            case .fallback(_, let text):
                self.phase = .fallback(text)
            case .failed(let code, _, let text):
                self.fail(text, code: code.rawValue)
            case .ready(let artifact, let source):
                if artifact.runtime.id == AegisUiRuntimeDecoder.runtimeId,
                   let appearance = self.appearance, !appearance.isValid {
                    self.fail(artifact.fallback.text, code: "invalid_environment")
                    return
                }
                do {
                    let reader = self.configuration.readRuntime
                    let runtime = try await VerifiedAegisAssets.load(reference: artifact.runtime, reader: reader)
                    guard !Task.isCancelled, currentEpoch == self.epoch, !self.disposed else { return }
                    if artifact.runtime.id == AegisUiRuntimeDecoder.runtimeId,
                       let appearance = self.appearance, !appearance.isValid {
                        self.fail(artifact.fallback.text, code: "invalid_environment")
                        return
                    }
                    _ = try self.validState(self.snapshot, artifact: artifact)
                    self.artifact = artifact
                    self.sourceText = source
                    self.assets = runtime
                    self.createWebView()
                } catch {
                    guard !Task.isCancelled, currentEpoch == self.epoch, !self.disposed else { return }
                    self.fail(artifact.fallback.text,
                              code: (error as? AegisRuntimeLoadError)?.rawValue ?? "invalid_state")
                }
            }
        }
    }

    public func updateState(_ next: AegisSnapshot) {
        guard !disposed else { return }
        if let artifact,
           (try? validState(next, artifact: artifact)) == nil { return }
        guard next.revision > snapshot.revision else { return }
        snapshot = next
        pendingFirstFrameRevision = nil
        if active { send(kind: "state", payload: statePayload()) }
    }

    public func pause() {
        guard !disposed else { return }
        activity.manualPaused = true
        applyActivity()
    }

    public func resume() {
        guard !disposed else { return }
        activity.manualPaused = false
        applyActivity()
    }

    private func applyActivity() {
        guard !disposed, started, active != activity.shouldRun else { return }
        active = activity.shouldRun
        if active {
            if phase == .ready { notifyStatus() }
            send(kind: "state", payload: statePayload())
            send(kind: "resume", payload: [:])
            if phase == .loading && pendingFirstFrameRevision == snapshot.revision {
                pendingFirstFrameRevision = nil
                completeFirstFrame()
            } else if phase == .loading && webView != nil { armFrameTimer() }
            return
        }
        frameTimer?.cancel(); frameTimer = nil
        saveGeneration &+= 1
        // A link the user already confirmed keeps settling: opening it deactivates the scene.
        revokeConfirmation()
        send(kind: "pause", payload: [:])
        if phase == .ready { notifyStatus() }
    }

    public func dispose() {
        guard !disposed else { return }
        disposed = true
        AegisOffscreen.returned(self)
        releaseWaitTask?.cancel()
        releaseWaitTask = nil
        mountTokens.removeAll()
        releasedOffscreen = false
        snapshotImage = nil
        releasedHeight = nil
        placeholderHeight = nil
        invalidateCurrent()
        notifyStatus()
    }

    /// A SwiftUI view may disappear and later return with the same controller.
    public func unmount() {
        guard !disposed else { return }
        AegisOffscreen.returned(self)
        releaseWaitTask?.cancel()
        releaseWaitTask = nil
        mountTokens.removeAll()
        releasedOffscreen = false
        snapshotImage = nil
        releasedHeight = nil
        placeholderHeight = nil
        invalidateCurrent()
        started = false
        active = false
        activity.sceneActive = false
        activity.onScreen = true
        failureCode = nil
        phase = .loading
    }

    /// `recycle`: hand the page back to the pool (false for a retry, which starts on a new page).
    private func invalidateCurrent(recycle: Bool = true) {
        let oldEpoch = epoch
        epoch += 1
        // Remove the panel; a call waiting for it keeps the retire record below (handle never started).
        revokeConfirmation()
        confirmationRefusals = 0
        admissionTask?.cancel(); admissionTask = nil
        frameTimer?.cancel(); frameTimer = nil
        for task in moduleTasks { task.cancel() }
        moduleTasks.removeAll()
        requestedImageKeys.removeAll()
        deliveredImageBytes = 0
        savingImage = false
        saveGeneration &+= 1
        lastSavedImageNs = 0
        contentHeight = nil
        deferredContentHeight = nil
        pendingFirstFrameHeight = nil
        lastReportedRawHeight = nil
        let old = webView
        webView = nil
        if let old, launched {
            sequence += 1
            let message: [String: Any] = [
                "bridge_version": 1, "instance_id": instanceID, "session_id": sessionID,
                "execution_epoch": oldEpoch, "request_id": "ios-\(sequence)",
                "kind": "dispose", "payload": [:]
            ]
            old.__callAsyncJavaScript("globalThis.__littlepressNativeReceive(message)",
                                      arguments: ["message": message], inFrame: nil, in: .page,
                                      completionHandler: { _, _ in })
        }
        // The page goes back to the pool under a new origin; a retry starts on a new page.
        if let page { if recycle { AegisPrewarm.recycle(page) } else { page.destroy() } }
        page = nil
        settleAdoption()
        for (id, entry) in Array(invocations) {
            if case .running(let signature) = entry {
                let outcome: AegisActionOutcome = startedActions.contains(id)
                    ? .unknown("interrupted") : .rejected("interrupted")
                invocations[id] = .finished(signature,
                    ["ok": true, "value": outcome.wireValue])
            }
        }
        for task in actionTasks.values { task.cancel() }
        for task in actionTimers.values { task.cancel() }
        actionTasks.removeAll()
        actionTimers.removeAll()
        startedActions.removeAll()
        pendingActions = 0
        pendingEffects.removeAll()
        for context in Array(outputContexts.values) { context.cancel() }
        for task in effectTasks.values { task.cancel() }
        for task in effectTimers.values { task.cancel() }
        for task in outputTasks.values { task.cancel() }
        for task in outputTimers.values { task.cancel() }
        effectTasks.removeAll()
        effectTimers.removeAll()
        outputContexts.removeAll()
        outputTasks.removeAll()
        outputTimers.removeAll()
        outputQueue.clear()
        pendingOutputs.removeAll()
        requestHistory.clear()
        invocationWaiters.removeAll()
        artifact = nil
        sourceText = nil
        assets = nil
        launched = false
        lastSentEnvironment = nil
        runnerReady = false
        pendingFirstFrameRevision = nil
    }

    private func createWebView() {
        guard let assets, let artifact else { return }
        let manifest = artifact.runtime.manifestSha256
        let spare = AegisPrewarm.take(manifestSha256: manifest)
        guard let page = spare ?? AegisProgramPage(assets: assets, manifestSha256: manifest) else {
            fail(artifact.fallback.text, code: "container_unavailable"); return
        }
        adoptedSpare = spare != nil
        self.page = page
        nonce = page.nonce
        scheme = page.scheme
        pageHost = page.host
        webView = page.webView
        syncWebViewScrollEnabled()
        if active { armFrameTimer() }
        page.adopt(self)
    }

    private func settleAdoption() {
        guard adoptedSpare else { return }
        adoptedSpare = false
        AegisPrewarm.adoptionSettled()
    }

    private func armFrameTimer() {
        frameTimer?.cancel()
        let current = epoch
        frameTimer = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(AegisRuntimeLimits.firstFrameMs) * 1_000_000)
            guard !Task.isCancelled, let self, self.epoch == current, self.active, self.phase == .loading else { return }
            self.fail(self.artifact?.fallback.text ?? "Program unavailable.", code: "first_frame_timeout")
            self.invalidateCurrent()
        }
    }

    private func statePayload() -> [String: Any] {
        ["revision": snapshot.revision, "inputs": snapshot.inputs]
    }

    private func validState(_ candidate: AegisSnapshot, artifact: AegisArtifact) throws -> [String: Any] {
        let payload = try AegisRuntimeDecoder.state(revision: candidate.revision,
                                                      inputs: candidate.inputs, artifact: artifact)
        let check: [String: Any] = [
            "bridge_version": 1, "instance_id": instanceID, "session_id": sessionID,
            "execution_epoch": epoch, "request_id": "ios-check", "kind": "state", "payload": payload
        ]
        if artifact.runtime.id == AegisUiRuntimeDecoder.runtimeId { _ = try AegisUiRuntimeDecoder.envelope(check) }
        else { _ = try AegisRuntimeDecoder.envelope(check) }
        return payload
    }

    private func send(kind: String, payload: [String: Any], requestID: String? = nil) {
        guard let webView, !disposed else { return }
        sequence += 1
        let message: [String: Any] = [
            "bridge_version": 1, "instance_id": instanceID, "session_id": sessionID,
            "execution_epoch": epoch, "request_id": requestID ?? "ios-\(sequence)",
            "kind": kind, "payload": payload
        ]
        guard checkedEnvelope(message, ui: uiRuntime) != nil else {
            if kind == "result", let requestID {
                let fallback: [String: Any] = [
                    "bridge_version": 1, "instance_id": instanceID, "session_id": sessionID,
                    "execution_epoch": epoch, "request_id": requestID,
                    "kind": "result", "payload": ["ok": false, "error": ["code": "invalid_result"]]
                ]
                webView.__callAsyncJavaScript("globalThis.__littlepressNativeReceive(message)",
                                              arguments: ["message": fallback], inFrame: nil, in: .page,
                                              completionHandler: { _, _ in })
            } else {
                fail(artifact?.fallback.text ?? "Program unavailable.", code: "invalid_message")
                invalidateCurrent()
            }
            return
        }
        // The Objective-C import avoids the iOS 26 Swift overlay dylib on iOS 18.
        // The JavaScript body is fixed. WebKit serializes arguments as structured values.
        webView.__callAsyncJavaScript("globalThis.__littlepressNativeReceive(message)",
                                      arguments: ["message": message], inFrame: nil, in: .page,
                                      completionHandler: { _, _ in })
    }

    private func syncWebViewScrollEnabled() {
        webView?.scrollView.isScrollEnabled = isInternalScrollEnabled
    }

    private func completeFirstFrame() {
        let pending = pendingFirstFrameHeight
        pendingFirstFrameHeight = nil
        phase = .ready
        if let pending {
            resizeToContent(pending)
        }
        syncWebViewScrollEnabled()
    }

    /// Follows the page's content height, within the Host's limit. While a confirmation covers the
    /// program the height holds, so the panel and its buttons do not move under the user's finger.
    /// Before `first_frame`, retains only the latest reported height so pre-paint layouts do not flash
    /// and a sole early height report is never lost.
    private func resizeToContent(_ reported: CGFloat) {
        guard configuration.autoHeight else { return }
        lastReportedRawHeight = reported
        syncWebViewScrollEnabled()
        if phase == .loading {
            pendingFirstFrameHeight = reported
            return
        }
        let limited = min(max(reported, 1), max(configuration.maxContentHeight, 1))
        guard confirmationPrompt == nil else { deferredContentHeight = limited; return }
        deferredContentHeight = nil
        if contentHeight != limited { contentHeight = limited }
    }

    /// Call when a confirmation closes: applies a height that arrived while it was open.
    private func applyDeferredContentHeight() {
        guard confirmationPrompt == nil, let height = deferredContentHeight else { return }
        deferredContentHeight = nil
        if contentHeight != height { contentHeight = height }
    }

    /// The page asks for an on-demand module named in the verified manifest. Its bytes are read
    /// through the Host's runtime reader and checked against the manifest's length and hash before
    /// any of it is sent; anything else gets an empty source, which the page treats as unavailable.
    /// WebKit requires the reply handler to be called exactly once on every path.
    private func requestModule(_ body: [String: Any], replyHandler: @escaping (Any?, String?) -> Void) {
        guard let assets, Set(body.keys) == ["type", "nonce", "asset_key"],
              body["nonce"] as? String == nonce, let key = body["asset_key"] as? String else {
            replyHandler(nil, nil); return
        }
        let run = epoch
        let reader = configuration.readRuntime
        let task = Task { [weak self] in
            var source: String?
            var code: String?
            do { source = try await assets.module(key, reader: reader) }
            catch let error as AegisModuleReadError { code = error.rawValue }
            catch { code = AegisModuleReadError.readFailed.rawValue }
            guard let self, self.epoch == run, !self.disposed else { replyHandler(nil, nil); return }
            replyHandler(["type": "lp-module", "asset_key": key, "source": source ?? NSNull()] as [String: Any], nil)
            if let code, code != AegisModuleReadError.cancelled.rawValue {
                self.configuration.onModuleFailure?(key, code)
            }
        }
        moduleTasks.append(task)
    }

    /// Reads one answer-authorized raster image for `aegis-quickjs-ui` 2.1.0+, verifies PNG/JPEG/WebP
    /// magic bytes, header dimensions and manifest limits, and returns it over the independent
    /// resource channel (outside the 32 KiB business JSON envelope bridge).
    private func requestImage(_ body: [String: Any], replyHandler: @escaping (Any?, String?) -> Void) {
        guard let assets, Set(body.keys) == ["type", "nonce", "image_key"],
              body["nonce"] as? String == nonce, let key = body["image_key"] as? String else {
            replyHandler(nil, nil); return
        }
        let nullReply: [String: Any] = [
            "type": "lp-image", "image_key": key, "media_type": NSNull(), "data_base64": NSNull()
        ]
        guard let limits = assets.imageLimits,
              let imageAccess = configuration.imageAccess,
              AegisHostImageValidator.isValidKey(key) else {
            replyHandler(nullReply, nil); return
        }
        if let allowed = imageAccess.allowedKeys, !allowed.contains(key) {
            replyHandler(nullReply, nil); return
        }
        let reader = imageAccess.read
        if !requestedImageKeys.contains(key) {
            guard requestedImageKeys.count < limits.maxKeys else {
                replyHandler(nullReply, nil); return
            }
            requestedImageKeys.insert(key)
        }
        let run = epoch
        let task = Task { [weak self] in
            let resolved = await assets.image(key, reader: reader)
            guard let self, self.epoch == run, !self.disposed else { replyHandler(nil, nil); return }
            guard let (mediaType, raw) = resolved,
                  self.deliveredImageBytes + raw.count <= limits.totalBytes else {
                replyHandler(nullReply, nil); return
            }
            self.deliveredImageBytes += raw.count
            replyHandler([
                "type": "lp-image",
                "image_key": key,
                "media_type": mediaType,
                "data_base64": raw.base64EncodedString()
            ] as [String: Any], nil)
        }
        moduleTasks.append(task)
    }

    /// Handles one Display-encoded canvas PNG export for `aegis-quickjs-ui` 2.1.0+ over the
    /// independent resource channel. Immediately acknowledges WebKit with `nil` (never returning a
    /// path or save outcome to JS), checks base64 byte length before decoding, verifies PNG magic
    /// bytes and IHDR dimensions, binds to the current epoch and active state, and calls the Host's saver.
    private func saveExportedImage(_ body: [String: Any], replyHandler: @escaping (Any?, String?) -> Void) {
        replyHandler(nil, nil)
        guard let assets,
              let limits = assets.imageLimits,
              let saveAccess = configuration.imageSaveAccess,
              active, phase == .ready, !disposed, !savingImage,
              Set(body.keys) == ["type", "nonce", "filename", "media_type", "data_base64"],
              body["nonce"] as? String == nonce,
              body["media_type"] as? String == "image/png",
              let rawFilename = body["filename"] as? String,
              let base64 = body["data_base64"] as? String else {
            return
        }
        let now = clock.now()
        if lastSavedImageNs > 0 && now >= lastSavedImageNs && now - lastSavedImageNs < 400_000_000 {
            return
        }
        let maxBase64 = AegisHostImageValidator.maxSaveBase64Length(limits)
        guard !base64.isEmpty, base64.utf8.count <= maxBase64 else { return }
        guard let data = Data(base64Encoded: base64),
              AegisHostImageValidator.inspectPng(data, limits: limits) != nil else {
            return
        }
        let filename = AegisHostImageValidator.sanitizePngFilename(rawFilename)
        let run = epoch
        let gen = saveGeneration
        savingImage = true
        lastSavedImageNs = now
        let task = Task { @MainActor [weak self] in
            defer {
                if let self, self.epoch == run { self.savingImage = false }
            }
            guard let self, self.epoch == run, self.saveGeneration == gen, self.active, self.phase == .ready, !self.disposed else { return }
            try? await saveAccess.save(filename, "image/png", data)
        }
        moduleTasks.append(task)
    }

    private func result(_ request: String, value: [String: Any]) {
#if DEBUG
        resultObserverForTesting?(request, value)
#endif
        send(kind: "result", payload: value, requestID: request)
    }

    private func receive(_ body: [String: Any]) {
        guard let request = body["request_id"] as? String,
              let kind = body["kind"] as? String,
              let payload = body["payload"] as? [String: Any] else { return }
        switch requestHistory.record(request, kind: kind, active: active) {
        case .control, .inserted: break
        case .paused:
            if kind == "invoke" { receiveInvoke(payload, request: request) }
            else { result(request, value: ["ok": false, "error": ["code": "paused"]]) }
            return
        case .duplicate, .full:
            fail(artifact?.fallback.text ?? "Program unavailable.", code: "request_conflict")
            invalidateCurrent()
            return
        }
        switch kind {
        case "ready":
            runnerReady = true
        case "first_frame":
            guard runnerReady, let revision = payload["state_revision"] as? Int,
                  revision == snapshot.revision else { return }
            guard active else { pendingFirstFrameRevision = revision; return }
            frameTimer?.cancel(); frameTimer = nil
            completeFirstFrame()
        case "failed":
            fail(artifact?.fallback.text ?? "Program unavailable.", code: payload["code"] as? String)
            invalidateCurrent()
        // Notices from `aegis-quickjs-ui`: they ask for nothing and take no request slot. The first
        // runtime's schemas have neither kind, so its messages never reach these cases.
        case "report":
            guard let name = payload["name"] as? String else { return }
            let data = payload["data"] ?? NSNull()
            // The contract limits the data's UTF-8 bytes, not its characters.
            guard AegisUiRuntimeDecoder.reportDataFits(data) else {
                fail(artifact?.fallback.text ?? "Program unavailable.", code: "invalid_message")
                invalidateCurrent()
                return
            }
            configuration.onReport?(name, data)
        case "content_size":
            guard let height = payload["height"] as? Int else { return }
            resizeToContent(CGFloat(height))
        case "set_output":
            receiveOutput(payload, request: request)
        case "invoke":
            receiveInvoke(payload, request: request)
        case "client_effect":
            receiveEffect(payload, request: request)
        default:
            // Kinds only the Host sends (`environment`, `state`, `result`, `pause`, `resume`, `dispose`).
            fail(artifact?.fallback.text ?? "Program unavailable.", code: "unexpected_message")
            invalidateCurrent()
        }
    }

    private func receiveOutput(_ payload: [String: Any], request: String) {
        guard let artifact, let name = payload["name"] as? String,
              let value = payload["value"], let revision = payload["expected_revision"] as? Int,
              let port = artifact.outputs[name], AegisRuntimeDecoder.output(value, port: port) else {
            result(request, value: ["ok": false, "error": ["code": "invalid_output"]]); return
        }
        guard revision == snapshot.revision else {
            result(request, value: ["ok": false, "error": ["code": "stale_revision"]])
            if active { send(kind: "state", payload: statePayload()) }
            return
        }
        guard outputContexts.count < AegisRuntimeLimits.actionPending else {
            result(request, value: ["ok": false, "error": ["code": "output_capacity"]]); return
        }
        let current = epoch
        let context = AegisOutputContext()
        outputContexts[request] = context
        pendingOutputs[request] = (name, value, revision, artifact)
        outputQueue.enqueue(request, revision: revision)
        outputTimers[request] = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 29_000_000_000)
            guard !Task.isCancelled else { return }
            self?.expireOutput(request, epoch: current)
        }
        startNextOutput()
    }

    private func startNextOutput() {
        while let next = outputQueue.takeNext(currentRevision: snapshot.revision) {
            switch next {
            case .stale(let request):
                outputContexts.removeValue(forKey: request)?.cancel()
                outputTimers.removeValue(forKey: request)?.cancel()
                pendingOutputs.removeValue(forKey: request)
                result(request, value: ["ok": false, "error": ["code": "stale_revision"]])
                if active { send(kind: "state", payload: statePayload()) }
            case .start(let request):
                guard let proposal = pendingOutputs.removeValue(forKey: request),
                      let context = outputContexts[request] else {
                    outputQueue.finish(request)
                    continue
                }
                let current = epoch
                let setter = configuration.setOutput
                outputTasks[request] = Task { [weak self] in
                    guard let self, current == self.epoch, !self.disposed,
                          self.outputContexts[request] === context, !context.isCancelled else { return }
                    guard proposal.revision == self.snapshot.revision else {
                        self.finishOutput(request, epoch: current, artifact: proposal.artifact,
                                          decision: .rejected("stale_revision"))
                        if self.active { self.send(kind: "state", payload: self.statePayload()) }
                        return
                    }
                    let decision = await setter(proposal.name, proposal.value, proposal.revision, context)
                    self.finishOutput(request, epoch: current, artifact: proposal.artifact, decision: decision)
                }
                return
            }
        }
    }

    private func expireOutput(_ request: String, epoch requestEpoch: Int) {
        guard requestEpoch == epoch, !disposed else { return }
        guard let context = outputContexts.removeValue(forKey: request) else { return }
        context.cancel()
        outputTasks.removeValue(forKey: request)?.cancel()
        outputTimers.removeValue(forKey: request)?.cancel()
        pendingOutputs.removeValue(forKey: request)
        outputQueue.finish(request)
        result(request, value: ["ok": false, "error": ["code": "output_timeout"]])
        if active { send(kind: "state", payload: statePayload()) }
        startNextOutput()
    }

    private func finishOutput(_ request: String, epoch requestEpoch: Int,
                              artifact: AegisArtifact, decision: AegisOutputDecision) {
        guard requestEpoch == epoch, !disposed else { return }
        guard let context = outputContexts.removeValue(forKey: request) else { return }
        let expired = context.isCancelled
        context.cancel()
        outputTimers.removeValue(forKey: request)?.cancel()
        outputTasks.removeValue(forKey: request)?.cancel()
        outputQueue.finish(request)
        defer { startNextOutput() }
        if expired {
            result(request, value: ["ok": false, "error": ["code": "output_timeout"]])
            if active { send(kind: "state", payload: statePayload()) }
            return
        }
        switch decision {
        case .rejected(let code):
            result(request, value: ["ok": false, "error": ["code": safeCode(code)]])
        case .committed(let next):
            guard next.revision > snapshot.revision,
                  (try? validState(next, artifact: artifact)) != nil else {
                result(request, value: ["ok": false, "error": ["code": "invalid_state"]]); return
            }
            snapshot = next
            pendingFirstFrameRevision = nil
            result(request, value: ["ok": true, "value": statePayload()])
            if active { send(kind: "state", payload: statePayload()) }
        }
    }

    private func receiveInvoke(_ payload: [String: Any], request: String) {
        guard let artifact, let name = payload["name"] as? String,
              let args = payload["args"],
              let id = payload["invocation_id"] as? String,
              artifact.requiredActions.contains(name), configuration.policy.surfaceActions.contains(name),
              let registration = configuration.actions[name] else {
            rejectInvocation(request, code: "action_unavailable"); return
        }
        guard let canonical = try? JSONSerialization.data(withJSONObject: args, options: [.fragmentsAllowed, .sortedKeys]),
              canonical.count <= AegisRuntimeLimits.messageBytes,
              let signature = String(data: canonical, encoding: .utf8).map({ name + ":" + $0 }) else {
            rejectInvocation(request, code: "invalid_args"); return
        }
        if let existing = invocations[id] {
            switch existing {
            case .running(let old):
                if old == signature { invocationWaiters[id, default: []].append((request, epoch)) }
                else { rejectInvocation(request, code: "invocation_conflict") }
            case .finished(let old, let value):
                if old == signature { result(request, value: value) }
                else { rejectInvocation(request, code: "invocation_conflict") }
            }
            return
        }
        guard active else { rejectInvocation(request, code: "paused"); return }
        guard invocations.count < AegisRuntimeLimits.invocationRecords,
              pendingActions < AegisRuntimeLimits.actionPending else {
            rejectInvocation(request, code: "invocation_limit"); return
        }
        let currentEpoch = epoch
        let deadline = AegisActionDeadline(timeoutMs: registration.timeoutMs, nowNanoseconds: clock.now())
        invocations[id] = .running(signature)
        invocationWaiters[id] = [(request, epoch)]
        pendingActions += 1
        let decoded = registration.decode(args)
        guard isCurrentInvocation(id, signature: signature, epoch: currentEpoch) else { return }
        guard let decoded else {
            finishInvocation(id, signature: signature, outcome: expired(deadline)
                ? .rejected("authorization_timeout") : .rejected("invalid_args"))
            return
        }
        guard authorize(id, signature: signature, epoch: currentEpoch, registration: registration,
                        decoded: decoded, deadline: deadline) else { return }
        if registration.consequence == .confirm {
            requestConfirmation(id, name: name, signature: signature, epoch: currentEpoch,
                                registration: registration, args: args, decoded: decoded, deadline: deadline)
        } else {
            startAction(id, signature: signature, epoch: currentEpoch, registration: registration,
                        decoded: decoded, deadline: deadline)
        }
    }

    private func expired(_ deadline: AegisActionDeadline) -> Bool {
        deadline.isExpired(nowNanoseconds: clock.now())
    }

    /// True only when the Host allowed the call within its budget and the invocation is still current;
    /// otherwise the invocation is settled or retired.
    private func authorize(_ id: String, signature: String, epoch requestEpoch: Int,
                           registration: AegisActionRegistration, decoded: Any,
                           deadline: AegisActionDeadline) -> Bool {
        guard !expired(deadline) else {
            finishInvocation(id, signature: signature, outcome: .rejected("authorization_timeout"))
            return false
        }
        let authorized = registration.authorize(decoded)
        guard isCurrentInvocation(id, signature: signature, epoch: requestEpoch) else { return false }
        guard !expired(deadline) else {
            finishInvocation(id, signature: signature, outcome: .rejected("authorization_timeout"))
            return false
        }
        guard authorized else {
            finishInvocation(id, signature: signature, outcome: .rejected("not_authorized"))
            return false
        }
        return true
    }

    /// Ask the user outside the program frame, with Host text only. The handler starts only after
    /// Confirm and a second authorization, with the decoded value that was shown.
    private func requestConfirmation(_ id: String, name: String, signature: String, epoch requestEpoch: Int,
                                     registration: AegisActionRegistration, args: Any, decoded: Any,
                                     deadline: AegisActionDeadline) {
        let refuse = { (code: String) in
            self.finishInvocation(id, signature: signature, outcome: .rejected(code))
        }
        guard let raw = args as? [String: Any] else { refuse("invalid_args"); return }
        guard confirmationRefusals < AegisConfirmationLimits.refusals else { refuse("confirmation_blocked"); return }
        guard confirmationPrompt == nil else { refuse("confirmation_pending"); return }
        guard active else { refuse("confirmation_revoked"); return }
        guard let describe = registration.describe else { refuse("confirmation_incomplete"); return }
        let description = describe(decoded)
        guard isCurrentInvocation(id, signature: signature, epoch: requestEpoch) else { return }
        // describe counts toward the budget; only the time the panel is shown is paused.
        guard !expired(deadline) else { refuse("authorization_timeout"); return }
        guard active else { refuse("confirmation_revoked"); return }
        // The check runs on the program's raw keys: the decoded value may be any Host type.
        switch AegisConfirmationCheck.check(description, keys: Array(raw.keys)) {
        case .refused(let code):
            refuse(code)
        case .shown(let shown):
            let shownAt = clock.now()
            let request = AegisConfirmationRequest(action: name, shown: shown)
            let ask: (@MainActor () async throws -> Bool)? = configuration.confirmAction.map { hook in
                { try await hook(request) }
            }
            present(.action(shown), askHost: ask) { [weak self] answer in
                self?.answerAction(answer, id: id, signature: signature, epoch: requestEpoch,
                                   registration: registration, decoded: decoded,
                                   deadline: deadline, shownAt: shownAt)
            }
        }
    }

    private func answerAction(_ answer: AegisConfirmationAnswer, id: String, signature: String,
                              epoch requestEpoch: Int, registration: AegisActionRegistration,
                              decoded: Any, deadline: AegisActionDeadline, shownAt: UInt64) {
        guard isCurrentInvocation(id, signature: signature, epoch: requestEpoch) else { return }
        switch answer {
        case .cancelled:
            // The contract's cancelled is exactly "the user said no"; it carries no code.
            confirmationRefusals += 1
            finishInvocation(id, signature: signature, outcome: .cancelled)
        case .expired:
            confirmationRefusals += 1
            finishInvocation(id, signature: signature, outcome: .rejected("confirmation_expired"))
        case .revoked:
            finishInvocation(id, signature: signature, outcome: .rejected("confirmation_revoked"))
        case .failed:
            // The Host's own confirmation broke; the user did not refuse anything.
            finishInvocation(id, signature: signature, outcome: .rejected("confirmation_failed"))
        case .confirmed:
            guard active else {
                finishInvocation(id, signature: signature, outcome: .rejected("confirmation_revoked"))
                return
            }
            confirmationRefusals = 0
            var deadline = deadline
            let now = clock.now()
            deadline.postpone(byNanoseconds: now > shownAt ? now - shownAt : 0)
            // Host state may have changed while the user read the confirmation.
            guard authorize(id, signature: signature, epoch: requestEpoch, registration: registration,
                            decoded: decoded, deadline: deadline) else { return }
            startAction(id, signature: signature, epoch: requestEpoch, registration: registration,
                        decoded: decoded, deadline: deadline)
        }
    }

    private func startAction(_ id: String, signature: String, epoch requestEpoch: Int,
                             registration: AegisActionRegistration, decoded: Any,
                             deadline: AegisActionDeadline) {
        let clock = self.clock
        actionTimers[id] = Task { [weak self] in
            await clock.sleep(deadline.remainingNanoseconds(nowNanoseconds: clock.now()))
            guard !Task.isCancelled, let self,
                  self.isCurrentInvocation(id, signature: signature, epoch: requestEpoch) else { return }
            let outcome: AegisActionOutcome = self.startedActions.contains(id)
                ? .unknown("action_timeout") : .rejected("authorization_timeout")
            self.finishInvocation(id, signature: signature, outcome: outcome)
        }
        actionTasks[id] = Task { [weak self] in
            guard !Task.isCancelled, let self,
                  self.isCurrentInvocation(id, signature: signature, epoch: requestEpoch) else { return }
            guard !self.expired(deadline) else {
                self.finishInvocation(id, signature: signature, outcome: .rejected("authorization_timeout"))
                return
            }
            self.startedActions.insert(id)
            let outcome = await registration.handle(decoded)
            self.finishInvocation(id, signature: signature, outcome: self.expired(deadline)
                ? .unknown("action_timeout") : outcome)
        }
    }

    /// Shows the SDK panel, or asks the Host's own confirmation; exactly one answer reaches `settle`.
    private func present(_ content: AegisConfirmationPrompt.Content,
                         askHost: (@MainActor () async throws -> Bool)? = nil,
                         settle: @escaping @MainActor (AegisConfirmationAnswer) -> Void) {
        let clock = self.clock
        let prompt = AegisConfirmationPrompt(content: content, drawnByHost: askHost != nil, now: clock.now)
        prompt.onAnswer = { [weak self, unowned prompt] answer in
            if let self, self.confirmationPrompt === prompt {
                self.confirmationTimer?.cancel()
                self.confirmationTimer = nil
                // The request ended: the Host dismisses its confirmation on cancellation.
                self.hostConfirmation?.cancel()
                self.hostConfirmation = nil
                self.confirmationPrompt = nil
                self.applyDeferredContentHeight()
            }
            settle(answer)
        }
        confirmationPrompt = prompt
        let expiresAt = prompt.expiresAt
        confirmationTimer = Task { [weak prompt] in
            let now = clock.now()
            await clock.sleep(expiresAt > now ? expiresAt - now : 0)
            guard !Task.isCancelled else { return }
            prompt?.finish(.expired)
        }
        guard let askHost else { return }
        hostConfirmation = Task { [weak prompt] in
            let answer: AegisConfirmationAnswer
            do { answer = try await askHost() ? .confirmed : .cancelled }
            catch { answer = .failed }
            // An answer after the SDK ended the request is ignored.
            prompt?.finish(answer)
        }
    }

    private func revokeConfirmation() {
        confirmationPrompt?.finish(.revoked)
    }

    private func rejectInvocation(_ request: String, code: String) {
        result(request, value: ["ok": true, "value": AegisActionOutcome.rejected(code).wireValue])
    }

    private func isCurrentInvocation(_ id: String, signature: String, epoch requestEpoch: Int) -> Bool {
        guard !disposed, requestEpoch == epoch,
              case .running(let current) = invocations[id] else { return false }
        return current == signature
    }

    private func finishInvocation(_ id: String, signature: String, outcome: AegisActionOutcome) {
        guard case .running(let current) = invocations[id], current == signature else { return }
        pendingActions -= 1
        startedActions.remove(id)
        actionTimers.removeValue(forKey: id)?.cancel()
        actionTasks.removeValue(forKey: id)?.cancel()
        let wire = (try? AegisRuntimeDecoder.actionOutcome(outcome.wireValue)) ??
            AegisActionOutcome.unknown("invalid_result").wireValue
        let safe: [String: Any] = ["ok": true, "value": wire]
        invocations[id] = .finished(signature, safe)
        for (request, requestEpoch) in invocationWaiters.removeValue(forKey: id) ?? []
            where requestEpoch == epoch && !disposed { result(request, value: safe) }
    }

    private func receiveEffect(_ payload: [String: Any], request: String) {
        guard artifact?.clientEffects.contains("openUrl") == true,
              configuration.policy.clientEffects.contains("openUrl"),
              payload["name"] as? String == "openUrl",
              let raw = payload["url"] as? String,
              let url = AegisLinkPolicy.allowed(raw, origins: configuration.allowedOpenURLOrigins),
              active, phase == .ready else {
            result(request, value: ["ok": false, "error": ["code": "effect_rejected"]]); return
        }
        // Links share the one confirmation slot with consequential actions.
        guard pendingEffects.isEmpty, confirmationPrompt == nil else {
            result(request, value: ["ok": false, "error": ["code": "effect_pending"]]); return
        }
        let current = epoch
        let receivedAt = clock.now()
        pendingEffects.insert(request)
        present(.link(url)) { [weak self] answer in
            guard let self else { return }
            switch answer {
            case .confirmed where self.active && current == self.epoch:
                self.openLink(url, request: request, epoch: current, receivedAt: receivedAt)
            case .expired:
                self.finishEffect(request, epoch: current, code: "effect_expired")
            default:
                self.finishEffect(request, epoch: current, code: "effect_cancelled")
            }
        }
    }

    /// The user confirmed in the SDK's panel; the Host callback only opens the link.
    private func openLink(_ url: URL, request: String, epoch requestEpoch: Int, receivedAt: UInt64) {
        let opener = configuration.openURL
        let clock = self.clock
        let settleBy = receivedAt + AegisConfirmationLimits.linkSettleNanoseconds
        // The clock decides, not the timer: the timer may not have run yet on a busy main actor.
        effectTasks[request] = Task { [weak self] in
            guard !Task.isCancelled, clock.now() < settleBy else {
                self?.finishEffect(request, epoch: requestEpoch, code: "effect_not_activated")
                return
            }
            let accepted = await opener(url)
            self?.finishEffect(request, epoch: requestEpoch, activated: accepted && clock.now() < settleBy,
                               code: "effect_not_activated")
        }
        effectTimers[request] = Task { [weak self] in
            let now = clock.now()
            await clock.sleep(settleBy > now ? settleBy - now : 0)
            guard !Task.isCancelled else { return }
            self?.finishEffect(request, epoch: requestEpoch, code: "effect_not_activated")
        }
    }

    private func finishEffect(_ request: String, epoch requestEpoch: Int, activated: Bool = false, code: String) {
        guard pendingEffects.remove(request) != nil else { return }
        effectTimers.removeValue(forKey: request)?.cancel()
        effectTasks.removeValue(forKey: request)?.cancel()
        guard requestEpoch == epoch, !disposed else { return }
        result(request, value: activated
               ? ["ok": true, "value": ["status": "link_activated"]]
               : ["ok": false, "error": ["code": code]])
    }

    private func safeCode(_ code: String) -> String {
        (try? AegisRuntimeDecoder.actionOutcome(["status": "rejected", "code": code])) == nil
            ? "host_rejected" : code
    }
}

@available(iOS 18.0, *)
extension AegisController: AegisProgramPageOwner {
    func pageMessage(_ message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard !self.disposed, self.webView === message.webView,
              message.name == "littlepressProgram", message.frameInfo.isMainFrame,
              message.frameInfo.securityOrigin.protocol == self.scheme,
              message.frameInfo.securityOrigin.host == self.pageHost,
              message.frameInfo.request.url?.path == "/bootstrap.html" else {
            replyHandler(nil, "invalid_origin"); return
        }
        if let ready = message.body as? [String: Any],
           Set(ready.keys) == ["type", "nonce", "bridge_version"],
           ready["type"] as? String == "lp-bootstrap-ready",
           ready["nonce"] as? String == self.nonce,
           ready["bridge_version"] as? Int == 1,
           !self.launched,
           let artifact = self.artifact, let source = self.sourceText, let assets = self.assets,
           let encoded = try? JSONEncoder().encode(artifact),
           let artifactJSON = try? JSONSerialization.jsonObject(with: encoded),
           let state = try? AegisRuntimeDecoder.state(revision: self.snapshot.revision,
                                                        inputs: self.snapshot.inputs, artifact: artifact) {
            let env = self.currentEnvironment()
            var launch: [String: Any] = [
                "type": "lp-launch",
                "identity": ["bridge_version": 1, "instance_id": self.instanceID,
                             "session_id": self.sessionID, "execution_epoch": self.epoch],
                "artifact": artifactJSON, "sourceText": source,
                "state": state,
                "environment": env.wireJSON
            ]
            // A runtime whose page serves its display and Worker launches without them.
            if !assets.servesScripts {
                launch["displaySource"] = assets.displaySource
                launch["workerSource"] = assets.workerSource
            }
            if let limits = assets.imageLimits {
                launch["imageLimits"] = [
                    "max_bytes": limits.maxBytes,
                    "total_bytes": limits.totalBytes,
                    "max_pixels": limits.maxPixels,
                    "max_side": limits.maxSide,
                    "max_keys": limits.maxKeys,
                    "max_nodes": limits.maxNodes,
                    "media_types": limits.mediaTypes
                ]
            }
            launch["canSaveImage"] = (assets.imageLimits != nil && configuration.imageSaveAccess != nil)
            launch["canRunSceneScripts"] = configuration.sceneScripts
            self.launched = true
            self.lastSentEnvironment = env
            replyHandler(launch, nil)
            if !self.active { self.send(kind: "pause", payload: [:]) }
            return
        }
        let ui = self.assets?.ui == true
        if ui, let request = message.body as? [String: Any], request["type"] as? String == "lp-module-request" {
            self.requestModule(request, replyHandler: replyHandler)
            return
        }
        if ui, let request = message.body as? [String: Any], request["type"] as? String == "lp-image-request" {
            self.requestImage(request, replyHandler: replyHandler)
            return
        }
        if ui, let request = message.body as? [String: Any], request["type"] as? String == "lp-image-save" {
            self.saveExportedImage(request, replyHandler: replyHandler)
            return
        }
        guard let envelope = self.validatePageEnvelope(message.body, ui: ui) else {
            replyHandler(nil, "invalid_message"); return
        }
        guard envelope["instance_id"] as? String == self.instanceID,
              envelope["session_id"] as? String == self.sessionID,
              envelope["execution_epoch"] as? Int == self.epoch else {
            replyHandler(nil, "invalid_message"); return
        }
        // A resolved reply is the acknowledgement. The fixed bootstrap forwards any
        // non-null reply to its envelope parser, so a separate ack object would fail it.
        replyHandler(nil, nil)
        self.receive(envelope)
    }

    func pageFailed() {
        guard !disposed, page != nil else { return }
        fail(artifact?.fallback.text ?? "Program unavailable.", code: "container_failed")
        invalidateCurrent()
    }
}

@available(iOS 18.0, *)
public struct AegisSurface: View {
    @ObservedObject private var controller: AegisController
    private let storeSync: (@MainActor () -> Void)?
    private let storeSyncID: Int
    private let replacedController: AegisController?
    @State private var mountID = UUID()
    @State private var mountedController: AegisController?
    @State private var shownPrompt: AegisConfirmationPrompt?
    /// A confirmation whose title, first line and buttons do not fit over this surface.
    @State private var sheetPrompt: AegisConfirmationPrompt?

    public init(controller: AegisController) {
        self.controller = controller
        self.storeSync = nil
        self.storeSyncID = 0
        self.replacedController = nil
    }

    /// Creates a surface backed by an `AegisViewStore`, for scrollable lists (`LazyVStack`, `List`)
    /// that discard offscreen views. Kept programs return with their `WKWebView` and in-memory
    /// state intact; released programs restart at their previous height.
    public init(store: AegisViewStore, key: AnyHashable, configuration: AegisConfiguration) {
        let resolved = store.resolveController(for: key, configuration: configuration, applyInPlaceUpdates: false)
        let controller = resolved.controller
        self.controller = controller
        self.replacedController = resolved.replacedController
        if resolved.needsAppearanceUpdate || resolved.needsStateUpdate {
            self.storeSync = { store.applyDeferredUpdates(for: key, controller: controller, configuration: configuration) }
            self.storeSyncID = resolved.syncToken
        } else {
            self.storeSync = nil
            self.storeSyncID = 0
        }
    }

    public var body: some View {
        let prompt = controller.drawnPrompt
        ZStack {
            phaseContent
            if let prompt {
                promptOverlay(prompt)
            }
        }
        .sheet(item: Binding(get: { sheetPrompt.flatMap { $0 === controller.drawnPrompt ? $0 : nil } },
                             set: { if $0 == nil { cancelSheet() } }),
               onDismiss: cancelSheet) { prompt in
            AegisConfirmationPanel(prompt: prompt, placement: .sheet)
                .padding(16)
                .presentationDetents([.medium, .large])
        }
        .onChange(of: prompt.map(ObjectIdentifier.init)) { _, _ in
            let closed = shownPrompt
            let wasSheet = closed != nil && closed === sheetPrompt
            shownPrompt = controller.drawnPrompt
            if sheetPrompt !== controller.drawnPrompt { sheetPrompt = nil }
            // VoiceOver was still in the panel the user answered: hand it back to the program.
            guard controller.confirmationPrompt == nil, closed?.returnsFocus == true,
                  let view = controller.webView else { return }
            Task {
                try? await Task.sleep(nanoseconds: wasSheet ? 600_000_000 : 100_000_000)
                UIAccessibility.post(notification: .layoutChanged, argument: view)
            }
        }
        .background(alignment: .topLeading) {
            AegisSceneActivity(controller: controller)
                .frame(width: 1, height: 1)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
        .onAppear {
            handOffMountIfNeeded()
            storeSync?()
        }
        .onChange(of: ObjectIdentifier(controller)) { _, _ in
            handOffMountIfNeeded()
            storeSync?()
        }
        .onChange(of: storeSyncID) { _, _ in
            storeSync?()
        }
        .onDisappear {
            (mountedController ?? controller).leaveScreen(token: mountID)
            mountedController = nil
        }
        .onChange(of: controller.phase) { _, next in
            guard controller.isOwningSceneActive else { return }
            switch next {
            case .ready:
                UIAccessibility.post(notification: .announcement, argument: "Program ready.")
            case .failed:
                UIAccessibility.post(notification: .announcement, argument: "Program unavailable. Retry is available.")
            case .fallback:
                UIAccessibility.post(notification: .announcement, argument: "Program unavailable.")
            case .loading: break
            }
        }
    }

    @ViewBuilder private var phaseContent: some View {
        switch controller.phase {
        case .loading:
            if let placeholderHeight = controller.placeholderHeight {
                ZStack {
                    // Keep the restarting WKWebView in the window so WebKit lays it out and launches.
                    webContent
                        .frame(height: placeholderHeight)
                        .opacity(0.01)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                    placeholderContent(height: placeholderHeight)
                }
                .frame(maxWidth: .infinity, minHeight: placeholderHeight, maxHeight: placeholderHeight)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Loading program…")
            } else {
                ZStack {
                    webContent.allowsHitTesting(false).accessibilityHidden(true)
                    ProgressView("Loading program")
                }
            }
        case .ready:
            webContent
        case .fallback(let text):
            Text(text).frame(maxWidth: .infinity, minHeight: 220)
        case .failed(let text):
            VStack(spacing: 12) {
                Text(text)
                Button("Retry", action: controller.retry).frame(minHeight: 44)
            }.frame(maxWidth: .infinity, minHeight: 220)
        }
    }

    @ViewBuilder private func promptOverlay(_ prompt: AegisConfirmationPrompt) -> some View {
        // The confirmation is a native layer over the program area, never part of the
        // WKWebView. When the surface is too short for it, the same panel opens as a sheet and
        // the program stays covered.
        if sheetPrompt === prompt {
            Color(uiColor: .systemBackground).accessibilityHidden(true)
        } else {
            AegisConfirmationPanel(prompt: prompt, placement: .inline) { sheetPrompt = prompt }
                .background(Color(uiColor: .systemBackground))
                .id(ObjectIdentifier(prompt))
        }
    }

    @ViewBuilder private func placeholderContent(height: CGFloat) -> some View {
        if let image = controller.snapshotImage {
            Image(uiImage: image)
                .resizable()
                .frame(maxWidth: .infinity, minHeight: height, maxHeight: height)
        } else {
            Color.clear
                .frame(maxWidth: .infinity, minHeight: height, maxHeight: height)
        }
    }

    /// Swiping the sheet away is Cancel; a sheet closed because the prompt ended answers nothing.
    private func cancelSheet() {
        guard let sheetPrompt, sheetPrompt === controller.confirmationPrompt else { return }
        sheetPrompt.cancel()
    }

    private func handOffMountIfNeeded() {
        let previous = mountedController
        if let previous, previous !== controller {
            previous.leaveScreen(token: mountID)
        }
        if let replaced = replacedController, replaced !== controller {
            replaced.dispose()
        }
        mountedController = controller
        controller.enterScreen(token: mountID)
    }

    @ViewBuilder private var webContent: some View {
        if let view = controller.webView {
            // `aegis-quickjs-ui` with `autoHeight` follows reported height (keeping the default
            // minimum until the first report). With `autoHeight == false`, the Host's layout
            // sizes a UI program directly; the first 2D runtime keeps its default minimum height.
            if let height = controller.contentHeight {
                AegisWebView(view: view, controller: controller, blocked: controller.confirmationPrompt != nil, textSizedByHost: controller.textSizedByHost)
                    .id(ObjectIdentifier(view))
                    .frame(height: height)
            } else if controller.hostControlsHeight {
                AegisWebView(view: view, controller: controller, blocked: controller.confirmationPrompt != nil, textSizedByHost: controller.textSizedByHost)
                    .id(ObjectIdentifier(view))
            } else {
                AegisWebView(view: view, controller: controller, blocked: controller.confirmationPrompt != nil, textSizedByHost: controller.textSizedByHost)
                    .id(ObjectIdentifier(view))
                    .frame(minHeight: AegisController.minimumContentHeight)
            }
        } else if controller.hostControlsHeight {
            Color.clear
        } else {
            Color.clear.frame(height: AegisController.minimumContentHeight)
        }
    }
}

@available(iOS 18.0, *)
private struct AegisSceneActivity: UIViewRepresentable {
    let controller: AegisController

    func makeUIView(context: Context) -> AegisSceneActivityView {
        let view = AegisSceneActivityView()
        view.controller = controller
        controller.bindSceneActivityView(view)
        return view
    }

    func updateUIView(_ view: AegisSceneActivityView, context: Context) {
        guard view.controller !== controller else { return }
        view.controller = controller
        controller.bindSceneActivityView(view)
    }

    static func dismantleUIView(_ view: AegisSceneActivityView, coordinator: ()) {
        view.stopObserving()
    }
}

@available(iOS 18.0, *)
fileprivate final class AegisSceneActivityView: UIView {
    weak var controller: AegisController?
    private weak var observedScene: UIWindowScene?

    var isSceneActive: Bool { window?.windowScene?.activationState == .foregroundActive }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        observeOwningScene()
        controller?.sceneActivityChanged(from: self)
    }

    func stopObserving() {
        NotificationCenter.default.removeObserver(self)
        observedScene = nil
        controller = nil
    }

    private func observeOwningScene() {
        let scene = window?.windowScene
        guard scene !== observedScene else { return }
        NotificationCenter.default.removeObserver(self)
        observedScene = scene
        guard let scene else { return }
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(sceneDidActivate(_:)),
                           name: UIScene.didActivateNotification, object: scene)
        center.addObserver(self, selector: #selector(sceneWillDeactivate(_:)),
                           name: UIScene.willDeactivateNotification, object: scene)
        center.addObserver(self, selector: #selector(sceneWillDeactivate(_:)),
                           name: UIScene.didEnterBackgroundNotification, object: scene)
    }

    @objc private func sceneDidActivate(_ notification: Notification) {
        guard notification.object as AnyObject? === window?.windowScene else { return }
        controller?.sceneActivityChanged(from: self)
    }

    @objc private func sceneWillDeactivate(_ notification: Notification) {
        guard notification.object as AnyObject? === window?.windowScene else { return }
        controller?.sceneWillDeactivate(from: self)
    }
}

@available(iOS 18.0, *)
private struct AegisWebView: UIViewRepresentable {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let view: WKWebView
    let controller: AegisController
    /// A confirmation is shown: the program gets no touches, keyboard focus or VoiceOver focus.
    let blocked: Bool
    /// The Host's appearance gives the text sizes, so Dynamic Type is not applied a second time.
    var textSizedByHost = false
    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeUIView(context: Context) -> WKWebView {
        // A kept WKWebView returning to a recreated SwiftUI row may still be attached to an outgoing container.
        if view.superview != nil { view.removeFromSuperview() }
        context.coordinator.update(view, size: dynamicTypeSize, textSizedByHost: textSizedByHost)
        block(view)
        controller.recordRenderedHeight(view.bounds.height)
        return view
    }
    func updateUIView(_ uiView: WKWebView, context: Context) {
        context.coordinator.update(uiView, size: dynamicTypeSize, textSizedByHost: textSizedByHost)
        block(uiView)
        controller.recordRenderedHeight(uiView.bounds.height)
    }

    private func block(_ view: WKWebView) {
        // Assign only on change: resetting interaction on every update disturbs WebKit's gestures.
        guard view.isUserInteractionEnabled == blocked || view.accessibilityElementsHidden != blocked else { return }
        view.accessibilityElementsHidden = blocked
        view.isUserInteractionEnabled = !blocked
        if blocked { view.endEditing(true) }
    }

    @MainActor final class Coordinator {
        private weak var currentView: WKWebView?
        private var currentScale: CGFloat?

        func update(_ view: WKWebView, size: DynamicTypeSize, textSizedByHost: Bool = false) {
            // nil stands for "the Host sizes the text": no scaling script at all.
            let scale: CGFloat? = textSizedByHost ? nil : AegisTextScale.scale(for: size)
            guard view !== currentView || scale != currentScale else { return }
            let hadScale = view === currentView && currentScale != nil
            currentView = view
            currentScale = scale
            guard let scale else {
                // Remove the script and, when this page was already scaled, its inline sizes too,
                // so the runtime's stylesheet (the appearance's sizes) decides.
                view.configuration.userContentController.removeAllUserScripts()
                if hadScale {
                    view.__callAsyncJavaScript("""
                        document.documentElement.style.fontSize = '';
                        if (document.body) document.body.style.fontSize = '';
                        """, arguments: [:], inFrame: nil, in: .page, completionHandler: { _, _ in })
                }
                return
            }
            // iOS pageZoom scales the mobile layout viewport without reflowing it.
            // Scale the installed runtime's 14px base text instead; inherited control
            // fonts wrap inside the unchanged viewport and canvas keeps its geometry.
            view.pageZoom = 1
            let source = """
                document.documentElement.style.fontSize = '\(14 * scale)px';
                if (document.body) document.body.style.fontSize = 'inherit';
                """
            let scripts = view.configuration.userContentController
            // This SDK owns the WebView and installs only this text-sizing user script.
            scripts.removeAllUserScripts()
            scripts.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentEnd,
                                               forMainFrameOnly: true))
            view.__callAsyncJavaScript(source, arguments: [:], inFrame: nil, in: .page,
                                       completionHandler: { _, _ in })
        }
    }
}

@available(iOS 18.0, *)
enum AegisTextScale {
    static func scale(for size: DynamicTypeSize) -> CGFloat {
        let category = UIContentSizeCategory(size)
        let traits = UITraitCollection(preferredContentSizeCategory: category)
        return UIFontMetrics(forTextStyle: .body).scaledValue(for: 14, compatibleWith: traits) / 14
    }
}
#endif
