#if os(iOS)
import Foundation
import LittlePressContracts
import SwiftUI

/// Creates the optional inline Answer hook. Keep the store and source reader scoped to this
/// Answer. Resolve installed bytes by the complete runtime identity carried by the artifact.
/// `sceneScripts` is `AegisConfiguration.sceneScripts` for every program of the Answer.
@available(iOS 18.0, *)
@MainActor public func createAnswerAegisBuilder<Context>(
    store: AegisViewStore,
    readSource: @escaping AegisAdmission.SourceReader,
    installedRuntime: @escaping @MainActor (AegisRuntimeReference) -> VerifiedAegisAssets.Reader?,
    imageAccess: AegisImageAccess? = nil,
    imageSaveAccess: AegisImageSaveAccess? = nil,
    sceneScripts: Bool = false,
    appearance: @escaping @MainActor (Context) -> AegisAppearance? = { _ in nil }
) -> @MainActor (StaticNode, Context) -> AnyView {
    { node, context in
        let fallback = (node.props["fallback"] as? [String: Any])?["text"] as? String
            ?? "Interactive block unavailable."
        guard let object = node.props["artifact"] as? [String: Any],
              let bytes = try? JSONSerialization.data(withJSONObject: object, options: .sortedKeys),
              let artifact = try? AegisArtifactDecoder.decode(bytes),
              let reader = installedRuntime(artifact.runtime) else {
            return AnyView(Text(fallback).foregroundStyle(.secondary))
        }
        let cap = (node.props["maxHeight"] as? Int).flatMap { (120...4000).contains($0) ? $0 : nil }
        let configuration = AegisConfiguration(
            artifactBytes: bytes,
            policy: AegisHostPolicy(
                enabled: true, runtimes: [artifact.runtime],
                surfaceActions: [], registeredActions: [], clientEffects: [], fallbackText: fallback
            ),
            readSource: { key, readContext in
                guard key == artifact.source.assetKey else { throw CocoaError(.fileReadNoSuchFile) }
                return try await readSource(key, readContext)
            },
            readRuntime: reader,
            initialState: AegisSnapshot(revision: 0, inputs: [:]),
            actions: [:], setOutput: { _, _, _, _ in .rejected("output_not_declared") },
            openURL: { _ in false },
            maxContentHeight: cap.map { CGFloat($0) } ?? AegisConfiguration.defaultMaxContentHeight,
            appearance: appearance(context),
            imageAccess: imageAccess,
            imageSaveAccess: imageSaveAccess,
            sceneScripts: sceneScripts
        )
        return AnyView(AegisSurface(store: store, key: node.renderPath, configuration: configuration)
            .frame(maxWidth: .infinity))
    }
}
#endif
