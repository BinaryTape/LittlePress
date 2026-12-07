package ai.littlepress.demo

import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetTheme
import ai.littlepress.sdk.compose.a2ui.WidgetThemeMode
import ai.littlepress.sdk.export.WidgetAction
import androidx.compose.ui.Alignment
import androidx.compose.material3.Checkbox
import ai.littlepress.sdk.export.WidgetActionHandler
import ai.littlepress.sdk.export.WidgetActionInvocation
import ai.littlepress.sdk.export.WidgetActionKind
import ai.littlepress.sdk.export.ActionOutcome
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import android.os.Handler
import android.os.Looper
import ai.littlepress.sdk.compose.LittlePressColors
import ai.littlepress.sdk.compose.LocalLittlePressColors
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.IconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.NavigationDrawerItem
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.foundation.layout.width
import androidx.compose.ui.platform.testTag
import com.composables.icons.lucide.AudioLines
import com.composables.icons.lucide.LayoutGrid
import com.composables.icons.lucide.Menu
import com.composables.icons.lucide.MessagesSquare
import kotlinx.coroutines.launch
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.LocalContext
import androidx.compose.runtime.DisposableEffect
import ai.littlepress.sdk.aegis.AegisPrewarm
import ai.littlepress.demo.live.AegisLiveScreen
import ai.littlepress.demo.live.LiveTokenStore
import ai.littlepress.demo.live.LiveClient
import ai.littlepress.demo.live.usableOrigin
import androidx.compose.foundation.selection.toggleable
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.composables.icons.lucide.ArrowLeft
import com.composables.icons.lucide.ChevronLeft
import com.composables.icons.lucide.ChevronRight
import com.composables.icons.lucide.Lucide
import com.composables.icons.lucide.SunMoon
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import androidx.core.view.WindowCompat
import java.security.MessageDigest

/**
 * The live screen's address from `--es aegisLiveOrigin <address>`, or the emulator's development
 * service when none or no usable one is passed. Only a token kept for this exact address goes to it.
 */
private fun requestedLiveOrigin(intent: Intent?): String =
    intent?.getStringExtra("aegisLiveOrigin")?.let(::usableOrigin) ?: LiveClient.EMULATOR_DEV_ORIGIN

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // A token passed at launch is kept like one typed on the live screen, for the address passed
        // with it (or the default one); only on a fresh start, so a rotation does not undo a token
        // changed since.
        if (savedInstanceState == null) {
            intent?.getStringExtra(LiveTokenStore.LAUNCH_EXTRA)?.let {
                LiveTokenStore.write(applicationContext, requestedLiveOrigin(intent), it)
            }
        }
        setContent { LittlePressDemoApp(AssetPresetRepository(applicationContext)) }
    }
}

@Composable
private fun LittlePressDemoApp(repository: AssetPresetRepository) {
    var themeModeName by rememberSaveable { mutableStateOf(ThemeMode.SYSTEM.name) }
    val themeMode = ThemeMode.valueOf(themeModeName)
    val catalogResult = remember { runCatching { repository.loadCatalog() } }
    val isDarkTheme = when (themeMode) {
        ThemeMode.DARK -> true
        ThemeMode.LIGHT -> false
        ThemeMode.SYSTEM -> isSystemInDarkTheme()
    }

    // A screen with its own colours (the live screen) sets the bars' colour while it is shown.
    var screenBarsColor by remember { mutableStateOf<Color?>(null) }

    LittlePressWidgetTheme(isDarkTheme = isDarkTheme) {
        val colors = LocalLittlePressColors.current
        DemoSystemBars(screenBarsColor ?: colors.surface)
        MaterialTheme(colorScheme = demoColorScheme(colors, isDarkTheme)) {
            Surface(modifier = Modifier.fillMaxSize()) {
                catalogResult.fold(
                    onSuccess = { catalog ->
                        PresetNavigator(
                            catalog, repository, themeMode, isDarkTheme,
                            onSystemBarsColor = { screenBarsColor = it },
                        ) { themeModeName = it.name }
                    },
                    onFailure = { error -> CatalogError(error.message ?: "The preset catalog could not be loaded.") },
                )
            }
        }
    }
}

/**
 * The status and navigation bars in [color], with dark icons on a light colour and light icons on a
 * dark one. Android 15 and later draw the app behind the bars and ignore the colour; the icons
 * still follow it.
 */
@Composable
private fun DemoSystemBars(color: Color) {
    val view = LocalView.current
    SideEffect {
        val activity = view.context as? Activity ?: return@SideEffect
        activity.window.statusBarColor = color.toArgb()
        activity.window.navigationBarColor = color.toArgb()
        val light = wantsDarkBarIcons(color)
        WindowCompat.getInsetsController(activity.window, view).apply {
            isAppearanceLightStatusBars = light
            isAppearanceLightNavigationBars = light
        }
    }
}

/**
 * Whether icons on a bar of [color] should be dark: black contrasts more with it than white does.
 * The two contrasts are equal at a luminance of about 0.18, so mid greys (#9A9A9A) take dark icons.
 */
internal fun wantsDarkBarIcons(color: Color): Boolean {
    val luminance = color.luminance()
    val againstBlack = (luminance + 0.05f) / 0.05f
    val againstWhite = 1.05f / (luminance + 0.05f)
    return againstBlack >= againstWhite
}

@Composable
private fun PresetNavigator(
    catalog: PresetCatalog,
    repository: AssetPresetRepository,
    themeMode: ThemeMode,
    isDarkTheme: Boolean,
    onSystemBarsColor: (Color?) -> Unit,
    onThemeModeChange: (ThemeMode) -> Unit,
) {
    // `adb shell am start -n ai.littlepress.demo/.MainActivity --ei aegisUiCards 12` opens the
    // aegis-quickjs-ui column directly, for device checks.
    // `adb shell am start -n ai.littlepress.demo/.MainActivity --ez aegisLive true` opens the
    // live Aegis voice/text assistant directly; add `--es aegisLiveOrigin <address>` for another
    // service and `--es aegisLiveToken <token>` for its studio token (kept for that address only).
    val activity = LocalContext.current as? android.app.Activity
    val requestedCards = activity?.intent?.getIntExtra("aegisUiCards", 0) ?: 0
    val requestedLive = activity?.intent?.getBooleanExtra("aegisLive", false) ?: false
    val liveOrigin = requestedLiveOrigin(activity?.intent)
    var uiCards by rememberSaveable { mutableStateOf(requestedCards) }
    var section by rememberSaveable {
        mutableStateOf(if (requestedLive) DemoSection.AEGIS else if (requestedCards > 0) DemoSection.EXAMPLES else DemoSection.CHAT)
    }
    val drawerState = rememberDrawerState(DrawerValue.Closed)
    val drawerScope = rememberCoroutineScope()
    val openMenu: () -> Unit = { drawerScope.launch { drawerState.open() } }
    val appContext = LocalContext.current.applicationContext
    // The sample list and the program screens share one prepared container scope.
    DisposableEffect(Unit) {
        runCatching { prepareDemoPrograms(appContext) }
        onDispose { AegisPrewarm.release() }
    }

    // The side menu opens from each section's menu button; swiping is left to the content (programs
    // draw and drag) and only closes an open menu.
    ModalNavigationDrawer(
        drawerState = drawerState,
        gesturesEnabled = drawerState.isOpen,
        drawerContent = {
            DemoMenu(section) {
                section = it
                drawerScope.launch { drawerState.close() }
            }
        },
    ) {
        when (section) {
            DemoSection.CHAT -> ChatScreen(themeMode, onOpenMenu = openMenu)
            DemoSection.AEGIS -> AegisLiveScreen(
                isDarkTheme = isDarkTheme,
                initialOrigin = liveOrigin,
                onToggleTheme = {
                    val next = if (isDarkTheme) ThemeMode.LIGHT else ThemeMode.DARK
                    onThemeModeChange(next)
                },
                onBack = { section = DemoSection.CHAT },
                onOpenMenu = openMenu,
                onSystemBarsColor = onSystemBarsColor,
            )
            DemoSection.EXAMPLES -> ExamplesSection(
                catalog, repository, themeMode, onThemeModeChange, openMenu,
                uiCards = uiCards, onUiCards = { uiCards = it },
                onLive = { section = DemoSection.AEGIS },
            )
        }
    }
}

/** The packaged samples: the list, and each sample opened from it. */
@Composable
private fun ExamplesSection(
    catalog: PresetCatalog,
    repository: AssetPresetRepository,
    themeMode: ThemeMode,
    onThemeModeChange: (ThemeMode) -> Unit,
    onOpenMenu: () -> Unit,
    uiCards: Int,
    onUiCards: (Int) -> Unit,
    onLive: () -> Unit,
) {
    var selectedId by rememberSaveable { mutableStateOf<String?>(null) }
    var programOpen by rememberSaveable { mutableStateOf(false) }
    var gameId by rememberSaveable { mutableStateOf<String?>(null) }
    var playgroundPage by rememberSaveable { mutableStateOf<PlaygroundPage?>(null) }
    val selectedIndex = catalog.entries.indexOfFirst { it.id == selectedId }
    val selected = catalog.entries.getOrNull(selectedIndex)
    if (uiCards > 0) {
        AegisUiScreen(uiCards) { onUiCards(0) }
    } else if (gameId != null) {
        GameChatScreen(GameExample.entries.first { it.assetId == gameId }) { gameId = null }
    } else if (programOpen) {
        val context = LocalContext.current
        BackHandler { programOpen = false }
        AegisSampleScreen(context) { programOpen = false }
    } else if (playgroundPage == PlaygroundPage.ANSWER) {
        AnswerSampleScreen(themeMode, onThemeModeChange) { playgroundPage = null }
    } else if (playgroundPage == PlaygroundPage.REPORT) {
        ReportSampleScreen(themeMode, onThemeModeChange) { playgroundPage = null }
    } else if (playgroundPage == PlaygroundPage.STUDIO) {
        StudioScreen(themeMode, onThemeModeChange) { playgroundPage = null }
    } else if (selected == null) {
        PresetListScreen(
            catalog = catalog,
            themeMode = themeMode,
            onThemeModeChange = onThemeModeChange,
            onOpenMenu = onOpenMenu,
            onLiveSelected = onLive,
            onAegisSelected = { programOpen = true },
            onGameSelected = { gameId = it.assetId },
            onUiSelected = { onUiCards(12) },
            onPlaygroundSelected = { playgroundPage = it },
        ) { selectedId = it.id }
    } else {
        BackHandler { selectedId = null }
        key(selected.id) {
            PresetDetailScreen(
                catalog = catalog,
                entry = selected,
                selectedIndex = selectedIndex,
                repository = repository,
                themeMode = themeMode,
                onThemeModeChange = onThemeModeChange,
                onBack = { selectedId = null },
                onPrevious = { selectedId = catalog.entries.getOrNull(selectedIndex - 1)?.id },
                onNext = { selectedId = catalog.entries.getOrNull(selectedIndex + 1)?.id },
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PresetListScreen(
    catalog: PresetCatalog,
    themeMode: ThemeMode,
    onThemeModeChange: (ThemeMode) -> Unit,
    onOpenMenu: () -> Unit,
    onLiveSelected: () -> Unit,
    onAegisSelected: () -> Unit,
    onGameSelected: (GameExample) -> Unit,
    onUiSelected: () -> Unit,
    onPlaygroundSelected: (PlaygroundPage) -> Unit,
    onPresetSelected: (PresetEntry) -> Unit,
) {
    val chinese = LocalContext.current.resources.configuration.locales[0].language == "zh"
    Scaffold(topBar = { DemoTopBar(if (chinese) "案例" else "Examples", themeMode, onThemeModeChange, onMenu = onOpenMenu) }) { padding ->
        LazyColumn(
            modifier = Modifier.fillMaxSize().padding(padding),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item {
                Text("Aegis · Mini Apps", style = MaterialTheme.typography.headlineSmall)
            }
            item {
                val chinese = LocalContext.current.resources.configuration.locales[0].language == "zh"
                PresetRow(
                    title = if (chinese) "Aegis 实时语音助手" else "Aegis Live Assistant",
                    description = if (chinese) "说话或打字，现场生成并实时调整交互界面。" else "Speak or type to build and adjust interactive apps live.",
                    onClick = onLiveSelected,
                )
            }
            item {
                val chinese = LocalContext.current.resources.configuration.locales[0].language == "zh"
                PresetRow(
                    title = if (chinese) "京都的一天" else "A day in Kyoto",
                    description = if (chinese) "选几个喜欢的地方，在京都慢慢逛一天。" else "Choose a place and plan a relaxed day in Kyoto.",
                    onClick = onAegisSelected,
                )
            }
            items(GameExample.entries, key = { it.assetId }) { game ->
                val chinese = LocalContext.current.resources.configuration.locales[0].language == "zh"
                PresetRow(if (chinese) game.chinese else game.english, if (chinese) "体验 Aegis 小程序。" else "Play an Aegis mini app.") { onGameSelected(game) }
            }
            item {
                val chinese = LocalContext.current.resources.configuration.locales[0].language == "zh"
                PresetRow(if (chinese) "新运行时 · 12 个程序" else "New runtime · 12 programs",
                    if (chinese) "一列聊天卡片，滚动看内存和画面。" else "A chat column of programs to scroll through.", onClick = onUiSelected)
            }
            // The web Playground's Answer and Report pages, from packaged files, and a Widget or Report from a running studio.
            item {
                Text("Playground", style = MaterialTheme.typography.headlineSmall)
            }
            items(PlaygroundPage.entries, key = { it.name }) { page ->
                val chinese = LocalContext.current.resources.configuration.locales[0].language == "zh"
                PresetRow(if (chinese) page.chinese else page.english) { onPlaygroundSelected(page) }
            }
            item {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("Saved widget examples", style = MaterialTheme.typography.headlineSmall)
                    Text(
                        catalog.sourceSummary,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            items(catalog.entries, key = { it.id }) { entry ->
                PresetRow(entry.title, entry.description) { onPresetSelected(entry) }
            }
        }
    }
}

@Composable
private fun PresetRow(title: String, description: String? = null, onClick: () -> Unit) {
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 72.dp)
            .semantics { contentDescription = "Open $title" }
            .clickable(role = Role.Button, onClick = onClick),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
            if (description != null) {
                Text(
                    description,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PresetDetailScreen(
    catalog: PresetCatalog,
    entry: PresetEntry,
    selectedIndex: Int,
    repository: AssetPresetRepository,
    themeMode: ThemeMode,
    onThemeModeChange: (ThemeMode) -> Unit,
    onBack: () -> Unit,
    onPrevious: () -> Unit,
    onNext: () -> Unit,
) {
    var resetVersion by rememberSaveable(entry.id) { mutableIntStateOf(0) }
    var actionResult by remember { mutableStateOf<WidgetAction?>(null) }
    var loseActionResponse by rememberSaveable(entry.id) { mutableStateOf(false) }
    val bundleResult = remember(entry.id, entry.sha256) { runCatching { repository.loadBundle(entry) } }
    val bundle = bundleResult.getOrNull()
    val context = LocalContext.current
    val images = remember(bundle) { loadWidgetImages(context, bundle.orEmpty()) }
    val imageLoader = (context.applicationContext as DemoApplication).widgetImages
    val snackbarHostState = remember { SnackbarHostState() }

    Scaffold(
        topBar = { DemoTopBar("Preview", themeMode, onThemeModeChange, onBack) },
        snackbarHost = { SnackbarHost(hostState = snackbarHostState) },
        bottomBar = {
            Surface(shadowElevation = 3.dp) {
                Row(
                    modifier = Modifier.fillMaxWidth().navigationBarsPadding().padding(12.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    IconButton(
                        onClick = onPrevious,
                        enabled = selectedIndex > 0,
                        modifier = Modifier.heightIn(min = 48.dp).semantics { contentDescription = "Previous" },
                    ) { Icon(Lucide.ChevronLeft, contentDescription = null, modifier = Modifier.size(24.dp)) }
                    OutlinedButton(
                        onClick = { resetVersion++ },
                        modifier = Modifier.weight(1f).heightIn(min = 48.dp),
                    ) { Text("Reset", maxLines = 1, overflow = TextOverflow.Ellipsis) }
                    IconButton(
                        onClick = onNext,
                        enabled = selectedIndex < catalog.entries.lastIndex,
                        modifier = Modifier.heightIn(min = 48.dp).semantics { contentDescription = "Next" },
                    ) { Icon(Lucide.ChevronRight, contentDescription = null, modifier = Modifier.size(24.dp)) }
                }
            }
        },
    ) { padding ->
        LazyColumn(
            modifier = Modifier.fillMaxSize().padding(padding),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            item {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(entry.title, style = MaterialTheme.typography.headlineSmall)
                    Text(
                        entry.description,
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            item {
                Row(Modifier.toggleable(value = loseActionResponse, role = Role.Checkbox, onValueChange = { loseActionResponse = it }), verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(checked = loseActionResponse, onCheckedChange = null)
                    Text("Simulate a lost action response")
                }
            }
            item {
                if (bundle == null) {
                    CatalogError(bundleResult.exceptionOrNull()?.message ?: "The widget bundle is unavailable.")
                } else {
                    Box(modifier = Modifier.fillMaxWidth()) {
                            key(resetVersion) {
                                LittlePressWidgetSurface(
                                    bundleJson = bundle,
                                    images = images,
                                    imageLoader = imageLoader,
                                    modifier = Modifier.fillMaxWidth(),
                                    themeMode = themeMode.toWidgetThemeMode(),
                                    actionHandler = object : WidgetActionHandler {
                                        private val loseResponse = loseActionResponse
                                        private val receipts = mutableMapOf<String, ActionOutcome>()
                                        override fun canHandle(action: WidgetAction) = action.kind == WidgetActionKind.Event
                                        override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> {
                                            val confirmed = ActionOutcome.Succeeded("The demo Host recorded this action.")
                                            receipts[invocation.id] = confirmed
                                            actionResult = invocation.action
                                            val completion = CompletableFuture<ActionOutcome>()
                                            Handler(Looper.getMainLooper()).postDelayed({
                                                completion.complete(if (loseResponse) ActionOutcome.Unknown else confirmed)
                                            }, 300)
                                            return completion
                                        }
                                        override fun canQuery(invocation: WidgetActionInvocation) = true
                                        override fun query(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> {
                                            val completion = CompletableFuture<ActionOutcome>()
                                            Handler(Looper.getMainLooper()).postDelayed({
                                                completion.complete(receipts[invocation.id] ?: ActionOutcome.Unknown)
                                            }, 200)
                                            return completion
                                        }
                                    },
                                    onInputChange = { },
                                )
                            }
                    }
                }
            }
            item { ModelInputCard(entry.source, entry.prompt) }
        }
    }

    actionResult?.let { action -> MockActionDialog(action) { actionResult = null } }
}

@Composable
// Internal so an instrumentation test can measure the same composable the screen shows.
internal fun ModelInputCard(model: String, prompt: String) {
    var expanded by rememberSaveable(prompt) { mutableStateOf(false) }
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(
                    "Generation details",
                    modifier = Modifier.weight(1f),
                    style = MaterialTheme.typography.titleMedium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                OutlinedButton(onClick = { expanded = !expanded }, modifier = Modifier.heightIn(min = 48.dp)) {
                    Text(if (expanded) "Hide" else "Show")
                }
            }
            if (expanded) {
                Text(
                    "Saved result · $model",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                OutlinedTextField(
                    value = prompt,
                    onValueChange = {},
                    readOnly = true,
                    label = { Text("Prompt used to create this widget") },
                    modifier = Modifier.fillMaxWidth(),
                    minLines = 3,
                )
            }
        }
    }
}

@Composable
private fun MockActionDialog(action: WidgetAction, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Mock Host action completed") },
        text = { Text("The sample received \"${action.name}\" from this widget. No external action was sent.") },
        confirmButton = { Button(onClick = onDismiss) { Text("Done") } },
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DemoTopBar(
    title: String,
    themeMode: ThemeMode,
    onThemeModeChange: (ThemeMode) -> Unit,
    onBack: (() -> Unit)? = null,
    /** Shows the side menu button where there is no Back. */
    onMenu: (() -> Unit)? = null,
) {
    var menuExpanded by remember { mutableStateOf(false) }
    TopAppBar(
        title = { Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
        navigationIcon = {
            if (onBack != null) {
                IconButton(
                    onClick = onBack,
                    modifier = Modifier.heightIn(min = 48.dp).semantics { contentDescription = "Back" },
                ) { Icon(Lucide.ArrowLeft, contentDescription = null, modifier = Modifier.size(24.dp)) }
            } else if (onMenu != null) {
                IconButton(
                    onClick = onMenu,
                    modifier = Modifier.heightIn(min = 48.dp).testTag("open-menu").semantics { contentDescription = "Menu" },
                ) { Icon(Lucide.Menu, contentDescription = null, modifier = Modifier.size(24.dp)) }
            }
        },
        actions = {
            Box {
                IconButton(
                    onClick = { menuExpanded = true },
                    modifier = Modifier.heightIn(min = 48.dp).semantics { contentDescription = "Choose theme" },
                ) { Icon(Lucide.SunMoon, contentDescription = null, modifier = Modifier.size(24.dp)) }
                DropdownMenu(expanded = menuExpanded, onDismissRequest = { menuExpanded = false }) {
                    ThemeMode.entries.forEach { mode ->
                        DropdownMenuItem(
                            text = { Text(if (mode == themeMode) "${mode.label} (selected)" else mode.label) },
                            onClick = {
                                onThemeModeChange(mode)
                                menuExpanded = false
                            },
                        )
                    }
                }
            }
        },
        colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.surface),
    )
}

@Composable
internal fun CatalogError(message: String) {
    Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.errorContainer)) {
        Text(message, Modifier.padding(16.dp), color = MaterialTheme.colorScheme.onErrorContainer)
    }
}

internal enum class ThemeMode(val label: String) {
    SYSTEM("System"),
    LIGHT("Light"),
    DARK("Dark"),
}

internal fun ThemeMode.toWidgetThemeMode(): WidgetThemeMode = when (this) {
    ThemeMode.SYSTEM -> WidgetThemeMode.System
    ThemeMode.LIGHT -> WidgetThemeMode.Light
    ThemeMode.DARK -> WidgetThemeMode.Dark
}

private fun demoColorScheme(colors: LittlePressColors, isDarkTheme: Boolean): ColorScheme {
    val base = if (isDarkTheme) androidx.compose.material3.darkColorScheme() else androidx.compose.material3.lightColorScheme()
    return base.copy(
        primary = colors.actionBackground,
        onPrimary = colors.actionText,
        primaryContainer = colors.mutedSurface,
        onPrimaryContainer = colors.primaryText,
        secondary = colors.secondaryText,
        onSecondary = colors.surface,
        secondaryContainer = colors.mutedSurface,
        onSecondaryContainer = colors.primaryText,
        tertiary = colors.accent,
        onTertiary = colors.actionText,
        tertiaryContainer = colors.mutedSurface,
        onTertiaryContainer = colors.primaryText,
        background = colors.background,
        onBackground = colors.primaryText,
        surface = colors.surface,
        surfaceTint = colors.surface,
        surfaceBright = colors.surface,
        surfaceDim = colors.mutedSurface,
        surfaceContainer = colors.mutedSurface,
        surfaceContainerLow = colors.surface,
        surfaceContainerLowest = colors.surface,
        surfaceContainerHigh = colors.mutedSurface,
        surfaceContainerHighest = colors.mutedSurface,
        onSurface = colors.primaryText,
        surfaceVariant = colors.mutedSurface,
        onSurfaceVariant = colors.secondaryText,
        outline = colors.border,
        outlineVariant = colors.border,
    )
}

/** The web Playground pages the sample list opens. */
/** The sections of the app, switched from the side menu, as in the iOS demo. */
internal enum class DemoSection(val english: String, val chinese: String, val englishDetail: String, val chineseDetail: String) {
    CHAT("Chat", "对话", "Answers drawn as interfaces", "回答画成界面"),
    AEGIS("Aegis", "Aegis", "Voice and chat that write programs", "边说边写程序的语音对话"),
    EXAMPLES("Examples", "案例", "Packaged samples", "内置样例"),
}

@Composable
private fun DemoMenu(current: DemoSection, onChoose: (DemoSection) -> Unit) {
    val chinese = LocalContext.current.resources.configuration.locales[0].language == "zh"
    ModalDrawerSheet(modifier = Modifier.width(300.dp)) {
        Text(
            "LittlePress",
            style = MaterialTheme.typography.titleLarge,
            fontWeight = androidx.compose.ui.text.font.FontWeight.Bold,
            modifier = Modifier.padding(start = 28.dp, top = 24.dp, bottom = 16.dp),
        )
        DemoSection.entries.forEach { item ->
            NavigationDrawerItem(
                icon = {
                    Icon(
                        when (item) {
                            DemoSection.CHAT -> Lucide.MessagesSquare
                            DemoSection.AEGIS -> Lucide.AudioLines
                            DemoSection.EXAMPLES -> Lucide.LayoutGrid
                        },
                        contentDescription = null,
                        modifier = Modifier.size(22.dp),
                    )
                },
                label = {
                    Column {
                        Text(if (chinese) item.chinese else item.english, fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold)
                        Text(
                            if (chinese) item.chineseDetail else item.englishDetail,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                },
                selected = item == current,
                onClick = { onChoose(item) },
                modifier = Modifier.padding(horizontal = 12.dp).testTag("menu-${item.name.lowercase()}"),
            )
        }
    }
}

internal enum class PlaygroundPage(val english: String, val chinese: String) {
    ANSWER("LP-MDX", "LP-MDX"),
    REPORT("Report", "报告样例"),
    STUDIO("Generate with Playground", "Playground 现场生成"),
}

@Serializable
private data class PresetCatalog(
    val version: Int,
    val sourceSha256: String,
    val model: String,
    val entries: List<PresetEntry>,
) {
    /**
     * "42 validated results: 35 generated with gpt-5.6-luna, 7 built by the offline
     * deterministic engine." Counted per entry, because the catalog-level `model` names only
     * the paid bake and later scenarios were built offline.
     */
    val sourceSummary: String
        get() {
            val groups = entries.groupBy { it.providerId to it.model }.values
            if (groups.size == 1) {
                val only = groups.first().first()
                return if (only.isDeterministic) "${entries.size} validated results built by the offline deterministic engine."
                else "${entries.size} validated results generated with ${only.model}."
            }
            val parts = groups.joinToString(", ") { group ->
                if (group.first().isDeterministic) "${group.size} built by the offline deterministic engine"
                else "${group.size} generated with ${group.first().model}"
            }
            return "${entries.size} validated results: $parts."
        }
}

@Serializable
private data class PresetEntry(
    val id: String,
    val title: String,
    val description: String,
    val prompt: String,
    val assetPath: String,
    val sha256: String,
    /** What made this saved result: a model provider, or `deterministic` for the offline engine. */
    val providerId: String,
    val model: String,
) {
    val isDeterministic: Boolean get() = providerId == "deterministic"
    /** A short, accurate source line for this result. */
    val source: String get() = if (isDeterministic) "offline deterministic engine" else model
}

private class AssetPresetRepository(private val context: Context) {
    private val json = Json { ignoreUnknownKeys = false }

    fun loadCatalog(): PresetCatalog = json.decodeFromString<PresetCatalog>(open("presets/index.json")).also { catalog ->
        require(catalog.version == 1) { "Unsupported preset catalog version: ${catalog.version}" }
        require(catalog.entries.isNotEmpty()) { "The preset catalog is empty." }
        require(catalog.entries.map(PresetEntry::id).distinct().size == catalog.entries.size) {
            "The preset catalog contains duplicate ids."
        }
    }

    fun loadBundle(entry: PresetEntry): String {
        require(entry.assetPath.startsWith("presets/") && ".." !in entry.assetPath) { "Invalid preset asset path." }
        val bundle = open(entry.assetPath)
        val actual = MessageDigest.getInstance("SHA-256")
            .digest(bundle.toByteArray(Charsets.UTF_8))
            .joinToString("") { byte -> "%02x".format(byte.toInt() and 0xff) }
        require(actual == entry.sha256) { "Preset bundle integrity check failed." }
        return bundle
    }

    private fun open(path: String): String = context.assets.open(path).bufferedReader().use { it.readText() }
}
