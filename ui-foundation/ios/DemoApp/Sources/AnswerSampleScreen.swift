import CryptoKit
import Foundation
import LittlePressAegis
import LittlePressContracts
import LittlePressSwiftUI
import SwiftUI
import UIKit

/// The web Playground's LP-MDX page: an assistant's streaming LP-MDX reply drawn by
/// LittlePress as it is written. Each sample is a recording of what a chat app's backend sends
/// while its model writes: the first compiled artifact as a snapshot, then only updates. As on the
/// web page, nothing is drawn until Play; Play applies them to a new `LittlePressSurfaceStream` at a
/// model's pace.
@available(iOS 18.0, *)
struct AnswerSampleScreen: View {
    @StateObject private var model = AnswerSampleModel()

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if let listError = model.listError {
                    ContentUnavailableView(cityWalkText("Answers unavailable", "回答样例暂不可用"),
                                           systemImage: "exclamationmark.triangle", description: Text(listError))
                } else {
                    controls
                    if let sampleError = model.sampleError {
                        // Only this sample: the picker above still offers the others.
                        ContentUnavailableView(cityWalkText("Sample unavailable", "这个样例暂不可用"),
                                               systemImage: "exclamationmark.triangle", description: Text(sampleError))
                    } else if let playback = model.playback {
                        // A new playback is a new surface, so its entrance plays again.
                        AnswerPlaybackContent(playback: playback)
                            .id(ObjectIdentifier(playback))
                    } else {
                        Text(cityWalkText("Press Play to see the answer drawn as it is written.", "点“播放”，看回答边写边画出来。"))
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 40)
                            .accessibilityIdentifier("answer-placeholder")
                    }
                }
            }
            .padding(16)
        }
        .accessibilityIdentifier("answer-sample-scroll")
        .navigationTitle("LP-MDX")
        .navigationBarTitleDisplayMode(.inline)
        .task { model.load() }
        .onDisappear { model.stop() }
    }

    /// The sample picker, and Play or, while it plays, Stop.
    private var controls: some View {
        HStack(spacing: 12) {
            Picker(cityWalkText("Example", "示例"), selection: Binding(get: { model.selected }, set: { if $0 != model.selected { model.select($0) } })) {
                ForEach(model.entries) { Text($0.title.text).tag(Optional($0.id)) }
            }
            .pickerStyle(.menu)
            .accessibilityIdentifier("answer-sample-picker")
            Spacer(minLength: 0)
            if let playback = model.playback {
                AnswerPlayStopButton(playback: playback, play: model.play)
            } else {
                AnswerPlayButton(action: model.play)
                    .disabled(model.events == nil)
            }
        }
    }
}

/// What the Answer page holds: the samples, the chosen one's recording and the playback of it.
/// A sample that cannot be read leaves the list usable; choosing another clears the error.
@MainActor final class AnswerSampleModel: ObservableObject {
    @Published private(set) var entries: [AnswerSampleEntry] = []
    @Published private(set) var selected: String?
    /// The chosen sample's recording, ready for Play; nil when it could not be read.
    @Published private(set) var events: [AnswerStreamEvent]?
    @Published private(set) var playback: AnswerPlayback?
    /// The list itself could not be read, so there is nothing to choose.
    @Published private(set) var listError: String?
    /// The chosen sample could not be read.
    @Published private(set) var sampleError: String?
    private let samples: PlaygroundSamples

    init(samples: PlaygroundSamples = PlaygroundSamples()) { self.samples = samples }

    /// Reads the list once and chooses its first sample.
    func load() {
        guard entries.isEmpty, listError == nil else { return }
        do {
            entries = try samples.answerSamples()
            select(entries.first?.id)
        } catch {
            listError = error.localizedDescription
        }
    }

    /// Another sample stops what plays and waits for Play, with nothing drawn yet.
    func select(_ id: String?) {
        playback?.stop()
        playback = nil
        selected = id
        events = nil
        sampleError = nil
        guard let id else { return }
        do {
            events = try samples.answerEvents(id)
        } catch {
            sampleError = error.localizedDescription
        }
    }

    /// Plays the chosen sample from the start on a new stream.
    func play() {
        guard let events else { return }
        playback?.stop()
        playback = AnswerPlayback(
            events: events,
            paced: true,
            authorizedImages: AnswerPlayback.authorizedImages(for: selected)
        )
    }

    /// Stops where it is; what was drawn stays.
    func stop() { playback?.stop() }
}

@available(iOS 18.0, *)
private struct AnswerPlayButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) { Label(cityWalkText("Play", "播放"), systemImage: "play.fill") }
            .buttonStyle(.borderedProminent)
            .accessibilityIdentifier("answer-play")
    }
}

/// Stop while the playback runs, Play again once it has stopped or finished.
@available(iOS 18.0, *)
private struct AnswerPlayStopButton: View {
    @ObservedObject var playback: AnswerPlayback
    let play: () -> Void

    var body: some View {
        if playback.playing {
            Button { playback.stop() } label: { Label(cityWalkText("Stop", "停止"), systemImage: "stop.fill") }
                .buttonStyle(.bordered)
                .accessibilityIdentifier("answer-stop")
        } else {
            AnswerPlayButton(action: play)
        }
    }
}

/// What the stream has taken so far, and the answer as drawn.
@available(iOS 18.0, *)
private struct AnswerPlaybackContent: View {
    @ObservedObject var playback: AnswerPlayback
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
           appearance: { (context: StaticRenderContext) in
            context.appearance.flatMap { try? AegisAppearance(json: $0.aegisAppearanceJSON()) }
        })
    }

    var body: some View {
        Text(playback.status)
            .font(.caption.monospacedDigit())
            .foregroundStyle(.secondary)
            .accessibilityIdentifier("answer-status")
        if let exportNotice {
            Text(exportNotice)
                .font(.caption)
                .foregroundStyle(.secondary)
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
/// Also used by the On-device LP-MDX page.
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
