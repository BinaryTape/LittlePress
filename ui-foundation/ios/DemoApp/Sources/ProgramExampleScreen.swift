import CryptoKit
import Foundation
import LittlePressAegis
import LittlePressContracts
import SwiftUI

/// The packaged programs that do not run on `aegis-quickjs-ui` 2.0.0: the runtime folder each is packaged in.
let programRuntimes: [String: String] = [
    "neon-breaker": "1.0.0", "snake": "1.0.0",
    "world-obeys": "2.2.0", "galaxy-forge": "2.2.0", "shape-shifter": "2.2.0", "sunset-flock": "2.2.0",
    "data-city": "2.2.0", "glass-nave": "2.2.0", "seed-hill": "2.2.0", "pump-station": "2.3.0",
]

/// The two games run on the first program runtime, which draws in a box of a fixed height and has one look.
private let gameHeight: CGFloat = 540

/// One packaged program, from the top of the screen. It rests while another section is shown.
@available(iOS 18.0, *)
struct ProgramExampleScreen: View {
    let id: String
    let isActive: Bool
    @State private var run = 0

    var body: some View {
        Group {
            if id == "kyoto" { AegisExampleScreen(isActive: isActive) } else { ExamplePage { PackagedProgram(id: id, isActive: isActive) } }
        }
        .id(run)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                MoreMenu { Button { run += 1 } label: { Label(cityWalkText("Start over", "从头开始"), systemImage: "arrow.counterclockwise") } }
            }
        }
    }
}

@available(iOS 18.0, *)
private struct PackagedProgram: View {
    let id: String
    let isActive: Bool
    @Environment(\.programAppearance) private var appearance
    @State private var controller: AegisController?
    /// Keeps what the program committed, for as long as it runs.
    @State private var host: AegisUiExampleHost?
    @State private var failed = false

    private var isGame: Bool { programRuntimes[id] == "1.0.0" }

    var body: some View {
        Group {
            if let controller {
                AegisSurface(controller: controller)
                    .frame(maxWidth: .infinity)
                    .frame(height: isGame ? gameHeight : nil)
                    .clipShape(RoundedRectangle(cornerRadius: 16))
            } else if failed {
                ProblemCard(message: cityWalkText("This program could not be read.", "无法读取这个小程序。"))
            } else {
                ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
            }
        }
        .task {
            guard controller == nil, !failed else { return }
            do {
                if isGame {
                    controller = try makeGameController(id)
                } else {
                    let made = try AegisUiExampleHost(example: id, runtime: programRuntimes[id] ?? "2.0.0", sceneScripts: id == "pump-station", appearance: appearance)
                    host = made
                    controller = made.controller
                }
            } catch { failed = true }
        }
        .onChange(of: appearance) { _, next in if !isGame { controller?.updateAppearance(next) } }
        .onChange(of: isActive) { _, active in if active { controller?.resume() } else { controller?.pause() } }
        .onDisappear { controller?.dispose() }
    }
}

/// Host state for one example: the inputs it shows, the outputs it accepts and its one action.
@MainActor @available(iOS 18.0, *)
final class AegisUiExampleHost: ObservableObject {
    @Published private(set) var lastReport: String?
    private(set) var controller: AegisController!
    private static let budgetCategories = [cityWalkText("Rent", "房租"), cityWalkText("Food", "餐饮"),
                                           cityWalkText("Transport", "交通"), cityWalkText("Savings", "储蓄")]
    private var revision: Int
    private var inputs: [String: Any]

    init(example name: String, runtime: String = "2.0.0", sceneScripts: Bool = false, appearance: AegisAppearance? = nil) throws {
        guard let root = Bundle.main.resourceURL?.appendingPathComponent(runtime, isDirectory: true) else {
            throw AegisSampleError.missingResource
        }
        let example = root.appendingPathComponent("example", isDirectory: true)
        let artifactBytes = try Data(contentsOf: example.appendingPathComponent("\(name)-artifact.json"))
        let artifact = try AegisArtifactDecoder.decode(artifactBytes)
        let stateBytes = try Data(contentsOf: example.appendingPathComponent("\(name)-state.json"))
        guard let state = try JSONSerialization.jsonObject(with: stateBytes) as? [String: Any],
              let revision = state["revision"] as? Int,
              let inputs = state["inputs"] as? [String: Any] else { throw AegisSampleError.invalidState }
        self.revision = revision
        self.inputs = inputs
        // The fixed files plus the on-demand modules the verified manifest lists (the 3D scene).
        let manifest = try AegisUiRuntimeDecoder.manifest(Data(contentsOf: root.appendingPathComponent("manifest.json")))
        let runtimeKeys = Set(["manifest.json", "bootstrap.html", "bootstrap.js", "display.js", "worker.js"]
            + manifest.modules.map(\.assetKey))
        let sourceKey = artifact.source.assetKey
        let actions = Set(artifact.requiredActions)
        var registrations: [String: AegisActionRegistration] = [:]
        if actions.contains("budget.apply") {
            // Applying a budget changes the account, so the SDK asks the user first, outside the
            // program, and shows the amounts the Host is about to apply.
            registrations["budget.apply"] = try AegisActionRegistration(consequence: .confirm, timeoutMs: 30_000,
                decode: { args in
                    // The program sends one amount per category, in the order it shows them.
                    guard let body = args as? [String: Any], Set(body.keys) == ["amounts"],
                          let amounts = body["amounts"] as? [NSNumber], amounts.count == Self.budgetCategories.count,
                          amounts.allSatisfy({ $0.doubleValue.isFinite && $0.doubleValue >= 0 }) else { return nil }
                    return amounts.map(\.intValue)
                },
                authorize: { $0 is [Int] },
                describe: { value in
                    let amounts = value as? [Int] ?? []
                    let lines = zip(Self.budgetCategories, amounts).map { "\($0) \($1)" }.joined(separator: " · ")
                    return AegisConfirmation(
                        title: cityWalkText("Apply this budget", "应用这份预算"),
                        fields: [.init(arg: "amounts", label: cityWalkText("Amounts", "金额"), value: lines)])
                },
                handle: { _ in .succeeded(["applied": true]) })
        }
        let configuration = AegisConfiguration(
            artifactBytes: artifactBytes,
            policy: AegisHostPolicy(enabled: true, runtimes: [artifact.runtime],
                                    surfaceActions: actions, registeredActions: actions, clientEffects: [],
                                    fallbackText: cityWalkText("This example is unavailable.", "这个示例暂时不可用。")),
            readSource: { key, context in
                guard key == sourceKey, !context.isCancelled else { throw AegisSampleError.missingResource }
                let file = try FileHandle(forReadingFrom: example.appendingPathComponent(key)); defer { try? file.close() }
                return try file.read(upToCount: context.maxBytes + 1) ?? Data()
            },
            readRuntime: { key in
                guard runtimeKeys.contains(key) else { throw AegisSampleError.missingResource }
                let file = try FileHandle(forReadingFrom: root.appendingPathComponent(key)); defer { try? file.close() }
                return try file.read(upToCount: AegisUiRuntimeLimits.runtimeBytes + 1) ?? Data()
            },
            initialState: AegisSnapshot(revision: revision, inputs: inputs),
            actions: registrations,
            setOutput: { [weak self] name, value, expected, context in
                guard let self, !context.isCancelled, artifact.outputs[name] != nil, expected == self.revision else {
                    return .rejected("output_rejected")
                }
                self.inputs[name] = value
                self.revision += 1
                return .committed(AegisSnapshot(revision: self.revision, inputs: self.inputs))
            },
            openURL: { _ in false },
            onReport: { [weak self] name, _ in self?.lastReport = name },
            appearance: appearance,
            sceneScripts: sceneScripts)
        controller = AegisController(configuration: configuration)
    }
}

/// One of the two games, on the first program runtime.
@MainActor func makeGameController(_ game: String) throws -> AegisController {
    guard let root = Bundle.main.resourceURL?.appendingPathComponent("1.0.0") else { throw AegisSampleError.missingResource }
    let example = root.appendingPathComponent("example")
    let manifest = try Data(contentsOf: root.appendingPathComponent("manifest.json"))
    let manifestValue = try JSONSerialization.jsonObject(with: manifest) as? [String: Any]
    guard let runtimeID = manifestValue?["runtime_id"] as? String, let version = manifestValue?["runtime_version"] as? String else { throw AegisSampleError.invalidState }
    let hash = SHA256.hash(data: manifest).map { String(format: "%02x", $0) }.joined()
    let pin = AegisRuntimeReference(id: runtimeID, version: version, manifestSha256: hash)
    let artifact = try Data(contentsOf: example.appendingPathComponent("\(game)-artifact.json"))
    let stateBytes = try Data(contentsOf: example.appendingPathComponent("\(game)-state.json"))
    guard let state = try JSONSerialization.jsonObject(with: stateBytes) as? [String: Any], let revision = state["revision"] as? Int, var inputs = state["inputs"] as? [String: Any] else { throw AegisSampleError.invalidState }
    inputs["locale"] = Locale.current.language.languageCode?.identifier == "zh" ? "zh-CN" : "en"
    let sourceKey = "\(game).js"
    let configuration = AegisConfiguration(artifactBytes: artifact,
        policy: AegisHostPolicy(enabled: true, runtimes: [pin], surfaceActions: [], registeredActions: [], clientEffects: [], fallbackText: cityWalkText("The game is unavailable. Retry.", "游戏暂不可用，请重试。")),
        readSource: { key, context in
            guard key == sourceKey, !context.isCancelled else { throw AegisSampleError.missingResource }
            let file = try FileHandle(forReadingFrom: example.appendingPathComponent(key)); defer { try? file.close() }
            return try file.read(upToCount: context.maxBytes + 1) ?? Data()
        }, readRuntime: { key in
            guard ["manifest.json", "bootstrap.html", "bootstrap.js", "display.js", "worker.js"].contains(key) else { throw AegisSampleError.missingResource }
            let file = try FileHandle(forReadingFrom: root.appendingPathComponent(key)); defer { try? file.close() }
            return try file.read(upToCount: AegisRuntimeLimits.runtimeBytes + 1) ?? Data()
        }, initialState: AegisSnapshot(revision: revision, inputs: inputs), actions: [:],
        setOutput: { _, _, _, _ in .rejected("output_not_declared") }, openURL: { _ in false })
    return AegisController(configuration: configuration)
}
