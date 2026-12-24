import Foundation
import LittlePressAegis
import LittlePressAegisCheck
import LittlePressLocalAnswers
import LittlePressSwiftUI
import SwiftUI

/// The Chat section: a conversation with a model this app calls itself, each reply an LP-MDX answer
/// drawn as it is written.
///
/// Settings choose who compiles the answers:
/// - On this device (default): `LittlePressLocalAnswers`, with script blocks checked on the device
///   by `LittlePressAegisCheck`. No LittlePress server.
/// - LittlePress service: the app sends the text so far to `POST /v1/answers/compile` and draws
///   the artifact it returns, as the DSH plugin's LittlePress service component does.
///
/// Either way the app calls an OpenAI-compatible `/chat/completions` endpoint with the user's own
/// key, with the authoring guide of the compiler in use as the system prompt. Keys and tokens are
/// kept in the Keychain per address and sent only to that address.
@available(iOS 18.0, *)
struct ChatScreen: View {
    @ObservedObject var model: ChatModel
    @ObservedObject var settings: ChatSettingsStore
    /// False while another section is shown; the screen stays mounted but must not hold the mic.
    let isActive: Bool
    @EnvironmentObject private var navigator: DemoNavigator
    @StateObject private var dictation = SpeechDictation()
    /// What was typed before dictation started; the transcript is added after it.
    @State private var typedBeforeDictation = ""
    @AppStorage(DemoLook.detailsKey) private var showDetails = false
    @State private var draft = ""
    @FocusState private var inputFocused: Bool

    private static var suggestions: [String] {
        [
            cityWalkText("Equal payments or equal principal for a $300,000 mortgage?", "100 万房贷，等额本息还是等额本金？"),
            cityWalkText("Plan a relaxed day in Kyoto", "帮我安排一天轻松的京都行程"),
            cityWalkText("Make a solar system I can turn around", "做一个可以旋转的太阳系"),
        ]
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if model.turns.isEmpty {
                    EmptySection {
                        SectionHeading(text: cityWalkText("Ask, and see the answer drawn", "问一句，回答画成界面"))
                        if settings.configuration == nil {
                            FirstRunPrograms(count: 6)
                        } else {
                            SuggestionRows(suggestions: Self.suggestions, onChoose: send).padding(.top, 8)
                        }
                    }
                } else {
                    conversation
                }
                Group {
                    if settings.configuration == nil { ConnectModelBar { navigator.settingsOpen = true } } else { inputBar }
                }
                .composerPlace()
            }
            .background(Shell.page)
            .navigationTitle(DemoSection.chat.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { SideMenuButton() }
                ToolbarItem(placement: .topBarTrailing) {
                    if !model.turns.isEmpty {
                        Button { model.reset() } label: { Image(systemName: "square.and.pencil") }
                            .accessibilityLabel(cityWalkText("New chat", "新对话"))
                            .accessibilityIdentifier("chat-new")
                    }
                }
            }
        }
        // Load the on-device checker while the user types, so the first program does not wait.
        .task(id: settings.compilesHere) {
            if settings.compilesHere { await ChatModel.checker.prepare() }
        }
        .onChange(of: isActive) { _, active in
            if !active { dictation.stop() }
        }
        .onChange(of: navigator.menuOpen || navigator.settingsOpen) { _, covered in
            guard covered else { return }
            dictation.stop()
            inputFocused = false
        }
    }

    /// How much of the conversation is seen at once.
    @State private var screenHeight: CGFloat = 0

    private var conversation: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    ForEach(model.turns) { turn in
                        // The last turn is as tall as the screen, so its question can go to the top
                        // before there is an answer, which then grows below it in view.
                        ChatTurnView(turn: turn, showDetails: showDetails)
                            .frame(minHeight: turn.id == model.turns.last?.id ? max(0, screenHeight - 12) : nil, alignment: .top)
                            .id(turn.id)
                    }
                }
                .padding(.top, 12)
                .frame(maxWidth: Shell.readingWidth)
                .frame(maxWidth: .infinity)
            }
            .onGeometryChange(for: CGFloat.self, of: \.size.height) { screenHeight = $0 }
            .scrollDismissesKeyboard(.interactively)
            .accessibilityIdentifier("chat-conversation")
            .onChange(of: model.turns.count) { _, _ in
                guard let last = model.turns.last else { return }
                withAnimation { proxy.scrollTo(last.id, anchor: .top) }
            }
        }
    }

    private var inputBar: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let problem = dictation.problem {
                ProblemCard(message: problem).accessibilityIdentifier("chat-dictation-problem")
            }
            Composer(
                text: $draft,
                placeholder: dictation.listening ? cityWalkText("Listening…", "正在听…")
                    : model.turns.isEmpty ? cityWalkText("Ask anything", "问点什么") : cityWalkText("Ask a follow-up", "接着问"),
                label: cityWalkText("Your question", "你的问题"),
                fieldID: "chat-input",
                onSend: { send(draft) }
            ) {
                ComposerButton(icon: dictation.listening ? "mic.fill" : "mic",
                               label: dictation.listening ? cityWalkText("Stop dictation", "停止语音输入") : cityWalkText("Dictate", "语音输入"),
                               plain: !dictation.listening, action: toggleDictation)
                    .symbolEffect(.pulse, isActive: dictation.listening)
                    .disabled(model.running)
                    .accessibilityIdentifier("chat-dictate")
                if model.running {
                    ComposerButton(icon: "stop.fill", label: cityWalkText("Stop", "停止")) { model.stop() }
                        .accessibilityIdentifier("chat-stop")
                } else {
                    ComposerButton(icon: "arrow.up", label: cityWalkText("Send", "发送")) { send(draft) }
                        .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        .accessibilityIdentifier("chat-send")
                }
            }
            .focused($inputFocused)
        }
    }

    /// Starts dictation, adding what is heard after what was typed; a second tap stops it.
    private func toggleDictation() {
        if dictation.listening {
            dictation.stop()
            return
        }
        inputFocused = false
        let typed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        typedBeforeDictation = typed
        Task {
            await dictation.start { heard in
                draft = typedBeforeDictation.isEmpty ? heard : "\(typedBeforeDictation) \(heard)"
            }
        }
    }

    private func send(_ text: String) {
        let question = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let configuration = settings.configuration, !question.isEmpty, !model.running else { return }
        dictation.cancel()
        draft = ""
        inputFocused = false
        model.send(question, configuration: configuration)
    }
}

/// Pictures of packaged programs under the heading, for someone who has not connected a model yet.
@available(iOS 18.0, *)
struct FirstRunPrograms: View {
    /// How many to show; nil for all of them.
    let count: Int?
    @EnvironmentObject private var navigator: DemoNavigator

    var body: some View {
        if case .success(let examples) = Examples.packaged {
            HStack {
                Text(cityWalkText("Look at the examples first", "先看看案例")).font(.subheadline.weight(.medium))
                Spacer()
                Button(action: navigator.openAllExamples) {
                    Text(cityWalkText("All", "全部")).font(.subheadline).foregroundStyle(Shell.quiet).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("all-examples")
            }
            .padding(.top, 4)
            let programs = examples.index.programs
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 150, maximum: 240), spacing: 12, alignment: .top)], alignment: .leading, spacing: 12) {
                ForEach(programs.prefix(count ?? programs.count)) { program in
                    PictureTile(id: program.id, title: program.title.text) { navigator.openProgram(program.id) }
                }
            }
        }
    }
}

// MARK: - One turn

/// One question and its answer: the user's message, then the answer as it streams in. Once the
/// answer is done, its checked programs run in their Aegis blocks.
@available(iOS 18.0, *)
private struct ChatTurnView: View {
    @ObservedObject var turn: ChatTurn
    let showDetails: Bool
    @Environment(\.programAppearance) private var programAppearance
    @StateObject private var programs = AegisViewStore()
    private let installed = InstalledAnswerRuntime()

    private var aegisBuilder: StaticAegisBlockBuilder? {
        guard turn.done, !turn.scripts.isEmpty else { return nil }
        let scripts = turn.scripts
        return createAnswerAegisBuilder(store: programs, readSource: { key, request in
            guard let encoded = scripts[key], !request.isCancelled,
                  encoded.utf8.count <= ((request.maxBytes + 2) / 3) * 4,
                  let bytes = Data(base64Encoded: encoded), bytes.count <= request.maxBytes else {
                throw CocoaError(.fileReadNoSuchFile)
            }
            return bytes
        }, installedRuntime: { installed?.reader(for: $0) }, appearance: { [programAppearance] (_: StaticRenderContext) in programAppearance })
    }

    var body: some View {
        // The SDK gives an answer a margin of 16 pt; the rest of the turn lines up with it.
        VStack(alignment: .leading, spacing: 4) {
            UserBubble(text: turn.question)
                .accessibilityIdentifier("chat-question")
                .padding(.horizontal, 16)
            if turn.revision == nil && !turn.failed && !turn.stopped {
                ProgressView().padding(.horizontal, 16).padding(.vertical, 12)
            }
            LittlePressWidgetSurface(stream: turn.stream, aegisBlockBuilder: aegisBuilder)
                .frame(maxWidth: .infinity, alignment: .topLeading)
                .onDisappear { programs.clear() }
            // What went wrong always shows; the revision and length only for whoever asked for them.
            if !turn.status.isEmpty && (showDetails || turn.failed || turn.stopped) {
                Text(turn.status)
                    .font(.footnote.monospacedDigit())
                    .foregroundStyle(turn.failed ? Shell.problem : Shell.quiet)
                    .padding(.horizontal, 16)
                    .accessibilityIdentifier("chat-status")
            }
        }
    }
}

// MARK: - Model

/// What one question needs: where the model is, and who compiles its answer.
struct ChatConfiguration {
    enum Compiler {
        case device
        case server(URL, token: String)
    }

    let endpoint: ChatEndpoint
    let compiler: Compiler
}

@MainActor final class ChatTurn: ObservableObject, Identifiable {
    let id = UUID()
    let question: String
    let stream = LittlePressSurfaceStream()
    /// The model's text so far, sent back as this turn's reply in the next request.
    @Published fileprivate(set) var answer = ""
    @Published fileprivate(set) var revision: Int64?
    @Published fileprivate(set) var status = ""
    @Published fileprivate(set) var failed = false
    @Published fileprivate(set) var stopped = false
    @Published fileprivate(set) var done = false
    /// The finished answer's checked programs by asset key (base64), for its Aegis blocks.
    @Published fileprivate(set) var scripts: [String: String] = [:]

    init(question: String) { self.question = question }
}

/// The conversation: earlier turns are sent back to the model as context.
@MainActor final class ChatModel: ObservableObject {
    static let interval: Duration = .milliseconds(150)
    /// One on-device checker for the app: it keeps a web view with the checker loaded.
    static let checker = WebAegisScriptChecker()

    @Published private(set) var turns: [ChatTurn] = []
    @Published private(set) var running = false
    private var task: Task<Void, Never>?
    /// Identifies the current run; a stopped run that returns late must not touch newer state.
    private var generation = 0

    func send(_ question: String, configuration: ChatConfiguration) {
        let history = turns.filter { $0.done && !$0.answer.isEmpty }
        let turn = ChatTurn(question: question)
        turns.append(turn)
        running = true
        generation &+= 1
        let mine = generation
        task = Task { [weak self] in
            await self?.run(turn, history: history, configuration: configuration, generation: mine)
            guard let self, self.generation == mine else { return }
            self.running = false
        }
    }

    func stop() {
        generation &+= 1
        task?.cancel()
        task = nil
        running = false
    }

    func reset() {
        stop()
        turns = []
    }

    private func run(_ turn: ChatTurn, history: [ChatTurn], configuration: ChatConfiguration, generation: Int) async {
        let compiler: TurnCompiler
        switch configuration.compiler {
        case .device: compiler = DeviceTurnCompiler(checker: Self.checker)
        case .server(let url, let token): compiler = ServerTurnCompiler(server: url, token: token)
        }
        do {
            let system = try await compiler.systemPrompt()
            var messages: [[String: String]] = [["role": "system", "content": system]]
            for earlier in history {
                messages.append(["role": "user", "content": earlier.question])
                messages.append(["role": "assistant", "content": earlier.answer])
            }
            messages.append(["role": "user", "content": turn.question])
            turn.status = cityWalkText("Waiting for the model…", "等模型回复…")

            var text = ""
            var shown = ContinuousClock.now - Self.interval
            for try await delta in ChatCompletionsClient.stream(configuration.endpoint, messages: messages) {
                text += delta
                turn.answer = text
                if ContinuousClock.now - shown >= Self.interval {
                    shown = .now
                    apply(try await compiler.artifact(for: text, done: false), to: turn, characters: text.count, done: false)
                }
            }
            try Task.checkCancellation()
            if compiler.checksPrograms, !LocalAnswerCompiler.scriptPrograms(in: text, finalFrame: true).isEmpty {
                turn.status = cityWalkText("Checking programs…", "正在检查程序…")
            }
            let final = try await compiler.artifact(for: text, done: true)
            try Task.checkCancellation()
            guard self.generation == generation else { throw CancellationError() }
            apply(final, to: turn, characters: text.count, done: true)
        } catch is CancellationError {
            turn.stopped = true
            turn.status = cityWalkText("Stopped", "已停止")
        } catch {
            turn.failed = true
            turn.status = (error as? LocalizedError)?.errorDescription ?? String(describing: error)
        }
    }

    private func apply(_ artifact: String, to turn: ChatTurn, characters: Int, done: Bool) {
        var programs: [String: String] = [:]
        if done, let object = (try? JSONSerialization.jsonObject(with: Data(artifact.utf8))) as? [String: Any],
           let list = object["scripts"] as? [[String: Any]] {
            for program in list {
                if let key = program["asset_key"] as? String, let data = program["content_base64"] as? String {
                    programs[key] = data
                }
            }
        }
        switch turn.stream.snapshot(artifact) {
        case .applied(let revision):
            turn.revision = revision
            if done {
                turn.scripts = programs
                turn.done = true
            }
            var parts = [
                cityWalkText("Revision \(revision)", "第 \(revision) 版"),
                cityWalkText("\(characters) characters", "\(characters) 字"),
            ]
            if !programs.isEmpty { parts.append(cityWalkText("\(programs.count) program(s)", "\(programs.count) 个程序")) }
            if done { parts.append(cityWalkText("done", "已完成")) }
            turn.status = parts.joined(separator: " · ")
        case .ignored:
            break
        case .needsSnapshot(let reason):
            turn.failed = true
            turn.status = cityWalkText("Refused: \(reason.rawValue)", "被拒：\(reason.rawValue)")
        }
    }
}

// MARK: - Compilers

/// Who turns one answer's text into `SurfaceArtifact` JSON, revision by revision.
@MainActor private protocol TurnCompiler {
    /// Whether programs are checked while compiling (and the final compile waits for them).
    var checksPrograms: Bool { get }
    func systemPrompt() async throws -> String
    func artifact(for text: String, done: Bool) async throws -> String
}

/// `answerSystemPrompt` of the TypeScript SDK with no actions, data, sources or entities, and
/// ``hostInstructions`` as the Host's instructions.
private func answerSystemPrompt(_ guide: String) -> String {
    var end = guide.endIndex
    while end > guide.startIndex, guide[guide.index(before: end)].isWhitespace { end = guide.index(before: end) }
    return "\(guide[..<end])\n\n## From the Host\n\n\(hostInstructions)\n\nActions: none.\n\nData: none.\n"
}

/// The LP-MDX guide lists no 3D components, so a model asked for 3D draws it by hand on a
/// `Canvas` and gets a blank area. The program runtime has them (`aegis-quickjs-ui` 2.2.0, see
/// `generation/aegis-check/src/aegis-ui/authoring-guide.md`); this Host names them.
private let hostInstructions = """
Programs in a script block can also use 3D components. For anything 3D, put a `<Scene3D>` in the program and describe the scene with them; do not draw 3D yourself on a `Canvas` and do not import three.js.
- `Scene3D`: `height`, `background`, `camera` (`{ position, target, fov }`), `orbit` (default true), `autoRotate` (radians per second).
- `Group3D`: `position`, `rotation`, `scale`; its children move with it.
- Shapes: `Box` (`size`), `Sphere` (`radius`), `Cylinder` and `Cone` (`radius`, `height`), `Torus` (`radius`, `tube`), `Plane` (`size`), or `Mesh` with `geometry` (`box`, `sphere`, `cylinder`, `cone`, `torus`, `plane`, `tetrahedron`, `octahedron`, `icosahedron`). Shape props: `position`, `rotation`, `scale`, `color`, `opacity`, `wireframe`, `metalness`, `roughness`, `emissive`, `onClick`.
- `AmbientLight`, `DirectionalLight`, `PointLight`: `color`, `intensity`, `position`. `Line3D` (`points`, `color`), `Label3D` (`position`, `text`, `color`), `Grid3D`, `Axes3D`.
Vectors are `[x, y, z]` with y up; rotations are in radians. Animate with `useFrame(delta => …)` updating state. At most 500 objects in a scene.
Example: `<Scene3D height={300} camera={{ position: [4, 3, 6], target: [0, 0, 0], fov: 50 }}><AmbientLight intensity={0.5} /><DirectionalLight position={[5, 8, 5]} /><Box size={[1, 1, 1]} color="#4c8df6" rotation={[0, angle, 0]} /></Scene3D>`
"""

/// Compiles on the device; script blocks are checked by the Aegis checker in a web view.
@MainActor private final class DeviceTurnCompiler: TurnCompiler {
    private let session: LocalAnswerSession
    let checksPrograms = true

    init(checker: LocalScriptChecker) { session = LocalAnswerSession(checker: checker) }

    func systemPrompt() async throws -> String { answerSystemPrompt(LocalAnswerCompiler.authoringGuide) }

    func artifact(for text: String, done: Bool) async throws -> String {
        done ? try await session.finalArtifact(for: text) : try session.artifact(for: text, done: false)
    }
}

/// Compiles on a LittlePress service: `GET /v1/answers/authoring-guide` and
/// `POST /v1/answers/compile` with the whole text so far, as `CloudAnswerCompiler` does.
@MainActor private final class ServerTurnCompiler: TurnCompiler {
    private let server: URL
    private let token: String
    private let surfaceId = "answer.ios.\(UUID().uuidString.lowercased())"
    private var revision = 0
    let checksPrograms = false

    init(server: URL, token: String) {
        self.server = server
        self.token = token
    }

    func systemPrompt() async throws -> String {
        let data = try await send(URLRequest(url: server.appendingPathComponent("v1/answers/authoring-guide")))
        guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let guide = object["guide"] as? String, !guide.isEmpty else {
            throw ChatCompletionsError(status: 0, message: cityWalkText("The service sent no authoring guide.", "服务端没有返回写作指南。"))
        }
        return answerSystemPrompt(guide)
    }

    func artifact(for text: String, done: Bool) async throws -> String {
        revision += 1
        var request = URLRequest(url: server.appendingPathComponent("v1/answers/compile"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: [
            "contract_version": "1.0",
            "request_id": "\(surfaceId).r\(revision)",
            "surface_id": surfaceId,
            "revision": revision,
            "answer": text,
            "format": "lp-mdx",
            "done": done,
            "locale": Locale.current.identifier(.bcp47),
        ] as [String: Any])
        return String(decoding: try await send(request), as: UTF8.self)
    }

    private func send(_ request: URLRequest) async throws -> Data {
        var request = request
        request.timeoutInterval = 60
        if !token.isEmpty { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            var message = String(String(decoding: data, as: UTF8.self).prefix(300))
            if let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let error = object["error"] as? [String: Any], let text = error["message"] as? String {
                message = text
            }
            throw ChatCompletionsError(status: status, message: "LittlePress: \(message)")
        }
        return data
    }
}

// MARK: - Settings

enum ChatSettings {
    enum Compiler: String { case device, server }
    enum Secret: String {
        case modelKey = "ai.littlepress.demo.local-answer.api-key"
        case serverToken = "ai.littlepress.demo.chat.server-token"
    }

    static let compilerKey = "chat.compiler"
    static let serverURLKey = "chat.serverURL"
    /// The LittlePress API as `python -m littlepress_api.server` serves it on the Mac running the
    /// Simulator (server/README.md).
    static let defaultServerURL = "http://127.0.0.1:8080"
    static let modelURLKey = "localAnswer.baseURL"
    static let modelNameKey = "localAnswer.model"
    static let defaultModelURL = "https://api.openai.com/v1"

    static var compiler: Compiler { UserDefaults.standard.string(forKey: compilerKey).flatMap(Compiler.init) ?? .device }
    static var serverURL: String { UserDefaults.standard.string(forKey: serverURLKey) ?? defaultServerURL }
    static var modelURL: String { UserDefaults.standard.string(forKey: modelURLKey) ?? defaultModelURL }
    static var modelName: String { UserDefaults.standard.string(forKey: modelNameKey) ?? "" }

    static func readSecret(_ secret: Secret, origin: String) -> String {
        LiveTokenStore.read(origin: origin, service: secret.rawValue)
    }

    static func writeSecret(_ secret: Secret, origin: String, value: String) {
        // The Keychain keeps no empty secret: a cleared field forgets the one it had.
        if value.isEmpty { LiveTokenStore.delete(origin: origin, service: secret.rawValue) }
        else { _ = LiveTokenStore.write(origin: origin, raw: value, service: secret.rawValue) }
    }

    static func httpURL(_ raw: String) -> URL? {
        guard let url = URL(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
              let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http", url.host != nil else {
            return nil
        }
        return url
    }

    /// A key as it was meant to be pasted (the web Playground's `cleanPastedKey`): without a
    /// copied `NAME=` or `export`, a `Bearer ` prefix, surrounding quotes or line breaks.
    static func cleanPastedKey(_ raw: String) -> String {
        var value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if let match = value.wholeMatch(of: #/(?s)(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*(.*)/#) {
            value = String(match.1).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if value.lowercased().hasPrefix("bearer ") { value = String(value.dropFirst(7)).trimmingCharacters(in: .whitespaces) }
        let quotes = CharacterSet(charactersIn: "\"'`")
        value = value.trimmingCharacters(in: quotes).trimmingCharacters(in: .whitespaces)
        return value.components(separatedBy: .whitespacesAndNewlines).joined()
    }
}

/// What Chat asks with, as last saved. The settings sheet saves it and calls `reload()`.
@available(iOS 18.0, *)
@MainActor final class ChatSettingsStore: ObservableObject {
    /// Everything one question needs, or nil while the model (or the service) is not set.
    @Published private(set) var configuration: ChatConfiguration?
    /// Whether a model is saved, which Aegis on this phone uses too.
    @Published private(set) var hasModel = false
    @Published private(set) var compilesHere = true

    init() { reload() }

    func reload() {
        let endpoint = ChatEndpoint.saved()
        hasModel = endpoint != nil
        compilesHere = ChatSettings.compiler == .device
        configuration = endpoint.flatMap { endpoint in
            guard !compilesHere else { return ChatConfiguration(endpoint: endpoint, compiler: .device) }
            let address = ChatSettings.serverURL
            return ChatSettings.httpURL(address).map {
                ChatConfiguration(endpoint: endpoint, compiler: .server($0, token: ChatSettings.readSecret(.serverToken, origin: address)))
            }
        }
    }
}

/// An address and the secret sent to it, as they are typed. A secret read from the Keychain belongs
/// to its address: another address gets what was `saved` for that one, so no service is sent the
/// secret of another. A secret typed here stays while the address is still being corrected.
@Observable final class AddressAndSecret {
    private(set) var address: String
    private(set) var secret: String
    private var typed = false
    private let saved: (_ address: String) -> String

    init(_ address: String, saved: @escaping (_ address: String) -> String) {
        self.address = address
        self.saved = saved
        secret = saved(address)
    }

    func enterAddress(_ next: String) {
        address = next
        if !typed { secret = saved(next) }
    }

    func enterSecret(_ next: String) {
        secret = next
        typed = !next.isEmpty
    }

    /// Switches to a known address and the secret kept for it.
    func choose(_ known: String) {
        address = known
        secret = saved(known)
        typed = false
    }

    var addressField: Binding<String> { Binding(get: { self.address }, set: enterAddress) }
    var secretField: Binding<String> { Binding(get: { self.secret }, set: enterSecret) }
}

/// The model's address, key and name, and a menu that fills in a common provider with the key kept for it.
@available(iOS 18.0, *)
struct ChatModelFields: View {
    let endpoint: AddressAndSecret
    @Binding var model: String

    private struct Provider: Hashable {
        let name: String
        let url: String
        let model: String?
    }

    private static let providers = [
        Provider(name: "OpenAI", url: "https://api.openai.com/v1", model: nil),
        Provider(name: "DeepSeek", url: "https://api.deepseek.com/v1", model: "deepseek-chat"),
        Provider(name: "OpenRouter", url: "https://openrouter.ai/api/v1", model: nil),
        Provider(name: "Ollama (Mac)", url: "http://localhost:11434/v1", model: nil),
    ]

    var body: some View {
        Menu {
            ForEach(Self.providers, id: \.self) { provider in
                Button(provider.name) { choose(provider) }
            }
        } label: {
            Label(cityWalkText("Fill in a common provider", "填入常用服务商"), systemImage: "list.bullet")
        }
        .accessibilityIdentifier("chat-provider")
        TextField(cityWalkText("Base URL, e.g. https://api.openai.com/v1", "Base URL，例如 https://api.openai.com/v1"), text: endpoint.addressField)
            .textContentType(.URL)
            .keyboardType(.URL)
            .accessibilityIdentifier("chat-base-url")
        SecureField("API key", text: endpoint.secretField)
            .textContentType(.password)
            .accessibilityIdentifier("chat-key")
        TextField(cityWalkText("Model", "模型"), text: $model)
            .accessibilityIdentifier("chat-model")
    }

    private func choose(_ provider: Provider) {
        endpoint.choose(provider.url)
        if let name = provider.model { model = name }
    }
}

// MARK: - Model endpoint

struct ChatEndpoint: Equatable {
    let baseURL: URL
    let model: String
    /// Empty for a local endpoint that takes no key; no `Authorization` header is sent then.
    let apiKey: String

    /// The endpoint as entered, or nil while the address is not an `http(s)` URL or no model is named.
    init?(baseURL: String, model: String, apiKey: String) {
        let name = model.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, let url = ChatSettings.httpURL(baseURL) else { return nil }
        self.baseURL = url
        self.model = name
        self.apiKey = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

@available(iOS 18.0, *)
extension ChatEndpoint {
    /// The model saved in the settings, which on-device Aegis uses too; nil until one is set up.
    static func saved() -> ChatEndpoint? {
        let baseURL = ChatSettings.modelURL
        return ChatEndpoint(baseURL: baseURL, model: ChatSettings.modelName, apiKey: ChatSettings.readSecret(.modelKey, origin: baseURL))
    }
}

/// A refusal from the model endpoint or the service, with what it said about it.
struct ChatCompletionsError: LocalizedError {
    let status: Int
    let message: String

    var errorDescription: String? { status == 0 ? message : "HTTP \(status): \(message)" }
}

/// The streaming text of an OpenAI-compatible `POST {baseURL}/chat/completions`.
enum ChatCompletionsClient {
    /// With `whole`, an answer that the model's length limit cut off ends in an error.
    static func stream(_ endpoint: ChatEndpoint, messages: [[String: String]], maxTokens: Int? = nil, whole: Bool = false) -> AsyncThrowingStream<String, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    let (bytes, response) = try await URLSession.shared.bytes(for: request(endpoint, messages: messages, maxTokens: maxTokens))
                    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                    guard (200..<300).contains(status) else {
                        throw ChatCompletionsError(status: status, message: try await errorMessage(bytes))
                    }
                    for try await line in bytes.lines {
                        guard line.hasPrefix("data:") else { continue }
                        let payload = line.dropFirst(5).trimmingCharacters(in: .whitespaces)
                        if payload == "[DONE]" { break }
                        if let delta = contentDelta(payload) { continuation.yield(delta) }
                        if whole, finishReason(payload) == "length" {
                            throw ChatCompletionsError(status: 0, message: "the answer was cut off at the model's length limit")
                        }
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    static func request(_ endpoint: ChatEndpoint, messages: [[String: String]], maxTokens: Int? = nil) throws -> URLRequest {
        var request = URLRequest(url: endpoint.baseURL.appendingPathComponent("chat/completions"))
        request.httpMethod = "POST"
        request.timeoutInterval = 120
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        if !endpoint.apiKey.isEmpty {
            request.setValue("Bearer \(endpoint.apiKey)", forHTTPHeaderField: "Authorization")
        }
        var body: [String: Any] = ["model": endpoint.model, "stream": true, "messages": messages]
        if let maxTokens { body[endpoint.baseURL.host == "api.openai.com" ? "max_completion_tokens" : "max_tokens"] = maxTokens }
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        return request
    }

    /// `choices[0].delta.content` of one stream event, or nil when it carries no text.
    static func contentDelta(_ payload: String) -> String? {
        guard let object = try? JSONSerialization.jsonObject(with: Data(payload.utf8)) as? [String: Any],
              let choices = object["choices"] as? [[String: Any]],
              let delta = choices.first?["delta"] as? [String: Any],
              let content = delta["content"] as? String, !content.isEmpty else {
            return nil
        }
        return content
    }

    /// `choices[0].finish_reason` of one stream event: `length` when the answer was cut off.
    static func finishReason(_ payload: String) -> String? {
        let object = try? JSONSerialization.jsonObject(with: Data(payload.utf8)) as? [String: Any]
        return (object?["choices"] as? [[String: Any]])?.first?["finish_reason"] as? String
    }

    /// The endpoint's `error.message`, or the first 300 characters of what it sent.
    private static func errorMessage(_ bytes: URLSession.AsyncBytes) async throws -> String {
        var data = Data()
        for try await byte in bytes {
            data.append(byte)
            if data.count >= 4096 { break }
        }
        if let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let error = object["error"] as? [String: Any], let message = error["message"] as? String {
            return message
        }
        return String(String(decoding: data, as: UTF8.self).prefix(300))
    }
}
