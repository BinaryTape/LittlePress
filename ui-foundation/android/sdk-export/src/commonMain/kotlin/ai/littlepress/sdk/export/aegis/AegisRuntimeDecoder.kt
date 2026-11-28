package ai.littlepress.sdk.export.aegis

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement

/** Validates native bridge data against the Python owner's generated runtime schemas. */
object AegisRuntimeDecoder {
    private val json = Json { ignoreUnknownKeys = false }
    private val schemas: JsonObject by lazy { json.parseToJsonElement(aegisRuntimeSchemasJson) as JsonObject }

    fun decodeManifest(bytes: ByteArray): AegisRuntimeManifest {
        val manifest: AegisRuntimeManifest =
            decode(bytes, "manifest", AegisRuntimeLimits.manifestBytes) { json.decodeFromJsonElement(it) }
        val assets = manifest.assets
        val total = assets.bootstrapHtml.sizeBytes + assets.bootstrapScript.sizeBytes +
            assets.displayScript.sizeBytes + assets.workerScript.sizeBytes
        require(total <= AegisRuntimeLimits.runtimeBytes) { "invalid_runtime_manifest" }
        return manifest
    }

    fun decodeEnvelope(bytes: ByteArray): AegisEnvelope =
        decode(bytes, "envelope", AegisRuntimeLimits.messageBytes) { json.decodeFromJsonElement(it) }

    fun decodeState(bytes: ByteArray): AegisState =
        decode(bytes, "state", AegisRuntimeLimits.messageBytes) { json.decodeFromJsonElement(it) }

    fun validOutcome(value: JsonElement): Boolean = runCatching {
        val schema = schemas.getValue("action_outcome") as JsonObject
        value.toString().encodeToByteArray().size <= AegisRuntimeLimits.messageBytes &&
            finiteJson(value, 0) && validate(value, schema, schema, 0)
    }.getOrDefault(false)

    private fun <T> decode(bytes: ByteArray, name: String, limit: Int, convert: (JsonElement) -> T): T =
        decodeAgainst(schemas, bytes, name, limit, convert)

    /** The same checks against another runtime's schema set (both runtimes nest at most 32 deep). */
    internal fun <T> decodeAgainst(schemaSet: JsonObject, bytes: ByteArray, name: String, limit: Int, convert: (JsonElement) -> T): T {
        require(bytes.size <= limit) { "invalid_runtime_$name" }
        val text = bytes.decodeToString(throwOnInvalidSequence = true)
        require(bounded(text, AegisRuntimeLimits.containerDepth)) { "invalid_runtime_$name" }
        val value = json.parseToJsonElement(text)
        require(finiteJson(value, 0)) { "invalid_runtime_$name" }
        val root = schemaSet.getValue(name) as JsonObject
        require(validate(value, root, root, 0)) { "invalid_runtime_$name" }
        return convert(value)
    }

    private fun bounded(text: String, maxDepth: Int): Boolean {
        var depth = 0
        var quoted = false
        var escaped = false
        for (char in text) {
            if (quoted) {
                if (escaped) escaped = false else if (char == '\\') escaped = true else if (char == '"') quoted = false
            } else when (char) {
                '"' -> quoted = true
                '{', '[' -> { depth++; if (depth > maxDepth) return false }
                '}', ']' -> { depth--; if (depth < 0) return false }
            }
        }
        return depth == 0 && !quoted
    }

    private fun validate(value: JsonElement, rule: JsonObject, root: JsonObject, depth: Int): Boolean {
        if (depth > AegisRuntimeLimits.containerDepth) return false
        (rule["\$ref"] as? JsonPrimitive)?.contentOrNull?.let { reference ->
            val target = (root["\$defs"] as? JsonObject)?.get(reference.substringAfterLast('/')) as? JsonObject ?: return false
            return validate(value, target, root, depth)
        }
        (rule["anyOf"] as? JsonArray)?.let { choices ->
            if (choices.none { it is JsonObject && validate(value, it, root, depth + 1) }) return false
        }
        (rule["oneOf"] as? JsonArray)?.let { choices ->
            if (choices.count { it is JsonObject && validate(value, it, root, depth + 1) } != 1) return false
        }
        (rule["allOf"] as? JsonArray)?.forEach { condition ->
            val objectRule = condition as? JsonObject ?: return false
            val prerequisite = objectRule["if"] as? JsonObject
            if (prerequisite == null || validate(value, prerequisite, root, depth + 1)) {
                val consequence = objectRule["then"] as? JsonObject ?: objectRule
                if (!validate(value, consequence, root, depth + 1)) return false
            }
        }
        val declaredType = rule["type"]
        val types = when (declaredType) {
            is JsonPrimitive -> listOf(declaredType.content)
            is JsonArray -> declaredType.map { (it as JsonPrimitive).content }
            else -> emptyList()
        }
        if (types.isNotEmpty() && types.none { matchesType(value, it) }) return false
        rule["const"]?.let { if (!equal(value, it)) return false }
        (rule["enum"] as? JsonArray)?.let { if (it.none { item -> equal(value, item) }) return false }
        when (value) {
            is JsonObject -> {
                val properties = rule["properties"] as? JsonObject ?: JsonObject(emptyMap())
                val patterns = rule["patternProperties"] as? JsonObject ?: JsonObject(emptyMap())
                val required = rule["required"] as? JsonArray ?: JsonArray(emptyList())
                if (required.any { (it as JsonPrimitive).content !in value }) return false
                val max = (rule["maxProperties"] as? JsonPrimitive)?.content?.toIntOrNull()
                if (max != null && value.size > max) return false
                for ((key, child) in value) {
                    if (!validSurrogates(key)) return false
                    val direct = properties[key] as? JsonObject
                    val pattern = patterns.entries.firstOrNull { Regex(it.key).containsMatchIn(key) }?.value as? JsonObject
                    val childRule = direct ?: pattern
                    if (childRule == null) {
                        if (rule["additionalProperties"] == JsonPrimitive(false)) return false
                        val additional = rule["additionalProperties"] as? JsonObject
                        if (additional != null && !validate(child, additional, root, depth + 1)) return false
                    } else if (!validate(child, childRule, root, depth + 1)) return false
                }
            }
            is JsonArray -> {
                val min = (rule["minItems"] as? JsonPrimitive)?.content?.toIntOrNull()
                val max = (rule["maxItems"] as? JsonPrimitive)?.content?.toIntOrNull()
                if (min != null && value.size < min || max != null && value.size > max) return false
                val itemRule = rule["items"] as? JsonObject
                if (itemRule != null && value.any { !validate(it, itemRule, root, depth + 1) }) return false
            }
            JsonNull -> Unit
            is JsonPrimitive -> {
                if (value.isString) {
                    if (!validSurrogates(value.content)) return false
                    val length = value.content.length - value.content.count { it.isLowSurrogate() }
                    val min = (rule["minLength"] as? JsonPrimitive)?.content?.toIntOrNull()
                    val max = (rule["maxLength"] as? JsonPrimitive)?.content?.toIntOrNull()
                    if (min != null && length < min || max != null && length > max) return false
                    val pattern = (rule["pattern"] as? JsonPrimitive)?.content
                    if (pattern != null && !Regex(pattern).containsMatchIn(value.content)) return false
                } else if (value.booleanOrNull == null) {
                    val number = value.content.toDoubleOrNull() ?: return false
                    if (!number.isFinite()) return false
                    for ((field, accept) in listOf(
                        "minimum" to { bound: Double -> number >= bound },
                        "maximum" to { bound: Double -> number <= bound },
                        "exclusiveMinimum" to { bound: Double -> number > bound },
                        "exclusiveMaximum" to { bound: Double -> number < bound },
                    )) {
                        val bound = (rule[field] as? JsonPrimitive)?.content?.toDoubleOrNull()
                        if (bound != null && !accept(bound)) return false
                    }
                }
            }
        }
        return true
    }

    private fun finiteJson(value: JsonElement, depth: Int): Boolean {
        if (depth > AegisRuntimeLimits.containerDepth) return false
        return when (value) {
            JsonNull -> true
            is JsonObject -> value.all { (key, child) -> validSurrogates(key) && finiteJson(child, depth + 1) }
            is JsonArray -> value.all { finiteJson(it, depth + 1) }
            is JsonPrimitive -> if (value.isString) validSurrogates(value.content) else
                value.booleanOrNull != null || value.content.toDoubleOrNull()?.isFinite() == true
        }
    }

    internal fun matchesType(value: JsonElement, type: String): Boolean = when (type) {
        "object" -> value is JsonObject
        "array" -> value is JsonArray
        "null" -> value == JsonNull
        "string" -> value is JsonPrimitive && value.isString
        "boolean" -> value is JsonPrimitive && !value.isString && value.booleanOrNull != null
        "number" -> value is JsonPrimitive && !value.isString && value.booleanOrNull == null && value.content.toDoubleOrNull()?.isFinite() == true
        "integer" -> value is JsonPrimitive && !value.isString && value.booleanOrNull == null && value.content.toDoubleOrNull()?.let { it.isFinite() && it % 1.0 == 0.0 && it >= -9007199254740991.0 && it <= 9007199254740991.0 } == true
        else -> false
    }

    private fun equal(left: JsonElement, right: JsonElement): Boolean = if (left is JsonPrimitive && right is JsonPrimitive && !left.isString && !right.isString && left.booleanOrNull == null && right.booleanOrNull == null) {
        left.content.toDoubleOrNull() == right.content.toDoubleOrNull()
    } else left == right

    private fun validSurrogates(text: String): Boolean {
        var index = 0
        while (index < text.length) {
            if (text[index].isHighSurrogate()) {
                if (index + 1 >= text.length || !text[index + 1].isLowSurrogate()) return false
                index++
            } else if (text[index].isLowSurrogate()) return false
            index++
        }
        return true
    }
}
