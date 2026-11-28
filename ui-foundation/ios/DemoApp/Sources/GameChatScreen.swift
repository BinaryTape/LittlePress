import CryptoKit
import Foundation
import LittlePressAegis
import LittlePressSurfaceSpec
import SwiftUI

@available(iOS 18.0, *)
struct GameChatScreen: View {
    let game: String
    @State private var controller: AegisController?
    @State private var failure = false
    @State private var attempt = 0
    private var title: String { game == "snake" ? cityWalkText("Snake Garden", "贪吃蛇花园") : cityWalkText("Neon Breaker", "星际砖阵") }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack {
                    Spacer(minLength: 28)
                    Text(cityWalkText("Let’s play \(title).", "我想玩\(title)。"))
                        .padding(16).background(Color.blue.opacity(0.1), in: RoundedRectangle(cornerRadius: 18))
                }
                Text(cityWalkText("Assistant", "助手")).font(.subheadline).foregroundStyle(.secondary)
                VStack(spacing: 0) {
                    HStack {
                        Text(title).font(.headline)
                        Spacer()
                        Button(cityWalkText("Restart", "重新开局")) { controller?.dispose(); controller = nil; failure = false; attempt += 1 }
                    }.padding(14)
                    Divider()
                    if let controller {
                        AegisSurface(controller: controller).frame(height: 560).preferredColorScheme(.dark)
                    } else if failure {
                        Text(cityWalkText("Game files unavailable. Retry.", "无法读取游戏，请重试。")).padding()
                    } else {
                        ProgressView().frame(height: 240)
                    }
                }.background(.background, in: RoundedRectangle(cornerRadius: 16))
                    .overlay(RoundedRectangle(cornerRadius: 16).stroke(Color.gray.opacity(0.25)))
                Text(cityWalkText("Interactive example · No model call", "交互示例 · 未调用模型")).font(.caption).foregroundStyle(.secondary)
            }.padding(16)
        }
        .navigationTitle("Aegis")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: attempt) {
            guard controller == nil else { return }
            do { controller = try makeController() } catch { failure = true }
        }
    }

    @MainActor private func makeController() throws -> AegisController {
        guard ["neon-breaker", "snake"].contains(game), let root = Bundle.main.resourceURL?.appendingPathComponent("1.0.0") else { throw AegisSampleError.missingResource }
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
}
