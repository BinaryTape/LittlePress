package ai.littlepress.sdk.runtime

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.Json

/**
 * A `SurfaceUpdate` from the Host: the A2UI messages that take the surface [surfaceId] from
 * [baseRevision] to [revision]. Only `updateComponents` and `updateDataModel` can appear, each
 * for the same surface; a surface is only ever created by a snapshot.
 */
class WidgetSurfaceUpdate internal constructor(
    val surfaceId: String,
    val baseRevision: Long,
    val revision: Long,
    internal val messages: List<JsonObject>,
) {
    companion object {
        fun decode(source: String): WidgetSurfaceUpdate {
            StaticSurfaceDecoder.checkJsonBounds(source)
            val root = Json.parseToJsonElement(source) as? JsonObject ?: throw IllegalArgumentException("Expected update object")
            require(root.string("contract_version") == "1.0") { "Unsupported update contract" }
            val surfaceId = root.string("surface_id")
            require(!surfaceId.isNullOrBlank()) { "Missing surface_id" }
            val base = root.revision("base_revision")
            val revision = root.revision("revision")
            require(revision > base) { "revision must be greater than base_revision" }
            val messages = (root["messages"] as? JsonArray)?.map { it as? JsonObject ?: throw IllegalArgumentException("Invalid message") }
            require(!messages.isNullOrEmpty()) { "Missing messages" }
            return WidgetSurfaceUpdate(surfaceId, base, revision, messages)
        }
    }

    /**
     * Whether every message changes only the Widget that follows a done answer: its components
     * (ids under `w.`) or its data under `/data`. A done answer takes no other change.
     */
    val onlyWidget: Boolean get() = messages.all { message ->
        val components = (message["updateComponents"] as? JsonObject)?.get("components") as? JsonArray
        val data = message["updateDataModel"] as? JsonObject
        when {
            components != null -> components.all { (it as? JsonObject)?.string("id")?.startsWith("w.") == true }
            data != null -> data.string("path").let { it == "/data" || it?.startsWith("/data/") == true }
            else -> false
        }
    }
}

/** What a snapshot or an update did to the surface a stream shows. */
sealed interface SurfaceStreamResult {
    /** Validated and committed; the surface draws [revision] on the next frame. */
    data class Applied(val revision: Long) : SurfaceStreamResult
    /** Not newer than the [revision] shown (a late or repeated one); nothing changed. */
    data class Ignored(val revision: Long) : SurfaceStreamResult
    /** Nothing changed; the Host should send a whole snapshot. */
    data class NeedsSnapshot(val reason: SnapshotReason) : SurfaceStreamResult
}

enum class SnapshotReason(val wire: String) {
    /** No snapshot has been shown yet. */
    NoSnapshot("no_snapshot"),
    /** The update is for another surface than the one shown. */
    SurfaceMismatch("surface_mismatch"),
    /** The update starts from another revision than the one shown: one went missing. */
    BaseMismatch("base_mismatch"),
    /** What arrived failed validation, or changes more than the Widget of an answer already done. */
    InvalidUpdate("invalid_update"),
}

/** The largest revision: 2^53 − 1, the largest whole number every Host and renderer reads exactly. */
const val MAX_SURFACE_REVISION = 9_007_199_254_740_991L

internal fun JsonObject.revision(key: String): Long {
    val value = (this[key] as? JsonPrimitive)?.takeIf { !it.isString }?.longOrNull
    require(value != null && value in 0..MAX_SURFACE_REVISION) { "Invalid $key" }
    return value
}

/** The `revision` of a snapshot (a `SurfaceArtifact`), or null when the bundle carries none. */
fun widgetSnapshotRevision(source: String): Long? {
    val root = Json.parseToJsonElement(source) as? JsonObject ?: return null
    return if ("revision" in root) root.revision("revision") else null
}
