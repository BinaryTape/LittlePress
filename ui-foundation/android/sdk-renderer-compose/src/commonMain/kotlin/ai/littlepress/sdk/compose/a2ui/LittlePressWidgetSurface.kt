package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.compose.LocalAppearanceSettings

import ai.littlepress.sdk.export.WidgetActionHandler
import ai.littlepress.sdk.export.WidgetInputChange
import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.WidgetSurfaceDecoder
import ai.littlepress.sdk.runtime.WidgetSurfaceState
import ai.littlepress.sdk.runtime.string
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.getValue
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.foundation.isSystemInDarkTheme

enum class WidgetThemeMode { Bundle, System, Light, Dark }

/**
 * Interactive, native Compose entry for a validated LittlePress Widget bundle.
 *
 * The renderer owns draft input state at the surface boundary and resets it when
 * [bundleJson] changes. [onInputChange] observes validated edits. The Host supplies
 * [actionHandler] to authorize and execute actions with resolved input snapshots.
 *
 * Every name in [builtInStaticComponents] (Foundation primitives and the Atlas charts,
 * metrics, steps and comparison table) draws with no extension. A Host adds its own
 * components with [extensions], under names outside that set, and chooses light, dark,
 * system, or artifact-owned appearance with [themeMode]. The Widget measures at
 * its natural height; the Host owns page scrolling. [images] supplies decoded images keyed
 * by their exact URL; the renderer never downloads them. [saveFile] saves the file an answer's
 * download button (`LPDownload_Default`) exports; without it that button is not drawn. On
 * Android, pass `rememberAndroidFileSaver()`.
 */
/** Retains the original trailing-lambda and positional-call shape for existing source clients. */
@Composable
fun LittlePressWidgetSurface(
    bundleJson: String,
    modifier: Modifier = Modifier,
    extensions: List<StaticRendererExtension> = emptyList(),
    themeMode: WidgetThemeMode = WidgetThemeMode.Bundle,
    actionHandler: WidgetActionHandler? = null,
    onInputChange: (WidgetInputChange) -> Unit = {},
) = LittlePressWidgetSurface(bundleJson, modifier, extensions, themeMode, actionHandler,
    onInputChange, emptyMap(), null, null, null, null, false)

@Composable
fun LittlePressWidgetSurface(
    bundleJson: String,
    modifier: Modifier = Modifier,
    extensions: List<StaticRendererExtension> = emptyList(),
    themeMode: WidgetThemeMode = WidgetThemeMode.Bundle,
    actionHandler: WidgetActionHandler? = null,
    onInputChange: (WidgetInputChange) -> Unit = {},
    images: Map<String, ImageBitmap> = emptyMap(),
    imageLoader: WidgetImageLoader? = null,
    aegisBlockRenderer: (@Composable (StaticNode, Modifier) -> Unit)? = null,
    saveFile: LittlePressFileSaver? = null,
    mapRenderer: (@Composable (MapAdapterState) -> Unit)? = null,
    isOffline: Boolean = false,
) {
    val decoded = remember(bundleJson) { WidgetSurfaceDecoder.decode(bundleJson, StaticCalculationFieldCheck) }
    // A new bundle is the same surface while that surface is still streaming (see `widgetSurfaceIdentity`).
    val lastIdentity = remember { WidgetIdentityRef() }
    val identity = remember(bundleJson) { widgetSurfaceIdentity(lastIdentity.value, bundleJson, decoded).also { lastIdentity.value = it } }
    WidgetSurfaceContent(identity.key, decoded, modifier, extensions, themeMode, actionHandler, onInputChange, images, imageLoader, aegisBlockRenderer, saveFile, mapRenderer, isOffline)
}

/**
 * The same Widget, driven by a [LittlePressSurfaceStream]: the Host hands the stream one snapshot,
 * then only the updates. Nothing is drawn before the first snapshot. The surface keeps its
 * action session and component state across updates, and across snapshots of the same surface.
 */
@Composable
fun LittlePressWidgetSurface(
    stream: LittlePressSurfaceStream,
    modifier: Modifier = Modifier,
    extensions: List<StaticRendererExtension> = emptyList(),
    themeMode: WidgetThemeMode = WidgetThemeMode.Bundle,
    actionHandler: WidgetActionHandler? = null,
    onInputChange: (WidgetInputChange) -> Unit = {},
    images: Map<String, ImageBitmap> = emptyMap(),
    imageLoader: WidgetImageLoader? = null,
    aegisBlockRenderer: (@Composable (StaticNode, Modifier) -> Unit)? = null,
    saveFile: LittlePressFileSaver? = null,
    mapRenderer: (@Composable (MapAdapterState) -> Unit)? = null,
    isOffline: Boolean = false,
) {
    val shown = stream.shown ?: return
    WidgetSurfaceContent(shown.surfaceId, shown, modifier, extensions, themeMode, actionHandler, onInputChange, images, imageLoader, aegisBlockRenderer, saveFile, mapRenderer, isOffline)
}

@Composable
private fun WidgetSurfaceContent(
    identity: String,
    decoded: WidgetSurfaceState,
    modifier: Modifier,
    extensions: List<StaticRendererExtension>,
    themeMode: WidgetThemeMode,
    actionHandler: WidgetActionHandler?,
    onInputChange: (WidgetInputChange) -> Unit,
    images: Map<String, ImageBitmap>,
    imageLoader: WidgetImageLoader?,
    aegisBlockRenderer: (@Composable (StaticNode, Modifier) -> Unit)?,
    saveFile: LittlePressFileSaver?,
    mapRenderer: (@Composable (MapAdapterState) -> Unit)?,
    isOffline: Boolean,
) {
    key(identity) {
        val scope = rememberCoroutineScope()
        val currentHandler by rememberUpdatedState(actionHandler)
        val session = remember { WidgetActionSession(scope) { currentHandler } }
        DisposableEffect(session) { onDispose { session.dispose() } }
        // Each bundle or update starts from its own state; the tree below keeps its components by ID.
        var widget by remember(decoded) { mutableStateOf(decoded) }
        val systemDarkTheme = isSystemInDarkTheme()
        // With a Host appearance the message's mode is ignored: Bundle defers to the appearance.
        val hostAppearance = LocalAppearanceSettings.current
        val darkTheme: Boolean? = when (themeMode) {
            WidgetThemeMode.Light -> false
            WidgetThemeMode.Dark -> true
            WidgetThemeMode.System -> systemDarkTheme
            WidgetThemeMode.Bundle -> if (hostAppearance != null) null else when (widget.surface.rendererHints.string("mode")) {
                "light" -> false
                "dark" -> true
                else -> systemDarkTheme
            }
        }
        val clipboard = LocalClipboardManager.current
        val uriHandler = LocalUriHandler.current
        val mergedExtensions = remember(extensions) { mergeStaticExtensions(extensions) }
        StaticA2uiSurface(
            surface = widget.surface,
            modifier = modifier,
            context = StaticRenderContext(
                extensions = mergedExtensions.components,
                icons = mergedExtensions.icons,
                images = images,
                surfaceId = widget.surfaceId,
                onAction = {},
                onInputChange = { change ->
                    widget = widget.update(change.valuePath, change.value)
                    onInputChange(change)
                },
                interactive = true,
                isDarkTheme = darkTheme,
            ).also {
                it.imageLoader = imageLoader
                it.actionSession = session
                it.actionRoot = widget.surface.root
                it.answerStreaming = widget.answerState == "streaming"
                it.admittedAegisBlockIds = admittedAegisBlockIds(widget.surface.root)
                it.onLocalToggle = { path ->
                    runCatching { widget.toggleLocalFlag(path) }.getOrNull()?.let { next ->
                        widget = next
                        true
                    } ?: false
                }
                it.onLocalSetValue = { path, value ->
                    runCatching { widget.setLocalValue(path, value) }.getOrNull()?.let { next ->
                        widget = next
                        true
                    } ?: false
                }
                it.onCopyText = { text -> clipboard.setText(AnnotatedString(text)) }
                it.onOpenUrl = { url -> uriHandler.openUri(url) }
                it.aegisBlockRenderer = aegisBlockRenderer
                it.saveFile = saveFile
                it.mapRenderer = mapRenderer
                it.isOffline = isOffline
            },
        )
    }
}

/**
 * Which surface a bundle belongs to. Normally each bundle is its own surface, so a draft input
 * never leaks into the next Widget. While a whole answer streams, the Host sends a longer bundle
 * every few dozen milliseconds: a bundle with the same `surfaceId` as one whose
 * `/runtimeState/answerState` was still `"streaming"` replaces that surface in place instead,
 * keeping its action session and every component's state, so an entrance plays only when a
 * component ID first appears. That state covers the whole answer, including the moments when no
 * block is streaming (an empty root, between blocks, tokens still to come); a block's own
 * `streaming` only decides whether its links run. After `"done"`, or for another surface, the
 * next bundle is a new surface again.
 */
internal data class WidgetIdentity(val key: String, val surfaceId: String, val streaming: Boolean)

internal class WidgetIdentityRef { var value: WidgetIdentity? = null }

internal fun widgetSurfaceIdentity(previous: WidgetIdentity?, bundleJson: String, next: WidgetSurfaceState): WidgetIdentity {
    val streaming = next.answerState == "streaming"
    return if (previous != null && previous.streaming && previous.surfaceId == next.surfaceId) previous.copy(streaming = streaming)
    else WidgetIdentity(bundleJson, next.surfaceId, streaming)
}
