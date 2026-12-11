package ai.littlepress.sdk.runtime

import ai.littlepress.sdk.export.WidgetActionKind
import ai.littlepress.sdk.export.a2ui.A2uiPointer
import ai.littlepress.sdk.export.a2ui.A2uiStateMachine
import ai.littlepress.sdk.export.a2ui.A2uiSurfaceState
import kotlinx.serialization.json.*

/**
 * One action a component declares, resolved against the current input state. The event
 * context is split the way the Web renderer splits it: [payload] is every key except
 * `_littlepress`, and [metadata] is the `_littlepress` object (empty when absent).
 */
data class WidgetActionBinding(
    val name: String,
    val payload: JsonObject,
    val metadata: JsonObject = JsonObject(emptyMap()),
    val itemId: String? = null,
    val kind: WidgetActionKind = WidgetActionKind.Event,
)

/**
 * A bounded, resolved view of canonical messages, not a second wire format.
 *
 * [composedRow] marks a node inside a composed row: an instance of a repeat template whose
 * component is not `lp.list-row` (`LPListRow_Default`), and every static descendant of it.
 * [composedTemplate] is set on the container that repeats such a template, and names the
 * template's component. List-row templates and nodes outside a template leave both unset.
 * [composedRowRoot] is set only on the node a composed-row template expands to (the row's
 * outermost component, not its descendants): the one node whose `tapAction` makes the whole row
 * tappable (R7). A `tapAction` anywhere else is resolved as before and ignored by the renderer.
 */
data class StaticNode(
    val id: String,
    val component: String,
    val props: JsonObject,
    val children: List<StaticNode>,
    val sourceId: String = id,
    val valuePath: String? = null,
    val actions: Map<String, WidgetActionBinding> = emptyMap(),
    val composedRow: Boolean = false,
    val composedTemplate: String? = null,
    val composedRowRoot: Boolean = false,
    val declaredActions: Set<String> = emptySet(),
    val renderPath: String = id,
)
data class PreviewDiagnostic(val code: String, val componentId: String = "", val message: String)
data class StaticSurface(
    val root: StaticNode,
    val diagnostics: List<PreviewDiagnostic>,
    val rendererHints: JsonObject = JsonObject(emptyMap()),
    /** The absolute data paths the surface's local calculations read (see [calculationReadPaths]). */
    val calculationInputs: Set<String> = emptySet(),
    /**
     * The glyph dictionaries typeset formulas name in `geometry.glyphs`, by data-model pointer
     * (`/answer/glyphs`). Read once here; a formula's props keep the `{"path": ...}` as written,
     * so an answer's one dictionary is not copied into, or charged against, every formula.
     */
    val mathGlyphs: Map<String, JsonObject> = emptyMap(),
)

/**
 * Whether a local calculation may read an input control's current value. The renderer runs its
 * own field rules here; a control that fails them makes every calculation reading its path fail
 * with `invalid_input` and the returned message, rather than compute from a value the field
 * itself refuses. Web does the same with `calculationInputErrors`.
 */
fun interface CalculationFieldCheck {
    /** The message for [node]'s current value, or null when a calculation may read it. */
    fun invalidMessage(node: StaticNode, rendererHints: JsonObject): String?
}

/**
 * Sets no fixed report-page, component-definition, array-item or text-length limit.
 * JSON nesting past [MAX_JSON_DEPTH], a component cycle,
 * a tree deeper than [MAX_DEPTH], or an array write that would leave a gap is refused.
 * Actual node expansion is limited to the input's JSON value count plus 20,000 nodes,
 * with separate input-sized budgets for resolved JSON values and UTF-16 strings.
 * High reuse may exceed these allowances; explicit large input is not a memory guarantee.
 */
object StaticSurfaceDecoder {
    const val RENDERER_VERSION = "1.2.0"
    const val CATALOG_VERSION = "1.0.0"
    const val MAX_DEPTH = 32
    const val MAX_JSON_DEPTH = 48
    private const val LITTLEPRESS_ACTION_METADATA = "_littlepress"

    /** Run before JSON parsing, so a hostile nesting depth cannot overflow the parser. */
    fun checkJsonBounds(source: String) {
        var depth = 0
        var quoted = false
        var escaped = false
        source.forEach { ch ->
            if (quoted) {
                if (escaped) escaped = false
                else if (ch == '\\') escaped = true
                else if (ch == '"') quoted = false
            } else when (ch) {
                '"' -> quoted = true
                '{', '[' -> { depth++; require(depth <= MAX_JSON_DEPTH) { "JSON depth limit" } }
                '}', ']' -> depth--
            }
        }
    }

    fun decode(source: String): StaticSurface = prepare(decodeState(source))

    /** Validates identity, protocol pin, and bounds before rendering. */
    fun decodeState(source: String): A2uiSurfaceState {
        checkJsonBounds(source)
        val root = Json.parseToJsonElement(source) as? JsonObject ?: errorInput("Expected surface object")
        checkTree(root)
        val messages = A2uiStateMachine.readMessages(source)
        require(messages.isNotEmpty()) { "Invalid protocol or artifact identity" }
        require((root["messages"] as? JsonArray)?.size == messages.size) { "Invalid message" }
        messages.forEachIndexed { index, message ->
            val operation = checkMessage(message)
            require((index == 0) == (operation == "createSurface")) { "Expected exactly one initial createSurface" }
        }
        var state = A2uiSurfaceState()
        messages.forEach { message ->
            (message["updateDataModel"] as? JsonObject)?.let { update ->
                if (update["value"] !is JsonNull) checkWritePointer(state.dataModel, update.string("path") ?: "")
            }
            state = A2uiStateMachine.fold(listOf(message), state)
        }
        require(state.issues.isEmpty() && state.renderable && "root" in state.components) { "Invalid surface state" }
        checkTree(state.dataModel ?: JsonNull)
        return state
    }

    /** The checks every message gets, in a bundle or in a [WidgetSurfaceUpdate]; returns its operation. */
    private fun checkMessage(message: JsonObject): String {
        require(message.string("version") == "v1.0") { "Invalid message version" }
        val operations = message.keys - "version"
        require(operations.size == 1) { "Expected one message operation" }
        val operation = operations.single()
        require(operation in setOf("createSurface", "updateComponents", "updateDataModel")) { "Static preview requires a complete surface" }
        val payload = message[operation] as? JsonObject ?: errorInput("Invalid message payload")
        require(!payload.string("surfaceId").isNullOrBlank()) { "Missing surfaceId" }
        if (operation != "updateDataModel") {
            val list = payload["components"] as? JsonArray ?: errorInput("Missing components")
            val ids = mutableSetOf<String>()
            list.forEach {
                val component = it as? JsonObject ?: errorInput("Invalid component")
                val id = component.string("id") ?: errorInput("Missing component id")
                require(id.length in 1..160 && ids.add(id)) { "Invalid or duplicate component id" }
                require(!component.string("component").isNullOrBlank()) { "Missing component name" }
            }
        } else {
            require("value" in payload) { "Missing model value" }
            val pointer = payload.string("path") ?: ""
            require(pointer.isEmpty() || pointer.startsWith('/')) { "Invalid update pointer" }
            checkPointer(pointer)
        }
        return operation
    }

    /**
     * Folds the messages of an update onto [state], a surface that already passed [decodeState]:
     * each message gets a bundle message's checks, and the result must be a renderable surface.
     * Only the new messages are folded; earlier ones are not replayed.
     */
    internal fun applyUpdate(state: A2uiSurfaceState, messages: List<JsonObject>): A2uiSurfaceState {
        var next = state
        messages.forEach { message ->
            val operation = checkMessage(message)
            require(operation != "createSurface") { "An update cannot create a surface" }
            require((message[operation] as JsonObject).string("surfaceId") == state.surfaceId) { "Update targets another surface" }
            (message["updateDataModel"] as? JsonObject)?.let { update ->
                if (update["value"] !is JsonNull) checkWritePointer(next.dataModel, update.string("path") ?: "")
            }
            next = A2uiStateMachine.fold(listOf(message), next)
        }
        require(next.issues.isEmpty() && next.renderable && "root" in next.components) { "Invalid surface state" }
        checkTree(next.dataModel ?: JsonNull)
        return next
    }

    /**
     * Resolves the tree. Local calculations (`local-calculation-v1`) are evaluated against the
     * data model; with a [fieldCheck], a calculation reading a control that fails its local check
     * fails too. The controls are resolved before any calculation can read them, so a second pass
     * applies those failures, and only when there is one.
     */
    fun prepare(
        state: A2uiSurfaceState,
        preserveInteractions: Boolean = false,
        fieldCheck: CalculationFieldCheck? = null,
    ): StaticSurface {
        val first = prepare(state, preserveInteractions, emptyMap())
        if (fieldCheck == null || first.calculationInputs.isEmpty()) return first
        val invalid = buildMap {
            fun visit(node: StaticNode) {
                node.valuePath?.takeIf { it in first.calculationInputs }?.let { path ->
                    fieldCheck.invalidMessage(node, state.rendererHints)?.let { put(path, it) }
                }
                node.children.forEach(::visit)
            }
            visit(first.root)
        }
        return if (invalid.isEmpty()) first else prepare(state, preserveInteractions, invalid)
    }

    private fun prepare(state: A2uiSurfaceState, preserveInteractions: Boolean, invalidInputs: Map<String, String>): StaticSurface {
        // Match the compiler's 20,000 expansion allowance, but count actual instances:
        // its (component, item path) deduplication cannot bound the rendered tree.
        // Add one credit per encoded value so explicit reports can grow with their input.
        var nodeBudget = 20_000L
        var remainingValues = 32_768L
        var remainingChars = 262_144L
        fun countInput(value: JsonElement, depth: Int = 0) {
            require(depth <= MAX_JSON_DEPTH) { "JSON depth limit" }
            require(nodeBudget < Long.MAX_VALUE) { "Expansion budget overflow" }
            nodeBudget++
            require(remainingValues <= Long.MAX_VALUE - 4) { "Expansion budget overflow" }
            remainingValues += 4
            if (value is JsonPrimitive && value.isString) {
                val chars = value.content.length.toLong() * 4
                require(remainingChars <= Long.MAX_VALUE - chars) { "Expansion budget overflow" }
                remainingChars += chars
            }
            when (value) {
                is JsonObject -> value.values.forEach { countInput(it, depth + 1) }
                is JsonArray -> value.forEach { countInput(it, depth + 1) }
                else -> Unit
            }
        }
        state.components.values.forEach { countInput(it) }
        countInput(state.dataModel ?: JsonNull)
        // Four input credits preserve normal chart-data and long-text reuse. The fixed
        // allowances retain room for small templates; neither is a device memory limit.
        fun chargeValue(id: String, chars: Int = 0) {
            require(remainingValues > 0) { "Resolved values exceed input-sized budget at $id" }
            remainingValues--
            require(chars.toLong() <= remainingChars) { "Resolved text exceeds input-sized budget at $id" }
            remainingChars -= chars
        }
        fun chargeResolved(value: JsonElement, id: String) {
            chargeValue(id, if (value is JsonPrimitive && value.isString) value.content.length else 0)
            when (value) {
                is JsonObject -> value.values.forEach { chargeResolved(it, id) }
                is JsonArray -> value.forEach { chargeResolved(it, id) }
                else -> Unit
            }
        }
        var expandedNodes = 0L
        val issues = mutableListOf<PreviewDiagnostic>()
        fun issue(code: String, id: String, message: String) {
            if (issues.size < 20) issues += PreviewDiagnostic(code, id, message)
        }
        fun pointer(path: String, item: String?): String? =
            if (path.startsWith('/')) path else item?.let { "$it/$path" }
        // One input snapshot: the calculations of this pass share a call budget and a cache.
        val calculationInputs = mutableSetOf<String>()
        val calculations = CalculationSession.over(state.dataModel, invalidInputs)
        val mathGlyphs = mutableMapOf<String, JsonObject>()

        fun resolve(value: JsonElement, item: String?, id: String, inline: Boolean = false): JsonElement = when (value) {
            // A declared inline span keeps its `action` as written, for the link style; whether it can
            // run is decided by the binding `spanActions` makes below, never by resolving it as a value.
            is JsonObject -> if (inline && isLinkedSpan(value)) JsonObject(value.mapValues { (key, child) ->
                if (key == "action") child.also { chargeResolved(it, id) } else resolve(child, item, id)
            }) else when {
                value.keys == setOf("path") -> {
                    val path = value.string("path")?.let { pointer(it, item) }
                    val found = path?.let { A2uiPointer.read(state.dataModel, it) }
                    if (found == null) issue("missing_binding", id, "Binding has no value")
                    (found ?: JsonNull).also { chargeResolved(it, id) }
                }
                isCalculationCall(value) -> {
                    calculationInputs += calculationReadPaths(value, item)
                    calculations.resolve(value, item).also { chargeResolved(it, id) }
                }
                "call" in value -> {
                    // Other value/effect functions never execute in a read-only snapshot.
                    issue("unsupported_function", id, "Function values are not executed")
                    JsonNull.also { chargeValue(id) }
                }
                else -> {
                    chargeValue(id)
                    val glyphs = mathGlyphsPointer(value)
                    if (glyphs != null && glyphs !in mathGlyphs) {
                        (A2uiPointer.read(state.dataModel, glyphs) as? JsonObject)?.let { chargeResolved(it, id); mathGlyphs[glyphs] = it }
                    }
                    JsonObject(value.mapValues { (key, child) ->
                        if (glyphs != null && key == "glyphs") child.also { chargeResolved(it, id) } else resolve(child, item, id)
                    })
                }
            }
            is JsonArray -> {
                chargeValue(id)
                JsonArray(value.map { resolve(it, item, id) })
            }
            else -> value.also { chargeValue(id, if (it is JsonPrimitive && it.isString) it.content.length else 0) }
        }

        fun node(
            id: String,
            item: String?,
            ancestors: Set<String>,
            composed: Boolean = false,
            rowRoot: Boolean = false,
            path: String = "root",
        ): StaticNode {
            require(id !in ancestors) { "Component cycle at $id" }
            require(ancestors.size < MAX_DEPTH) { "Component tree deeper than $MAX_DEPTH at $id" }
            require(expandedNodes < nodeBudget) { "Component expansion exceeds input-sized budget at $id" }
            expandedNodes++
            val raw = state.components[id]
            if (raw == null) {
                issue("missing_component", id, "Component reference not found")
                val props = buildJsonObject { put("text", "Missing component: $id") }
                chargeResolved(props, id)
                return StaticNode(id, "missing", props, emptyList(), renderPath = "$path:$id")
            }
            var composedTemplate: String? = null
            val children = when (val child = raw["children"]) {
                null -> emptyList()
                is JsonArray -> child.mapIndexed { index, entry ->
                    val childId = (entry as? JsonPrimitive)?.takeIf { p -> p.isString }?.content
                        ?: errorInput("Invalid child reference")
                    node(childId, item, ancestors + id, composed, path = "$path/$index")
                }
                is JsonObject -> {
                    val template = child.string("componentId") ?: errorInput("Invalid child template")
                    val base = child.string("path")?.let { pointer(it, item) }
                    val list = base?.let { A2uiPointer.read(state.dataModel, it) } as? JsonArray
                    if (list == null) issue("missing_binding", id, "Repeat binding is not an array")
                    // Each repeat decides for itself: a list-row template is never a composed row,
                    // even when it repeats inside one.
                    val templateComponent = state.components[template]?.string("component")
                    val composedRow = templateComponent != null && templateComponent !in LIST_ROW_COMPONENTS
                    if (composedRow) composedTemplate = templateComponent
                    list.orEmpty().mapIndexed { index, _ ->
                        node(template, "$base/$index", ancestors + id, composedRow, rowRoot = composedRow, path = "$path/$index")
                    }
                }
                else -> errorInput("Invalid children")
            }
            val actionKeys = setOf(
                "action",
                "tapAction",
                "openAction",
                "ctaAction",
                "primaryAction",
                "secondaryAction",
                "shareAction",
                "choiceAction",
                "commentAction",
                "replayAction",
                "generateAction",
                "toggleAction",
                "playAction",
                "startAction",
                "retryAction",
                "itemAction",
                "submitAction",
            )
            chargeValue(id) // The resolved props object itself.
            val inlinePaths = inlineSpanPaths(raw)
            fun resolveProp(value: JsonElement, path: String): JsonElement = when {
                path in inlinePaths -> resolve(value, item, id, inline = true)
                inlinePaths.none { it.startsWith("$path/") } -> resolve(value, item, id)
                value is JsonObject -> { chargeValue(id); JsonObject(value.mapValues { (key, child) -> resolveProp(child, "$path/$key") }) }
                value is JsonArray -> { chargeValue(id); JsonArray(value.mapIndexed { index, child -> resolveProp(child, "$path/$index") }) }
                else -> resolve(value, item, id)
            }
            val isHost = raw.string("component")?.startsWith("host:") == true
            // A Host node's props resolve one by one, as Web resolves them: a prop named `path` or
            // `call` is a prop, not a binding or a function, and one whose binding has no value is
            // left out. Its `actions` are bound below, not resolved as a value.
            fun hostProps(value: JsonElement): JsonElement {
                val entries = value as? JsonObject ?: return resolve(value, item, id)
                chargeValue(id)
                return JsonObject(entries.filterValues { entry ->
                    val path = (entry as? JsonObject)?.takeIf { it.keys == setOf("path") }?.string("path")
                    path == null || pointer(path, item)?.let { A2uiPointer.read(state.dataModel, it) } != null
                }.mapValues { resolve(it.value, item, id) })
            }
            val props = JsonObject(raw.filterKeys { it != "children" && it !in actionKeys && !(isHost && it == "actions") }
                .mapValues { if (isHost && it.key == "props") hostProps(it.value) else resolveProp(it.value, it.key) }.toMutableMap().apply {
                    if (raw.string("component") == "LPListRow_ChapterTimeline") {
                        // Web reads this pointer from the current model for its playback indicator.
                        val at = raw.string("progressPath")?.let { A2uiPointer.read(state.dataModel, it) }
                        val position = (at as? JsonPrimitive)?.takeUnless(JsonPrimitive::isString)
                            ?.takeIf { it.doubleOrNull?.isFinite() == true }
                        chargeValue(id)
                        put("progressPosition", position ?: JsonNull)
                    }
                    raw.string("valuePath")?.let { rawPath ->
                        val path = pointer(rawPath, item)
                        if (path != null) {
                            val value = A2uiPointer.read(state.dataModel, path) ?: JsonNull
                            chargeResolved(value, id)
                            put("value", value)
                        }
                    }
                    raw.string("selectedPath")?.let { rawPath ->
                        val path = pointer(rawPath, item)
                        if (path != null) {
                            checkPointer(path)
                            val value = A2uiPointer.read(state.dataModel, path) ?: JsonNull
                            chargeResolved(value, id)
                            put("selectedValue", value)
                        }
                    }
                })
            val resolvedPath = raw.string("valuePath")?.let { pointer(it, item) }
            if (preserveInteractions && raw.containsKey("valuePath")) {
                require(resolvedPath != null) { "Input valuePath must be absolute outside repeated items" }
                require(isInputComponent(raw.string("component"))) { "valuePath is only allowed on input controls" }
                require(isWritableInputPath(resolvedPath)) { "Input valuePath must target writable /data content" }
            }
            resolvedPath?.let(::checkPointer)
            // A linked inline span is bound like a top-level action, keyed by its path inside the props
            // (`content/5`, `rows/0/1/content/0`); the component ID plus that path is its execution identity.
            val spanActions = inlinePaths.associateWith { path ->
                (path.split('/').fold<String, JsonElement?>(raw) { at, step ->
                    when (at) { is JsonObject -> at[step]; is JsonArray -> step.toIntOrNull()?.let(at::getOrNull); else -> null }
                } as? JsonObject)?.get("action")
            }
            // A Host component (`host:<org>.<name>`) binds only its `actions`, each under its own
            // name, as Web does: event actions whose event name equals their (non-empty) key. A
            // top-level action key or an inline span on a Host node binds nothing.
            val hostActions: Map<String, JsonElement?> =
                if (!isHost) emptyMap()
                else (raw["actions"] as? JsonObject).orEmpty().filter { (key, value) ->
                    key.isNotEmpty() && ((value as? JsonObject)?.get("event") as? JsonObject)?.string("name") == key
                }
            val declaredActions = if (isHost) hostActions.keys else actionKeys.filter { key ->
                val action = raw[key] as? JsonObject ?: return@filter false
                val event = action["event"] as? JsonObject
                val function = action["functionCall"] as? JsonObject
                val actionName = event?.string("name") ?: function?.string("call")
                !actionName.isNullOrBlank()
            }.toSet()
            val actions = if (!preserveInteractions) emptyMap() else (if (isHost) hostActions else actionKeys.associateWith { raw[it] } + spanActions).mapNotNull { (key, value) ->
                val action = value as? JsonObject ?: return@mapNotNull null
                val event = action["event"] as? JsonObject
                val function = action["functionCall"] as? JsonObject
                val kind = if (event != null) WidgetActionKind.Event else WidgetActionKind.FunctionCall
                val name = (event?.string("name") ?: function?.string("call"))?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
                val context = (if (event != null) event["context"] else function?.get("args")) as? JsonObject ?: JsonObject(emptyMap())
                // Resolve each entry rather than the map itself: a 1-key args object like
                // `toggleLocalFlag`'s `{"path":"/data/expanded"}` is an argument named `path`, not a data binding.
                val resolvedContext = JsonObject(context.mapValues { resolve(it.value, item, id) })
                key to WidgetActionBinding(
                    name = name,
                    kind = kind,
                    payload = JsonObject(resolvedContext - LITTLEPRESS_ACTION_METADATA),
                    metadata = resolvedContext[LITTLEPRESS_ACTION_METADATA] as? JsonObject ?: JsonObject(emptyMap()),
                    itemId = props.text("itemId"),
                )
            }.toMap()
            // Inside a composed row, an action without its own itemId is keyed by what it sends,
            // so its pending / failed state stays with the same item when the rows reorder.
            val identity = props.text("itemId")
                ?: (if (composed) actionIdentity(actions.values) else null)
                ?: item
            return StaticNode(
                id = if (identity == null) id else "$id@$identity",
                component = raw.string("component")!!,
                props = props,
                children = children,
                sourceId = id,
                valuePath = resolvedPath,
                actions = actions,
                declaredActions = declaredActions,
                composedRow = composed,
                composedTemplate = composedTemplate,
                composedRowRoot = rowRoot,
                renderPath = "$path:$id",
            )
        }
        val root = node(state.rootComponentId ?: errorInput("No root"), null, emptySet())
        return StaticSurface(root, issues, state.rendererHints, calculationInputs, mathGlyphs)
    }

    /**
     * The pointer a typeset formula's geometry (`paths` next to `glyphs: {"path": "/..."}`) names
     * its glyph dictionary with, or null for any other object. That `glyphs` is a reference the
     * renderer follows, not a value binding: every formula of an answer names the same dictionary.
     */
    private fun mathGlyphsPointer(value: JsonObject): String? {
        if ((value["paths"] as? JsonPrimitive)?.isString != true) return null
        val glyphs = value["glyphs"] as? JsonObject ?: return null
        return glyphs.string("path")?.takeIf { glyphs.keys == setOf("path") && it.startsWith('/') }
    }

    private val LIST_ROW_COMPONENTS = setOf("lp.list-row", "LPListRow_Default")
    private val RICH_TEXT_COMPONENTS = setOf("LPRichText_Default", "lp.rich-text")
    private val TABLE_COMPONENTS = setOf("LPTable_Default", "lp.table")

    /** An inline span with a link: a `text` string next to an `action` object. */
    private fun isLinkedSpan(value: JsonObject): Boolean =
        (value["text"] as? JsonPrimitive)?.isString == true && value["action"] is JsonObject

    /**
     * The paths of the linked spans in the inline positions the whole-answer components declare,
     * and only there: rich text `content/N`, table cells `header|rows/R/C/content/N`. An object with
     * `text` and `action` anywhere else is ordinary data.
     */
    private fun inlineSpanPaths(raw: JsonObject): Set<String> {
        fun spans(list: JsonElement?, prefix: String) = (list as? JsonArray).orEmpty().mapIndexedNotNull { index, span ->
            "$prefix/$index".takeIf { span is JsonObject && isLinkedSpan(span) }
        }
        return when (raw.string("component")) {
            in RICH_TEXT_COMPONENTS -> spans(raw["content"], "content").toSet()
            in TABLE_COMPONENTS -> listOf("header", "rows").flatMap { section ->
                (raw[section] as? JsonArray).orEmpty().flatMapIndexed { r, row ->
                    (row as? JsonArray).orEmpty().flatMapIndexed { c, cell -> spans((cell as? JsonObject)?.get("content"), "$section/$r/$c/content") }
                }
            }.toSet()
            else -> emptySet()
        }
    }

    /** Canonical JSON of each non-empty resolved payload (`_littlepress` is already split off); null when all are empty. */
    private fun actionIdentity(actions: Collection<WidgetActionBinding>): String? =
        actions.map { it.payload }.filter { it.isNotEmpty() }.takeIf { it.isNotEmpty() }
            ?.joinToString("|") { canonicalJson(it) }

    /** Keys sorted at every level, no whitespace; arrays keep their order. */
    internal fun canonicalJson(value: JsonElement): String = when (value) {
        is JsonObject -> value.keys.sorted().joinToString(",", "{", "}") { "${JsonPrimitive(it)}:${canonicalJson(value.getValue(it))}" }
        is JsonArray -> value.joinToString(",", "[", "]") { canonicalJson(it) }
        is JsonPrimitive -> value.toString()
    }

    fun updateData(state: A2uiSurfaceState, path: String, value: JsonElement): A2uiSurfaceState {
        require(isWritableInputPath(path)) { "Input valuePath must target writable /data content" }
        checkPointer(path)
        checkWritePointer(state.dataModel, path)
        checkTree(value)
        val updated = state.copy(dataModel = A2uiPointer.write(state.dataModel, path, value))
        checkTree(updated.dataModel ?: JsonNull)
        return updated
    }

    private fun isInputComponent(name: String?): Boolean = name in setOf(
        "lp.input-field", "LPInputField_Default",
        "lp.select", "LPSelect_Default",
        "lp.checkbox", "LPCheckbox_Default",
        "lp.choice-group", "LPChoiceGroup_Default",
        "lp.slider", "LPSlider_Default",
    )

    private fun isWritableInputPath(path: String): Boolean = path.startsWith("/data/")

    private fun checkPointer(path: String) {
        require(path.length <= 1024 && path.split('/').size <= MAX_DEPTH) { "Pointer limit" }
        require(!Regex("~(?![01])").containsMatchIn(path)) { "Invalid pointer escape" }
    }

    private fun checkWritePointer(model: JsonElement?, path: String) {
        var current = model
        A2uiPointer.parse(path).orEmpty().forEach { segment ->
            // Numeric object keys (years, IDs) are not array indices. Missing numeric
            // containers become arrays in A2uiPointer.write, which fills any gap with nulls,
            // so one short write past the end could allocate an array of any length. A write
            // may replace an item or add the next one, never leave a gap.
            val index = segment.toIntOrNull()
            if (current is JsonArray || (current !is JsonObject && index != null)) {
                require(index != null && index >= 0) { "Array write needs an item number at $path" }
                require(index <= ((current as? JsonArray)?.size ?: 0)) { "Array write would leave a gap at $path" }
                current = (current as? JsonArray)?.getOrNull(index)
            } else current = (current as? JsonObject)?.get(segment)
        }
    }

    private fun checkTree(value: JsonElement, depth: Int = 0) {
        require(depth <= MAX_JSON_DEPTH) { "JSON depth limit" }
        when (value) {
            is JsonObject -> value.forEach { (_, entry) ->
                checkTree(entry, depth + 1)
            }
            is JsonArray -> value.forEach { checkTree(it, depth + 1) }
            is JsonPrimitive -> Unit
        }
    }
    private fun errorInput(message: String): Nothing = throw IllegalArgumentException(message)
}

class WidgetSurfaceState internal constructor(
    internal val protocolState: A2uiSurfaceState,
    val surface: StaticSurface,
    /** Applied again to every edit and update, so their calculations follow the same field rules. */
    private val fieldCheck: CalculationFieldCheck? = null,
) {
    val surfaceId: String get() = requireNotNull(protocolState.surfaceId)

    /**
     * `/runtimeState/answerState` of a whole answer: `"streaming"` from its `createSurface` until the
     * compiler's last update, then `"done"`; null for a surface that is not a streamed answer.
     */
    val answerState: String? get() =
        (A2uiPointer.read(protocolState.dataModel, "/runtimeState/answerState") as? JsonPrimitive)?.takeIf { it.isString }?.content
    private val inputPaths: Set<String> = buildSet {
        fun collect(node: StaticNode) {
            node.valuePath?.let(::add)
            node.children.forEach(::collect)
        }
        collect(surface.root)
    }

    /**
     * Whether [next] is this surface with at most its Widget changed: the drawn tree outside the
     * `w.` components, the renderer hints (style, mode, frame) and the data model outside `/data`
     * are the same. A done answer is replaced
     * only that way. The drawn tree, not every component ever sent, since an update may leave a
     * component no longer drawn that a fresh snapshot does not carry.
     */
    fun differsOnlyInWidget(next: WidgetSurfaceState): Boolean {
        fun answer(node: StaticNode): StaticNode = node.copy(children = node.children.filterNot { it.sourceId.startsWith("w.") }.map(::answer))
        fun model(state: A2uiSurfaceState) = (state.dataModel as? JsonObject)?.let { JsonObject(it - "data") } ?: state.dataModel
        return next.surfaceId == surfaceId && answer(next.surface.root) == answer(surface.root) &&
            next.surface.rendererHints == surface.rendererHints && model(next.protocolState) == model(protocolState)
    }

    /** This surface after a Host's [update]; throws when the update fails validation. */
    fun apply(update: WidgetSurfaceUpdate): WidgetSurfaceState {
        require(update.surfaceId == surfaceId) { "Update targets another surface" }
        val next = StaticSurfaceDecoder.applyUpdate(protocolState, update.messages)
        return WidgetSurfaceState(next, StaticSurfaceDecoder.prepare(next, preserveInteractions = true, fieldCheck), fieldCheck)
    }

    fun update(valuePath: String, value: JsonElement): WidgetSurfaceState {
        require(valuePath in inputPaths) { "Input path is not registered by this surface" }
        val next = StaticSurfaceDecoder.updateData(protocolState, valuePath, value)
        return WidgetSurfaceState(next, StaticSurfaceDecoder.prepare(next, preserveInteractions = true, fieldCheck), fieldCheck)
    }

    /**
     * Flips a local boolean flag under `/data/` in the surface's data model (`toggleLocalFlag`),
     * matching Web's `buildLocalToggleMessage`: `true` becomes `false`, and any other value
     * (including missing) becomes `true`. Paths outside `/data/` are refused.
     */
    fun toggleLocalFlag(path: String): WidgetSurfaceState {
        val current = (A2uiPointer.read(protocolState.dataModel, path) as? JsonPrimitive)?.booleanOrNull == true
        val next = StaticSurfaceDecoder.updateData(protocolState, path, JsonPrimitive(!current))
        return WidgetSurfaceState(next, StaticSurfaceDecoder.prepare(next, preserveInteractions = true, fieldCheck), fieldCheck)
    }

    /**
     * Writes a local scalar value under `/data/` in the surface's data model (`setValue`).
     * Paths outside `/data/` are refused.
     */
    fun setLocalValue(path: String, value: JsonPrimitive): WidgetSurfaceState {
        val next = StaticSurfaceDecoder.updateData(protocolState, path, value)
        return WidgetSurfaceState(next, StaticSurfaceDecoder.prepare(next, preserveInteractions = true, fieldCheck), fieldCheck)
    }
}

object WidgetSurfaceDecoder {
    /** [fieldCheck] decides which control values local calculations may read; see [CalculationFieldCheck]. */
    fun decode(source: String, fieldCheck: CalculationFieldCheck? = null): WidgetSurfaceState {
        val state = StaticSurfaceDecoder.decodeState(source)
        return WidgetSurfaceState(state, StaticSurfaceDecoder.prepare(state, preserveInteractions = true, fieldCheck), fieldCheck)
    }
}

fun JsonObject.string(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
fun JsonObject.flag(key: String): Boolean = (this[key] as? JsonPrimitive)?.booleanOrNull == true
fun JsonObject.records(key: String): List<JsonObject> = (this[key] as? JsonArray)?.mapNotNull { it as? JsonObject }.orEmpty()
