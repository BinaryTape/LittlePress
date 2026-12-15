package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.StaticNode
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** What the surface draws for a node no renderer is registered for, as Web `RenderComponent` does. */
internal enum class UnregisteredDraw {
    /** A `host:` node with `replace_with_text`: its declared text, and nothing of the component. */
    FallbackText,

    /** A `host:` node with `hide` or `render_degraded`: nothing. */
    Hidden,

    /** Anything else: the unsupported-component line. */
    Unsupported,
}

internal fun unregisteredDraw(node: StaticNode): UnregisteredDraw {
    if (!node.component.startsWith("host:")) return UnregisteredDraw.Unsupported
    val strategy = ((node.props["fallback"] as? JsonObject)?.get("strategy") as? JsonPrimitive)
        ?.takeIf { it.isString }?.content
    return when (strategy) {
        "replace_with_text" -> UnregisteredDraw.FallbackText
        "hide", "render_degraded" -> UnregisteredDraw.Hidden
        else -> UnregisteredDraw.Unsupported
    }
}
