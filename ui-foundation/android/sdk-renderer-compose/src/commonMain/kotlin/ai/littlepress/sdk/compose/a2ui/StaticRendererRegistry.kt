package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.export.WidgetAction
import ai.littlepress.sdk.export.WidgetActionKind
import ai.littlepress.sdk.export.WidgetInputChange
import ai.littlepress.sdk.runtime.PreviewDiagnostic
import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.string
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.ui.unit.dp
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.ImageBitmap
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/** Maximum inline Aegis blocks admitted per answer; additional blocks degrade to fallback text. */
const val MAX_ANSWER_AEGIS_BLOCKS: Int = 3

/** First [MAX_ANSWER_AEGIS_BLOCKS] visible `lp.aegis-block` nodes in document order. */
internal fun admittedAegisBlockIds(root: StaticNode): Set<String> {
    val admitted = LinkedHashSet<String>(MAX_ANSWER_AEGIS_BLOCKS)
    fun visit(node: StaticNode) {
        if (admitted.size >= MAX_ANSWER_AEGIS_BLOCKS) return
        if ((node.props["visible"] as? JsonPrimitive)?.booleanOrNull == false) return
        if (canonicalStaticName(node.component) == "lp.aegis-block") {
            admitted += node.renderPath
            return
        }
        node.children.forEach(::visit)
    }
    visit(root)
    return admitted
}

/** Host extensions own their components; the SDK never imports them. */
interface StaticComponentRenderer {
    @Composable
    fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext)
}

/** A host explicitly constructs and injects each extension; no auto-discovery. */
interface StaticRendererExtension {
    val components: Map<String, StaticComponentRenderer>
    val icons: Map<String, ImageVector> get() = emptyMap()
}

/**
 * Every name the default registry draws with no extension injected: Foundation's canonical
 * primitives plus the built-in Atlas compositions. A Host extension may add names outside
 * this set, never replace one inside it. (Foundation's wire aliases such as `LPText_Default`
 * are drawn too and are protected the same way.)
 *
 * Public only so the JVM preview can render every built-in component in its smoke test. It lists
 * canonical names; it is not a complete list of reserved or accepted names and not an extension API.
 */
val builtInStaticComponents: Set<String> = foundationStaticComponents + atlasStaticComponents

internal data class MergedStaticExtensions(
    val components: Map<String, StaticComponentRenderer>,
    val icons: Map<String, ImageVector>,
)

internal fun mergeStaticExtensions(extensions: List<StaticRendererExtension>): MergedStaticExtensions {
    val components = mutableMapOf<String, StaticComponentRenderer>()
    val icons = mutableMapOf<String, ImageVector>()
    extensions.forEach { extension ->
        extension.components.forEach { (name, renderer) ->
            require(name !in foundationStaticComponents && name !in foundationAliases) {
                "Extension cannot replace Foundation component $name"
            }
            require(name !in atlasStaticComponents) { "Extension cannot replace built-in component $name" }
            require(components.put(name, renderer) == null) { "Duplicate extension component $name" }
        }
        extension.icons.forEach { (name, icon) ->
            require(!isFoundationIcon(name)) { "Extension cannot replace Foundation icon $name" }
            require(icons.put(name, icon) == null) { "Duplicate extension icon $name" }
        }
    }
    return MergedStaticExtensions(components, icons)
}

/**
 * Built-in components (Foundation's and the Atlas compositions, with their wire aliases) and
 * Foundation's icons always draw with the built-in implementation; an [extensions] or [icons]
 * entry of the same name is ignored here. `LittlePressWidgetSurface` rejects such an extension instead.
 */
class StaticRenderContext(
    val extensions: Map<String, StaticComponentRenderer> = emptyMap(),
    val icons: Map<String, ImageVector> = emptyMap(),
    val images: Map<String, ImageBitmap> = emptyMap(),
    val report: (PreviewDiagnostic) -> Unit = {},
    val rendererHints: JsonObject = JsonObject(emptyMap()),
    val surfaceId: String? = null,
    val onAction: (WidgetAction) -> Unit = {},
    val onInputChange: (WidgetInputChange) -> Unit = {},
    val interactive: Boolean = false,
    val isDarkTheme: Boolean? = null,
) {
    internal var imageLoader: WidgetImageLoader? = null
    internal var actionSession: WidgetActionSession? = null
    internal var actionRoot: StaticNode? = null
    /** True while `/runtimeState/answerState == "streaming"`: interactive controls stay inert until `done`. */
    internal var answerStreaming: Boolean = false
    /** Applies a renderer-local `toggleLocalFlag` under `/data/`; returns true when applied. */
    internal var onLocalToggle: ((String) -> Boolean)? = null
    /** Applies a renderer-local `setValue` under `/data/`; returns true when applied. */
    internal var onLocalSetValue: ((String, JsonPrimitive) -> Boolean)? = null
    /** Copies text to the platform clipboard for `copyText`. */
    internal var onCopyText: ((String) -> Unit)? = null
    /** Opens a safe URL when the Host does not handle `openUrl`. */
    internal var onOpenUrl: ((String) -> Unit)? = null
    /** Optional Host renderer for inline `LPAegisBlock_Default` nodes (keeps Aegis optional). */
    var aegisBlockRenderer: (@Composable (StaticNode, Modifier) -> Unit)? = null
    /**
     * Optional Host hook that saves the file an `LPDownload_Default` button exports; without it the
     * button is not drawn. `LittlePressWidgetSurface(saveFile = …)` sets it.
     */
    var saveFile: LittlePressFileSaver? = null
    /** Optional Host map adapter for `LPMap_Default` nodes (SDK ships no vendor map or API key). */
    var mapRenderer: (@Composable (MapAdapterState) -> Unit)? = null
    /** Optional Host-reported offline hint; `LPMap_Default` still mounts a supplied `mapRenderer` and leaves offline fallback to the Host. */
    var isOffline: Boolean = false
    /** Node IDs of the first [MAX_ANSWER_AEGIS_BLOCKS] visible Aegis blocks admitted for this surface. */
    internal var admittedAegisBlockIds: Set<String> = emptySet()
    /** The data paths the surface's local calculations read: those controls show their rule as it is typed. */
    internal var calculationInputs: Set<String> = emptySet()

    internal fun action(
        node: StaticNode,
        actionKey: String = "tapAction",
        extraPayload: Map<String, JsonElement> = emptyMap(),
    ): WidgetAction? {
        val id = surfaceId ?: return null
        val binding = node.actions[actionKey] ?: node.actions["action"] ?: return null
        val payload = if (extraPayload.isEmpty()) binding.payload else JsonObject(binding.payload + extraPayload)
        return WidgetAction(id, node.sourceId, binding.name, payload, binding.metadata, binding.itemId, binding.kind)
    }

    internal fun actionAvailable(
        node: StaticNode,
        actionKey: String = "tapAction",
        extraPayload: Map<String, JsonElement> = emptyMap(),
    ): Boolean {
        val resolved = action(node, actionKey, extraPayload) ?: return false
        if (resolved.kind == ai.littlepress.sdk.export.WidgetActionKind.FunctionCall) {
            return when (resolved.name) {
                "toggleLocalFlag" -> onLocalToggle != null && resolved.payload.string("path")?.startsWith("/data/") == true
                "setValue" -> onLocalSetValue != null && resolved.payload.string("path")?.startsWith("/data/") == true && resolved.payload["value"] is JsonPrimitive
                "copyText" -> onCopyText != null && !resolved.payload.string("text").isNullOrEmpty()
                "openUrl" -> {
                    val safeUrl = validLinkUrl(resolved.payload.string("url")) ?: return false
                    actionSession?.hostAccepts(resolved) == true || isDefaultOpenableLinkUrl(safeUrl)
                }
                else -> actionSession != null
            }
        }
        if (resolved.kind == ai.littlepress.sdk.export.WidgetActionKind.Event && resolved.name == "openFile") {
            return actionSession?.hostAccepts(resolved) == true
        }
        return actionSession != null || resolved.kind == ai.littlepress.sdk.export.WidgetActionKind.Event
    }

    /**
     * Picks the first action key present on [node] from [keys]. In interactive mode it checks
     * executable bindings; in static preview it falls back to [StaticNode.declaredActions] so
     * buttons still draw in their read-only preview state.
     */
    internal fun resolveActionKey(node: StaticNode, vararg keys: String): String? =
        if (interactive) keys.firstOrNull { node.actions.containsKey(it) }
        else keys.firstOrNull { it in node.declaredActions || node.actions.containsKey(it) }

    /**
     * The identity an action's state is kept under: the node, plus the span path for a linked
     * inline span (`content/3`), plus the action key when a node binds multiple distinct actions,
     * plus any per-choice [qualifier] (such as a poll option id or versus side).
     */
    internal fun actionIdentity(node: StaticNode, actionKey: String, qualifier: String? = null): String {
        val base = when {
            '/' in actionKey -> "${node.id}#$actionKey"
            node.actions.size > 1 -> "${node.id}#$actionKey"
            else -> node.id
        }
        return if (qualifier.isNullOrEmpty()) base else "$base#$qualifier"
    }

    internal fun actionBlocked(
        node: StaticNode,
        actionKey: String = "tapAction",
        extraPayload: Map<String, JsonElement> = emptyMap(),
        qualifier: String? = null,
    ): Boolean =
        action(node, actionKey, extraPayload)?.let { actionSession?.blocked(actionIdentity(node, actionKey, qualifier), it) } == true

    internal fun actionRunning(
        node: StaticNode,
        actionKey: String = "tapAction",
        extraPayload: Map<String, JsonElement> = emptyMap(),
        qualifier: String? = null,
    ): Boolean =
        action(node, actionKey, extraPayload)?.let { actionSession?.running(actionIdentity(node, actionKey, qualifier), it) } == true

    /** R7: [node] draws as one tappable row: the root of a composed row with a `tapAction` this surface can run. */
    internal fun tappableRow(node: StaticNode): Boolean =
        interactive && StaticComposedRows.isTappable(node) && actionAvailable(node)

    internal fun hidesOptionalHostButton(node: StaticNode): Boolean {
        if (canonicalStaticName(node.component) != "lp.button" ||
            (node.props["fallback"] as? JsonObject)?.string("strategy") != "hide"
        ) return false
        val resolved = action(node) ?: return true
        return resolved.kind == WidgetActionKind.Event && actionSession?.hostAccepts(resolved) != true
    }

    @Composable
    fun RenderNode(node: StaticNode, modifier: Modifier = Modifier) {
        if ((node.props["visible"] as? JsonPrimitive)?.booleanOrNull == false || hidesOptionalHostButton(node)) return
        val session = actionSession
        // A Host node no renderer is registered for draws only its fallback, which dispatches
        // nothing, so it gets no feedback wrapper (and a hidden fallback leaves no gap).
        val unregisteredHost = node.component.startsWith("host:") && node.component !in extensions
        if (session != null && !unregisteredHost && (node.actions.isNotEmpty() || node.id == actionRoot?.id || canonicalStaticName(node.component) in setOf("lp.form", "lp.card"))) {
            val records = session.records.values.filter { it.feedbackScope == node.id && (!it.pending || it.showProgress) }
            // R7: a running tappable row already dims and spins. Its "Working…" line is kept for screen
            // readers only, laid over the row and not drawn, so the rows below do not move; results show as usual.
            val quiet = if (tappableRow(node)) records.filter { it.pending } else emptyList()
            Column(modifier.surfaceEntrance(node.id).reportAnchor(node.id), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (tappableRow(node)) Box {
                    StaticComponent(node, Modifier, this@StaticRenderContext)
                    quiet.forEach { WidgetActionFeedback(it, session, Modifier.matchParentSize().drawWithContent {}) }
                } else StaticComponent(node, Modifier, this@StaticRenderContext)
                (records - quiet.toSet()).forEach { record -> WidgetActionFeedback(record, session) }
            }
        } else StaticComponent(node, modifier.surfaceEntrance(node.id).reportAnchor(node.id), this)
    }

    fun dispatchAction(node: StaticNode, actionKey: String = "tapAction") =
        dispatchAction(node, actionKey, emptyMap(), null)

    internal fun dispatchAction(
        node: StaticNode,
        actionKey: String = "tapAction",
        extraPayload: Map<String, JsonElement>,
        qualifier: String? = null,
    ) {
        if (answerStreaming) return
        val action = action(node, actionKey, extraPayload) ?: return
        if (action.kind == ai.littlepress.sdk.export.WidgetActionKind.FunctionCall) {
            when (action.name) {
                "toggleLocalFlag" -> {
                    val path = action.payload.string("path") ?: return
                    if (path.startsWith("/data/")) onLocalToggle?.invoke(path)
                    return
                }
                "setValue" -> {
                    val path = action.payload.string("path") ?: return
                    val value = action.payload["value"] as? JsonPrimitive ?: return
                    if (path.startsWith("/data/")) onLocalSetValue?.invoke(path, value)
                    return
                }
                "copyText" -> {
                    val text = action.payload.string("text")?.takeIf { it.isNotEmpty() } ?: return
                    onCopyText?.invoke(text)
                    return
                }
                "openUrl" -> {
                    if (validLinkUrl(action.payload.string("url")) == null) return
                    val open = onOpenUrl
                    if (open != null && actionSession?.hostAccepts(action) != true) {
                        openLink(node, actionKey, open)
                        return
                    }
                }
            }
        }
        val session = actionSession
        if (session != null) {
            val root = actionRoot ?: node
            session.dispatch(
                actionIdentity(node, actionKey, qualifier),
                action,
                actionFeedbackScope(root, node.id, action.metadata.string("loadingBehavior")),
            )
        } else if (action.kind == ai.littlepress.sdk.export.WidgetActionKind.Event) onAction(action)
    }

    /**
     * A linked span's tap: execution-layer safety blocks `javascript:`, `vbscript:`, and `data:`
     * before both the Host handler and the system opener. Otherwise the Host gets it when it takes
     * the action, or the renderer opens an http(s), mailto, or tel URL itself with [open].
     */
    internal fun openLink(node: StaticNode, actionKey: String, open: (String) -> Unit) {
        if (answerStreaming) return
        val action = action(node, actionKey) ?: return
        if (validLinkUrl(action.payload.string("url")) == null) return
        if (actionSession?.hostAccepts(action) == true) return dispatchAction(node, actionKey)
        val url = answerLinkUrl(action.payload) ?: return
        // The platform throws when nothing can open the URL (a `mailto:` with no mail app): show it
        // as a failed link instead of letting the tap crash the Host.
        try {
            open(url)
            // An earlier failure of this link is no longer true; other links keep their state.
            actionSession?.clearLocal(actionIdentity(node, actionKey), action)
        } catch (_: Exception) {
            actionSession?.failLocally(actionIdentity(node, actionKey), action, node.id, "This link can't be opened on this device.")
        }
    }

    /**
     * Opens a URL directly (used by inline cite popovers, entity cards, and SourcesPanel rows):
     * blocks executable schemes before routing through the Host `openUrl` action when the Host
     * accepts it, otherwise opens a default-openable http(s)/mailto/tel URL via [onOpenUrl] or [open].
     */
    internal fun openUrlDirect(
        node: StaticNode,
        actionKey: String,
        url: String,
        open: (String) -> Unit,
        extraPayload: Map<String, JsonElement> = emptyMap(),
    ) {
        if (!interactive || answerStreaming) return
        val validUrl = validLinkUrl(url) ?: return
        val payload = JsonObject(extraPayload + ("url" to JsonPrimitive(validUrl)))
        val id = surfaceId
        val action = id?.let {
            WidgetAction(
                surfaceId = it,
                componentId = node.sourceId,
                name = "openUrl",
                payload = payload,
                kind = ai.littlepress.sdk.export.WidgetActionKind.FunctionCall,
            )
        }
        val session = actionSession
        if (action != null && session?.hostAccepts(action) == true) {
            val root = actionRoot ?: node
            session.dispatch(
                actionIdentity(node, actionKey),
                action,
                actionFeedbackScope(root, node.id, action.metadata.string("loadingBehavior")),
            )
            return
        }
        val safeUrl = answerLinkUrl(payload) ?: return
        try {
            (onOpenUrl ?: open).invoke(safeUrl)
            if (action != null) session?.clearLocal(actionIdentity(node, actionKey), action)
        } catch (_: Exception) {
            if (action != null) {
                session?.failLocally(actionIdentity(node, actionKey), action, node.id, "This link can't be opened on this device.")
            }
        }
    }

    internal fun openDynamicUrl(node: StaticNode, actionKey: String, url: String) {
        if (answerStreaming) return
        val id = surfaceId ?: return
        val validUrl = validLinkUrl(url) ?: return
        val payload = JsonObject(mapOf("url" to JsonPrimitive(validUrl)))
        val action = WidgetAction(
            surfaceId = id,
            componentId = node.sourceId,
            name = "openUrl",
            payload = payload,
            metadata = JsonObject(emptyMap()),
            itemId = null,
            kind = ai.littlepress.sdk.export.WidgetActionKind.FunctionCall,
        )
        val session = actionSession
        if (session?.hostAccepts(action) == true) {
            val root = actionRoot ?: node
            session.dispatch(
                actionIdentity(node, actionKey),
                action,
                actionFeedbackScope(root, node.id, null),
            )
            return
        }
        val safe = answerLinkUrl(payload) ?: return
        try {
            onOpenUrl?.invoke(safe)
            session?.clearLocal(actionIdentity(node, actionKey), action)
        } catch (_: Exception) {
            session?.failLocally(actionIdentity(node, actionKey), action, node.id, "This link can't be opened on this device.")
        }
    }

    /**
     * Dispatches `openEntityDetail` to the Host if and only if the Host declares it handles the
     * event via `canHandle`. Returns true when handed to the Host, false so the renderer opens its
     * built-in entity card instead.
     */
    internal fun dispatchEntityDetailIfHandled(
        node: StaticNode,
        actionKey: String,
        payload: JsonObject,
    ): Boolean {
        if (!interactive || answerStreaming) return false
        val id = surfaceId ?: return false
        val session = actionSession ?: return false
        val action = WidgetAction(
            surfaceId = id,
            componentId = node.sourceId,
            name = "openEntityDetail",
            payload = payload,
            kind = ai.littlepress.sdk.export.WidgetActionKind.Event,
        )
        if (!session.hostAccepts(action)) return false
        val root = actionRoot ?: node
        session.dispatch(
            actionIdentity(node, actionKey),
            action,
            actionFeedbackScope(root, node.id, action.metadata.string("loadingBehavior")),
        )
        return true
    }
    private fun openSourceAction(surfaceId: String, componentId: String, sourceId: String) = WidgetAction(
        surfaceId = surfaceId,
        componentId = componentId,
        name = "openSource",
        payload = JsonObject(mapOf("id" to JsonPrimitive(sourceId))),
        metadata = JsonObject(
            mapOf(
                "handler" to JsonPrimitive("host"),
                "risk" to JsonPrimitive("low"),
                "loadingBehavior" to JsonPrimitive("component"),
                "invokesModel" to JsonPrimitive(false),
            )
        ),
        kind = ai.littlepress.sdk.export.WidgetActionKind.Event,
    )

    internal fun hostAcceptsOpenSource(node: StaticNode, sourceId: String): Boolean {
        if (!interactive || answerStreaming) return false
        val id = surfaceId ?: return false
        val session = actionSession ?: return false
        return session.hostAccepts(openSourceAction(id, node.sourceId, sourceId))
    }

    internal fun dispatchOpenSourceIfHandled(
        node: StaticNode,
        actionKey: String,
        sourceId: String,
    ): Boolean {
        if (!interactive || answerStreaming) return false
        val id = surfaceId ?: return false
        val session = actionSession ?: return false
        val action = openSourceAction(id, node.sourceId, sourceId)
        if (!session.hostAccepts(action)) return false
        val root = actionRoot ?: node
        session.dispatch(
            actionIdentity(node, actionKey),
            action,
            actionFeedbackScope(root, node.id, action.metadata.string("loadingBehavior")),
        )
        return true
    }
    fun updateInput(node: StaticNode, value: JsonElement) {
        if (answerStreaming) return
        val id = surfaceId ?: return
        val path = node.valuePath ?: return
        onInputChange(WidgetInputChange(id, node.sourceId, path, value))
    }
}
