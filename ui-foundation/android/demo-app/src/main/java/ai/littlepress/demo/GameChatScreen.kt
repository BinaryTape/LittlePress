package ai.littlepress.demo

import ai.littlepress.sdk.aegis.*
import ai.littlepress.sdk.export.aegis.AegisRuntimeDecoder
import ai.littlepress.sdk.export.aegis.AegisRuntimeLimits
import ai.littlepress.sdk.export.aegis.AegisRuntimeReference
import android.content.Context
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import kotlinx.serialization.json.*
import java.security.MessageDigest
import java.util.concurrent.CompletableFuture

internal enum class GameExample(val assetId: String, val english: String, val chinese: String) {
    BREAKER("neon-breaker", "Neon Breaker", "星际砖阵"),
    SNAKE("snake", "Snake Garden", "贪吃蛇花园");
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun GameChatScreen(game: GameExample, onBack: () -> Unit) {
    val context = LocalContext.current
    val chinese = context.resources.configuration.locales[0].language == "zh"
    val title = if (chinese) game.chinese else game.english
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var view by remember { mutableStateOf<AegisView?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    val options = remember(game, chinese, attempt) { runCatching { gameOptions(context, game, chinese) } }
    BackHandler(onBack = onBack)
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) view?.controller?.pause()
            else if (event == Lifecycle.Event.ON_START) view?.controller?.resume()
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer); view?.controller?.dispose() }
    }
    Scaffold(topBar = { TopAppBar(title = { Text("Aegis") }, navigationIcon = {
        TextButton(onClick = onBack) { Text(if (chinese) "返回" else "Back") }
    }) }) { padding ->
        Column(Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                Surface(shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.secondaryContainer) {
                    Text(if (chinese) "我想玩$title。" else "Let’s play $title.", Modifier.padding(16.dp))
                }
            }
            Text(if (chinese) "助手" else "Assistant", style = MaterialTheme.typography.labelLarge)
            Card(Modifier.fillMaxWidth()) {
                Row(Modifier.fillMaxWidth().padding(12.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text(title, style = MaterialTheme.typography.titleMedium)
                    TextButton(onClick = { view?.controller?.dispose(); attempt++ }) { Text(if (chinese) "重新开局" else "Restart") }
                }
                options.fold(onSuccess = { configuration ->
                    key(game, attempt) {
                        AndroidView(factory = { AegisView(it, configuration).also { created -> view = created } }, modifier = Modifier.fillMaxWidth().height(540.dp),
                            onRelease = { it.controller.dispose() })
                    }
                }, onFailure = { Text(if (chinese) "无法读取游戏，请重试。" else "Game files unavailable. Retry.", Modifier.padding(16.dp)) })
            }
            Text(if (chinese) "交互示例 · 未调用模型" else "Interactive example · No model call", style = MaterialTheme.typography.bodySmall)
        }
    }
}

private fun gameOptions(context: Context, game: GameExample, chinese: Boolean): AegisViewOptions {
    // These readers are the transport seam. Raw JSON and JS use the delivery contract.
    val artifact = readPackaged(context, "example/${game.assetId}-artifact.json", 65536)
    val manifestBytes = readPackaged(context, "manifest.json", AegisRuntimeLimits.manifestBytes)
    val manifest = AegisRuntimeDecoder.decodeManifest(manifestBytes)
    val digest = MessageDigest.getInstance("SHA-256").digest(manifestBytes).joinToString("") { "%02x".format(it.toInt() and 255) }
    val pin = AegisRuntimeReference(manifest.runtimeId, manifest.runtimeVersion, digest)
    val rawState = AegisRuntimeDecoder.decodeState(readPackaged(context, "example/${game.assetId}-state.json", AegisRuntimeLimits.messageBytes))
    val snapshot = AegisStateSnapshot(rawState.revision, JsonObject(rawState.inputs + ("locale" to JsonPrimitive(if (chinese) "zh-CN" else "en"))))
    val binding = object : AegisStateBinding {
        override fun current() = snapshot
        override fun subscribe(listener: (AegisStateSnapshot) -> Unit) = AutoCloseable {}
        override fun commit(name: String, value: JsonElement, expectedRevision: Long) = CompletableFuture.failedFuture<AegisStateSnapshot>(IllegalArgumentException("output_not_declared"))
    }
    return AegisViewOptions(rawArtifact = artifact,
        policy = AegisPolicy(enabled = true, runtimes = listOf(pin), surfaceActions = emptySet(), registeredActions = emptySet(), clientEffects = emptySet(), fallbackText = if (chinese) "游戏暂不可用，请重试。" else "The game is unavailable. Retry."),
        sourceReader = AegisSourceReader { key, maximum, cancellation -> CompletableFuture.supplyAsync {
            require(key == "${game.assetId}.js")
            readPackaged(context, "example/$key", maximum, cancellation)
        } },
        runtimeReader = AegisRuntimeReader { key, maximum, cancellation -> CompletableFuture.supplyAsync {
            require(key in setOf("manifest.json", "bootstrap.html", "bootstrap.js", "display.js", "worker.js"))
            readPackaged(context, key, maximum, cancellation)
        } }, state = binding, actions = emptyMap(), environment = AegisEnvironment(theme = "dark", locale = if (chinese) "zh-CN" else "en"))
}
