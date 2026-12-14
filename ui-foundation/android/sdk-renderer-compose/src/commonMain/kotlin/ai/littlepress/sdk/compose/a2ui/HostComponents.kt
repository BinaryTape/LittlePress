package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.export.WidgetActionKind
import ai.littlepress.sdk.runtime.StaticNode
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull

/** The name a Host component must have: `host:<org>.<name>`, the same rule as Web and the contract. */
val hostComponentNamePattern: Regex = Regex("^host:[a-z][a-z0-9-]{0,31}\\.[a-z][a-z0-9-]{0,47}$")

/**
 * One action a Host component can fire, with the state to draw its control in, mirroring Web's
 * `ActionClickHandler` (`disabled`, `pending`). Call [invoke] on the main thread.
 */
@Stable
class HostComponentAction(
    /** The declared action name. */
    val name: String,
    /** False while the surface streams or after a failure that blocks the action: draw the control disabled. */
    val enabled: Boolean,
    /** True while the action runs. */
    val pending: Boolean,
    private val perform: () -> Unit,
) {
    /** Sends the action through the surface's normal channel; does nothing while not [enabled]. */
    operator fun invoke() {
        if (enabled) perform()
    }

    override fun equals(other: Any?): Boolean =
        other is HostComponentAction && name == other.name && enabled == other.enabled && pending == other.pending

    override fun hashCode(): Int = (name.hashCode() * 31 + enabled.hashCode()) * 31 + pending.hashCode()
}

/**
 * What a Host renderer receives for one `host:<org>.<name>` node, mirroring Web
 * `HostComponentRenderProps`. A Host can build one itself for previews and tests.
 *
 * [props] were checked against the declared schema when the card was generated, but values that
 * change later (a data refresh, a streamed update, an input or a calculation) reach the renderer
 * unchecked, and a prop whose binding has no value is left out. Read them defensively: a missing
 * key or a value of another type must not throw, because Compose has no error boundary.
 */
@Stable
class HostComponentProps(
    /** The component id inside the surface. */
    val id: String,
    /** The declared `host:<org>.<name>` name. */
    val name: String,
    /** Props with data bindings resolved against the surface data model (or the current row). */
    val props: JsonObject,
    /**
     * One entry per action the node binds, keyed by the declared action name. Absent while the
     * surface is read-only or cannot run that action.
     */
    val actions: Map<String, HostComponentAction>,
    /** True while the surface is still streaming: draw, but do not act yet. */
    val streaming: Boolean,
    /** The node's resolved `accessibility.label`. The SDK does not apply it; put it on the root. */
    val accessibilityLabel: String?,
) {
    override fun equals(other: Any?): Boolean =
        other is HostComponentProps && id == other.id && name == other.name && props == other.props &&
            actions == other.actions && streaming == other.streaming && accessibilityLabel == other.accessibilityLabel

    override fun hashCode(): Int = listOf(id, name, props, actions, streaming, accessibilityLabel).hashCode()
}

/** Draws one Host component; [modifier] carries the surface's layout and must be applied to the root. */
typealias HostComponentRenderer = @Composable (props: HostComponentProps, modifier: Modifier) -> Unit

private val loggedSkippedHostComponentNames = mutableSetOf<String>()

private fun logSkippedHostComponentNameOnce(name: String) {
    if (loggedSkippedHostComponentNames.add(name)) {
        println("LittlePress: skipped Host component $name; names must match host:<org>.<name>")
    }
}

/**
 * Turns the Host's `name -> renderer` map into an extension for `LittlePressWidgetSurface(extensions = …)`.
 * A Host can never replace a catalog component: a name outside [hostComponentNamePattern] is
 * skipped and passed to [onSkippedName] (by default printed once per skipped name), and its nodes
 * draw their declared fallback, as on Web's `A2uiSurface`.
 */
fun hostComponents(
    renderers: Map<String, HostComponentRenderer>,
    onSkippedName: (String) -> Unit = ::logSkippedHostComponentNameOnce,
): StaticRendererExtension {
    val (valid, invalid) = renderers.entries.partition { hostComponentNamePattern.matches(it.key) }
    invalid.map { it.key }.sorted().forEach(onSkippedName)
    val components = valid.associate { (name, render) -> name to HostComponentAdapter(name, render) }
    return object : StaticRendererExtension {
        override val components: Map<String, StaticComponentRenderer> = components
    }
}

private class LatestHostDispatch(var node: StaticNode, var context: StaticRenderContext)

private class HostComponentAdapter(
    private val name: String,
    private val render: HostComponentRenderer,
) : StaticComponentRenderer {
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        val latest = remember { LatestHostDispatch(node, context) }
        latest.node = node
        latest.context = context
        render(
            hostComponentProps(
                node = node,
                name = name,
                context = context,
                dispatch = { key -> latest.context.dispatchAction(latest.node, key) },
            ),
            modifier,
        )
    }
}

private fun accessibilityLabelText(element: JsonElement?): String? {
    val primitive = element as? JsonPrimitive ?: return null
    if (primitive is JsonNull) return null
    if (primitive.isString) return primitive.content.takeIf { it.isNotEmpty() }
    primitive.booleanOrNull?.let { return it.toString() }
    val number = primitive.doubleOrNull?.takeIf { it.isFinite() } ?: return null
    return staticJsNumberText(number)
}

internal fun hostComponentProps(
    node: StaticNode,
    name: String,
    context: StaticRenderContext,
    dispatch: (String) -> Unit = { key -> context.dispatchAction(node, key) },
): HostComponentProps {
    val actions = node.actions
        .filter { (key, binding) ->
            binding.kind == WidgetActionKind.Event && binding.name == key &&
                context.interactive && context.actionAvailable(node, key)
        }
        .mapValues { (key, _) ->
            HostComponentAction(
                name = key,
                enabled = !context.answerStreaming && !context.actionBlocked(node, key),
                pending = context.actionRunning(node, key),
                perform = { dispatch(key) },
            )
        }
    val label = accessibilityLabelText((node.props["accessibility"] as? JsonObject)?.get("label"))
    return HostComponentProps(
        id = node.sourceId,
        name = name,
        props = node.props["props"] as? JsonObject ?: JsonObject(emptyMap()),
        actions = actions,
        streaming = context.answerStreaming,
        accessibilityLabel = label,
    )
}
