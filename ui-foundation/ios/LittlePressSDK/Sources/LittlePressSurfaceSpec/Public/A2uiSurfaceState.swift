import Foundation

/// The A2UI v1.0 state machine: a pure fold over `createSurface` /
/// `updateComponents` / `updateDataModel` / `deleteSurface`.
///
/// Conformance target: `ui-foundation/surface/typescript/packages/renderer-web/src/core/state.ts` - the web
/// reference renderer, the Compose decoder (`A2uiStateMachine.kt`) and this
/// fold must agree; the public fixture under `ui-foundation/surface/contracts/fixtures`
/// are the shared cross-renderer contract.
public enum A2uiIssueKind: String, Sendable {
    case unknownMessage = "unknown_message"
    case surfaceMismatch = "surface_mismatch"
    case noSurface = "no_surface"
    case invalidPointer = "invalid_pointer"
    case deletedSurface = "deleted_surface"
    case duplicateSurface = "duplicate_surface"
    case functionNotAllowed = "function_not_allowed"
}

public struct A2uiIssue: Sendable {
    public let kind: A2uiIssueKind
    public let messageIndex: Int
    public let detail: String
}

/// Components stay untyped: a flat `[String: Any]` with `id`, `component`
/// and free-form props, exactly as the catalog delivers them.
public struct A2uiSurfaceState {
    public var surfaceId: String?
    public var catalogId: String?
    public var rendererHints: [String: Any]
    public var components: [String: [String: Any]]
    public var componentIds: [String]
    public var rootComponentId: String?
    public var dataModel: Any?
    public var deleted: Bool
    public var appliedMessageCount: Int
    public var agentFunctionResponses: [[String: Any]]
    public var issues: [A2uiIssue]

    public var isRenderable: Bool { !deleted && rootComponentId != nil }

    public static var empty: A2uiSurfaceState {
        A2uiSurfaceState(
            surfaceId: nil,
            catalogId: nil,
            rendererHints: [:],
            components: [:],
            componentIds: [],
            rootComponentId: nil,
            dataModel: nil,
            deleted: false,
            appliedMessageCount: 0,
            agentFunctionResponses: [],
            issues: []
        )
    }
}

public enum A2uiStateMachine {

    // MARK: - Bundle access

    /// Decodes a correlated SurfaceArtifact.
    public static func readMessages(bundleData: Data) throws -> [[String: Any]] {
        let section = try decodeSurfaceJSON(bundleData) as? [String: Any] ?? [:]
        guard let protocolPin = section["protocol"] as? [String: Any],
              protocolPin["version"] as? String == "v1.0",
              protocolPin["schema"] as? String == "agent_to_renderer",
              protocolPin["schema_commit"] as? String == "05437cb7283a5f6e09eec4c4cd627d3f88072e48",
              protocolPin["media_type"] as? String == "application/a2ui+json",
              let messages = section["messages"] as? [[String: Any]],
              let surfaceId = section["surface_id"] as? String,
              let catalog = section["catalog"] as? [String: Any],
              let catalogId = catalog["id"] as? String,
              let create = messages.first?["createSurface"] as? [String: Any],
              create["surfaceId"] as? String == surfaceId,
              create["catalogId"] as? String == catalogId else {
            return []
        }
        return messages
    }

    // MARK: - Fold

    private static let envelopeMembers = [
        "createSurface",
        "updateComponents",
        "updateDataModel",
        "deleteSurface",
        "callRendererFunction",
        "agentFunctionResponse",
    ]

    public static func fold(_ messages: [[String: Any]], previous: A2uiSurfaceState? = nil) -> A2uiSurfaceState {
        var state = previous ?? .empty
        var issues: [A2uiIssue] = []
        var applied = state.appliedMessageCount

        for (index, message) in messages.enumerated() {
            guard let kind = envelopeMembers.first(where: { message[$0] is [String: Any] }),
                  let payload = message[kind] as? [String: Any] else {
                issues.append(A2uiIssue(
                    kind: .unknownMessage,
                    messageIndex: index,
                    detail: "Message carries no recognized A2UI v1.0 envelope member."
                ))
                continue
            }

            if kind == "createSurface" {
                let components = (payload["components"] as? [[String: Any]] ?? [])
                    .filter { $0["id"] is String }
                guard let surfaceId = payload["surfaceId"] as? String else {
                    issues.append(A2uiIssue(
                        kind: .unknownMessage,
                        messageIndex: index,
                        detail: "createSurface is missing surfaceId."
                    ))
                    continue
                }
                guard state.surfaceId == nil else {
                    issues.append(A2uiIssue(
                        kind: .duplicateSurface,
                        messageIndex: index,
                        detail: "Surface id \"\(surfaceId)\" cannot be created twice in one renderer lifetime."
                    ))
                    continue
                }
                var table: [String: [String: Any]] = [:]
                var ids: [String] = []
                for component in components {
                    let id = component["id"] as! String
                    if table[id] == nil { ids.append(id) }
                    table[id] = component
                }
                let explicitRoot = components.first { ($0["id"] as? String) == "root" }
                let metadata = payload["metadata"] as? [String: Any]
                let extensions = metadata?["extensions"] as? [String: Any]
                let rendererHints = extensions?["littlepress"] as? [String: Any] ?? [:]
                state = A2uiSurfaceState(
                    surfaceId: surfaceId,
                    catalogId: payload["catalogId"] as? String,
                    rendererHints: rendererHints,
                    components: table,
                    componentIds: ids,
                    rootComponentId: (explicitRoot ?? components.first)?["id"] as? String,
                    dataModel: payload["dataModel"] ?? [:],
                    deleted: false,
                    appliedMessageCount: 0,
                    agentFunctionResponses: state.agentFunctionResponses,
                    issues: []
                )
                applied += 1
                continue
            }

            if kind == "callRendererFunction" {
                let call = payload["callFunction"] as? [String: Any]
                let functionName = call?["call"] as? String ?? "unknown"
                issues.append(A2uiIssue(
                    kind: .functionNotAllowed,
                    messageIndex: index,
                    detail: "Function \"\(functionName)\" is renderer-only in the LittlePress catalog and cannot be called by the agent."
                ))
                continue
            }

            if kind == "agentFunctionResponse" {
                state.agentFunctionResponses.append(payload)
                applied += 1
                continue
            }

            guard let targetSurfaceId = payload["surfaceId"] as? String else {
                issues.append(A2uiIssue(kind: .unknownMessage, messageIndex: index, detail: "\(kind) is missing a usable surfaceId."))
                continue
            }
            guard let currentSurfaceId = state.surfaceId else {
                issues.append(A2uiIssue(kind: .noSurface, messageIndex: index, detail: "\(kind) arrived before any createSurface."))
                continue
            }
            guard currentSurfaceId == targetSurfaceId else {
                issues.append(A2uiIssue(
                    kind: .surfaceMismatch,
                    messageIndex: index,
                    detail: "\(kind) targets surface \"\(targetSurfaceId)\" but the runtime holds \"\(currentSurfaceId)\"."
                ))
                continue
            }
            guard !state.deleted else {
                issues.append(A2uiIssue(kind: .deletedSurface, messageIndex: index, detail: "\(kind) arrived after the surface was deleted."))
                continue
            }

            switch kind {
            case "updateComponents":
                let updates = (payload["components"] as? [[String: Any]] ?? []).filter { $0["id"] is String }
                for component in updates {
                    let id = component["id"] as! String
                    if state.components[id] == nil { state.componentIds.append(id) }
                    state.components[id] = component
                }
                let merged = state.componentIds.compactMap { state.components[$0] }
                state.rootComponentId = (merged.first { ($0["id"] as? String) == "root" } ?? merged.first)?["id"] as? String
                applied += 1

            case "updateDataModel":
                guard payload.keys.contains("value") else {
                    issues.append(A2uiIssue(
                        kind: .unknownMessage,
                        messageIndex: index,
                        detail: "updateDataModel is missing required value."
                    ))
                    continue
                }
                let rawPath = payload["path"] as? String ?? ""
                let path = rawPath == "/" ? "" : rawPath
                guard A2uiPointer.parse(path) != nil else {
                    issues.append(A2uiIssue(
                        kind: .invalidPointer,
                        messageIndex: index,
                        detail: "updateDataModel path is not a JSON Pointer."
                    ))
                    continue
                }
                if payload["value"] is NSNull {
                    state.dataModel = path.isEmpty ? [:] : A2uiPointer.delete(root: state.dataModel, pointer: path)
                } else {
                    state.dataModel = A2uiPointer.write(root: state.dataModel, pointer: path, value: payload["value"]!)
                }
                applied += 1

            default: // deleteSurface
                state.components = [:]
                state.componentIds = []
                state.rootComponentId = nil
                state.dataModel = nil
                state.deleted = true
                applied += 1
            }
        }

        state.appliedMessageCount = applied
        state.issues += issues
        return state
    }

    // MARK: - Bindings

    /// A `{path}` object is a JSON Pointer binding into the data model;
    /// anything else is a literal.
    public static func resolveValue(_ value: Any?, dataModel: Any?) -> Any? {
        if let object = value as? [String: Any], object.count == 1, let path = object["path"] as? String {
            return A2uiPointer.read(root: dataModel, pointer: path)
        }
        return value
    }

    public static func resolveString(_ value: Any?, dataModel: Any?) -> String? {
        resolveValue(value, dataModel: dataModel) as? String
    }
}

/// RFC 6901 JSON Pointers over `JSONSerialization` trees. Mirrors
/// `ui-foundation/surface/typescript/packages/renderer-web/src/core/pointer.ts`.
public enum A2uiPointer {

    public static func parse(_ pointer: String) -> [String]? {
        if pointer.isEmpty { return [] }
        guard pointer.hasPrefix("/") else { return nil }
        return pointer.dropFirst().components(separatedBy: "/").map {
            $0.replacingOccurrences(of: "~1", with: "/").replacingOccurrences(of: "~0", with: "~")
        }
    }

    public static func read(root: Any?, pointer: String) -> Any? {
        guard let segments = parse(pointer) else { return nil }
        var current: Any? = root
        for segment in segments {
            if let object = current as? [String: Any] {
                current = object[segment]
            } else if let array = current as? [Any], let index = Int(segment), array.indices.contains(index) {
                current = array[index]
            } else {
                return nil
            }
            if current == nil { return nil }
        }
        return current
    }

    public static func write(root: Any?, pointer: String, value: Any) -> Any? {
        guard let segments = parse(pointer) else { return nil }
        if segments.isEmpty { return value }
        return writeSegments(node: root, segments: segments, value: value)
    }

    public static func delete(root: Any?, pointer: String) -> Any? {
        guard let segments = parse(pointer) else { return nil }
        if segments.isEmpty { return NSNull() }
        return deleteSegments(node: root, segments: segments) ?? root
    }

    private static func writeSegments(node: Any?, segments: [String], value: Any) -> Any {
        let head = segments[0]
        let rest = Array(segments.dropFirst())
        let index = Int(head)

        if var array = node as? [Any], let index {
            while array.count <= index { array.append(NSNull()) }
            array[index] = rest.isEmpty ? value : writeSegments(node: array[index], segments: rest, value: value)
            return array
        }
        if var object = node as? [String: Any] {
            object[head] = rest.isEmpty ? value : writeSegments(node: object[head], segments: rest, value: value)
            return object
        }
        // Missing container: arrays for numeric segments, objects otherwise.
        if let index {
            var array = [Any](repeating: NSNull(), count: index)
            array.append(rest.isEmpty ? value : writeSegments(node: nil, segments: rest, value: value))
            return array
        }
        return [head: rest.isEmpty ? value : writeSegments(node: nil, segments: rest, value: value)]
    }

    private static func deleteSegments(node: Any?, segments: [String]) -> Any? {
        let head = segments[0]
        let rest = Array(segments.dropFirst())

        if var object = node as? [String: Any] {
            if rest.isEmpty {
                guard object.keys.contains(head) else { return nil }
                object.removeValue(forKey: head)
                return object
            }
            guard let child = deleteSegments(node: object[head], segments: rest) else { return nil }
            object[head] = child
            return object
        }
        if var array = node as? [Any], let index = Int(head), array.indices.contains(index) {
            if rest.isEmpty {
                array.remove(at: index)
                return array
            }
            guard let child = deleteSegments(node: array[index], segments: rest) else { return nil }
            array[index] = child
            return array
        }
        return nil
    }
}
