package ai.littlepress.demo

import ai.littlepress.answers.LocalAnswerCompiler
import ai.littlepress.answers.LocalAnswerSession
import ai.littlepress.answers.LocalScriptChecker
import ai.littlepress.answers.aegis.WebAegisScriptChecker
import ai.littlepress.demo.live.LiveError
import ai.littlepress.demo.live.LocalChat
import ai.littlepress.demo.live.await
import ai.littlepress.sdk.aegis.AegisAppearance
import ai.littlepress.sdk.aegis.AegisEnvironment
import ai.littlepress.sdk.aegis.AegisSourceReader
import ai.littlepress.sdk.aegis.createAnswerAegisRenderer
import ai.littlepress.sdk.compose.LocalLittlePressAppearance
import ai.littlepress.sdk.compose.a2ui.LittlePressSurfaceStream
import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import ai.littlepress.sdk.compose.appearance.aegisAppearanceJson
import ai.littlepress.sdk.runtime.SurfaceStreamResult
import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.composables.icons.lucide.Lucide
import com.composables.icons.lucide.Menu
import com.composables.icons.lucide.Send
import com.composables.icons.lucide.Settings
import com.composables.icons.lucide.Square
import com.composables.icons.lucide.SquarePen
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.util.Base64
import java.util.Locale
import java.util.UUID
import java.util.concurrent.CompletableFuture

// ---- The conversation ----------------------------------------------------------------------------

/** One question and its answer, drawn as it streams in. */
class ChatTurn(val question: String) {
    val id: String = UUID.randomUUID().toString()
    val stream = LittlePressSurfaceStream()
    /** The model's text so far, sent back as this turn's reply in the next request. */
    var answer by mutableStateOf("")
        internal set
    var revision by mutableStateOf<Long?>(null)
        internal set
    var status by mutableStateOf("")
        internal set
    var failed by mutableStateOf(false)
        internal set
    var done by mutableStateOf(false)
        internal set
    /** The finished answer's checked programs by asset key (base64), for its Aegis blocks. */
    @Volatile var scripts: Map<String, String> = emptyMap()
        internal set

    val scriptReader = AegisSourceReader { key, maximum, cancellation ->
        CompletableFuture.supplyAsync {
            check(!cancellation.isCancelled)
            val encoded = scripts[key] ?: error("source_unavailable")
            require(encoded.length <= ((maximum + 2) / 3) * 4)
            Base64.getDecoder().decode(encoded).also { require(it.size <= maximum) }
        }
    }
}

/** Where a question goes: the model, and who compiles its answer. */
class ChatConfiguration(val endpoint: ChatEndpoint, val compiler: Compiler) {
    sealed interface Compiler {
        data object Device : Compiler
        data class Server(val url: HttpUrl, val token: String) : Compiler
    }
}

/** The conversation: earlier turns go back to the model as context. Used on the main thread. */
class ChatConversation(private val scope: CoroutineScope, private val checker: () -> LocalScriptChecker) {
    val turns = mutableStateListOf<ChatTurn>()
    var running by mutableStateOf(false)
        private set
    private var job: Job? = null

    fun send(question: String, configuration: ChatConfiguration, chinese: Boolean) {
        val history = turns.filter { it.done && it.answer.isNotEmpty() }
        val turn = ChatTurn(question)
        turns += turn
        running = true
        job = scope.launch {
            try {
                run(turn, history, configuration, chinese)
            } finally {
                running = false
            }
        }
    }

    fun stop() {
        job?.cancel()
        job = null
        running = false
    }

    fun reset() {
        stop()
        turns.clear()
    }

    private suspend fun run(turn: ChatTurn, history: List<ChatTurn>, configuration: ChatConfiguration, chinese: Boolean) {
        fun t(en: String, zh: String) = if (chinese) zh else en
        val compiler: TurnCompiler = when (val chosen = configuration.compiler) {
            ChatConfiguration.Compiler.Device -> DeviceTurnCompiler(LocalAnswerSession(checker = checker(), scope = scope))
            is ChatConfiguration.Compiler.Server -> ServerTurnCompiler(chosen.url, chosen.token, chinese)
        }
        try {
            val messages = mutableListOf("system" to compiler.systemPrompt())
            history.forEach { messages += "user" to it.question; messages += "assistant" to it.answer }
            messages += "user" to turn.question
            turn.status = t("Waiting for the model…", "等模型回复…")
            var text = ""
            var shown = 0L
            streamChat(configuration.endpoint, messages).collect { delta ->
                text += delta
                turn.answer = text
                val now = System.currentTimeMillis()
                if (now - shown >= INTERVAL_MS) {
                    shown = now
                    apply(compiler.artifact(text, done = false), turn, text.length, done = false, chinese)
                }
            }
            if (compiler.checksPrograms && LocalAnswerCompiler.scriptPrograms(text, finalFrame = true).isNotEmpty()) {
                turn.status = t("Checking programs…", "正在检查程序…")
            }
            apply(compiler.artifact(text, done = true), turn, text.length, done = true, chinese)
        } catch (error: CancellationException) {
            turn.status = t("Stopped", "已停止")
            throw error
        } catch (error: Throwable) {
            turn.failed = true
            turn.status = error.message ?: error.javaClass.simpleName
        }
    }

    private fun apply(artifact: String, turn: ChatTurn, characters: Int, done: Boolean, chinese: Boolean) {
        fun t(en: String, zh: String) = if (chinese) zh else en
        val programs = if (done) scriptsOf(artifact) else emptyMap()
        when (val result = turn.stream.snapshot(artifact)) {
            is SurfaceStreamResult.Applied -> {
                turn.revision = result.revision
                if (done) {
                    turn.scripts = programs
                    turn.done = true
                }
                val parts = mutableListOf(t("Revision ${result.revision}", "第 ${result.revision} 版"), t("$characters characters", "$characters 字"))
                if (programs.isNotEmpty()) parts += t("${programs.size} program(s)", "${programs.size} 个程序")
                if (done) parts += t("done", "已完成")
                turn.status = parts.joinToString(" · ")
            }
            is SurfaceStreamResult.Ignored -> Unit
            is SurfaceStreamResult.NeedsSnapshot -> {
                turn.failed = true
                turn.status = t("Refused: ${result.reason.wire}", "被拒：${result.reason.wire}")
            }
        }
    }

    companion object {
        const val INTERVAL_MS = 150L

        /** The checked programs of a finished artifact (`scripts[].asset_key` → `content_base64`). */
        fun scriptsOf(artifact: String): Map<String, String> {
            val list = runCatching { Json.parseToJsonElement(artifact).jsonObject["scripts"] as? JsonArray }.getOrNull() ?: return emptyMap()
            return list.mapNotNull { item ->
                val program = item as? JsonObject ?: return@mapNotNull null
                val key = (program["asset_key"] as? JsonPrimitive)?.content ?: return@mapNotNull null
                val data = (program["content_base64"] as? JsonPrimitive)?.content ?: return@mapNotNull null
                key to data
            }.toMap()
        }
    }
}

// ---- Compilers -----------------------------------------------------------------------------------

/** Who turns one answer's text into `SurfaceArtifact` JSON, revision by revision. */
internal interface TurnCompiler {
    /** Whether programs are checked while compiling (and the final compile waits for them). */
    val checksPrograms: Boolean
    suspend fun systemPrompt(): String
    suspend fun artifact(text: String, done: Boolean): String
}

/** `answerSystemPrompt` of the TypeScript SDK with no actions, data, sources or entities, and [HOST_INSTRUCTIONS]. */
internal fun answerSystemPrompt(guide: String): String =
    "${guide.trimEnd()}\n\n## From the Host\n\n$HOST_INSTRUCTIONS\n\nActions: none.\n\nData: none.\n"

/**
 * The LP-MDX guide lists no 3D components, so a model asked for 3D draws it by hand on a `Canvas`
 * and gets a blank area. The program runtime has them (`aegis-quickjs-ui` 2.2.0, see
 * `generation/aegis-check/src/aegis-ui/authoring-guide.md`); this Host names them, as the iOS demo does.
 */
private val HOST_INSTRUCTIONS = """
Programs in a script block can also use 3D components. For anything 3D, put a `<Scene3D>` in the program and describe the scene with them; do not draw 3D yourself on a `Canvas` and do not import three.js.
- `Scene3D`: `height`, `background`, `camera` (`{ position, target, fov }`), `orbit` (default true), `autoRotate` (radians per second).
- `Group3D`: `position`, `rotation`, `scale`; its children move with it.
- Shapes: `Box` (`size`), `Sphere` (`radius`), `Cylinder` and `Cone` (`radius`, `height`), `Torus` (`radius`, `tube`), `Plane` (`size`), or `Mesh` with `geometry` (`box`, `sphere`, `cylinder`, `cone`, `torus`, `plane`, `tetrahedron`, `octahedron`, `icosahedron`). Shape props: `position`, `rotation`, `scale`, `color`, `opacity`, `wireframe`, `metalness`, `roughness`, `emissive`, `onClick`.
- `AmbientLight`, `DirectionalLight`, `PointLight`: `color`, `intensity`, `position`. `Line3D` (`points`, `color`), `Label3D` (`position`, `text`, `color`), `Grid3D`, `Axes3D`.
Vectors are `[x, y, z]` with y up; rotations are in radians. Animate with `useFrame(delta => …)` updating state. At most 500 objects in a scene.
Example: `<Scene3D height={300} camera={{ position: [4, 3, 6], target: [0, 0, 0], fov: 50 }}><AmbientLight intensity={0.5} /><DirectionalLight position={[5, 8, 5]} /><Box size={[1, 1, 1]} color="#4c8df6" rotation={[0, angle, 0]} /></Scene3D>`
""".trim()

/** Compiles on the phone with the Rust core; script blocks are checked by the Aegis checker in a WebView. */
internal class DeviceTurnCompiler(private val session: LocalAnswerSession) : TurnCompiler {
    override val checksPrograms = true
    override suspend fun systemPrompt() = answerSystemPrompt(LocalAnswerCompiler.authoringGuide)
    override suspend fun artifact(text: String, done: Boolean) =
        if (done) session.finalArtifact(text) else session.artifact(text, done = false)
}

/**
 * Compiles on a LittlePress service: `GET /v1/answers/authoring-guide` and
 * `POST /v1/answers/compile` with the whole text so far, as `CloudAnswerCompiler` does.
 */
internal class ServerTurnCompiler(private val server: HttpUrl, private val token: String, private val chinese: Boolean) : TurnCompiler {
    private val surfaceId = "answer.android.${UUID.randomUUID().toString().lowercase()}"
    private var revision = 0
    override val checksPrograms = false

    override suspend fun systemPrompt(): String {
        val reply = send(Request.Builder().url(server.newBuilder().addPathSegments("v1/answers/authoring-guide").build()))
        val guide = runCatching { (Json.parseToJsonElement(reply).jsonObject["guide"] as? JsonPrimitive)?.content }.getOrNull()
        if (guide.isNullOrEmpty()) throw LiveError(0, if (chinese) "服务端没有返回写作指南。" else "The service sent no authoring guide.")
        return answerSystemPrompt(guide)
    }

    override suspend fun artifact(text: String, done: Boolean): String {
        revision += 1
        val body = buildJsonObject {
            put("contract_version", "1.0")
            put("request_id", "$surfaceId.r$revision")
            put("surface_id", surfaceId)
            put("revision", revision)
            put("answer", text)
            put("format", "lp-mdx")
            put("done", done)
            put("locale", Locale.getDefault().toLanguageTag())
        }
        return send(
            Request.Builder().url(server.newBuilder().addPathSegments("v1/answers/compile").build())
                .post(body.toString().toRequestBody("application/json".toMediaType())),
        )
    }

    private suspend fun send(builder: Request.Builder): String = withContext(Dispatchers.IO) {
        if (token.isNotEmpty()) builder.header("Authorization", "Bearer $token")
        LocalChat.HTTP.newCall(builder.build()).await().use { response ->
            val data = response.body?.string().orEmpty()
            if (!response.isSuccessful) {
                val message = runCatching { ((Json.parseToJsonElement(data).jsonObject["error"] as? JsonObject)?.get("message") as? JsonPrimitive)?.content }
                    .getOrNull() ?: data.take(300)
                throw LiveError(response.code, "HTTP ${response.code}: LittlePress: $message")
            }
            data
        }
    }
}

/** One on-device checker for the app: it keeps a WebView with the checker loaded. */
private object ChatChecker {
    private var checker: WebAegisScriptChecker? = null
    fun get(context: Context): WebAegisScriptChecker = checker ?: WebAegisScriptChecker(context.applicationContext).also { checker = it }
}

/** What Chat runs with now, or null until a model is set up. */
internal fun savedChatConfiguration(context: Context): ChatConfiguration? {
    val endpoint = ChatModelStore.endpoint(context) ?: return null
    if (ChatModelStore.compiler(context) != "server") return ChatConfiguration(endpoint, ChatConfiguration.Compiler.Device)
    val url = ChatModelStore.serverUrl(context)
    val server = url.trim().toHttpUrlOrNull() ?: return null
    return ChatConfiguration(endpoint, ChatConfiguration.Compiler.Server(server, ChatModelStore.serverToken(context, url)))
}

// ---- The screen ----------------------------------------------------------------------------------

/**
 * Chat: answers drawn as interfaces. The model saved in settings answers in LP-MDX; each answer is
 * compiled on this phone with the Rust core (script blocks checked on the phone), or on a
 * LittlePress service, as the iOS demo's `ChatScreen` does.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ChatScreen(themeMode: ThemeMode, onOpenMenu: () -> Unit) {
    val context = LocalContext.current
    val chinese = context.resources.configuration.locales[0].language == "zh"
    fun t(en: String, zh: String) = if (chinese) zh else en
    val scope = rememberCoroutineScope()
    val conversation = remember { ChatConversation(scope) { ChatChecker.get(context) } }
    DisposableEffect(conversation) { onDispose { conversation.stop() } }
    var version by remember { mutableIntStateOf(0) }
    val configuration = remember(version) { savedChatConfiguration(context) }
    var settingsOpen by rememberSaveable { mutableStateOf(false) }
    var draft by rememberSaveable { mutableStateOf("") }
    val listState = rememberLazyListState()
    LaunchedEffect(conversation.turns.size) {
        if (conversation.turns.isNotEmpty()) listState.animateScrollToItem(conversation.turns.size - 1)
    }
    // Load the checker while the person types, so the first program does not wait for it.
    LaunchedEffect(configuration?.compiler) {
        if (configuration?.compiler == ChatConfiguration.Compiler.Device) ChatChecker.get(context).prepare()
    }
    val installedRuntime = remember(context) { runCatching { installedAnswerRuntime(context) }.getOrElse { { _ -> null } } }
    val suggestions = listOf(
        t("Equal payments or equal principal for a $300,000 mortgage?", "100 万房贷选等额本息还是等额本金？"),
        t("Plan a relaxed day in Kyoto with a short checklist.", "帮我安排一天轻松的京都行程，附一个清单。"),
        t("Show a rotating 3D model of the solar system.", "做一个可以旋转的太阳系 3D 模型。"),
    )
    fun send(text: String) {
        val question = text.trim()
        val current = configuration ?: return
        if (question.isEmpty() || conversation.running) return
        draft = ""
        conversation.send(question, current, chinese)
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text(t("Chat", "对话"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                        Text(
                            text = when {
                                configuration == null -> t("No model yet", "还没有模型")
                                configuration.compiler == ChatConfiguration.Compiler.Device -> "${configuration.endpoint.model} · ${t("on this phone", "本机编译")}"
                                else -> "${configuration.endpoint.model} · ${t("LittlePress service", "LittlePress 服务")}"
                            },
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                        )
                    }
                },
                navigationIcon = {
                    IconButton(onClick = onOpenMenu, modifier = Modifier.testTag("open-menu")) {
                        Icon(Lucide.Menu, contentDescription = t("Menu", "菜单"), modifier = Modifier.size(22.dp))
                    }
                },
                actions = {
                    IconButton(onClick = conversation::reset, enabled = conversation.turns.isNotEmpty()) {
                        Icon(Lucide.SquarePen, contentDescription = t("New chat", "新对话"), modifier = Modifier.size(22.dp))
                    }
                    IconButton(onClick = { settingsOpen = true }, modifier = Modifier.testTag("chat-settings")) {
                        Icon(Lucide.Settings, contentDescription = t("Settings", "设置"), modifier = Modifier.size(22.dp))
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.surface),
            )
        },
        bottomBar = {
            if (configuration != null) {
                Row(
                    modifier = Modifier.fillMaxWidth().navigationBarsPadding().imePadding().padding(horizontal = 12.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    OutlinedTextField(
                        value = draft,
                        onValueChange = { draft = it.take(4000) },
                        placeholder = { Text(t("Ask anything", "问点什么")) },
                        maxLines = 5,
                        shape = RoundedCornerShape(24.dp),
                        modifier = Modifier.weight(1f).testTag("chat-input"),
                    )
                    if (conversation.running) {
                        FilledIconButton(onClick = conversation::stop, modifier = Modifier.testTag("chat-stop")) {
                            Icon(Lucide.Square, contentDescription = t("Stop", "停止"), modifier = Modifier.size(18.dp))
                        }
                    } else {
                        FilledIconButton(onClick = { send(draft) }, enabled = draft.isNotBlank(), modifier = Modifier.testTag("chat-send")) {
                            Icon(Lucide.Send, contentDescription = t("Send", "发送"), modifier = Modifier.size(18.dp))
                        }
                    }
                }
            }
        },
    ) { padding ->
        LazyColumn(
            state = listState,
            modifier = Modifier.fillMaxSize().padding(padding),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(24.dp),
        ) {
            if (configuration == null) {
                item("setup") {
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.fillMaxWidth().padding(top = 48.dp)) {
                        Text(t("Answers drawn as interfaces", "回答画成界面"), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
                        Text(
                            t("Set up a model (any OpenAI-compatible endpoint). Answers are compiled on this phone; no LittlePress server is needed.", "先配置一个模型（任何兼容 OpenAI 接口的服务）。回答在这台手机上编译，不需要 LittlePress 服务端。"),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Button(onClick = { settingsOpen = true }, modifier = Modifier.testTag("chat-setup")) { Text(t("Set up a model", "配置模型")) }
                    }
                }
            } else if (conversation.turns.isEmpty()) {
                item("empty") {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth().padding(top = 48.dp)) {
                        Text(t("Ask, and the answer comes back as an interface.", "提个问题，回答会画成界面。"), style = MaterialTheme.typography.titleMedium)
                        suggestions.forEach { suggestion ->
                            OutlinedButton(onClick = { send(suggestion) }, modifier = Modifier.fillMaxWidth()) {
                                Text(suggestion, modifier = Modifier.fillMaxWidth(), textAlign = TextAlign.Start)
                            }
                        }
                    }
                }
            }
            items(conversation.turns, key = { it.id }) { turn ->
                ChatTurnView(turn, themeMode, installedRuntime, chinese)
            }
        }
    }

    if (settingsOpen) {
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        ModalBottomSheet(onDismissRequest = { settingsOpen = false }, sheetState = sheetState) {
            ChatSettingsSheet(chinese = chinese, onClose = { settingsOpen = false }, onSaved = { version++ })
        }
    }
}

@Composable
private fun ChatTurnView(
    turn: ChatTurn,
    themeMode: ThemeMode,
    installedRuntime: (ai.littlepress.sdk.export.aegis.AegisRuntimeReference) -> ai.littlepress.sdk.aegis.AegisRuntimeReader?,
    chinese: Boolean,
) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
        Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
            Text(
                text = turn.question,
                color = MaterialTheme.colorScheme.onPrimary,
                modifier = Modifier
                    .widthIn(max = 300.dp)
                    .background(MaterialTheme.colorScheme.primary, RoundedCornerShape(18.dp))
                    .padding(horizontal = 14.dp, vertical = 10.dp)
                    .testTag("chat-question"),
            )
        }
        if (turn.revision == null && !turn.failed) CircularProgressIndicator(modifier = Modifier.size(24.dp), strokeWidth = 2.dp)
        val programs = turn.done && turn.scripts.isNotEmpty()
        val renderer = remember(turn, programs, installedRuntime) {
            if (!programs) null else createAnswerAegisRenderer(readSource = turn.scriptReader, installedRuntime = installedRuntime) {
                val appearance = LocalLittlePressAppearance.current
                AegisEnvironment(
                    theme = if (appearance?.dark == true) "dark" else "light",
                    locale = if (chinese) "zh-Hans" else "en-US",
                    reducedMotion = appearance?.reducedMotion == true,
                    appearance = appearance?.let { AegisAppearance.fromJson(it.aegisAppearanceJson()) },
                )
            }
        }
        LittlePressWidgetSurface(
            stream = turn.stream,
            modifier = Modifier.fillMaxWidth(),
            themeMode = themeMode.toWidgetThemeMode(),
            aegisBlockRenderer = renderer,
        )
        if (turn.status.isNotEmpty()) {
            Text(
                turn.status,
                style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                color = if (turn.failed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.testTag("chat-status"),
            )
        }
    }
}

/** Chat settings: edits wait for Save. Where answers compile, the service if that, and the model. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ChatSettingsSheet(chinese: Boolean, onClose: () -> Unit, onSaved: () -> Unit) {
    val context = LocalContext.current
    fun t(en: String, zh: String) = if (chinese) zh else en
    var draftCompiler by remember { mutableStateOf(ChatModelStore.compiler(context)) }
    var draftServer by remember { mutableStateOf(ChatModelStore.serverUrl(context)) }
    var draftToken by remember { mutableStateOf(ChatModelStore.serverToken(context, ChatModelStore.serverUrl(context))) }
    var draftUrl by remember { mutableStateOf(ChatModelStore.baseUrl(context)) }
    var draftKey by remember { mutableStateOf(ChatModelStore.key(context, ChatModelStore.baseUrl(context))) }
    var draftModel by remember { mutableStateOf(ChatModelStore.model(context)) }
    val usesServer = draftCompiler == "server"
    val valid = ChatEndpoint.of(draftUrl, draftModel, draftKey) != null && (!usesServer || draftServer.trim().toHttpUrlOrNull() != null)
    fun save() {
        ChatModelStore.save(context, draftUrl, draftKey, draftModel)
        ChatModelStore.saveCompiler(context, draftCompiler, draftServer, draftToken)
        onSaved()
        onClose()
    }

    Column(
        modifier = Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp).padding(bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(18.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
            TextButton(onClick = onClose) { Text(t("Cancel", "取消")) }
            Text(
                t("Settings", "设置"),
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                textAlign = TextAlign.Center,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = ::save, enabled = valid, modifier = Modifier.testTag("chat-save")) {
                Text(t("Save", "保存"), fontWeight = FontWeight.SemiBold)
            }
        }
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(t("Compile answers", "编译方式"), style = MaterialTheme.typography.titleSmall)
            SingleChoiceSegmentedButtonRow(modifier = Modifier.fillMaxWidth().testTag("chat-compiler")) {
                listOf("device", "server").forEachIndexed { index, value ->
                    SegmentedButton(
                        selected = draftCompiler == value,
                        onClick = { draftCompiler = value },
                        shape = SegmentedButtonDefaults.itemShape(index = index, count = 2),
                    ) { Text(if (value == "device") t("On this phone", "本机") else t("LittlePress service", "LittlePress 服务"), maxLines = 1) }
                }
            }
            Text(
                if (usesServer) t("The model's text is sent to the service to compile (/v1/answers/compile); script blocks are checked there.", "模型写的内容发给服务端编译（/v1/answers/compile），程序也在服务端检查。")
                else t("Compiled on this phone, script blocks included. No LittlePress server.", "在这台手机上编译，程序也在手机上检查，不需要 LittlePress 服务端。"),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (usesServer) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(t("LittlePress service", "LittlePress 服务"), style = MaterialTheme.typography.titleSmall)
                OutlinedTextField(
                    value = draftServer,
                    onValueChange = { draftServer = it },
                    singleLine = true,
                    label = { Text(t("Address", "地址")) },
                    placeholder = { Text(ChatModelStore.DEFAULT_SERVER_URL) },
                    modifier = Modifier.fillMaxWidth().testTag("chat-server-url"),
                )
                OutlinedTextField(
                    value = draftToken,
                    onValueChange = { draftToken = it },
                    singleLine = true,
                    label = { Text("API token") },
                    visualTransformation = PasswordVisualTransformation(),
                    modifier = Modifier.fillMaxWidth().testTag("chat-server-token"),
                )
                Text(
                    t("Run on your computer: uv run --directory server/api python -m littlepress_api.server. The emulator reaches it at 10.0.2.2:8080; its token is in ~/.littlepress/token.", "在电脑上运行 uv run --directory server/api python -m littlepress_api.server，模拟器用 10.0.2.2:8080 访问，token 在 ~/.littlepress/token。"),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(t("Model", "模型"), style = MaterialTheme.typography.titleSmall)
            ChatModelFields(
                url = draftUrl, key = draftKey, model = draftModel,
                onUrl = { draftUrl = it }, onKey = { draftKey = it }, onModel = { draftModel = it },
                t = ::t,
            )
            Text(
                t("An OpenAI-compatible endpoint, also used by Aegis on this phone. The key stays in this app and goes only to that endpoint.", "OpenAI 兼容的接口，本机 Aegis 也用它。key 只保存在本应用里，只发给这个接口。"),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}
