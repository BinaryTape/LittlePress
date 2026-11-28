package ai.littlepress.sdk.runtime

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonPrimitive

fun JsonObject.text(name: String): String? = get(name).asText()

fun JsonObject.number(name: String): Double? = (get(name) as? JsonPrimitive)?.doubleOrNull?.takeIf { it.isFinite() }

fun JsonObject.bool(name: String): Boolean? = get(name)?.jsonPrimitive?.booleanOrNull

fun JsonObject.obj(name: String): JsonObject? = get(name) as? JsonObject

fun JsonObject.array(name: String): JsonArray? = get(name) as? JsonArray

fun JsonElement?.asText(): String? {
    val primitive = this as? JsonPrimitive ?: return null
    if (primitive is JsonNull) return null
    return primitive.content
}

fun JsonElement?.asObject(): JsonObject? = this as? JsonObject

fun JsonElement?.asArray(): JsonArray? = this as? JsonArray
