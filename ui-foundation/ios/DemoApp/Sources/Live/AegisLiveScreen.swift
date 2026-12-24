import AVFoundation
import LittlePressAegis
import SwiftUI

private let voiceSpeakingGreen = Color(red: 0x16 / 255.0, green: 0xA3 / 255.0, blue: 0x4A / 255.0)
/// From this width, when the screen is wider than tall, the program stands beside the conversation.
private let wideBreakpointPt: CGFloat = 720
private let conversationWidthPt: CGFloat = 372
private let waveformBarCount = 36

/// Aegis: small programs built by typing or talking. While typing, the program is part of the
/// conversation, whole, after the turn that last changed it. In a call it fills the screen over a
/// line or two of captions. On a wide screen it stands beside the conversation either way.
///
/// `model` outlives this screen's layouts, and its one program moves between those places without
/// restarting. Without a model on this phone the screen offers packaged programs and the way to
/// connect one.
@available(iOS 18.0, *)
struct AegisLiveScreen: View {
    @ObservedObject var model: AegisLiveScreenModel
    @ObservedObject var settings: ChatSettingsStore
    /// False while another section is shown; the screen stays mounted but must not hold the mic.
    let isActive: Bool
    @EnvironmentObject private var navigator: DemoNavigator
    @Environment(\.programAppearance) private var programAppearance
    @Environment(\.verticalSizeClass) private var heightClass
    @FocusState private var inputFocused: Bool
    /// The conversation stays at its end while things arrive, until the person scrolls it.
    @State private var following = true

    private var state: AegisLiveUiState { model.controller.ui }
    private var connected: Bool { !state.local || settings.hasModel }

    var body: some View {
        GeometryReader { screen in
            // The insets include the keyboard: a tablet held upright does not turn wide by typing.
            let height = screen.size.height + screen.safeAreaInsets.top + screen.safeAreaInsets.bottom
            let wide = screen.size.width >= wideBreakpointPt && screen.size.width >= height
            NavigationStack {
                Group {
                    if state.voiceLive && !wide { callStage } else { panes(wide: wide) }
                }
                .background(Shell.page)
                .navigationTitle("Aegis")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) { SideMenuButton() }
                    ToolbarItem(placement: .topBarTrailing) {
                        if !state.lines.isEmpty && !state.voiceLive {
                            Button(action: model.controller.newConversation) { Image(systemName: "square.and.pencil") }
                                .accessibilityLabel(cityWalkText("New conversation", "新对话"))
                                .accessibilityIdentifier("aegis-new")
                        }
                    }
                }
                .toolbar(state.voiceLive && !wide ? .hidden : .visible, for: .navigationBar)
            }
        }
        .onAppear {
            model.surfaceHost.appearance = programAppearance
            model.startIfNeeded()
        }
        .onChange(of: programAppearance) { _, next in model.surfaceHost.appearance = next }
        .onChange(of: state.tokenRejected && isActive) { _, rejected in
            // The service refused the token: open the settings, where it is entered.
            if rejected { navigator.settingsOpen = true }
        }
        // The keyboard would stay up over the menu and the section chosen there.
        .onChange(of: navigator.menuOpen) { _, open in if open { inputFocused = false } }
        .onChange(of: isActive) { _, active in
            model.surfaceHost.resting = !active
            if !active { model.controller.stopVoice() }
        }
    }

    // ---- The conversation, with the program in it or beside it -----------------------------

    private func panes(wide: Bool) -> some View {
        let beside = wide && state.hasProgram
        return HStack(spacing: 0) {
            VStack(spacing: 0) {
                if !state.lines.isEmpty {
                    conversation(programInside: !wide)
                } else if connected {
                    startAsking
                } else {
                    EmptySection {
                        SectionHeading(text: cityWalkText("Say what you want to make", "想做什么，直接说"))
                        FirstRunPrograms(count: nil)
                    }
                }
                composer.composerPlace()
            }
            .frame(maxWidth: beside ? conversationWidthPt : .infinity)
            if beside {
                Shell.line.frame(width: 1).ignoresSafeArea(edges: .bottom)
                ScrollView { programCard.padding(16) }.frame(maxWidth: .infinity)
            }
        }
    }

    /// An empty conversation: what to say, with pictures of what comes back, or the service's own starters.
    private var startAsking: some View {
        EmptySection {
            if let problem = state.problem { ProblemCard(message: problem).padding(.bottom, 16) }
            SectionHeading(text: cityWalkText("Say what you want to make", "想做什么，直接说"))
            if state.local {
                HStack(alignment: .top, spacing: 12) {
                    ForEach(LiveStarter.local) { starter in
                        // A third of a landscape phone's width leaves too little height for the names.
                        PictureTile(id: starter.picture, title: starter.name) { ask(starter.words) }
                            .frame(maxWidth: heightClass == .compact ? 140 : .infinity)
                    }
                }
                .padding(.top, 12)
            } else {
                if let description = state.activeProfile?.description {
                    Text(description).font(.subheadline).foregroundStyle(Shell.quiet).padding(.top, 8)
                }
                SuggestionRows(suggestions: state.activeProfile?.starters ?? [], onChoose: ask)
            }
        }
    }

    private func conversation(programInside: Bool) -> some View {
        let items = conversationItems(state.lines, programTurns: programInside && state.hasProgram ? state.programTurns : [])
        // Follows what is new; a section left and found again keeps its place.
        let newest = "\(items.count)/\(state.lines.last?.text.count ?? 0)/\(state.programTurns.last ?? -1)/\(working != nil)"
        return ScrollViewReader { proxy in
            ScrollView {
                // Not lazy: a program scrolled out of a lazy list leaves the screen, and starts over.
                VStack(alignment: .leading, spacing: 16) {
                    ForEach(items) { item in
                        switch item {
                        case .line(let line): ChatLineView(line: line)
                        case .program: programCard
                        case .moved:
                            Text(cityWalkText("The program moved below with its changes", "界面有改动，已更新到下面"))
                                .font(.footnote)
                                .foregroundStyle(Shell.quiet)
                                .padding(.horizontal, 16)
                                .padding(.vertical, 12)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(Shell.fill, in: RoundedRectangle(cornerRadius: 14))
                        }
                    }
                    if let problem = state.problem { ProblemCard(message: problem).accessibilityIdentifier("aegis-problem") }
                    if let working { StatusLine(status: working) }
                    Color.clear.frame(height: 1).id("end").accessibilityHidden(true)
                }
                .padding(.horizontal, 16)
                .padding(.top, 12)
                .frame(maxWidth: Shell.readingWidth)
                .frame(maxWidth: .infinity)
                // A program says how tall it is a moment after it was put in.
                .onGeometryChange(for: CGFloat.self, of: \.size.height) { _ in
                    if following { proxy.scrollTo("end", anchor: .bottom) }
                }
            }
            .defaultScrollAnchor(.bottom, for: .initialOffset)
            .defaultScrollAnchor(.bottom, for: .sizeChanges)
            .scrollDismissesKeyboard(.interactively)
            .accessibilityIdentifier("aegis-conversation")
            .onScrollPhaseChange { _, phase in if phase == .interacting { following = false } }
            .onChange(of: newest) { _, _ in
                following = true
                withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo("end", anchor: .bottom) }
            }
        }
    }

    /// What is being built, or why nothing was: the agent has the request, or its program did not run.
    private var working: LiveBanner? {
        state.banner ?? (state.handedOff || state.waiting > 0
            ? LiveBanner(text: cityWalkText("Working on it…", "正在处理……"), bad: false) : nil)
    }

    /// The running program in a hairline frame, in the colour it draws its own page in.
    @ViewBuilder private var programCard: some View {
        if let controller = model.surfaceHost.controller {
            AegisSurface(controller: controller)
                .id(ObjectIdentifier(controller))
                .frame(maxWidth: .infinity)
                .padding(8)
                .background(programAppearance.flatMap { Color(css: $0.colors.bg) } ?? Shell.page)
                .clipShape(RoundedRectangle(cornerRadius: 18))
                .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(Shell.line))
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("aegis-program")
        }
    }

    // ---- The field at the bottom -----------------------------------------------------------

    @ViewBuilder private var composer: some View {
        VStack(spacing: 8) {
            if state.voiceState == .error { voiceProblem }
            if state.voiceLive {
                voiceBar
            } else if connected {
                askField
            } else {
                ConnectModelBar { navigator.settingsOpen = true }
            }
        }
    }

    /// Sends what is typed, and starts a call when nothing is.
    private var askField: some View {
        let ready = !state.session.isEmpty
        let blank = state.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return Composer(
            text: Binding(get: { state.text }, set: model.controller.updateText),
            placeholder: state.lines.isEmpty ? cityWalkText("Something you want to see", "说一句想看的东西") : cityWalkText("Ask for a change", "接着改"),
            label: cityWalkText("Ask the assistant", "向助手提问"),
            fieldID: "aegis-input",
            onSend: { if ready && !blank { send() } }
        ) {
            if blank && !state.availableProviders.isEmpty {
                ComposerButton(icon: "waveform", label: cityWalkText("Talk instead of typing", "用语音说"), action: handleVoiceToggle)
                    .disabled(!ready)
                    .accessibilityIdentifier("aegis-call")
            } else {
                ComposerButton(icon: "arrow.up", label: cityWalkText("Send", "发送"), action: send)
                    .disabled(!ready || blank)
                    .accessibilityIdentifier("aegis-send")
            }
        }
        .focused($inputFocused)
    }

    private func send() {
        inputFocused = false // the program needs the room
        model.controller.sendTyped()
    }

    private func ask(_ words: String) {
        model.controller.updateText(words)
        send()
    }

    private var voiceBar: some View {
        VoiceBarRow(
            state: state.voiceState,
            muted: state.muted,
            canCutIn: state.provider == .openai || state.provider == .gemini,
            levels: model.controller.voiceLevels,
            onMute: model.controller.setMuted,
            onEnd: handleVoiceToggle
        )
    }

    private var voiceProblem: some View {
        HStack(spacing: 10) {
            ProblemCard(message: state.voiceDetail.isEmpty
                ? cityWalkText("Voice stopped.", "语音中断了。")
                : cityWalkText("Voice stopped: \(state.voiceDetail)", "语音中断：\(state.voiceDetail)"))
            Button(cityWalkText("Try again", "再试一次"), action: handleVoiceToggle)
                .buttonStyle(.bordered)
                .disabled(state.session.isEmpty)
        }
    }

    // ---- A call on a phone held upright ----------------------------------------------------

    /// The program over the captions and the voice bar.
    private var callStage: some View {
        VStack(alignment: .leading, spacing: 12) {
            if state.hasProgram {
                ScrollView { programCard }.frame(maxHeight: .infinity)
            } else {
                SectionHeading(text: cityWalkText("Say what you want to make", "想做什么，直接说"))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 24)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            VStack(alignment: .leading, spacing: 4) {
                if let working { StatusLine(status: working) }
                let captions = callCaptions(state.lines)
                // The newest words, cut at the start when they are longer than a line.
                if let asked = captions.asked { Text(asked).font(.footnote).foregroundStyle(Shell.quiet).lineLimit(1).truncationMode(.head) }
                if let reply = captions.reply { Text(reply).lineLimit(2) }
            }
            .padding(.horizontal, 8)
            voiceBar
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
    }

    // ---- Microphone permission -----------------------------------------------------------

    private func handleVoiceToggle() {
        if state.voiceLive {
            model.controller.stopVoice()
            return
        }
        switch AVAudioApplication.shared.recordPermission {
        case .granted:
            model.controller.startVoice()
        case .undetermined:
            Task { @MainActor in
                let granted = await AVAudioApplication.requestRecordPermission()
                if granted {
                    model.controller.startVoice()
                } else {
                    model.controller.reportVoiceError(
                        cityWalkText("Microphone permission was denied.", "没有获得麦克风权限。")
                    )
                }
            }
        case .denied:
            model.controller.reportVoiceError(
                cityWalkText("Allow microphone access in Settings.", "请在系统设置里允许访问麦克风。")
            )
        @unknown default:
            model.controller.startVoice()
        }
    }
}

extension Color {
    /// `#RRGGBB` or `#RRGGBBAA`, as themes and programs write colours; nil for anything else.
    init?(css: String) {
        guard css.wholeMatch(of: /#([0-9A-Fa-f]{6})([0-9A-Fa-f]{2})?/) != nil, let value = UInt64(css.dropFirst(), radix: 16) else { return nil }
        let rgba = css.count == 7 ? value << 8 | 0xFF : value
        func part(_ shift: UInt64) -> Double { Double(rgba >> shift & 0xFF) / 255 }
        self.init(.sRGB, red: part(24), green: part(16), blue: part(8), opacity: part(0))
    }
}

@available(iOS 18.0, *)
private struct ChatLineView: View {
    let line: LiveChatLine

    var body: some View {
        Group {
            switch line.role {
            case .user: UserBubble(text: line.text)
            case .note: Text(line.text).font(.footnote).foregroundStyle(Shell.quiet)
            case .error: Text(line.text).font(.subheadline).foregroundStyle(Shell.problem)
            case .agent: Text(line.text).textSelection(.enabled).padding(.trailing, 24)
            case .assistant:
                VStack(alignment: .leading, spacing: 4) {
                    Label(cityWalkText("Spoken", "语音回答"), systemImage: "waveform").font(.caption).foregroundStyle(Shell.quiet)
                    Text(line.text).textSelection(.enabled)
                }
                .padding(.trailing, 24)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(who): \(line.text)")
    }

    private var who: String {
        switch line.role {
        case .user: cityWalkText("You", "你")
        case .assistant: cityWalkText("Voice", "语音")
        case .agent: cityWalkText("Assistant", "助手")
        case .note: cityWalkText("Note", "提示")
        case .error: cityWalkText("Problem", "出错")
        }
    }
}

private struct StatusLine: View {
    let status: LiveBanner

    var body: some View {
        if status.bad {
            ProblemCard(message: status.text)
        } else {
            HStack(spacing: 10) {
                ProgressView()
                Text(status.text).font(.subheadline).foregroundStyle(Shell.quiet)
            }
            .accessibilityElement(children: .combine)
        }
    }
}

/// The Aegis conversation with the program it has running. It belongs to the app and not to the
/// Aegis screen: the settings change it too, and it keeps the running program and the call while
/// SwiftUI swaps layouts.
@MainActor @available(iOS 18.0, *)
final class AegisLiveScreenModel: ObservableObject {
    let controller: AegisLiveController
    let surfaceHost: AegisLiveSurfaceHost
    private var started = false
    private var forwarders: [Any] = []

    init(initialOrigin: String = LiveClient.localDevOrigin) {
        let controller = AegisLiveController(
            initialOrigin: initialOrigin,
            // On the phone unless the person moved it to the Playground service.
            savedLocal: { UserDefaults.standard.object(forKey: AegisLiveController.localKey) as? Bool ?? true },
            onLocalSaved: { UserDefaults.standard.set($0, forKey: AegisLiveController.localKey) }
        )
        let surfaceHost = AegisLiveSurfaceHost(
            onEvent: { [weak controller] jobId, event in
                controller?.onSurfaceEvent(jobId: jobId, event: event)
            },
            onStatus: { [weak controller] jobId, status in
                controller?.onSurfaceStatus(jobId: jobId, status: status)
            }
        )
        self.controller = controller
        self.surfaceHost = surfaceHost
        controller.attachSurface(surfaceHost)
        // Forward nested ObservableObject changes so the screen re-renders on controller/surface updates.
        forwarders = [
            controller.objectWillChange.sink { [weak self] _ in self?.objectWillChange.send() },
            surfaceHost.objectWillChange.sink { [weak self] _ in self?.objectWillChange.send() },
        ]
    }

    func startIfNeeded() {
        guard !started else { return }
        started = true
        controller.start()
    }

    func dispose() {
        controller.dispose()
        controller.attachSurface(nil)
    }
}

// ---- Voice Bar ---------------------------------------------------------------------------

@available(iOS 18.0, *)
private struct VoiceBarRow: View {
    let state: LiveVoiceState
    let muted: Bool
    /// Realtime voice models hear the user while they talk; DeepSeek and the iPhone voice do not.
    let canCutIn: Bool
    let levels: () -> LiveVoiceLevels?
    let onMute: (Bool) -> Void
    let onEnd: () -> Void

    @State private var samples: [(Float, Int)] = Array(repeating: (0, 0), count: waveformBarCount)
    @State private var pulsing = false

    private var statusText: String {
        if muted && state == .listening {
            return cityWalkText("Microphone off", "麦克风已关")
        }
        switch state {
        case .connecting: return cityWalkText("Connecting…", "正在连接……")
        case .speaking: return cityWalkText("Speaking", "在说")
        default: return cityWalkText("Listening", "在听")
        }
    }

    private var dotColor: Color {
        switch state {
        case .connecting: return Shell.quiet.opacity(pulsing ? 1.0 : 0.35)
        case .speaking: return voiceSpeakingGreen
        default: return Shell.ink
        }
    }

    var body: some View {
        let hint = canCutIn
            ? cityWalkText(
                "The conversation stays open until you end it. Speak at any time, also while the assistant is talking.",
                "对话会一直开着，直到你结束它。随时可以说话，助手正在说的时候也可以。"
            )
            : cityWalkText(
                "The conversation stays open until you end it. Speak when it is listening; pause to send.",
                "对话会一直开着，直到你结束它。显示「在听」时说话，停顿一下就会发出去。"
            )

        HStack(spacing: 10) {
            Circle()
                .fill(dotColor)
                .frame(width: 10, height: 10)
            Text(statusText)
                .font(.footnote.weight(.medium))
                .lineLimit(1)

            Canvas { context, size in
                let barW: CGFloat = 3
                let gap: CGFloat = 3
                let totalW = CGFloat(samples.count) * barW + CGFloat(max(0, samples.count - 1)) * gap
                let startX = max(0, size.width - totalW)
                let centerY = size.height / 2
                let maxH = max(4, size.height - 2)
                for (i, sample) in samples.enumerated() {
                    let h = min(max(3 + CGFloat(sample.0) * (maxH - 3), 3), maxH)
                    let x = startX + CGFloat(i) * (barW + gap)
                    guard x + barW >= 0, x <= size.width else { continue }
                    let rect = CGRect(x: x, y: centerY - h / 2, width: barW, height: h)
                    let color: Color = switch sample.1 {
                    case 2: voiceSpeakingGreen
                    case 1: Shell.ink
                    default: Shell.quiet.opacity(0.5)
                    }
                    context.fill(Path(roundedRect: rect, cornerRadius: barW / 2), with: .color(color))
                }
            }
            .frame(maxWidth: .infinity, minHeight: 28, maxHeight: 28)
            .accessibilityLabel(hint)

            Button {
                onMute(!muted)
            } label: {
                Image(systemName: muted ? "mic.slash.fill" : "mic.fill")
                    .font(.system(size: 16))
                    .frame(width: 44, height: 44)
                    .background(muted ? Shell.ink : Color.clear, in: Circle())
                    .foregroundStyle(muted ? Shell.page : Shell.ink)
            }
            .accessibilityLabel(muted ? cityWalkText("Unmute", "打开麦克风") : cityWalkText("Mute", "关闭麦克风"))

            Button(action: onEnd) {
                Image(systemName: "phone.down.fill")
                    .font(.system(size: 17))
                    .foregroundStyle(.white)
                    .frame(width: 44, height: 44)
                    .background(Shell.hangUp, in: Circle())
            }
            .accessibilityLabel(cityWalkText("End the call", "结束通话"))
            .accessibilityIdentifier("aegis-end")
        }
        .buttonStyle(.plain)
        .padding(.leading, 18)
        .padding([.trailing, .vertical], 4)
        .background(Shell.fill, in: RoundedRectangle(cornerRadius: 26))
        .onAppear {
            withAnimation(.easeInOut(duration: 0.7).repeatForever(autoreverses: true)) {
                pulsing = true
            }
        }
        .task {
            var peakMic: Float = 0
            var peakVoice: Float = 0
            var elapsedMs: UInt64 = 0
            while !Task.isCancelled {
                if let heard = levels() {
                    peakMic = max(peakMic, heard.mic)
                    peakVoice = max(peakVoice, heard.voice)
                }
                try? await Task.sleep(nanoseconds: 24_000_000)
                elapsedMs += 24
                if elapsedMs >= 70 {
                    elapsedMs = 0
                    let level = max(peakMic, peakVoice)
                    let who: Int = if level < 0.04 {
                        0
                    } else if peakVoice >= peakMic {
                        2
                    } else {
                        1
                    }
                    peakMic = 0
                    peakVoice = 0
                    if !samples.isEmpty { samples.removeFirst() }
                    samples.append((level, who))
                }
            }
        }
    }
}
