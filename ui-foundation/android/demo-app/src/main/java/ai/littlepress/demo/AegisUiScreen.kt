package ai.littlepress.demo

import ai.littlepress.sdk.aegis.*
import ai.littlepress.sdk.export.aegis.AegisRuntimeReference
import ai.littlepress.sdk.export.aegis.AegisUiRuntimeDecoder
import ai.littlepress.sdk.export.aegis.AegisUiRuntimeLimits
import android.content.Context
import android.util.Log
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.serialization.json.*
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.CompletableFuture

/** What the column's programs did, for device tests: statuses by program instance, and reports. */
internal object AegisUiStats {
    /** Every status each card has reached, by card index. */
    val statuses = java.util.concurrent.ConcurrentHashMap<Int, MutableSet<String>>()
    val reports = java.util.concurrent.atomic.AtomicInteger()
    /** The latest status of each card. */
    val latest = java.util.concurrent.ConcurrentHashMap<Int, String>()
    /** Every status each card reported, in order. */
    val history = java.util.concurrent.ConcurrentHashMap<Int, MutableList<String>>()
    fun record(card: Int, status: String) {
        statuses.getOrPut(card) { java.util.concurrent.ConcurrentHashMap.newKeySet() }.add(status)
        latest[card] = status
        history.getOrPut(card) { java.util.Collections.synchronizedList(ArrayList()) }.add(status)
    }
    /** Cards that reached [status]; `failed` also counts `failed:<code>`. */
    fun count(status: String) = statuses.values.count { reached -> reached.any { it == status || it.startsWith("$status:") } }
    fun clear() { statuses.clear(); latest.clear(); history.clear() }
    private fun steps(card: Int) = history[card]?.let { synchronized(it) { it.toList() } }.orEmpty().zipWithNext()
    /** Times the card came back to the screen as it was left: suspended, then straight to ready. */
    fun keptReturns(card: Int) = steps(card).count { (from, to) -> from == "suspended" && to == "ready" }
    /** Times the card's program started over after it was released or its view disposed. */
    fun restarts(card: Int) = steps(card).count { (from, to) -> (from == "released" || from == "disposed") && to == "loading" }
}

/** Where the `aegis-quickjs-ui` runtime and its examples are packaged (see build.gradle.kts). */
private const val UI_RUNTIME_DIR = "2.0.0"
/** The cinematic 3D examples run on 2.2.0, the runtime that draws their scene effects. */
private const val UI_SCENE_RUNTIME_DIR = "2.2.0"
/** The three.js example needs 2.3.0, the runtime that runs scene scripts. */
private const val UI_SCRIPT_RUNTIME_DIR = "2.3.0"
private val UI_RUNTIME_KEYS = setOf("manifest.json", "bootstrap.html", "bootstrap.js", "display.js", "worker.js")

/**
 * One program for the `aegis-quickjs-ui` runtime: compiled source, plus the Host side the run
 * page's meta file describes (declared inputs and outputs, actions and their consequence, the
 * starting state). [sceneScripts] lets its `<ThreeScene>` draw with three.js.
 */
internal class UiProgram(
    val name: String, val source: ByteArray, val meta: JsonObject,
    val runtimeDir: String = UI_RUNTIME_DIR, val sceneScripts: Boolean = false,
)

/** The packaged examples, each with the runtime it runs on. */
private val UI_EXAMPLES: Map<String, String> = buildMap {
    listOf("projectile", "bounce", "budget", "orbits", "surface").forEach { put(it, UI_RUNTIME_DIR) }
    listOf("world-obeys", "galaxy-forge", "shape-shifter", "sunset-flock", "data-city", "glass-nave", "seed-hill").forEach { put(it, UI_SCENE_RUNTIME_DIR) }
    put("pump-station", UI_SCRIPT_RUNTIME_DIR)
}

/** The packaged example [name], or null when the runtime has none of that name. */
internal fun loadUiExample(context: Context, name: String): UiProgram? {
    val runtimeDir = UI_EXAMPLES[name] ?: return null
    val artifact = Json.parseToJsonElement(readPackaged(context, "$runtimeDir/example/$name-artifact.json", 65536).decodeToString()).jsonObject
    val state = Json.parseToJsonElement(readPackaged(context, "$runtimeDir/example/$name-state.json", 65536).decodeToString())
    val actions = buildJsonObject { artifact["required_actions"]?.jsonArray?.forEach { put(it.jsonPrimitive.content, "confirm") } }
    return UiProgram(name, readPackaged(context, "$runtimeDir/example/$name.js", AegisUiRuntimeLimits.runtimeBytes),
        buildJsonObject {
            put("inputs", artifact["inputs"] ?: JsonObject(emptyMap()))
            put("outputs", artifact["outputs"] ?: JsonObject(emptyMap()))
            put("actions", actions)
            put("state", state)
        }, runtimeDir, sceneScripts = runtimeDir == UI_SCRIPT_RUNTIME_DIR)
}

/**
 * The programs the scroll test shows: the runtime's packaged examples, then any program pushed to
 * the app's files (`adb push x.js x.json /sdcard/Android/data/ai.littlepress.demo/files/aegis-ui/`),
 * which is how the benchmark's generated programs reach a device without a rebuild.
 */
internal fun loadUiPrograms(context: Context): List<UiProgram> {
    val packaged = UI_EXAMPLES.keys.mapNotNull { name -> runCatching { loadUiExample(context, name) }.getOrNull() }
    val folder = context.getExternalFilesDir("aegis-ui")
    val pushed = folder?.listFiles { file -> file.extension == "js" }.orEmpty().sortedBy { it.name }.map { file ->
        val meta = File(file.parentFile, "${file.nameWithoutExtension}.json").takeIf { it.isFile }
            ?.let { Json.parseToJsonElement(it.readText()).jsonObject } ?: JsonObject(emptyMap())
        UiProgram(file.nameWithoutExtension, file.readBytes(), meta)
    }
    return packaged + pushed
}

private fun sha256(bytes: ByteArray): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it.toInt() and 255) }

/** Allow-list the exact installed Answer runtimes (2.0.0, 2.1.0, 2.2.0 and 2.3.0) and read only their declared files. */
internal fun installedAnswerRuntime(context: Context): (AegisRuntimeReference) -> AegisRuntimeReader? {
    val readers = buildMap<AegisRuntimeReference, AegisRuntimeReader> {
        for (versionDir in listOf("2.0.0", "2.1.0", "2.2.0", "2.3.0")) {
            val bytes = runCatching {
                readPackaged(context, "$versionDir/manifest.json", AegisUiRuntimeLimits.manifestBytes)
            }.getOrNull() ?: continue
            val manifest = AegisUiRuntimeDecoder.decodeManifest(bytes)
            val installed = AegisRuntimeReference(manifest.runtimeId, manifest.runtimeVersion, sha256(bytes))
            val moduleKeys = manifest.modules.mapTo(HashSet()) { it.assetKey }
            put(installed, AegisRuntimeReader { key, maximum, cancellation ->
                CompletableFuture.supplyAsync {
                    require(key in UI_RUNTIME_KEYS || key in moduleKeys)
                    readPackaged(context, "$versionDir/$key", maximum, cancellation)
                }
            })
        }
    }
    return { requested -> readers[requested] }
}

/** Builds the delivery for one program, the way a Host receives it from LittlePress. */
internal fun uiProgramOptions(
    context: Context, program: UiProgram, card: Int = -1, environment: AegisEnvironment? = null, onReport: (AegisReport) -> Unit,
): AegisViewOptions {
    val manifestBytes = readPackaged(context, "${program.runtimeDir}/manifest.json", AegisUiRuntimeLimits.manifestBytes)
    val manifest = AegisUiRuntimeDecoder.decodeManifest(manifestBytes)
    val pin = AegisRuntimeReference(manifest.runtimeId, manifest.runtimeVersion, sha256(manifestBytes))
    val actions = program.meta["actions"]?.jsonObject.orEmpty()
    val artifact = buildJsonObject {
        put("schema_version", "1.0"); put("artifact_id", program.name.replace(Regex("[^A-Za-z0-9._-]"), "-").take(120))
        put("artifact_revision", 1); put("bridge_version", 1)
        put("runtime", buildJsonObject { put("id", pin.id); put("version", pin.version); put("manifest_sha256", pin.manifestSha256) })
        put("source", buildJsonObject {
            put("asset_key", "program.js"); put("media_type", "text/javascript")
            put("size_bytes", program.source.size); put("sha256", sha256(program.source))
        })
        put("dependencies", JsonArray(emptyList()))
        put("inputs", program.meta["inputs"] ?: JsonObject(emptyMap()))
        put("outputs", program.meta["outputs"] ?: JsonObject(emptyMap()))
        put("required_actions", JsonArray(actions.keys.map(::JsonPrimitive)))
        put("client_effects", JsonArray(emptyList()))
        put("fallback", buildJsonObject { put("text", "The program is unavailable.") })
    }
    val start = program.meta["state"]?.jsonObject
    var snapshot = AegisStateSnapshot(start?.get("revision")?.jsonPrimitive?.long ?: 0, start?.get("inputs")?.jsonObject ?: JsonObject(emptyMap()))
    val listeners = mutableSetOf<(AegisStateSnapshot) -> Unit>()
    val declaredInputs = program.meta["inputs"]?.jsonObject?.keys.orEmpty()
    val binding = object : AegisStateBinding {
        override fun current() = snapshot
        override fun subscribe(listener: (AegisStateSnapshot) -> Unit): AutoCloseable { listeners += listener; return AutoCloseable { listeners -= listener } }
        override fun commit(name: String, value: JsonElement, expectedRevision: Long): CompletableFuture<AegisStateSnapshot> {
            if (expectedRevision != snapshot.revision) return CompletableFuture.failedFuture(IllegalStateException("stale_revision"))
            Log.i("AegisUi", "output ${program.name} $name ${value.toString().take(200)}")
            snapshot = AegisStateSnapshot(snapshot.revision + 1,
                if (name in declaredInputs) JsonObject(snapshot.inputs + (name to value)) else snapshot.inputs)
            listeners.toList().forEach { it(snapshot) }
            return CompletableFuture.completedFuture(snapshot)
        }
    }
    val registrations = actions.mapValues { (name, consequence) ->
        val confirm = consequence.jsonPrimitive.content == "confirm"
        AegisAction(
            consequence = if (confirm) AegisConsequence.Confirm else AegisConsequence.None,
            decode = { it },
            authorize = { true },
            describe = if (confirm) { args -> AegisConfirmation(name,
                (args as? JsonObject).orEmpty().map { (key, value) -> AegisConfirmation.Field(key, key, (value as? JsonPrimitive)?.contentOrNull ?: value.toString()) })
            } else null,
            handle = { args ->
                Log.i("AegisUi", "action ${program.name} $name ${args.toString().take(200)}")
                CompletableFuture.completedFuture(AegisActionOutcome.Succeeded(JsonNull))
            },
        )
    }
    val chinese = context.resources.configuration.locales[0].language == "zh"
    return AegisViewOptions(
        rawArtifact = artifact.toString().toByteArray(),
        policy = AegisPolicy(enabled = true, runtimes = listOf(pin), surfaceActions = registrations.keys, registeredActions = registrations.keys,
            clientEffects = emptySet(), fallbackText = "The program is unavailable."),
        sourceReader = AegisSourceReader { key, maximum, _ -> CompletableFuture.supplyAsync {
            require(key == "program.js" && program.source.size <= maximum)
            program.source
        } },
        runtimeReader = AegisRuntimeReader { key, maximum, cancellation -> CompletableFuture.supplyAsync {
            require(key in UI_RUNTIME_KEYS || manifest.modules.any { it.assetKey == key })
            readPackaged(context, "${program.runtimeDir}/$key", maximum, cancellation)
        } },
        state = binding,
        actions = registrations,
        environment = environment ?: AegisEnvironment(locale = if (chinese) "zh-CN" else "en"),
        onStatus = { Log.i("AegisUi", "status $card ${program.name} $it"); if (card >= 0) AegisUiStats.record(card, it) },
        onReport = { report -> Log.i("AegisUi", "report ${program.name} ${report.name}"); AegisUiStats.reports.incrementAndGet(); onReport(report) },
        sceneScripts = program.sceneScripts,
    )
}

/**
 * A chat-like column of `aegis-quickjs-ui` programs, repeated until there are at least
 * [minimumCards] cards, to check that scrolling through many programs stays within memory.
 */
@Composable
internal fun AegisUiScreen(minimumCards: Int, onBack: () -> Unit) {
    val context = LocalContext.current
    val programs = remember { runCatching { loadUiPrograms(context) }.getOrElse { emptyList() } }
    val cards = remember(programs, minimumCards) {
        if (programs.isEmpty()) emptyList() else List(maxOf(programs.size, minimumCards)) { programs[it % programs.size] }
    }
    var lastReport by remember { mutableStateOf<String?>(null) }
    // The Host's side of each card (its state, its actions) outlives the card's view, and the
    // views live in a store, so a card that comes back is the same program as it was left.
    val optionsByCard = remember(cards) { HashMap<Int, Result<AegisViewOptions>>() }
    val store = remember { AegisViewStore() }
    DisposableEffect(store) { onDispose { store.clear() } }
    BackHandler(onBack = onBack)
    val t = demoText()
    Scaffold(topBar = { DemoTopBar(t("Program scroll test", "程序滚动测试"), TopBarButton.Back(onBack)) }) { padding ->
        LazyColumn(Modifier.fillMaxSize().padding(padding), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            item { Text(lastReport ?: "${cards.size} programs · ${programs.size} distinct", style = MaterialTheme.typography.bodySmall) }
            itemsIndexed(cards, key = { index, _ -> index }) { index, program ->
                Card(Modifier.fillMaxWidth()) {
                    Text("${index + 1}. ${program.name}", Modifier.padding(12.dp), style = MaterialTheme.typography.titleSmall)
                    val options = optionsByCard.getOrPut(index) {
                        runCatching { uiProgramOptions(context, program, index) { lastReport = "${program.name}: ${it.name}" } }
                    }
                    options.fold(onSuccess = { configuration ->
                        // No onRelease: a view the list lets go of stays in the store, off the screen.
                        AndroidView(factory = { store.view(index, it, configuration) }, modifier = Modifier.fillMaxWidth().wrapContentHeight())
                    }, onFailure = { Text("Unavailable: ${it.message}", Modifier.padding(12.dp)) })
                }
            }
        }
    }
}
