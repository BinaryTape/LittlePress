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

/** A bounded, schema-checked description. This is data, not permission to execute source. */
sealed interface AegisDecodeResult {
    data class Valid(val artifact: AegisArtifact) : AegisDecodeResult
    data object UnsupportedSchema : AegisDecodeResult
    data object UnsupportedBridge : AegisDecodeResult
    data class Invalid(val issue: AegisIssue) : AegisDecodeResult
}

data class AegisIssue(val path: String, val message: String)

object AegisArtifactDecoder {
    private val json = Json { ignoreUnknownKeys = false }
    private val schema: JsonObject by lazy { json.parseToJsonElement(aegisContractSchemaJson) as JsonObject }
    private val resourceIssue = AegisIssue("", "Expected finite JSON within 64 KiB and 32 container levels, with valid Unicode")

    fun decode(rawJson: ByteArray): AegisDecodeResult {
        if (rawJson.size > AegisContractLimits.jsonBytes) return AegisDecodeResult.Invalid(resourceIssue)
        val text = try { rawJson.decodeToString(throwOnInvalidSequence = true) } catch (_: Exception) {
            return AegisDecodeResult.Invalid(resourceIssue)
        }
        if (!boundedJsonText(text)) return AegisDecodeResult.Invalid(resourceIssue)
        val value = try { json.parseToJsonElement(text) } catch (_: Exception) {
            return AegisDecodeResult.Invalid(AegisIssue("", "Expected valid JSON"))
        }
        if (!validJsonPrimitives(value)) return AegisDecodeResult.Invalid(resourceIssue)
        val objectValue = value as? JsonObject
        if (objectValue != null) {
            val expectedSchema = (schema["properties"] as JsonObject)["schema_version"] as JsonObject
            val schemaValue = objectValue["schema_version"] as? JsonPrimitive
            if (schemaValue?.isString == true && schemaValue.content != (expectedSchema["const"] as JsonPrimitive).content) {
                return AegisDecodeResult.UnsupportedSchema
            }
            val expectedBridge = (schema["properties"] as JsonObject)["bridge_version"] as JsonObject
            val bridgeValue = objectValue["bridge_version"] as? JsonPrimitive
            if (bridgeValue != null && !bridgeValue.isString && integerValue(bridgeValue) != null &&
                integerValue(bridgeValue) != integerValue(expectedBridge["const"] as JsonPrimitive)) {
                return AegisDecodeResult.UnsupportedBridge
            }
        }
        val issue = validate(value, schema, "")
        if (issue != null) return AegisDecodeResult.Invalid(issue)
        return try {
            AegisDecodeResult.Valid(json.decodeFromJsonElement<AegisArtifact>(normalizeIntegers(value, schema)))
        } catch (_: Exception) {
            AegisDecodeResult.Invalid(AegisIssue("", "Expected a valid program artifact"))
        }
    }

    private fun boundedJsonText(text: String): Boolean {
        var depth = 0
        var string = false
        var escaped = false
        var index = 0
        while (index < text.length) {
            val char = text[index]
            if (char.isHighSurrogate()) {
                if (index + 1 >= text.length || !text[index + 1].isLowSurrogate()) return false
                index++
            } else if (char.isLowSurrogate()) return false
            if (string) {
                if (escaped) escaped = false
                else if (char == '\\') escaped = true
                else if (char == '"') string = false
            } else when (char) {
                '"' -> string = true
                '{', '[' -> { depth++; if (depth > AegisContractLimits.containerDepth) return false }
                '}', ']' -> depth--
            }
            if (depth < 0) return false
            index++
        }
        return depth == 0 && !string
    }

    private fun validJsonPrimitives(value: JsonElement): Boolean = when (value) {
        is JsonObject -> value.all { (key, child) -> key.hasPairedSurrogates() && validJsonPrimitives(child) }
        is JsonArray -> value.all(::validJsonPrimitives)
        JsonNull -> true
        is JsonPrimitive -> when {
            value.isString -> value.content.hasPairedSurrogates()
            value.booleanOrNull != null -> true
            else -> value.content.toDoubleOrNull()?.isFinite() == true
        }
    }

    private fun String.hasPairedSurrogates(): Boolean {
        var index = 0
        while (index < length) {
            if (this[index].isHighSurrogate()) {
                if (index + 1 >= length || !this[index + 1].isLowSurrogate()) return false
                index++
            } else if (this[index].isLowSurrogate()) return false
            index++
        }
        return true
    }

    private fun validate(value: JsonElement, rule: JsonObject, path: String): AegisIssue? {
        val reference = (rule["\$ref"] as? JsonPrimitive)?.contentOrNull
        if (reference != null) {
            val name = reference.removePrefix("#/\$defs/")
            val target = (schema["\$defs"] as JsonObject)[name] as? JsonObject
                ?: return AegisIssue(path, "Unsupported contract rule")
            return validate(value, target, path)
        }
        val type = (rule["type"] as? JsonPrimitive)?.contentOrNull
        val correctType = when (type) {
            "object" -> value is JsonObject
            "array" -> value is JsonArray
            "string" -> value is JsonPrimitive && value.isString
            "boolean" -> value is JsonPrimitive && !value.isString && value.booleanOrNull != null
            "integer" -> value is JsonPrimitive && !value.isString && integerValue(value) != null
            else -> false
        }
        if (!correctType) return AegisIssue(path, "Expected $type")
        val constant = rule["const"]
        if (constant != null && (if (type == "integer") integerValue(value as JsonPrimitive) != integerValue(constant as JsonPrimitive) else value != constant))
            return AegisIssue(path, "Must equal the supported contract value")
        val enumeration = rule["enum"] as? JsonArray
        if (enumeration != null && enumeration.none {
                if (type == "integer") it is JsonPrimitive && integerValue(it) == integerValue(value as JsonPrimitive)
                else it == value
            }) return AegisIssue(path, "Must be a supported value")
        when (value) {
            is JsonObject -> {
                val max = (rule["maxProperties"] as? JsonPrimitive)?.content?.toInt()
                if (max != null && value.size > max) return AegisIssue(path, "Too many properties")
                val properties = rule["properties"] as? JsonObject ?: JsonObject(emptyMap())
                val patternRules = rule["patternProperties"] as? JsonObject ?: JsonObject(emptyMap())
                val required = rule["required"] as? JsonArray ?: JsonArray(emptyList())
                for (field in required) {
                    val name = (field as JsonPrimitive).content
                    if (name !in value) return AegisIssue("$path/${escape(name)}", "Required field is missing")
                }
                for ((name, child) in value) {
                    val direct = properties[name] as? JsonObject
                    val pattern = patternRules.entries.firstOrNull { Regex(it.key).matches(name) }?.value as? JsonObject
                    val childRule = direct ?: pattern
                    if (childRule == null) return AegisIssue(path, if (patternRules.isEmpty()) "Only fields defined by the program contract are allowed" else "Port names must start with an ASCII letter, contain only ASCII letters, digits or underscore, and have at most 64 characters")
                    val childPath = "$path/${escape(name)}"
                    validate(child, childRule, childPath)?.let { return it }
                }
            }
            is JsonArray -> {
                val max = (rule["maxItems"] as? JsonPrimitive)?.content?.toInt()
                if (max != null && value.size > max) return AegisIssue(path, "Too many items")
                if ((rule["uniqueItems"] as? JsonPrimitive)?.booleanOrNull == true && value.toSet().size != value.size)
                    return AegisIssue(path, "Items must be unique")
                val itemRule = rule["items"] as? JsonObject
                if (itemRule != null) value.forEachIndexed { index, child ->
                    validate(child, itemRule, "$path/$index")?.let { return it }
                }
            }
            is JsonPrimitive -> when (type) {
                "string" -> {
                    val min = (rule["minLength"] as? JsonPrimitive)?.content?.toInt()
                    val max = (rule["maxLength"] as? JsonPrimitive)?.content?.toInt()
                    val length = value.content.codePointLength()
                    if (min != null && length < min || max != null && length > max) return AegisIssue(path, "Text length is outside the supported range")
                    val pattern = (rule["pattern"] as? JsonPrimitive)?.content
                    if (pattern != null && !Regex(pattern).containsMatchIn(value.content)) return AegisIssue(path, "Text does not match the contract rule")
                }
                "integer" -> {
                    val number = integerValue(value)!!
                    val minimum = (rule["minimum"] as? JsonPrimitive)?.let(::integerValue)
                    val maximum = (rule["maximum"] as? JsonPrimitive)?.let(::integerValue)
                    if (minimum != null && number < minimum || maximum != null && number > maximum) return AegisIssue(path, "Integer is outside the supported range")
                }
            }
        }
        return null
    }

    private fun integerValue(value: JsonPrimitive): Long? {
        if (value.isString || value.booleanOrNull != null) return null
        val number = value.content.toDoubleOrNull() ?: return null
        if (!number.isFinite() || number % 1.0 != 0.0 || number < Long.MIN_VALUE.toDouble() || number >= Long.MAX_VALUE.toDouble()) return null
        return number.toLong()
    }

    private fun normalizeIntegers(value: JsonElement, rule: JsonObject): JsonElement {
        val reference = (rule["\$ref"] as? JsonPrimitive)?.contentOrNull
        if (reference != null) return normalizeIntegers(value, (schema["\$defs"] as JsonObject)[reference.removePrefix("#/\$defs/")] as JsonObject)
        return when (value) {
            is JsonObject -> JsonObject(value.mapValues { (name, child) ->
                val childRule = ((rule["properties"] as? JsonObject)?.get(name)
                    ?: (rule["patternProperties"] as? JsonObject)?.entries?.firstOrNull { Regex(it.key).matches(name) }?.value) as JsonObject
                normalizeIntegers(child, childRule)
            })
            is JsonArray -> JsonArray(value.map { normalizeIntegers(it, rule["items"] as JsonObject) })
            is JsonPrimitive -> if ((rule["type"] as? JsonPrimitive)?.content == "integer") JsonPrimitive(integerValue(value)!!) else value
        }
    }

    private fun String.codePointLength(): Int = length - indices.count { this[it].isLowSurrogate() }
    private fun escape(name: String): String = name.replace("~", "~0").replace("/", "~1")
}
