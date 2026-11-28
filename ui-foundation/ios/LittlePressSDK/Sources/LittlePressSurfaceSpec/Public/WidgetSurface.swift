import Foundation

/// A validated UI action request. The Host authorizes and executes the operation; the SDK
/// never does.
///
/// `payload` holds only the fields the Host bound for this action, as typed JSON values
/// resolved from the current input state, so it can go to the Host's HostBridge unchanged and
/// pass the Host's own closed payload schema. `metadata` is the LittlePress action policy the
/// compiler wrote (handler, risk, loadingBehavior, invokesModel), kept out of `payload`.
/// `itemId` names the list row the action came from, if any.
public struct WidgetAction {
    public let surfaceId: String
    public let componentId: String
    public let name: String
    public let payload: [String: Any]
    public let metadata: [String: Any]
    public let itemId: String?
    public let kind: WidgetActionKind
    public init(
        surfaceId: String,
        componentId: String,
        name: String,
        payload: [String: Any],
        metadata: [String: Any] = [:],
        itemId: String? = nil,
        kind: WidgetActionKind = .event
    ) {
        self.surfaceId = surfaceId
        self.componentId = componentId
        self.name = name
        self.payload = payload
        self.metadata = metadata
        self.itemId = itemId
        self.kind = kind
    }
}

public enum WidgetActionKind: String, Sendable { case event, functionCall }

/// Local operation identity and original input snapshot, not a durable business receipt.
public struct WidgetActionInvocation {
    public let id: String
    public let action: WidgetAction
    public init(id: String, action: WidgetAction) { self.id = id; self.action = action }
}

/// Routing is synchronous and side-effect free. Host methods return business results directly.
@MainActor public protocol WidgetActionHandler {
    func canHandle(_ action: WidgetAction) throws -> Bool
    func execute(_ invocation: WidgetActionInvocation) async throws -> ActionOutcome
    func canQuery(_ invocation: WidgetActionInvocation) throws -> Bool
    func query(_ invocation: WidgetActionInvocation) async throws -> ActionOutcome
}

public extension WidgetActionHandler {
    func canQuery(_ invocation: WidgetActionInvocation) throws -> Bool { false }
    func query(_ invocation: WidgetActionInvocation) async throws -> ActionOutcome { .unknown }
}

/// One local input edit, after `valuePath` is matched to a declared input control.
public struct WidgetInputChange {
    public let surfaceId: String
    public let componentId: String
    public let valuePath: String
    public let value: Any
    public init(surfaceId: String, componentId: String, valuePath: String, value: Any) {
        self.surfaceId = surfaceId
        self.componentId = componentId
        self.valuePath = valuePath
        self.value = value
    }
}

/// An interactive Widget: the validated protocol state plus the resolved tree rendered from it.
///
/// Draft input lives here rather than in the renderer so that the same edit produces the same
/// tree on every platform, and so a Host can hold the state across a view's lifetime.
public struct WidgetSurfaceState {
    public let protocolState: A2uiSurfaceState
    public let surface: StaticSurface
    private let inputPaths: Set<String>
    /// Applied again to every edit and update, so their calculations follow the same field rules.
    private let fieldCheck: CalculationFieldCheck?

    init(protocolState: A2uiSurfaceState, surface: StaticSurface, fieldCheck: CalculationFieldCheck? = nil) {
        self.protocolState = protocolState
        self.surface = surface
        self.fieldCheck = fieldCheck
        var paths: Set<String> = []
        func collect(_ node: StaticNode) {
            if let path = node.valuePath { paths.insert(path) }
            node.children.forEach(collect)
        }
        collect(surface.root)
        self.inputPaths = paths
    }

    public var surfaceId: String { protocolState.surfaceId ?? "" }

    /// `/runtimeState/answerState` of a whole answer: `"streaming"` from its `createSurface` until the
    /// compiler's last update, then `"done"`; nil for a surface that is not a streamed answer.
    public var answerState: String? {
        A2uiPointer.read(root: protocolState.dataModel, pointer: "/runtimeState/answerState") as? String
    }

    /// This surface after a Host's `update`; throws when the update fails validation.
    public func apply(_ update: WidgetSurfaceUpdate) throws -> WidgetSurfaceState {
        guard update.surfaceId == surfaceId else { throw StaticSurfaceError(message: "Update targets another surface") }
        let next = try StaticSurfaceDecoder.applyUpdate(protocolState, messages: update.messages)
        return WidgetSurfaceState(protocolState: next, surface: try StaticSurfaceDecoder.prepare(next, preserveInteractions: true, fieldCheck: fieldCheck),
                                  fieldCheck: fieldCheck)
    }

    /// Whether `next` is this surface with at most its Widget changed: the drawn tree outside the
    /// `w.` components, the renderer hints (style, mode, frame) and the data model outside `/data`
    /// are the same. A done answer is replaced
    /// only that way. The drawn tree, not every component ever sent, since an update may leave a
    /// component no longer drawn that a fresh snapshot does not carry.
    public func differsOnlyInWidget(_ next: WidgetSurfaceState) -> Bool {
        func answer(_ node: StaticNode) -> NSDictionary {
            [
                "component": node.component, "source": node.sourceId, "props": node.props as NSDictionary,
                "children": node.children.filter { !$0.sourceId.hasPrefix("w.") }.map(answer),
            ] as NSDictionary
        }
        func model(_ state: A2uiSurfaceState) -> NSObject {
            guard var object = state.dataModel as? [String: Any] else { return (state.dataModel as? NSObject) ?? NSNull() }
            object["data"] = nil
            return object as NSDictionary
        }
        return next.surfaceId == surfaceId && answer(next.surface.root).isEqual(answer(surface.root))
            && (next.surface.rendererHints as NSDictionary).isEqual(surface.rendererHints as NSDictionary)
            && model(next.protocolState).isEqual(model(protocolState))
    }

    /// Rejects any path this surface did not declare as an input control, so a Host cannot
    /// use the edit channel to rewrite arbitrary parts of the data model.
    public func update(valuePath: String, value: Any) throws -> WidgetSurfaceState {
        guard inputPaths.contains(valuePath) else {
            throw StaticSurfaceError(message: "Input path is not registered by this surface")
        }
        let next = try StaticSurfaceDecoder.updateData(protocolState, path: valuePath, value: value)
        return WidgetSurfaceState(
            protocolState: next,
            surface: try StaticSurfaceDecoder.prepare(next, preserveInteractions: true, fieldCheck: fieldCheck),
            fieldCheck: fieldCheck
        )
    }

    /// Toggles a boolean flag under writable `/data/...` for a renderer-local `toggleLocalFlag` action.
    public func toggleLocalFlag(path: String) throws -> WidgetSurfaceState {
        guard path.hasPrefix("/data/") else {
            throw StaticSurfaceError(message: "Local flag path must target writable /data content")
        }
        let current = (A2uiPointer.read(root: protocolState.dataModel, pointer: path) as? NSNumber)
            .flatMap { CFGetTypeID($0) == CFBooleanGetTypeID() ? $0.boolValue : nil } ?? false
        let next = try StaticSurfaceDecoder.updateData(protocolState, path: path, value: !current)
        return WidgetSurfaceState(
            protocolState: next,
            surface: try StaticSurfaceDecoder.prepare(next, preserveInteractions: true, fieldCheck: fieldCheck),
            fieldCheck: fieldCheck
        )
    }

    /// Writes a scalar value under writable `/data/...` for a renderer-local `setValue` action.
    public func setLocalValue(path: String, value: Any) throws -> WidgetSurfaceState {
        guard path.hasPrefix("/data/") else {
            throw StaticSurfaceError(message: "Local value path must target writable /data content")
        }
        guard value is String || value is Bool || value is NSNumber || value is NSNull else {
            throw StaticSurfaceError(message: "Local value must be a JSON scalar")
        }
        let next = try StaticSurfaceDecoder.updateData(protocolState, path: path, value: value)
        return WidgetSurfaceState(
            protocolState: next,
            surface: try StaticSurfaceDecoder.prepare(next, preserveInteractions: true, fieldCheck: fieldCheck),
            fieldCheck: fieldCheck
        )
    }
}

public enum WidgetSurfaceDecoder {
    /// `fieldCheck` decides which control values local calculations may read; see `CalculationFieldCheck`.
    public static func decode(_ data: Data, fieldCheck: CalculationFieldCheck? = nil) throws -> WidgetSurfaceState {
        let state = try StaticSurfaceDecoder.decodeState(data)
        return WidgetSurfaceState(
            protocolState: state,
            surface: try StaticSurfaceDecoder.prepare(state, preserveInteractions: true, fieldCheck: fieldCheck),
            fieldCheck: fieldCheck
        )
    }
}

/// A `SurfaceUpdate` from the Host: the A2UI messages that take the surface `surfaceId` from
/// `baseRevision` to `revision`. Only `updateComponents` and `updateDataModel` can appear, each for
/// the same surface; a surface is only ever created by a snapshot.
public struct WidgetSurfaceUpdate {
    public let surfaceId: String
    public let baseRevision: Int64
    public let revision: Int64
    let messages: [[String: Any]]

    public static func decode(_ data: Data) throws -> WidgetSurfaceUpdate {
        try StaticSurfaceDecoder.checkJSONBounds(data)
        guard let root = try decodeSurfaceJSON(data) as? [String: Any] else {
            throw StaticSurfaceError(message: "Expected update object")
        }
        guard root["contract_version"] as? String == "1.0" else { throw StaticSurfaceError(message: "Unsupported update contract") }
        guard let surfaceId = root["surface_id"] as? String, !surfaceId.isEmpty else { throw StaticSurfaceError(message: "Missing surface_id") }
        let base = try snapshotRevision(root["base_revision"], "base_revision")
        let revision = try snapshotRevision(root["revision"], "revision")
        guard revision > base else { throw StaticSurfaceError(message: "revision must be greater than base_revision") }
        guard let messages = root["messages"] as? [[String: Any]], !messages.isEmpty,
              (root["messages"] as? [Any])?.count == messages.count else { throw StaticSurfaceError(message: "Missing messages") }
        return WidgetSurfaceUpdate(surfaceId: surfaceId, baseRevision: base, revision: revision, messages: messages)
    }

    /// Whether every message changes only the Widget that follows a done answer: its components
    /// (ids under `w.`) or its data under `/data`. A done answer takes no other change.
    public var onlyWidget: Bool {
        messages.allSatisfy { message in
            if let components = (message["updateComponents"] as? [String: Any])?["components"] as? [[String: Any]] {
                return components.allSatisfy { ($0["id"] as? String)?.hasPrefix("w.") == true }
            }
            if let path = (message["updateDataModel"] as? [String: Any])?["path"] as? String {
                return path == "/data" || path.hasPrefix("/data/")
            }
            return false
        }
    }
}

/// What a snapshot or an update did to the surface a stream shows.
public enum SurfaceStreamResult: Equatable {
    /// Validated and committed; the surface draws `revision` on the next frame.
    case applied(revision: Int64)
    /// Not newer than the `revision` shown (a late or repeated one); nothing changed.
    case ignored(revision: Int64)
    /// Nothing changed; the Host should send a whole snapshot.
    case needsSnapshot(reason: SnapshotReason)
}

public enum SnapshotReason: String, Equatable {
    /// No snapshot has been shown yet.
    case noSnapshot = "no_snapshot"
    /// The update is for another surface than the one shown.
    case surfaceMismatch = "surface_mismatch"
    /// The update starts from another revision than the one shown: one went missing.
    case baseMismatch = "base_mismatch"
    /// What arrived failed validation, or changes more than the Widget of an answer already done.
    case invalidUpdate = "invalid_update"
}

/// The largest revision: 2^53 − 1, the largest whole number every Host and renderer reads exactly.
public let maxSurfaceRevision: Int64 = 9_007_199_254_740_991

private func snapshotRevision(_ value: Any?, _ key: String) throws -> Int64 {
    // JSONSerialization reads `true` as an NSNumber too; a revision is a whole number, never a flag.
    // Read it as the integer it is: through a Double, 2^53 + 1 would become 2^53.
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
          let revision = Int64(exactly: number), (0...maxSurfaceRevision).contains(revision) else {
        throw StaticSurfaceError(message: "Invalid \(key)")
    }
    return revision
}

/// The `revision` of a snapshot (a `SurfaceArtifact`), or nil when the bundle carries none.
public func widgetSnapshotRevision(_ data: Data) throws -> Int64? {
    guard let root = try decodeSurfaceJSON(data) as? [String: Any], root["revision"] != nil else { return nil }
    return try snapshotRevision(root["revision"], "revision")
}
