package ai.littlepress.demo

import android.content.Context
import android.graphics.BitmapFactory
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** The demo Host supplies only exact URLs backed by its bundled sample photos. No network. */
internal fun loadWidgetImages(context: Context, bundle: String): Map<String, ImageBitmap> {
    if (bundle.isEmpty()) return emptyMap()
    val requested = mutableSetOf<String>()
    fun collect(value: JsonElement) {
        when (value) {
            is JsonObject -> value.values.forEach(::collect)
            is JsonArray -> value.forEach(::collect)
            is JsonPrimitive -> if (value.isString) requested.add(value.content)
        }
    }
    collect(Json.parseToJsonElement(bundle))
    return context.assets.list("images").orEmpty().filter { it.endsWith(".webp") }.mapNotNull { name ->
        val url = "https://littlepress.ai/samples/images/$name"
        if (url !in requested) return@mapNotNull null
        val bitmap = runCatching {
            context.assets.open("images/$name").use { BitmapFactory.decodeStream(it) }
        }.getOrNull() ?: return@mapNotNull null
        url to bitmap.asImageBitmap()
    }.toMap()
}
