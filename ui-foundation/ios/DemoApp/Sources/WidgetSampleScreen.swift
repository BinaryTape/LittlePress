import LittlePressSurfaceSpec
import LittlePressSwiftUI
import LittlePressKingfisher
import SwiftUI

/// The Host half of the sample: a list of packaged presets, and a detail screen that hands one
/// bundle to the SDK. It deliberately performs no business work — a booking is reported here,
/// never made.
@available(iOS 18.0, *)
struct WidgetSampleScreen: View {
    private let repository = WidgetPresetRepository()
    @StateObject private var imageLoader = KingfisherWidgetImageLoader()

    @State private var catalog: WidgetPresetCatalog?
    @State private var loadError: String?
    @State private var path: [String] = []
    @State private var themeMode: WidgetThemeMode = .bundle

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if let loadError {
                    ContentUnavailableView(
                        "Presets unavailable",
                        systemImage: "exclamationmark.triangle",
                        description: Text(loadError)
                    )
                } else if let catalog {
                    list(catalog)
                } else {
                    ProgressView()
                }
            }
            .navigationTitle("LittlePress")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { themeMenu }
            // The back button, the swipe-back gesture and the title all come from the stack.
            .navigationDestination(for: String.self) { id in
                detail(id)
            }
        }
        .onAppear(perform: load)
        // Programs open from this list; get one container ready while the user browses. The
        // performance benchmark starts without it to measure both states.
        .task {
            guard ProcessInfo.processInfo.environment["AEGIS_PERF"] != "1" else { return }
            try? prepareDemoPrograms()
        }
    }

    private var themeMenu: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            Menu {
                Picker("Appearance", selection: $themeMode) {
                    Text("From bundle").tag(WidgetThemeMode.bundle)
                    Text("System").tag(WidgetThemeMode.system)
                    Text("Light").tag(WidgetThemeMode.light)
                    Text("Dark").tag(WidgetThemeMode.dark)
                }
            } label: {
                Label("Choose theme", systemImage: "circle.lefthalf.filled")
            }
        }
    }

    private func list(_ catalog: WidgetPresetCatalog) -> some View {
        List {
            Section {
                NavigationLink(value: "__program_relationships__") {
                    presetLabel(
                        cityWalkText("A day in Kyoto", "京都的一天"),
                        description: cityWalkText("Choose a place and plan a relaxed day in Kyoto.", "选几个喜欢的地方，在京都慢慢逛一天。")
                    )
                }
                ForEach(["neon-breaker", "snake"], id: \.self) { game in
                    NavigationLink(value: "__game_" + game) {
                        presetLabel(game == "snake" ? cityWalkText("Snake Garden", "贪吃蛇花园") : cityWalkText("Neon Breaker", "星际砖阵"), description: cityWalkText("Play an Aegis mini app.", "体验 Aegis 小程序。"))
                    }
                }
                NavigationLink(value: "__aegis_ui__") {
                    presetLabel(
                        cityWalkText("Interface programs", "界面程序"),
                        description: cityWalkText("Five programs that draw real controls, charts and a 3D scene.", "五个程序：真正的按钮、滑块、图表和三维场景。")
                    )
                }
                NavigationLink(value: "__aegis_live__") {
                    presetLabel(
                        cityWalkText("Aegis Live", "Aegis 实时语音"),
                        description: cityWalkText("Voice and chat assistant with live generated programs.", "实时语音与对话助手，现场生成可交互界面。")
                    )
                }
                .accessibilityIdentifier("sample-entry-aegis-live")
            } header: {
                Text("Aegis · Mini Apps")
                    .textCase(nil)
            }
            // The web Playground's Answer and Report pages, from saved files.
            Section {
                NavigationLink(value: "__answer__") {
                    presetLabel("LP-MDX")
                }
                .accessibilityIdentifier("sample-entry-answer")
                NavigationLink(value: "__report__") {
                    presetLabel(cityWalkText("Report", "报告样例"))
                }
                .accessibilityIdentifier("sample-entry-report")
                NavigationLink(value: "__studio_report__") {
                    presetLabel(cityWalkText("Generate with Playground", "Playground 现场生成"))
                }
                .accessibilityIdentifier("studio-report-entry")
            }
            Section {
                ForEach(catalog.entries) { entry in
                    NavigationLink(value: entry.id) {
                        presetLabel(entry.title, description: entry.description)
                    }
                    .accessibilityLabel("Open \(entry.title)")
                }
            } header: {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Saved widget examples").font(.title3.weight(.semibold))
                    Text(catalog.sourceSummary)
                        .font(.subheadline)
                }
                .textCase(nil)
                .foregroundStyle(.primary)
                .padding(.bottom, 8)
            }
        }
        .listStyle(.insetGrouped)
    }

    private func presetLabel(_ title: String, description: String? = nil) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.headline)
            if let description {
                Text(description)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.vertical, 4)
    }

    @ViewBuilder private func detail(_ id: String) -> some View {
        if id.hasPrefix("__game_") {
            GameChatScreen(game: String(id.dropFirst(7)))
        } else if id == "__program_relationships__" {
            AegisExampleScreen()
        } else if id == "__aegis_ui__" {
            AegisUiExamplesScreen()
        } else if id == "__aegis_live__" {
            AegisLiveScreen()
        } else if id == "__answer__" {
            AnswerSampleScreen()
        } else if id == "__studio_report__" {
            StudioReportScreen()
        } else if id == "__report__" {
            ReportSampleScreen()
        } else if let catalog, let index = catalog.entries.firstIndex(where: { $0.id == id }) {
            WidgetDetailScreen(
                repository: repository,
                imageLoader: imageLoader,
                catalog: catalog,
                index: index,
                themeMode: themeMode,
                onSelect: { path = [catalog.entries[$0].id] }
            )
            // Paging swaps the id in place; without a new identity the screen would keep the
            // previous preset's loaded bundle, host report and scroll position.
            .id(id)
            .toolbar { themeMenu }
        }
    }

    private func load() {
        guard catalog == nil, loadError == nil else { return }
        do {
            catalog = try repository.loadCatalog()
        } catch {
            loadError = error.localizedDescription
        }
    }
}

/// One preset, rendered as a live Widget. Previous and next replace this screen rather than
/// stacking, so the back button always returns to the list.
@available(iOS 18.0, *)
private struct WidgetDetailScreen: View {
    let repository: WidgetPresetRepository
    let imageLoader: any WidgetImageLoader
    let catalog: WidgetPresetCatalog
    let index: Int
    let themeMode: WidgetThemeMode
    let onSelect: (Int) -> Void

    @State private var images: [String: UIImage] = [:]
    @State private var bundleJson: String?
    @State private var loadError: String?
    @State private var loseActionResponse = false
    @State private var lastAction: WidgetAction?
    @State private var lastEdit: WidgetInputChange?
    /// The pager sits in the bottom safe area, which the keyboard raises; while the keyboard
    /// is up the pager would float over the field being edited and its message, so it hides.
    @State private var keyboardVisible = false

    private var entry: WidgetPresetEntry { catalog.entries[index] }

    var body: some View {
        Group {
            if let loadError {
                ContentUnavailableView(
                    "Preset unavailable",
                    systemImage: "exclamationmark.triangle",
                    description: Text(loadError)
                )
            } else if let bundleJson {
                content(bundleJson)
            } else {
                ProgressView()
            }
        }
        .navigationTitle(entry.title)
        .navigationBarTitleDisplayMode(.inline)
        .safeAreaInset(edge: .bottom) { if !keyboardVisible { pager } }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
            keyboardVisible = true
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            keyboardVisible = false
        }
        .onAppear(perform: load)
    }

    private func content(_ bundleJson: String) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(entry.description).font(.subheadline).foregroundStyle(.secondary)
                    Text("Saved result · \(entry.source)").font(.caption).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                Toggle("Simulate a lost action response", isOn: $loseActionResponse)
                LittlePressWidgetSurface(
                    bundleJson: bundleJson,
                    images: images,
                    themeMode: themeMode,
                    actionHandler: DemoWidgetActions(loseResponse: loseActionResponse, lastAction: $lastAction),
                    onInputChange: { lastEdit = $0 },
                    imageLoader: imageLoader
                )
                .frame(maxWidth: .infinity, alignment: .topLeading)

                hostReport
            }
            .padding(16)
        }
    }

    @ViewBuilder private var hostReport: some View {
        if lastAction != nil || lastEdit != nil {
            VStack(alignment: .leading, spacing: 6) {
                Text("Host received").font(.subheadline.weight(.semibold))
                if let lastEdit {
                    Text("Edit \(lastEdit.valuePath) → \(String(describing: lastEdit.value))")
                        .font(.caption).foregroundStyle(.secondary)
                }
                if let lastAction {
                    // A real Host would authorize and run this. The sample only displays it.
                    Text("Action \(lastAction.name) from \(lastAction.componentId)").font(.caption)
                    Text("Simulated only — this sample performs no real booking or purchase.")
                        .font(.caption2).foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(12)
            .background(.quaternary, in: RoundedRectangle(cornerRadius: 10))
        }
    }

    private var pager: some View {
        HStack {
            Button { onSelect(index - 1) } label: { Image(systemName: "chevron.left") }
                .disabled(index == 0)
                .accessibilityLabel("Previous preset")
            Spacer()
            Text("\(index + 1) / \(catalog.entries.count)").font(.footnote.monospacedDigit())
            Spacer()
            Button { onSelect(index + 1) } label: { Image(systemName: "chevron.right") }
                .disabled(index >= catalog.entries.count - 1)
                .accessibilityLabel("Next preset")
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 10)
        .background(.bar)
    }

    private func load() {
        guard bundleJson == nil, loadError == nil else { return }
        do {
            let loaded = try repository.loadBundle(entry)
            images = try repository.loadImages(for: loaded)
            bundleJson = loaded
        } catch {
            loadError = error.localizedDescription
        }
    }
}

/// The demo Host keeps local receipts for the invocation supplied by the renderer.
@MainActor private final class DemoWidgetActions: WidgetActionHandler {
    let loseResponse: Bool
    let lastAction: Binding<WidgetAction?>
    private var receipts: [String: ActionOutcome] = [:]
    init(loseResponse: Bool, lastAction: Binding<WidgetAction?>) {
        self.loseResponse = loseResponse
        self.lastAction = lastAction
    }
    func canHandle(_ action: WidgetAction) -> Bool { action.kind == .event }
    func execute(_ invocation: WidgetActionInvocation) async throws -> ActionOutcome {
        let confirmed = ActionOutcome.succeeded(message: "The demo Host recorded this action.")
        receipts[invocation.id] = confirmed
        lastAction.wrappedValue = invocation.action
        try await Task.sleep(for: .milliseconds(300))
        return loseResponse ? .unknown : confirmed
    }
    func canQuery(_ invocation: WidgetActionInvocation) -> Bool { true }
    func query(_ invocation: WidgetActionInvocation) async throws -> ActionOutcome {
        try await Task.sleep(for: .milliseconds(200))
        return receipts[invocation.id] ?? .unknown
    }
}
