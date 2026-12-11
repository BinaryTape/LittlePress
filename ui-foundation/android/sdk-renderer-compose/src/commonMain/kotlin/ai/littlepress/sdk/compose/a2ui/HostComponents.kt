package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.StaticNode
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** The name a Host component must have: `host:<org>.<name>`, the same rule as Web and the contract. */
val hostComponentNamePattern: Regex = Regex("^host:[a-z][a-z0-9-]{0,31}\\.[a-z][a-z0-9-]{0,47}$")

/**
 * What a Host renderer receives for one `host:<org>.<name>` node, mirroring Web
 * `HostComponentRenderProps`. The generation service has already validated [props] against the
 * Host's declared schema and the action names against its declaration.
 */
class HostComponentProps internal constructor(
    /** The component id inside the surface. */
    val id: String,
    /** The declared `host:<org>.<name>` name. */
    val name: String,
    /** Props with data bindings resolved against the surface data model (or the current row). */
    val props: JsonObject,
    /**
     * One handler per action the node binds, keyed by the declared action name. A handler sends
     * the action through the surface's normal action channel, with its resolved context as the
     * payload. Absent while the surface is read-only or cannot run that action.
     */
    val actions: Map<String, () -> Unit>,
    /** True while the surface is still streaming: draw, but do not act yet. */
    val streaming: Boolean,
    /** The node's resolved `accessibility.label`, for the Host to put on its root element. */
    val accessibilityLabel: String?,
)

/** Draws one Host component; [modifier] carries the node's semantics and must be applied to the root. */
typealias HostComponentRenderer = @Composable (props: HostComponentProps, modifier: Modifier) -> Unit

/**
 * Turns the Host's `name -> renderer` map into an extension for `LittlePressWidgetSurface(extensions = …)`.
 * Every name must match [hostComponentNamePattern], so a Host can never replace a catalog component.
 * A node whose name is not registered draws its declared fallback.
 */
fun hostComponents(renderers: Map<String, HostComponentRenderer>): StaticRendererExtension {
    val invalid = renderers.keys.filterNot(hostComponentNamePattern::matches).sorted()
    require(invalid.isEmpty()) { "Host component names must match host:<org>.<name>: ${invalid.joinToString()}" }
    val components = renderers.mapValues { (name, render) -> HostComponentAdapter(name, render) }
    return object : StaticRendererExtension {
        override val components: Map<String, StaticComponentRenderer> = components
    }
}

private class HostComponentAdapter(
    private val name: String,
    private val render: HostComponentRenderer,
) : StaticComponentRenderer {
    @Composable
    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
        render(hostComponentProps(node, name, context), modifier)
    }
}

internal fun hostComponentProps(node: StaticNode, name: String, context: StaticRenderContext): HostComponentProps {
    val declared = (node.props["actions"] as? JsonObject)?.keys.orEmpty()
    val actions = declared
        .filter { it in node.actions && context.interactive && context.actionAvailable(node, it) }
        .associateWith { key -> { context.dispatchAction(node, key) } }
    val label = ((node.props["accessibility"] as? JsonObject)?.get("label") as? JsonPrimitive)
        ?.takeIf { it.isString }?.content
    return HostComponentProps(
        id = node.sourceId,
        name = name,
        props = node.props["props"] as? JsonObject ?: JsonObject(emptyMap()),
        actions = actions,
        streaming = context.answerStreaming,
        accessibilityLabel = label,
    )
}
