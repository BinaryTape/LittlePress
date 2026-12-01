package ai.littlepress.demo

import ai.littlepress.sdk.export.aegis.AegisArtifactDecoder
import ai.littlepress.sdk.export.aegis.AegisDecodeResult
import ai.littlepress.sdk.export.aegis.AegisRuntimeDecoder
import ai.littlepress.sdk.export.aegis.AegisRuntimeLimits
import ai.littlepress.sdk.export.aegis.AegisState
import ai.littlepress.sdk.aegis.AegisEnvironment
import ai.littlepress.sdk.aegis.AegisAction
import ai.littlepress.sdk.aegis.AegisActionOutcome
import ai.littlepress.sdk.aegis.AegisCancellation
import ai.littlepress.sdk.aegis.AegisConsequence
import ai.littlepress.sdk.aegis.AegisPolicy
import ai.littlepress.sdk.aegis.AegisPrewarm
import ai.littlepress.sdk.export.aegis.AegisRuntimeReference
import ai.littlepress.sdk.aegis.AegisRuntimeReader
import ai.littlepress.sdk.aegis.AegisSourceReader
import ai.littlepress.sdk.aegis.AegisStateBinding
import ai.littlepress.sdk.aegis.AegisStateSnapshot
import ai.littlepress.sdk.aegis.AegisView
import ai.littlepress.sdk.aegis.AegisViewOptions
import android.content.Context
import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.TextButton
import androidx.compose.material3.lightColorScheme
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.selectable
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.Alignment
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.composables.icons.lucide.Check
import com.composables.icons.lucide.Lucide
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import kotlinx.coroutines.delay
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.security.MessageDigest
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage

internal data class DemoPlace(val id: String, val label: String, val description: String = "", val duration: String = "", val hours: String = "", val metadata: JsonObject = buildJsonObject { put("id", id); put("label", label) })
internal data class DemoAegisSeed(val revision: Long, val places: List<DemoPlace>, val selectedPlaceId: String?)

/** Convert packaged example inputs into Host state, rejecting unknown business identities. */
internal fun decodeDemoAegisSeed(state: AegisState): DemoAegisSeed {
    require(state.inputs.keys == setOf("places", "selectedPlaceId", "itinerary"))
    val placesValue = state.inputs.getValue("places") as? JsonArray ?: error("Invalid place list")
    require(placesValue.size in 1..20)
    val places = placesValue.map { value ->
        val place = value as? JsonObject ?: error("Invalid place")
        require(place.keys.containsAll(setOf("id", "label", "description", "duration", "hours")))
        val id = (place["id"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: error("Invalid place ID")
        val label = (place["label"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: error("Invalid place label")
        require(id in setOf("coffee", "garden", "museum") && label.isNotBlank() && label.length <= 80)
        DemoPlace(id, label, place.getValue("description").jsonPrimitive.content, place.getValue("duration").jsonPrimitive.content, place.getValue("hours").jsonPrimitive.content, place)
    }
    require(places.map(DemoPlace::id).distinct().size == places.size)
    require((state.inputs["itinerary"] as? JsonArray)?.isEmpty() == true)
    val selectedValue = state.inputs.getValue("selectedPlaceId")
    val selected = if (selectedValue == JsonNull) null else
        (selectedValue as? JsonPrimitive)?.takeIf { it.isString }?.content ?: error("Invalid selection")
    require(selected == null || places.any { it.id == selected })
    return DemoAegisSeed(state.revision, places, selected)
}

internal class DemoSelection(seed: DemoAegisSeed) : AegisStateBinding {
    val places = seed.places
    private val placeInput = JsonArray(places.map { it.metadata })
    var selected by mutableStateOf(seed.selectedPlaceId)
        private set
    var itinerary by mutableStateOf<List<Pair<String, String>>>(emptyList())
        private set
    private var revision = seed.revision
    private val listeners = mutableSetOf<(AegisStateSnapshot) -> Unit>()

    override fun current() = AegisStateSnapshot(revision, buildJsonObject {
        put("places", placeInput)
        put("selectedPlaceId", selected?.let(::JsonPrimitive) ?: JsonNull)
        put("itinerary", JsonArray(itinerary.map { (id, period) -> buildJsonObject { put("placeId", id); put("period", period) } }))
    })

    override fun subscribe(listener: (AegisStateSnapshot) -> Unit): AutoCloseable {
        listeners.add(listener)
        return AutoCloseable { listeners.remove(listener) }
    }

    override fun commit(name: String, value: JsonElement, expectedRevision: Long): CompletionStage<AegisStateSnapshot> {
        val requested = if (value == JsonNull) null else (value as? JsonPrimitive)?.takeIf { it.isString }?.content
        if (name != "selectedPlaceId" || (value != JsonNull && requested == null) ||
            (requested != null && places.none { it.id == requested }) || revision != expectedRevision) {
            return CompletableFuture.failedFuture(IllegalArgumentException("invalid_selection"))
        }
        choose(requested)
        return CompletableFuture.completedFuture(current())
    }

    fun plan(id: String, period: String): Boolean {
        if (selected != id || !contains(id) || period !in setOf("morning", "afternoon")) return false
        itinerary = (itinerary.filter { it.first != id } + (id to period)).sortedBy { it.second == "afternoon" }
        revision++
        val snapshot = current()
        listeners.toList().forEach { it(snapshot) }
        return true
    }

    fun contains(id: String) = places.any { it.id == id }

    fun choose(id: String?) {
        require(id == null || contains(id))
        if (id == selected) return
        selected = id
        revision++
        val snapshot = current()
        listeners.toList().forEach { it(snapshot) }
    }
}

private data class DemoAegisAssets(val artifact: ByteArray, val policy: AegisPolicy, val seed: DemoAegisSeed)
private data class DetailRequest(val id: String, val completion: CompletableFuture<AegisActionOutcome>, val deadline: Long = android.os.SystemClock.elapsedRealtime() + 58_000)

private fun hash(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes)
    .joinToString("") { "%02x".format(it.toInt() and 255) }

internal fun readPackaged(context: Context, path: String, maximum: Int, cancellation: AegisCancellation? = null): ByteArray = context.assets.open(path).use { stream ->
    val output = java.io.ByteArrayOutputStream()
    val chunk = ByteArray(8192)
    while (true) {
        check(cancellation?.isCancelled != true)
        val count = stream.read(chunk)
        if (count < 0) break
        require(output.size() + count <= maximum)
        output.write(chunk, 0, count)
    }
    check(cancellation?.isCancelled != true)
    output.toByteArray()
}

/**
 * Prepare a program container while the sample list is open, as a chat Host would when a
 * conversation opens. Every packaged example uses this one installed runtime.
 */
internal fun prepareDemoPrograms(context: Context) {
    val assetsContext = context.applicationContext
    val manifest = readPackaged(assetsContext, "manifest.json", AegisRuntimeLimits.manifestBytes)
    val runtime = AegisRuntimeDecoder.decodeManifest(manifest)
    AegisPrewarm.prepare(context, AegisRuntimeReference(runtime.runtimeId, runtime.runtimeVersion, hash(manifest)),
        AegisRuntimeReader { key, maximum, cancellation ->
            CompletableFuture.supplyAsync {
                require(key in setOf("manifest.json", "bootstrap.html", "bootstrap.js", "display.js", "worker.js"))
                readPackaged(assetsContext, key, maximum, cancellation)
            }
        })
}

private fun loadDemoAssets(context: Context): DemoAegisAssets {
    val artifactBytes = readPackaged(context, "example/city-walk-artifact.json", 65536)
    val artifact = (AegisArtifactDecoder.decode(artifactBytes) as? AegisDecodeResult.Valid)?.artifact
        ?: error("Invalid packaged program artifact")
    require(artifact.source.assetKey == "city-walk.js")
    val manifest = readPackaged(context, "manifest.json", AegisRuntimeLimits.manifestBytes)
    require(hash(manifest) == artifact.runtime.manifestSha256)
    AegisRuntimeDecoder.decodeManifest(manifest)
    val state = AegisRuntimeDecoder.decodeState(readPackaged(context, "example/city-walk-state.json", AegisRuntimeLimits.messageBytes))
    val seed = decodeDemoAegisSeed(state)
    return DemoAegisAssets(
        artifactBytes,
        AegisPolicy(
            enabled = true,
            runtimes = listOf(artifact.runtime),
            surfaceActions = setOf("place.plan"),
            registeredActions = setOf("place.plan"),
            clientEffects = emptySet(),
            fallbackText = "The route is unavailable. Your itinerary is still here.",
        ),
        seed,
    )
}

@Composable
internal fun AegisSampleScreen(context: Context, onBack: () -> Unit) {
    MaterialTheme(colorScheme = lightColorScheme(
        primary = Color(0xFF18181B), onPrimary = Color.White,
        secondary = Color(0xFF18181B), secondaryContainer = Color(0xFFF4F4F5),
        surfaceContainerHigh = Color.White, surfaceVariant = Color(0xFFF4F4F5),
        surface = Color.White, onSurface = Color(0xFF18181B),
        onSurfaceVariant = Color(0xFF52525B), outline = Color(0xFFD4D4D8),
    )) {
        Surface(color = Color.White, contentColor = Color(0xFF18181B)) {
            CityWalkReply(context, onBack)
        }
    }
}

@Composable
private fun CityWalkReply(context: Context, onBack: () -> Unit) {
    val lifecycleOwner = LocalLifecycleOwner.current
    val focusManager = LocalFocusManager.current
    val chinese = LocalConfiguration.current.locales[0].language == "zh"
    fun text(english: String, chineseText: String) = if (chinese) chineseText else english
    fun placeLabel(place: DemoPlace) = if (chinese) place.metadata["labelZh"]?.jsonPrimitive?.content ?: place.label else place.label
    fun placeDescription(place: DemoPlace) = if (chinese) place.metadata["descriptionZh"]?.jsonPrimitive?.content ?: place.description else place.description
    fun placeDuration(place: DemoPlace) = if (chinese) place.metadata["durationZh"]?.jsonPrimitive?.content ?: place.duration else place.duration
    fun placeKind(place: DemoPlace) = place.metadata[if (chinese) "kindZh" else "kind"]?.jsonPrimitive?.content.orEmpty()
    var draft by rememberSaveable { mutableStateOf("") }
    var assets by remember { mutableStateOf<DemoAegisAssets?>(null) }
    var selection by remember { mutableStateOf<DemoSelection?>(null) }
    var loadError by remember { mutableStateOf<String?>(null) }
    var pendingDetail by remember { mutableStateOf<DetailRequest?>(null) }
    val currentDetail by rememberUpdatedState(pendingDetail)
    var period by remember { mutableStateOf("morning") }
    LaunchedEffect(pendingDetail) {
        val request = pendingDetail ?: return@LaunchedEffect
        period = selection?.itinerary?.find { it.first == request.id }?.second ?: "morning"
        delay(58_000)
        if (pendingDetail === request) { request.completion.complete(AegisActionOutcome.Cancelled); pendingDetail = null }
    }
    LaunchedEffect(Unit) {
        runCatching { withContext(Dispatchers.IO) { loadDemoAssets(context.applicationContext) } }
            .onSuccess { installed -> assets = installed; selection = DemoSelection(installed.seed) }
            .onFailure { loadError = text("The installed city walk is unavailable.", "城市漫游暂时无法加载。") }
    }
    DisposableEffect(Unit) {
        onDispose { currentDetail?.completion?.complete(AegisActionOutcome.Unknown("host_closed")) }
    }
    Column(
        Modifier.fillMaxWidth().background(Color.White).verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        TextButton(onClick = onBack) { Text(text("Back to presets", "返回示例")) }
        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
            Text(
                text("I have a day in Kyoto. Coffee, a quiet garden, and some art?", "在京都有一天时间，想喝咖啡、逛安静的庭园，再看个展。"),
                modifier = Modifier.clip(RoundedCornerShape(12.dp)).background(Color(0xFFF4F4F5)).padding(12.dp),
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        Column(
            Modifier.fillMaxWidth().border(1.dp, Color(0xFFE4E4E7), RoundedCornerShape(8.dp)).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(text("A day in Kyoto", "京都的一天"), style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.SemiBold, modifier = Modifier.semantics { heading() })
                Text(text("Three stops for a slower day. Choose a place to explore.", "用三个地方，慢慢过一天。选一站，看看详情。"),
                    style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            val installed = assets
            val hostState = selection
            if (loadError != null) Text(loadError!!)
            else if (installed != null && hostState != null) {
                DisposableEffect(hostState) {
                    var selected = hostState.selected
                    val subscription = hostState.subscribe {
                        if (selected != hostState.selected) {
                            selected = hostState.selected
                            pendingDetail?.completion?.complete(AegisActionOutcome.Cancelled)
                            pendingDetail = null
                        }
                    }
                    onDispose { subscription.close() }
                }
                var activeView by remember(installed) { mutableStateOf<AegisView?>(null) }
                DisposableEffect(lifecycleOwner, activeView) {
                    val programView = activeView
                    val observer = LifecycleEventObserver { _, event ->
                        when (event) {
                            Lifecycle.Event.ON_STOP -> { programView?.controller?.pause(); pendingDetail?.completion?.complete(AegisActionOutcome.Cancelled); pendingDetail = null }
                            Lifecycle.Event.ON_START -> programView?.controller?.resume()
                            else -> Unit
                        }
                    }
                    lifecycleOwner.lifecycle.addObserver(observer)
                    if (!lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) programView?.controller?.pause()
                    onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
                }
                val options = remember(installed, hostState, chinese) {
                    AegisViewOptions(
                        rawArtifact = installed.artifact,
                        policy = installed.policy,
                        sourceReader = AegisSourceReader { key, maximum, cancellation ->
                            CompletableFuture.supplyAsync {
                                require(key == "city-walk.js")
                                readPackaged(context, "example/city-walk.js", maximum, cancellation)
                            }
                        },
                        runtimeReader = AegisRuntimeReader { key, maximum, cancellation ->
                            CompletableFuture.supplyAsync {
                                require(key in setOf("manifest.json", "bootstrap.html", "bootstrap.js", "display.js", "worker.js"))
                                readPackaged(context, key, maximum, cancellation)
                            }
                        },
                        state = hostState,
                        environment = AegisEnvironment(locale = if (chinese) "zh-CN" else "en"),
                        actions = mapOf("place.plan" to AegisAction(
                            // Only opens the Host's place dialog and writes nothing; the itinerary changes when the user
                            // picks a time in that dialog. All five consequence questions answer "no".
                            consequence = AegisConsequence.None,
                            decode = { args ->
                                val objectValue = args as? JsonObject
                                val id = (objectValue?.get("placeId") as? JsonPrimitive)?.takeIf { it.isString }?.content
                                if (objectValue?.keys == setOf("placeId") && id != null && hostState.contains(id)) args else null
                            },
                            authorize = { args -> args.placeId() == hostState.selected },
                            handle = { args ->
                                focusManager.clearFocus()
                                val id = requireNotNull(args.placeId())
                                if (pendingDetail != null) CompletableFuture.completedFuture(AegisActionOutcome.Rejected("detail_busy"))
                                else CompletableFuture<AegisActionOutcome>().also { pendingDetail = DetailRequest(id, it) }
                            },
                            timeoutMs = 60_000,
                        )),
                        onStatus = {
                            if (it != "ready") { pendingDetail?.completion?.complete(AegisActionOutcome.Cancelled); pendingDetail = null }
                        },
                    )
                }
                Column(Modifier.selectableGroup(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    hostState.places.forEach { place ->
                        val selected = hostState.selected == place.id
                        CityWalkPlaceRow(
                            context = context, place = place, label = placeLabel(place),
                            detail = "${placeKind(place)} · ${placeDuration(place)}",
                            selected = selected,
                            onSelect = {
                                pendingDetail?.completion?.complete(AegisActionOutcome.Cancelled)
                                pendingDetail = null
                                hostState.choose(place.id)
                            },
                        )
                    }
                }
                AndroidView(
                    factory = { AegisView(it, options).also { created -> activeView = created } },
                    modifier = Modifier.fillMaxWidth().height((280 * LocalConfiguration.current.fontScale.coerceAtLeast(1f)).dp),
                    onRelease = { it.controller.dispose(); activeView = null },
                )
                val selectedPlace = hostState.places.firstOrNull { it.id == hostState.selected }
                Text(selectedPlace?.let(::placeLabel) ?: text("Choose a place", "选择一个地点"), style = MaterialTheme.typography.titleMedium)
                Text(selectedPlace?.let(::placeDescription) ?: text("Choose a place to explore.", "选择一个地点，了解这一站。"))
                HorizontalDivider(color = Color(0xFFE4E4E7))
                Text(text("Your itinerary", "你的行程"), style = MaterialTheme.typography.titleMedium, modifier = Modifier.semantics { heading() })
                if (hostState.itinerary.isEmpty()) Text(text("Your day is open. Add your first stop from the route.", "给偶遇留一点余地。从路线中安排第一站吧。"))
                hostState.itinerary.forEach { (id, time) ->
                    Text("${if (time == "morning") text("Morning", "上午") else text("Afternoon", "下午")} · ${placeLabel(hostState.places.first { it.id == id })}")
                }
            } else Text(text("Loading program…", "正在准备路线……"))
            OutlinedTextField(draft, { draft = it }, label = { Text(text("A note for the day", "写给今天的备注")) }, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(8.dp))
            Text(text("Demo places, itinerary, and opening hours. No bookings.", "地点、行程与开放时间均为演示数据，不提供预订。"),
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
    pendingDetail?.let { request ->
        val label = selection?.places?.firstOrNull { it.id == request.id }?.let(::placeLabel) ?: request.id
        AlertDialog(
            onDismissRequest = { request.completion.complete(AegisActionOutcome.Cancelled); pendingDetail = null },
            title = { Text(label) },
            text = { Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                val place = selection?.places?.firstOrNull { it.id == request.id }
                Text(place?.let(::placeDescription) ?: "")
                Text("${place?.let(::placeDuration).orEmpty()} · ${text("Demo hours", "演示开放时间")} ${place?.hours}")
                Text(text("When would you like to go?", "想什么时候去？"))
                listOf("morning", "afternoon").forEach { value ->
                    Row(Modifier.fillMaxWidth().selectable(selected = period == value, role = Role.RadioButton, onClick = { period = value }), verticalAlignment = Alignment.CenterVertically) {
                        RadioButton(selected = period == value, onClick = null)
                        Text(if (value == "morning") text("Morning", "上午") else text("Afternoon", "下午"), modifier = Modifier.padding(12.dp))
                    }
                }
                Text(text("Adds a stop to this demo. No booking is made.", "只更新演示行程，不会创建预订。"))
            } },
            confirmButton = { Button(onClick = { val valid = android.os.SystemClock.elapsedRealtime() < request.deadline && !request.completion.isDone && selection?.plan(request.id, period) == true; request.completion.complete(if (valid) AegisActionOutcome.Succeeded(buildJsonObject { put("placeId", request.id); put("period", period) }) else AegisActionOutcome.Cancelled); pendingDetail = null }) { Text(text("Add to my day", "加入行程")) } },
            dismissButton = { TextButton(onClick = { request.completion.complete(AegisActionOutcome.Cancelled); pendingDetail = null }) { Text(text("Cancel", "再看看")) } },
        )
    }
}

private fun JsonElement.placeId(): String? = (this as? JsonObject)?.get("placeId")?.jsonPrimitive?.content

/** Packaged photography is decorative; each row keeps its native name, role, and selection. */
@Composable
private fun CityWalkPlaceRow(
    context: Context,
    place: DemoPlace,
    label: String,
    detail: String,
    selected: Boolean,
    onSelect: () -> Unit,
) {
    val image = remember(place.id) {
        runCatching {
            context.assets.open("example/media/${place.id}.png").use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = 4 })?.asImageBitmap() }
        }.getOrNull()
    }
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp))
            .background(if (selected) Color(0xFFF5F5F5) else Color.White)
            .border(1.dp, if (selected) Color(0xFF595959) else Color(0xFFD6D6D6), RoundedCornerShape(8.dp))
            .selectable(selected = selected, role = Role.RadioButton, onClick = onSelect)
            .semantics(mergeDescendants = true) {}
            .heightIn(min = 80.dp).padding(8.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically,
    ) {
        if (image != null) Image(image, contentDescription = null,
            modifier = Modifier.size(68.dp).clip(RoundedCornerShape(4.dp)), contentScale = ContentScale.Crop)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(label, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
            Text(detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (selected) Box(
            Modifier.size(18.dp).background(Color.Black, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Icon(Lucide.Check, contentDescription = null, tint = Color.White, modifier = Modifier.size(12.dp))
        }
    }
}
