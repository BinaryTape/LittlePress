package ai.littlepress.demo

import ai.littlepress.sdk.aegis.*
import kotlinx.serialization.json.*
import ai.littlepress.sdk.export.aegis.AegisRuntimeDecoder
import ai.littlepress.sdk.export.aegis.AegisRuntimeLimits
import ai.littlepress.sdk.export.aegis.AegisRuntimeReference
import android.content.Context
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import java.security.MessageDigest
import java.util.concurrent.CompletableFuture

/** The two games run on the first program runtime, which draws in a box of a fixed height. */
private val GAMES = setOf("neon-breaker", "snake")
private const val GAME_HEIGHT_DP = 540

/** One packaged program, from the top of the screen. */
@Composable
internal fun ProgramExampleScreen(id: String, title: String, onBack: () -> Unit) {
    val t = demoText()
    var run by remember { mutableIntStateOf(0) }
    BackHandler(onBack = onBack)
    Scaffold(
        topBar = {
            DemoTopBar(title, TopBarButton.Back(onBack)) {
                MoreMenu(listOf(MoreItem(t("Start over", "从头开始"), "more-restart") { run++ }))
            }
        },
        containerColor = MaterialTheme.colorScheme.background,
    ) { padding ->
        ExamplePage(Modifier.padding(padding)) {
            key(id, run) {
                if (id == "kyoto") CityWalkExample() else PackagedProgram(id)
            }
        }
    }
}

@Composable
private fun PackagedProgram(id: String) {
    val t = demoText()
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val environment = LocalProgramLook.current?.environment(if (t.chinese) "zh-CN" else "en")
    val game = id in GAMES
    val options = remember {
        runCatching {
            if (game) gameOptions(context, id, t.chinese)
            else uiProgramOptions(context, requireNotNull(loadUiExample(context, id)) { "No program named $id" }, environment = environment) {}
        }
    }
    var view by remember { mutableStateOf<AegisView?>(null) }
    // A new theme, text size or light/dark redraws the running program; the games have one look.
    LaunchedEffect(view, environment) {
        if (!game && environment != null) runCatching { view?.controller?.updateEnvironment(environment) }
    }
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) view?.controller?.pause()
            else if (event == Lifecycle.Event.ON_START) view?.controller?.resume()
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    options.fold(
        onSuccess = { configuration ->
            AndroidView(
                factory = { AegisView(it, configuration).also { created -> view = created } },
                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).then(if (game) Modifier.height(GAME_HEIGHT_DP.dp) else Modifier.wrapContentHeight()),
                onRelease = { it.controller.dispose() },
            )
        },
        onFailure = { ProblemCard(t("This program could not be read.", "无法读取这个小程序。")) },
    )
}

private fun gameOptions(context: Context, id: String, chinese: Boolean): AegisViewOptions {
    // These readers are the transport seam. Raw JSON and JS use the delivery contract.
    val artifact = readPackaged(context, "example/$id-artifact.json", 65536)
    val manifestBytes = readPackaged(context, "manifest.json", AegisRuntimeLimits.manifestBytes)
    val manifest = AegisRuntimeDecoder.decodeManifest(manifestBytes)
    val digest = MessageDigest.getInstance("SHA-256").digest(manifestBytes).joinToString("") { "%02x".format(it.toInt() and 255) }
    val pin = AegisRuntimeReference(manifest.runtimeId, manifest.runtimeVersion, digest)
    val rawState = AegisRuntimeDecoder.decodeState(readPackaged(context, "example/$id-state.json", AegisRuntimeLimits.messageBytes))
    val snapshot = AegisStateSnapshot(rawState.revision, JsonObject(rawState.inputs + ("locale" to JsonPrimitive(if (chinese) "zh-CN" else "en"))))
    val binding = object : AegisStateBinding {
        override fun current() = snapshot
        override fun subscribe(listener: (AegisStateSnapshot) -> Unit) = AutoCloseable {}
        override fun commit(name: String, value: JsonElement, expectedRevision: Long) = CompletableFuture.failedFuture<AegisStateSnapshot>(IllegalArgumentException("output_not_declared"))
    }
    return AegisViewOptions(rawArtifact = artifact,
        policy = AegisPolicy(enabled = true, runtimes = listOf(pin), surfaceActions = emptySet(), registeredActions = emptySet(), clientEffects = emptySet(), fallbackText = if (chinese) "游戏暂不可用，请重试。" else "The game is unavailable. Retry."),
        sourceReader = AegisSourceReader { key, maximum, cancellation -> CompletableFuture.supplyAsync {
            require(key == "$id.js")
            readPackaged(context, "example/$key", maximum, cancellation)
        } },
        runtimeReader = AegisRuntimeReader { key, maximum, cancellation -> CompletableFuture.supplyAsync {
            require(key in setOf("manifest.json", "bootstrap.html", "bootstrap.js", "display.js", "worker.js"))
            readPackaged(context, key, maximum, cancellation)
        } }, state = binding, actions = emptyMap(), environment = AegisEnvironment(theme = "dark", locale = if (chinese) "zh-CN" else "en"))
}
