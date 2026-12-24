import LittlePressSwiftUI
import SwiftUI

/// The app's one settings sheet, opened from the bottom of the side menu. The model, where things
/// are generated and the voice wait for Save, since they end the conversation they replace; the look
/// and the developer switches apply at once and stay whichever way the sheet is closed.
@available(iOS 18.0, *)
struct DemoSettingsSheet: View {
    @ObservedObject var store: ChatSettingsStore
    @ObservedObject var aegis: AegisLiveScreenModel
    @Environment(\.dismiss) private var dismiss

    @State private var endpoint = AddressAndSecret(ChatSettings.modelURL) { ChatSettings.readSecret(.modelKey, origin: $0) }
    @State private var model = ChatSettings.modelName
    @State private var compiler = ChatSettings.compiler
    @State private var server = AddressAndSecret(ChatSettings.serverURL) { ChatSettings.readSecret(.serverToken, origin: $0) }
    @State private var onPhone: Bool
    @State private var playground: AddressAndSecret
    @State private var thinking: String?
    @State private var sceneScripts: Bool
    @State private var voice: LiveVoiceProvider

    @AppStorage(DemoLook.modeKey) private var mode = DemoLook.Mode.system
    @AppStorage(DemoLook.themeKey) private var theme = ""
    @AppStorage(DemoLook.textScaleKey) private var textScale = 1.0
    @AppStorage(DemoLook.detailsKey) private var showDetails = false

    init(store: ChatSettingsStore, aegis: AegisLiveScreenModel) {
        self.store = store
        self.aegis = aegis
        let live = aegis.controller.ui
        _onPhone = State(initialValue: live.local)
        _playground = State(initialValue: AddressAndSecret(live.origin == LiveClient.localDevOrigin ? "" : live.origin) { LiveTokenStore.read(origin: Self.service(at: $0)) })
        _thinking = State(initialValue: live.thinking)
        _sceneScripts = State(initialValue: live.sceneScripts)
        // The voice chosen last, also one the current place cannot run.
        let chosen = UserDefaults.standard.string(forKey: AegisLiveController.providerKey).flatMap(LiveVoiceProvider.init(rawValue:))
        _voice = State(initialValue: chosen.flatMap { AegisLiveController.voiceOrder.contains($0) ? $0 : nil } ?? live.provider)
    }

    /// The address typed, or this computer's development service (as the Simulator reaches it) when left blank.
    private static func service(at typed: String) -> String {
        let address = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        return address.isEmpty ? LiveClient.localDevOrigin : address
    }

    private var controller: AegisLiveController { aegis.controller }
    private var live: AegisLiveUiState { controller.ui }
    private var modelReady: Bool { ChatEndpoint(baseURL: endpoint.address, model: model, apiKey: endpoint.secret) != nil }
    private var modelTouched: Bool {
        let saved = ChatSettings.modelURL
        return endpoint.address != saved || model != ChatSettings.modelName || endpoint.secret != ChatSettings.readSecret(.modelKey, origin: saved)
    }
    private var voiceFits: Bool { !onPhone || AegisLiveController.runsOnPhone(voice) }

    /// Someone here for the text size or a service alone need not fill in a model first.
    private var valid: Bool {
        let token = playground.secret.trimmingCharacters(in: .whitespacesAndNewlines)
        return (modelReady || !modelTouched) && voiceFits
            && (compiler == .device || ChatSettings.httpURL(server.address) != nil)
            && (onPhone || (ChatSettings.httpURL(Self.service(at: playground.address)) != nil && (token.isEmpty || LiveClient.usableToken(token) != nil)))
    }

    var body: some View {
        NavigationStack {
            Form {
                modelSection
                generation
                appearance
                developer
            }
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .navigationTitle(cityWalkText("Settings", "设置"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(cityWalkText("Cancel", "取消")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(cityWalkText("Save", "保存"), action: save).disabled(!valid).accessibilityIdentifier("settings-save")
                }
            }
        }
        .onAppear(perform: aegis.startIfNeeded)
    }

    private var modelSection: some View {
        Section {
            ChatModelFields(endpoint: endpoint, model: $model)
        } header: {
            Text(cityWalkText("Model", "模型"))
        } footer: {
            Text(cityWalkText("Any OpenAI-compatible endpoint. The key stays in this phone's Keychain and goes only to that address.",
                              "兼容 OpenAI 接口的都能用。key 只存在这台手机的钥匙串里，只发给这个地址。"))
        }
    }

    // ---- Generation and voice ----------------------------------------------------------------

    @ViewBuilder private var generation: some View {
        Section {
            choice(cityWalkText("Chat answers are compiled", "对话的回答在哪里编译"), selection: $compiler, id: "chat-compiler") {
                Text(cityWalkText("On this phone", "这台手机")).tag(ChatSettings.Compiler.device)
                Text(cityWalkText("LittlePress service", "LittlePress 服务")).tag(ChatSettings.Compiler.server)
            }
            if compiler == .server {
                TextField(ChatSettings.defaultServerURL, text: server.addressField)
                    .textContentType(.URL).keyboardType(.URL)
                    .accessibilityLabel(cityWalkText("Address", "地址"))
                    .accessibilityIdentifier("chat-server-url")
                SecureField("API token", text: server.secretField).accessibilityIdentifier("chat-server-token")
            }
        } header: {
            Text(cityWalkText("Generation and voice", "生成和语音"))
        } footer: {
            if compiler == .server {
                Text(cityWalkText("On your computer: uv run --directory server/api python -m littlepress_api.server. Its token is in ~/.littlepress/token.",
                                  "在电脑上运行 uv run --directory server/api python -m littlepress_api.server，token 在 ~/.littlepress/token。"))
            }
        }
        Section {
            choice(cityWalkText("Aegis builds programs", "Aegis 在哪里做程序"), selection: $onPhone, id: "aegis-runs") {
                Text(cityWalkText("On this phone", "这台手机")).tag(true)
                Text("Playground").tag(false)
            }
            .disabled(live.voiceLive)
            if !onPhone { playgroundFields }
            Toggle(cityWalkText("Draw 3D with three.js", "用 three.js 画三维"), isOn: $sceneScripts)
                .tint(Shell.on)
                .accessibilityIdentifier("aegis-scene-scripts")
        } footer: {
            Text(cityWalkText("With three.js the model writes the scene's code itself. It runs in a sandbox without network access.",
                              "用 three.js 时，三维场景的代码由模型自己写，在没有网络的沙箱里运行。"))
        }
        Section {
            Picker(cityWalkText("Voice", "语音"), selection: $voice) {
                ForEach(AegisLiveController.voiceOrder) { Text(Self.name($0)).tag($0) }
            }
            .disabled(live.voiceLive)
            .accessibilityIdentifier("aegis-voice")
        } footer: {
            if voiceFits {
                Text(voiceNote)
            } else {
                Text(cityWalkText("\(Self.name(voice)) needs the Playground service. On this phone, choose iPhone speech or DeepSeek.",
                                  "\(Self.name(voice)) 需要 Playground 服务。在手机上请选 iPhone 语音或 DeepSeek。"))
                    .foregroundStyle(Shell.problem)
            }
        }
    }

    @ViewBuilder private var playgroundFields: some View {
        TextField(LiveClient.localDevOrigin, text: playground.addressField)
            .textContentType(.URL).keyboardType(.URL)
            .accessibilityLabel(cityWalkText("Address", "地址"))
            .accessibilityIdentifier("aegis-service-origin")
        SecureField(cityWalkText("Token", "口令"), text: playground.secretField).accessibilityIdentifier("aegis-service-token")
        if let problem = live.originError ?? live.tokenError
            ?? (live.tokenRejected ? cityWalkText("The service did not accept this token.", "服务没有接受这个口令。") : nil) {
            Text(problem).font(.footnote).foregroundStyle(Shell.problem)
        }
        Picker(cityWalkText("Thinking", "思考"), selection: $thinking) {
            Text(cityWalkText("Model default", "模型默认")).tag(String?.none)
            Text(cityWalkText("Off", "关")).tag(String?.some("none"))
            Text(cityWalkText("Low", "低")).tag(String?.some("low"))
            Text(cityWalkText("High", "高")).tag(String?.some("high"))
        }
        .accessibilityIdentifier("aegis-thinking")
        // These belong to the conversation the service is holding, and change at once.
        if !live.local {
            if !live.profiles.isEmpty {
                Picker(cityWalkText("Scenario", "场景"), selection: Binding(get: { live.profileId }, set: { $0.map(controller.chooseProfile) })) {
                    ForEach(live.profiles) { Text($0.name).tag(String?.some($0.id)) }
                }
                .disabled(live.voiceLive)
            }
            Toggle(cityWalkText("Local knowledge", "本地知识库"), isOn: Binding(get: { live.sources.local }, set: { controller.switchSource(local: $0) }))
                .tint(Shell.on)
                .disabled(live.renewing)
            Toggle(cityWalkText("Web search", "联网搜索"), isOn: Binding(get: { live.sources.web }, set: { controller.switchSource(web: $0) }))
                .tint(Shell.on)
                .disabled(live.renewing)
            NavigationLink(cityWalkText("Local knowledge document", "本地知识库文档")) { KnowledgeEditor(aegis: aegis) }
                .disabled(live.session.isEmpty)
        }
    }

    private static func name(_ provider: LiveVoiceProvider) -> String {
        provider == .device ? cityWalkText("iPhone speech", "iPhone 语音") : provider.label
    }

    private var voiceNote: String {
        switch (voice, onPhone) {
        case (.device, true): return cityWalkText("The iPhone's own speech recognition and voice.", "用 iPhone 自带的语音识别和朗读。")
        case (.device, false):
            return cityWalkText("The iPhone hears and speaks; the service answers (it needs DEEPSEEK_API_KEY).",
                                "iPhone 自带识别和朗读，回答由服务给出（服务上要配 DEEPSEEK_API_KEY）。")
        case (.deepseek, true): return cityWalkText("Uses the key saved for DeepSeek under Model.", "用模型里为 DeepSeek 保存的 key。")
        case (.openai, _): return cityWalkText("Its key is set on the service: OPENAI_API_KEY.", "key 配在服务上：OPENAI_API_KEY。")
        case (.gemini, _): return cityWalkText("Its key is set on the service: GEMINI_API_KEY.", "key 配在服务上：GEMINI_API_KEY。")
        case (.deepseek, false): return cityWalkText("Its key is set on the service: DEEPSEEK_API_KEY.", "key 配在服务上：DEEPSEEK_API_KEY。")
        }
    }

    /// Two choices side by side under what they decide.
    private func choice<Value: Hashable, Options: View>(_ label: String, selection: Binding<Value>, id: String, @ViewBuilder options: () -> Options) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(label)
            Picker(label, selection: selection, content: options).pickerStyle(.segmented).labelsHidden().accessibilityIdentifier(id)
        }
        .padding(.vertical, 4)
    }

    // ---- Appearance and developer: applied at once -------------------------------------------

    private var appearance: some View {
        Section {
            Picker(cityWalkText("Light or dark", "深浅"), selection: $mode) {
                Text(cityWalkText("System", "跟随系统")).tag(DemoLook.Mode.system)
                Text(cityWalkText("Light", "浅色")).tag(DemoLook.Mode.light)
                Text(cityWalkText("Dark", "深色")).tag(DemoLook.Mode.dark)
            }
            .accessibilityIdentifier("look-mode")
            Picker(cityWalkText("Theme", "主题"), selection: $theme) {
                Text(cityWalkText("Default", "默认")).tag("")
                ForEach(ThemePresets.ids, id: \.self) { Text(Self.themeName($0)).tag($0) }
            }
            .accessibilityIdentifier("look-theme")
            Picker(cityWalkText("Text size", "字号"), selection: $textScale) {
                ForEach(DemoLook.textScales, id: \.self) { Text("\($0.formatted())×").tag($0) }
            }
            .accessibilityIdentifier("look-text-size")
        } header: {
            Text(cityWalkText("Appearance", "外观"))
        } footer: {
            Text(cityWalkText("The theme colours answers, programs and examples; the app itself stays black and white.", "主题管回答、小程序和案例的颜色，应用本身保持黑白。"))
        }
    }

    private static func themeName(_ id: String) -> String {
        switch id {
        case "neutral": cityWalkText("Neutral", "中性")
        case "editorial": cityWalkText("Editorial", "编辑风格")
        case "minimal": cityWalkText("Minimal", "极简")
        case "system": cityWalkText("System", "系统风格")
        case "m3": "Material 3"
        case "companion": cityWalkText("Companion", "陪伴")
        default: id
        }
    }

    private var developer: some View {
        Section {
            Toggle(cityWalkText("Show generation details", "显示生成详情"), isOn: $showDetails)
                .tint(Shell.on)
                .accessibilityIdentifier("show-details")
            NavigationLink(cityWalkText("Generate with Playground on a computer", "用电脑上的 Playground 生成")) { StudioReportScreen() }
                .accessibilityIdentifier("open-studio")
        } header: {
            Text(cityWalkText("Developer", "开发者"))
        } footer: {
            Text(cityWalkText("Details are the revision, length and state under each answer.", "生成详情是回答下面的版本、字数和状态。"))
        }
    }

    private func save() {
        if modelTouched {
            let url = endpoint.address.trimmingCharacters(in: .whitespacesAndNewlines)
            ChatSettings.writeSecret(.modelKey, origin: url, value: ChatSettings.cleanPastedKey(endpoint.secret))
            UserDefaults.standard.set(url, forKey: ChatSettings.modelURLKey)
            UserDefaults.standard.set(model.trimmingCharacters(in: .whitespacesAndNewlines), forKey: ChatSettings.modelNameKey)
        }
        UserDefaults.standard.set(compiler.rawValue, forKey: ChatSettings.compilerKey)
        if compiler == .server {
            let address = server.address.trimmingCharacters(in: .whitespacesAndNewlines)
            ChatSettings.writeSecret(.serverToken, origin: address, value: ChatSettings.cleanPastedKey(server.secret))
            UserDefaults.standard.set(address, forKey: ChatSettings.serverURLKey)
        }
        store.reload()
        if onPhone {
            // Already here without a model, there is no conversation to start yet.
            if modelReady || !live.local { controller.useLocal() }
        } else {
            let origin = Self.service(at: playground.address)
            let token = playground.secret.trimmingCharacters(in: .whitespacesAndNewlines)
            // An unchanged connection keeps the conversation under way.
            if live.local || origin != live.origin || token != live.token || live.tokenRejected || live.session.isEmpty {
                controller.applyConnection(origin: origin, token: token)
            }
            if thinking != live.thinking { controller.chooseThinking(thinking) }
        }
        controller.chooseSceneScripts(sceneScripts)
        controller.selectProvider(voice)
        dismiss()
    }
}

/// The local knowledge document, on its own page: long text, saved to the service.
@available(iOS 18.0, *)
private struct KnowledgeEditor: View {
    @ObservedObject var aegis: AegisLiveScreenModel

    var body: some View {
        let live = aegis.controller.ui
        Form {
            Section {
                TextEditor(text: Binding(get: { live.knowledge }, set: aegis.controller.updateKnowledge))
                    .font(.footnote.monospaced())
                    .frame(minHeight: 280)
                    .disabled(live.renewing)
            } footer: {
                if !live.knowledgeNote.isEmpty { Text(live.knowledgeNote) }
            }
        }
        .navigationTitle(cityWalkText("Knowledge document", "知识库文档"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(cityWalkText("Save", "保存"), action: aegis.controller.saveKnowledge).disabled(live.session.isEmpty || live.renewing)
            }
        }
    }
}
