package ai.littlepress.demo

import ai.littlepress.sdk.aegis.AegisAppearance
import ai.littlepress.sdk.aegis.AegisEnvironment
import ai.littlepress.sdk.aegis.AegisImageReader
import ai.littlepress.sdk.aegis.AegisImageSaver
import ai.littlepress.sdk.aegis.AegisSourceReader
import ai.littlepress.sdk.aegis.createAnswerAegisRenderer
import ai.littlepress.sdk.compose.LocalLittlePressAppearance
import ai.littlepress.sdk.compose.appearance.aegisAppearanceJson
import ai.littlepress.sdk.compose.a2ui.LittlePressSaveResult
import ai.littlepress.sdk.compose.a2ui.LittlePressSurfaceStream
import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import ai.littlepress.sdk.compose.a2ui.rememberAndroidFileSaver
import ai.littlepress.sdk.runtime.SurfaceStreamResult
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.composables.icons.lucide.ChevronDown
import com.composables.icons.lucide.Lucide
import com.composables.icons.lucide.Play
import com.composables.icons.lucide.Square
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.Base64
import java.util.concurrent.CompletableFuture

/**
 * The web Playground's LP-MDX page: an assistant's streaming LP-MDX reply drawn by
 * LittlePress as it is written. Each sample is a recording of what a chat app's backend sends
 * while its model writes: the first compiled artifact as a snapshot, then only updates. As on the
 * web page, nothing is drawn until Play, which applies them to a new [LittlePressSurfaceStream] one
 * every [AnswerPlayback.INTERVAL_MS].
 */
@Composable
internal fun AnswerSampleScreen(
    themeMode: ThemeMode,
    onThemeModeChange: (ThemeMode) -> Unit,
    samples: PlaygroundSamples? = null,
    onBack: () -> Unit,
) {
    val context = LocalContext.current
    val chinese = context.resources.configuration.locales[0].language == "zh"
    val source = remember(samples) { samples ?: PlaygroundSamples(context.applicationContext) }
    val entries = remember(source) { runCatching { source.answerSamples() } }.getOrNull()
    var selectedId by rememberSaveable { mutableStateOf<String?>(null) }
    val selected = entries?.let { list -> list.firstOrNull { it.id == selectedId } ?: list.first() }
    val language = if (chinese) "zh" else "en"
    // Read for each sample, so choosing another one clears a failed read.
    val recorded = remember(source, selected?.id, language) {
        selected?.let { runCatching { source.answerEvents(it.id, language) }.getOrNull() }
    }
    // Another sample starts empty again.
    var playback by remember(selected?.id, language) { mutableStateOf<AnswerPlayback?>(null) }
    // Whatever replaces a playback (another sample, another language, Play again) or leaves the
    // page stops the one before it.
    val active = playback
    DisposableEffect(active) { onDispose { active?.stop() } }
    val scope = rememberCoroutineScope()
    val snackbarHostState = remember { SnackbarHostState() }
    // An answer's download button and canvas PNG export save through the system "Create document" picker.
    val saveFile = rememberAndroidFileSaver()
    val saveCanvasImage = remember(saveFile, scope, chinese, snackbarHostState) {
        AegisImageSaver { filename, mediaType, bytes ->
            val future = CompletableFuture<Unit>()
            scope.launch {
                val feedback = try {
                    when (saveFile.saveFile(filename, mediaType, bytes)) {
                        LittlePressSaveResult.Saved ->
                            if (chinese) "已保存 $filename" else "Saved $filename"
                        LittlePressSaveResult.Cancelled ->
                            if (chinese) "已取消保存" else "Save cancelled"
                    }
                } catch (_: Throwable) {
                    if (chinese) "图片没有保存成功，请重试。" else "The image couldn't be saved. Try again."
                } finally {
                    future.complete(Unit)
                }
                snackbarHostState.showSnackbar(feedback)
            }
            future
        }
    }
    val installedRuntime = remember(context) {
        runCatching { installedAnswerRuntime(context) }.getOrElse { { _ -> null } }
    }
    BackHandler(onBack = onBack)

    Scaffold(
        topBar = { DemoTopBar("LP-MDX", themeMode, onThemeModeChange, onBack) },
        snackbarHost = { SnackbarHost(snackbarHostState) },
    ) { padding ->
        Column(
            modifier = Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState()).padding(16.dp)
                .testTag("answer-sample-scroll"),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (entries == null || selected == null) {
                CatalogError(if (chinese) "无法读取回答样例列表。" else "The answer samples could not be read.")
                return@Column
            }
            val current = playback
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.End),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                SamplePicker(
                    label = if (chinese) "示例" else "Example",
                    entries = entries,
                    selected = selected,
                    chinese = chinese,
                    tag = "answer-sample-picker",
                    modifier = Modifier.weight(1f),
                ) { current?.stop(); selectedId = it.id }
                if (current?.playing == true) {
                    OutlinedButton(onClick = current::stop, modifier = Modifier.heightIn(min = 48.dp).testTag("answer-stop")) {
                        Icon(Lucide.Square, contentDescription = null, modifier = Modifier.size(16.dp))
                        Text(if (chinese) "停止" else "Stop", Modifier.padding(start = 8.dp))
                    }
                } else {
                    Button(
                        onClick = {
                            recorded?.let {
                                playback = AnswerPlayback(it, authorizedImagesForSample(selected.id)).also { next -> next.play(scope) }
                            }
                        },
                        enabled = recorded != null,
                        modifier = Modifier.heightIn(min = 48.dp).testTag("answer-play"),
                    ) {
                        Icon(Lucide.Play, contentDescription = null, modifier = Modifier.size(16.dp))
                        Text(if (chinese) "播放" else "Play", Modifier.padding(start = 8.dp))
                    }
                }
            }
            if (recorded == null) {
                CatalogError(if (chinese) "无法读取这个样例。" else "This sample could not be read.")
                return@Column
            }
            Text(
                current?.status(chinese).orEmpty(),
                modifier = Modifier.testTag("answer-status"),
                style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            // Each play is a new surface, so its entrance plays again.
            if (current != null) {
                key(current) {
                    val imageReader = remember(current, context) {
                        current.imageReader(context.applicationContext)
                    }
                    val programRenderer = remember(current, installedRuntime, imageReader, saveCanvasImage, chinese) {
                        createAnswerAegisRenderer(
                            readSource = current.scriptReader,
                            installedRuntime = installedRuntime,
                            imageReader = imageReader,
                            allowedImageKeys = current.allowedImageKeys,
                            saveImage = saveCanvasImage,
                        ) {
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
                        stream = current.stream,
                        modifier = Modifier.fillMaxWidth(),
                        themeMode = themeMode.toWidgetThemeMode(),
                        saveFile = saveFile,
                        aegisBlockRenderer = programRenderer.takeIf { current.done && current.refused.isEmpty() },
                    )
                }
            }
        }
    }
}

/** A menu of the packaged samples, labelled with the one shown. */
@Composable
internal fun SamplePicker(
    label: String,
    entries: List<PlaygroundSampleEntry>,
    selected: PlaygroundSampleEntry,
    chinese: Boolean,
    tag: String,
    modifier: Modifier = Modifier,
    onSelect: (PlaygroundSampleEntry) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    val title = selected.title.text(chinese)
    Box(modifier) {
        OutlinedButton(
            onClick = { expanded = true },
            modifier = Modifier.heightIn(min = 48.dp).semantics { contentDescription = "$label: $title" }.testTag(tag),
        ) {
            Text(title, modifier = Modifier.weight(1f, fill = false), maxLines = 1, overflow = TextOverflow.Ellipsis)
            Icon(Lucide.ChevronDown, contentDescription = null, modifier = Modifier.padding(start = 8.dp).size(16.dp))
        }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            entries.forEach { entry ->
                DropdownMenuItem(
                    text = { Text(entry.title.text(chinese)) },
                    onClick = {
                        expanded = false
                        if (entry != selected) onSelect(entry)
                    },
                )
            }
        }
    }
}

/** Answer-scoped opaque image keys mapped to packaged sample images for the demo. */
internal fun authorizedImagesForSample(sampleId: String): Map<String, String> =
    if (sampleId == "appblock-host-image") {
        mapOf(
            "hotel_entrance" to "images/hotel-1.webp",
            "hotel_lobby" to "images/hotel-2.webp",
        )
    } else {
        emptyMap()
    }

/**
 * Hands one recording to a new stream, one event every [INTERVAL_MS] (the pace the SDK's
 * `AnswerStream` compiles at by default), and counts what the stream did with each.
 */
internal class AnswerPlayback(
    private val events: List<AnswerStreamEvent>,
    initialImages: Map<String, String> = emptyMap(),
) {
    val stream = LittlePressSurfaceStream()
    var snapshots by mutableIntStateOf(0)
        private set
    var updates by mutableIntStateOf(0)
        private set
    var refused by mutableStateOf(emptyList<String>())
        private set
    var playing by mutableStateOf(false)
        private set
    var done by mutableStateOf(false)
        private set
    private var job: Job? = null
    @Volatile private var scripts = emptyMap<String, String>()
    @Volatile private var images = initialImages

    val allowedImageKeys: Set<String> = initialImages.keys

    fun imageReader(context: android.content.Context): AegisImageReader? {
        if (allowedImageKeys.isEmpty()) return null
        return AegisImageReader { key, maximum, cancellation ->
            CompletableFuture.supplyAsync {
                if (cancellation.isCancelled) return@supplyAsync null
                val path = images[key] ?: return@supplyAsync null
                runCatching { readPackaged(context, path, maximum, cancellation) }.getOrNull()
            }
        }
    }

    val scriptReader = AegisSourceReader { key, maximum, cancellation ->
        CompletableFuture.supplyAsync {
            check(!cancellation.isCancelled)
            val encoded = scripts[key] ?: error("source_unavailable")
            require(encoded.length <= ((maximum + 2) / 3) * 4)
            Base64.getDecoder().decode(encoded).also { require(it.size <= maximum) }
        }
    }

    /** Applies every event at once (how the unit tests check a whole recording). */
    fun applyAll() {
        events.forEach(::apply)
        done = true
    }

    /** Applies the events in [scope], one every [INTERVAL_MS]. */
    fun play(scope: CoroutineScope) {
        playing = true
        job = scope.launch {
            try {
                events.forEachIndexed { index, event ->
                    if (index > 0) delay(INTERVAL_MS)
                    apply(event)
                }
                done = true
            } finally {
                playing = false
            }
        }
    }

    /** Stops where it is; what was drawn stays. */
    fun stop() {
        job?.cancel()
        job = null
        playing = false
        done = false
        scripts = emptyMap()
        images = emptyMap()
    }

    private fun apply(event: AnswerStreamEvent) {
        val result = when (event) {
            is AnswerStreamEvent.Snapshot -> {
                val previous = scripts
                scripts = previous + event.scripts
                stream.snapshot(event.json).also {
                    if (it is SurfaceStreamResult.Applied) snapshots++ else scripts = previous
                }
            }
            is AnswerStreamEvent.Update -> stream.update(event.json).also { if (it is SurfaceStreamResult.Applied) updates++ }
        }
        if (result is SurfaceStreamResult.NeedsSnapshot) refused = refused + result.reason.wire
    }

    /** "Revision 25 · 1 snapshot · 24 updates · done", as the web page writes it. */
    fun status(chinese: Boolean): String {
        val revision = stream.revision ?: return ""
        fun text(english: String, chineseText: String) = if (chinese) chineseText else english
        val parts = mutableListOf(
            text("Revision $revision", "第 $revision 版"),
            text("$snapshots snapshot${if (snapshots == 1) "" else "s"}", "$snapshots 次快照"),
            text("$updates update${if (updates == 1) "" else "s"}", "$updates 次差量"),
        )
        if (refused.isNotEmpty()) {
            parts += text("${refused.size} refused (${refused.joinToString(", ")})", "${refused.size} 次被拒（${refused.joinToString("、")}）")
        }
        if (done) parts += text("done", "已完成")
        return parts.joinToString(" · ")
    }

    companion object {
        const val INTERVAL_MS = 150L
    }
}
