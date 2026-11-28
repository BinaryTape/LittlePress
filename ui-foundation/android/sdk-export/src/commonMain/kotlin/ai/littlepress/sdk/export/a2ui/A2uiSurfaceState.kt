package ai.littlepress.sdk.export.a2ui

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * The A2UI v1.0 state machine: a pure fold over `createSurface` /
 * `updateComponents` / `updateDataModel` / `deleteSurface`.
 *
 * Conformance target: `ui-foundation/surface/typescript/packages/renderer-web/src/core/state.ts`. The web
 * reference renderer, this Compose decoder and the future SwiftUI decoder
 * must agree on these semantics; the golden fixtures under
 * Foundation's public A2UI fixture is the cross-platform contract anchor.
 */

enum class A2uiIssueKind {
    UNKNOWN_MESSAGE,
    SURFACE_MISMATCH,
    NO_SURFACE,
    INVALID_POINTER,
    DELETED_SURFACE,
    DUPLICATE_SURFACE,
    FUNCTION_NOT_ALLOWED,
}

data class A2uiIssue(
    val kind: A2uiIssueKind,
    val messageIndex: Int,
    val detail: String,
)

/** One component: a flat JsonObject with `id`, `component` and free-form props. */
typealias A2uiComponent = JsonObject

data class A2uiSurfaceState(
    val surfaceId: String? = null,
    val catalogId: String? = null,
    val rendererHints: JsonObject = EMPTY_OBJECT,
    val components: Map<String, A2uiComponent> = emptyMap(),
    val componentIds: List<String> = emptyList(),
    val rootComponentId: String? = null,
    val dataModel: JsonElement? = null,
    val deleted: Boolean = false,
    val appliedMessageCount: Int = 0,
    val agentFunctionResponses: List<JsonObject> = emptyList(),
    val issues: List<A2uiIssue> = emptyList(),
) {
    val renderable: Boolean get() = !deleted && rootComponentId != null

    companion object {
        val EMPTY_OBJECT: JsonObject = JsonObject(emptyMap())
    }
}

object A2uiStateMachine {

    private val json = Json { ignoreUnknownKeys = true }

    private const val SCHEMA_COMMIT = "05437cb7283a5f6e09eec4c4cd627d3f88072e48"
    private val ENVELOPE_MEMBERS = listOf(
        "createSurface",
        "updateComponents",
        "updateDataModel",
        "deleteSurface",
        "callRendererFunction",
        "agentFunctionResponse",
    )

    /** Decodes a correlated SurfaceArtifact. */
    fun readMessages(bundleJson: String): List<JsonObject> {
        val section = json.parseToJsonElement(bundleJson).jsonObject
        val protocol = section["protocol"] as? JsonObject ?: return emptyList()
        if (
            protocol.stringOrNull("version") != "v1.0" ||
            protocol.stringOrNull("schema") != "agent_to_renderer" ||
            protocol.stringOrNull("schema_commit") != SCHEMA_COMMIT ||
            protocol.stringOrNull("media_type") != "application/a2ui+json"
        ) return emptyList()
        val messages = section["messages"] as? JsonArray ?: return emptyList()
        val surfaceId = section.stringOrNull("surface_id") ?: return emptyList()
        val catalogId = (section["catalog"] as? JsonObject)?.stringOrNull("id")
            ?: return emptyList()
        val create = (messages.firstOrNull() as? JsonObject)?.get("createSurface") as? JsonObject
            ?: return emptyList()
        if (
            create.stringOrNull("surfaceId") != surfaceId ||
            create.stringOrNull("catalogId") != catalogId
        ) return emptyList()
        return messages.mapNotNull { it as? JsonObject }
    }

    fun fold(messages: List<JsonObject>, previous: A2uiSurfaceState? = null): A2uiSurfaceState {
        var state = previous ?: A2uiSurfaceState()
        val issues = mutableListOf<A2uiIssue>()
        var applied = state.appliedMessageCount

        messages.forEachIndexed { index, message ->
            val kind = ENVELOPE_MEMBERS.firstOrNull { message[it] is JsonObject }
            if (kind == null) {
                issues += A2uiIssue(
                    A2uiIssueKind.UNKNOWN_MESSAGE,
                    index,
                    "Message carries no recognized A2UI v1.0 envelope member.",
                )
                return@forEachIndexed
            }
            val payload = message[kind]!!.jsonObject

            if (kind == "createSurface") {
                val surfaceId = payload.stringOrNull("surfaceId")
                val components = (payload["components"] as? JsonArray)
                    ?.mapNotNull { it as? JsonObject }
                    ?.filter { it.stringOrNull("id") != null }
                    .orEmpty()
                if (surfaceId == null) {
                    issues += A2uiIssue(
                        A2uiIssueKind.UNKNOWN_MESSAGE,
                        index,
                        "createSurface is missing surfaceId.",
                    )
                    return@forEachIndexed
                }
                if (state.surfaceId != null) {
                    issues += A2uiIssue(
                        A2uiIssueKind.DUPLICATE_SURFACE,
                        index,
                        "Surface id \"$surfaceId\" cannot be created twice in one renderer lifetime.",
                    )
                    return@forEachIndexed
                }
                val metadata = payload["metadata"] as? JsonObject
                val extensions = metadata?.get("extensions") as? JsonObject
                val rendererHints = extensions?.get("littlepress") as? JsonObject
                    ?: A2uiSurfaceState.EMPTY_OBJECT
                state = A2uiSurfaceState(
                    surfaceId = surfaceId,
                    catalogId = payload.stringOrNull("catalogId"),
                    rendererHints = rendererHints,
                    components = components.associateBy { it.stringOrNull("id")!! },
                    componentIds = components.map { it.stringOrNull("id")!! },
                    rootComponentId = (components.firstOrNull { it.stringOrNull("id") == "root" }
                        ?: components.firstOrNull())?.stringOrNull("id"),
                    dataModel = payload["dataModel"] ?: A2uiSurfaceState.EMPTY_OBJECT,
                    agentFunctionResponses = state.agentFunctionResponses,
                )
                applied += 1
                return@forEachIndexed
            }

            if (kind == "callRendererFunction") {
                val call = payload["callFunction"] as? JsonObject
                val functionName = call?.stringOrNull("call")
                issues += A2uiIssue(
                    A2uiIssueKind.FUNCTION_NOT_ALLOWED,
                    index,
                    "Function \"$functionName\" is renderer-only in the LittlePress catalog and cannot be called by the agent.",
                )
                return@forEachIndexed
            }

            if (kind == "agentFunctionResponse") {
                state = state.copy(agentFunctionResponses = state.agentFunctionResponses + payload)
                applied += 1
                return@forEachIndexed
            }

            val targetSurfaceId = payload.stringOrNull("surfaceId")
            when {
                targetSurfaceId == null -> {
                    issues += A2uiIssue(A2uiIssueKind.UNKNOWN_MESSAGE, index, "$kind is missing a usable surfaceId.")
                    return@forEachIndexed
                }
                state.surfaceId == null -> {
                    issues += A2uiIssue(A2uiIssueKind.NO_SURFACE, index, "$kind arrived before any createSurface.")
                    return@forEachIndexed
                }
                state.surfaceId != targetSurfaceId -> {
                    issues += A2uiIssue(
                        A2uiIssueKind.SURFACE_MISMATCH,
                        index,
                        "$kind targets surface \"$targetSurfaceId\" but the runtime holds \"${state.surfaceId}\".",
                    )
                    return@forEachIndexed
                }
                state.deleted -> {
                    issues += A2uiIssue(
                        A2uiIssueKind.DELETED_SURFACE,
                        index,
                        "$kind arrived after the surface was deleted.",
                    )
                    return@forEachIndexed
                }
            }

            when (kind) {
                "updateComponents" -> {
                    val updates = (payload["components"] as? JsonArray)
                        ?.mapNotNull { it as? JsonObject }
                        ?.filter { it.stringOrNull("id") != null }
                        .orEmpty()
                    val table = state.components.toMutableMap()
                    val ids = state.componentIds.toMutableList()
                    for (component in updates) {
                        val id = component.stringOrNull("id")!!
                        if (id !in table) ids += id
                        table[id] = component
                    }
                    val merged = ids.mapNotNull(table::get)
                    val rootId = (merged.firstOrNull { it.stringOrNull("id") == "root" }
                        ?: merged.firstOrNull())?.stringOrNull("id")
                    state = state.copy(components = table, componentIds = ids, rootComponentId = rootId)
                    applied += 1
                }

                "updateDataModel" -> {
                    if (!payload.containsKey("value")) {
                        issues += A2uiIssue(
                            A2uiIssueKind.UNKNOWN_MESSAGE,
                            index,
                            "updateDataModel is missing required value.",
                        )
                        return@forEachIndexed
                    }
                    val rawPath = payload.stringOrNull("path") ?: ""
                    val path = if (rawPath == "/") "" else rawPath
                    if (A2uiPointer.parse(path) == null) {
                        issues += A2uiIssue(
                            A2uiIssueKind.INVALID_POINTER,
                            index,
                            "updateDataModel path \"$path\" is not a JSON Pointer.",
                        )
                        return@forEachIndexed
                    }
                    val value = payload["value"]!!
                    val dataModel = if (value is JsonNull) {
                        if (path.isEmpty()) A2uiSurfaceState.EMPTY_OBJECT else A2uiPointer.delete(state.dataModel, path)
                    } else {
                        A2uiPointer.write(state.dataModel, path, value)
                    }
                    state = state.copy(dataModel = dataModel)
                    applied += 1
                }

                "deleteSurface" -> {
                    state = state.copy(
                        components = emptyMap(),
                        componentIds = emptyList(),
                        rootComponentId = null,
                        dataModel = null,
                        deleted = true,
                    )
                    applied += 1
                }
            }
        }

        return state.copy(appliedMessageCount = applied, issues = state.issues + issues)
    }

    /**
     * Resolves a component property value: a `{path}` object is a JSON Pointer
     * binding into the data model, anything else is a literal.
     */
    fun resolveValue(value: JsonElement?, dataModel: JsonElement?): JsonElement? {
        if (value is JsonObject && value.keys == setOf("path")) {
            val path = value.stringOrNull("path") ?: return null
            return A2uiPointer.read(dataModel, path)
        }
        return value
    }

    fun resolveString(value: JsonElement?, dataModel: JsonElement?): String? {
        val resolved = resolveValue(value, dataModel) ?: return null
        return runCatching { resolved.jsonPrimitive.takeIf { it.isString }?.content }.getOrNull()
    }

    private fun JsonObject.stringOrNull(key: String): String? =
        runCatching { (this[key])?.jsonPrimitive?.takeIf { it.isString }?.content }.getOrNull()
}
