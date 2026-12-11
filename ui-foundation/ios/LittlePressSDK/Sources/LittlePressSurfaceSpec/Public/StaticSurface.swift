import Foundation

/// One action a component declares, resolved against the current input state. The event
/// context is split the way the Web renderer splits it: `payload` is every key except
/// `_littlepress`, and `metadata` is the `_littlepress` object (empty when absent).
public struct WidgetActionBinding {
    public let name: String
    public let payload: [String: Any]
    public let metadata: [String: Any]
    public let itemId: String?
    public let kind: WidgetActionKind
    public init(name: String, payload: [String: Any], metadata: [String: Any] = [:], itemId: String? = nil, kind: WidgetActionKind = .event) {
        self.name = name; self.payload = payload; self.metadata = metadata; self.itemId = itemId; self.kind = kind
    }
}

/// A bounded, resolved view of canonical messages. This is not another wire format.
public struct StaticNode {
    public let id: String
    public let component: String
    public let props: [String: Any]
    public let children: [StaticNode]
    /// The component id before a repeated item made `id` unique.
    public let sourceId: String
    /// Where a declared input control reads and writes. A preview resolves it too, but has
    /// no surface id to write through, so the path is inert there.
    public let valuePath: String?
    /// Empty for a static preview: a preview must not offer actions it cannot run.
    public let actions: [String: WidgetActionBinding]
    /// Action keys validly declared on this node, kept even in static preview so components can draw read-only buttons.
    public let declaredActions: Set<String>
    /// Inside a composed row: an instance of a repeated template whose component is not
    /// `lp.list-row`, or a static descendant of one. Only such nodes take the composed-row
    /// layout and action rules; every other node renders as before.
    public let composedRow: Bool
    /// The row itself: the instance a composed row's template expanded to, not a node inside
    /// it. Only such a node honours a `tapAction` on an `lp.stack` or `lp.card`, which makes
    /// the whole row one control.
    public let composedRowRoot: Bool
    /// On a stack whose children repeat a template: the template's component name as written.
    public let rowTemplate: String?
    /// What keys this node's action state (pending, failed, blocked, retry). It is `id`, except
    /// for an action-bearing node in a composed row without its own `itemId`: there it is the
    /// component id plus the canonical JSON of the resolved action payload, so the state stays
    /// with the item when a data refresh reorders the rows.
    public let actionIdentity: String
    /// Stable position from root (e.g. `root/0/1:row-aegis`) so shared templates distinguish each rendered slot.
    public let renderPath: String
    public init(
        id: String,
        component: String,
        props: [String: Any],
        children: [StaticNode] = [],
        sourceId: String? = nil,
        valuePath: String? = nil,
        actions: [String: WidgetActionBinding] = [:],
        composedRow: Bool = false,
        composedRowRoot: Bool = false,
        rowTemplate: String? = nil,
        actionIdentity: String? = nil,
        declaredActions: Set<String> = [],
        renderPath: String? = nil
    ) {
        self.id = id; self.component = component; self.props = props; self.children = children
        self.sourceId = sourceId ?? id; self.valuePath = valuePath; self.actions = actions
        self.composedRow = composedRow; self.composedRowRoot = composedRowRoot
        self.rowTemplate = rowTemplate; self.actionIdentity = actionIdentity ?? id
        self.declaredActions = declaredActions
        self.renderPath = renderPath ?? id
    }
}
public struct PreviewDiagnostic: Codable, Equatable {
    public let code: String
    public let componentId: String
    public let message: String
    public init(code: String, componentId: String = "", message: String) {
        self.code = code; self.componentId = componentId; self.message = message
    }
}
public struct StaticSurface {
    public let root: StaticNode
    public let diagnostics: [PreviewDiagnostic]
    public let rendererHints: [String: Any]
    /// The absolute data paths the surface's local calculations read (see `calculationReadPaths`).
    public internal(set) var calculationInputs: Set<String> = []
    /// The glyph dictionaries typeset formulas name in `geometry.glyphs`, by data-model pointer
    /// (`/answer/glyphs`). Read once here; a formula's props keep the `{"path": ...}` as written,
    /// so an answer's one dictionary is not copied into, or charged against, every formula.
    public internal(set) var mathGlyphs: [String: [String: Any]] = [:]
}

/// Whether a local calculation may read an input control's current value: the message for the
/// node's current value, or nil when a calculation may read it. The renderer runs its own field
/// rules here; a control that fails them makes every calculation reading its path fail with
/// `invalid_input` and that message, rather than compute from a value the field itself refuses.
/// Web does the same with `calculationInputErrors`.
public typealias CalculationFieldCheck = (_ node: StaticNode, _ rendererHints: [String: Any]) -> String?
public struct StaticSurfaceError: Error, LocalizedError {
    public let message: String
    public var errorDescription: String? { message }
    public init(message: String) { self.message = message }
}

/// Sets no fixed report-page, component-definition, array-item or text-length limit.
/// JSON nesting past 48 levels, a component cycle,
/// a tree deeper than 32 levels, or an array write that would leave a gap is refused.
/// Actual node expansion is limited to the input's JSON value count plus 20,000 nodes,
/// with separate input-sized budgets for resolved JSON values and UTF-16 strings.
/// High reuse may exceed these allowances; explicit large input is not a memory guarantee.
public enum StaticSurfaceDecoder {
    public static let rendererVersion = "1.2.0"
    public static let catalogVersion = "1.0.0"

    private static func require(_ condition: Bool, _ message: String) throws {
        if !condition { throw StaticSurfaceError(message: message) }
    }

    public static func decode(_ data: Data) throws -> StaticSurface {
        try prepare(try decodeState(data))
    }

    /// The checks every message gets, in a bundle or in a `WidgetSurfaceUpdate`, then the message
    /// folded onto `state`. Only the first message of a bundle creates the surface.
    private static func fold(_ message: [String: Any], onto state: A2uiSurfaceState, first: Bool) throws -> A2uiSurfaceState {
        try require(message["version"] as? String == "v1.0", "Invalid message version")
        let operations = message.keys.filter { $0 != "version" }
        try require(operations.count == 1, "Expected one operation")
        let operation = operations[0]
        try require(["createSurface", "updateComponents", "updateDataModel"].contains(operation), "Static preview requires complete surface")
        try require(first == (operation == "createSurface"), "Expected exactly one initial createSurface")
        guard let payload = message[operation] as? [String: Any], let id = payload["surfaceId"] as? String, !id.isEmpty else {
            throw StaticSurfaceError(message: "Invalid message payload or surfaceId")
        }
        if operation != "updateDataModel" {
            guard let components = payload["components"] as? [[String: Any]] else { throw StaticSurfaceError(message: "Missing components") }
            var ids = Set<String>()
            for component in components {
                guard let id = component["id"] as? String, (1...160).contains(id.count), ids.insert(id).inserted,
                      let name = component["component"] as? String, !name.isEmpty else { throw StaticSurfaceError(message: "Invalid or duplicate component") }
            }
        } else {
            try require(payload.keys.contains("value"), "Missing model value")
            try require(payload["path"] == nil || payload["path"] is String, "Invalid update pointer type")
            let path = payload["path"] as? String ?? ""
            try checkPointer(path, absolute: true)
            if !(payload["value"] is NSNull) { try checkWritePointer(state.dataModel, path) }
        }
        let next = A2uiStateMachine.fold([message], previous: state)
        try require(next.issues.isEmpty, "Invalid surface state")
        try checkTree(next.dataModel ?? NSNull())
        return next
    }

    /// Folds the messages of an update onto `state`, a surface that already passed `decodeState`:
    /// each message gets a bundle message's checks, and the result must be a renderable surface.
    /// Only the new messages are folded; earlier ones are not replayed.
    static func applyUpdate(_ state: A2uiSurfaceState, messages: [[String: Any]]) throws -> A2uiSurfaceState {
        var next = state
        for message in messages {
            let operation = message.keys.first { $0 != "version" }
            try require((operation.flatMap { message[$0] as? [String: Any] })?["surfaceId"] as? String == state.surfaceId, "Update targets another surface")
            next = try fold(message, onto: next, first: false)
        }
        try require(next.isRenderable && next.components["root"] != nil, "Missing renderable root")
        return next
    }

    /// Run before JSON parsing, so a hostile nesting depth cannot overflow the parser.
    static func checkJSONBounds(_ data: Data) throws {
        var depth = 0, quoted = false, escaped = false
        for byte in data {
            if quoted {
                if escaped { escaped = false }
                else if byte == 92 { escaped = true }
                else if byte == 34 { quoted = false }
            } else if byte == 34 { quoted = true }
            else if byte == 123 || byte == 91 { depth += 1; try require(depth <= 48, "JSON depth limit") }
            else if byte == 125 || byte == 93 { depth -= 1 }
        }
    }

    /// Validates identity, protocol pin, and bounds before rendering.
    public static func decodeState(_ data: Data) throws -> A2uiSurfaceState {
        try checkJSONBounds(data)
        guard let object = try decodeSurfaceJSON(data) as? [String: Any] else {
            throw StaticSurfaceError(message: "Expected surface object")
        }
        try checkTree(object)
        let messages = try A2uiStateMachine.readMessages(bundleData: data)
        try require(!messages.isEmpty, "Invalid protocol or artifact identity")
        try require((object["messages"] as? [Any])?.count == messages.count, "Invalid message")
        var state = A2uiSurfaceState.empty
        for (index, message) in messages.enumerated() {
            state = try fold(message, onto: state, first: index == 0)
        }
        try require(state.isRenderable && state.components["root"] != nil, "Missing renderable root")
        return state
    }

    /// `preserveInteractions` is what separates a Widget from a preview: a preview resolves
    /// values and drops every action, so it can never offer a control it will not honour.
    ///
    /// Local calculations (`local-calculation-v1`) are evaluated against the data model; with a
    /// `fieldCheck`, a calculation reading a control that fails its local check fails too. The
    /// controls are resolved before any calculation can read them, so a second pass applies those
    /// failures, and only when there is one.
    public static func prepare(
        _ state: A2uiSurfaceState,
        preserveInteractions: Bool = false,
        fieldCheck: CalculationFieldCheck? = nil
    ) throws -> StaticSurface {
        let first = try prepare(state, preserveInteractions: preserveInteractions, invalidInputs: [:])
        guard let fieldCheck, !first.calculationInputs.isEmpty else { return first }
        var invalid: [String: String] = [:]
        func visit(_ node: StaticNode) {
            if let path = node.valuePath, first.calculationInputs.contains(path), let message = fieldCheck(node, state.rendererHints) {
                invalid[path] = message
            }
            node.children.forEach(visit)
        }
        visit(first.root)
        return invalid.isEmpty ? first : try prepare(state, preserveInteractions: preserveInteractions, invalidInputs: invalid)
    }

    private static func prepare(_ state: A2uiSurfaceState, preserveInteractions: Bool, invalidInputs: [String: String]) throws -> StaticSurface {
        // Match the compiler's 20,000 expansion allowance, but count actual instances:
        // its (component, item path) deduplication cannot bound the rendered tree.
        // Add one credit per encoded value so explicit reports can grow with their input.
        var nodeBudget = 20_000
        var remainingValues = 32_768
        var remainingChars = 262_144
        func countInput(_ value: Any, _ depth: Int = 0) throws {
            try require(depth <= 48, "JSON depth limit")
            try require(nodeBudget < Int.max, "Expansion budget overflow")
            nodeBudget += 1
            try require(remainingValues <= Int.max - 4, "Expansion budget overflow")
            remainingValues += 4
            if let string = value as? String {
                let chars = string.utf16.count
                try require(chars <= (Int.max - remainingChars) / 4, "Expansion budget overflow")
                remainingChars += chars * 4
            }
            if let object = value as? [String: Any] {
                for value in object.values { try countInput(value, depth + 1) }
            } else if let array = value as? [Any] {
                for value in array { try countInput(value, depth + 1) }
            }
        }
        for component in state.components.values { try countInput(component) }
        try countInput(state.dataModel ?? NSNull())
        // Four input credits preserve normal chart-data and long-text reuse. The fixed
        // allowances retain room for small templates; neither is a device memory limit.
        func chargeValue(_ id: String, chars: Int = 0) throws {
            try require(remainingValues > 0, "Resolved values exceed input-sized budget at \(id)")
            remainingValues -= 1
            try require(chars <= remainingChars, "Resolved text exceeds input-sized budget at \(id)")
            remainingChars -= chars
        }
        func chargeResolved(_ value: Any, _ id: String) throws {
            try chargeValue(id, chars: (value as? String)?.utf16.count ?? 0)
            if let object = value as? [String: Any] {
                for value in object.values { try chargeResolved(value, id) }
            } else if let array = value as? [Any] {
                for value in array { try chargeResolved(value, id) }
            }
        }
        var expandedNodes = 0
        var issues: [PreviewDiagnostic] = []
        func issue(_ code: String, _ id: String, _ message: String) {
            if issues.count < 20 { issues.append(.init(code: code, componentId: id, message: message)) }
        }
        func pointer(_ path: String, _ item: String?) throws -> String? {
            try checkPointer(path, absolute: false)
            return path.hasPrefix("/") || path.isEmpty ? path : item.map { "\($0)/\(path)" }
        }
        // One input snapshot: the calculations of this pass share a call budget and a cache.
        var calculationInputs: Set<String> = []
        let calculations = CalculationSession.over(state.dataModel, invalidInputs: invalidInputs)
        var mathGlyphs: [String: [String: Any]] = [:]
        func resolve(_ value: Any, _ item: String?, _ id: String, inline: Bool = false) throws -> Any {
            if let object = value as? [String: Any] {
                // A declared inline span keeps its `action` as written, for the link style; whether it can
                // run is decided by the binding made from `inlineSpanPaths` below, never by resolving it.
                if inline, isLinkedSpan(object) {
                    try chargeValue(id)
                    return try object.reduce(into: [String: Any]()) { result, entry in
                        if entry.key == "action" {
                            try chargeResolved(entry.value, id)
                            result[entry.key] = entry.value
                        } else { result[entry.key] = try resolve(entry.value, item, id) }
                    }
                }
                if object.count == 1, let path = object["path"] as? String {
                    let fullPath = try pointer(path, item)
                    let found = fullPath.flatMap { A2uiPointer.read(root: state.dataModel, pointer: $0) }
                    if found == nil { issue("missing_binding", id, "Binding has no value") }
                    let resolved = found ?? NSNull()
                    try chargeResolved(resolved, id)
                    return resolved
                }
                if isCalculationCall(object) {
                    calculationInputs.formUnion(calculationReadPaths(object, item: item))
                    let result = calculations.resolve(object, item: item)
                    try chargeResolved(result, id)
                    return result
                }
                if object["call"] != nil {
                    // Other value/effect functions never execute in a read-only snapshot.
                    issue("unsupported_function", id, "Function values are not executed")
                    try chargeValue(id)
                    return NSNull()
                }
                try chargeValue(id)
                let glyphs = mathGlyphsPointer(object)
                if let glyphs, mathGlyphs[glyphs] == nil, let dictionary = A2uiPointer.read(root: state.dataModel, pointer: glyphs) as? [String: Any] {
                    try chargeResolved(dictionary, id)
                    mathGlyphs[glyphs] = dictionary
                }
                return try object.reduce(into: [String: Any]()) { result, entry in
                    if glyphs != nil, entry.key == "glyphs" {
                        try chargeResolved(entry.value, id)
                        result[entry.key] = entry.value
                    } else { result[entry.key] = try resolve(entry.value, item, id) }
                }
            }
            if let array = value as? [Any] {
                try chargeValue(id)
                return try array.map { try resolve($0, item, id) }
            }
            try chargeValue(id, chars: (value as? String)?.utf16.count ?? 0)
            return value
        }
        /// `rowRoot`: this node is the instance a composed row's template expanded to.
        func node(_ id: String, _ item: String?, _ ancestors: Set<String>, _ composed: Bool, rowRoot: Bool = false, path: String = "root") throws -> StaticNode {
            try require(!ancestors.contains(id), "Component cycle at \(id)")
            try require(ancestors.count < 32, "Component tree deeper than 32 at \(id)")
            try require(expandedNodes < nodeBudget, "Component expansion exceeds input-sized budget at \(id)")
            expandedNodes += 1
            guard let raw = state.components[id] else {
                issue("missing_component", id, "Component reference not found")
                let props: [String: Any] = ["text": "Missing component: \(id)"]
                try chargeResolved(props, id)
                return StaticNode(id: id, component: "missing", props: props, children: [], composedRow: composed, composedRowRoot: rowRoot, renderPath: "\(path):\(id)")
            }
            var children: [StaticNode] = []
            var rowTemplate: String?
            let next = ancestors.union([id])
            if let list = raw["children"] as? [Any] {
                for (index, child) in list.enumerated() {
                    guard let childId = child as? String else { throw StaticSurfaceError(message: "Invalid child reference") }
                    children.append(try node(childId, item, next, composed, path: "\(path)/\(index)"))
                }
            } else if let repeatSpec = raw["children"] as? [String: Any] {
                guard let template = repeatSpec["componentId"] as? String, let repeatPath = repeatSpec["path"] as? String else { throw StaticSurfaceError(message: "Invalid child template") }
                rowTemplate = state.components[template]?["component"] as? String
                // Every template but `lp.list-row` is a row the author composed.
                let composedTemplate = !isListRow(rowTemplate)
                let base = try pointer(repeatPath, item)
                if let base, let list = A2uiPointer.read(root: state.dataModel, pointer: base) as? [Any] {
                    for index in list.indices {
                        children.append(try node(template, "\(base)/\(index)", next, composedTemplate, rowRoot: composedTemplate, path: "\(path)/\(index)"))
                    }
                } else { issue("missing_binding", id, "Repeat binding is not an array") }
            } else if raw["children"] != nil { throw StaticSurfaceError(message: "Invalid children") }
            let actionKeys: Set<String> = [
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
            ]
            let isHost = (raw["component"] as? String)?.hasPrefix("host:") == true
            // A Host node's `actions` are bound below, not resolved as a value.
            let excluded: Set<String> = actionKeys.union(isHost ? ["children", "actions"] : ["children"])
            try chargeValue(id) // The resolved props object itself.
            let inlinePaths = inlineSpanPaths(raw)
            func resolveProp(_ value: Any, _ path: String) throws -> Any {
                if inlinePaths.contains(path) { return try resolve(value, item, id, inline: true) }
                guard inlinePaths.contains(where: { $0.hasPrefix(path + "/") }) else { return try resolve(value, item, id) }
                if let object = value as? [String: Any] {
                    try chargeValue(id)
                    return try object.reduce(into: [String: Any]()) { $0[$1.key] = try resolveProp($1.value, "\(path)/\($1.key)") }
                }
                if let array = value as? [Any] {
                    try chargeValue(id)
                    return try array.enumerated().map { try resolveProp($0.element, "\(path)/\($0.offset)") }
                }
                return try resolve(value, item, id)
            }
            // A Host node's props resolve one by one, as Web resolves them: a prop named `path` or
            // `call` is a prop, not a binding or a function, and one whose binding has no value is
            // left out.
            func hostProps(_ value: Any) throws -> Any {
                guard let entries = value as? [String: Any] else { return try resolve(value, item, id) }
                try chargeValue(id)
                var resolved: [String: Any] = [:]
                for (key, entry) in entries {
                    if let binding = entry as? [String: Any], binding.count == 1, let path = binding["path"] as? String,
                       try pointer(path, item).flatMap({ A2uiPointer.read(root: state.dataModel, pointer: $0) }) == nil {
                        continue
                    }
                    resolved[key] = try resolve(entry, item, id)
                }
                return resolved
            }
            var props = try raw.filter { !excluded.contains($0.key) }.reduce(into: [String: Any]()) {
                $0[$1.key] = isHost && $1.key == "props" ? try hostProps($1.value) : try resolveProp($1.value, $1.key)
            }
            if raw["component"] as? String == "LPListRow_ChapterTimeline" {
                // Web reads this pointer from the current model for its playback indicator.
                let at = (raw["progressPath"] as? String).flatMap { A2uiPointer.read(root: state.dataModel, pointer: $0) }
                let position = (at as? NSNumber).flatMap { value in
                    CFGetTypeID(value) != CFBooleanGetTypeID() && value.doubleValue.isFinite ? value : nil
                }
                try chargeValue(id)
                props["progressPosition"] = position as Any? ?? NSNull()
            }
            var resolvedPath: String?
            if let path = raw["valuePath"] as? String {
                resolvedPath = try pointer(path, item)
                if let resolvedPath {
                    let value = A2uiPointer.read(root: state.dataModel, pointer: resolvedPath) ?? NSNull()
                    try chargeResolved(value, id)
                    props["value"] = value
                }
            }
            if let selectedPath = raw["selectedPath"] as? String {
                if let fullPath = try pointer(selectedPath, item) {
                    let value = A2uiPointer.read(root: state.dataModel, pointer: fullPath) ?? NSNull()
                    try chargeResolved(value, id)
                    props["selectedValue"] = value
                }
            }
            if preserveInteractions, raw["valuePath"] != nil {
                try require(resolvedPath != nil, "Input valuePath must be absolute outside repeated items")
                try require(isInputComponent(raw["component"] as? String), "valuePath is only allowed on input controls")
                try require(isWritableInputPath(resolvedPath!), "Input valuePath must target writable /data content")
            }
            if let resolvedPath { try checkPointer(resolvedPath, absolute: false) }
            // A Host component (`host:<org>.<name>`) binds each declared action under its own name,
            // as Web does: only event actions whose event name equals their key.
            let hostActions: [(String, Any?)] = isHost
                ? ((raw["actions"] as? [String: Any]) ?? [:]).filter { key, value in
                    !key.isEmpty && ((value as? [String: Any])?["event"] as? [String: Any])?["name"] as? String == key
                }.sorted { $0.key < $1.key }.map { ($0.key, $0.value) }
                : []
            let declaredActions: Set<String> = isHost ? Set(hostActions.map(\.0)) : Set(actionKeys.filter { key in
                guard let action = raw[key] as? [String: Any] else { return false }
                let event = action["event"] as? [String: Any]
                let function = action["functionCall"] as? [String: Any]
                guard let name = (event?["name"] ?? function?["call"]) as? String else { return false }
                return !name.isEmpty
            })
            var actions: [String: WidgetActionBinding] = [:]
            if preserveInteractions {
                // A linked inline span is bound like a top-level action, keyed by its path inside the props
                // (`content/5`, `rows/0/1/content/0`); the component ID plus that path is its execution identity.
                // A Host component binds only its `actions`: a top-level action key or an inline span
                // on a Host node binds nothing.
                var declared: [(String, Any?)] = isHost ? hostActions : actionKeys.sorted().map { ($0, raw[$0]) }
                for path in isHost ? [] : inlinePaths.sorted() {
                    let span = path.split(separator: "/").reduce(Optional<Any>.some(raw)) { at, step in
                        if let object = at as? [String: Any] { return object[String(step)] }
                        if let array = at as? [Any], let index = Int(step), array.indices.contains(index) { return array[index] }
                        return nil
                    } as? [String: Any]
                    declared.append((path, span?["action"]))
                }
                for (key, value) in declared {
                    guard let action = value as? [String: Any] else { continue }
                    let event = action["event"] as? [String: Any]
                    let function = action["functionCall"] as? [String: Any]
                    guard let name = (event?["name"] ?? function?["call"]) as? String, !name.isEmpty else { continue }
                    let kind: WidgetActionKind = event == nil ? .functionCall : .event
                    let context = (event?["context"] ?? function?["args"]) as? [String: Any] ?? [:]
                    // Resolve each arg entry individually so a 1-key `{"path": "/data/..."}` arg map
                    // (e.g. `toggleLocalFlag`) is not mistaken for a data-binding object.
                    var payload: [String: Any] = [:]
                    for (argKey, argValue) in context {
                        payload[argKey] = try resolve(argValue, item, id)
                    }
                    let metadata = payload.removeValue(forKey: "_littlepress") as? [String: Any] ?? [:]
                    actions[key] = WidgetActionBinding(
                        name: name,
                        payload: payload,
                        metadata: metadata,
                        itemId: props["itemId"] as? String,
                        kind: kind
                    )
                }
            }
            // The binding path is unique even when an itemId repeats in input data.
            let identity = (props["itemId"] as? String) ?? item
            let nodeId = identity.map { "\(id)@\($0)" } ?? id
            // In a composed row the item pointer names a position, not an item: key the action
            // state by what the action sends instead, which carries the item's own id.
            let actionIdentity = composed && props["itemId"] as? String == nil
                ? actionPayloadKey(actions).map { "\(id)@\($0)" } ?? nodeId
                : nodeId
            return StaticNode(
                id: nodeId,
                component: raw["component"] as! String,
                props: props,
                children: children,
                sourceId: id,
                valuePath: resolvedPath,
                actions: actions,
                composedRow: composed,
                composedRowRoot: rowRoot,
                rowTemplate: rowTemplate,
                actionIdentity: actionIdentity,
                declaredActions: declaredActions,
                renderPath: "\(path):\(id)"
            )
        }
        let root = try node("root", nil, [], false)
        return StaticSurface(root: root, diagnostics: issues, rendererHints: state.rendererHints, calculationInputs: calculationInputs, mathGlyphs: mathGlyphs)
    }

    /// The pointer a typeset formula's geometry (`paths` next to `glyphs: {"path": "/..."}`) names
    /// its glyph dictionary with, or nil for any other object. That `glyphs` is a reference the
    /// renderer follows, not a value binding: every formula of an answer names the same dictionary.
    private static func mathGlyphsPointer(_ object: [String: Any]) -> String? {
        guard object["paths"] is String, let glyphs = object["glyphs"] as? [String: Any], glyphs.count == 1,
              let path = glyphs["path"] as? String, path.hasPrefix("/") else { return nil }
        return path
    }

    private static func checkTree(_ value: Any, depth: Int = 0) throws {
        try require(depth <= 48, "JSON depth limit")
        if let object = value as? [String: Any] { for value in object.values { try checkTree(value, depth: depth + 1) } }
        else if let array = value as? [Any] { for value in array { try checkTree(value, depth: depth + 1) } }
    }
    private static func checkPointer(_ path: String, absolute: Bool) throws {
        try require(path.count <= 1024 && path.split(separator: "/", omittingEmptySubsequences: false).count <= 32, "Pointer limit")
        try require(!absolute || path.isEmpty || path.hasPrefix("/"), "Invalid update pointer")
        try require(path.range(of: "~(?![01])", options: .regularExpression) == nil, "Invalid pointer escape")
    }
    /// Applies one local edit to the input state. This never reaches a model or a server.
    public static func updateData(_ state: A2uiSurfaceState, path: String, value: Any) throws -> A2uiSurfaceState {
        try require(isWritableInputPath(path), "Input valuePath must target writable /data content")
        try checkPointer(path, absolute: true)
        try checkWritePointer(state.dataModel, path)
        try checkTree(value)
        var updated = state
        updated.dataModel = A2uiPointer.write(root: state.dataModel, pointer: path, value: value)
        try checkTree(updated.dataModel ?? NSNull())
        return updated
    }

    private static func isInputComponent(_ name: String?) -> Bool {
        guard let name else { return false }
        return [
            "lp.input-field", "LPInputField_Default",
            "lp.select", "LPSelect_Default",
            "lp.checkbox", "LPCheckbox_Default",
            "lp.choice-group", "LPChoiceGroup_Default",
            "lp.slider", "LPSlider_Default",
        ].contains(name)
    }

    private static func isWritableInputPath(_ path: String) -> Bool { path.hasPrefix("/data/") }

    private static func isListRow(_ name: String?) -> Bool { name == "lp.list-row" || name == "LPListRow_Default" }

    /// An inline span with a link: a `text` string next to an `action` object.
    private static func isLinkedSpan(_ value: [String: Any]) -> Bool { value["text"] is String && value["action"] is [String: Any] }

    /// The paths of the linked spans in the inline positions the whole-answer components declare,
    /// and only there: rich text `content/N`, table cells `header|rows/R/C/content/N`. An object with
    /// `text` and `action` anywhere else is ordinary data.
    private static func inlineSpanPaths(_ raw: [String: Any]) -> Set<String> {
        func spans(_ list: Any?, _ prefix: String) -> [String] {
            ((list as? [Any]) ?? []).enumerated().compactMap { index, span in
                (span as? [String: Any]).map(isLinkedSpan) == true ? "\(prefix)/\(index)" : nil
            }
        }
        switch raw["component"] as? String {
        case "LPRichText_Default", "lp.rich-text":
            return Set(spans(raw["content"], "content"))
        case "LPTable_Default", "lp.table":
            var paths: Set<String> = []
            for section in ["header", "rows"] {
                for (r, row) in ((raw[section] as? [Any]) ?? []).enumerated() {
                    for (c, cell) in ((row as? [Any]) ?? []).enumerated() {
                        paths.formUnion(spans((cell as? [String: Any])?["content"], "\(section)/\(r)/\(c)/content"))
                    }
                }
            }
            return paths
        default:
            return []
        }
    }

    /// The canonical JSON (keys sorted, `_littlepress` already split off) of the first resolved
    /// action payload, in action-key order, that is not empty; nil when every payload is empty.
    static func actionPayloadKey(_ actions: [String: WidgetActionBinding]) -> String? {
        for key in actions.keys.sorted() {
            guard let payload = actions[key]?.payload, !payload.isEmpty, JSONSerialization.isValidJSONObject(payload),
                  let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys, .withoutEscapingSlashes])
            else { continue }
            return String(data: data, encoding: .utf8)
        }
        return nil
    }

    private static func checkWritePointer(_ model: Any?, _ path: String) throws {
        var current = model
        for segment in A2uiPointer.parse(path) ?? [] {
            // A2uiPointer.write fills any gap with nulls, so one short write past the end could
            // allocate an array of any length. A write may replace an item or add the next one.
            let index = Int(segment)
            if current is [Any] || (!(current is [String: Any]) && index != nil) {
                try require(index != nil && index! >= 0, "Array write needs an item number at \(path)")
                try require(index! <= ((current as? [Any])?.count ?? 0), "Array write would leave a gap at \(path)")
                current = (current as? [Any]).flatMap { $0.indices.contains(index!) ? $0[index!] : nil }
            } else { current = (current as? [String: Any])?[segment] }
        }
    }
}
