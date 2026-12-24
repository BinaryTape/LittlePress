import SwiftUI

/// The sections of the app, switched from the side menu, as in the Android demo.
enum DemoSection: String, CaseIterable, Identifiable {
    case chat, aegis, examples

    var id: String { rawValue }

    var title: String {
        switch self {
        case .chat: cityWalkText("Chat", "对话")
        case .aegis: "Aegis"
        case .examples: cityWalkText("Examples", "案例")
        }
    }

    var detail: String {
        switch self {
        case .chat: cityWalkText("Ask, and see the answer drawn", "提问，回答画成界面")
        case .aegis: cityWalkText("Build small programs by talking", "边说边做小程序")
        case .examples: cityWalkText("Try them without a model", "不用连模型，点开就能玩")
        }
    }

    var icon: String {
        switch self {
        case .chat: "bubble.left.and.text.bubble.right"
        case .aegis: "waveform"
        case .examples: "square.grid.2x2"
        }
    }
}

/// Where the app is: the section on screen, the open example, and the menu and settings over them.
@MainActor final class DemoNavigator: ObservableObject {
    @Published private(set) var section: DemoSection
    @Published private(set) var visited: Set<DemoSection>
    @Published var menuOpen = false
    @Published var settingsOpen = false
    /// The open example; at most one, so Back always leads to the list or to where it was opened.
    @Published var examplePath: [ExampleRef] {
        didSet { if examplePath.isEmpty, let from = exampleFrom { show(from) } }
    }
    private var exampleFrom: DemoSection?

    init(example: ExampleRef? = nil) {
        section = example == nil ? .chat : .examples
        visited = [example == nil ? .chat : .examples]
        examplePath = example.map { [$0] } ?? []
    }

    func show(_ next: DemoSection) {
        exampleFrom = nil
        visited.insert(next)
        section = next
        menuOpen = false
    }

    /// Opens a program from the empty Chat or Aegis; going back returns there, not to the list.
    func openProgram(_ id: String) {
        let from = section
        show(.examples)
        examplePath = [ExampleRef(kind: .program, id: id)]
        exampleFrom = from
    }

    func openAllExamples() {
        show(.examples)
        examplePath = []
    }
}

/// The leading toolbar button of each section: opens the side menu.
struct SideMenuButton: View {
    @EnvironmentObject private var navigator: DemoNavigator

    var body: some View {
        Button { navigator.menuOpen = true } label: { Image(systemName: "line.3.horizontal") }
            .accessibilityLabel(cityWalkText("Menu", "菜单"))
            .accessibilityIdentifier("side-menu")
    }
}

/// The app: one section at a time, full screen, and a side menu that slides in from the leading
/// edge to switch between Chat, Aegis and Examples. A section stays as it was left while another is
/// shown (its conversation, running program, scroll position and open example); each is created on
/// the first visit. Settings are one sheet for all three.
@available(iOS 18.0, *)
struct DemoRootView: View {
    @StateObject private var navigator: DemoNavigator
    @StateObject private var chat = ChatModel()
    @StateObject private var settings = ChatSettingsStore()
    @StateObject private var aegis = AegisLiveScreenModel()
    @GestureState private var dragOffset: CGFloat = 0
    private let menuWidth: CGFloat = 304

    init(example: ExampleRef? = nil) { _navigator = StateObject(wrappedValue: DemoNavigator(example: example)) }

    var body: some View {
        ZStack(alignment: .leading) {
            Shell.page.ignoresSafeArea()
            ForEach(DemoSection.allCases) { item in
                if navigator.visited.contains(item) {
                    let shown = navigator.section == item
                    SectionHost(shown: shown, covered: navigator.menuOpen) {
                        screen(item, shown: shown).environmentObject(navigator).demoLook()
                    }
                    .ignoresSafeArea()
                    .allowsHitTesting(shown)
                }
            }
            if navigator.menuOpen {
                Color.black.opacity(0.4)
                    .ignoresSafeArea()
                    .onTapGesture { navigator.menuOpen = false }
                    .accessibilityHidden(true)
                    .transition(.opacity)
                    .zIndex(1)
                // Not only moved aside when closed: in landscape it would show beside the notch.
                DemoMenu()
                    .demoLook()
                    .frame(width: menuWidth)
                    .offset(x: min(0, dragOffset))
                    .gesture(
                        DragGesture()
                            .updating($dragOffset) { value, state, _ in state = value.translation.width }
                            .onEnded { value in if value.translation.width < -menuWidth / 4 { navigator.menuOpen = false } }
                    )
                    .accessibilityAction(.escape) { navigator.menuOpen = false }
                    .transition(.move(edge: .leading))
                    .zIndex(2)
            }
        }
        .animation(.snappy(duration: 0.28), value: navigator.menuOpen)
        .sheet(isPresented: $navigator.settingsOpen) { DemoSettingsSheet(store: settings, aegis: aegis).demoLook() }
        .environmentObject(navigator)
        // Chat, Aegis and the examples all run programs; get one container ready at launch. The
        // performance benchmark starts without it to measure both states.
        .task {
            guard ProcessInfo.processInfo.environment["AEGIS_PERF"] != "1" else { return }
            try? prepareDemoPrograms()
        }
    }

    @ViewBuilder private func screen(_ item: DemoSection, shown: Bool) -> some View {
        switch item {
        case .chat: ChatScreen(model: chat, settings: settings, isActive: shown)
        case .aegis: AegisLiveScreen(model: aegis, settings: settings, isActive: shown)
        case .examples: ExamplesScreen(isActive: shown)
        }
    }
}

/// One section in a hosting controller of its own. A section not shown stays on the window, with its
/// programs, but is hidden as UIKit hides a view: opacity 0 and `accessibilityHidden` around a
/// `NavigationStack` leave its pages to VoiceOver, on top of the section that is shown.
@available(iOS 18.0, *)
private struct SectionHost<Content: View>: UIViewControllerRepresentable {
    let shown: Bool
    /// The menu is open over it.
    let covered: Bool
    @ViewBuilder let content: Content

    func makeUIViewController(context: Context) -> SectionController<Content> { SectionController(rootView: content) }

    func updateUIViewController(_ section: SectionController<Content>, context: Context) {
        section.host.rootView = content
        section.host.view.isHidden = !shown
        section.host.view.accessibilityElementsHidden = covered
    }
}

/// Holds the section's hosting controller one level down: SwiftUI shows a representable's own view again.
@available(iOS 18.0, *)
private final class SectionController<Content: View>: UIViewController {
    let host: UIHostingController<Content>

    init(rootView: Content) {
        host = UIHostingController(rootView: rootView)
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        addChild(host)
        host.view.backgroundColor = .clear
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
    }
}

/// The side menu: the logo, the three sections, and the one settings entry they share at the bottom.
@available(iOS 18.0, *)
private struct DemoMenu: View {
    @EnvironmentObject private var navigator: DemoNavigator

    var body: some View {
        GeometryReader { screen in
            // Landscape and large text make the menu taller than the screen: it scrolls as one, with
            // the settings at the bottom edge whenever there is room.
            ScrollView {
                VStack(alignment: .leading, spacing: 4) {
                    Image("LittlePressLockup")
                        .resizable()
                        .scaledToFit()
                        .frame(height: 24)
                        .accessibilityLabel("LittlePress")
                        .padding(EdgeInsets(top: 20, leading: 12, bottom: 20, trailing: 12))
                    ForEach(DemoSection.allCases) { item in
                        let chosen = navigator.section == item
                        Button { navigator.show(item) } label: { row(item.icon, item.title, item.detail) }
                            .background(chosen ? Shell.strongFill : .clear, in: RoundedRectangle(cornerRadius: 12))
                            .accessibilityAddTraits(chosen ? .isSelected : [])
                            .accessibilityIdentifier("menu-\(item.rawValue)")
                    }
                    Spacer(minLength: 24)
                    HairLine().padding(.horizontal, -12)
                    Button {
                        navigator.menuOpen = false
                        navigator.settingsOpen = true
                    } label: { row("gearshape", cityWalkText("Settings", "设置"), nil) }
                        .padding(.vertical, 8)
                        .accessibilityIdentifier("open-settings")
                }
                .buttonStyle(.plain)
                .padding(.horizontal, 12)
                .frame(minHeight: screen.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .background(Shell.page.ignoresSafeArea())
        .accessibilityAddTraits(.isModal)
    }

    private func row(_ icon: String, _ title: String, _ detail: String?) -> some View {
        HStack(spacing: 14) {
            Image(systemName: icon).font(.system(size: 18, weight: .medium)).frame(width: 26)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).fontWeight(.semibold)
                if let detail { Text(detail).font(.footnote).foregroundStyle(Shell.quiet) }
            }
            .multilineTextAlignment(.leading)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(minHeight: 52)
        .contentShape(Rectangle())
    }
}
