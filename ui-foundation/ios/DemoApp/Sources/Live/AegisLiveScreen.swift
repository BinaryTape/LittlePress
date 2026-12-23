import AVFoundation
import LittlePressAegis
import SwiftUI

private let voiceSpeakingGreen = Color(red: 0x16 / 255.0, green: 0xA3 / 255.0, blue: 0x4A / 255.0)
private let wideBreakpointPt: CGFloat = 720
private let waveformBarCount = 36

/// Responsive Aegis Live voice assistant screen for the iOS DemoApp, mirroring Web `AegisLive.tsx`
/// and Android `AegisLiveScreen.kt`:
/// - Wide landscape (`>= 720 pt` and `width >= height`): 5:5 split (conversation left, program stage right).
/// - Compact portrait: stacked layout (program stage top, conversation bottom).
@available(iOS 18.0, *)
struct AegisLiveScreen: View {
    @Environment(\.colorScheme) private var colorScheme
    @StateObject private var model: AegisLiveScreenModel
    @State private var settingsOpen: Bool

    /// False while another section is shown; the screen stays mounted but must not hold the mic.
    private let isActive: Bool

    init(initialOrigin: String = LiveClient.localDevOrigin, initialSettingsOpen: Bool = false, isActive: Bool = true) {
        self.isActive = isActive
        _model = StateObject(wrappedValue: AegisLiveScreenModel(initialOrigin: initialOrigin))
        _settingsOpen = State(initialValue: initialSettingsOpen)
    }

    private var state: AegisLiveUiState { model.controller.ui }

    var body: some View {
        GeometryReader { geo in
            let isWide = geo.size.width >= wideBreakpointPt && geo.size.width >= geo.size.height
            let stagePlaceholder = cityWalkText(
                "What the assistant makes appears here.",
                "助手做出来的界面会出现在这里。"
            )
            let stageBanner = state.banner
                ?? (state.handedOff
                    ? LiveBanner(text: cityWalkText("Working on it…", "正在处理……"), bad: false)
                    : nil)

            Group {
                if isWide {
                    HStack(spacing: 0) {
                        conversationPane
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                        Divider()
                        programStagePane(banner: stageBanner, placeholder: stagePlaceholder)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                    }
                } else {
                    VStack(spacing: 0) {
                        let hasStageContent = state.hasProgram || stageBanner != nil
                        programStagePane(banner: stageBanner, placeholder: stagePlaceholder)
                            .frame(maxWidth: .infinity)
                            .frame(
                                minHeight: hasStageContent ? nil : 112,
                                maxHeight: hasStageContent ? geo.size.height * 0.52 : 120
                            )
                        Divider()
                        conversationPane
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
            }
        }
        .navigationTitle("Aegis")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    settingsOpen = true
                } label: {
                    Image(systemName: "gearshape")
                }
                .accessibilityLabel(cityWalkText("Settings", "设置"))
                .accessibilityIdentifier("aegis-live-settings")
            }
        }
        .sheet(isPresented: $settingsOpen) {
            AegisLiveSettingsSheet(
                state: state,
                onSwitchLocal: { model.controller.switchSource(local: $0) },
                onSwitchWeb: { model.controller.switchSource(web: $0) },
                onSelectThinking: model.controller.chooseThinking,
                onSwitchSceneScripts: model.controller.chooseSceneScripts,
                onUpdateKnowledge: model.controller.updateKnowledge,
                onSaveKnowledge: model.controller.saveKnowledge,
                onSelectProvider: model.controller.selectProvider,
                onConnect: model.controller.applyConnection,
                onUseLocal: model.controller.useLocal
            )
        }
        .onAppear {
            model.startIfNeeded()
        }
        .onChange(of: state.tokenRejected) { _, rejected in
            if rejected { settingsOpen = true }
        }
        .onChange(of: colorScheme) { _, _ in
            model.surfaceHost.updateColorScheme()
        }
        .onChange(of: isActive) { _, active in
            if !active { model.controller.stopVoice() }
        }
        .onDisappear {
            model.dispose()
        }
    }

    // ---- Conversation pane ---------------------------------------------------------------

    private var conversationPane: some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 12) {
                        if let problem = state.problem {
                            Text(problem)
                                .font(.subheadline)
                                .foregroundStyle(.red)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 10)
                                .background(Color.red.opacity(0.1), in: RoundedRectangle(cornerRadius: 12))
                                .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.red.opacity(0.3)))
                                .accessibilityIdentifier("aegis-live-problem")
                        }

                        if state.lines.isEmpty && state.problem == nil {
                            emptyConversationView
                        }

                        ForEach(state.lines) { line in
                            chatLineRow(line)
                                .id(line.id)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 14)
                }
                .scrollDismissesKeyboard(.interactively)
                .onChange(of: state.lines.last?.id) { _, lastId in
                    if let lastId {
                        withAnimation(.easeOut(duration: 0.2)) {
                            proxy.scrollTo(lastId, anchor: .bottom)
                        }
                    }
                }
                .onChange(of: state.lines.last?.text.count) { _, _ in
                    if let lastId = state.lines.last?.id {
                        proxy.scrollTo(lastId, anchor: .bottom)
                    }
                }
            }

            if state.voiceLive {
                VoiceBarRow(
                    state: state.voiceState,
                    muted: state.muted,
                    canCutIn: state.provider == .openai || state.provider == .gemini,
                    levels: model.controller.voiceLevels,
                    onMute: model.controller.setMuted,
                    onEnd: handleVoiceToggle
                )
                .padding(.horizontal, 14)
                .padding(.vertical, 6)
            } else if state.voiceState == .error {
                voiceErrorRow
                    .padding(.horizontal, 14)
                    .padding(.vertical, 6)
            }

            composerCard
                .padding(.horizontal, 14)
                .padding(.top, 4)
                .padding(.bottom, 12)
        }
    }

    private var emptyConversationView: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(
                state.activeProfile?.description
                    ?? cityWalkText(
                        "Ask for something you want to see.",
                        "说一句想看的东西。"
                    )
            )
            .font(.subheadline)
            .foregroundStyle(.secondary)

            let starters = state.activeProfile?.starters ?? []
            if !starters.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(starters, id: \.self) { starter in
                        Button {
                            model.controller.updateText(starter)
                        } label: {
                            Text(starter)
                                .font(.footnote)
                                .multilineTextAlignment(.leading)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 8)
                                .frame(minHeight: 36, alignment: .leading)
                        }
                        .buttonStyle(.bordered)
                        .clipShape(Capsule())
                    }
                }
            }
        }
        .padding(.top, 8)
    }

    private func chatLineRow(_ line: LiveChatLine) -> some View {
        let label: String = switch line.role {
        case .user: cityWalkText("You", "你")
        case .assistant: cityWalkText("Voice", "语音")
        case .agent: cityWalkText("Assistant", "助手")
        case .note: cityWalkText("Note", "提示")
        case .error: cityWalkText("Problem", "出错")
        }
        let labelColor: Color = switch line.role {
        case .user: .primary
        case .error: .red
        default: .secondary
        }
        let textColor: Color = (line.role == .error) ? .red : .primary

        return HStack(alignment: .top, spacing: 10) {
            Text(label)
                .font(.caption.weight(.medium))
                .foregroundStyle(labelColor)
                .frame(width: 54, alignment: .leading)
                .padding(.top, 2)
            Text(line.text)
                .font(.subheadline)
                .foregroundStyle(textColor)
                .frame(maxWidth: .infinity, alignment: .leading)
                .textSelection(.enabled)
        }
    }

    private var voiceErrorRow: some View {
        HStack(spacing: 10) {
            let detail = state.voiceDetail
            Text(
                detail.isEmpty
                    ? cityWalkText("Voice stopped.", "语音中断了。")
                    : cityWalkText("Voice stopped: \(detail)", "语音中断：\(detail)")
            )
            .font(.footnote)
            .foregroundStyle(.red)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(Color.red.opacity(0.1), in: RoundedRectangle(cornerRadius: 14))

            Button(cityWalkText("Try again", "再试一次")) {
                handleVoiceToggle()
            }
            .buttonStyle(.bordered)
            .clipShape(Capsule())
            .disabled(state.session.isEmpty)
        }
    }

    private var composerCard: some View {
        let example = state.activeProfile?.starters.first ?? ""
        let placeholder = (state.lines.isEmpty && !example.isEmpty)
            ? example
            : cityWalkText("Ask for something you want to see", "说一句想看的东西")
        let textBinding = Binding(
            get: { state.text },
            set: { model.controller.updateText($0) }
        )
        let canSend = !state.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !state.session.isEmpty

        return VStack(spacing: 8) {
            TextField(placeholder, text: textBinding, axis: .vertical)
                .lineLimit(1...5)
                .submitLabel(.send)
                .onSubmit {
                    if canSend { model.controller.sendTyped() }
                }
                .accessibilityLabel(cityWalkText("Ask the assistant", "向助手提问"))
                .accessibilityIdentifier("aegis-live-input")

            HStack(spacing: 8) {
                // On the phone there is one scenario, so nothing to choose.
                if !state.local && !state.profiles.isEmpty {
                    Menu {
                        ForEach(state.profiles) { profile in
                            Button(profile.name) {
                                model.controller.chooseProfile(profile.id)
                            }
                        }
                    } label: {
                        HStack(spacing: 4) {
                            Text(state.activeProfile?.name ?? cityWalkText("Scenario", "场景"))
                                .font(.footnote.weight(.medium))
                                .lineLimit(1)
                            Image(systemName: "chevron.down")
                                .font(.caption2)
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(Color(.secondarySystemFill), in: Capsule())
                    }
                    .disabled(state.voiceLive)
                }

                if !state.availableProviders.isEmpty {
                    Button(action: handleVoiceToggle) {
                        Image(systemName: state.voiceLive ? "stop.fill" : "mic.fill")
                            .font(.system(size: state.voiceLive ? 14 : 17))
                            .frame(width: 38, height: 38)
                            .background(
                                state.voiceLive ? Color.accentColor : Color(.secondarySystemFill),
                                in: Circle()
                            )
                            .foregroundStyle(state.voiceLive ? Color.white : Color.primary)
                    }
                    .disabled(state.session.isEmpty)
                    .accessibilityLabel(
                        state.voiceLive
                            ? cityWalkText("Stop talking", "结束语音")
                            : cityWalkText("Talk instead of typing", "用语音说")
                    )
                    .accessibilityIdentifier("aegis-live-voice-toggle")
                }

                if state.waiting > 0 {
                    Text(cityWalkText("Working on it…", "正在处理……"))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }

                Spacer(minLength: 4)

                Button {
                    model.controller.sendTyped()
                } label: {
                    Image(systemName: "arrow.up")
                        .font(.system(size: 16, weight: .semibold))
                        .frame(width: 38, height: 38)
                        .background(canSend ? Color.primary : Color(.tertiarySystemFill), in: Circle())
                        .foregroundStyle(canSend ? Color(.systemBackground) : Color.secondary)
                }
                .disabled(!canSend)
                .accessibilityLabel(cityWalkText("Send", "发送"))
                .accessibilityIdentifier("aegis-live-send")
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(Color(.systemBackground), in: RoundedRectangle(cornerRadius: 20))
        .overlay(RoundedRectangle(cornerRadius: 20).stroke(Color(.separator)))
    }

    // ---- Program stage pane --------------------------------------------------------------

    private func programStagePane(banner: LiveBanner?, placeholder: String) -> some View {
        ScrollView {
            VStack(spacing: 10) {
                if let banner {
                    Text(banner.text)
                        .font(.footnote)
                        .foregroundStyle(banner.bad ? Color.red : Color.primary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 9)
                        .background(
                            banner.bad ? Color.red.opacity(0.1) : Color(.systemBackground),
                            in: RoundedRectangle(cornerRadius: 12)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 12)
                                .stroke(banner.bad ? Color.red.opacity(0.35) : Color(.separator))
                        )
                }

                if let aegisController = model.surfaceHost.controller {
                    AegisSurface(controller: aegisController)
                        .id(ObjectIdentifier(aegisController))
                        .frame(maxWidth: .infinity)
                        .background(Color(.systemBackground), in: RoundedRectangle(cornerRadius: 14))
                        .clipShape(RoundedRectangle(cornerRadius: 14))
                        .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color(.separator)))
                } else if banner == nil {
                    Text(placeholder)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: .infinity, minHeight: 72)
                        .padding(.horizontal, 20)
                }
            }
            .padding(14)
        }
        .background(Color(.secondarySystemBackground).opacity(0.6))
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

/// Owns the paired `AegisLiveController` and `AegisLiveSurfaceHost` for one screen lifetime so
/// SwiftUI layout swaps between portrait and landscape keep the running program and voice call.
@MainActor @available(iOS 18.0, *)
private final class AegisLiveScreenModel: ObservableObject {
    let controller: AegisLiveController
    let surfaceHost: AegisLiveSurfaceHost
    private var started = false
    private var forwarders: [Any] = []

    init(initialOrigin: String) {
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
        case .connecting: return Color.secondary.opacity(pulsing ? 1.0 : 0.35)
        case .speaking: return voiceSpeakingGreen
        default: return .primary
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
                    case 1: .primary
                    default: Color(.separator)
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
                    .frame(width: 36, height: 36)
                    .background(muted ? Color.accentColor : Color.clear, in: Circle())
                    .foregroundStyle(muted ? Color.white : Color.primary)
            }
            .accessibilityLabel(muted ? cityWalkText("Unmute", "打开麦克风") : cityWalkText("Mute", "关闭麦克风"))

            Button(cityWalkText("End", "结束"), action: onEnd)
                .font(.footnote.weight(.medium))
                .buttonStyle(.bordered)
                .clipShape(Capsule())
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Color(.systemBackground), in: RoundedRectangle(cornerRadius: 20))
        .overlay(RoundedRectangle(cornerRadius: 20).stroke(Color(.separator)))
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

// ---- Settings Sheet ----------------------------------------------------------------------

/// Where Aegis runs and with what, laid out like Chat settings: nothing is applied until Save.
/// The knowledge switches are the exception: they act on the conversation under way.
@available(iOS 18.0, *)
private struct AegisLiveSettingsSheet: View {
    @Environment(\.dismiss) private var dismiss

    let state: AegisLiveUiState
    let onSwitchLocal: (Bool) -> Void
    let onSwitchWeb: (Bool) -> Void
    let onSelectThinking: (String?) -> Void
    let onSwitchSceneScripts: (Bool) -> Void
    let onUpdateKnowledge: (String) -> Void
    let onSaveKnowledge: () -> Void
    let onSelectProvider: (LiveVoiceProvider) -> Void
    let onConnect: (String, String) -> Void
    let onUseLocal: () -> Void

    @State private var draftLocal = true
    @State private var draftURL = ""
    @State private var draftKey = ""
    @State private var draftModel = ""
    @State private var draftVoice = LiveVoiceProvider.device
    @State private var draftOrigin = ""
    @State private var draftToken = ""
    @State private var draftThinking = "default"
    @State private var draftSceneScripts = false

    /// The address typed, or the local dev address when the field is left blank.
    private var origin: String {
        let typed = draftOrigin.trimmingCharacters(in: .whitespacesAndNewlines)
        return typed.isEmpty ? LiveClient.localDevOrigin : typed
    }

    private var valid: Bool {
        if draftLocal {
            return ChatEndpoint(baseURL: draftURL, model: draftModel, apiKey: draftKey) != nil
                && AegisLiveController.runsOnPhone(draftVoice)
        }
        let token = draftToken.trimmingCharacters(in: .whitespacesAndNewlines)
        return ChatSettings.httpURL(origin) != nil && (token.isEmpty || LiveClient.usableToken(token) != nil)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker(cityWalkText("Runs on", "运行方式"), selection: $draftLocal) {
                        Text(cityWalkText("This iPhone", "本机")).tag(true)
                        Text(cityWalkText("Playground service", "Playground 服务")).tag(false)
                    }
                    .pickerStyle(.segmented)
                    .disabled(state.voiceLive)
                    .accessibilityIdentifier("aegis-live-runs-on")
                } header: {
                    Text(cityWalkText("Runs on", "运行方式"))
                } footer: {
                    Text(draftLocal
                         ? cityWalkText("The phone asks the model for each screen and checks it itself. No server.",
                                        "手机直接请模型做界面，自己检查，不需要服务端。")
                         : cityWalkText("The Playground on your computer runs the voice and the screens, with knowledge and web search.",
                                        "由你电脑上的 Playground 负责语音和界面，可以用知识库和联网搜索。"))
                }
                if draftLocal {
                    phoneModel
                } else {
                    service
                    thinking
                    if !state.local {
                        knowledge
                    }
                }
                sceneScripts
                voice
            }
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .navigationTitle(cityWalkText("Settings", "设置"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(cityWalkText("Cancel", "取消")) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(cityWalkText("Save", "保存"), action: save)
                        .disabled(!valid)
                        .accessibilityIdentifier("aegis-live-save")
                }
            }
        }
        .onAppear(perform: load)
    }

    // ---- This iPhone ------------------------------------------------------------------------

    private var phoneModel: some View {
        Section {
            ChatModelFields(url: $draftURL, key: $draftKey, model: $draftModel)
        } header: {
            Text(cityWalkText("Model", "模型"))
        } footer: {
            Text(cityWalkText("An OpenAI-compatible endpoint, the same one Chat uses. The key is kept in this device's Keychain.",
                              "OpenAI 兼容的接口，和「对话」用的是同一个。key 保存在本机钥匙串。"))
        }
    }

    // ---- Voice: one choice, wherever Aegis runs ----------------------------------------------

    private var voice: some View {
        Section {
            Picker(cityWalkText("Voice", "语音"), selection: $draftVoice) {
                ForEach(AegisLiveController.voiceOrder) { item in
                    Text(item == .device ? cityWalkText("iPhone speech", "iPhone 自带") : item.label).tag(item)
                }
            }
            .disabled(state.voiceLive)
            .accessibilityIdentifier("aegis-live-provider")
        } header: {
            Text(cityWalkText("Voice", "语音"))
        } footer: {
            if draftLocal && !AegisLiveController.runsOnPhone(draftVoice) {
                Text(cityWalkText("\(draftVoice.label) runs through the Playground service: choose it above, or another voice.",
                                  "\(draftVoice.label) 要通过 Playground 服务：在上面选「Playground 服务」，或换一个语音。"))
                    .foregroundStyle(.red)
            } else {
                Text(voiceFooter)
            }
        }
    }

    private var voiceFooter: String {
        switch (draftVoice, draftLocal) {
        case (.device, true):
            return cityWalkText("The iPhone's own speech recognition and voice.", "用 iPhone 自带的语音识别和朗读。")
        case (.device, false):
            return cityWalkText("The iPhone hears and speaks; the service answers (it needs DEEPSEEK_API_KEY).",
                                "iPhone 自带识别和朗读，回答由服务给出（服务上要配 DEEPSEEK_API_KEY）。")
        case (.deepseek, true):
            let deepseek = DeepSeekSpeech.baseURL
            let key = draftURL.trimmingCharacters(in: .whitespacesAndNewlines) == deepseek
                ? draftKey : ChatSettings.readSecret(.modelKey, origin: deepseek)
            return key.isEmpty
                ? cityWalkText("Needs a DeepSeek key: fill in DeepSeek under Model and enter it.", "需要 DeepSeek 的 key：在「模型」里填入 DeepSeek 并填上 key。")
                : cityWalkText("DeepSeek's speech recognition and voice, with the DeepSeek key saved here.", "用 DeepSeek 的语音识别和朗读，key 用这里保存的 DeepSeek key。")
        default:
            return cityWalkText("Its key is set on the service: \(keyName(draftVoice)).", "key 配在服务上：\(keyName(draftVoice))。")
        }
    }

    // ---- Playground service -----------------------------------------------------------------

    private var service: some View {
        Section {
            TextField(LiveClient.localDevOrigin, text: $draftOrigin)
                .textContentType(.URL)
                .keyboardType(.URL)
                .accessibilityIdentifier("aegis-live-origin")
            SecureField(state.token.isEmpty || state.local ? cityWalkText("Token", "口令") : cityWalkText("Token (saved)", "口令（已保存）"),
                        text: $draftToken)
                .accessibilityIdentifier("aegis-live-token")
            if let problem = state.originError ?? state.tokenError ?? (state.tokenRejected
                ? cityWalkText("The service did not accept this token.", "服务没有接受这个口令。") : nil) {
                Label(problem, systemImage: "exclamationmark.triangle.fill").foregroundStyle(.red).font(.footnote)
            }
        } header: {
            Text(cityWalkText("Playground service", "Playground 服务"))
        } footer: {
            Text(cityWalkText(
                "Run ./scripts/dev.sh on your computer; it prints the token. Left blank, the address is http://127.0.0.1:8200 (the Simulator); a phone uses your computer's address on the same Wi-Fi.",
                "在电脑上运行 ./scripts/dev.sh，终端会打印口令。地址留空就是 http://127.0.0.1:8200（模拟器用）；真机填电脑在同一 Wi-Fi 下的地址。"
            ))
        }
    }

    private func keyName(_ provider: LiveVoiceProvider) -> String {
        switch provider {
        case .openai: "OPENAI_API_KEY"
        case .gemini: "GEMINI_API_KEY"
        case .deepseek, .device: "DEEPSEEK_API_KEY"
        }
    }

    private var thinking: some View {
        Section {
            Picker(cityWalkText("Thinking", "思考"), selection: $draftThinking) {
                Text(cityWalkText("Model default", "模型默认")).tag("default")
                Text(cityWalkText("Off", "关")).tag("none")
                Text(cityWalkText("Low", "低")).tag("low")
                Text(cityWalkText("High", "高")).tag("high")
            }
            .accessibilityIdentifier("aegis-live-thinking")
        } footer: {
            Text(cityWalkText("How much the model thinks before writing a screen. Off is fastest.", "做界面前模型思考多少。关掉最快。"))
        }
    }

    private var sceneScripts: some View {
        Section {
            Toggle(cityWalkText("Draw 3D with three.js", "用 three.js 画三维"), isOn: $draftSceneScripts)
                .accessibilityIdentifier("aegis-live-scene-scripts")
        } footer: {
            Text(cityWalkText("The model writes the code of the 3D scene itself. It runs in a sandbox without network access.", "三维场景的代码由模型自己写，在没有网络的沙箱里运行。"))
        }
    }

    private var knowledge: some View {
        Section {
            Toggle(cityWalkText("Local knowledge", "本地知识库"), isOn: Binding(get: { state.sources.local }, set: onSwitchLocal))
                .disabled(state.renewing)
            NavigationLink(cityWalkText("Edit the knowledge document", "编辑知识库文档")) {
                KnowledgeEditor(
                    state: state,
                    onUpdateKnowledge: onUpdateKnowledge,
                    onSaveKnowledge: onSaveKnowledge
                )
            }
            .disabled(state.session.isEmpty)
            Toggle(cityWalkText("Web search", "联网搜索"), isOn: Binding(get: { state.sources.web }, set: onSwitchWeb))
                .disabled(state.renewing)
        } header: {
            Text(cityWalkText("Knowledge", "知识"))
        } footer: {
            Text(cityWalkText("What the assistant may look up. These apply at once.", "助手回答时可以查的内容。这两项立即生效。"))
        }
    }

    // ---- Load and save ------------------------------------------------------------------------

    private func load() {
        let defaults = UserDefaults.standard
        draftLocal = state.local
        draftURL = defaults.string(forKey: "localAnswer.baseURL") ?? "https://api.openai.com/v1"
        draftModel = defaults.string(forKey: "localAnswer.model") ?? ""
        draftKey = ChatSettings.readSecret(.modelKey, origin: draftURL)
        // The voice chosen last, also one the current place cannot run.
        let chosen = defaults.string(forKey: AegisLiveController.providerKey).flatMap(LiveVoiceProvider.init(rawValue:))
        draftVoice = chosen.flatMap { AegisLiveController.voiceOrder.contains($0) ? $0 : nil } ?? state.provider
        draftOrigin = state.origin
        draftToken = ""
        draftThinking = state.thinking ?? "default"
        draftSceneScripts = state.sceneScripts
    }

    private func save() {
        onSwitchSceneScripts(draftSceneScripts)
        if draftLocal {
            let url = draftURL.trimmingCharacters(in: .whitespacesAndNewlines)
            ChatSettings.writeSecret(.modelKey, origin: url, value: ChatSettings.cleanPastedKey(draftKey))
            UserDefaults.standard.set(url, forKey: "localAnswer.baseURL")
            UserDefaults.standard.set(draftModel.trimmingCharacters(in: .whitespacesAndNewlines), forKey: "localAnswer.model")
            onUseLocal()
            onSelectProvider(draftVoice)
        } else {
            let token = draftToken.trimmingCharacters(in: .whitespacesAndNewlines)
            // An unchanged connection keeps the conversation under way.
            if state.local || origin != state.origin || !token.isEmpty || state.session.isEmpty {
                onConnect(origin, token)
            }
            onSelectProvider(draftVoice)
            let level = draftThinking == "default" ? nil : draftThinking
            if level != state.thinking { onSelectThinking(level) }
        }
        dismiss()
    }
}

/// The local knowledge document, on its own page: long text, saved to the service.
private struct KnowledgeEditor: View {
    let state: AegisLiveUiState
    let onUpdateKnowledge: (String) -> Void
    let onSaveKnowledge: () -> Void

    var body: some View {
        Form {
            Section {
                TextEditor(text: Binding(get: { state.knowledge }, set: onUpdateKnowledge))
                    .font(.system(.footnote, design: .monospaced))
                    .frame(minHeight: 280)
                    .disabled(state.renewing)
            } footer: {
                if !state.knowledgeNote.isEmpty { Text(state.knowledgeNote) }
            }
        }
        .navigationTitle(cityWalkText("Knowledge document", "知识库文档"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(cityWalkText("Save", "保存"), action: onSaveKnowledge)
                    .disabled(state.session.isEmpty || state.renewing)
            }
        }
    }
}
