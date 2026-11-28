package ai.littlepress.sdk.aegis

/** Request IDs for executable guest messages within one execution epoch. */
internal class AegisRequestHistory {
    enum class Decision { CONTROL, EXECUTE, SUSPENDED, CONFLICT }

    private val ids = mutableSetOf<String>()

    fun accept(kind: String, requestId: String, paused: Boolean): Decision {
        if (kind !in setOf("set_output", "invoke", "client_effect")) return Decision.CONTROL
        if (requestId in ids || ids.size >= 4096) return Decision.CONFLICT
        ids.add(requestId)
        return if (paused) Decision.SUSPENDED else Decision.EXECUTE
    }

    fun clear() = ids.clear()
}
