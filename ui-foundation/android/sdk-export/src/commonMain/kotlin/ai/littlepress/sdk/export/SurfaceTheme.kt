package ai.littlepress.sdk.export

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

/** The style pack, mode and token overrides a renderer draws a surface with. */
@Serializable
data class SurfaceTheme(
    val stylePack: String,
    val version: String,
    val mode: String = "system",
    val tokens: Map<String, JsonElement> = emptyMap(),
    val id: String? = null,
    val name: String? = null,
    val accessibility: Map<String, JsonElement> = emptyMap(),
)
