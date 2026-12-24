package ai.littlepress.demo.live

import ai.littlepress.sdk.aegis.AegisAction
import ai.littlepress.sdk.aegis.AegisActionOutcome
import ai.littlepress.sdk.aegis.AegisConfirmation
import ai.littlepress.sdk.aegis.AegisConsequence
import ai.littlepress.sdk.aegis.AegisEnvironment
import ai.littlepress.sdk.aegis.AegisPolicy
import ai.littlepress.sdk.aegis.AegisRuntimeReader
import ai.littlepress.sdk.aegis.AegisSourceReader
import ai.littlepress.sdk.aegis.AegisStateBinding
import ai.littlepress.sdk.aegis.AegisStateSnapshot
import ai.littlepress.sdk.aegis.AegisView
import ai.littlepress.sdk.aegis.AegisViewOptions
import ai.littlepress.sdk.export.aegis.AegisRuntimeReference
import ai.littlepress.sdk.export.aegis.AegisUiRuntimeDecoder
import ai.littlepress.sdk.export.aegis.AegisUiRuntimeLimits
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import java.io.ByteArrayOutputStream
import java.security.MessageDigest
import java.util.concurrent.CompletableFuture

/** Events the running Aegis program produces for the text agent (`report`, `output`, `action`). */
data class SurfaceEvent(val kind: String, val name: String, val data: JsonElement?)

/**
 * The program stage backed by [AegisView], mirroring `playground/web/src/playground/aegis/live/surface.ts`.
 *
 * One program runs at a time inside [container]; showing a newer job disposes the earlier [AegisView].
 * [container] itself is a stable [FrameLayout]: [moveTo] and [leave] carry it between the
 * conversation, the call, the wide layout and [parking] without restarting the running program.
 */
class AegisLiveSurfaceHost(
    context: Context,
    private val environmentProvider: () -> AegisEnvironment,
    private val onEvent: (jobId: String, event: SurfaceEvent) -> Unit,
    private val onStatus: (jobId: String, status: String) -> Unit,
    /** Where an environment the program refused is reported, for whoever is debugging. */
    private val logWarning: (String) -> Unit = {},
) {
    private val appContext = context.applicationContext
    private val main = Handler(Looper.getMainLooper())

    /** Stable host container placed inside Compose `AndroidView`. */
    val container: FrameLayout = FrameLayout(context).apply {
        layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
    }

    /**
     * Where [container] waits, attached and unseen, while no screen shows it. A program detached from
     * the window is one the SDK may release (`AegisOffscreen`): when another program leaves the
     * screen, after some minutes, or when the app goes to the background. Then it would start over.
     */
    val parking: FrameLayout = FrameLayout(context).apply { visibility = View.INVISIBLE }

    private var currentJobId: String? = null
    private var currentView: AegisView? = null
    private var currentBinding: LiveStateBinding? = null

    val jobId: String? get() = currentJobId

    /** Shows the program in [frame], taking it from where it was without restarting it. */
    fun moveTo(frame: ViewGroup) {
        (container.parent as? ViewGroup)?.removeView(container)
        frame.addView(container, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }

    /** [frame] is going away: unless the program has moved on already, it waits in [parking], paused, at the size it had. */
    fun leave(frame: ViewGroup) {
        if (container.parent !== frame) return
        val size = FrameLayout.LayoutParams(container.width, container.height)
        frame.removeView(container)
        parking.addView(container, size)
        currentView?.controller?.pause()
    }

    private val runtimes = HashMap<String, PackagedRuntime>()

    /**
     * Verifies [artifact]'s SHA-256 digest and mounts it into [container] on the main thread.
     * It runs on the packaged runtime it was checked on. Throws if the digest does not match, or if
     * this app does not have those very runtime files.
     */
    fun show(artifact: LiveArtifact) {
        val sourceBytes = artifact.program.toByteArray(Charsets.UTF_8)
        if (artifact.sha256.isNotBlank() && sha256Hex(sourceBytes) != artifact.sha256) {
            throw IllegalStateException("The program does not match its digest.")
        }
        val runtime = runtimeFor(artifact.runtime)
        val meta = artifact.hostMeta ?: JsonObject(emptyMap())
        val inputsSchema = meta["inputs"] as? JsonObject ?: JsonObject(emptyMap())
        val outputsSchema = meta["outputs"] as? JsonObject ?: JsonObject(emptyMap())
        val actionsSchema = meta["actions"] as? JsonObject ?: JsonObject(emptyMap())
        val initialState = meta["state"] as? JsonObject
        val initialRevision = initialState?.get("revision")?.jsonPrimitive?.longOrNull ?: 0L
        val initialInputs = initialState?.get("inputs") as? JsonObject ?: JsonObject(emptyMap())

        val binding = LiveStateBinding(
            declaredInputs = inputsSchema.keys,
            initial = AegisStateSnapshot(initialRevision, initialInputs),
            onOutput = { name, value -> onEvent(artifact.jobId, SurfaceEvent("output", name, value)) },
        )

        val registrations = actionsSchema.mapValues { (name, rawConsequence) ->
            val confirm = (rawConsequence as? JsonPrimitive)?.contentOrNull == "confirm"
            AegisAction(
                consequence = if (confirm) AegisConsequence.Confirm else AegisConsequence.None,
                decode = { it },
                authorize = { true },
                describe = if (confirm) { args ->
                    AegisConfirmation(
                        title = name,
                        fields = (args as? JsonObject).orEmpty().map { (key, value) ->
                            AegisConfirmation.Field(key, key, (value as? JsonPrimitive)?.contentOrNull ?: value.toString())
                        },
                    )
                } else null,
                handle = { args ->
                    onEvent(artifact.jobId, SurfaceEvent("action", name, args))
                    CompletableFuture.completedFuture(AegisActionOutcome.Succeeded(JsonNull))
                },
            )
        }

        val artifactEnvelope = buildJsonObject {
            put("schema_version", "1.0")
            put("artifact_id", "job-${artifact.jobId}".replace(Regex("[^A-Za-z0-9._-]"), "-").take(64))
            put("artifact_revision", 1)
            put("bridge_version", 1)
            put("runtime", buildJsonObject {
                put("id", runtime.pin.id)
                put("version", runtime.pin.version)
                put("manifest_sha256", runtime.pin.manifestSha256)
            })
            put("source", buildJsonObject {
                put("asset_key", "program.js")
                put("media_type", "text/javascript")
                put("size_bytes", sourceBytes.size)
                put("sha256", sha256Hex(sourceBytes))
            })
            put("dependencies", JsonArray(emptyList()))
            put("inputs", inputsSchema)
            put("outputs", outputsSchema)
            put("required_actions", JsonArray(registrations.keys.map(::JsonPrimitive)))
            put("client_effects", JsonArray(emptyList()))
            put("fallback", buildJsonObject { put("text", "The program is unavailable.") })
        }

        val options = AegisViewOptions(
            rawArtifact = artifactEnvelope.toString().toByteArray(Charsets.UTF_8),
            policy = AegisPolicy(
                enabled = true,
                runtimes = listOf(runtime.pin),
                surfaceActions = registrations.keys,
                registeredActions = registrations.keys,
                clientEffects = emptySet(),
                fallbackText = "The program is unavailable.",
            ),
            sourceReader = AegisSourceReader { key, maximum, _ ->
                CompletableFuture.supplyAsync {
                    require(key == "program.js" && sourceBytes.size <= maximum)
                    sourceBytes
                }
            },
            runtimeReader = AegisRuntimeReader { key, maximum, _ ->
                CompletableFuture.supplyAsync {
                    require(key in UI_RUNTIME_KEYS || key in runtime.moduleKeys)
                    readAssetBytes(appContext, "${runtime.pin.version}/$key", maximum)
                }
            },
            state = binding,
            actions = registrations,
            environment = environmentProvider(),
            onStatus = { status -> main.post { onStatus(artifact.jobId, status) } },
            onReport = { report -> onEvent(artifact.jobId, SurfaceEvent("report", report.name, report.data)) },
            autoHeight = true,
            sceneScripts = artifact.sceneScripts,
        )

        disposeCurrent()
        currentJobId = artifact.jobId
        currentBinding = binding
        val view = AegisView(container.context, options)
        currentView = view
        container.addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }

    /**
     * Sends the Host's environment now to the running program, which redraws in place with the new
     * appearance. An unchanged environment is ignored by [AegisView]. One the runtime's schema
     * refuses (`invalid_environment`) is logged and the program keeps the environment it has.
     */
    fun updateEnvironment() {
        val view = currentView ?: return
        try {
            view.controller.updateEnvironment(environmentProvider())
        } catch (error: IllegalArgumentException) {
            logWarning("program $currentJobId kept its environment: ${error.message}")
        }
    }

    /** Fast path: push a new Host input value into the running program without regenerating it. */
    fun setInput(name: String, value: JsonElement): Boolean = currentBinding?.setInput(name, value) ?: false

    fun clear() {
        disposeCurrent()
    }

    private fun disposeCurrent() {
        currentJobId = null
        currentBinding = null
        val old = currentView
        currentView = null
        container.removeAllViews()
        old?.controller?.dispose()
    }

    private fun runtimeFor(pin: AegisRuntimeReference?): PackagedRuntime {
        val version = pin?.version ?: DEFAULT_RUNTIME
        val runtime = if (version !in RUNTIMES) null else runtimes.getOrPut(version) { loadPackagedRuntime(appContext, version) }
        if (runtime == null || (pin != null && pin != runtime.pin)) {
            throw IllegalStateException("The program was checked on other runtime files than this app has ($version).")
        }
        return runtime
    }

    private class PackagedRuntime(val pin: AegisRuntimeReference, val moduleKeys: Set<String>)

    companion object {
        /** The packaged runtimes, one asset folder each, and the one for a program that names none. */
        private val RUNTIMES = setOf("2.0.0", "2.1.0", "2.2.0", "2.3.0")
        private const val DEFAULT_RUNTIME = "2.0.0"
        private val UI_RUNTIME_KEYS = setOf("manifest.json", "bootstrap.html", "bootstrap.js", "display.js", "worker.js")

        private fun loadPackagedRuntime(context: Context, version: String): PackagedRuntime {
            val manifestBytes = readAssetBytes(context, "$version/manifest.json", AegisUiRuntimeLimits.manifestBytes)
            val manifest = AegisUiRuntimeDecoder.decodeManifest(manifestBytes)
            val pin = AegisRuntimeReference(manifest.runtimeId, manifest.runtimeVersion, sha256Hex(manifestBytes))
            val moduleKeys = manifest.modules.map { it.assetKey }.toSet()
            return PackagedRuntime(pin, moduleKeys)
        }

        private fun readAssetBytes(context: Context, path: String, maximum: Int): ByteArray {
            context.assets.open(path).use { input ->
                val out = ByteArrayOutputStream()
                val buf = ByteArray(8192)
                var total = 0
                while (true) {
                    val read = input.read(buf)
                    if (read <= 0) break
                    total += read
                    require(total <= maximum) { "asset $path exceeds $maximum bytes" }
                    out.write(buf, 0, read)
                }
                return out.toByteArray()
            }
        }
    }
}

/**
 * Thread-safe [AegisStateBinding] shared between the running [AegisView] and voice `set_ui_value`
 * updates. Both program-initiated `commit` and Host-initiated `setInput` bump the revision and
 * notify all subscribers.
 */
internal class LiveStateBinding(
    private val declaredInputs: Set<String>,
    initial: AegisStateSnapshot,
    private val onOutput: (name: String, value: JsonElement) -> Unit,
) : AegisStateBinding {
    private val lock = Any()
    private var snapshot = initial
    private val listeners = LinkedHashSet<(AegisStateSnapshot) -> Unit>()

    override fun current(): AegisStateSnapshot = synchronized(lock) { snapshot }

    override fun subscribe(listener: (AegisStateSnapshot) -> Unit): AutoCloseable {
        synchronized(lock) { listeners += listener }
        return AutoCloseable { synchronized(lock) { listeners -= listener } }
    }

    override fun commit(name: String, value: JsonElement, expectedRevision: Long): CompletableFuture<AegisStateSnapshot> {
        val next: AegisStateSnapshot
        val targets: List<(AegisStateSnapshot) -> Unit>
        synchronized(lock) {
            if (expectedRevision != snapshot.revision) {
                return CompletableFuture.failedFuture(IllegalStateException("stale_revision"))
            }
            val updatedInputs = if (name in declaredInputs) JsonObject(snapshot.inputs + (name to value)) else snapshot.inputs
            next = AegisStateSnapshot(snapshot.revision + 1, updatedInputs)
            snapshot = next
            targets = listeners.toList()
        }
        for (listener in targets) listener(next)
        onOutput(name, value)
        return CompletableFuture.completedFuture(next)
    }

    fun setInput(name: String, value: JsonElement): Boolean {
        val next: AegisStateSnapshot
        val targets: List<(AegisStateSnapshot) -> Unit>
        synchronized(lock) {
            if (name !in declaredInputs) return false
            next = AegisStateSnapshot(snapshot.revision + 1, JsonObject(snapshot.inputs + (name to value)))
            snapshot = next
            targets = listeners.toList()
        }
        for (listener in targets) listener(next)
        return true
    }
}

internal fun sha256Hex(bytes: ByteArray): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it.toInt() and 0xff) }
