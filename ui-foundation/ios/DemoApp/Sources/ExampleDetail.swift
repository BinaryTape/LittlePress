import LittlePressContracts
import LittlePressKingfisher
import LittlePressSwiftUI
import SwiftUI
import UIKit

/// One open example, on the screen for its kind, with the way to its neighbours.
@available(iOS 18.0, *)
struct ExampleDetail: View {
    let examples: Examples
    let ref: ExampleRef
    let title: String
    let isActive: Bool
    @EnvironmentObject private var navigator: DemoNavigator

    var body: some View {
        Group {
            switch ref.kind {
            case .program:
                ProgramExampleScreen(id: ref.id, isActive: isActive)
            case .widget:
                if let entry = examples.presets.entries.first(where: { $0.id == ref.id }) {
                    WidgetExampleScreen(entry: entry, pager: pager(examples.index.group(of: ref.id)?.title.text ?? ""))
                }
            case .answer:
                AnswerSampleScreen(id: ref.id, pager: pager(cityWalkText("Answers", "回答")))
            case .report:
                ReportSampleScreen(id: ref.id, pager: pager(cityWalkText("Reports", "报告")))
            }
        }
        .background(Shell.page)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
    }

    private func pager(_ label: String) -> ExamplePager {
        let entries = examples.neighbours(of: ref)
        return ExamplePager(label: label, index: entries.firstIndex { $0.id == ref.id } ?? 0, count: entries.count) { next in
            navigator.examplePath = [ExampleRef(kind: ref.kind, id: entries[next].id)]
        }
    }
}

/// Where an example stands among its neighbours, with the way to the one before and after.
@available(iOS 18.0, *)
struct ExamplePager: View {
    let label: String
    let index: Int
    let count: Int
    let onMove: (Int) -> Void
    /// It sits in the bottom safe area, which the keyboard raises: while one is up it would float
    /// over the field being edited and its message, so it hides.
    @State private var keyboardVisible = false

    var body: some View {
        VStack(spacing: 0) {
            if !keyboardVisible {
                HairLine()
                HStack {
                    step("chevron.left", cityWalkText("Previous", "上一个"), to: index - 1).accessibilityIdentifier("previous")
                    Text("\(label) \(index + 1) / \(count)")
                        .font(.subheadline)
                        .foregroundStyle(Shell.quiet)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity)
                        .accessibilityIdentifier("position")
                    step("chevron.right", cityWalkText("Next", "下一个"), to: index + 1).accessibilityIdentifier("next")
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 2)
            }
        }
        .background(Shell.page)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in keyboardVisible = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in keyboardVisible = false }
    }

    private func step(_ icon: String, _ label: String, to next: Int) -> some View {
        let there = (0..<count).contains(next)
        return Button { onMove(next) } label: {
            Image(systemName: icon).font(.body.weight(.semibold)).frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(there ? Shell.ink : Shell.quiet.opacity(0.5))
        .disabled(!there)
        .accessibilityLabel(label)
    }
}

/// An example's scrolling page: its content at the top, at most `Shell.readingWidth` wide.
@available(iOS 18.0, *)
struct ExamplePage<Content: View>: View {
    var id = "example-page"
    var margin: CGFloat = 16
    @ViewBuilder var content: Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) { content }
                .padding(.horizontal, margin)
                .padding(.vertical, 8)
                .frame(maxWidth: Shell.readingWidth)
                .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .accessibilityIdentifier(id)
    }
}

/// A line that says what just happened and goes by itself, at the bottom of the screen and out of the
/// way of the content.
@available(iOS 18.0, *)
private struct Notice: ViewModifier {
    @Binding var text: String?

    func body(content: Content) -> some View {
        content
            .overlay(alignment: .bottom) {
                if let text {
                    Text(text)
                        .font(.subheadline)
                        .foregroundStyle(Shell.page)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 12)
                        .background(Shell.ink, in: RoundedRectangle(cornerRadius: 12))
                        .padding(12)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                        .accessibilityIdentifier("notice")
                }
            }
            .animation(.snappy, value: text)
            .task(id: text) {
                guard let text else { return }
                AccessibilityNotification.Announcement(text).post()
                try? await Task.sleep(for: .seconds(4))
                if !Task.isCancelled { self.text = nil }
            }
    }
}

@available(iOS 18.0, *)
extension View {
    func notice(_ text: Binding<String?>) -> some View { modifier(Notice(text: text)) }
}

/// The "…" button of an example: what a visitor rarely needs.
@available(iOS 18.0, *)
struct MoreMenu<Items: View>: View {
    @ViewBuilder var items: Items

    var body: some View {
        Menu { items } label: { Label(cityWalkText("More", "更多"), systemImage: "ellipsis") }
            .accessibilityIdentifier("more")
    }
}

/// One saved widget, from the top of the screen, with what a developer checks behind "…".
@available(iOS 18.0, *)
private struct WidgetExampleScreen: View {
    let entry: WidgetPresetEntry
    let pager: ExamplePager
    @StateObject private var imageLoader = KingfisherWidgetImageLoader()
    @State private var loaded: Result<(bundle: String, images: [String: UIImage]), Error>?
    @StateObject private var actions = DemoWidgetActions()
    @State private var run = 0
    @State private var promptOpen = false
    /// The last value typed or chosen, which Settings → Developer shows under the widget.
    @State private var lastEdit: WidgetInputChange?
    @AppStorage(DemoLook.detailsKey) private var showDetails = false

    var body: some View {
        ExamplePage {
            switch loaded {
            case .success(let widget):
                LittlePressWidgetSurface(
                    bundleJson: widget.bundle,
                    images: widget.images,
                    actionHandler: actions,
                    onInputChange: { lastEdit = $0 },
                    imageLoader: imageLoader
                )
                .frame(maxWidth: .infinity, alignment: .topLeading)
                // Started over, or with the other kind of answer, it is another surface.
                .id("\(run)/\(actions.loseResponse)")
                if showDetails, let lastEdit {
                    Text("Edit \(lastEdit.valuePath) → \(String(describing: lastEdit.value))").font(.footnote).foregroundStyle(Shell.quiet)
                }
            case .failure(let error): ProblemCard(message: error.localizedDescription)
            case nil: ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
            }
        }
        .notice($actions.notice)
        .safeAreaInset(edge: .bottom, spacing: 0) { pager }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                MoreMenu {
                    Button { run += 1 } label: { Label(cityWalkText("Start over", "从头开始"), systemImage: "arrow.counterclockwise") }
                    Button { promptOpen = true } label: { Label(cityWalkText("Prompt that made this", "看生成用的提示词"), systemImage: "text.quote") }
                    Toggle(cityWalkText("Simulate a lost response", "模拟操作没有回应"), isOn: $actions.loseResponse)
                }
            }
        }
        .sheet(isPresented: $promptOpen) { prompt }
        .onAppear {
            guard loaded == nil else { return }
            let repository = WidgetPresetRepository()
            loaded = Result {
                let bundle = try repository.loadBundle(entry)
                return (bundle, try repository.loadImages(for: bundle))
            }
        }
    }

    private var prompt: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text(cityWalkText("Prompt that made this", "生成用的提示词")).font(.headline).accessibilityAddTraits(.isHeader)
                Text(entry.prompt).textSelection(.enabled)
                Text(entry.source).font(.footnote).foregroundStyle(Shell.quiet)
            }
            .padding(20)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .presentationDetents([.medium, .large])
        .presentationBackground(Shell.page)
    }
}

/// Answers a widget's events as a Host would after a moment, or loses the answer so its "check result" can be tried.
@MainActor private final class DemoWidgetActions: ObservableObject, WidgetActionHandler {
    @Published var loseResponse = false
    /// The last thing it was asked to do, for the person who tapped.
    @Published var notice: String?
    private var receipts: [String: ActionOutcome] = [:]

    func canHandle(_ action: WidgetAction) -> Bool { action.kind == .event }

    func execute(_ invocation: WidgetActionInvocation) async throws -> ActionOutcome {
        let confirmed = ActionOutcome.succeeded(message: "The demo Host recorded this action.")
        receipts[invocation.id] = confirmed
        notice = cityWalkText("Received “\(invocation.action.name)”. Nothing is sent from an example.", "收到「\(invocation.action.name)」，案例里不会真的执行。")
        try await Task.sleep(for: .milliseconds(300))
        return loseResponse ? .unknown : confirmed
    }

    func canQuery(_ invocation: WidgetActionInvocation) -> Bool { true }

    func query(_ invocation: WidgetActionInvocation) async throws -> ActionOutcome {
        try await Task.sleep(for: .milliseconds(200))
        return receipts[invocation.id] ?? .unknown
    }
}
