import CryptoKit
import Foundation
import LittlePressSurfaceSpec

/// Bytes verified against the installed Foundation runtime artifact before WebKit exists.
public struct VerifiedAegisAssets: Sendable {
    public typealias Reader = @Sendable (String) async throws -> Data

    public let bootstrapHTML: Data
    public let bootstrapScript: Data
    public let displaySource: String
    public let workerSource: String
    /// The verified display and Worker bytes the page serves; empty when it serves no scripts.
    let displayScript: Data
    let workerScript: Data
    /// `aegis-quickjs-ui`: more message kinds, content height and on-demand modules.
    public let ui: Bool
    /// `aegis-quickjs-ui` after `2.0.0`: the bootstrap loads `display.js` and `worker.js` from its
    /// own origin, where the page serves `displayScript` and `workerScript`, and the launch
    /// carries neither. `2.0.0` is frozen with a bootstrap that requires both in the launch.
    let servesScripts: Bool
    /// The page's Content Security Policy from the verified `bootstrap.html`, sent again with a
    /// served `worker.js`: a Worker started from a URL takes its policy from its own response,
    /// not from the page as a `blob:` Worker did. Nil when the page serves no scripts.
    let workerPolicy: String?
    /// On-demand modules named in the verified manifest, by asset key; read only when asked for.
    public let modules: [String: AegisRuntimeAsset]
    /// Verified Host-authorized raster image limits from a 2.1.0+ manifest, or nil for 2.0.0 / 2d.
    public let imageLimits: AegisUiImageLimits?
    /// Modules already read and checked against the manifest, so a second request skips both.
    let moduleSources = AegisModuleSources()

    init(bootstrapHTML: Data, bootstrapScript: Data, displaySource: String, workerSource: String,
         ui: Bool = false, servesScripts: Bool = false, modules: [String: AegisRuntimeAsset] = [:],
         imageLimits: AegisUiImageLimits? = nil) {
        self.init(bootstrapHTML: bootstrapHTML, bootstrapScript: bootstrapScript,
                  displaySource: displaySource, workerSource: workerSource,
                  displayScript: Data(displaySource.utf8), workerScript: Data(workerSource.utf8),
                  ui: ui, servesScripts: servesScripts, modules: modules, imageLimits: imageLimits)
    }

    /// `displayScript` and `workerScript` are the verified bytes behind the two sources; they are
    /// kept only when the page serves them.
    init(bootstrapHTML: Data, bootstrapScript: Data, displaySource: String, workerSource: String,
         displayScript: Data, workerScript: Data, ui: Bool, servesScripts: Bool,
         modules: [String: AegisRuntimeAsset], imageLimits: AegisUiImageLimits?) {
        self.bootstrapHTML = bootstrapHTML
        self.bootstrapScript = bootstrapScript
        self.displaySource = displaySource
        self.workerSource = workerSource
        self.displayScript = servesScripts ? displayScript : Data()
        self.workerScript = servesScripts ? workerScript : Data()
        self.ui = ui
        self.servesScripts = servesScripts
        self.workerPolicy = servesScripts ? Self.pagePolicy(bootstrapHTML) : nil
        self.modules = modules
        self.imageLimits = imageLimits
    }

    /// The `Content-Security-Policy` meta tag's content in a bootstrap page, or nil.
    static func pagePolicy(_ html: Data) -> String? {
        guard let text = String(data: html, encoding: .utf8),
              let start = text.range(of: "<meta http-equiv=\"Content-Security-Policy\" content=\""),
              let end = text.range(of: "\">", range: start.upperBound..<text.endIndex),
              start.upperBound < end.lowerBound else { return nil }
        return String(text[start.upperBound..<end.lowerBound])
    }

    /// What the program page serves at `path`: bytes, media type and extra response headers.
    func served(path: String) -> (bytes: Data, media: String, headers: [String: String])? {
        switch path {
        case "/bootstrap.html": return (bootstrapHTML, "text/html", [:])
        case "/bootstrap.js": return (bootstrapScript, "text/javascript", [:])
        // Loaded by the bootstrap (integrity-checked) and as the program's Worker.
        case "/display.js" where servesScripts: return (displayScript, "text/javascript", [:])
        case "/worker.js" where servesScripts:
            guard let policy = workerPolicy else { return nil }
            return (workerScript, "text/javascript", ["Content-Security-Policy": policy])
        default: return nil
        }
    }

    public static func load(reference: AegisRuntimeReference, reader: @escaping Reader) async throws -> Self {
        try await load(reference: reference, reader: reader, timeoutNanoseconds: 10_000_000_000)
    }

    static func cacheKey(for reference: AegisRuntimeReference) -> String {
        "\(reference.id)\0\(reference.version)\0\(reference.manifestSha256)"
    }

    static func load(reference: AegisRuntimeReference, reader: @escaping Reader,
                     timeoutNanoseconds: UInt64) async throws -> Self {
        let key = cacheKey(for: reference)
        // Installed runtime bytes are immutable for id + version + manifest hash: verify once per process.
        if let cached = VerifiedAegisAssetsCache.shared.value(for: key) {
            guard !Task.isCancelled else { throw AegisRuntimeLoadError.cancelled }
            return cached
        }
        let verified = try await loadUncached(reference: reference, reader: reader, timeoutNanoseconds: timeoutNanoseconds)
        VerifiedAegisAssetsCache.shared.store(verified, for: key)
        return verified
    }

    private static func loadUncached(reference: AegisRuntimeReference, reader: @escaping Reader,
                                     timeoutNanoseconds: UInt64) async throws -> Self {
        let settlement = AssetLoadSettlement<VerifiedAegisAssets>()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                guard settlement.install(continuation) else { return }
                let timer = Task.detached { [weak settlement] in
                    try? await Task.sleep(nanoseconds: timeoutNanoseconds)
                    settlement?.finish(.failure(AegisRuntimeLoadError.timeout), stopReader: true)
                }
                settlement.installTimer(timer)
                let work = Task.detached { [weak settlement] in
                    do {
                        let value = try await loadVerified(reference: reference, reader: reader)
                        settlement?.finish(.success(value), stopReader: false)
                    } catch {
                        settlement?.finish(.failure(error), stopReader: false)
                    }
                }
                settlement.installReader(work)
                if Task.isCancelled { settlement.cancel() }
            }
        } onCancel: {
            settlement.cancel()
        }
    }

    private static func loadVerified(reference: AegisRuntimeReference, reader: @escaping Reader) async throws -> Self {
        let manifestBytes = try await reader("manifest.json")
        guard !Task.isCancelled else { throw AegisRuntimeLoadError.cancelled }
        guard manifestBytes.count <= AegisRuntimeLimits.manifestBytes else { throw AegisRuntimeLoadError.invalidManifest }
        let ownedManifest = Data(manifestBytes.map { $0 })
        guard digest(ownedManifest) == reference.manifestSha256 else { throw AegisRuntimeLoadError.invalidManifest }
        // The artifact's runtime reference names the runtime; each has its own generated schemas,
        // file budget and, for `aegis-quickjs-ui`, a list of on-demand modules.
        let ui = reference.id == AegisUiRuntimeDecoder.runtimeId
        let assets: AegisRuntimeAssets
        let modules: [AegisRuntimeAsset]
        let imageLimits: AegisUiImageLimits?
        do {
            if ui {
                let manifest = try AegisUiRuntimeDecoder.manifest(ownedManifest)
                guard manifest.runtimeId == reference.id, manifest.runtimeVersion == reference.version else {
                    throw AegisRuntimeLoadError.invalidManifest
                }
                assets = manifest.assets
                modules = manifest.modules
                imageLimits = manifest.imageLimits
            } else {
                let manifest = try AegisRuntimeDecoder.manifest(ownedManifest)
                guard manifest.runtimeId == reference.id, manifest.runtimeVersion == reference.version else {
                    throw AegisRuntimeLoadError.invalidManifest
                }
                assets = manifest.assets
                modules = []
                imageLimits = nil
            }
        } catch { throw AegisRuntimeLoadError.invalidManifest }
        let budget = ui ? AegisUiRuntimeLimits.runtimeBytes : AegisRuntimeLimits.runtimeBytes
        let entries = [assets.bootstrapHtml, assets.bootstrapScript, assets.displayScript, assets.workerScript]
        var verified: [String: Data] = [:]
        var total = 0
        for entry in entries {
            guard !Task.isCancelled else { throw AegisRuntimeLoadError.cancelled }
            let input = try await reader(entry.assetKey)
            guard !Task.isCancelled else { throw AegisRuntimeLoadError.cancelled }
            guard input.count == entry.sizeBytes, input.count <= budget,
                  total + input.count <= budget else {
                throw AegisRuntimeLoadError.invalidAsset
            }
            let bytes = Data(input.map { $0 })
            total += bytes.count
            guard bytes.count == entry.sizeBytes, total <= budget,
                  digest(bytes) == entry.sha256 else { throw AegisRuntimeLoadError.invalidAsset }
            verified[entry.assetKey] = bytes
        }
        guard let html = verified[assets.bootstrapHtml.assetKey],
              let bootstrap = verified[assets.bootstrapScript.assetKey],
              let display = verified[assets.displayScript.assetKey],
              let worker = verified[assets.workerScript.assetKey],
              String(data: html, encoding: .utf8) != nil,
              String(data: bootstrap, encoding: .utf8) != nil,
              let displayText = String(data: display, encoding: .utf8),
              let workerText = String(data: worker, encoding: .utf8) else {
            throw AegisRuntimeLoadError.invalidAsset
        }
        let servesScripts = ui && reference.version != "2.0.0"
        // A page that serves its Worker must state the policy the Worker runs under.
        guard !servesScripts || pagePolicy(html) != nil else { throw AegisRuntimeLoadError.invalidAsset }
        return Self(bootstrapHTML: html, bootstrapScript: bootstrap,
                    displaySource: displayText, workerSource: workerText,
                    displayScript: display, workerScript: worker, ui: ui,
                    servesScripts: servesScripts,
                    modules: Dictionary(modules.map { ($0.assetKey, $0) }, uniquingKeysWith: { first, _ in first }),
                    imageLimits: imageLimits)
    }

    /// As long as the Web host waits for a module.
    static let moduleReadTimeoutNanoseconds: UInt64 = 10_000_000_000

    /// One on-demand module named in this runtime's verified manifest, read through the Host's
    /// reader and checked against the manifest's length and hash before any of it reaches the page.
    /// The reader may ignore cancellation: the call still settles at the deadline and late bytes
    /// are dropped.
    public func module(_ assetKey: String, reader: @escaping Reader) async throws -> String {
        try await module(assetKey, reader: reader, timeoutNanoseconds: Self.moduleReadTimeoutNanoseconds)
    }

    func module(_ assetKey: String, reader: @escaping Reader, timeoutNanoseconds: UInt64) async throws -> String {
        if let cached = moduleSources.value(for: assetKey) { return cached }
        guard let descriptor = modules[assetKey] else { throw AegisModuleReadError.unavailable }
        guard (1...Int64(AegisUiRuntimeLimits.runtimeBytes)).contains(descriptor.sizeBytes) else {
            throw AegisModuleReadError.lengthMismatch
        }
        let settlement = AssetLoadSettlement<String>(cancelled: AegisModuleReadError.cancelled)
        let text: String = try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                guard settlement.install(continuation) else { return }
                let timer = Task.detached { [weak settlement] in
                    try? await Task.sleep(nanoseconds: timeoutNanoseconds)
                    settlement?.finish(.failure(AegisModuleReadError.timeout), stopReader: true)
                }
                settlement.installTimer(timer)
                let work = Task.detached { [weak settlement] in
                    let input: Data
                    do { input = try await reader(descriptor.assetKey) }
                    catch {
                        settlement?.finish(.failure(Task.isCancelled ? AegisModuleReadError.cancelled : AegisModuleReadError.readFailed), stopReader: false)
                        return
                    }
                    let bytes = Data(input.map { $0 })
                    if Int64(bytes.count) > descriptor.sizeBytes {
                        settlement?.finish(.failure(AegisModuleReadError.tooLarge), stopReader: false)
                        return
                    }
                    guard Int64(bytes.count) == descriptor.sizeBytes else {
                        settlement?.finish(.failure(AegisModuleReadError.lengthMismatch), stopReader: false)
                        return
                    }
                    guard Self.digest(bytes) == descriptor.sha256 else {
                        settlement?.finish(.failure(AegisModuleReadError.hashMismatch), stopReader: false)
                        return
                    }
                    guard let source = String(data: bytes, encoding: .utf8) else {
                        settlement?.finish(.failure(AegisModuleReadError.encoding), stopReader: false)
                        return
                    }
                    settlement?.finish(.success(source), stopReader: false)
                }
                settlement.installReader(work)
                if Task.isCancelled { settlement.cancel() }
            }
        } onCancel: {
            settlement.cancel()
        }
        moduleSources.store(text, for: assetKey)
        return text
    }

    /// Reads and verifies one answer-authorized raster image under a hard deadline and task
    /// cancellation. An uncooperative reader that ignores cancellation still settles to `nil` at
    /// the deadline and late bytes are dropped.
    func image(
        _ imageKey: String,
        reader: @escaping AegisImageReader,
        timeoutNanoseconds: UInt64 = VerifiedAegisAssets.moduleReadTimeoutNanoseconds
    ) async -> (mediaType: String, bytes: Data)? {
        guard let limits = imageLimits, AegisHostImageValidator.isValidKey(imageKey) else { return nil }
        let settlement = AssetLoadSettlement<(String, Data)?>(cancelled: AegisRuntimeLoadError.cancelled)
        let resolved: (String, Data)? = try? await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                guard settlement.install(continuation) else { return }
                let timer = Task.detached { [weak settlement] in
                    try? await Task.sleep(nanoseconds: timeoutNanoseconds)
                    settlement?.finish(.success(nil), stopReader: true)
                }
                settlement.installTimer(timer)
                let work = Task.detached { [weak settlement] in
                    let input: Data?
                    do { input = try await reader(imageKey, limits.maxBytes) }
                    catch {
                        settlement?.finish(.success(nil), stopReader: false)
                        return
                    }
                    guard !Task.isCancelled, let input else {
                        settlement?.finish(.success(nil), stopReader: false)
                        return
                    }
                    let bytes = Data(input.map { $0 })
                    guard let checked = AegisHostImageValidator.inspect(bytes, limits: limits) else {
                        settlement?.finish(.success(nil), stopReader: false)
                        return
                    }
                    settlement?.finish(.success((checked.mediaType, bytes)), stopReader: false)
                }
                settlement.installReader(work)
                if Task.isCancelled { settlement.cancel() }
            }
        } onCancel: {
            settlement.cancel()
        }
        return resolved.map { (mediaType: $0.0, bytes: $0.1) }
    }

    static func digest(_ bytes: Data) -> String {
        SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }
}

/// Runtime bytes that already passed verification, keyed by the exact manifest SHA-256. A failed
/// verification is never stored, so the next load reads and checks again.
final class VerifiedAegisAssetsCache: @unchecked Sendable {
    static let shared = VerifiedAegisAssetsCache()
    private let lock = NSLock()
    private var entries: [String: VerifiedAegisAssets] = [:]

    func value(for manifestSha256: String) -> VerifiedAegisAssets? {
        lock.lock(); defer { lock.unlock() }
        return entries[manifestSha256]
    }

    func store(_ assets: VerifiedAegisAssets, for manifestSha256: String) {
        lock.lock(); defer { lock.unlock() }
        if entries[manifestSha256] == nil { entries[manifestSha256] = assets }
    }

    func removeAll() {
        lock.lock(); defer { lock.unlock() }
        entries.removeAll()
    }
}

/// Why an on-demand module was not given to the page. The raw value is the code Web and Android
/// hosts report; `cancelled` means the view stopped and is not reported.
public enum AegisModuleReadError: String, Error, Sendable {
    case unavailable = "module_unavailable"
    case readFailed = "asset_read_failed"
    case timeout = "asset_timeout"
    case tooLarge = "asset_too_large"
    case lengthMismatch = "asset_length_mismatch"
    case hashMismatch = "asset_hash_mismatch"
    case encoding = "asset_encoding"
    case cancelled = "cancelled"
}

/// Module sources that passed verification, shared by every instance of one verified runtime.
final class AegisModuleSources: @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [String: String] = [:]

    func value(for assetKey: String) -> String? {
        lock.lock(); defer { lock.unlock() }
        return entries[assetKey]
    }

    func store(_ source: String, for assetKey: String) {
        lock.lock(); defer { lock.unlock() }
        if entries[assetKey] == nil { entries[assetKey] = source }
    }
}

public enum AegisRuntimeLoadError: String, Error, Sendable {
    case invalidManifest = "invalid_manifest"
    case invalidAsset = "invalid_asset"
    case cancelled = "cancelled"
    case timeout = "asset_timeout"
}

private final class AssetLoadSettlement<Value: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private let cancellation: Error
    private var continuation: CheckedContinuation<Value, Error>?
    private var timer: Task<Void, Never>?
    private var reader: Task<Void, Never>?
    private var cancelled = false

    init(cancelled cancellation: Error = AegisRuntimeLoadError.cancelled) { self.cancellation = cancellation }

    func install(_ next: CheckedContinuation<Value, Error>) -> Bool {
        lock.lock()
        let stopped = cancelled
        if !stopped { continuation = next }
        lock.unlock()
        if stopped { next.resume(throwing: cancellation) }
        return !stopped
    }

    func installTimer(_ task: Task<Void, Never>) {
        lock.lock()
        let stopped = continuation == nil
        if !stopped { timer = task }
        lock.unlock()
        if stopped { task.cancel() }
    }

    func installReader(_ task: Task<Void, Never>) {
        lock.lock()
        let stopped = continuation == nil
        if !stopped { reader = task }
        lock.unlock()
        if stopped { task.cancel() }
    }

    func cancel() {
        lock.lock(); cancelled = true; lock.unlock()
        finish(.failure(cancellation), stopReader: true)
    }

    func finish(_ result: Result<Value, Error>, stopReader: Bool) {
        lock.lock()
        let next = continuation
        continuation = nil
        let timerTask = timer
        timer = nil
        let readerTask = reader
        reader = nil
        lock.unlock()
        guard let next else { return }
        timerTask?.cancel()
        if stopReader { readerTask?.cancel() }
        next.resume(with: result)
    }
}
