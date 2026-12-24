import CryptoKit
import Foundation
import LittlePressAegis
import LittlePressContracts
import SwiftUI

/// Events the running Aegis program produces for the text agent (`report`, `output`, `action`).
struct LiveSurfaceEvent: Equatable, Sendable {
    let kind: String
    let name: String
    let data: LiveJSON?
}

/// Thin abstraction over `AegisLiveSurfaceHost` so `AegisLiveController` can be unit-tested
/// without mounting a `WKWebView`.
@MainActor
protocol LiveProgramSurface: AnyObject {
    var jobId: String? { get }
    func show(_ artifact: LiveArtifact) throws
    func setInput(name: String, value: LiveJSON) -> Bool
    func clear()
}

enum LiveSurfaceHostError: LocalizedError {
    case digestMismatch
    case missingRuntime
    case otherRuntime(String)
    case assetNotAllowed

    var errorDescription: String? {
        switch self {
        case .digestMismatch: return "The program does not match its digest."
        case .missingRuntime: return "The packaged Aegis UI runtime is missing."
        case .otherRuntime(let version): return "The program was checked on other runtime files than this app has (\(version))."
        case .assetNotAllowed: return "The requested runtime asset is not permitted."
        }
    }
}

/// Hosts one running `aegis-quickjs-ui` program for the Aegis Live stage, mirroring Web
/// `surface.ts` and Android `AegisLiveSurfaceHost`.
@MainActor @available(iOS 18.0, *)
final class AegisLiveSurfaceHost: ObservableObject, LiveProgramSurface {
    @Published private(set) var controller: AegisController?
    @Published private(set) var jobId: String?

    private let runtimeRootProvider: (_ version: String) -> URL?
    private let onEvent: @MainActor (String, LiveSurfaceEvent) -> Void
    private let onStatus: @MainActor (String, String) -> Void

    private var runtimes: [String: PackagedRuntime] = [:]
    private var declaredInputs: Set<String> = []
    private var revision: Int = 0
    private var inputs: [String: Any] = [:]

    private struct PackagedRuntime {
        let root: URL
        let pin: AegisRuntimeReference
        let allowedKeys: Set<String>
    }

    init(
        runtimeRootProvider: @escaping (_ version: String) -> URL? = {
            Bundle.main.resourceURL?.appendingPathComponent($0, isDirectory: true)
        },
        onEvent: @escaping @MainActor (String, LiveSurfaceEvent) -> Void,
        onStatus: @escaping @MainActor (String, String) -> Void
    ) {
        self.runtimeRootProvider = runtimeRootProvider
        self.onEvent = onEvent
        self.onStatus = onStatus
    }

    /// Verifies `artifact`'s SHA-256 digest and creates a new `AegisController` for the stage. The
    /// program runs on the packaged runtime it was checked on, and only on those very files.
    func show(_ artifact: LiveArtifact) throws {
        let sourceData = Data(artifact.program.utf8)
        let actualSha = sha256Hex(sourceData)
        if !artifact.sha256.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
           actualSha != artifact.sha256.lowercased() {
            throw LiveSurfaceHostError.digestMismatch
        }

        let runtime = try packagedRuntime(for: artifact.runtime)
        let meta = artifact.hostMeta ?? [:]
        let inputsSchema = meta.obj("inputs") ?? [:]
        let outputsSchema = meta.obj("outputs") ?? [:]
        let actionsSchema = meta.obj("actions") ?? [:]
        let initialState = meta.obj("state")
        let initialRevision = initialState?["revision"]?.intValue ?? 0
        let initialInputsJSON = initialState?.obj("inputs") ?? [:]
        let initialInputs = initialInputsJSON.mapValues(\.anyValue)
        let jobId = artifact.jobId
        let declaredInputSet = Set(inputsSchema.keys)

        var registrations: [String: AegisActionRegistration] = [:]
        for (name, rawConsequence) in actionsSchema {
            let confirm = rawConsequence.stringValue == "confirm"
            if confirm {
                registrations[name] = try AegisActionRegistration(
                    consequence: .confirm,
                    timeoutMs: 30_000,
                    decode: { args in
                        args as? [String: Any]
                    },
                    authorize: { _ in true },
                    describe: { decoded in
                        let dict = decoded as? [String: Any] ?? [:]
                        let fields = dict.keys.sorted().map { key in
                            AegisConfirmation.Field(
                                arg: key,
                                label: key,
                                value: LiveJSON(any: dict[key]).rawText
                            )
                        }
                        return AegisConfirmation(title: name, fields: fields)
                    },
                    handle: { [weak self] decoded in
                        self?.onEvent(jobId, LiveSurfaceEvent(kind: "action", name: name, data: LiveJSON(any: decoded)))
                        return .succeeded(NSNull())
                    }
                )
            } else {
                registrations[name] = try AegisActionRegistration(
                    consequence: .none,
                    timeoutMs: 30_000,
                    decode: { $0 },
                    authorize: { _ in true },
                    handle: { [weak self] decoded in
                        self?.onEvent(jobId, LiveSurfaceEvent(kind: "action", name: name, data: LiveJSON(any: decoded)))
                        return .succeeded(NSNull())
                    }
                )
            }
        }

        let sanitizedId = String(
            ("job-" + jobId).map { ch in
                (ch.isASCII && (ch.isLetter || ch.isNumber || ch == "." || ch == "_" || ch == "-")) ? ch : "-"
            }.prefix(64)
        )
        let envelope: [String: Any] = [
            "schema_version": "1.0",
            "artifact_id": sanitizedId,
            "artifact_revision": 1,
            "bridge_version": 1,
            "runtime": [
                "id": runtime.pin.id,
                "version": runtime.pin.version,
                "manifest_sha256": runtime.pin.manifestSha256,
            ],
            "source": [
                "asset_key": "program.js",
                "media_type": "text/javascript",
                "size_bytes": sourceData.count,
                "sha256": actualSha,
            ],
            "dependencies": [],
            "inputs": inputsSchema.mapValues(\.anyValue),
            "outputs": outputsSchema.mapValues(\.anyValue),
            "required_actions": Array(registrations.keys).sorted(),
            "client_effects": [],
            "fallback": ["text": "The program is unavailable."],
        ]
        let artifactBytes = try JSONSerialization.data(withJSONObject: envelope)
        let actionNames = Set(registrations.keys)

        let configuration = AegisConfiguration(
            artifactBytes: artifactBytes,
            policy: AegisHostPolicy(
                enabled: true,
                runtimes: [runtime.pin],
                surfaceActions: actionNames,
                registeredActions: actionNames,
                clientEffects: [],
                fallbackText: "The program is unavailable."
            ),
            readSource: { key, context in
                guard key == "program.js", !context.isCancelled, sourceData.count <= context.maxBytes else {
                    throw LiveSurfaceHostError.assetNotAllowed
                }
                return sourceData
            },
            readRuntime: { key in
                guard runtime.allowedKeys.contains(key) else {
                    throw LiveSurfaceHostError.assetNotAllowed
                }
                let file = try FileHandle(forReadingFrom: runtime.root.appendingPathComponent(key))
                defer { try? file.close() }
                return try file.read(upToCount: AegisUiRuntimeLimits.runtimeBytes + 1) ?? Data()
            },
            initialState: AegisSnapshot(revision: initialRevision, inputs: initialInputs),
            actions: registrations,
            setOutput: { [weak self] name, value, expectedRevision, context in
                guard let self, self.jobId == jobId, !context.isCancelled else {
                    return .rejected("disposed")
                }
                guard expectedRevision == self.revision else {
                    return .rejected("stale_revision")
                }
                if self.declaredInputs.contains(name) {
                    self.inputs[name] = value
                }
                self.revision += 1
                let next = AegisSnapshot(revision: self.revision, inputs: self.inputs)
                self.onEvent(jobId, LiveSurfaceEvent(kind: "output", name: name, data: LiveJSON(any: value)))
                return .committed(next)
            },
            openURL: { _ in false },
            onReport: { [weak self] name, data in
                guard let self, self.jobId == jobId else { return }
                self.onEvent(jobId, LiveSurfaceEvent(kind: "report", name: name, data: LiveJSON(any: data)))
            },
            onStatus: { [weak self] status in
                self?.onStatus(jobId, status)
            },
            appearance: appearance,
            sceneScripts: artifact.sceneScripts
        )

        disposeCurrent()
        self.jobId = jobId
        self.declaredInputs = declaredInputSet
        self.revision = initialRevision
        self.inputs = initialInputs
        let controller = AegisController(configuration: configuration)
        // One that arrives while another section is shown waits for this one to be shown again.
        if resting { controller.pause() }
        self.controller = controller
    }

    /// Fast path: pushes a new Host input value into the running program without regenerating it.
    func setInput(name: String, value: LiveJSON) -> Bool {
        guard let controller, declaredInputs.contains(name) else { return false }
        inputs[name] = value.anyValue
        revision += 1
        controller.updateState(AegisSnapshot(revision: revision, inputs: inputs))
        return true
    }

    /// While the Aegis section is hidden its program does not run.
    var resting = false {
        didSet {
            guard resting != oldValue else { return }
            if resting { controller?.pause() } else { controller?.resume() }
        }
    }

    /// What programs draw with; a new one redraws the running program in place.
    var appearance: AegisAppearance? {
        didSet { if appearance != oldValue { controller?.updateAppearance(appearance) } }
    }

    func clear() {
        disposeCurrent()
    }

    private func disposeCurrent() {
        let old = controller
        controller = nil
        jobId = nil
        declaredInputs = []
        revision = 0
        inputs = [:]
        old?.dispose()
    }

    /// The packaged runtimes, one resource folder each, and the one for a program that names none.
    private static let versions: Set = ["2.0.0", "2.1.0", "2.2.0", "2.3.0"]
    private static let defaultVersion = "2.0.0"

    private func packagedRuntime(for pin: AegisRuntimeReference?) throws -> PackagedRuntime {
        let version = pin?.version ?? Self.defaultVersion
        guard Self.versions.contains(version) else { throw LiveSurfaceHostError.otherRuntime(version) }
        let runtime = try runtimes[version] ?? loadPackagedRuntime(version)
        runtimes[version] = runtime
        if let pin, pin != runtime.pin { throw LiveSurfaceHostError.otherRuntime(version) }
        return runtime
    }

    private func loadPackagedRuntime(_ version: String) throws -> PackagedRuntime {
        guard let root = runtimeRootProvider(version) else { throw LiveSurfaceHostError.missingRuntime }
        let manifestData = try Data(contentsOf: root.appendingPathComponent("manifest.json"))
        let manifest = try AegisUiRuntimeDecoder.manifest(manifestData)
        let pin = AegisRuntimeReference(
            id: manifest.runtimeId,
            version: manifest.runtimeVersion,
            manifestSha256: sha256Hex(manifestData)
        )
        let allowed = Set(["manifest.json", "bootstrap.html", "bootstrap.js", "display.js", "worker.js"] + manifest.modules.map(\.assetKey))
        return PackagedRuntime(root: root, pin: pin, allowedKeys: allowed)
    }
}

func sha256Hex(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}
