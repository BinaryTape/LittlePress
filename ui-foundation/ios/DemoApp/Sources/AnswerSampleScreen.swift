import CryptoKit
import Foundation
import LittlePressAegis
import LittlePressContracts
import LittlePressSwiftUI
import SwiftUI
import UIKit

/// One recorded answer, played as a chat app receives it: the first compiled artifact as a snapshot,
/// then only updates, applied to a new `LittlePressSurfaceStream` at a model's pace. It plays when it
/// opens; the top bar stops it, or plays it again.
@available(iOS 18.0, *)
struct AnswerSampleScreen: View {
    let pager: ExamplePager
    @StateObject private var model: AnswerSampleModel
    @AppStorage(DemoLook.detailsKey) private var showDetails = false

    init(id: String, pager: ExamplePager) {
        self.pager = pager
        _model = StateObject(wrappedValue: AnswerSampleModel(id))
    }

    var body: some View {
        // An answer has no frame of its own, so the SDK gives it a margin of 16 pt.
        ExamplePage(id: "answer-sample-scroll", margin: 0) {
            if let problem = model.problem {
                ProblemCard(message: problem).padding(.horizontal, 16)
            } else if let playback = model.playback {
                // A new playback is a new surface, so its entrance plays again.
                AnswerPlaybackContent(playback: playback, showDetails: showDetails).id(ObjectIdentifier(playback))
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { pager }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if let playback = model.playback { AnswerPlayStopButton(playback: playback, play: model.play) }
            }
        }
        .onAppear { if model.playback == nil { model.play() } }
        .onDisappear { model.stop() }
    }
}

/// One sample's recording and the playback of it.
@MainActor final class AnswerSampleModel: ObservableObject {
    /// The recording, or nil with `problem` set when it could not be read.
    let events: [AnswerStreamEvent]?
    let problem: String?
    @Published private(set) var playback: AnswerPlayback?
    private let id: String

    init(_ id: String, samples: PlaygroundSamples = PlaygroundSamples()) {
        self.id = id
        do {
            events = try samples.answerEvents(id)
            problem = nil
        } catch {
            events = nil
            problem = error.localizedDescription
        }
    }

    /// Plays the sample from the start on a new stream.
    func play() {
        guard let events else { return }
        playback?.stop()
        playback = AnswerPlayback(events: events, paced: true, authorizedImages: AnswerPlayback.authorizedImages(for: id))
    }

    /// Stops where it is; what was drawn stays.
    func stop() { playback?.stop() }
}

/// Stop while the playback runs, Play again once it has stopped or finished.
@available(iOS 18.0, *)
private struct AnswerPlayStopButton: View {
    @ObservedObject var playback: AnswerPlayback
    let play: () -> Void

    var body: some View {
        if playback.playing {
            Button { playback.stop() } label: { Image(systemName: "stop.fill") }
                .accessibilityLabel(cityWalkText("Stop", "停止"))
                .accessibilityIdentifier("answer-stop")
        } else {
            Button(action: play) { Image(systemName: "arrow.counterclockwise") }
                .accessibilityLabel(cityWalkText("Play again", "重新播放"))
                .accessibilityIdentifier("answer-play")
        }
    }
}

/// What the stream has taken so far, and the answer as drawn.
@available(iOS 18.0, *)
private struct AnswerPlaybackContent: View {
    @ObservedObject var playback: AnswerPlayback
    let showDetails: Bool
    @Environment(\.programAppearance) private var programAppearance
    @StateObject private var programs = AegisViewStore()
    @State private var exportNotice: String?
    private let installed = InstalledAnswerRuntime()

    private var aegisBuilder: StaticAegisBlockBuilder? {
        guard playback.done, playback.refused.isEmpty else { return nil }
        let scripts = playback.scripts
        let images = playback.authorizedImages
        let allowedKeys = Set(images.keys)
        let imageAccess: AegisImageAccess? = allowedKeys.isEmpty ? nil : AegisImageAccess(
            scope: ObjectIdentifier(playback),
            allowedKeys: allowedKeys,
            read: { key, maxBytes in
                guard let name = images[key],
                      let url = Bundle.main.url(forResource: name, withExtension: "webp", subdirectory: "images") else {
                    return nil
                }
                let file = try FileHandle(forReadingFrom: url)
                defer { try? file.close() }
                guard let data = try file.read(upToCount: maxBytes + 1), data.count <= maxBytes else {
                    return nil
                }
                return data
            }
        )
        let imageSaveAccess = AegisImageSaveAccess(
            scope: ObjectIdentifier(playback),
            save: { filename, _, data in
                do {
                    let result = try await AnswerImageShareSheet.share(filename: filename, data: data)
                    exportNotice = result == .saved
                        ? cityWalkText("Saved \(filename)", "已保存 \(filename)")
                        : cityWalkText("Save cancelled", "已取消保存")
                } catch {
                    exportNotice = cityWalkText("The image couldn't be saved. Try again.", "图片没有保存成功，请重试。")
                }
            }
        )
        return createAnswerAegisBuilder(store: programs, readSource: { key, request in
            guard let encoded = scripts[key], !request.isCancelled,
                  encoded.utf8.count <= ((request.maxBytes + 2) / 3) * 4,
                  let bytes = Data(base64Encoded: encoded), bytes.count <= request.maxBytes else {
                throw CocoaError(.fileReadNoSuchFile)
            }
            return bytes
        }, installedRuntime: { installed?.reader(for: $0) }, imageAccess: imageAccess,
           imageSaveAccess: imageSaveAccess,
           appearance: { [programAppearance] (_: StaticRenderContext) in programAppearance })
    }

    var body: some View {
        // A refused part means what is drawn may be incomplete, so that always shows.
        if showDetails || !playback.refused.isEmpty {
            Text(playback.status)
                .font(.caption.monospacedDigit())
                .foregroundStyle(Shell.quiet)
                .padding(.horizontal, 16)
                .accessibilityIdentifier("answer-status")
        }
        if let exportNotice {
            Text(exportNotice)
                .font(.caption)
                .foregroundStyle(Shell.quiet)
                .padding(.horizontal, 16)
                .accessibilityIdentifier("answer-export-notice")
        }
        LittlePressWidgetSurface(stream: playback.stream, aegisBlockBuilder: aegisBuilder)
            .frame(maxWidth: .infinity, alignment: .topLeading)
            .onDisappear { programs.clear() }
            .onChange(of: playback.done) { _, done in if !done { programs.clear() } }
    }
}

/// Presents the system share sheet for an exported PNG file (supporting Save Image, Save to Files,
/// AirDrop, etc.) and cleans up the temporary directory once the sheet finishes.
@MainActor private enum AnswerImageShareSheet {
    enum Failure: Error { case noPresenter }

    static func share(filename: String, data: Data) async throws -> LittlePressSaveResult {
        let manager = FileManager.default
        let directory = manager.temporaryDirectory
            .appendingPathComponent("LittlePressExport-\(UUID().uuidString)", isDirectory: true)
        try manager.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? manager.removeItem(at: directory) }
        let file = directory.appendingPathComponent(filename, isDirectory: false)
        try data.write(to: file, options: .withoutOverwriting)
        guard let presenter = topPresenter() else { throw Failure.noPresenter }
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        if let popover = sheet.popoverPresentationController {
            popover.sourceView = presenter.view
            popover.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 1, height: 1)
            popover.permittedArrowDirections = []
        }
        return try await withCheckedThrowingContinuation { continuation in
            var resumed = false
            sheet.completionWithItemsHandler = { _, completed, _, error in
                guard !resumed else { return }
                resumed = true
                if let error { continuation.resume(throwing: error) }
                else { continuation.resume(returning: completed ? .saved : .cancelled) }
            }
            presenter.present(sheet, animated: true)
        }
    }

    private static func topPresenter() -> UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let window = scenes.flatMap(\.windows).first(where: \.isKeyWindow)
            ?? scenes.flatMap(\.windows).first
        var presenter = window?.rootViewController
        while let next = presenter?.presentedViewController, !next.isBeingDismissed {
            presenter = next
        }
        return presenter
    }
}

/// The `aegis-quickjs-ui` runtimes packaged in the app, by the pin an answer's program names.
/// Also used by Chat.
struct InstalledAnswerRuntime {
    private struct Entry {
        let pin: AegisRuntimeReference
        let root: URL
        let keys: Set<String>
    }

    private let entries: [Entry]

    init?() {
        var loaded: [Entry] = []
        for versionDir in ["2.0.0", "2.1.0", "2.2.0", "2.3.0"] {
            guard let root = Bundle.main.resourceURL?.appendingPathComponent(versionDir, isDirectory: true),
                  let bytes = try? Data(contentsOf: root.appendingPathComponent("manifest.json")),
                  let manifest = try? AegisUiRuntimeDecoder.manifest(bytes) else { continue }
            let pin = AegisRuntimeReference(
                id: manifest.runtimeId,
                version: manifest.runtimeVersion,
                manifestSha256: SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
            )
            let keys = Set(["manifest.json", "bootstrap.html", "bootstrap.js", "display.js", "worker.js"]
                + manifest.modules.map(\.assetKey))
            loaded.append(Entry(pin: pin, root: root, keys: keys))
        }
        guard !loaded.isEmpty else { return nil }
        entries = loaded
    }

    func reader(for requested: AegisRuntimeReference) -> VerifiedAegisAssets.Reader? {
        guard let entry = entries.first(where: { $0.pin == requested }) else { return nil }
        let root = entry.root
        let keys = entry.keys
        return { key in
            guard keys.contains(key) else { throw CocoaError(.fileReadNoSuchFile) }
            let file = try FileHandle(forReadingFrom: root.appendingPathComponent(key))
            defer { try? file.close() }
            return try file.read(upToCount: AegisUiRuntimeLimits.runtimeBytes + 1) ?? Data()
        }
    }
}

/// Hands one recording to a new stream, either all at once or one event every 150 ms (the pace
/// the SDK's `AnswerStream` compiles at by default), and counts what the stream did with each.
@MainActor final class AnswerPlayback: ObservableObject {
    static let interval: Duration = .milliseconds(150)

    let stream = LittlePressSurfaceStream()
    @Published private(set) var snapshots = 0
    @Published private(set) var updates = 0
    @Published private(set) var refused: [String] = []
    @Published private(set) var playing = false
    @Published private(set) var done = false
    private var task: Task<Void, Never>?
    private(set) var scripts: [String: String] = [:]
    private(set) var authorizedImages: [String: String]

    static func authorizedImages(for sampleId: String?) -> [String: String] {
        guard sampleId == "appblock-host-image" else { return [:] }
        return ["hotel_entrance": "hotel-1", "hotel_lobby": "hotel-2"]
    }

    init(events: [AnswerStreamEvent], paced: Bool, authorizedImages: [String: String] = [:]) {
        self.authorizedImages = authorizedImages
        guard paced else {
            events.forEach(apply)
            done = true
            return
        }
        playing = true
        task = Task { [weak self] in
            for (index, event) in events.enumerated() {
                if index > 0 { try? await Task.sleep(for: Self.interval) }
                guard let self, !Task.isCancelled else { return }
                self.apply(event)
            }
            self?.done = true
            self?.playing = false
        }
    }

    /// Stops where it is; what was drawn stays.
    func stop() {
        task?.cancel()
        task = nil
        playing = false
        done = false
        scripts = [:]
        authorizedImages = [:]
    }

    private func apply(_ event: AnswerStreamEvent) {
        let result: SurfaceStreamResult
        switch event {
        case .snapshot(let json):
            let prior = scripts
            if let snapshot = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any],
               let programs = snapshot["scripts"] as? [[String: Any]] {
                for program in programs {
                    if let key = program["asset_key"] as? String,
                       let data = program["content_base64"] as? String {
                        scripts[key] = data
                    }
                }
            }
            result = stream.snapshot(json)
            if case .applied = result { snapshots += 1 } else { scripts = prior }
        case .update(let json):
            result = stream.update(json)
            if case .applied = result { updates += 1 }
        }
        if case .needsSnapshot(let reason) = result { refused.append(reason.rawValue) }
    }

    /// "Revision 27 · 1 snapshot · 24 updates · done", as the web page writes it.
    var status: String {
        guard let revision = stream.revision else { return playing ? cityWalkText("Waiting for the first part…", "等第一段…") : " " }
        var parts = [
            cityWalkText("Revision \(revision)", "第 \(revision) 版"),
            cityWalkText("\(snapshots) snapshot\(snapshots == 1 ? "" : "s")", "\(snapshots) 次快照"),
            cityWalkText("\(updates) update\(updates == 1 ? "" : "s")", "\(updates) 次差量")
        ]
        if !refused.isEmpty {
            parts.append(cityWalkText("\(refused.count) refused (\(refused.joined(separator: ", ")))",
                                      "\(refused.count) 次被拒（\(refused.joined(separator: "、"))）"))
        }
        if done { parts.append(cityWalkText("done", "已完成")) }
        return parts.joined(separator: " · ")
    }
}
