package ai.littlepress.demo.live

import ai.littlepress.demo.BarButton
import ai.littlepress.demo.Composer
import ai.littlepress.demo.ComposerButton
import ai.littlepress.demo.ConnectModelBar
import ai.littlepress.demo.DemoText
import ai.littlepress.demo.DemoTopBar
import ai.littlepress.demo.EmptySection
import ai.littlepress.demo.ExampleEntry
import ai.littlepress.demo.FirstRunPrograms
import ai.littlepress.demo.LocalProgramLook
import ai.littlepress.demo.PictureTile
import ai.littlepress.demo.ProblemCard
import ai.littlepress.demo.READING_WIDTH_DP
import ai.littlepress.demo.SectionHeading
import ai.littlepress.demo.SuggestionRows
import ai.littlepress.demo.TopBarButton
import ai.littlepress.demo.UserBubble
import ai.littlepress.demo.cssColour
import ai.littlepress.demo.demoText
import android.Manifest
import android.content.pm.PackageManager
import android.widget.FrameLayout
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.composables.icons.lucide.ArrowUp
import com.composables.icons.lucide.AudioLines
import com.composables.icons.lucide.Ellipsis
import com.composables.icons.lucide.Lucide
import com.composables.icons.lucide.Menu
import com.composables.icons.lucide.Mic
import com.composables.icons.lucide.MicOff
import com.composables.icons.lucide.Phone
import com.composables.icons.lucide.SquarePen
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// The colour phones use for ending a call, kept the same in light and dark; white on it is 5:1.
internal val HangUpRed = Color(0xFFC4432F)
/** From this width, when the screen is wider than tall, the program stands beside the conversation. */
private const val WIDE_BREAKPOINT_DP = 720
private const val CONVERSATION_WIDTH_DP = 372
/** The start screen's heading and one line under a picture, before the text size setting. */
private const val START_TEXT_SP = 52
private const val WAVEFORM_WIDTH_DP = 132
private const val WAVEFORM_BAR_DP = 3
private const val WAVEFORM_GAP_DP = 3
// As many bars as fit in the waveform's full width; a narrower waveform shows the newest of them.
private const val WAVEFORM_BARS = (WAVEFORM_WIDTH_DP + WAVEFORM_GAP_DP) / (WAVEFORM_BAR_DP + WAVEFORM_GAP_DP)
// Below this the waveform is left out, so the status and the buttons keep their room.
private const val WAVEFORM_MIN_WIDTH_DP = 48
private const val WAVEFORM_STEP_MS = 70L

/**
 * Aegis: small programs built by typing or talking. While typing, the program is part of the
 * conversation, whole, after the turn that last changed it. In a call it fills the screen over a
 * line or two of captions. On a wide screen it stands beside the conversation either way.
 *
 * [session] outlives this screen, and its one program container moves between those places without
 * restarting the program. Without a model on this phone ([connected] is false) the screen offers
 * packaged programs and the way to connect one.
 */
@Composable
internal fun AegisLiveScreen(
    session: AegisSession,
    connected: Boolean,
    programs: List<ExampleEntry>,
    menuOpen: Boolean,
    onOpenMenu: () -> Unit,
    onConnect: () -> Unit,
    onOpenProgram: (String) -> Unit,
    onAllExamples: () -> Unit,
    onBack: () -> Unit,
) {
    val context = LocalContext.current
    val t = demoText()
    val controller = session.controller
    val state by controller.ui.collectAsState()

    // The microphone is this screen's: leaving it, or the app, ends the call and frees it.
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle, controller) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START -> controller.onHostForegrounded()
                Lifecycle.Event.ON_STOP -> controller.onHostBackgrounded()
                else -> Unit
            }
        }
        if (!lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) controller.onHostBackgrounded()
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            if (controller.ui.value.voiceLive) controller.stopVoice()
            controller.onHostBackgrounded()
        }
    }

    val askMicrophone = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) controller.startVoice()
    }
    val toggleCall: () -> Unit = {
        when {
            state.voiceLive -> controller.stopVoice()
            ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED -> controller.startVoice()
            else -> askMicrophone.launch(Manifest.permission.RECORD_AUDIO)
        }
    }
    // An open menu takes Back first.
    BackHandler(enabled = !menuOpen) { if (state.voiceLive) controller.stopVoice() else onBack() }

    BoxWithConstraints(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) {
        val wide = maxWidth >= WIDE_BREAKPOINT_DP.dp && maxWidth >= maxHeight
        val beside = wide && state.hasProgram
        if (state.voiceLive && !wide) {
            CallStage(state, session, t, controller::voiceLevels, controller::setMuted, toggleCall)
            return@BoxWithConstraints
        }
        Row(Modifier.fillMaxSize()) {
            Column(if (beside) Modifier.width(CONVERSATION_WIDTH_DP.dp).fillMaxHeight() else Modifier.weight(1f).fillMaxHeight()) {
                DemoTopBar("Aegis", TopBarButton.Menu(onOpenMenu)) {
                    if (state.lines.isNotEmpty() && !state.voiceLive) {
                        BarButton(Lucide.SquarePen, t("New conversation", "新对话"), controller::newConversation, Modifier.testTag("aegis-new"))
                    }
                }
                Box(Modifier.weight(1f)) {
                    when {
                        state.lines.isNotEmpty() -> Conversation(state, session, t, programInside = !wide)
                        !connected -> EmptySection {
                            SectionHeading(t("Say what you want to make", "想做什么，直接说"))
                            FirstRunPrograms(programs, t, onOpenProgram, onAllExamples)
                        }
                        else -> StartAsking(state, t) { words ->
                            controller.updateText(words)
                            controller.sendTyped()
                        }
                    }
                }
                Column(
                    Modifier.fillMaxWidth().windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars)).padding(horizontal = 16.dp, vertical = 8.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    val width = Modifier.widthIn(max = READING_WIDTH_DP.dp)
                    if (state.voiceState == VoiceState.ERROR) VoiceProblem(state, t, toggleCall, width)
                    when {
                        state.voiceLive -> VoiceBarRow(state.voiceState, state.muted, t, controller::voiceLevels, controller::setMuted, toggleCall, width.fillMaxWidth())
                        !connected -> ConnectModelBar(t, onConnect, width)
                        else -> AskField(state, t, controller::updateText, controller::sendTyped, toggleCall, width)
                    }
                }
            }
            if (beside) {
                Box(Modifier.width(1.dp).fillMaxHeight().background(MaterialTheme.colorScheme.outlineVariant))
                Column(
                    Modifier.weight(1f).fillMaxHeight().statusBarsPadding().verticalScroll(rememberScrollState()).navigationBarsPadding().padding(16.dp),
                ) { ProgramCard(session.surface) }
            }
        }
    }
}

/** An empty conversation: what to say, with pictures of what comes back, or the service's own starters. */
@Composable
private fun StartAsking(state: AegisLiveUiState, t: DemoText, onAsk: (String) -> Unit) = BoxWithConstraints {
    // On a screen as short as a phone's in landscape, smaller pictures keep the names under them in
    // sight: the heading, a name and the space around them take the rest of the height.
    val pictureHeight = maxHeight - with(LocalDensity.current) { START_TEXT_SP.sp.toDp() } - 56.dp
    val pictureWidth = (pictureHeight * 4 / 3).coerceAtLeast(96.dp)
    EmptySection {
        state.problem?.let {
            ProblemCard(it)
            Spacer(Modifier.height(16.dp))
        }
        SectionHeading(t("Say what you want to make", "想做什么，直接说"))
        Spacer(Modifier.height(12.dp))
        if (state.local) {
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                localStarters(t.chinese).forEach { starter ->
                    PictureTile(starter.picture, starter.name, Modifier.weight(1f, fill = false).widthIn(max = pictureWidth)) { onAsk(starter.words) }
                }
            }
        } else {
            state.activeProfile?.description?.let {
                Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            SuggestionRows(state.activeProfile?.starters.orEmpty(), onAsk)
        }
    }
}

/** What was said, with the program in its place ([programInside]) unless it stands beside the conversation. */
@Composable
private fun Conversation(state: AegisLiveUiState, session: AegisSession, t: DemoText, programInside: Boolean) {
    val shown = remember(state.lines, state.programTurns, programInside) {
        conversationItems(state.lines, if (programInside && state.hasProgram) state.programTurns else emptyList())
    }
    val status = state.working(t)
    val list = rememberLazyListState()
    // Follows what is new. Coming back to the section, or from a call, keeps the place it was left at.
    val newest = "${shown.size}/${state.lines.lastOrNull()?.text?.length}/${state.programTurns.lastOrNull()}/${status != null}"
    var followed by rememberSaveable { mutableStateOf("") }
    // It stays at its end while things arrive, until the person scrolls it.
    var following by rememberSaveable { mutableStateOf(true) }
    LaunchedEffect(newest) {
        if (newest != followed) {
            followed = newest
            following = true
            list.animateScrollToItem(shown.size)
        }
    }
    LaunchedEffect(list) {
        list.interactionSource.interactions.collect { if (it is DragInteraction.Start) following = false }
    }
    LaunchedEffect(list) {
        // A program says how tall it is a moment after it was put in.
        snapshotFlow { following && list.canScrollForward && !list.isScrollInProgress }.collect { behind ->
            if (behind) list.scrollToItem(list.layoutInfo.totalItemsCount - 1)
        }
    }
    LazyColumn(
        state = list,
        modifier = Modifier.fillMaxSize().testTag("aegis-conversation"),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        items(shown, key = { it.key }) { item ->
            Box(Modifier.widthIn(max = READING_WIDTH_DP.dp).fillMaxWidth()) {
                when (item) {
                    is ConversationItem.Line -> ChatLineView(item.line, t)
                    is ConversationItem.Program -> ProgramCard(session.surface)
                    is ConversationItem.Moved -> Text(
                        t("The program moved below with its changes", "界面有改动，已更新到下面"),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(MaterialTheme.colorScheme.surfaceVariant)
                            .padding(horizontal = 16.dp, vertical = 12.dp),
                    )
                }
            }
        }
        // Always there, so following the conversation always has a last item to scroll to.
        item("end") {
            Column(Modifier.widthIn(max = READING_WIDTH_DP.dp).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                state.problem?.let { ProblemCard(it) }
                status?.let { StatusLine(it) }
            }
        }
    }
}

/** What is being built, or why nothing was: the agent has the request, or its program did not run. */
private fun AegisLiveUiState.working(t: DemoText): LiveBanner? =
    banner ?: if (handedOff || waiting > 0) LiveBanner(t("Working on it…", "正在处理……"), bad = false) else null

@Composable
private fun StatusLine(status: LiveBanner) {
    if (status.bad) {
        ProblemCard(status.text)
    } else {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(status.text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/**
 * The running program in a hairline frame, in the colour it draws its own page in. The container is
 * one view for the whole session: wherever this is shown takes it from where it was.
 */
@Composable
private fun ProgramCard(surface: AegisLiveSurfaceHost, modifier: Modifier = Modifier) {
    val page = LocalProgramLook.current?.appearance?.colors?.bg?.let(::cssColour) ?: MaterialTheme.colorScheme.background
    Box(
        modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(page)
            .border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(18.dp)).padding(8.dp).testTag("aegis-program"),
    ) {
        AndroidView(
            factory = { context ->
                FrameLayout(context).apply { surface.moveTo(this) }
            },
            modifier = Modifier.fillMaxWidth().wrapContentHeight(),
            onRelease = surface::leave,
        )
    }
}

/** A call on a phone held upright: the program over the captions and the voice bar. */
@Composable
private fun CallStage(
    state: AegisLiveUiState,
    session: AegisSession,
    t: DemoText,
    levels: () -> VoiceLevels?,
    onMute: (Boolean) -> Unit,
    onEnd: () -> Unit,
) {
    Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().padding(horizontal = 12.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (state.hasProgram) {
            Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) { ProgramCard(session.surface) }
        } else {
            Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                SectionHeading(t("Say what you want to make", "想做什么，直接说"), Modifier.padding(horizontal = 24.dp))
            }
        }
        Column(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            state.working(t)?.let { StatusLine(it) }
            val (asked, reply) = callCaptions(state.lines)
            asked?.let { Caption(it, MaterialTheme.typography.bodySmall, MaterialTheme.colorScheme.onSurfaceVariant, lines = 1) }
            reply?.let { Caption(it, MaterialTheme.typography.bodyLarge, MaterialTheme.colorScheme.onBackground, lines = 2) }
        }
        VoiceBarRow(state.voiceState, state.muted, t, levels, onMute, onEnd, Modifier.fillMaxWidth())
    }
}

/** The newest words, cut at the start when they are longer than [lines]. */
@Composable
private fun Caption(text: String, style: TextStyle, color: Color, lines: Int) {
    Text(text, style = style, color = color, maxLines = lines, overflow = TextOverflow.StartEllipsis.takeIf { lines == 1 } ?: TextOverflow.Ellipsis)
}

/** What a call shows of the conversation: the person's last words, and the reply to them if there is one. */
internal fun callCaptions(lines: List<ChatLine>): Pair<String?, String?> {
    val asked = lines.indexOfLast { it.role == ChatRole.USER }
    val reply = lines.drop(asked + 1).lastOrNull { it.role != ChatRole.USER }
    return lines.getOrNull(asked)?.text to reply?.text
}

/** The field at the bottom: sends what is typed, and starts a call when nothing is. */
@Composable
private fun AskField(state: AegisLiveUiState, t: DemoText, onText: (String) -> Unit, onSend: () -> Unit, onCall: () -> Unit, modifier: Modifier) {
    val ready = state.session.isNotBlank()
    val keyboard = LocalSoftwareKeyboardController.current
    val send = {
        if (ready && state.text.isNotBlank()) {
            keyboard?.hide() // the program needs the room
            onSend()
        }
    }
    Composer(
        text = state.text,
        onText = onText,
        placeholder = if (state.lines.isEmpty()) t("Something you want to see", "说一句想看的东西") else t("Ask for a change", "接着改"),
        description = t("Ask the assistant", "向助手提问"),
        onSend = send,
        fieldTag = "aegis-input",
        modifier = modifier,
    ) {
        if (state.text.isBlank() && state.availableProviders.isNotEmpty()) {
            ComposerButton(Lucide.AudioLines, t("Talk instead of typing", "用语音说"), onCall, enabled = ready, modifier = Modifier.testTag("aegis-call"))
        } else {
            ComposerButton(Lucide.ArrowUp, t("Send", "发送"), send, enabled = ready && state.text.isNotBlank(), modifier = Modifier.testTag("aegis-send"))
        }
    }
}

@Composable
private fun VoiceProblem(state: AegisLiveUiState, t: DemoText, onRetry: () -> Unit, modifier: Modifier) {
    Row(modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
        val detail = state.voiceDetail
        Box(Modifier.weight(1f)) {
            ProblemCard(if (detail.isNotBlank()) t("Voice stopped: $detail", "语音中断：$detail") else t("Voice stopped.", "语音中断了。"))
        }
        OutlinedButton(onClick = onRetry, enabled = state.session.isNotBlank()) { Text(t("Try again", "再试一次")) }
    }
}

/**
 * One line of the conversation. What the user said sits in a bubble on the right; the assistant's
 * replies are plain text on the left, so the eye follows the user's turns. What the assistant said
 * aloud in a call carries a small "Spoken" label above it, so it reads apart from its written
 * replies. TalkBack reads who spoke before the text, since the layout alone does not say it.
 */
@Composable
private fun ChatLineView(line: ChatLine, t: (String, String) -> String) {
    val who = when (line.role) {
        ChatRole.USER -> t("You", "你")
        ChatRole.ASSISTANT -> t("Voice", "语音")
        ChatRole.AGENT -> t("Assistant", "助手")
        ChatRole.NOTE -> t("Note", "提示")
        ChatRole.ERROR -> t("Problem", "出错")
    }
    val spoken = Modifier.clearAndSetSemantics { contentDescription = "$who: ${line.text}" }
    when (line.role) {
        ChatRole.USER -> UserBubble(line.text, spoken)
        ChatRole.NOTE -> Text(
            text = line.text,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = spoken,
        )
        ChatRole.ERROR -> Text(
            text = line.text,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.error,
            modifier = spoken,
        )
        ChatRole.ASSISTANT -> Column(modifier = spoken.padding(end = 24.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Icon(Lucide.AudioLines, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(14.dp))
                Text(
                    text = t("Spoken", "语音回答"),
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            AssistantText(line.text)
        }
        ChatRole.AGENT -> AssistantText(line.text, spoken.padding(end = 24.dp))
    }
}

@Composable
private fun AssistantText(text: String, modifier: Modifier = Modifier) {
    Text(
        text = text,
        style = MaterialTheme.typography.bodyLarge.copy(lineHeight = MaterialTheme.typography.bodyLarge.fontSize * 1.6f),
        color = MaterialTheme.colorScheme.onSurface,
        modifier = modifier,
    )
}

@Composable
private fun VoiceBarRow(
    state: VoiceState,
    muted: Boolean,
    t: (String, String) -> String,
    levels: () -> VoiceLevels?,
    onMute: (Boolean) -> Unit,
    onEnd: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val samples = remember { mutableStateListOf<Pair<Float, Int>>().apply { repeat(WAVEFORM_BARS) { add(0f to 0) } } }
    LaunchedEffect(Unit) {
        var peakMic = 0f
        var peakVoice = 0f
        var elapsed = 0L
        while (true) {
            val heard = levels()
            if (heard != null) {
                if (heard.mic > peakMic) peakMic = heard.mic
                if (heard.voice > peakVoice) peakVoice = heard.voice
            }
            delay(24)
            elapsed += 24
            if (elapsed >= WAVEFORM_STEP_MS) {
                elapsed = 0L
                val level = maxOf(peakMic, peakVoice)
                val who = when {
                    level < 0.04f -> 0
                    peakVoice >= peakMic -> 2
                    else -> 1
                }
                peakMic = 0f
                peakVoice = 0f
                samples.removeAt(0)
                samples.add(level to who)
            }
        }
    }

    val statusText = when {
        muted && state == VoiceState.LISTENING -> t("Microphone off", "麦克风已关")
        state == VoiceState.CONNECTING -> t("Connecting…", "正在连接……")
        state == VoiceState.SPEAKING -> t("Speaking", "正在说")
        else -> t("Listening", "正在聆听")
    }

    val hint = t(
        "The conversation stays open until you end it. Speak at any time, also while the assistant is talking.",
        "对话会一直开着，直到你结束它。随时可以说话，助手正在说的时候也可以。",
    )

    // While connecting a dot beside the status pulses; the status text itself stays at full contrast.
    val pulse = rememberInfiniteTransition(label = "voicePulse")
    val connectingAlpha by pulse.animateFloat(
        initialValue = 0.3f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(700), RepeatMode.Reverse),
        label = "connectingAlpha",
    )

    val inkColor = MaterialTheme.colorScheme.onSurface

    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(30.dp),
        color = MaterialTheme.colorScheme.surfaceVariant,
        contentColor = inkColor,
    ) {
        // The buttons keep their size at any width: the hang-up button is the only way to end the call.
        // The status gets room for a word like "Connecting…"; the waveform takes what is left, up to its
        // full width, and is left out when that is too little (a narrow pane or a large text size).
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val narrow = maxWidth < 340.dp
            val gap = if (narrow) 8.dp else 14.dp
            val startPadding = if (narrow) 16.dp else 22.dp
            val statusMin = with(LocalDensity.current) { MaterialTheme.typography.bodyLarge.fontSize.toDp() } * 7
            val dotRoom = if (state == VoiceState.CONNECTING) 8.dp + gap else 0.dp
            val waveformRoom = maxWidth - startPadding - 8.dp - 48.dp * 2 - gap * 4 - 1.dp - statusMin - dotRoom
            val waveformWidth = waveformRoom.coerceAtMost(WAVEFORM_WIDTH_DP.dp)
            val showWaveform = waveformWidth >= WAVEFORM_MIN_WIDTH_DP.dp
            Row(
                modifier = Modifier.fillMaxWidth().padding(start = startPadding, end = 8.dp, top = 8.dp, bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(gap),
            ) {
                if (showWaveform) {
                    // The waveform is only a picture; for TalkBack it carries the hint the Web page reads out
                    // under its voice bar.
                    Canvas(
                        modifier = Modifier
                            .width(waveformWidth)
                            .height(30.dp)
                            .semantics { contentDescription = hint },
                    ) {
                        val count = samples.size
                        val barW = WAVEFORM_BAR_DP.dp.toPx()
                        val barGap = WAVEFORM_GAP_DP.dp.toPx()
                        val totalW = count * barW + (count - 1) * barGap
                        // Right-aligned: the newest sample is always on screen, the oldest scroll off the left.
                        val startX = size.width - totalW
                        val centerY = size.height / 2f
                        val maxH = size.height - 2.dp.toPx()
                        for (i in 0 until count) {
                            val (lvl, who) = samples[i]
                            val h = (3.dp.toPx() + lvl * (maxH - 3.dp.toPx())).coerceIn(3.dp.toPx(), maxH)
                            val x = startX + i * (barW + barGap)
                            if (x + barW < 0f || x > size.width) continue
                            val color = when (who) {
                                2 -> inkColor
                                1 -> inkColor.copy(alpha = 0.7f)
                                else -> inkColor.copy(alpha = 0.35f)
                            }
                            drawRoundRect(
                                color = color,
                                topLeft = Offset(x, centerY - h / 2f),
                                size = Size(barW, h),
                                cornerRadius = CornerRadius(barW / 2f, barW / 2f),
                            )
                        }
                    }
                    Box(Modifier.width(1.dp).height(26.dp).background(inkColor.copy(alpha = 0.25f)))
                }
                if (state == VoiceState.CONNECTING) {
                    Box(
                        Modifier
                            .size(8.dp)
                            .graphicsLayer { alpha = connectingAlpha }
                            .background(inkColor, CircleShape),
                    )
                }
                Text(
                    text = statusText,
                    style = MaterialTheme.typography.bodyLarge,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    color = inkColor,
                    // Without the waveform, the status carries its hint for TalkBack.
                    modifier = Modifier.weight(1f).then(
                        if (showWaveform) Modifier else Modifier.semantics { contentDescription = "$statusText. $hint" },
                    ),
                )
                IconButton(
                    onClick = { onMute(!muted) },
                    colors = IconButtonDefaults.iconButtonColors(
                        containerColor = inkColor.copy(alpha = if (muted) 0.32f else 0.14f),
                        contentColor = inkColor,
                    ),
                    modifier = Modifier.size(48.dp),
                ) {
                    if (muted) {
                        Icon(Lucide.MicOff, contentDescription = t("Unmute", "打开麦克风"), modifier = Modifier.size(20.dp))
                    } else {
                        Icon(Lucide.Mic, contentDescription = t("Mute", "关闭麦克风"), modifier = Modifier.size(20.dp))
                    }
                }
                IconButton(
                    onClick = onEnd,
                    colors = IconButtonDefaults.iconButtonColors(containerColor = HangUpRed, contentColor = Color.White),
                    modifier = Modifier.size(48.dp),
                ) {
                    Icon(
                        Lucide.Phone,
                        contentDescription = t("End the conversation", "结束对话"),
                        modifier = Modifier.size(20.dp).rotate(135f),
                    )
                }
            }
        }
    }
}
