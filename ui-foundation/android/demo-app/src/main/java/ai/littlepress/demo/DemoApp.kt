package ai.littlepress.demo

import ai.littlepress.demo.live.AegisLiveScreen
import ai.littlepress.demo.live.AegisSession
import ai.littlepress.sdk.aegis.AegisPrewarm
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.Surface
import androidx.compose.material3.rememberDrawerState
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.launch

/** What the launch intent asks to open (see `MainActivity`). */
internal class DemoLaunch(val section: DemoSection, val example: ExampleRef?, val scrollTestCards: Int, val liveOrigin: String)

/** Screens for whoever works on the SDK, opened from the end of the settings. */
private enum class DeveloperPage { STUDIO, SCROLL_TEST }

/** How many programs the scroll test shows at least, when the intent names no number. */
private const val SCROLL_TEST_CARDS = 12

/** The whole app: its look, the side menu, and the section on screen. */
@Composable
internal fun DemoApp(launch: DemoLaunch) {
    val context = LocalContext.current
    val preferences = remember { DemoPreferences(context) }
    var look by remember { mutableStateOf(preferences.look) }
    val dark = when (look.mode) {
        ThemeMode.DARK -> true
        ThemeMode.LIGHT -> false
        ThemeMode.SYSTEM -> isSystemInDarkTheme()
    }
    DemoTheme(look, dark) {
        DemoSystemBars(MaterialTheme.colorScheme.background)
        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            DemoNavigator(launch, preferences, look) { look = it; preferences.look = it }
        }
    }
}

/**
 * The three sections behind the side menu. What each one holds belongs here, not to its screen: the
 * chat, the Aegis session with its running program, and (through the saveable state holder) list
 * positions, typed words and the open example. So a section is found again as it was left.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DemoNavigator(launch: DemoLaunch, preferences: DemoPreferences, look: DemoLook, onLook: (DemoLook) -> Unit) {
    val context = LocalContext.current
    val appContext = context.applicationContext
    val t = demoText()
    val scope = rememberCoroutineScope()
    val examples = remember { runCatching { Examples.load(appContext) } }
    var section by rememberSaveable { mutableStateOf(launch.section) }
    var openExample by rememberSaveable { mutableStateOf(launch.example?.toString()) }
    // An example opened from Chat or Aegis goes back there, not to the list it was never opened from.
    var exampleFrom by rememberSaveable { mutableStateOf<DemoSection?>(null) }
    var developerPage by rememberSaveable { mutableStateOf(if (launch.scrollTestCards > 0) DeveloperPage.SCROLL_TEST else null) }
    var settingsOpen by rememberSaveable { mutableStateOf(false) }
    var showDetails by remember { mutableStateOf(preferences.showDetails) }
    val drawer = rememberDrawerState(DrawerValue.Closed)
    val sections = rememberSaveableStateHolder()

    // The model as last saved; a new version is read after Save.
    var savedVersion by remember { mutableIntStateOf(0) }
    val chatModel = remember(savedVersion) { savedChatConfiguration(context) }
    val hasModel = remember(savedVersion) { ChatModelStore.endpoint(context) != null }

    val conversation = remember { ChatConversation(scope) { ChatChecker.get(context) } }
    DisposableEffect(conversation) { onDispose { conversation.stop() } }

    // Made on the first visit, or by the settings, which show where its conversation runs.
    var aegis by remember { mutableStateOf<AegisSession?>(null) }
    val programLook = checkNotNull(LocalProgramLook.current) { "DemoTheme provides the programs' look" }
    fun aegisSession(): AegisSession = aegis ?: AegisSession(context, launch.liveOrigin, programLook).also { aegis = it }
    if (section == DemoSection.AEGIS || settingsOpen) remember { aegisSession() }
    SideEffect { aegis?.look = programLook }
    DisposableEffect(Unit) { onDispose { aegis?.dispose() } }

    // The first program of the example runtime starts from a prepared container.
    DisposableEffect(Unit) {
        runCatching { prepareDemoPrograms(appContext) }
        onDispose { AegisPrewarm.release() }
    }

    val focus = LocalFocusManager.current
    val openMenu: () -> Unit = {
        // The keyboard would cover the bottom of the menu, where the settings are.
        focus.clearFocus()
        scope.launch { drawer.open() }
    }
    fun choose(next: DemoSection) {
        section = next
        exampleFrom = null
        scope.launch { drawer.close() }
    }
    fun openProgram(id: String) {
        exampleFrom = section
        openExample = ExampleRef(ExampleKind.PROGRAM, id).toString()
        section = DemoSection.EXAMPLES
    }

    // Under every screen, so the running program stays on a window whichever one is shown.
    aegis?.let { session -> AndroidView({ session.surface.parking }, Modifier.requiredSize(0.dp)) }

    // Landscape puts the camera cutout, and three-button navigation, at the sides of the screen.
    val screen = Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal))

    when (developerPage) {
        DeveloperPage.STUDIO -> return Box(screen) { StudioScreen { developerPage = null } }
        DeveloperPage.SCROLL_TEST -> return Box(screen) { AegisUiScreen(maxOf(launch.scrollTestCards, SCROLL_TEST_CARDS)) { developerPage = null } }
        null -> Unit
    }

    // The menu opens from each section's button; swiping is left to the content (programs draw and
    // drag) and only closes an open menu.
    ModalNavigationDrawer(
        drawerState = drawer,
        gesturesEnabled = drawer.isOpen,
        drawerContent = {
            DemoMenu(section, onChoose = ::choose) {
                settingsOpen = true
                scope.launch { drawer.close() }
            }
        },
    ) {
        BackHandler(enabled = section == DemoSection.EXAMPLES && !drawer.isOpen) { section = DemoSection.CHAT }
        Box(screen) {
            sections.SaveableStateProvider(section.name) {
                val programs = examples.getOrNull()?.index?.programs.orEmpty()
                val connect = { settingsOpen = true }
                val allExamples = { openExample = null; section = DemoSection.EXAMPLES }
                when (section) {
                    DemoSection.CHAT -> ChatScreen(conversation, chatModel, programs, showDetails, openMenu, connect, ::openProgram, allExamples)
                    DemoSection.AEGIS -> aegis?.let { session ->
                        val live by session.controller.ui.collectAsState()
                        AegisLiveScreen(session, connected = !live.local || hasModel, programs, drawer.isOpen, openMenu, connect, ::openProgram, allExamples) { section = DemoSection.CHAT }
                    }
                    DemoSection.EXAMPLES -> examples.fold(
                        onSuccess = { loaded ->
                            val ref = ExampleRef.parse(openExample)
                            if (ref == null) {
                                ExamplesScreen(loaded, TopBarButton.Menu(openMenu)) { openExample = it.toString() }
                            } else {
                                ExampleScreen(loaded, ref, showDetails, onOpen = { openExample = it.toString() }) {
                                    openExample = null
                                    exampleFrom?.let { section = it }
                                    exampleFrom = null
                                }
                            }
                        },
                        onFailure = { ExamplePage { ProblemCard(it.message ?: t("The examples could not be read.", "无法读取案例。")) } },
                    )
                }
            }
        }
        BackHandler(enabled = drawer.isOpen) { scope.launch { drawer.close() } }
    }

    aegis?.let { session ->
        val live by session.controller.ui.collectAsState()
        // The service refused the token: open the settings, where it is entered.
        LaunchedEffect(live.tokenRejected) { if (live.tokenRejected) settingsOpen = true }
        if (settingsOpen) {
            // Kept out here: a new text size rebuilds the sheet's content, which must not scroll it back up.
            val scroll = rememberScrollState()
            ModalBottomSheet(
                onDismissRequest = { settingsOpen = false },
                sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            ) {
                // The sheet is its own window with the system's density: apply the text size again.
                WindowTextScale {
                    DemoSettingsSheet(
                        scroll = scroll,
                        live = live,
                        controller = session.controller,
                        look = look,
                        onLook = onLook,
                        showDetails = showDetails,
                        onShowDetails = { showDetails = it; preferences.showDetails = it },
                        onSaved = { savedVersion++ },
                        onClose = { settingsOpen = false },
                        onStudio = { settingsOpen = false; developerPage = DeveloperPage.STUDIO },
                        onScrollTest = { settingsOpen = false; developerPage = DeveloperPage.SCROLL_TEST },
                    )
                }
            }
        }
    }
}

/** One open example, on the screen for its kind, with the way to its neighbours. */
@Composable
private fun ExampleScreen(examples: Examples, ref: ExampleRef, showDetails: Boolean, onOpen: (ExampleRef) -> Unit, onBack: () -> Unit) {
    val t = demoText()
    @Composable
    fun place(label: String, entries: List<ExampleEntry>) = ExamplePlace(label, entries.indexOfFirst { it.id == ref.id }, entries.size) { next ->
        entries.getOrNull(next)?.let { onOpen(ExampleRef(ref.kind, it.id)) }
    }
    fun title(entries: List<ExampleEntry>) = entries.firstOrNull { it.id == ref.id }?.title?.text(t.chinese)
    val group = examples.index.groupOf(ref.id)
    val preset = examples.presets.entries.firstOrNull { it.id == ref.id }
    val known = when (ref.kind) {
        ExampleKind.PROGRAM -> title(examples.index.programs)
        ExampleKind.WIDGET -> preset?.let { title(group?.presets.orEmpty()) }
        ExampleKind.ANSWER -> title(examples.answers)
        ExampleKind.REPORT -> title(examples.reports)
    }
    if (known == null) {
        // Only a launch intent or an old saved state can name an example that is not packaged.
        LaunchedEffect(ref) { onBack() }
        return
    }
    // Each example keeps its own scroll position and switches; the next one starts at the top.
    androidx.compose.runtime.key(ref) {
        when (ref.kind) {
            ExampleKind.PROGRAM -> ProgramExampleScreen(ref.id, known, onBack)
            ExampleKind.WIDGET -> WidgetExampleScreen(preset!!, known, place(group!!.title.text(t.chinese), group.presets), onBack)
            ExampleKind.ANSWER -> AnswerSampleScreen(ref.id, known, place(t("Answers", "回答"), examples.answers), showDetails, onBack = onBack)
            ExampleKind.REPORT -> ReportSampleScreen(ref.id, known, place(t("Reports", "报告"), examples.reports), onBack = onBack)
        }
    }
}
