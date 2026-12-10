import SwiftUI

/// The sections of the app, switched from the side menu.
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
        case .chat: cityWalkText("Answers drawn as interfaces", "回答画成界面")
        case .aegis: cityWalkText("Voice and chat that write programs", "边说边写程序的语音对话")
        case .examples: cityWalkText("Packaged samples", "内置样例")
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

private struct OpenSideMenuKey: EnvironmentKey {
    static let defaultValue: (@MainActor () -> Void)? = nil
}

extension EnvironmentValues {
    /// Opens the side menu; nil outside `DemoRootView`.
    var openSideMenu: (@MainActor () -> Void)? {
        get { self[OpenSideMenuKey.self] }
        set { self[OpenSideMenuKey.self] = newValue }
    }
}

/// The leading toolbar button of each section: opens the side menu.
struct SideMenuButton: View {
    @Environment(\.openSideMenu) private var open

    var body: some View {
        if let open {
            Button(action: open) { Image(systemName: "line.3.horizontal") }
                .accessibilityLabel(cityWalkText("Menu", "菜单"))
                .accessibilityIdentifier("side-menu")
        }
    }
}

/// The app: one section at a time, full screen, and a side menu that slides in from the leading
/// edge to switch between Chat, Aegis and Examples. A section keeps its state while another is
/// shown (a conversation is not lost by looking at an example); each is created on first visit.
@available(iOS 18.0, *)
struct DemoRootView: View {
    @State private var section: DemoSection = .chat
    @State private var visited: Set<DemoSection> = [.chat]
    @State private var menuOpen = false
    @GestureState private var dragOffset: CGFloat = 0
    private let menuWidth: CGFloat = 300

    var body: some View {
        ZStack(alignment: .leading) {
            ForEach(DemoSection.allCases) { item in
                if visited.contains(item) {
                    screen(item)
                        .opacity(section == item ? 1 : 0)
                        .allowsHitTesting(section == item && !menuOpen)
                        .accessibilityHidden(section != item || menuOpen)
                }
            }
            if menuOpen {
                Color.black.opacity(0.3)
                    .ignoresSafeArea()
                    .onTapGesture { menuOpen = false }
                    .accessibilityHidden(true)
                    .transition(.opacity)
            }
            menu
                .frame(width: menuWidth)
                .offset(x: menuOpen ? min(0, dragOffset) : -menuWidth - 20)
                .gesture(
                    DragGesture()
                        .updating($dragOffset) { value, state, _ in state = value.translation.width }
                        .onEnded { value in if value.translation.width < -menuWidth / 4 { menuOpen = false } }
                )
        }
        .animation(.snappy(duration: 0.28), value: menuOpen)
        .environment(\.openSideMenu) { menuOpen = true }
        // Chat, Aegis and the examples all run programs; get one container ready at launch. The
        // performance benchmark starts without it to measure both states.
        .task {
            guard ProcessInfo.processInfo.environment["AEGIS_PERF"] != "1" else { return }
            try? prepareDemoPrograms()
        }
    }

    @ViewBuilder private func screen(_ item: DemoSection) -> some View {
        switch item {
        case .chat:
            ChatScreen(isActive: section == .chat)
        case .aegis:
            NavigationStack {
                AegisLiveScreen(isActive: section == .aegis)
                    .toolbar { ToolbarItem(placement: .topBarLeading) { SideMenuButton() } }
            }
        case .examples:
            WidgetSampleScreen()
        }
    }

    private var menu: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("LittlePress")
                .font(.title2.weight(.bold))
                .padding(.horizontal, 20)
                .padding(.top, 24)
                .padding(.bottom, 16)
            ForEach(DemoSection.allCases) { item in
                Button { choose(item) } label: {
                    HStack(spacing: 14) {
                        Image(systemName: item.icon)
                            .font(.system(size: 18, weight: .medium))
                            .frame(width: 28)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(item.title).font(.body.weight(.semibold))
                            Text(item.detail).font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)
                    .foregroundStyle(section == item ? Color.accentColor : Color.primary)
                    .background(section == item ? Color.accentColor.opacity(0.12) : Color.clear,
                                in: RoundedRectangle(cornerRadius: 12))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.horizontal, 8)
                .accessibilityAddTraits(section == item ? .isSelected : [])
                .accessibilityIdentifier("menu-\(item.rawValue)")
            }
            Spacer()
        }
        .frame(maxHeight: .infinity, alignment: .top)
        .background(.regularMaterial)
        .accessibilityHidden(!menuOpen)
    }

    private func choose(_ item: DemoSection) {
        visited.insert(item)
        section = item
        menuOpen = false
    }
}
