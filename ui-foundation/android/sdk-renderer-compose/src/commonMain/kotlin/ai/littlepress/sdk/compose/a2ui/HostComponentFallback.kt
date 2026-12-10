package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.StaticNode
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * The fallback strategy a Host component node (`host:<org>.<name>`) draws when no renderer is
 * registered for its name, or null to keep the unsupported-component line. Mirrors Web
 * `RenderComponent`: only `host:` nodes honour their fallback, with `hide` or `replace_with_text`.
 */
internal fun hostComponentFallback(node: StaticNode): String? {
    if (!node.component.startsWith("host:")) return null
    val strategy = ((node.props["fallback"] as? JsonObject)?.get("strategy") as? JsonPrimitive)
        ?.takeIf { it.isString }?.content
    return strategy?.takeIf { it == "hide" || it == "replace_with_text" }
}
