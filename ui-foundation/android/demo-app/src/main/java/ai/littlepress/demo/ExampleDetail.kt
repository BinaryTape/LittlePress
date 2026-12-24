package ai.littlepress.demo

import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import ai.littlepress.sdk.export.ActionOutcome
import ai.littlepress.sdk.export.WidgetAction
import ai.littlepress.sdk.export.WidgetActionHandler
import ai.littlepress.sdk.export.WidgetActionInvocation
import ai.littlepress.sdk.export.WidgetActionKind
import android.os.Handler
import android.os.Looper
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.composables.icons.lucide.Check
import com.composables.icons.lucide.ChevronLeft
import com.composables.icons.lucide.ChevronRight
import com.composables.icons.lucide.Ellipsis
import com.composables.icons.lucide.Lucide
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import kotlinx.coroutines.launch

/** One entry of an example's "…" menu; [checked] makes it a switch. */
internal class MoreItem(val label: String, val tag: String, val checked: Boolean? = null, val onClick: () -> Unit)

/** The "…" button of an example's top bar: what a visitor rarely needs. */
@Composable
internal fun MoreMenu(items: List<MoreItem>) {
    val t = demoText()
    var open by remember { mutableStateOf(false) }
    Box {
        BarButton(Lucide.Ellipsis, t("More", "更多"), { open = true }, Modifier.testTag("more"))
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            WindowTextScale {
                items.forEach { item ->
                    DropdownMenuItem(
                        text = { Text(item.label) },
                        trailingIcon = if (item.checked == true) {
                            { Icon(Lucide.Check, contentDescription = t("On", "已打开"), modifier = Modifier.size(18.dp)) }
                        } else {
                            null
                        },
                        onClick = { open = false; item.onClick() },
                        modifier = Modifier.testTag(item.tag),
                    )
                }
            }
        }
    }
}

/** Where an example stands among its neighbours, with the way to the one before and after. */
internal class ExamplePlace(val label: String, val index: Int, val count: Int, val onMove: (Int) -> Unit)

@Composable
internal fun ExamplePager(place: ExamplePlace) {
    val t = demoText()
    Column(Modifier.background(MaterialTheme.colorScheme.background)) {
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        Row(Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 4.dp, vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = { place.onMove(place.index - 1) }, enabled = place.index > 0, modifier = Modifier.size(48.dp).testTag("previous")) {
                Icon(Lucide.ChevronLeft, contentDescription = t("Previous", "上一个"), modifier = Modifier.size(22.dp))
            }
            Text(
                "${place.label} ${place.index + 1} / ${place.count}",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            IconButton(onClick = { place.onMove(place.index + 1) }, enabled = place.index < place.count - 1, modifier = Modifier.size(48.dp).testTag("next")) {
                Icon(Lucide.ChevronRight, contentDescription = t("Next", "下一个"), modifier = Modifier.size(22.dp))
            }
        }
    }
}

/** One saved widget, from the top of the screen, with what a developer checks behind "…". */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun WidgetExampleScreen(entry: PresetEntry, title: String, place: ExamplePlace, onBack: () -> Unit) {
    val t = demoText()
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val snackbar = remember { SnackbarHostState() }
    var run by rememberSaveable(entry.id) { mutableIntStateOf(0) }
    var loseResponse by rememberSaveable(entry.id) { mutableStateOf(false) }
    var promptOpen by rememberSaveable(entry.id) { mutableStateOf(false) }
    val loaded = remember(entry.id, entry.sha256) { runCatching { AssetPresetRepository(context).loadBundle(entry) } }
    val bundle = loaded.getOrNull()
    val images = remember(bundle) { loadWidgetImages(context, bundle.orEmpty()) }
    BackHandler(onBack = onBack)
    Scaffold(
        topBar = {
            DemoTopBar(title, TopBarButton.Back(onBack)) {
                MoreMenu(
                    listOf(
                        MoreItem(t("Start over", "从头开始"), "more-restart") { run++ },
                        MoreItem(t("Prompt that made this", "看生成用的提示词"), "more-prompt") { promptOpen = true },
                        MoreItem(t("Simulate a lost response", "模拟操作没有回应"), "more-lose", checked = loseResponse) { loseResponse = !loseResponse },
                    ),
                )
            }
        },
        bottomBar = { ExamplePager(place) },
        snackbarHost = { SnackbarHost(snackbar) },
        containerColor = MaterialTheme.colorScheme.background,
    ) { padding ->
        ExamplePage(Modifier.padding(padding)) {
            if (bundle == null) {
                ProblemCard(loaded.exceptionOrNull()?.message ?: t("This example could not be read.", "无法读取这个案例。"))
            } else {
                // Started over, or with the other kind of answer, it is another surface.
                key(run, loseResponse) {
                    LittlePressWidgetSurface(
                        bundleJson = bundle,
                        images = images,
                        imageLoader = (context.applicationContext as DemoApplication).widgetImages,
                        modifier = Modifier.fillMaxWidth(),
                        actionHandler = remember {
                            RecordingActionHandler(loseResponse) { action ->
                                scope.launch {
                                    snackbar.currentSnackbarData?.dismiss()
                                    snackbar.showSnackbar(t("Received \"${action.name}\". Nothing is sent from an example.", "收到「${action.name}」，案例里不会真的执行。"))
                                }
                            }
                        },
                    )
                }
            }
        }
    }
    if (promptOpen) {
        ModalBottomSheet(onDismissRequest = { promptOpen = false }) {
            WindowTextScale {
                Column(
                    Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp).padding(bottom = 28.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Text(t("Prompt that made this", "生成用的提示词"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                    SelectionContainer { Text(entry.prompt, style = MaterialTheme.typography.bodyLarge) }
                    Text(entry.source, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }
}

/** An example's scrolling page: its content at the top, at most [READING_WIDTH_DP] wide. */
@Composable
internal fun ExamplePage(modifier: Modifier = Modifier, tag: String = "example-page", margin: Dp = 16.dp, content: @Composable ColumnScope.() -> Unit) {
    Box(modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        Column(
            Modifier.testTag(tag).verticalScroll(rememberScrollState()).widthIn(max = READING_WIDTH_DP.dp).fillMaxWidth().padding(horizontal = margin, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
            content = content,
        )
    }
}

/** Answers a widget's events as a Host would after a moment, or loses the answer so its "check result" can be tried. */
private class RecordingActionHandler(private val loseResponse: Boolean, private val onAction: (WidgetAction) -> Unit) : WidgetActionHandler {
    private val main = Handler(Looper.getMainLooper())
    private val receipts = mutableMapOf<String, ActionOutcome>()

    override fun canHandle(action: WidgetAction) = action.kind == WidgetActionKind.Event

    override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> {
        val confirmed = ActionOutcome.Succeeded("The demo Host recorded this action.")
        receipts[invocation.id] = confirmed
        onAction(invocation.action)
        return after(300, if (loseResponse) ActionOutcome.Unknown else confirmed)
    }

    override fun canQuery(invocation: WidgetActionInvocation) = true

    override fun query(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> = after(200, receipts[invocation.id] ?: ActionOutcome.Unknown)

    private fun after(milliseconds: Long, outcome: ActionOutcome): CompletionStage<ActionOutcome> =
        CompletableFuture<ActionOutcome>().also { completion -> main.postDelayed({ completion.complete(outcome) }, milliseconds) }
}

@Composable
internal fun ProblemCard(message: String, modifier: Modifier = Modifier) {
    Card(modifier, colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.errorContainer)) {
        Text(message, Modifier.padding(16.dp), color = MaterialTheme.colorScheme.onErrorContainer)
    }
}
