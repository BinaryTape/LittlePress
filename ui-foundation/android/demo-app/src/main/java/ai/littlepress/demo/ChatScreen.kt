package ai.littlepress.demo

import ai.littlepress.answers.LocalAnswerCompiler
import ai.littlepress.answers.LocalAnswerSession
import ai.littlepress.answers.LocalScriptChecker
import ai.littlepress.answers.aegis.WebAegisScriptChecker
import ai.littlepress.demo.live.LiveError
import ai.littlepress.demo.live.LocalChat
import ai.littlepress.demo.live.await
import ai.littlepress.sdk.aegis.AegisEnvironment
import ai.littlepress.sdk.aegis.AegisRuntimeReader
import ai.littlepress.sdk.aegis.AegisSourceReader
import ai.littlepress.sdk.aegis.createAnswerAegisRenderer
import ai.littlepress.sdk.compose.a2ui.LittlePressSurfaceStream
import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import ai.littlepress.sdk.export.aegis.AegisRuntimeReference
import ai.littlepress.sdk.runtime.SurfaceStreamResult
import android.content.Context
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.composables.icons.lucide.ArrowUp
import com.composables.icons.lucide.Lucide
import com.composables.icons.lucide.Menu
import com.composables.icons.lucide.Square
import com.composables.icons.lucide.SquarePen
import java.util.Base64
import java.util.Locale
import java.util.UUID
import java.util.concurrent.CompletableFuture
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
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
    /** The person stopped it before it was finished. */
    var stopped by mutableStateOf(false)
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
            turn.stopped = true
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
internal object ChatChecker {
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

/** Words that show what Chat is for; one tap sends them. */
private fun chatSuggestions(t: DemoText) = listOf(
    t("Equal payments or equal principal for a $300,000 mortgage?", "100 万房贷，等额本息还是等额本金？"),
    t("Plan a relaxed day in Kyoto.", "帮我安排一天轻松的京都行程"),
    t("Show a rotating model of the solar system.", "做一个可以旋转的太阳系"),
)

/** The programs offered before a model is connected. */
private const val FIRST_RUN_PROGRAMS = 6

/**
 * Chat: answers drawn as interfaces. The model saved in settings answers in LP-MDX; each answer is
 * compiled on this phone with the Rust core (script blocks checked on the phone), or on a
 * LittlePress service, as the iOS demo's `ChatScreen` does. Without a model ([configuration] is null)
 * it offers packaged programs to try, and the way to connect one where the composer will be.
 */
@Composable
internal fun ChatScreen(
    conversation: ChatConversation,
    configuration: ChatConfiguration?,
    programs: List<ExampleEntry>,
    showDetails: Boolean,
    onOpenMenu: () -> Unit,
    onConnect: () -> Unit,
    onOpenProgram: (String) -> Unit,
    onAllExamples: () -> Unit,
) {
    val context = LocalContext.current
    val t = demoText()
    var draft by rememberSaveable { mutableStateOf("") }
    val listState = rememberLazyListState()
    var shownTurns by rememberSaveable { mutableIntStateOf(0) }
    // A new question stays at the top until the person scrolls.
    var pinned by remember { mutableStateOf(false) }
    LaunchedEffect(conversation.turns.size) {
        // Only a new question scrolls: coming back to the section keeps the place it was left at.
        val asked = conversation.turns.size > shownTurns
        shownTurns = conversation.turns.size
        pinned = asked
        if (asked) listState.animateScrollToItem(conversation.turns.size - 1)
    }
    LaunchedEffect(listState) {
        listState.interactionSource.interactions.collect { if (it is DragInteraction.Start) pinned = false }
    }
    LaunchedEffect(listState) {
        // The keyboard leaves after a question is sent, and the taller screen would move it down.
        snapshotFlow { listState.layoutInfo.viewportSize.height }.collect {
            if (pinned && conversation.turns.isNotEmpty()) listState.scrollToItem(conversation.turns.size - 1)
        }
    }
    // Load the checker while the person types, so the first program does not wait for it.
    LaunchedEffect(configuration?.compiler) {
        if (configuration?.compiler == ChatConfiguration.Compiler.Device) ChatChecker.get(context).prepare()
    }
    val installedRuntime = remember(context) { runCatching { installedAnswerRuntime(context) }.getOrElse { { _ -> null } } }
    val keyboard = LocalSoftwareKeyboardController.current
    fun send(text: String) {
        val question = text.trim()
        val current = configuration ?: return
        if (question.isEmpty() || conversation.running) return
        draft = ""
        keyboard?.hide() // the answer needs the room
        conversation.send(question, current, t.chinese)
    }

    Scaffold(
        topBar = {
            DemoTopBar(t("Chat", "对话"), TopBarButton.Menu(onOpenMenu)) {
                if (conversation.turns.isNotEmpty()) {
                    BarButton(Lucide.SquarePen, t("New chat", "新对话"), conversation::reset, Modifier.testTag("chat-new"))
                }
            }
        },
        bottomBar = {
            Box(
                Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.background).navigationBarsPadding().imePadding().padding(horizontal = 16.dp, vertical = 8.dp),
                contentAlignment = Alignment.Center,
            ) {
                val width = Modifier.widthIn(max = READING_WIDTH_DP.dp)
                if (configuration == null) {
                    ConnectModelBar(t, onConnect, width)
                } else {
                    Composer(
                        text = draft,
                        onText = { draft = it.take(4000) },
                        placeholder = if (conversation.turns.isEmpty()) t("Ask anything", "问点什么") else t("Ask a follow-up", "接着问"),
                        description = t("Your question", "你的问题"),
                        onSend = { send(draft) },
                        fieldTag = "chat-input",
                        modifier = width,
                    ) {
                        if (conversation.running) {
                            ComposerButton(Lucide.Square, t("Stop", "停止"), conversation::stop, modifier = Modifier.testTag("chat-stop"))
                        } else {
                            ComposerButton(Lucide.ArrowUp, t("Send", "发送"), { send(draft) }, enabled = draft.isNotBlank(), modifier = Modifier.testTag("chat-send"))
                        }
                    }
                }
            }
        },
        containerColor = MaterialTheme.colorScheme.background,
    ) { padding ->
        if (conversation.turns.isEmpty()) {
            EmptySection(Modifier.padding(padding)) {
                SectionHeading(t("Ask, and see the answer drawn", "问一句，回答画成界面"))
                if (configuration == null) {
                    FirstRunPrograms(programs.take(FIRST_RUN_PROGRAMS), t, onOpenProgram, onAllExamples)
                } else {
                    Spacer(Modifier.height(8.dp))
                    SuggestionRows(chatSuggestions(t), ::send)
                }
            }
            return@Scaffold
        }
        BoxWithConstraints(Modifier.fillMaxSize().padding(padding)) {
            // The last turn is as tall as the screen, so its question can go to the top before there
            // is an answer, which then grows below it in view.
            val lastTurnHeight = maxHeight - 24.dp
            LazyColumn(
                state = listState,
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                items(conversation.turns, key = { it.id }) { turn ->
                    val last = turn.id == conversation.turns.last().id
                    ChatTurnView(
                        turn, installedRuntime, showDetails, t,
                        Modifier.widthIn(max = READING_WIDTH_DP.dp).heightIn(min = if (last) lastTurnHeight.coerceAtLeast(0.dp) else 0.dp),
                    )
                }
            }
        }
    }
}

/** Pictures of packaged programs under the heading, for someone who has not connected a model yet. */
@Composable
internal fun FirstRunPrograms(programs: List<ExampleEntry>, t: DemoText, onOpen: (String) -> Unit, onAll: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(t("Look at the examples first", "先看看案例"), style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
        TextButton(onClick = onAll, modifier = Modifier.testTag("all-examples")) { Text(t("All", "全部"), color = MaterialTheme.colorScheme.onSurfaceVariant) }
    }
    BoxWithConstraints {
        val columns = if (maxWidth >= 480.dp) 3 else 2
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            programs.chunked(columns).forEach { row ->
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    row.forEach { entry -> PictureTile(entry.id, entry.title.text(t.chinese), Modifier.weight(1f)) { onOpen(entry.id) } }
                }
            }
        }
    }
}

/** In the composer's place until a model is connected: what connecting one gives, and the button. */
@Composable
internal fun ConnectModelBar(t: DemoText, onConnect: () -> Unit, modifier: Modifier = Modifier) {
    Row(
        modifier.fillMaxWidth().clip(RoundedCornerShape(28.dp)).background(MaterialTheme.colorScheme.surfaceVariant).padding(start = 20.dp, end = 6.dp, top = 4.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(t("Connect a model to ask your own", "连上模型，就能自己提问"), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
        Button(onClick = onConnect, modifier = Modifier.heightIn(min = 48.dp).testTag("chat-setup")) { Text(t("Connect", "连接模型")) }
    }
}

@Composable
private fun ChatTurnView(
    turn: ChatTurn,
    installedRuntime: (ai.littlepress.sdk.export.aegis.AegisRuntimeReference) -> ai.littlepress.sdk.aegis.AegisRuntimeReader?,
    showDetails: Boolean,
    t: DemoText,
    modifier: Modifier = Modifier,
) {
    // The SDK gives an answer a margin of 16 dp; the rest of the turn lines up with it.
    val margin = Modifier.padding(horizontal = 16.dp)
    Column(verticalArrangement = Arrangement.spacedBy(4.dp), modifier = modifier.fillMaxWidth()) {
        Box(margin) { UserBubble(turn.question, Modifier.testTag("chat-question")) }
        if (turn.revision == null && !turn.failed && !turn.stopped) {
            CircularProgressIndicator(modifier = margin.padding(vertical = 12.dp).size(22.dp), strokeWidth = 2.dp)
        }
        val programs = turn.done && turn.scripts.isNotEmpty()
        val renderer = remember(turn, programs, installedRuntime) {
            if (!programs) null else createAnswerAegisRenderer(readSource = turn.scriptReader, installedRuntime = installedRuntime) {
                val locale = if (t.chinese) "zh-Hans" else "en-US"
                LocalProgramLook.current?.environment(locale) ?: AegisEnvironment(locale = locale)
            }
        }
        LittlePressWidgetSurface(stream = turn.stream, modifier = Modifier.fillMaxWidth(), aegisBlockRenderer = renderer)
        // What went wrong always shows; the revision and length only for whoever asked for them.
        if (turn.status.isNotEmpty() && (showDetails || turn.failed || turn.stopped)) {
            Text(
                turn.status,
                style = MaterialTheme.typography.labelMedium,
                color = if (turn.failed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = margin.testTag("chat-status"),
            )
        }
    }
}
