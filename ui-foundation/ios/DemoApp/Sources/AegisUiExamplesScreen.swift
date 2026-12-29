import Foundation
import LittlePressAegis
import LittlePressContracts
import SwiftUI

/// The example programs packaged with the `aegis-quickjs-ui` runtime: programs that draw real
/// controls, charts and 3D scenes, (on 2.2.0) cinematic scenes, and (on 2.3.0) a board whose scene is
/// drawn with three.js. Nothing here calls a model.
@available(iOS 18.0, *)
struct AegisUiExamplesScreen: View {
    struct Example: Identifiable, Hashable {
        let id: String
        let title: String
        /// The runtime folder the example is packaged in; the cinematic scenes need 2.2.0.
        var runtime = "2.0.0"
        /// Lets its `<ThreeScene>` draw with three.js; needs 2.3.0.
        var sceneScripts = false
    }

    static let examples: [Example] = [
        Example(id: "budget", title: cityWalkText("Monthly budget", "每月预算")),
        Example(id: "orbits", title: cityWalkText("Planet orbits", "行星轨道")),
        Example(id: "projectile", title: cityWalkText("Projectile", "抛体运动")),
        Example(id: "bounce", title: cityWalkText("Bouncing ball", "弹跳小球")),
        Example(id: "surface", title: cityWalkText("3D surface", "三维曲面")),
        Example(id: "world-obeys", title: cityWalkText("Type a line, the world obeys", "输入代码改变世界"), runtime: "2.2.0"),
        Example(id: "galaxy-forge", title: cityWalkText("Galaxy forge", "星系锻造炉"), runtime: "2.2.0"),
        Example(id: "shape-shifter", title: cityWalkText("Shape shifter", "变形雕塑"), runtime: "2.2.0"),
        Example(id: "sunset-flock", title: cityWalkText("Sunset murmuration", "日落鸟群"), runtime: "2.2.0"),
        Example(id: "data-city", title: cityWalkText("Sales city", "数据之城"), runtime: "2.2.0"),
        Example(id: "glass-nave", title: cityWalkText("Nave of light", "光之长廊"), runtime: "2.2.0"),
        Example(id: "seed-hill", title: cityWalkText("Seed hill", "种子山坡"), runtime: "2.2.0"),
        Example(id: "pump-station", title: cityWalkText("Pump station", "取水泵站"), runtime: "2.3.0", sceneScripts: true)
    ]

    @State private var selected = AegisUiExamplesScreen.examples[0]
    @State private var host: AegisUiExampleHost?
    @State private var failure = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Picker(cityWalkText("Example", "示例"), selection: $selected) {
                    ForEach(Self.examples) { Text($0.title).tag($0) }
                }
                .pickerStyle(.menu)
                .accessibilityIdentifier("aegis-ui-example-picker")
                if let host {
                    // A new example is a new program: give its surface a new identity so it starts.
                    AegisUiExampleContent(host: host).id(ObjectIdentifier(host))
                } else if failure {
                    Text(cityWalkText("The example files could not be loaded.", "无法读取示例文件。")).padding()
                } else {
                    ProgressView().frame(maxWidth: .infinity).frame(height: 240)
                }
                Text(cityWalkText("Interactive example · No model call", "交互示例 · 未调用模型"))
                    .font(.caption).foregroundStyle(.secondary)
            }
            .padding(16)
        }
        .accessibilityIdentifier("aegis-ui-examples-scroll")
        .navigationTitle(cityWalkText("Interface programs", "界面程序"))
        .navigationBarTitleDisplayMode(.inline)
        .task(id: selected) {
            host?.controller.dispose()
            host = nil
            failure = false
            do { host = try AegisUiExampleHost(example: selected.id, runtime: selected.runtime, sceneScripts: selected.sceneScripts) } catch { failure = true }
        }
        .onDisappear { host?.controller.dispose() }
    }
}

/// The program in a card, and under it the last thing the program told the Host.
@available(iOS 18.0, *)
private struct AegisUiExampleContent: View {
    @ObservedObject var host: AegisUiExampleHost

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            AegisSurface(controller: host.controller)
                .frame(maxWidth: .infinity)
                .background(.background, in: RoundedRectangle(cornerRadius: 16))
                .clipShape(RoundedRectangle(cornerRadius: 16))
                .overlay(RoundedRectangle(cornerRadius: 16).stroke(Color.gray.opacity(0.25)))
            if let report = host.lastReport {
                // What the program told the Host with `lp.report`; a Host would log or act on it.
                Text(cityWalkText("The program reported: \(report)", "程序上报：\(report)"))
                    .font(.footnote).foregroundStyle(.secondary)
                    .accessibilityIdentifier("aegis-ui-example-report")
            }
        }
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

    init(example name: String, runtime: String = "2.0.0", sceneScripts: Bool = false) throws {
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
            sceneScripts: sceneScripts)
        controller = AegisController(configuration: configuration)
    }
}
