import CryptoKit
import Foundation
import LittlePressAegis
import LittlePressSurfaceSpec
import SwiftUI
import UIKit

func cityWalkText(_ english: String, _ chinese: String) -> String {
    Locale.current.language.languageCode?.identifier == "zh" ? chinese : english
}

@available(iOS 18.0, *)
struct AegisExampleScreen: View {
    @State private var host: AegisExampleHost?
    @State private var loadError: String?

    var body: some View {
        Group {
            if let host {
                AegisExampleContent(host: host)
            } else if let loadError {
                ContentUnavailableView(cityWalkText("City walk unavailable", "城市漫游暂不可用"), systemImage: "exclamationmark.triangle",
                                       description: Text(loadError))
            } else {
                ProgressView(cityWalkText("Loading example", "正在准备行程"))
            }
        }
        .navigationTitle(cityWalkText("A day in Kyoto", "京都的一天"))
        .navigationBarTitleDisplayMode(.inline)
        .task {
            guard host == nil, loadError == nil else { return }
            do {
                let bundle = try await Task.detached(priority: .utility) {
                    try AegisExampleBundle.load()
                }.value
                guard !Task.isCancelled else { return }
                #if DEBUG
                let failSourceOnce = ProcessInfo.processInfo.arguments.contains("-lp-program-fail-source-once")
                #else
                let failSourceOnce = false
                #endif
                host = try AegisExampleHost(bundle: bundle, failSourceOnce: failSourceOnce)
            }
            catch {
                guard !Task.isCancelled else { return }
                loadError = cityWalkText("The installed program files could not be loaded.", "暂时无法加载路线文件。")
            }
        }
    }
}

struct AegisExampleBundle: Sendable {
    let root: URL
    let artifactBytes: Data
    let stateBytes: Data

    static func load() throws -> Self {
        guard let root = Bundle.main.resourceURL?.appendingPathComponent("1.0.0", isDirectory: true) else {
            throw AegisSampleError.missingResource
        }
        let example = root.appendingPathComponent("example", isDirectory: true)
        return try Self(root: root,
                        artifactBytes: Data(contentsOf: example.appendingPathComponent("city-walk-artifact.json")),
                        stateBytes: Data(contentsOf: example.appendingPathComponent("city-walk-state.json")))
    }
}

#if DEBUG
private actor AegisExampleSourceFailure {
    private var pending = true

    func consume() -> Bool {
        guard pending else { return false }
        pending = false
        return true
    }
}
#endif

@MainActor @available(iOS 18.0, *)
final class AegisExampleHost: ObservableObject {
    struct Place: Identifiable, Equatable {
        let id: String
        let label: String
        let description: String
        let kind: String
        let duration: String
        let hours: String
    }

    @Published private(set) var places: [Place]
    @Published private(set) var selectedID: String?
    @Published var draft = ""
    @Published var period = "morning"
    @Published private(set) var itinerary: [[String: String]] = []
    private let placeInputs: [[String: String]]
    private var detailRequestID: UUID?
    private var detailDeadline = Date.distantPast
    @Published var activeDetail: Place?
    private var revision: Int
    private var detailContinuation: CheckedContinuation<AegisActionOutcome, Never>?
    private(set) var controller: AegisController!

    init(bundle: AegisExampleBundle, failSourceOnce: Bool = false) throws {
        let root = bundle.root
        let example = root.appendingPathComponent("example", isDirectory: true)
        let artifactBytes = bundle.artifactBytes
        let artifact = try AegisArtifactDecoder.decode(artifactBytes)
        let stateBytes = bundle.stateBytes
        guard let state = try JSONSerialization.jsonObject(with: stateBytes) as? [String: Any],
              let revision = state["revision"] as? Int,
              let inputs = state["inputs"] as? [String: Any],
              let rows = inputs["places"] as? [[String: String]],
              let selectedID = inputs["selectedPlaceId"] as? String,
              !rows.isEmpty else { throw AegisSampleError.invalidState }
        guard Set(rows.compactMap { $0["id"] }) == ["coffee", "garden", "museum"], rows.count == 3,
              rows.contains(where: { $0["id"] == selectedID }),
              let itinerary = inputs["itinerary"] as? [[String: String]], itinerary.isEmpty else { throw AegisSampleError.invalidState }
        self.placeInputs = rows
        self.revision = revision
        self.places = try rows.map { row in
            guard let id = row["id"], let label = row["label"], let description = row["description"], let kind = row["kind"],
                  let duration = row["duration"], let hours = row["hours"] else { throw AegisSampleError.invalidState }
            return Place(id: id,
                         label: cityWalkText(label, row["labelZh"] ?? label),
                         description: cityWalkText(description, row["descriptionZh"] ?? description),
                         kind: cityWalkText(kind, row["kindZh"] ?? kind),
                         duration: cityWalkText(duration, row["durationZh"] ?? duration),
                         hours: hours)
        }
        self.selectedID = selectedID
        let initial = AegisSnapshot(revision: revision, inputs: inputs)
        let sourceURL = example.appendingPathComponent("city-walk.js")
        #if DEBUG
        let sourceFailure = failSourceOnce ? AegisExampleSourceFailure() : nil
        #endif
        let allowedAssetKeys: Set<String> = ["manifest.json", "bootstrap.html", "bootstrap.js", "display.js", "worker.js"]
        let configuration = AegisConfiguration(
            artifactBytes: artifactBytes,
            policy: AegisHostPolicy(enabled: true, runtimes: [artifact.runtime],
                                      surfaceActions: ["place.plan"], registeredActions: ["place.plan"],
                                      clientEffects: [], fallbackText: cityWalkText("The route is unavailable. Your itinerary is still here.", "路线暂不可用，行程仍然保留。")),
            readSource: { key, context in
                guard key == "city-walk.js", !context.isCancelled else { throw AegisSampleError.missingResource }
                #if DEBUG
                if await sourceFailure?.consume() == true { throw AegisSampleError.missingResource }
                #endif
                let handle = try FileHandle(forReadingFrom: sourceURL)
                defer { try? handle.close() }
                return try handle.read(upToCount: context.maxBytes + 1) ?? Data()
            },
            readRuntime: { key in
                guard allowedAssetKeys.contains(key) else { throw AegisSampleError.missingResource }
                let handle = try FileHandle(forReadingFrom: root.appendingPathComponent(key))
                defer { try? handle.close() }
                return try handle.read(upToCount: AegisRuntimeLimits.runtimeBytes + 1) ?? Data()
            },
            initialState: initial,
            // .none: it only opens the Host's own place sheet and writes nothing; the itinerary changes
            // later, when the user picks a time there. All five consequence questions answer "no".
            actions: ["place.plan": try AegisActionRegistration(consequence: .none, timeoutMs: 60_000,
                decode: { args in
                    guard let body = args as? [String: Any], Set(body.keys) == ["placeId"] else { return nil }
                    return body["placeId"] as? String
                },
                authorize: { [weak self] value in
                    guard let self, let id = value as? String else { return false }
                    return self.authorizesOpen(id)
                },
                handle: { [weak self] value in
                    guard let self, let id = value as? String else { return .rejected("place_missing") }
                    return await self.openDetail(id)
                }
            )],
            setOutput: { [weak self] name, value, expected, context in
                guard let self, !context.isCancelled, name == "selectedPlaceId", expected == self.revision,
                      let id = value as? String, self.places.contains(where: { $0.id == id }) else {
                    return .rejected("selection_denied")
                }
                self.cancelDetail()
                self.selectedID = id
                self.revision += 1
                return .committed(self.snapshot())
            },
            openURL: { _ in false }
        )
        controller = AegisController(configuration: configuration)
    }

    func selectExternally(_ id: String) {
        guard places.contains(where: { $0.id == id }), selectedID != id else { return }
        cancelDetail()
        selectedID = id
        revision += 1
        controller.updateState(snapshot())
    }

    func snapshot() -> AegisSnapshot {
        AegisSnapshot(revision: revision, inputs: [
            "places": placeInputs,
            "itinerary": itinerary,
            "selectedPlaceId": selectedID as Any? ?? NSNull()
        ])
    }

    func authorizesOpen(_ id: String) -> Bool {
        id == selectedID && places.contains { $0.id == id }
    }

    func openDetail(_ id: String) async -> AegisActionOutcome {
        guard detailContinuation == nil, authorizesOpen(id),
              let place = places.first(where: { $0.id == id }) else {
            return .rejected("detail_unavailable")
        }
        let requestID = UUID()
        return await withTaskCancellationHandler {
            guard !Task.isCancelled else { return .cancelled }
            return await withCheckedContinuation { continuation in
                detailRequestID = requestID
                detailDeadline = Date().addingTimeInterval(58)
                period = itinerary.first(where: { $0["placeId"] == id })?["period"] ?? "morning"
                detailContinuation = continuation
                activeDetail = place
            }
        } onCancel: {
            Task { @MainActor [weak self] in
                guard self?.detailRequestID == requestID else { return }
                self?.completeDetail(.unknown("detail_timeout"))
            }
        }
    }

    func addToItinerary() {
        guard detailContinuation != nil, Date() < detailDeadline, let place = activeDetail, authorizesOpen(place.id),
              ["morning", "afternoon"].contains(period) else { cancelDetail(); return }
        itinerary.removeAll { $0["placeId"] == place.id }
        itinerary.append(["placeId": place.id, "period": period])
        itinerary.sort { ($0["period"] == "morning" ? 0 : 1) < ($1["period"] == "morning" ? 0 : 1) }
        revision += 1
        controller.updateState(snapshot())
        completeDetail(.succeeded(["placeId": place.id, "period": period]))
    }

    func completeDetail(_ outcome: AegisActionOutcome) {
        let continuation = detailContinuation
        detailContinuation = nil
        detailRequestID = nil
        activeDetail = nil
        continuation?.resume(returning: outcome)
    }

    func cancelDetail() {
        if detailContinuation != nil { completeDetail(.cancelled) }
    }
}

@available(iOS 18.0, *)
private struct AegisExampleContent: View {
    @ObservedObject var host: AegisExampleHost
    @FocusState private var noteFocused: Bool
    @ScaledMetric(relativeTo: .body) private var graphHeight: CGFloat = 240
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    private var selectedPlace: AegisExampleHost.Place? {
        host.places.first { $0.id == host.selectedID }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack {
                    Spacer(minLength: 24)
                    Text(cityWalkText("I have a day in Kyoto. Coffee, a quiet garden, and some art?", "在京都有一天时间，想喝咖啡、逛安静的庭园，再看个展。"))
                        .font(.subheadline)
                        .padding(12)
                        .background(Color(white: 0.95), in: RoundedRectangle(cornerRadius: 8))
                }
                VStack(alignment: .leading, spacing: 16) {
                    VStack(alignment: .leading, spacing: 5) {
                        Text(cityWalkText("A day in Kyoto", "京都的一天"))
                            .font(.title3.weight(.semibold))
                            .accessibilityAddTraits(.isHeader)
                        Text(cityWalkText("Three stops for a slower day. Choose a place to explore.", "用三个地方，慢慢过一天。选一站，看看详情。"))
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                    VStack(spacing: 8) {
                        ForEach(host.places) { place in
                            placeCard(place)
                        }
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        Text(cityWalkText("Your route", "漫游路线"))
                            .font(.headline)
                            .accessibilityAddTraits(.isHeader)
                        AegisSurface(controller: host.controller)
                            .frame(height: graphHeight)
                    }
                    if let place = selectedPlace {
                        VStack(alignment: .leading, spacing: 7) {
                            Text(place.label).font(.headline).accessibilityAddTraits(.isHeader)
                            Text(place.description).font(.subheadline)
                            Text(cityWalkText("Suggested visit: \(place.duration) · Demo hours: \(place.hours)", "建议停留：\(place.duration) · 演示开放时间：\(place.hours)"))
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(12)
                        .background(Color(white: 0.97), in: RoundedRectangle(cornerRadius: 8))
                    }
                    Divider()
                    VStack(alignment: .leading, spacing: 8) {
                        Text(cityWalkText("Your itinerary", "你的行程"))
                            .font(.headline).accessibilityAddTraits(.isHeader)
                        if host.itinerary.isEmpty {
                            Text(cityWalkText("Your day is open. Add a stop from the route.", "今天还有很多可能。从路线中加入第一站吧。"))
                                .font(.subheadline).foregroundStyle(.secondary)
                        }
                        ForEach(host.itinerary.indices, id: \.self) { index in
                            let stop = host.itinerary[index]
                            Text("\(stop["period"] == "morning" ? cityWalkText("Morning", "上午") : cityWalkText("Afternoon", "下午")) · \(host.places.first { $0.id == stop["placeId"] }?.label ?? "")")
                                .font(.subheadline)
                        }
                        TextField(cityWalkText("A note for the day", "写给今天的备注"), text: $host.draft, axis: .vertical)
                            .textFieldStyle(.roundedBorder)
                            .focused($noteFocused)
                            .accessibilityIdentifier("program-note")
                        Text(cityWalkText("Illustrative images. Demo itinerary and opening hours. No bookings. Your note stays here when the route retries.", "图片为示意图。行程与开放时间均为演示数据，不提供预订。路线重试时会保留备注。"))
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }
                .padding(14)
                .background(Color.white, in: RoundedRectangle(cornerRadius: 8))
                .overlay(RoundedRectangle(cornerRadius: 8).stroke(Color(white: 0.84), lineWidth: 1))
            }
            .padding(16)
        }
        .background(Color.white)
        .foregroundStyle(.black)
        .tint(.black)
        .scrollDismissesKeyboard(.interactively)
        .accessibilityIdentifier("aegis-example-scroll")
        .sheet(item: $host.activeDetail, onDismiss: host.cancelDetail) { place in
            NavigationStack {
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        placePhoto(place.id)
                            .frame(height: 160)
                            .clipShape(RoundedRectangle(cornerRadius: 8))
                        Text(cityWalkText("Illustrative image", "示意图")).font(.caption).foregroundStyle(.secondary)
                        Text(place.label).font(.title2.weight(.semibold)).accessibilityAddTraits(.isHeader)
                        Text(place.description)
                        Text(cityWalkText("Suggested visit: \(place.duration)", "建议停留：\(place.duration)"))
                            .foregroundStyle(.secondary)
                        Text(cityWalkText("Demo opening hours: \(place.hours)", "演示开放时间：\(place.hours)"))
                            .foregroundStyle(.secondary)
                        Text(cityWalkText("When would you like to go?", "想什么时候去？"))
                            .font(.headline).accessibilityAddTraits(.isHeader)
                        ForEach(["morning", "afternoon"], id: \.self) { value in
                            Button { host.period = value } label: {
                                HStack {
                                    Text(value == "morning" ? cityWalkText("Morning", "上午") : cityWalkText("Afternoon", "下午"))
                                    Spacer()
                                    if host.period == value { Image(systemName: "checkmark.circle.fill") }
                                }
                                .padding(.horizontal, 12)
                                .frame(minHeight: 44)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .overlay(RoundedRectangle(cornerRadius: 8).stroke(Color(white: 0.8)))
                            .accessibilityIdentifier("period-\(value)")
                            .accessibilityAddTraits(host.period == value ? .isSelected : [])
                        }
                        Text(cityWalkText("This only updates your demo itinerary. No booking is made.", "此操作只更新演示行程，不会创建预订。"))
                            .font(.caption).foregroundStyle(.secondary)
                        Button { host.addToItinerary() } label: {
                            Text(cityWalkText("Add to my day", "加入行程"))
                                .font(.body.weight(.semibold))
                                .frame(maxWidth: .infinity, minHeight: 44)
                                .padding(.vertical, 3)
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(.black)
                    }
                    .padding()
                }
                .navigationTitle(cityWalkText("Plan this stop", "安排这一站"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(cityWalkText("Cancel", "再看看")) { host.completeDetail(.cancelled) }
                            .frame(minHeight: 44)
                    }
                }
            }
            .tint(.black)
        }
    }

    private func placeCard(_ place: AegisExampleHost.Place) -> some View {
        Button {
            noteFocused = false
            host.selectExternally(place.id)
        } label: {
            HStack(alignment: .center, spacing: 12) {
                placePhoto(place.id)
                    .frame(width: dynamicTypeSize.isAccessibilitySize ? 64 : 86, height: 72)
                    .clipShape(RoundedRectangle(cornerRadius: 6))
                VStack(alignment: .leading, spacing: 4) {
                    Text(place.label).font(.subheadline.weight(.semibold))
                    Text("\(place.kind) · \(place.duration)").font(.caption).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if host.selectedID == place.id { Image(systemName: "checkmark.circle.fill").accessibilityHidden(true) }
            }
            .padding(8)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
            .background(host.selectedID == place.id ? Color(white: 0.96) : .white, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(Color(white: host.selectedID == place.id ? 0.35 : 0.84)))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("external-\(place.id)")
        .accessibilityAddTraits(host.selectedID == place.id ? .isSelected : [])
    }

    @ViewBuilder
    private func placePhoto(_ id: String) -> some View {
        if let url = Bundle.main.resourceURL?
            .appendingPathComponent("1.0.0/example/media", isDirectory: true)
            .appendingPathComponent("\(id).png"),
           let image = UIImage(contentsOfFile: url.path) {
            Image(uiImage: image).resizable().scaledToFill().accessibilityHidden(true)
        } else {
            Color(white: 0.94).accessibilityHidden(true)
        }
    }
}

/// Prepares one program container for the installed runtime while the sample list is open, so the
/// first program opened from it does not wait for WebKit start-up.
@MainActor @available(iOS 18.0, *)
func prepareDemoPrograms() throws {
    guard let root = Bundle.main.resourceURL?.appendingPathComponent("1.0.0", isDirectory: true) else {
        throw AegisSampleError.missingResource
    }
    let manifest = try Data(contentsOf: root.appendingPathComponent("manifest.json"))
    let value = try JSONSerialization.jsonObject(with: manifest) as? [String: Any]
    guard let id = value?["runtime_id"] as? String, let version = value?["runtime_version"] as? String else {
        throw AegisSampleError.invalidState
    }
    let hash = SHA256.hash(data: manifest).map { String(format: "%02x", $0) }.joined()
    let allowed: Set<String> = ["manifest.json", "bootstrap.html", "bootstrap.js", "display.js", "worker.js"]
    AegisPrewarm.prepare(runtime: AegisRuntimeReference(id: id, version: version, manifestSha256: hash)) { key in
        guard allowed.contains(key) else { throw AegisSampleError.missingResource }
        let file = try FileHandle(forReadingFrom: root.appendingPathComponent(key))
        defer { try? file.close() }
        return try file.read(upToCount: AegisRuntimeLimits.runtimeBytes + 1) ?? Data()
    }
}

enum AegisSampleError: Error {
    case missingResource
    case invalidState
}
