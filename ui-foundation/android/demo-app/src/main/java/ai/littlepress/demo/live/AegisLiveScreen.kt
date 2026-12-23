package ai.littlepress.demo.live

import ai.littlepress.sdk.aegis.AegisAppearance
import ai.littlepress.sdk.aegis.AegisEnvironment
import android.Manifest
import android.content.pm.PackageManager
import android.view.ViewGroup
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.TextButton
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextAlign
import ai.littlepress.demo.ChatEndpoint
import ai.littlepress.demo.ChatModelFields
import ai.littlepress.demo.ChatModelStore
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.movableContentOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import com.composables.icons.lucide.ArrowLeft
import com.composables.icons.lucide.AudioLines
import com.composables.icons.lucide.Check
import com.composables.icons.lucide.ChevronDown
import com.composables.icons.lucide.Lucide
import com.composables.icons.lucide.Mic
import com.composables.icons.lucide.MicOff
import androidx.compose.material3.ButtonDefaults
import androidx.compose.ui.draw.rotate
import com.composables.icons.lucide.Moon
import com.composables.icons.lucide.Sun
import com.composables.icons.lucide.Settings
import com.composables.icons.lucide.Menu
import com.composables.icons.lucide.Send
import com.composables.icons.lucide.Phone
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonElement

// The colour phones use for ending a call, kept the same in every theme; white on it is 5:1.
internal val HangUpRed = Color(0xFFC4432F)
private const val WIDE_BREAKPOINT_DP = 720
private const val WAVEFORM_WIDTH_DP = 132
private const val WAVEFORM_BAR_DP = 3
private const val WAVEFORM_GAP_DP = 3
// As many bars as fit in the waveform's full width; a narrower waveform shows the newest of them.
private const val WAVEFORM_BARS = (WAVEFORM_WIDTH_DP + WAVEFORM_GAP_DP) / (WAVEFORM_BAR_DP + WAVEFORM_GAP_DP)
// Below this the waveform is left out, so the status and the buttons keep their room.
private const val WAVEFORM_MIN_WIDTH_DP = 48
// The tallest title line the top bar takes (system and in-app text size together), so the title and
// the scenario chip fit its 64dp height.
private const val TOP_BAR_MAX_TITLE_LINE_DP = 44f
private const val WAVEFORM_STEP_MS = 70L

/**
 * Responsive Aegis Live assistant screen:
 * - Wide / Pixel Tablet landscape (`>= 720dp`): 2:3 split (conversation left, live Aegis program right).
 * - Compact / portrait (`< 720dp`): stacked layout (program stage top, conversation bottom).
 *
 * The [AegisLiveSurfaceHost] container is held inside [movableContentOf] so rotating between
 * landscape and portrait preserves the exact running WebView/QuickJS program and active voice call.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AegisLiveScreen(
    isDarkTheme: Boolean,
    initialOrigin: String = LiveClient.EMULATOR_DEV_ORIGIN,
    onToggleTheme: () -> Unit,
    onBack: () -> Unit,
    /** Shows the side menu button in place of Back. */
    onOpenMenu: (() -> Unit)? = null,
    /** The colour the status and navigation bars take while the screen is shown; `null` when it leaves. */
    onSystemBarsColor: (Color?) -> Unit = {},
) {
    val context = LocalContext.current
    val appContext = context.applicationContext
    val configuration = LocalConfiguration.current
    val isChinese = configuration.locales[0].language == "zh"
    val t = remember(isChinese) { { en: String, zh: String -> if (isChinese) zh else en } }

    val micKeepAlive = remember(appContext) { LiveMicKeepAlive(appContext) }
    val phoneSpeech = remember(appContext) { AndroidPhoneSpeech(appContext) }
    val controller = remember(initialOrigin, micKeepAlive) {
        val settings = appContext.getSharedPreferences("aegis_live_settings", android.content.Context.MODE_PRIVATE)
        AegisLiveController(
            initialOrigin = initialOrigin,
            localBackend = { localLiveBackend(appContext, phoneSpeech) },
            savedLocal = { settings.getBoolean("local", true) },
            onLocalSaved = { settings.edit().putBoolean("local", it).apply() },
            savedProvider = { settings.getString("provider", null)?.let { wire -> VoiceProvider.entries.firstOrNull { it.wire == wire } } },
            onProviderSaved = { settings.edit().putString("provider", it.wire).apply() },
            phoneDesk = { inner -> PhoneSpeechDesk(inner, phoneSpeech, context.resources.configuration.locales[0].language == "zh") },
            savedToken = { origin -> LiveTokenStore.read(appContext, origin) },
            onTokenSaved = { origin, token -> LiveTokenStore.write(appContext, origin, token) },
            savedThinking = { appContext.getSharedPreferences("aegis_live_settings", android.content.Context.MODE_PRIVATE).getString("thinking", null) },
            onThinkingSaved = { level ->
                appContext.getSharedPreferences("aegis_live_settings", android.content.Context.MODE_PRIVATE).edit().putString("thinking", level).apply()
            },
            savedSceneScripts = { settings.getBoolean("sceneScripts", false) },
            onSceneScriptsSaved = { settings.edit().putBoolean("sceneScripts", it).apply() },
            isChinese = { context.resources.configuration.locales[0].language == "zh" },
            micKeepAlive = micKeepAlive,
            logWarning = { message -> android.util.Log.w("AegisLive", message) },
            voiceFactories = mapOf(
                VoiceProvider.OPENAI to { options -> OpenAiVoice(appContext, options, micKeepAlive) },
                VoiceProvider.GEMINI to { options -> GeminiVoice(options, micKeepAlive = micKeepAlive) },
                VoiceProvider.DEEPSEEK to { options -> DeepSeekVoice(options, micKeepAlive) },
                VoiceProvider.DEVICE to { options -> DeepSeekVoice(options, micKeepAlive, VoiceProvider.DEVICE) },
            ),
        )
    }

    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner, controller) {
        if (lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) {
            controller.onHostForegrounded()
        } else {
            controller.onHostBackgrounded()
        }
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START -> controller.onHostForegrounded()
                Lifecycle.Event.ON_STOP -> controller.onHostBackgrounded()
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    var latestDark by remember { mutableStateOf(isDarkTheme) }
    latestDark = isDarkTheme
    // The appearance of the screen and the program: a theme preset (null gives both the screen's own
    // warm palette, LiveDefaultTheme) and a text size.
    var programThemeId by rememberSaveable { mutableStateOf<String?>(null) }
    var programTextScale by rememberSaveable { mutableStateOf(1f) }
    // What LiveScreenTheme resolved, with the system's bold text, contrast and reduced motion.
    var latestLook by remember { mutableStateOf<LiveLook?>(null) }

    val surfaceHost = remember(controller) {
        AegisLiveSurfaceHost(
            context = context,
            environmentProvider = {
                // LiveScreenTheme sets latestLook in the same composition that starts the controller,
                // so a program never asks before it; the fallback only keeps that from being a crash.
                val look = latestLook ?: liveLook(liveResolvedAppearance(programThemeId, latestDark), programTextScale) { sp ->
                    AegisAppearance.spToCssPx(context.resources.displayMetrics, sp.toFloat()).toDouble()
                }
                AegisEnvironment(
                    theme = if (latestDark) "dark" else "light",
                    locale = if (context.resources.configuration.locales[0].language == "zh") "zh-CN" else "en",
                    reducedMotion = look.reducedMotion,
                    appearance = look.program,
                )
            },
            onEvent = controller::onSurfaceEvent,
            onStatus = controller::onSurfaceStatus,
            logWarning = { message -> android.util.Log.w("AegisLive", message) },
        )
    }

    DisposableEffect(controller, surfaceHost) {
        val adapter = object : LiveProgramSurface {
            override val jobId: String? get() = surfaceHost.jobId
            override fun show(artifact: LiveArtifact) = surfaceHost.show(artifact)
            override fun setInput(name: String, value: JsonElement): Boolean = surfaceHost.setInput(name, value)
            override fun clear() = surfaceHost.clear()
        }
        controller.attachSurface(adapter)
        controller.start()
        onDispose {
            // dispose() first: it releases the program still on the surface, which detaching would skip.
            controller.dispose()
            controller.attachSurface(null)
        }
    }

    val state by controller.ui.collectAsState()
    var settingsOpen by rememberSaveable { mutableStateOf(false) }
    // The service refused the token: open the settings, where it is entered.
    LaunchedEffect(state.tokenRejected) {
        if (state.tokenRejected) settingsOpen = true
    }

    val micPermissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission(),
    ) { granted ->
        if (granted) {
            controller.startVoice()
        }
    }

    val requestVoiceToggle = {
        if (state.voiceLive) {
            controller.stopVoice()
        } else {
            val hasPermission = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.RECORD_AUDIO,
            ) == PackageManager.PERMISSION_GRANTED
            if (hasPermission) {
                controller.startVoice()
            } else {
                micPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
            }
        }
    }

    // Keep the exact AndroidView instance alive across landscape <-> portrait layout swaps.
    val movableProgramStage = remember(surfaceHost) {
        movableContentOf { modifier: Modifier, hasProgram: Boolean, banner: LiveBanner?, placeholder: String ->
            ProgramStagePane(
                surfaceHost = surfaceHost,
                hasProgram = hasProgram,
                banner = banner,
                placeholder = placeholder,
                modifier = modifier,
            )
        }
    }

    BackHandler(onBack = onBack)

    // The chosen theme and text size apply to this screen too, not only to the program.
    LiveScreenTheme(programThemeId, programTextScale, isDarkTheme) { look ->
        latestLook = look
        // A new theme, text size, light/dark or system setting (bold text, contrast) redraws the
        // running program in place. The surface host admits only the packaged `aegis-quickjs-ui`
        // runtime, which takes a new theme without restarting.
        LaunchedEffect(surfaceHost, look) {
            surfaceHost.updateEnvironment()
        }
        // The system bars take the page's colour, so the screen reaches the edges in one colour.
        val pageColor = MaterialTheme.colorScheme.background
        DisposableEffect(pageColor) {
            onSystemBarsColor(pageColor)
            onDispose { onSystemBarsColor(null) }
        }
        // The top bar's height is fixed: past TOP_BAR_MAX_TITLE_LINE_DP its text stops growing with
        // the in-app size, counting the system font size too.
        val screenDensity = LocalDensity.current
        val systemDensity = (screenDensity as? CurvedTextDensity)?.base ?: screenDensity
        val titleLine = MaterialTheme.typography.titleLarge.lineHeight
        val topBarScale = topBarTextScale(
            titleLineDp = with(screenDensity) { titleLine.toDp() }.value,
            systemLineDp = with(systemDensity) { titleLine.toDp() }.value,
            maxLineDp = TOP_BAR_MAX_TITLE_LINE_DP,
        )
        Scaffold(
            topBar = {
                LiveTextShrink(topBarScale) {
                    TopAppBar(
                        title = {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                Text(
                                    text = "Aegis",
                                    style = MaterialTheme.typography.titleLarge,
                                    fontWeight = FontWeight.SemiBold,
                                    maxLines = 1,
                                )
                                // Takes what the title leaves and shortens the scenario's name to fit.
                                if (!state.local) {
                                    ProfileChip(
                                        state = state,
                                        t = t,
                                        onChooseProfile = controller::chooseProfile,
                                        modifier = Modifier.weight(1f, fill = false),
                                    )
                                }
                            }
                        },
                        navigationIcon = {
                            if (onOpenMenu != null) {
                                IconButton(onClick = onOpenMenu, modifier = Modifier.testTag("open-menu")) {
                                    Icon(Lucide.Menu, contentDescription = t("Menu", "菜单"), modifier = Modifier.size(22.dp))
                                }
                            } else {
                                IconButton(onClick = onBack) {
                                    Icon(Lucide.ArrowLeft, contentDescription = t("Back", "返回"), modifier = Modifier.size(22.dp))
                                }
                            }
                        },
                        actions = {
                            IconButton(onClick = onToggleTheme) {
                                Icon(
                                    if (isDarkTheme) Lucide.Sun else Lucide.Moon,
                                    contentDescription = if (isDarkTheme) t("Light mode", "浅色模式") else t("Dark mode", "深色模式"),
                                    modifier = Modifier.size(22.dp),
                                )
                            }
                            IconButton(onClick = { settingsOpen = true }) {
                                Icon(Lucide.Settings, contentDescription = t("Settings", "设置"), modifier = Modifier.size(22.dp))
                            }
                        },
                        colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
                    )
                }
            },
            containerColor = MaterialTheme.colorScheme.background,
            contentWindowInsets = WindowInsets(0),
        ) { innerPadding ->
            BoxWithConstraints(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(innerPadding),
            ) {
                val isWide = maxWidth >= WIDE_BREAKPOINT_DP.dp && maxWidth >= maxHeight
                val stagePlaceholder = t(
                    "What the assistant makes appears here.",
                    "助手做出来的界面会出现在这里。",
                )
                // The agent has the request: say so on the stage at once, instead of only once it starts
                // drawing (it may first think or look something up for a few seconds). Until it starts
                // drawing it may also answer in words only, so this says it is working.
                val stageBanner = state.banner
                    ?: if (state.handedOff) LiveBanner(t("Working on it…", "正在处理……"), bad = false) else null
                val conversationInsets = WindowInsets.ime.union(WindowInsets.navigationBars)

                if (isWide) {
                    // 2:3, so the program gets the larger side.
                    Row(modifier = Modifier.fillMaxSize()) {
                        ConversationPane(
                            state = state,
                            t = t,
                            onUpdateText = controller::updateText,
                            onSend = controller::sendTyped,
                            onToggleVoice = requestVoiceToggle,
                            onRetryVoice = requestVoiceToggle,
                            onMuteVoice = controller::setMuted,
                            voiceLevels = controller::voiceLevels,
                            dark = isDarkTheme,
                            modifier = Modifier
                                .weight(2f)
                                .fillMaxHeight()
                                .windowInsetsPadding(conversationInsets),
                        )
                        movableProgramStage(
                            Modifier
                                .weight(3f)
                                .fillMaxHeight()
                                .navigationBarsPadding()
                                .padding(start = 4.dp, end = 20.dp, top = 4.dp, bottom = 20.dp),
                            state.hasProgram,
                            stageBanner,
                            stagePlaceholder,
                        )
                    }
                } else {
                    Column(modifier = Modifier.fillMaxSize()) {
                        val stageModifier = if (state.hasProgram || stageBanner != null) {
                            Modifier.fillMaxWidth().weight(1.15f)
                        } else {
                            Modifier.fillMaxWidth().height(132.dp)
                        }
                        movableProgramStage(
                            stageModifier.padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 8.dp),
                            state.hasProgram,
                            stageBanner,
                            stagePlaceholder,
                        )
                        ConversationPane(
                            state = state,
                            t = t,
                            onUpdateText = controller::updateText,
                            onSend = controller::sendTyped,
                            onToggleVoice = requestVoiceToggle,
                            onRetryVoice = requestVoiceToggle,
                            onMuteVoice = controller::setMuted,
                            voiceLevels = controller::voiceLevels,
                            dark = isDarkTheme,
                            modifier = Modifier
                                .fillMaxWidth()
                                .weight(1f)
                                .windowInsetsPadding(conversationInsets),
                        )
                    }
                }
            }
        }

        if (settingsOpen) {
            val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
            // Kept out here: a new text size rebuilds the sheet's content, which must not scroll it back up.
            val settingsScroll = rememberScrollState()
            ModalBottomSheet(
                onDismissRequest = { settingsOpen = false },
                sheetState = sheetState,
            ) {
                // The sheet is its own window with the system's density: apply the text size again.
                LiveWindowTextScale {
                    AegisLiveSettingsSheet(
                        scroll = settingsScroll,
                        state = state,
                        t = t,
                        onClose = { settingsOpen = false },
                        onUseLocal = controller::useLocal,
                        onUseService = controller::useService,
                        onSwitchLocal = { controller.switchSource(local = it) },
                        onSwitchWeb = { controller.switchSource(web = it) },
                        onSelectThinking = controller::chooseThinking,
                        onSwitchSceneScripts = controller::chooseSceneScripts,
                        onUpdateKnowledge = controller::updateKnowledge,
                        onSaveKnowledge = controller::saveKnowledge,
                        onSelectProvider = controller::selectProvider,
                        programThemeId = programThemeId,
                        programTextScale = programTextScale,
                        onSelectProgramTheme = { programThemeId = it },
                        onSelectProgramTextScale = { programTextScale = it },
                    )
                    }
            }
        }
    }
}

@Composable
private fun ProfileChip(
    state: AegisLiveUiState,
    t: (String, String) -> String,
    onChooseProfile: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    if (state.profiles.isEmpty()) return
    val name = state.activeProfile?.name ?: t("Scenario", "场景")
    ChoiceButton(
        options = state.profiles,
        selected = state.activeProfile,
        current = name,
        name = { it.name },
        description = t("Scenario: $name", "场景：$name"),
        onSelect = { onChooseProfile(it.id) },
        // A call keeps its scenario; it can change once the call ends.
        unavailable = if (state.voiceLive) t("Can't change during a call", "通话中不能更换") else null,
        modifier = modifier,
    )
}

/**
 * A pill button showing [current] that opens a menu of [options], the [selected] one checked. The
 * button's text shortens to fit the width it is given.
 *
 * With [unavailable] set it cannot be opened, but [current] stays fully readable (Material would
 * draw a disabled button at 38 % opacity); screen readers hear it as disabled, with [unavailable]
 * as the reason.
 */
@Composable
private fun <T> ChoiceButton(
    options: List<T>,
    selected: T?,
    current: String,
    name: (T) -> String,
    description: String,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
    unavailable: String? = null,
) {
    var open by remember { mutableStateOf(false) }
    Box(modifier) {
        OutlinedButton(
            onClick = { open = true },
            enabled = unavailable == null,
            shape = RoundedCornerShape(999.dp),
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
            contentPadding = PaddingValues(start = 16.dp, end = 12.dp, top = 6.dp, bottom = 6.dp),
            colors = ButtonDefaults.outlinedButtonColors(
                contentColor = MaterialTheme.colorScheme.onSurface,
                disabledContentColor = MaterialTheme.colorScheme.onSurfaceVariant,
            ),
            modifier = Modifier.semantics {
                contentDescription = description
                if (unavailable != null) stateDescription = unavailable
            },
        ) {
            Text(
                text = current,
                style = MaterialTheme.typography.bodyMedium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
            Spacer(Modifier.width(6.dp))
            Icon(Lucide.ChevronDown, contentDescription = null, modifier = Modifier.size(16.dp))
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            // The menu is its own window with the system's density: apply the screen's text size again.
            LiveWindowTextScale {
                options.forEach { option ->
                    DropdownMenuItem(
                        text = { Text(name(option)) },
                        trailingIcon = if (option == selected) {
                            { Icon(Lucide.Check, contentDescription = null, modifier = Modifier.size(18.dp)) }
                        } else {
                            null
                        },
                        onClick = {
                            open = false
                            onSelect(option)
                        },
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ConversationPane(
    state: AegisLiveUiState,
    t: (String, String) -> String,
    onUpdateText: (String) -> Unit,
    onSend: () -> Unit,
    onToggleVoice: () -> Unit,
    onRetryVoice: () -> Unit,
    onMuteVoice: (Boolean) -> Unit,
    voiceLevels: () -> VoiceLevels?,
    dark: Boolean,
    modifier: Modifier = Modifier,
) {
    val listState = rememberLazyListState()
    val lastTextLen = state.lines.lastOrNull()?.text?.length ?: 0
    LaunchedEffect(state.lines.size, lastTextLen) {
        if (state.lines.isNotEmpty()) {
            listState.animateScrollToItem(state.lines.lastIndex)
        }
    }

    Column(modifier = modifier) {
        LazyColumn(
            state = listState,
            modifier = Modifier.weight(1f).fillMaxWidth(),
            contentPadding = PaddingValues(horizontal = 24.dp, vertical = 20.dp),
            verticalArrangement = Arrangement.spacedBy(18.dp),
        ) {
            state.problem?.let { problem ->
                item(key = "problem") {
                    Surface(
                        shape = RoundedCornerShape(16.dp),
                        color = MaterialTheme.colorScheme.errorContainer,
                    ) {
                        Text(
                            text = problem,
                            color = MaterialTheme.colorScheme.onErrorContainer,
                            style = MaterialTheme.typography.bodyMedium,
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                        )
                    }
                }
            }

            if (state.lines.isEmpty() && state.problem == null) {
                item(key = "empty") {
                    Column(
                        modifier = Modifier.padding(top = 8.dp),
                        verticalArrangement = Arrangement.spacedBy(16.dp),
                    ) {
                        Text(
                            text = state.activeProfile?.description
                                ?: t(
                                    "Ask for something you want to see. It appears on the right.",
                                    "说一句想看的东西，界面会出现在右边。",
                                ),
                            style = MaterialTheme.typography.bodyLarge,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        val starters = state.activeProfile?.starters.orEmpty()
                        if (starters.isNotEmpty()) {
                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                starters.forEach { starter ->
                                    OutlinedButton(
                                        onClick = { onUpdateText(starter) },
                                        shape = RoundedCornerShape(999.dp),
                                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
                                        colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.onSurface),
                                        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                                    ) {
                                        Text(
                                            text = starter,
                                            style = MaterialTheme.typography.bodyMedium,
                                            maxLines = 2,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }

            items(state.lines, key = { it.id }) { line ->
                ChatLineView(line = line, t = t)
            }
        }

        if (state.voiceLive) {
            VoiceBarRow(
                state = state.voiceState,
                muted = state.muted,
                t = t,
                levels = voiceLevels,
                dark = dark,
                onMute = onMuteVoice,
                onEnd = onToggleVoice,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 6.dp),
            )
        } else if (state.voiceState == VoiceState.ERROR) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = MaterialTheme.colorScheme.errorContainer,
                    modifier = Modifier.weight(1f),
                ) {
                    val detail = state.voiceDetail
                    Text(
                        text = if (detail.isNotBlank()) t("Voice stopped: $detail", "语音中断：$detail")
                        else t("Voice stopped.", "语音中断了。"),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onErrorContainer,
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                    )
                }
                OutlinedButton(
                    onClick = onRetryVoice,
                    enabled = state.session.isNotBlank(),
                    shape = RoundedCornerShape(999.dp),
                ) {
                    Text(t("Try again", "再试一次"))
                }
            }
        }

        ComposerCard(
            state = state,
            t = t,
            onUpdateText = onUpdateText,
            onSend = onSend,
            onToggleVoice = onToggleVoice,
            modifier = Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, top = 6.dp, bottom = 20.dp),
        )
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
        ChatRole.USER -> Row(
            modifier = Modifier.fillMaxWidth().padding(start = 48.dp),
            horizontalArrangement = Arrangement.End,
        ) {
            Surface(
                shape = RoundedCornerShape(topStart = 22.dp, topEnd = 22.dp, bottomEnd = 6.dp, bottomStart = 22.dp),
                color = MaterialTheme.colorScheme.primaryContainer,
                contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                modifier = spoken,
            ) {
                Text(
                    text = line.text,
                    style = MaterialTheme.typography.bodyLarge,
                    modifier = Modifier.padding(horizontal = 18.dp, vertical = 12.dp),
                )
            }
        }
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
    /** Whether the screen is in dark mode, which picks the bar's style. */
    dark: Boolean,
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

    // Light themes: a solid bar in the theme's action colour. Dark themes: a raised dark bar with the
    // waveform in the action colour, so the bar does not glare.
    val scheme = MaterialTheme.colorScheme
    val barColor = if (dark) scheme.surfaceContainerHigh else scheme.primary
    val inkColor = if (dark) scheme.onSurface else scheme.onPrimary
    val waveColor = if (dark) scheme.primary else scheme.onPrimary

    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(30.dp),
        color = barColor,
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
                                2 -> waveColor
                                1 -> waveColor.copy(alpha = 0.7f)
                                else -> waveColor.copy(alpha = 0.35f)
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

@Composable
private fun ComposerCard(
    state: AegisLiveUiState,
    t: (String, String) -> String,
    onUpdateText: (String) -> Unit,
    onSend: () -> Unit,
    onToggleVoice: () -> Unit,
    modifier: Modifier = Modifier,
) {
    var shiftHeld by remember { mutableStateOf(false) }
    val example = state.activeProfile?.starters?.firstOrNull().orEmpty()
    val placeholder = if (state.lines.isEmpty() && example.isNotEmpty()) example
    else t("Ask for something you want to see", "说一句想看的东西")
    val trySend = {
        if (state.text.isNotBlank() && state.session.isNotBlank()) onSend()
    }

    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(30.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column {
            // On its own line above the field, so the field keeps its width at any text size.
            if (state.waiting > 0) {
                Text(
                    text = t("Working on it…", "正在处理……"),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(start = 22.dp, end = 22.dp, top = 12.dp),
                )
            }
            Row(
                modifier = Modifier.padding(start = 22.dp, end = 8.dp, top = 8.dp, bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 48.dp, max = 160.dp)
                        .padding(vertical = 4.dp),
                    contentAlignment = Alignment.CenterStart,
                ) {
                    if (state.text.isEmpty()) {
                        Text(
                            text = placeholder,
                            style = MaterialTheme.typography.bodyLarge,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    BasicTextField(
                        value = state.text,
                        onValueChange = { next ->
                            if (!shiftHeld && isBareNewlineInsertion(state.text, next)) {
                                trySend()
                            } else {
                                onUpdateText(next)
                            }
                        },
                        textStyle = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface),
                        cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                        keyboardActions = KeyboardActions(onSend = { trySend() }),
                        modifier = Modifier
                            .fillMaxWidth()
                            .semantics { contentDescription = t("Ask the assistant", "向助手提问") }
                            .onPreviewKeyEvent { keyEvent ->
                                val nativeCode = keyEvent.nativeKeyEvent.keyCode
                                if (nativeCode == android.view.KeyEvent.KEYCODE_SHIFT_LEFT ||
                                    nativeCode == android.view.KeyEvent.KEYCODE_SHIFT_RIGHT
                                ) {
                                    shiftHeld = keyEvent.type == KeyEventType.KeyDown
                                }
                                val isEnter = keyEvent.key == Key.Enter ||
                                    keyEvent.key == Key.NumPadEnter ||
                                    nativeCode == android.view.KeyEvent.KEYCODE_ENTER ||
                                    nativeCode == android.view.KeyEvent.KEYCODE_NUMPAD_ENTER
                                if (isEnter && !keyEvent.isShiftPressed && !shiftHeld) {
                                    if (keyEvent.type == KeyEventType.KeyDown) trySend()
                                    true
                                } else {
                                    false
                                }
                            },
                    )
                }

                // During a call the voice bar above holds the controls; here only the way to start one.
                if (state.availableProviders.isNotEmpty() && !state.voiceLive) {
                    IconButton(
                        onClick = onToggleVoice,
                        enabled = state.session.isNotBlank(),
                        modifier = Modifier.size(48.dp),
                    ) {
                        Icon(Lucide.Mic, contentDescription = t("Talk instead of typing", "用语音说"), modifier = Modifier.size(22.dp))
                    }
                }

                val canSend = state.text.isNotBlank() && state.session.isNotBlank()
                FilledIconButton(
                    onClick = onSend,
                    enabled = canSend,
                    colors = IconButtonDefaults.filledIconButtonColors(
                        containerColor = MaterialTheme.colorScheme.primary,
                        contentColor = MaterialTheme.colorScheme.onPrimary,
                    ),
                    modifier = Modifier.size(48.dp),
                ) {
                    Icon(Lucide.Send, contentDescription = t("Send", "发送"), modifier = Modifier.size(20.dp))
                }
            }
        }
    }
}

/** The program straight on the page: it draws its own card, so a second frame around it would only nest boxes. */
@Composable
private fun ProgramStagePane(
    surfaceHost: AegisLiveSurfaceHost,
    hasProgram: Boolean,
    banner: LiveBanner?,
    placeholder: String,
    modifier: Modifier = Modifier,
) {
    Box(modifier = modifier) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            banner?.let { current ->
                Surface(
                    shape = RoundedCornerShape(999.dp),
                    color = if (current.bad) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.primaryContainer,
                    contentColor = if (current.bad) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onPrimaryContainer,
                    modifier = Modifier.padding(top = 4.dp),
                ) {
                    Text(
                        text = current.text,
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                    )
                }
            }

            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .wrapContentHeight()
                    .clip(RoundedCornerShape(18.dp))
                    .then(if (hasProgram) Modifier else Modifier.heightIn(min = 96.dp)),
                contentAlignment = Alignment.Center,
            ) {
                AndroidView(
                    factory = {
                        (surfaceHost.container.parent as? ViewGroup)?.removeView(surfaceHost.container)
                        surfaceHost.container
                    },
                    modifier = Modifier.fillMaxWidth().wrapContentHeight(),
                )
                if (!hasProgram && banner == null) {
                    Text(
                        text = placeholder,
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(horizontal = 24.dp, vertical = 32.dp),
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
/** The name a voice goes by in settings. */
private fun voiceName(provider: VoiceProvider, t: (String, String) -> String): String =
    if (provider == VoiceProvider.DEVICE) t("Phone speech", "手机语音") else provider.label

/**
 * Settings as Chat settings show them: edits wait for Save. Where conversations run (this phone
 * or the Playground service), the model for the phone or the service's address and token, and the
 * voice, one choice for both places. Knowledge and appearance apply at once.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AegisLiveSettingsSheet(
    scroll: ScrollState,
    state: AegisLiveUiState,
    t: (String, String) -> String,
    onClose: () -> Unit,
    onUseLocal: () -> Unit,
    onUseService: (origin: String, token: String) -> Unit,
    onSwitchLocal: (Boolean) -> Unit,
    onSwitchWeb: (Boolean) -> Unit,
    onSelectThinking: (String?) -> Unit,
    onSwitchSceneScripts: (Boolean) -> Unit,
    onUpdateKnowledge: (String) -> Unit,
    onSaveKnowledge: () -> Unit,
    onSelectProvider: (VoiceProvider) -> Unit,
    programThemeId: String?,
    programTextScale: Float,
    onSelectProgramTheme: (String?) -> Unit,
    onSelectProgramTextScale: (Float) -> Unit,
) {
    val context = LocalContext.current
    var draftLocal by remember { mutableStateOf(state.local) }
    var draftUrl by remember { mutableStateOf(ChatModelStore.baseUrl(context)) }
    var draftKey by remember { mutableStateOf(ChatModelStore.key(context, ChatModelStore.baseUrl(context))) }
    var draftModel by remember { mutableStateOf(ChatModelStore.model(context)) }
    var draftOrigin by remember { mutableStateOf(if (state.origin == LiveClient.EMULATOR_DEV_ORIGIN) "" else state.origin) }
    var draftToken by remember { mutableStateOf(state.token) }
    var draftThinking by remember { mutableStateOf(state.thinking) }
    var draftSceneScripts by remember { mutableStateOf(state.sceneScripts) }
    var draftVoice by remember { mutableStateOf(state.provider) }
    // A blank address is this computer's development service, as the emulator reaches it.
    val origin = draftOrigin.trim().ifEmpty { LiveClient.EMULATOR_DEV_ORIGIN }
    val valid = if (draftLocal) {
        ChatEndpoint.of(draftUrl, draftModel, draftKey) != null && runsOnPhone(draftVoice)
    } else {
        usableOrigin(origin) != null && (draftToken.isBlank() || !LiveClient.usableToken(draftToken).isNullOrEmpty())
    }
    fun save() {
        if (draftLocal) {
            ChatModelStore.save(context, draftUrl, draftKey, draftModel)
            onUseLocal()
        } else {
            onUseService(origin, draftToken)
            if (draftThinking != state.thinking) onSelectThinking(draftThinking)
        }
        onSwitchSceneScripts(draftSceneScripts)
        onSelectProvider(draftVoice)
        onClose()
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .verticalScroll(scroll)
            .padding(horizontal = 20.dp)
            .padding(bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(18.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
            TextButton(onClick = onClose) { Text(t("Cancel", "取消")) }
            Text(
                text = t("Settings", "设置"),
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                textAlign = TextAlign.Center,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = ::save, enabled = valid, modifier = Modifier.testTag("aegis-settings-save")) {
                Text(t("Save", "保存"), fontWeight = FontWeight.SemiBold)
            }
        }

        if (state.canRunLocally) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(t("Runs on", "运行在"), style = MaterialTheme.typography.titleSmall)
                SingleChoiceSegmentedButtonRow(modifier = Modifier.fillMaxWidth()) {
                    listOf(true, false).forEachIndexed { index, local ->
                        SegmentedButton(
                            selected = draftLocal == local,
                            onClick = { draftLocal = local },
                            shape = SegmentedButtonDefaults.itemShape(index = index, count = 2),
                            modifier = Modifier.testTag(if (local) "aegis-runs-local" else "aegis-runs-service"),
                        ) { Text(if (local) t("This phone", "本机") else t("Playground service", "Playground 服务"), maxLines = 1) }
                    }
                }
            }
        }

        if (draftLocal) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(t("Model", "模型"), style = MaterialTheme.typography.titleSmall)
                ChatModelFields(
                    url = draftUrl,
                    key = draftKey,
                    model = draftModel,
                    onUrl = { draftUrl = it },
                    onKey = { draftKey = it },
                    onModel = { draftModel = it },
                    t = t,
                )
                Text(
                    text = t("Any OpenAI-compatible model. It writes each screen on this phone; the key stays on this phone.", "任何兼容 OpenAI 接口的模型。界面由它在手机上生成，key 只保存在本机。"),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(t("Service", "服务"), style = MaterialTheme.typography.titleSmall)
                OutlinedTextField(
                    value = draftOrigin,
                    onValueChange = { draftOrigin = it },
                    singleLine = true,
                    label = { Text(t("Address", "地址")) },
                    placeholder = { Text(LiveClient.EMULATOR_DEV_ORIGIN) },
                    modifier = Modifier.fillMaxWidth().testTag("aegis-service-origin"),
                )
                OutlinedTextField(
                    value = draftToken,
                    onValueChange = { draftToken = it },
                    singleLine = true,
                    visualTransformation = PasswordVisualTransformation(),
                    label = { Text(t("Token", "口令")) },
                    modifier = Modifier.fillMaxWidth(),
                )
                Text(
                    text = t("Blank address: ${LiveClient.EMULATOR_DEV_ORIGIN}, this computer's service.", "地址留空即 ${LiveClient.EMULATOR_DEV_ORIGIN}，本机电脑上的服务。"),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                (state.originError ?: state.tokenError ?: if (state.tokenRejected) t("The service did not accept this token.", "服务没有接受这个口令。") else null)?.let { error ->
                    Text(error, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                }
                SettingDropdown(
                    label = t("Thinking", "思考"),
                    options = listOf(null) + THINKING_LEVELS,
                    selected = draftThinking,
                    name = { level ->
                        when (level) {
                            "none" -> t("Off", "关")
                            "low" -> t("Low", "低")
                            "high" -> t("High", "高")
                            else -> t("Model default", "模型默认")
                        }
                    },
                    onSelect = { draftThinking = it },
                )
            }
        }

        Column {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("aegis-scene-scripts")
                    .toggleable(value = draftSceneScripts, role = Role.Switch, onValueChange = { draftSceneScripts = it }),
            ) {
                Text(t("Draw 3D with three.js", "用 three.js 画三维"), style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                Switch(checked = draftSceneScripts, onCheckedChange = null)
            }
            Text(
                text = t("The model writes the code of the 3D scene itself. It runs in a sandbox without network access.", "三维场景的代码由模型自己写，在没有网络的沙箱里运行。"),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }

        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SettingDropdown(
                label = t("Voice", "语音"),
                options = state.voices,
                selected = draftVoice,
                name = { voiceName(it, t) },
                onSelect = { draftVoice = it },
            )
            val footer = when {
                draftLocal && !runsOnPhone(draftVoice) -> t("${voiceName(draftVoice, t)} needs the Playground service. On this phone, choose Phone speech or DeepSeek.", "${voiceName(draftVoice, t)} 需要 Playground 服务。在本机请选手机语音或 DeepSeek。")
                draftVoice == VoiceProvider.DEVICE -> t("Android's own recognition (Android 13 or later) and speech.", "使用 Android 自带的语音识别（需 Android 13 及以上）和朗读。")
                draftVoice == VoiceProvider.DEEPSEEK && draftLocal -> t("Uses the DeepSeek key saved under Model (provider DeepSeek).", "使用模型里为 DeepSeek 保存的 key。")
                else -> null
            }
            footer?.let {
                Text(
                    text = it,
                    style = MaterialTheme.typography.bodySmall,
                    color = if (draftLocal && !runsOnPhone(draftVoice)) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }

        // Knowledge belongs to the service's conversation in use, and changes at once.
        if (!state.local && !draftLocal) {
            HorizontalDivider()
            val editable = !state.renewing
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(t("Knowledge sources", "知识来源"), style = MaterialTheme.typography.titleSmall)
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.fillMaxWidth().clickable(enabled = editable) { onSwitchLocal(!state.sources.local) },
                ) {
                    Checkbox(checked = state.sources.local, enabled = editable, onCheckedChange = onSwitchLocal)
                    Text(t("Local knowledge", "本地知识库"), style = MaterialTheme.typography.bodyMedium)
                }
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.fillMaxWidth().clickable(enabled = editable) { onSwitchWeb(!state.sources.web) },
                ) {
                    Checkbox(checked = state.sources.web, enabled = editable, onCheckedChange = onSwitchWeb)
                    Text(t("Web search", "联网搜索"), style = MaterialTheme.typography.bodyMedium)
                }
                Text(t("Local knowledge document", "本地知识库文档"), style = MaterialTheme.typography.titleSmall)
                OutlinedTextField(
                    value = state.knowledge,
                    onValueChange = onUpdateKnowledge,
                    enabled = editable,
                    minLines = 4,
                    maxLines = 8,
                    textStyle = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    OutlinedButton(onClick = onSaveKnowledge, enabled = state.session.isNotBlank() && editable) {
                        Text(t("Save document", "保存文档"))
                    }
                    if (state.knowledgeNote.isNotBlank()) {
                        Text(state.knowledgeNote, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }

        HorizontalDivider()

        ProgramAppearanceSettings(
            t = t,
            themeId = programThemeId,
            textScale = programTextScale,
            onSelectTheme = onSelectProgramTheme,
            onSelectTextScale = onSelectProgramTextScale,
        )
    }
}

@Composable
private fun ProgramAppearanceSettings(
    t: (String, String) -> String,
    themeId: String?,
    textScale: Float,
    onSelectTheme: (String?) -> Unit,
    onSelectTextScale: (Float) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(t("Appearance", "外观"), style = MaterialTheme.typography.titleSmall)
        SettingDropdown(
            label = t("Theme", "主题"),
            options = listOf<String?>(null) + LIVE_THEME_IDS,
            selected = themeId,
            name = { id -> if (id == null) t("Default", "默认") else liveThemeName(id, t) },
            onSelect = onSelectTheme,
        )
        SettingDropdown(
            label = t("Text size", "字号"),
            options = LIVE_TEXT_SCALES,
            selected = textScale,
            name = { "${it}×".replace(".0×", "×") },
            onSelect = onSelectTextScale,
        )
    }
}

/** A preset's name for people; a preset added to the SDK later shows its ID until it gets one here. */
private fun liveThemeName(id: String, t: (String, String) -> String): String = when (id) {
    "neutral" -> t("Neutral", "中性")
    "editorial" -> t("Editorial", "编辑风格")
    "minimal" -> t("Minimal", "极简")
    "system" -> t("System", "系统风格")
    "m3" -> t("Material 3", "Material 3")
    "companion" -> t("Companion", "陪伴")
    else -> id
}

/** One setting on a row: its name, and a button showing the current choice that opens the others. */
@Composable
private fun <T> SettingDropdown(
    label: String,
    options: List<T>,
    selected: T,
    name: (T) -> String,
    onSelect: (T) -> Unit,
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(label, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
        ChoiceButton(
            options = options,
            selected = selected,
            current = name(selected),
            name = name,
            description = "$label: ${name(selected)}",
            onSelect = onSelect,
            modifier = Modifier.weight(1f, fill = false),
        )
    }
}

/**
 * True when [after] differs from [before] only by inserting a single `'\n'` character (e.g. an
 * IME or `adb input keyevent 66` committing Enter without Shift). Multi-line pastes return false.
 */
internal fun isBareNewlineInsertion(before: String, after: String): Boolean {
    if (after.length != before.length + 1) return false
    var i = 0
    while (i < before.length && before[i] == after[i]) i++
    return after[i] == '\n' && after.substring(i + 1) == before.substring(i)
}
