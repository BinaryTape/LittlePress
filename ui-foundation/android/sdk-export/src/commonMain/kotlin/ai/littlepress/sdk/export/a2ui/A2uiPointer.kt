package ai.littlepress.sdk.export.a2ui

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject

/**
 * RFC 6901 JSON Pointers over kotlinx JsonElement trees.
 *
 * Mirrors `ui-foundation/surface/typescript/packages/renderer-web/src/core/pointer.ts` - the web reference
 * renderer's pure half is the conformance target for this decoder, so the
 * escaping rules, array handling and copy-on-write behaviour are kept 1:1.
 */
object A2uiPointer {

    /** `null` when the pointer is syntactically invalid (must be "" or start with "/"). */
    fun parse(pointer: String): List<String>? {
        if (pointer.isEmpty()) return emptyList()
        if (!pointer.startsWith("/")) return null
        return pointer.substring(1).split("/").map { segment ->
            segment.replace("~1", "/").replace("~0", "~")
        }
    }

    fun read(root: JsonElement?, pointer: String): JsonElement? {
        val segments = parse(pointer) ?: return null
        var current: JsonElement? = root
        for (segment in segments) {
            current = when (current) {
                is JsonObject -> current[segment]
                is JsonArray -> segment.toIntOrNull()?.let { current.getOrNull(it) }
                else -> null
            } ?: return null
        }
        return current
    }

    /** Copy-on-write set: only the touched path is rebuilt, missing containers are created. */
    fun write(root: JsonElement?, pointer: String, value: JsonElement): JsonElement? {
        val segments = parse(pointer) ?: return null
        if (segments.isEmpty()) return value
        return writeSegments(root, segments, value)
    }

    /** Copy-on-write delete: removes an object key or splices an array index. */
    fun delete(root: JsonElement?, pointer: String): JsonElement? {
        val segments = parse(pointer) ?: return null
        if (segments.isEmpty()) return JsonNull
        return deleteSegments(root, segments) ?: root
    }

    private fun writeSegments(node: JsonElement?, segments: List<String>, value: JsonElement): JsonElement {
        val head = segments.first()
        val rest = segments.drop(1)
        val index = head.toIntOrNull()
        return when {
            node is JsonArray && index != null -> buildJsonArray {
                val size = maxOf(node.size, index + 1)
                for (position in 0 until size) {
                    val existing = node.getOrNull(position) ?: JsonNull
                    add(
                        if (position == index) {
                            if (rest.isEmpty()) value else writeSegments(existing, rest, value)
                        } else {
                            existing
                        },
                    )
                }
            }
            node is JsonObject -> buildJsonObject {
                node.forEach { (key, entry) -> if (key != head) put(key, entry) }
                put(head, if (rest.isEmpty()) value else writeSegments(node[head], rest, value))
            }
            // Missing container: arrays for numeric segments, objects otherwise.
            index != null -> buildJsonArray {
                for (position in 0 until index) add(JsonNull)
                add(if (rest.isEmpty()) value else writeSegments(null, rest, value))
            }
            else -> buildJsonObject {
                put(head, if (rest.isEmpty()) value else writeSegments(null, rest, value))
            }
        }
    }

    private fun deleteSegments(node: JsonElement?, segments: List<String>): JsonElement? {
        val head = segments.first()
        val rest = segments.drop(1)
        return when (node) {
            is JsonObject -> {
                if (rest.isEmpty()) {
                    if (!node.containsKey(head)) return null
                    buildJsonObject { node.forEach { (key, entry) -> if (key != head) put(key, entry) } }
                } else {
                    val child = deleteSegments(node[head], rest) ?: return null
                    buildJsonObject {
                        node.forEach { (key, entry) -> if (key != head) put(key, entry) }
                        put(head, child)
                    }
                }
            }
            is JsonArray -> {
                val index = head.toIntOrNull() ?: return null
                if (index !in 0 until node.size) return null
                if (rest.isEmpty()) {
                    buildJsonArray { node.forEachIndexed { position, entry -> if (position != index) add(entry) } }
                } else {
                    val child = deleteSegments(node[index], rest) ?: return null
                    buildJsonArray {
                        node.forEachIndexed { position, entry -> add(if (position == index) child else entry) }
                    }
                }
            }
            else -> null
        }
    }
}
