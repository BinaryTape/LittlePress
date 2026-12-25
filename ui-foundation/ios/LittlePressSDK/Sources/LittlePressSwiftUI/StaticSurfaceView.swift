#if LITTLEPRESS_CATALYST_PREVIEW && !canImport(UIKit)
#error("Catalyst preview requires the SDK iOSSupport framework and include search paths")
#endif
#if canImport(UIKit)
import SwiftUI
import UIKit
import LittlePressContracts

@available(iOS 18.0, *)
public typealias StaticComponentBuilder = @MainActor (StaticNode, StaticRenderContext) -> AnyView

/// Maximum inline Aegis blocks admitted per answer; additional blocks degrade to fallback text.
public let maxAnswerAegisBlocks = 3

/// Optional Host renderer for inline `LPAegisBlock_Default` nodes (keeps Aegis optional).
@available(iOS 18.0, *)
public typealias StaticAegisBlockBuilder = @MainActor (StaticNode, StaticRenderContext) -> AnyView

func isExplicitlyHidden(_ props: [String: Any]) -> Bool {
    guard let visible = props["visible"] as? NSNumber, CFGetTypeID(visible) == CFBooleanGetTypeID() else { return false }
    return !visible.boolValue
}

func admittedAegisBlockIds(_ root: StaticNode) -> Set<String> {
    var admitted: Set<String> = []
    func visit(_ node: StaticNode) {
        if admitted.count >= maxAnswerAegisBlocks { return }
        if isExplicitlyHidden(node.props) { return }
        if canonical(node.component) == "lp.aegis-block" {
            admitted.insert(node.renderPath)
            return
        }
        node.children.forEach(visit)
    }
    visit(root)
    return admitted
}

/// Host-owned extensions and already-loaded images. No fetching or actions occur here.
@available(iOS 18.0, *)
@MainActor public struct StaticRenderContext {
    public let extensions: [String: StaticComponentBuilder]
    let imageLoader: (any WidgetImageLoader)?
    public let images: [String: UIImage]
    public let rendererHints: [String: Any]
    /// An interactive Widget resolves appearance itself; a preview follows the bundle.
    public let isDarkTheme: Bool?
    /// Present only for an interactive Widget, which is what makes an action addressable.
    public let surfaceId: String?
    public let onAction: (WidgetAction) -> Void
    let actionSession: WidgetActionSession?
    let actionRoot: StaticNode?
    let actionHandler: (any WidgetActionHandler)?
    public let onInputChange: (WidgetInputChange) -> Void
    /// A preview renders the same tree with every control disabled, so it can never offer
    /// a control or an action it will not honour.
    public let interactive: Bool
    /// True while `/runtimeState/answerState == "streaming"`: interactive controls stay inert until `done`.
    let answerStreaming: Bool
    /// Applies a renderer-local `toggleLocalFlag` under `/data/`; returns true when applied.
    let onLocalToggle: ((String) -> Bool)?
    /// Applies a renderer-local `setValue` under `/data/`; returns true when applied.
    let onLocalSetValue: ((String, Any) -> Bool)?
    /// Copies text to the platform clipboard for `copyText`.
    let onCopyText: ((String) -> Void)?
    /// Optional Host renderer for inline `LPAegisBlock_Default` nodes (keeps Aegis optional).
    let aegisBlockBuilder: StaticAegisBlockBuilder?
    /// Optional Host map adapter for `LPMap_Default` nodes (SDK ships no vendor map or API key).
    let mapBuilder: StaticMapBuilder?
    /// Optional Host-reported offline hint; `LPMap_Default` still mounts a supplied `mapBuilder` and leaves offline fallback to the Host.
    let isOffline: Bool
    /// Node IDs of the first `maxAnswerAegisBlocks` visible Aegis blocks admitted for this surface.
    let admittedAegisBlockIds: Set<String>
    /// The Host's `saveFile` for `LPDownload_Default`; nil leaves it to `platformSavesFiles`.
    let saveFile: LittlePressFileSaver?
    /// Without a Host `saveFile`, the platform can still hand a file on (the iOS share sheet). With
    /// neither, an interactive `LPDownload_Default` draws nothing.
    let platformSavesFiles: Bool
    /// The Host's appearance (`.littlePressAppearance`) in this surface's colour mode; nil when the
    /// Host set none, and the surface draws with Foundation's neutral palette.
    public private(set) var appearance: ResolvedAppearance?
    /// The palette this surface draws with: from `appearance`, or the neutral one.
    public private(set) var colors: StaticPreviewColors

    func withTextColor(_ color: Color) -> StaticRenderContext {
        var copy = self
        copy.colors = colors.withTextColor(color)
        return copy
    }
    /// The data paths the surface's local calculations read: those controls show their rule as it is typed.
    let calculationInputs: Set<String>
    /// The glyph dictionaries the surface's typeset formulas name, by pointer (`StaticSurface.mathGlyphs`).
    let mathGlyphs: [String: [String: Any]]

    init(
        extensions: [String: StaticComponentBuilder],
        images: [String: UIImage],
        rendererHints: [String: Any],
        isDarkTheme: Bool? = nil,
        surfaceId: String? = nil,
        onAction: @escaping (WidgetAction) -> Void = { _ in },
        onInputChange: @escaping (WidgetInputChange) -> Void = { _ in },
        interactive: Bool = false,
        actionSession: WidgetActionSession? = nil,
        actionRoot: StaticNode? = nil,
        actionHandler: (any WidgetActionHandler)? = nil,
        imageLoader: (any WidgetImageLoader)? = nil,
        calculationInputs: Set<String> = [],
        mathGlyphs: [String: [String: Any]] = [:],
        answerStreaming: Bool = false,
        onLocalToggle: ((String) -> Bool)? = nil,
        onLocalSetValue: ((String, Any) -> Bool)? = nil,
        onCopyText: ((String) -> Void)? = nil,
        aegisBlockBuilder: StaticAegisBlockBuilder? = nil,
        admittedAegisBlockIds: Set<String> = [],
        saveFile: LittlePressFileSaver? = nil,
        platformSavesFiles: Bool = false,
        mapBuilder: StaticMapBuilder? = nil,
        isOffline: Bool = false
    ) {
        self.calculationInputs = calculationInputs
        self.mathGlyphs = mathGlyphs
        self.extensions = extensions
        self.imageLoader = imageLoader
        self.images = images
        self.rendererHints = rendererHints
        self.isDarkTheme = isDarkTheme
        self.surfaceId = surfaceId
        self.onAction = onAction
        self.onInputChange = onInputChange
        self.interactive = interactive
        self.actionSession = actionSession
        self.actionRoot = actionRoot
        self.actionHandler = actionHandler
        self.answerStreaming = answerStreaming
        self.onLocalToggle = onLocalToggle
        self.onLocalSetValue = onLocalSetValue
        self.onCopyText = onCopyText
        self.aegisBlockBuilder = aegisBlockBuilder
        self.mapBuilder = mapBuilder
        self.isOffline = isOffline
        self.admittedAegisBlockIds = admittedAegisBlockIds
        self.saveFile = saveFile
        self.platformSavesFiles = platformSavesFiles
        self.colors = StaticPreviewColors(dark: isDarkTheme ?? (rendererHints["mode"] as? String == "dark"))
    }

    /// The same context drawing with `appearance` (nil: the neutral palette).
    func with(appearance: ResolvedAppearance?) -> StaticRenderContext {
        var copy = self
        copy.appearance = appearance
        copy.colors = StaticPreviewColors(dark: copy.prefersDarkTheme, appearance: appearance)
        return copy
    }

    /// With an appearance, its colour mode; otherwise the Host's explicit choice, then the bundle's own mode.
    var prefersDarkTheme: Bool { appearance?.dark ?? isDarkTheme ?? (rendererHints["mode"] as? String == "dark") }

    func hidesOptionalHostButton(_ node: StaticNode) -> Bool {
        guard canonical(node.component) == "lp.button",
              (node.props["fallback"] as? [String: Any])?["strategy"] as? String == "hide" else { return false }
        guard let action = action(node) else { return true }
        return action.kind == .event && (try? actionHandler?.canHandle(action)) != true
    }

    public func render(_ node: StaticNode) -> AnyView {
        if isExplicitlyHidden(node.props) || hidesOptionalHostButton(node) { return AnyView(EmptyView()) }
        if let session = actionSession {
            return AnyView(WidgetActionNode(node: node, context: self, session: session).modifier(SurfaceEntrance(id: node.id)).id(node.id))
        }
        return AnyView(ComponentView(node: node, context: self).modifier(SurfaceEntrance(id: node.id)).id(node.id))
    }

    /// Hands the Host a typed request. Resolving and authorizing it is the Host's job.
    func action(_ node: StaticNode, actionKey: String = "tapAction", extraPayload: [String: Any] = [:]) -> WidgetAction? {
        guard let surfaceId, let binding = node.actions[actionKey] ?? node.actions["action"] else { return nil }
        let payload = extraPayload.isEmpty ? binding.payload : binding.payload.merging(extraPayload) { _, new in new }
        return WidgetAction(surfaceId: surfaceId, componentId: node.sourceId, name: binding.name,
                            payload: payload, metadata: binding.metadata, itemId: binding.itemId, kind: binding.kind)
    }
    func hostAccepts(_ action: WidgetAction) -> Bool {
        guard let actionHandler else { return false }
        return (try? actionHandler.canHandle(action)) == true
    }

    func actionAvailable(_ node: StaticNode, actionKey: String = "tapAction", extraPayload: [String: Any] = [:]) -> Bool {
        guard let action = action(node, actionKey: actionKey, extraPayload: extraPayload) else { return false }
        if action.kind == .functionCall {
            switch action.name {
            case "toggleLocalFlag":
                return onLocalToggle != nil && (action.payload["path"] as? String)?.hasPrefix("/data/") == true
            case "setValue":
                return onLocalSetValue != nil && (action.payload["path"] as? String)?.hasPrefix("/data/") == true && action.payload["value"] != nil
            case "copyText":
                return onCopyText != nil && !(action.payload["text"] as? String ?? "").isEmpty
            case "openUrl":
                guard let safe = validLinkUrl(action.payload["url"] as? String) else { return false }
                return hostAccepts(action) || isDefaultOpenableLinkUrl(safe)
            default:
                return actionSession != nil
            }
        }
        if action.kind == .event && action.name == "openFile" {
            return hostAccepts(action)
        }
        return actionSession != nil || action.kind == .event
    }
    /// Picks the first action key present on `node` from `keys`: executable bindings when interactive,
    /// or `declaredActions` in static preview so buttons render in their read-only preview state.
    func resolveActionKey(_ node: StaticNode, keys: [String]) -> String? {
        if interactive {
            return keys.first { node.actions[$0] != nil }
        }
        return keys.first { node.declaredActions.contains($0) || node.actions[$0] != nil }
    }
    /// The identity an action's state is kept under: the node's, plus the span path for a linked
    /// inline span (`content/3`), plus the action key when a node binds multiple distinct actions,
    /// plus any per-choice `qualifier` (such as a poll option id or versus side).
    func actionIdentity(_ node: StaticNode, actionKey: String, qualifier: String? = nil) -> String {
        let base: String
        if actionKey.contains("/") || node.actions.count > 1 {
            base = "\(node.actionIdentity)#\(actionKey)"
        } else {
            base = node.actionIdentity
        }
        if let qualifier, !qualifier.isEmpty { return "\(base)#\(qualifier)" }
        return base
    }
    func actionBlocked(_ node: StaticNode, actionKey: String = "tapAction", extraPayload: [String: Any] = [:], qualifier: String? = nil) -> Bool {
        guard let action = action(node, actionKey: actionKey, extraPayload: extraPayload) else { return false }
        return actionSession?.blocked(actionIdentity(node, actionKey: actionKey, qualifier: qualifier), action) ?? false
    }
    /// Sent and not finished yet (pending or querying); a finished but blocked action is not running.
    func actionRunning(_ node: StaticNode, actionKey: String = "tapAction", extraPayload: [String: Any] = [:], qualifier: String? = nil) -> Bool {
        guard let action = action(node, actionKey: actionKey, extraPayload: extraPayload) else { return false }
        return actionSession?.running(actionIdentity(node, actionKey: actionKey, qualifier: qualifier), action) ?? false
    }
    public func dispatchAction(_ node: StaticNode, actionKey: String = "tapAction") {
        dispatchAction(node, actionKey: actionKey, extraPayload: [:], qualifier: nil)
    }
    func dispatchAction(_ node: StaticNode, actionKey: String = "tapAction", extraPayload: [String: Any], qualifier: String? = nil) {
        guard !answerStreaming else { return }
        guard let action = action(node, actionKey: actionKey, extraPayload: extraPayload) else { return }
        if action.kind == .functionCall {
            switch action.name {
            case "toggleLocalFlag":
                if let path = action.payload["path"] as? String, path.hasPrefix("/data/") {
                    _ = onLocalToggle?(path)
                }
                return
            case "setValue":
                if let path = action.payload["path"] as? String, path.hasPrefix("/data/"), let value = action.payload["value"] {
                    _ = onLocalSetValue?(path, value)
                }
                return
            case "copyText":
                if let text = action.payload["text"] as? String, !text.isEmpty {
                    onCopyText?(text)
                }
                return
            case "openUrl":
                guard validLinkUrl(action.payload["url"] as? String) != nil else { return }
                if actionHandler == nil || (try? actionHandler?.canHandle(action)) != true {
                    activateLink(node, actionKey: actionKey)
                    return
                }
            default:
                break
            }
        }
        if let session = actionSession {
            // `actionIdentity` is `id` except in a composed row, where it follows the item.
            session.dispatch(actionIdentity(node, actionKey: actionKey, qualifier: qualifier), action: action,
                             scope: actionFeedbackScope(actionRoot ?? node, nodeId: node.actionIdentity, loading: action.metadata["loadingBehavior"] as? String),
                             handler: actionHandler,
                             // A tappable row shows its own progress (dimmed, spinner): no "Working…"
                             // line pushing the rows below it down. A failure is still drawn.
                             drawsPending: !StaticComposedRows.tapsRow(node))
        } else if action.kind == .event { onAction(action) }
    }

    /// A linked span's tap: the Host gets it when it takes the action, as any action; otherwise the
    /// system opens an http(s) or mailto URL. A link with any other target does nothing.
    func openLink(_ node: StaticNode, actionKey: String) -> OpenURLAction.Result {
        activateLink(node, actionKey: actionKey) ? .handled : .discarded
    }

    /// Runs a linked span for a tap or a VoiceOver action: blocks executable schemes before both
    /// the Host handler and the system opener; routes to the Host when it takes the action,
    /// otherwise opens an http(s), mailto, or tel URL with `open`.
    @discardableResult
    func activateLink(_ node: StaticNode, actionKey: String,
                      open: @MainActor (URL, @escaping @MainActor @Sendable (Bool) -> Void) -> Void = { UIApplication.shared.open($0, completionHandler: $1) }) -> Bool {
        guard !answerStreaming else { return false }
        guard let action = action(node, actionKey: actionKey) else { return false }
        guard validLinkUrl(action.payload["url"] as? String) != nil else { return false }
        if let actionHandler, (try? actionHandler.canHandle(action)) == true {
            dispatchAction(node, actionKey: actionKey)
            return true
        }
        guard let url = answerLinkURL(action.payload) else { return false }
        let id = actionIdentity(node, actionKey: actionKey)
        let scope = node.id
        open(url) { [actionSession] opened in
            // An earlier failure of this link is no longer true once it opens; other links keep theirs.
            if opened { actionSession?.clearLocal(id, action: action) }
            else { actionSession?.failLocally(id, action: action, scope: scope, message: "This link can't be opened on this device.") }
        }
        return true
    }

    /// Opens a URL directly (used by inline cite popovers, entity cards, and SourcesPanel rows):
    /// blocks executable schemes before routing through the Host `openUrl` action when the Host
    /// accepts it, otherwise opens a default-openable http(s)/mailto/tel URL via `open`.
    @discardableResult
    func openUrlDirect(
        _ node: StaticNode,
        actionKey: String,
        urlString: String,
        extraPayload: [String: Any] = [:],
        open: @MainActor (URL, @escaping @MainActor @Sendable (Bool) -> Void) -> Void = { UIApplication.shared.open($0, completionHandler: $1) }
    ) -> Bool {
        guard interactive, !answerStreaming else { return false }
        guard let validUrl = validLinkUrl(urlString) else { return false }
        var payload = extraPayload
        payload["url"] = validUrl
        let action = surfaceId.map {
            WidgetAction(
                surfaceId: $0,
                componentId: node.sourceId,
                name: "openUrl",
                payload: payload,
                kind: .functionCall
            )
        }
        if let action, let actionHandler, (try? actionHandler.canHandle(action)) == true {
            if let session = actionSession {
                session.dispatch(
                    actionIdentity(node, actionKey: actionKey),
                    action: action,
                    scope: actionFeedbackScope(actionRoot ?? node, nodeId: node.actionIdentity, loading: action.metadata["loadingBehavior"] as? String),
                    handler: actionHandler,
                    drawsPending: false
                )
            } else {
                onAction(action)
            }
            return true
        }
        guard let url = answerLinkURL(payload) else { return false }
        let id = actionIdentity(node, actionKey: actionKey)
        let scope = node.id
        open(url) { [actionSession] opened in
            guard let action else { return }
            if opened { actionSession?.clearLocal(id, action: action) }
            else { actionSession?.failLocally(id, action: action, scope: scope, message: "This link can't be opened on this device.") }
        }
        return true
    }

    /// Dispatches `openEntityDetail` to the Host if and only if the Host declares it handles the
    /// event via `canHandle`. Returns true when handed to the Host, false so the renderer opens its
    /// built-in entity card instead.
    @discardableResult
    func dispatchEntityDetailIfHandled(
        _ node: StaticNode,
        actionKey: String,
        payload: [String: Any]
    ) -> Bool {
        guard interactive, !answerStreaming, let surfaceId, let actionHandler else { return false }
        let action = WidgetAction(
            surfaceId: surfaceId,
            componentId: node.sourceId,
            name: "openEntityDetail",
            payload: payload,
            kind: .event
        )
        guard (try? actionHandler.canHandle(action)) == true else { return false }
        if let session = actionSession {
            session.dispatch(
                actionIdentity(node, actionKey: actionKey),
                action: action,
                scope: actionFeedbackScope(actionRoot ?? node, nodeId: node.actionIdentity, loading: action.metadata["loadingBehavior"] as? String),
                handler: actionHandler,
                drawsPending: false
            )
        } else {
            onAction(action)
        }
        return true
    }

    /// Opens a dynamic Host-supplied URL (e.g. a map place link), asking the Host `openUrl`
    /// handler first and falling back to the system opener only when the Host declines.
    func openDynamicURL(
        _ node: StaticNode,
        actionKey: String,
        urlString: String,
        open: @MainActor (URL, @escaping @MainActor @Sendable (Bool) -> Void) -> Void = { UIApplication.shared.open($0, completionHandler: $1) }
    ) {
        guard !answerStreaming, let surfaceId, let validUrl = validLinkUrl(urlString) else { return }
        let payload: [String: Any] = ["url": validUrl]
        let action = WidgetAction(
            surfaceId: surfaceId,
            componentId: node.sourceId,
            name: "openUrl",
            payload: payload,
            metadata: [:],
            itemId: nil,
            kind: .functionCall
        )
        let id = actionIdentity(node, actionKey: actionKey)
        if let actionHandler, (try? actionHandler.canHandle(action)) == true {
            actionSession?.dispatch(
                id,
                action: action,
                scope: actionFeedbackScope(actionRoot ?? node, nodeId: node.actionIdentity, loading: nil),
                handler: actionHandler,
                drawsPending: true
            )
            return
        }
        guard let url = answerLinkURL(payload) else { return }
        let scope = node.id
        open(url) { [actionSession] opened in
            if opened { actionSession?.clearLocal(id, action: action) }
            else { actionSession?.failLocally(id, action: action, scope: scope, message: "This link can't be opened on this device.") }
        }
    }

    private func openSourceAction(_ node: StaticNode, surfaceId: String, sourceId: String) -> WidgetAction {
        WidgetAction(
            surfaceId: surfaceId,
            componentId: node.sourceId,
            name: "openSource",
            payload: ["id": sourceId],
            metadata: [
                "handler": "host",
                "risk": "low",
                "loadingBehavior": "component",
                "invokesModel": false,
            ],
            kind: .event
        )
    }

    func hostAcceptsOpenSource(_ node: StaticNode, sourceId: String) -> Bool {
        guard interactive, !answerStreaming, let surfaceId, let actionHandler else { return false }
        let action = openSourceAction(node, surfaceId: surfaceId, sourceId: sourceId)
        return (try? actionHandler.canHandle(action)) == true
    }

    @discardableResult
    func dispatchOpenSourceIfHandled(
        _ node: StaticNode,
        actionKey: String,
        sourceId: String
    ) -> Bool {
        guard interactive, !answerStreaming, let surfaceId, let actionHandler else { return false }
        let action = openSourceAction(node, surfaceId: surfaceId, sourceId: sourceId)
        guard (try? actionHandler.canHandle(action)) == true else { return false }
        if let session = actionSession {
            session.dispatch(
                actionIdentity(node, actionKey: actionKey),
                action: action,
                scope: actionFeedbackScope(actionRoot ?? node, nodeId: node.actionIdentity, loading: action.metadata["loadingBehavior"] as? String),
                handler: actionHandler,
                drawsPending: false
            )
        } else {
            onAction(action)
        }
        return true
    }

    /// Reports one edit on a declared input control; the decoder validated the path already.
    public func updateInput(_ node: StaticNode, value: Any) {
        guard !answerStreaming else { return }
        guard let surfaceId, let path = node.valuePath else { return }
        onInputChange(WidgetInputChange(surfaceId: surfaceId, componentId: node.sourceId, valuePath: path, value: value))
    }
}

@available(iOS 18.0, *)
@MainActor private struct WidgetActionNode: View {
    let node: StaticNode
    let context: StaticRenderContext
    @ObservedObject var session: WidgetActionSession
    var body: some View {
        // A Host node no renderer is registered for draws only its fallback, which dispatches
        // nothing, so it gets no feedback wrapper (and a hidden fallback leaves no gap).
        let unregisteredHost = node.component.hasPrefix("host:") && context.extensions[node.component] == nil
        if !unregisteredHost && (!node.actions.isEmpty || node.id == context.actionRoot?.id || ["lp.form", "lp.card", "LPForm_Default", "LPCard_Default"].contains(node.component)) {
            VStack(alignment: .leading, spacing: 8) {
                ComponentView(node: node, context: context, rowTapState: rowTapState)
                ForEach(session.records.values.filter { $0.scope == node.id || $0.scope == node.actionIdentity }.sorted { $0.id < $1.id }) { record in
                    if !record.pending || record.showProgress {
                        WidgetActionFeedback(record: record, session: session)
                    }
                }
            }
        } else { ComponentView(node: node, context: context) }
    }
    /// Read here, where the session is observed: `ComponentView` does not observe it, so a
    /// tappable row is handed its state and redraws when that state changes.
    private var rowTapState: StaticRowTapState {
        guard StaticComposedRows.tapsRow(node), let action = context.action(node) else { return StaticRowTapState() }
        // The pending line is not drawn for the row; VoiceOver still gets what it would have said.
        let record = session.record(node.actionIdentity, action)
        let spoken = record?.pending == true && action.metadata["loadingBehavior"] as? String != "none" ? record?.feedbackMessage : nil
        return StaticRowTapState(running: context.actionRunning(node), blocked: context.actionBlocked(node), progressMessage: spoken)
    }
}

/// R7: what the action session says about a tappable composed row's own action.
struct StaticRowTapState: Equatable {
    /// Sent and not finished: the row dims and shows a spinner.
    var running = false
    /// Not activatable: running, or finished in a way that allows no retry.
    var blocked = false
    /// What the undrawn pending line says ("Working…"): the row's VoiceOver value while pending,
    /// announced when it starts.
    var progressMessage: String?
}

/// Read-only native SwiftUI layout for local snapshots, on iOS 18+ / Mac Catalyst.
@available(iOS 18.0, *)
@MainActor public struct StaticSurfaceView: View {
    private static let maxDiagnostics = 40
    public let surface: StaticSurface
    private let context: StaticRenderContext
    /// Web's `--body` token is 15px. `.font(.body)` is 17pt, which left every unstyled
    /// label — choice options, picker rows, the text inside a field — larger than Web's.
    @ScaledMetric(relativeTo: .body) private var bodySize: CGFloat = 15
    /// The calculation summary below the content, the size of the fields' own reasons.
    @ScaledMetric(relativeTo: .caption) private var summarySize: CGFloat = 12
    /// The width inside the frame's padding; 0 until the first layout.
    @State private var contentWidth: CGFloat = 0
    // The Host's appearance and the system settings it is combined with (`.littlePressAppearance`).
    @Environment(\.lpAppearanceSettings) private var appearanceSettings
    @Environment(\.lpAcceptedTheme) private var acceptedTheme
    @Environment(\.colorScheme) private var systemColorScheme
    @Environment(\.colorSchemeContrast) private var systemContrast
    @Environment(\.legibilityWeight) private var systemLegibilityWeight
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    /// Built-in components (Foundation's and Atlas's, and their wire aliases) always draw with the
    /// built-in implementation; an extension of the same name is ignored here.
    /// `LittlePressWidgetSurface` rejects such an extension instead.
    public init(
        surface: StaticSurface,
        extensions: [String: StaticComponentBuilder] = [:],
        images: [String: UIImage] = [:],
        aegisBlockBuilder: StaticAegisBlockBuilder? = nil,
        mapBuilder: StaticMapBuilder? = nil,
        isOffline: Bool = false
    ) {
        self.surface = surface
        self.context = StaticRenderContext(extensions: extensions, images: images, rendererHints: surface.rendererHints,
                                           calculationInputs: surface.calculationInputs,
                                           mathGlyphs: surface.mathGlyphs,
                                           aegisBlockBuilder: aegisBlockBuilder,
                                           admittedAegisBlockIds: admittedAegisBlockIds(surface.root),
                                           mapBuilder: mapBuilder,
                                           isOffline: isOffline)
    }
    init(
        surface: StaticSurface,
        extensions: [String: StaticComponentBuilder],
        images: [String: UIImage],
        isDarkTheme: Bool?,
        surfaceId: String,
        onAction: @escaping (WidgetAction) -> Void = { _ in },
        actionSession: WidgetActionSession? = nil,
        actionHandler: (any WidgetActionHandler)? = nil,
        onInputChange: @escaping (WidgetInputChange) -> Void,
        interactive: Bool,
        imageLoader: (any WidgetImageLoader)? = nil,
        answerStreaming: Bool = false,
        onLocalToggle: ((String) -> Bool)? = nil,
        onLocalSetValue: ((String, Any) -> Bool)? = nil,
        onCopyText: ((String) -> Void)? = nil,
        aegisBlockBuilder: StaticAegisBlockBuilder? = nil,
        saveFile: LittlePressFileSaver? = nil,
        platformSavesFiles: Bool = false,
        mapBuilder: StaticMapBuilder? = nil,
        isOffline: Bool = false
    ) {
        self.surface = surface
        self.context = StaticRenderContext(
            extensions: extensions,
            images: images,
            rendererHints: surface.rendererHints,
            isDarkTheme: isDarkTheme,
            surfaceId: surfaceId,
            onAction: onAction,
            onInputChange: onInputChange,
            interactive: interactive,
            actionSession: actionSession,
            actionRoot: surface.root,
            actionHandler: actionHandler,
            imageLoader: imageLoader,
            calculationInputs: surface.calculationInputs,
            mathGlyphs: surface.mathGlyphs,
            answerStreaming: answerStreaming,
            onLocalToggle: onLocalToggle,
            onLocalSetValue: onLocalSetValue,
            onCopyText: onCopyText,
            aegisBlockBuilder: aegisBlockBuilder,
            admittedAegisBlockIds: admittedAegisBlockIds(surface.root),
            saveFile: saveFile,
            platformSavesFiles: platformSavesFiles,
            mapBuilder: mapBuilder,
            isOffline: isOffline
        )
    }
    public var body: some View {
        let frame = surface.rendererHints["frame"] as? String
        // With a Host appearance the message's mode and style pack are ignored; without one the
        // surface keeps its built-in neutral colours (docs/architecture/host-appearance.md §8).
        let appearance = appearanceSettings.map {
            surfaceAppearance($0, dark: self.context.isDarkTheme,
                              system: systemAppearance(colorScheme: systemColorScheme, contrast: systemContrast,
                                                       legibilityWeight: systemLegibilityWeight, reduceMotion: systemReduceMotion),
                              accepted: acceptedTheme)
        }
        let context = self.context.with(appearance: appearance)
        let body = AppearanceText(context.appearance, scaled: bodySize, base: 15).role(.bodyMedium)
        // Failed amounts no field explains say why once, below the content (Web `data-calculation-summary`).
        let summary = staticCalculationSummary(surface.root, locale: staticSurfaceLanguage(surface.rendererHints))
        let summaryText = AppearanceText(context.appearance, scaled: summarySize, base: 12).role(.labelSmall, weight: 500)
        Group {
            if summary.isEmpty { context.render(surface.root) } else {
                VStack(alignment: .leading, spacing: 8) {
                    context.render(surface.root)
                    ForEach(summary, id: \.self) { reason in
                        Text(reason).font(summaryText.font).foregroundStyle(context.colors.tone("danger"))
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
            .frame(maxWidth: .infinity, alignment: .topLeading)
            .environment(\.lpNarrowWidget, StaticButtonRows.isNarrow(width: contentWidth, hints: surface.rendererHints))
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { contentWidth = $0 }
            .padding(.vertical, frame == "none" ? 0 : frame == "card" ? 22 : 16)
            .padding(.horizontal, frame == "none" ? 0 : frame == "card" ? 24 : 16)
            .background(context.colors.surface)
            .overlay { if frame == "card" { RoundedRectangle(cornerRadius: 8).stroke(context.colors.border) } }
            .foregroundStyle(context.colors.primaryText)
            .tint(context.colors.accent)
            .accentColor(context.colors.accent)
            .font(body.font)
            .environment(\.colorScheme, context.prefersDarkTheme ? .dark : .light)
            // The appearance already made every weight bolder for bold text (the Host's choice, or the
            // system's); the system must not add its own on top, nor add it when the Host turned it off.
            .environment(\.legibilityWeight, appearance == nil ? systemLegibilityWeight : .regular)
            .environment(\.surfaceEntranceDelays, context.interactive && appearance?.reducedMotion != true ? surfaceEntranceDelays(surface.root) : [:])
            .allowsHitTesting(context.interactive)
    }
    /// At most `maxDiagnostics` entries in all: the service's own, Foundation's, the style pack's and
    /// the built-in Atlas checks.
    public static func diagnostics(surface: StaticSurface, extensions: [String: StaticComponentBuilder] = [:], images: [String: UIImage] = [:]) -> [PreviewDiagnostic] {
        var result = surface.diagnostics
        func report(_ code: String, _ node: StaticNode, _ message: String) {
            if result.count < maxDiagnostics { result.append(.init(code: code, componentId: node.id, message: message)) }
        }
        func visit(_ node: StaticNode) {
            let name = canonical(node.component)
            // Built-in Atlas compositions are supported without any Host extension.
            if !foundationStaticComponents.contains(name) && !atlasStaticComponents.contains(node.component)
                && extensions[node.component] == nil {
                report("unsupported_component", node, node.component)
            }
            if ["lp.image", "lp.media-frame", "lp.avatar"].contains(name) {
                let url = mediaURL(node.props)
                if !(name == "lp.avatar" && url == nil) && (url == nil || images[url!] == nil) {
                    report("missing_asset", node, "Image is not in the host asset registry")
                }
            }
            if name == "lp.icon", !isRegisteredIcon(node.props["name"] as? String ?? "") {
                report("unsupported_icon", node, "Icon is not registered")
            }
            for field in ["leadingIcon", "trailingIcon"] where node.props[field] != nil {
                if !isRegisteredIcon(node.props[field] as? String ?? "") { report("unsupported_icon", node, "Icon is not registered") }
            }
            if ["lp.text", "lp.kicker", "lp.meta-row"].contains(name) && text(node.props, "text", "value", "label") == nil {
                report("missing_content", node, "No bound content")
            }
            if node.props["childRects"] != nil || node.props["pageFormatPreset"] != nil {
                report("flow_layout", node, "Fixed print geometry is shown in reading order")
            }
            node.children.forEach(visit)
        }
        visit(surface.root)
        // Atlas checks its own properties and data, visiting nested nodes; Foundation nodes are skipped.
        result += AtlasStaticExtension.diagnostics(node: surface.root)
        return Array(result.prefix(maxDiagnostics))
    }
    /// Lets Host extensions diagnose synthetic icon nodes without copying the registry.
    public static func isRegisteredIcon(_ name: String) -> Bool { LucideIcons.isRegistered(name) }
}

private func canonical(_ name: String) -> String { foundationAliases[name] ?? name }
private struct LPFillWidthKey: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues { var lpFillWidth: Bool { get { self[LPFillWidthKey.self] } set { self[LPFillWidthKey.self] = newValue } } }
private struct LPGridFillKey: EnvironmentKey { static let defaultValue = false }
private extension EnvironmentValues { var lpGridFill: Bool { get { self[LPGridFillKey.self] } set { self[LPGridFillKey.self] = newValue } } }
private struct LPRowThumbnailKey: EnvironmentKey { static let defaultValue = false }
private extension EnvironmentValues {
    /// Set by a horizontal stack in a composed row on an `lp.image` child: draw a 56pt thumbnail.
    var lpRowThumbnail: Bool { get { self[LPRowThumbnailKey.self] } set { self[LPRowThumbnailKey.self] = newValue } }
}
private struct LPRowFixedKey: EnvironmentKey { static let defaultValue = false }
private extension EnvironmentValues {
    /// Set by a horizontal stack in a composed row on a fixed-width child. The child keeps its
    /// natural width; action feedback drawn below it is not held to that width.
    var lpRowFixed: Bool { get { self[LPRowFixedKey.self] } set { self[LPRowFixedKey.self] = newValue } }
}
private struct LPTitleRowStatKey: EnvironmentKey { static let defaultValue = false }
private extension EnvironmentValues {
    /// R8: set by a horizontal stack in a composed row on an `lp.stat` child beside the row's
    /// title (`StaticComposedRows.isTitleRowStat`): draw the stat on one line at the title's size.
    var lpTitleRowStat: Bool { get { self[LPTitleRowStatKey.self] } set { self[LPTitleRowStatKey.self] = newValue } }
}
private struct LPFormShowErrorsKey: EnvironmentKey { static let defaultValue = false }
private struct LPFormDisabledKey: EnvironmentKey { static let defaultValue = false }
private struct LPFormRevealKey: EnvironmentKey { static let defaultValue: StaticFormReveal? = nil }
private struct LPFormNextTextFieldKey: EnvironmentKey { static let defaultValue: [String: String] = [:] }
private struct LPFormTextFocusKey: EnvironmentKey { static let defaultValue: StaticFormReveal? = nil }
private struct LPFormFocusTextFieldKey: EnvironmentKey { static let defaultValue: ((String) -> Void)? = nil }
private extension EnvironmentValues {
    /// Set by an enclosing `lp.form` after its first refused submit: from then on each field
    /// shows its local message and keeps it live, as Web does while the user types.
    var lpFormShowErrors: Bool { get { self[LPFormShowErrorsKey.self] } set { self[LPFormShowErrorsKey.self] = newValue } }
    /// The enclosing form's own `disabled`, which Web applies to every field via `<fieldset>`.
    var lpFormDisabled: Bool { get { self[LPFormDisabledKey.self] } set { self[LPFormDisabledKey.self] = newValue } }
    /// The first field that failed the latest refused submit; it takes focus.
    var lpFormReveal: StaticFormReveal? { get { self[LPFormRevealKey.self] } set { self[LPFormRevealKey.self] = newValue } }
    /// Each text field's successor for Return (`staticTextFieldSuccessors`).
    var lpFormNextTextField: [String: String] { get { self[LPFormNextTextFieldKey.self] } set { self[LPFormNextTextFieldKey.self] = newValue } }
    /// The text field Return moved to most recently; only that field takes keyboard focus.
    var lpFormTextFocus: StaticFormReveal? { get { self[LPFormTextFocusKey.self] } set { self[LPFormTextFocusKey.self] = newValue } }
    /// Asks the enclosing form to move keyboard focus to the text field with this node id.
    var lpFormFocusTextField: ((String) -> Void)? { get { self[LPFormFocusTextFieldKey.self] } set { self[LPFormFocusTextFieldKey.self] = newValue } }
}
private func text(_ props: [String: Any], _ keys: String...) -> String? {
    for key in keys {
        if let value = staticDisplayText(props[key]) { return value }
    }
    return nil
}
private func mediaURL(_ props: [String: Any]) -> String? {
    let media = props["media"] ?? props["source"] ?? props["url"] ?? props["image"]
    return (media as? [String: Any])?["url"] as? String ?? media as? String
}
@available(iOS 18.0, *)
@MainActor private struct ComponentView: View {
    let node: StaticNode
    let context: StaticRenderContext
    /// Set by `WidgetActionNode` for a tappable composed row; idle everywhere else.
    var rowTapState = StaticRowTapState()
    @ScaledMetric(relativeTo: .body) private var bodySize: CGFloat = 15
    @ScaledMetric(relativeTo: .title2) private var titleSize: CGFloat = 21
    // Web widget scale: display 24, caption and meta 13. Chip labels, step progress and field
    // hints keep Web's 12.
    @ScaledMetric(relativeTo: .title) private var displaySize: CGFloat = 24
    @ScaledMetric(relativeTo: .body) private var dekSize: CGFloat = 17
    /// Which tab the viewer chose. Switching is local view state: the catalog says a tab
    /// change writes nothing and raises no Host action, so a preview simply never offers it.
    @State private var selectedTab: Int?
    /// Owned by an `lp.popover` node: whether its anchored popover is presented.
    @State private var popoverPresented = false
    @FocusState private var popoverTriggerKeyboardFocused: Bool
    @AccessibilityFocusState private var popoverTriggerAccessibilityFocused: Bool
    @Environment(\.lpFormShowErrors) private var formShowsErrors
    @Environment(\.lpFormDisabled) private var formDisabled
    @Environment(\.lpFormReveal) private var formReveal
    @Environment(\.lpFormNextTextField) private var formNextTextField
    @Environment(\.lpFormTextFocus) private var formTextFocus
    @Environment(\.lpFormFocusTextField) private var focusFormTextField
    /// Owned by an `lp.form` node: its latest refused submit.
    @State private var refusedSubmit: StaticFormReveal?
    /// Owned by an `lp.form` node: the text field Return last moved to.
    @State private var textFocus: StaticFormReveal?
    /// How often this field has taken focus; each time it is scrolled fully into view.
    @State private var focusReveals = 0
    @FocusState private var inputFocused: Bool
    /// A password field shows its text only while the user asks it to.
    @State private var passwordShown = false
    @AccessibilityFocusState private var accessibilityFocused: Bool
    @Environment(\.lpFillWidth) private var fillWidth
    @Environment(\.lpNarrowWidget) private var narrowWidget
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.lpGridFill) private var fillGridCell
    @Environment(\.lpRowThumbnail) private var rowThumbnail
    @Environment(\.lpRowFixed) private var rowFixed
    @Environment(\.lpTitleRowStat) private var titleRowStat
    @ScaledMetric(relativeTo: .headline) private var headingSize: CGFloat = 18
    @ScaledMetric(relativeTo: .caption) private var captionSize: CGFloat = 13
    @ScaledMetric(relativeTo: .caption) private var denseSize: CGFloat = 12
    @ScaledMetric(relativeTo: .subheadline) private var buttonSize: CGFloat = 14
    @ScaledMetric(relativeTo: .body) private var iconSize: CGFloat = 16
    // Web draws `.lp-stat strong` with the `--stat` token, which the neutral pack aliases
    // to `--display`: 32 at weight 500.
    @ScaledMetric(relativeTo: .body) private var statSize: CGFloat = 32
    @ScaledMetric(relativeTo: .body) private var minimumStatSize: CGFloat = 18
    /// Web `.lp-field-label`: 14px semibold. `.subheadline` is 15 and only medium.
    @ScaledMetric(relativeTo: .subheadline) private var fieldLabelSize: CGFloat = 14
    private var p: [String: Any] { node.props }
    private var name: String { canonical(node.component) }
    /// The Host's appearance in this surface's colour mode; nil draws Foundation's neutral surface.
    private var appearance: ResolvedAppearance? { context.appearance }
    /// A theme role at the size `scaled` (an `@ScaledMetric` with base `base`) draws without an appearance.
    private func roleText(_ role: TypeRole, _ scaled: CGFloat, _ base: CGFloat, weight: Int = 400) -> AppearanceText.Style {
        AppearanceText(appearance, scaled: scaled, base: base).role(role, weight: weight)
    }
    /// A size Web keeps fixed in chat widgets; with an appearance it grows only with the text scale.
    private func fixedText(_ scaled: CGFloat, _ base: CGFloat, weight: Int = 400) -> AppearanceText.Style {
        AppearanceText(appearance, scaled: scaled, base: base).fixed(weight: weight)
    }
    private var bodyText: AppearanceText.Style { roleText(.bodyMedium, bodySize, 15) }
    /// Web `.lp-field-hint`, `.lp-field-error`, chip labels: the `labelSmall` role, 12 / 500 in neutral.
    private var labelText: AppearanceText.Style { roleText(.labelSmall, denseSize, 12, weight: 500) }
    /// Buttons, options, tabs and fields: 44pt, or the Host's larger minimum (§5.6).
    private var minTouch: CGFloat { CGFloat(minTouchFor(44, appearance)) }
    /// A field's height: the theme's control height for filled fields, otherwise the touch minimum.
    private var fieldHeight: CGFloat { appearance.flatMap { $0.filledFields ? $0.filledControlHeight : nil } ?? minTouch }
    /// A field's corner: `radius.surface` for filled fields (Web `--control-corner`), otherwise 7.
    private var fieldRadius: CGFloat { appearance?.filledFields == true ? CGFloat(radiusFor(.surface, 7, appearance)) : 7 }
    /// Filled fields keep the hairline border and fill the box with `controlColor.fill`.
    private var fieldFill: Color { appearance.flatMap { $0.filledFields ? $0.control("fill") : nil } ?? .clear }
    /// A control is live only when this surface is interactive *and* the decoder bound it.
    private var live: Bool { context.interactive && node.valuePath != nil }
    /// The Host locked this control, directly, through its form, or while the answer streams.
    private var locked: Bool { formDisabled || p["disabled"] as? Bool == true || context.answerStreaming }
    /// A live control the Host has not locked. `.disabled` also takes it out of focus order.
    private var editable: Bool { live && !locked }
    /// Web dims a disabled control; a read-only preview is disabled too but keeps full contrast.
    private var lockedOpacity: Double { context.interactive && locked ? 0.55 : 1 }
    /// The local message a field shows: once its form refused a submit, or at once when a local
    /// calculation reads it, since the amounts depending on it only say they are unavailable (Web
    /// shows every field's message as it is typed). Integer rules read the surface language.
    private var fieldError: StaticFieldValidationError? {
        let readByCalculation = node.valuePath.map(context.calculationInputs.contains) ?? false
        let error = readByCalculation ? staticCalculationFieldError(node)
            : formShowsErrors ? staticFieldValidationError(component: node.component, props: p) : nil
        return error.map {
            StaticFieldValidationError(code: $0.code, message: staticFieldErrorMessage($0, props: p, locale: staticSurfaceLanguage(context.rendererHints)))
        }
    }
    /// A text prop: the reason when it holds a failed calculation, else its text (Web `text()`).
    private func calculatedText(_ key: String) -> String? {
        CalculationFailure.from(p[key]).map { staticCalculationMessage($0, locale: staticSurfaceLanguage(context.rendererHints)) } ?? text(p, key)
    }
    /// The surface declared an action here, whatever this render is for. Compose keys the same
    /// layout choice off it, and a preview sees none because the decoder drops them.
    private var declaresAction: Bool { !node.actions.isEmpty }
    /// R7: this node is a composed row that is one control as a whole (`StaticComposedRows.tapsRow`).
    private var tapsRow: Bool { StaticComposedRows.tapsRow(node) }
    /// `actionable` for a tappable row, from the state its observing parent handed over.
    private var rowTapActionable: Bool {
        context.interactive && !context.answerStreaming && context.actionAvailable(node) && !locked && !rowTapState.blocked
    }
    private var actionable: Bool { context.interactive && !context.answerStreaming && context.actionAvailable(node) && !locked && !context.actionBlocked(node) }
    private var readOnlyHint: String { context.interactive ? "" : "Read only preview" }
    private func inputBinding<T>(_ current: T, encode: @escaping (T) -> Any) -> Binding<T> {
        Binding(get: { current }, set: { context.updateInput(node, value: encode($0)) })
    }
    private var gap: CGFloat { stackGap(p) }
    private func stackGap(_ props: [String: Any]) -> CGFloat { ["none": 0, "xs": 6, "sm": 10, "md": 16, "lg": 24][props["gap"] as? String ?? "md"] ?? 16 }
    private var label: String { text(p, "label", "title") ?? "Content unavailable" }
    var body: some View {
        component
            .modifier(StaticRowTap(tappable: tapsRow, running: rowTapState.running, actionable: rowTapActionable,
                                   progressMessage: rowTapState.progressMessage, activate: { context.dispatchAction(node) }))
            .modifier(StaticRowFixedWidth(fixed: rowFixed))
            .background { revealAnchor }
            .accessibilityIdentifier(node.id)
    }
    /// Keeps a field with its hint and message on screen when a refused submit points at it or
    /// when it takes focus: the Host's scroll view is moved so the whole field clears the Host's
    /// bars and, while focused, the keyboard (see `StaticScrollIntoView`).
    @ViewBuilder private var revealAnchor: some View {
        if context.interactive, staticFieldComponents.contains(name) {
            let revealed = formReveal?.nodeId == node.id ? formReveal?.attempt ?? 0 : 0
            StaticScrollIntoView(
                token: revealed == 0 && focusReveals == 0 ? nil : "\(revealed)-\(focusReveals)",
                followsKeyboard: inputFocused
            )
            .accessibilityHidden(true)
            .onChange(of: inputFocused) { _, focused in if focused { focusReveals += 1 } }
        }
    }
    @ViewBuilder private var children: some View {
        ForEach(Array(node.children.enumerated()), id: \.offset) { _, child in context.render(child) }
    }
    /// Vertical stacks separate repeated list rows, so a list reads as one list
    /// rather than loose blocks. Compose applies the same `itemDividers` hint.
    @ViewBuilder private var stackedChildren: some View {
        let stretch = (p["align"] as? String ?? "stretch") == "stretch"
        let dividers = context.rendererHints["itemDividers"] as? String
        let children = node.children.filter { !context.hidesOptionalHostButton($0) }
        // Composed rows repeated from a stack template get a full-width divider; cards are framed.
        let composedDividers = StaticComposedRows.dividesRows(node, itemDividers: dividers)
        ForEach(Array(children.enumerated()), id: \.offset) { index, child in
            // Web stretches buttons in a stretch column; chips keep `align-self: flex-start`.
            // A heading that opens a new section sits further from the content above it.
            context.render(child).environment(\.lpFillWidth, stretch && canonical(child.component) == "lp.button").environment(\.answerHugsWidth, false)
                .padding(.top, StaticSectionRhythm.extraSpaceAbove(stack: node, index: index,
                                                                  sectionGap: sectionGapFor(StaticSectionRhythm.sectionGap, appearance),
                                                                  arrangedChildren: children))
            if canonical(child.component) == "lp.list-row", index < children.count - 1, dividers != "none" {
                // 24pt icon slot + 12pt gap, as the Web inset divider. The hairline is the
                // pack's `--hairline`, not the system separator colour.
                Rectangle().fill(context.colors.border)
                    .frame(maxWidth: .infinity).frame(height: 1)
                    .padding(.leading, dividers != "full" && child.props["leadingIcon"] != nil ? 36 : 0)
                    .accessibilityHidden(true)
            }
            if composedDividers, index < children.count - 1 {
                Rectangle().fill(context.colors.border)
                    .frame(maxWidth: .infinity).frame(height: 1)
                    .accessibilityHidden(true)
            }
        }
    }
    /// Horizontal stacks: `justify: between` keeps intrinsic widths with the slack between
    /// children; action rows and `justify: end` push everything to the trailing edge.
    @ViewBuilder private var rowChildren: some View {
        let between = name != "lp.action-row" && p["justify"] as? String == "between"
        let end = name == "lp.action-row" || p["justify"] as? String == "end"
        let center = !end && p["justify"] as? String == "center"
        let alignment: VerticalAlignment = p["align"] as? String == "center" ? .center : p["align"] as? String == "end" ? .bottom : .top
        if StaticComposedRows.flows(node) || wrapsForLargeText {
            // A composed row of text parts only: each keeps its natural width and the parts
            // wrap onto the next line, like words, instead of each taking an equal share.
            StaticFlowLayout(gap: gap, alignment: alignment, justify: end ? "end" : p["justify"] as? String) {
                ForEach(Array(node.children.enumerated()), id: \.offset) { _, child in
                    context.render(child).environment(\.lpTitleRowStat, StaticComposedRows.isTitleRowStat(child, in: node))
                }
            }
                .frame(maxWidth: .infinity, alignment: .leading)
        } else if let widths = StaticComposedRows.widths(node) {
            // A composed row: flexible children split the width left after the fixed ones
            // equally and wrap their text; fixed ones keep their natural width on one line.
            // The flexible children take all the free space, so `justify` has none to place. No
            // flexible child gets narrower than its longest word: the row wraps instead.
            StaticSplitRowLayout(widths: widths, minimums: node.children.map { minContent($0, in: node) }, gap: gap, alignment: alignment,
                                 justify: p["justify"] as? String) {
                ForEach(Array(node.children.enumerated()), id: \.offset) { index, child in
                    let titleStat = StaticComposedRows.isTitleRowStat(child, in: node)
                    let rendered = context.render(child).environment(\.lpRowThumbnail, StaticComposedRows.isThumbnail(child, in: node))
                        .environment(\.lpTitleRowStat, titleStat)
                    if widths[index] == .flexible {
                        rendered.frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
                    } else {
                        // R8: a title-row stat is offered its natural width too, but wraps when a
                        // line is narrower than that (large text) instead of being drawn past it.
                        rendered.environment(\.lpRowFixed, !titleStat)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            HStack(alignment: alignment, spacing: between ? 0 : gap) {
                if end || center { Spacer(minLength: 0) }
                ForEach(Array(node.children.enumerated()), id: \.offset) { index, child in
                    context.render(child).environment(\.lpRowThumbnail, StaticComposedRows.isThumbnail(child, in: node))
                        .environment(\.answerHugsWidth, between || end || center)
                    if between, index < node.children.count - 1 { Spacer(minLength: gap) }
                }
                if center { Spacer(minLength: 0) }
            }
            .frame(maxWidth: between || end || center ? .infinity : nil)
        }
    }
    /// Web `data-text-scale="large"` (text drawn 1.5 times or more): with a Host appearance a horizontal
    /// stack wraps its children like words instead of squeezing them, unless it is a composed row that
    /// splits its width. The text as drawn counts: the Host's scale times Dynamic Type.
    private var wrapsForLargeText: Bool {
        guard let appearance, StaticComposedRows.widths(node) == nil else { return false }
        return isLargeText(hostScale: appearance.textScale, dynamicTypeFactor: Double(bodySize / 15))
    }
    @ViewBuilder private var stack: some View {
        if narrowWidget && StaticButtonRows.isButtonRow(node) {
            VStack(alignment: .leading, spacing: gap) {
                ForEach(Array(node.children.enumerated()), id: \.offset) { _, child in
                    context.render(child).environment(\.lpFillWidth, true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else if name == "lp.action-row" || p["axis"] as? String == "horizontal" {
            horizontalStack.environment(\.lpNarrowWidget, false)
        } else { VStack(alignment: .leading, spacing: gap) { stackedChildren }.frame(maxWidth: .infinity, alignment: .leading) }
    }
    @ViewBuilder private var horizontalStack: some View {
        // Web wraps an action row instead of stacking it, and keeps `justify: end`
        // on every wrapped line. The fallback column has to keep that edge too,
        // or the same bundle puts its actions on opposite sides of the card.
        let trailing = name == "lp.action-row" || p["justify"] as? String == "end"
        if StaticComposedRows.keepsRow(node) || wrapsForLargeText {
            // Every row of a composed list keeps one layout: text wraps instead.
            rowChildren
        } else {
            ViewThatFits(in: .horizontal) {
                rowChildren
                VStack(alignment: trailing ? .trailing : .leading, spacing: gap) { children }
                    .frame(maxWidth: .infinity, alignment: trailing ? .trailing : .leading)
            }
        }
    }
    /// R7: a tappable composed row ends in a muted chevron, vertically centred at its trailing
    /// edge, and the chevron turns into a small spinner while the row's action is under way.
    /// Every other node is drawn unchanged.
    @ViewBuilder private func withRowTapIndicator<Content: View>(_ content: Content) -> some View {
        if tapsRow {
            HStack(alignment: .center, spacing: 12) {
                content.frame(maxWidth: .infinity, alignment: .leading)
                if rowTapState.running {
                    ProgressView().controlSize(.small).tint(context.colors.secondaryText).accessibilityHidden(true)
                } else if let chevron = LucideIcon("chevron-right", size: iconSize) {
                    chevron.foregroundStyle(context.colors.secondaryText).accessibilityHidden(true)
                }
            }
        } else { content }
    }
    private func tokenRadius(_ value: String?, defaultRadius: CGFloat) -> CGFloat {
        switch value {
        case "none": return 0
        case "sm": return 6
        case "md": return 8
        case "lg": return 12
        case "full": return 999
        default: return defaultRadius
        }
    }
    private var stackPaddingValue: CGFloat {
        switch p["padding"] as? String {
        case "sm": return 8
        case "md": return 12
        case "lg": return 16
        default: return 0
        }
    }
    private var stackBackgroundColor: Color? {
        switch p["background"] as? String {
        case "surface": return context.colors.surface
        case "muted": return context.colors.mutedSurface
        case "accent": return context.colors.accentContainer
        case let tone? where staticToneSurfaceTones.contains(tone): return context.colors.toneSurface(tone)?.background
        default: return nil
        }
    }
    @ViewBuilder private func decorateStack<Content: View>(_ content: Content) -> some View {
        let pad = stackPaddingValue
        let bg = stackBackgroundColor
        let borderKind = p["border"] as? String
        let radius = tokenRadius(p["radius"] as? String, defaultRadius: 0)
        if pad > 0 || bg != nil || borderKind == "subtle" || borderKind == "strong" || radius > 0 {
            content
                .padding(pad)
                .background(bg ?? Color.clear)
                .overlay {
                    if borderKind == "subtle" {
                        RoundedRectangle(cornerRadius: radius).stroke(context.colors.border, lineWidth: 1)
                    } else if borderKind == "strong" {
                        RoundedRectangle(cornerRadius: radius).stroke(context.colors.primaryText, lineWidth: 1.5)
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: radius))
        } else {
            content
        }
    }
    @ViewBuilder private func aegisContent(decoratePlaceholder: Bool) -> some View {
        let fallback = (p["fallback"] as? [String: Any])?["text"] as? String ?? "Interactive block unavailable."
        if node.answerStreaming || context.answerStreaming {
            let placeholder = Text(fallback)
                .font(fixedText(captionSize, 13).font)
                .foregroundStyle(context.colors.secondaryText)
                .frame(maxWidth: .infinity, alignment: .leading)
            if decoratePlaceholder {
                let shape = RoundedRectangle(cornerRadius: 8)
                placeholder
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)
                    .background(context.colors.mutedSurface)
                    .overlay { shape.stroke(context.colors.border, style: StrokeStyle(lineWidth: 1, dash: [4, 3])) }
                    .clipShape(shape)
            } else {
                placeholder
            }
        } else if context.admittedAegisBlockIds.contains(node.renderPath), let builder = context.aegisBlockBuilder {
            builder(node, context)
        } else {
            Text(fallback)
                .font(bodyText.font)
                .foregroundStyle(context.colors.secondaryText)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    @ViewBuilder private var component: some View {
        switch name {
        // The blocks of a whole answer (`AnswerBlocks.swift`, `AnswerTableCode.swift`).
        case "lp.rich-text", "lp.list", "lp.list-item", "lp.blockquote":
            AnswerBlockView(kind: answerBlockComponents[name] ?? "", node: node, context: context)
        case "lp.table", "lp.code-block", "lp.math":
            AnswerTableCodeView(kind: answerTableCodeComponents[name] ?? "", node: node, context: context)
        case "lp.map":
            AnswerMapView(node: node, context: context)
        case "lp.aegis-block":
            let title = validDisplayText(p["title"] as? String, maxLen: 120)
            let open = p["chrome"] as? String == "none"
            if title == nil && !open {
                aegisContent(decoratePlaceholder: true)
            } else {
                VStack(alignment: .leading, spacing: 8) {
                    if let title {
                        Text(title)
                            .font(bodyText.font.weight(.semibold))
                            .foregroundStyle(context.colors.primaryText)
                            .accessibilityAddTraits(.isHeader)
                    }
                    aegisContent(decoratePlaceholder: false)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(open ? 0 : 12)
                .overlay {
                    if !open { RoundedRectangle(cornerRadius: 8).stroke(context.colors.border, lineWidth: 1) }
                }
            }
        case "lp.download":
            StaticDownloadButton(node: node, context: context)
        case "lp.stack", "lp.action-row":
            decorateStack(withRowTapIndicator(stack))
        case "lp.grid":
            let spans = StaticGridSizing.spans(p, count: node.children.count)
            // A hidden cell takes no place in the grid, as on Web.
            let shown = node.children.indices.filter { !isExplicitlyHidden(node.children[$0].props) }
            let spanned = shown.contains { spans[$0].columns > 1 || spans[$0].rows > 1 }
            let grid = StaticGridLayout(requestedColumns: (p["columns"] as? NSNumber)?.intValue ?? 2, minimum: gridMinimum, gap: gap) {
                ForEach(Array(shown.enumerated()), id: \.offset) { order, index in
                    let child = node.children[index]
                    context.render(child).environment(\.lpGridFill, canonical(child.component) == "lp.card")
                        .layoutValue(key: StaticGridSpanKey.self, value: StaticGridSpan(columns: spans[index].columns, rows: spans[index].rows))
                        // VoiceOver reads spanning cells in `children` order, not by where they sit.
                        .accessibilitySortPriority(spanned ? Double(shown.count - order) : 0)
                }
            }
            if spanned { grid.accessibilityElement(children: .contain) } else { grid }
        case "lp.flow":
            let layouts = StaticFlowPlacement.layouts(p, count: node.children.count)
            let shown = node.children.indices.filter { !isExplicitlyHidden(node.children[$0].props) }
            StaticMasonryLayout(requestedColumns: (p["columns"] as? NSNumber)?.intValue ?? 2, minimum: flowMinimum, gap: gap) {
                ForEach(Array(shown.enumerated()), id: \.offset) { order, index in
                    let child = node.children[index]
                    context.render(child).environment(\.lpGridFill, canonical(child.component) == "lp.card")
                        .layoutValue(key: StaticFlowItemKey.self, value: StaticFlowItemLayout(fullWidth: layouts[index].fullWidth, aspectRatio: layouts[index].aspectRatio))
                        // VoiceOver reads the items in `children` order, down each column, not across.
                        .accessibilitySortPriority(Double(shown.count - order))
                }
            }
            .accessibilityElement(children: .contain)
        case "lp.layout-grid":
            LazyVGrid(columns: [GridItem(.adaptive(minimum: gridMinimum), spacing: gap, alignment: .topLeading)], alignment: .leading, spacing: gap) { children }
        case "lp.card", "lp.ad-container":
            let cardVariant = p["variant"] as? String
            let cardRadius = tokenRadius(p["radius"] as? String, defaultRadius: 8)
            let tinted = context.colors.toneSurface(p["tone"] as? String)
            let borderColor: Color = (cardVariant == "flat" || p["tone"] as? String == "tonal") ? .clear : tinted?.border ?? context.colors.border
            // A tappable row's chevron sits inside the card's padding.
            withRowTapIndicator(VStack(alignment: .leading, spacing: 10) {
                if name == "lp.ad-container" { Text(text(p, "disclosureLabel") ?? "Sponsored").font(.caption.weight(.semibold)) }
                ForEach(Array(node.children.enumerated()), id: \.offset) { _, child in
                    context.render(child).environment(\.lpFillWidth, canonical(child.component) == "lp.button").environment(\.lpGridFill, false)
                        .environment(\.answerHugsWidth, false)
                }
            }).frame(maxWidth: .infinity, maxHeight: fillGridCell ? .infinity : nil, alignment: .topLeading)
                .padding(p["padding"] as? String == "compact" ? 12 : p["padding"] as? String == "spacious" ? 22 : 16)
                .padding(.top, p["tone"] as? String == "accent" ? 2 : 0)
                .background(tinted?.background ?? (p["tone"] as? String == "tonal" ? context.colors.mutedSurface : context.colors.surface))
                .overlay { RoundedRectangle(cornerRadius: cardRadius).stroke(borderColor) }
                .overlay(alignment: .top) {
                    if p["tone"] as? String == "accent" { Rectangle().fill(context.colors.accent).frame(height: 3) }
                }
                .clipShape(RoundedRectangle(cornerRadius: cardRadius))
                .shadow(color: cardVariant == "elevated" ? Color.black.opacity(0.08) : .clear, radius: cardVariant == "elevated" ? 6 : 0, y: cardVariant == "elevated" ? 2 : 0)
        case "lp.pager":
            // A carousel (`StaticCarousel.swift`); a card fills its item so the cards share a height.
            StaticCarouselView(items: StaticCarousel.items(node), label: text(p, "label") ?? StaticCarousel.label,
                               gap: StaticCarousel.gap(p["gap"]), visibleItems: StaticCarousel.visibleItems(p["visibleItems"]),
                               showArrows: p["showArrows"] as? Bool != false, locked: !context.interactive || context.answerStreaming,
                               minTouch: minTouch, countFont: labelText.font, colors: context.colors,
                               reduceMotion: reduceMotion || appearance?.reducedMotion == true) { child in
                AnyView(context.render(child).environment(\.lpGridFill, true))
            }
        case "lp.layout-page", "lp.layout-slot":
            VStack(alignment: .leading, spacing: 16) { children }.frame(maxWidth: .infinity, alignment: .leading)
        case "lp.text", "lp.kicker", "lp.meta-row":
            if let value = calculatedText("text") ?? calculatedText("value") ?? text(p, "label") {
                let textAlign: TextAlignment = name == "lp.text" ? (p["align"] as? String == "center" ? .center : p["align"] as? String == "end" ? .trailing : .leading) : .leading
                let frameAlign: Alignment = name == "lp.text" ? (p["align"] as? String == "center" ? .center : p["align"] as? String == "end" ? .trailing : .leading) : .leading
                let explicitAlign = name == "lp.text" && (p["align"] as? String == "center" || p["align"] as? String == "end")
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    // Web draws a meta row's leading icon with `tone="muted"`, not in ink.
                    propertyIcon("leadingIcon").foregroundStyle(context.colors.secondaryText)
                    Text(name == "lp.text" ? value : value.uppercased())
                        .appearanceText(textStyle(name, role: p["role"] as? String), lineSpacing: 2).foregroundStyle(textColor)
                        .multilineTextAlignment(textAlign)
                        .fixedSize(horizontal: false, vertical: true)
                        // A meta row's icon keeps the first line; the text takes the remaining width.
                        .frame(maxWidth: name == "lp.meta-row" || explicitAlign ? .infinity : nil, alignment: frameAlign)
                        .accessibilityAddTraits(isHeading ? .isHeader : [])
                }
            } else { Text((p["fallback"] as? [String: Any])?["text"] as? String ?? "Content unavailable").font(.caption) }
        case "lp.chip":
            let tone = staticChipTone(p["tone"])
            let baseChip = context.colors.chip(tone)
            let variant = p["variant"] as? String
            let chip: StaticPreviewColors.ChipColors = switch variant {
            case "solid":
                switch tone {
                case "default": StaticPreviewColors.ChipColors(foreground: context.colors.actionText, background: context.colors.actionBackground, border: .clear)
                case "accent": StaticPreviewColors.ChipColors(foreground: context.colors.onAccent, background: context.colors.accent, border: .clear)
                default: StaticPreviewColors.ChipColors(foreground: .white, background: baseChip.foreground, border: .clear)
                }
            case "outline":
                StaticPreviewColors.ChipColors(foreground: baseChip.foreground, background: .clear, border: baseChip.border == .clear ? baseChip.foreground : baseChip.border)
            default:
                baseChip
            }
            let small = p["size"] as? String == "sm"
            let chipFont = small ? roleText(.labelSmall, denseSize, 11, weight: 500).font : labelText.font
            HStack(spacing: 5) { labelIcon(staticChipIcon(tone: tone, leadingIcon: p["leadingIcon"] as? String)); Text(label).font(chipFont).fixedSize(horizontal: false, vertical: true) }
                .foregroundStyle(chip.foreground)
                // Web caps the radius at half a line plus padding, so a wrapped label keeps 14pt ends.
                .padding(.horizontal, small ? 7 : 9).padding(.vertical, small ? 3 : 5).background(chip.background)
                .clipShape(RoundedRectangle(cornerRadius: chipRadius))
                .overlay { RoundedRectangle(cornerRadius: chipRadius).stroke(chip.border) }
        case "lp.button":
            let intent = p["intent"] as? String
            // Destructive (`danger`) buttons are outlined in the danger tone, never filled.
            let danger = intent == "danger"
            let ghost = intent == "ghost" || danger
            let size = p["size"] as? String
            let vPad: CGFloat = size == "sm" ? 7 : size == "lg" ? 13 : (ghost ? 10 : 11)
            let hPad: CGFloat = size == "sm" ? 12 : size == "lg" ? 20 : (ghost ? 16 : 17)
            let minH: CGFloat = size == "sm" ? 36 : size == "lg" ? 48 : minTouch
            let btnFont = size == "sm" ? roleText(.labelLarge, buttonSize, 13, weight: 500).font
                : size == "lg" ? roleText(.labelLarge, buttonSize, 15, weight: 500).font
                : buttonText.font
            let stretch = fillWidth || (p["fullWidth"] as? Bool == true)
            let buttonOpacity: Double = context.interactive && (locked || context.answerStreaming) ? 0.55 : 1
            HStack(spacing: 7) { propertyIcon("leadingIcon"); Text(label).font(btnFont).fixedSize(horizontal: false, vertical: true); propertyIcon("trailingIcon") }
                .padding(.vertical, vPad).padding(.horizontal, hPad).frame(minHeight: minH)
                .frame(maxWidth: stretch ? .infinity : nil)
                .foregroundStyle(danger ? context.colors.tone("danger") : ghost ? context.colors.primaryText
                                 : intent == "accent" ? context.colors.onAccent : context.colors.actionText)
                // Web's default button is `--bg` on `--ink`; `accent` is `--accent-ink` (the theme's `onAccent`) on `--accent`.
                .background(ghost ? Color.clear : intent == "accent" ? context.colors.accent : context.colors.actionBackground)
                .clipShape(RoundedRectangle(cornerRadius: 7)).overlay { RoundedRectangle(cornerRadius: 7).stroke(danger ? context.colors.chip("danger").border : ghost ? context.colors.border : Color.clear) }
                .opacity(buttonOpacity)
                .accessibilityElement(children: .combine).accessibilityAddTraits(.isButton).accessibilityValue(readOnlyHint)
                .modifier(StaticAccessibilityHint(hint: StaticComposedRows.buttonHint(node)))
                .contentShape(Rectangle())
                .onTapGesture { context.dispatchAction(node) }
                .disabled(!actionable)
        case "lp.divider":
            if context.rendererHints["sectionDividers"] as? String != "none" {
                // Web: 1px hairline, or 2px ink when the author asks for `strong`.
                let strong = p["emphasis"] as? String == "strong" || context.rendererHints["sectionDividers"] as? String == "strong"
                let spacing: CGFloat = p["spacing"] as? String == "sm" ? 4 : p["spacing"] as? String == "md" ? 12 : p["spacing"] as? String == "lg" ? 20 : 0
                Rectangle()
                    .fill(strong ? context.colors.primaryText : context.colors.border)
                    .frame(maxWidth: .infinity).frame(height: strong ? 2 : 1)
                    .padding(.vertical, spacing)
                    .accessibilityHidden(true)
            }
        case "lp.stat":
            if titleRowStat { titleRowStatView } else {
                VStack(alignment: .leading, spacing: 4) {
                    if staticStatFailure(p) != nil {
                        // A failed calculation keeps the amount's place with a neutral mark, named "unavailable";
                        // the field it depends on, or the summary below the surface, says why.
                        Text("—").font(bodyText.font)
                            .accessibilityLabel(staticFieldCopy(staticSurfaceLanguage(context.rendererHints)).unavailable)
                    } else {
                        Text(staticStatText(value: text(p, "value"), unit: text(p, "unit")))
                            .font(statText.font).lineLimit(1).minimumScaleFactor(min(1, statMinimumSize / statText.size))
                    }
                    Text(text(p, "label", "caption") ?? "").font(fixedText(captionSize, 13).font).foregroundStyle(context.colors.secondaryText)
                }.accessibilityElement(children: .combine)
            }
        case "lp.list-row":
            // Centred leading icon and the 52pt minimum match the Compose row. The action keys
            // live on the node, not in props: the decoder lifts them out while resolving.
            let rowAction = context.action(node)
            let rowActionable: Bool = {
                if let rowAction, rowAction.kind == .event, rowAction.name == "openFile" {
                    return context.hostAccepts(rowAction)
                }
                return declaresAction
            }()
            // While the row's action runs, the row dims and its chevron turns into a spinner, as on Web.
            // Only while it is under way: a blocked row that has finished keeps its disabled look.
            let running = rowActionable && context.actionRunning(node)
            HStack(alignment: .center, spacing: 12) {
                propertyIcon("leadingIcon").foregroundStyle(context.colors.secondaryText)
                VStack(alignment: .leading, spacing: 4) {
                    Text(text(p, "title", "label") ?? "Content unavailable").font(bodyText.font).foregroundStyle(context.colors.secondaryText).fixedSize(horizontal: false, vertical: true)
                    if let detail = text(p, "subtitle", "detail", "meta") { Text(detail).font(fixedText(captionSize, 13, weight: 500).font).foregroundStyle(context.colors.secondaryText).fixedSize(horizontal: false, vertical: true) }
                    if let value = text(p, "value"), !rowActionable { metaText(value) }
                }.frame(maxWidth: .infinity, alignment: .leading)
                // Web puts the meta value beside the copy only when the row is actionable.
                if let value = text(p, "value"), rowActionable { metaText(value) }
                // A row that does something says so at its end, as Web and Compose draw it.
                if running {
                    ProgressView().controlSize(.small).tint(context.colors.secondaryText).accessibilityHidden(true)
                } else if rowActionable, let chevron = LucideIcon("chevron-right", size: iconSize) {
                    chevron.foregroundStyle(context.colors.secondaryText).accessibilityHidden(true)
                }
            }
            .opacity(running ? 0.6 : 1)
            .padding(.vertical, 10).frame(minHeight: 52)
            .contentShape(Rectangle())
            .accessibilityElement(children: rowActionable ? .combine : .contain)
            .accessibilityAddTraits(rowActionable ? .isButton : [])
            .onTapGesture {
                if rowActionable && self.actionable {
                    context.dispatchAction(node)
                }
            }
            .disabled(rowActionable && !self.actionable)
        case "lp.progress":
            // Both variants show the label and the value; Web and Compose draw the same. `bar`
            // puts the value at the end of the label line; `compact` gives the label its own line
            // and puts the value at the end of the track, so a long label never squeezes it.
            let progressLabel = staticProgressLabel(text(p, "label"))
            let valueText = "\(staticProgressPercent(value: progressRange.value, total: progressRange.total))%"
            let compact = (p["variant"] as? String) == "compact"
            VStack(alignment: .leading, spacing: compact ? 6 : 8) {
                if compact {
                    Text(progressLabel).font(fixedText(denseSize, 12, weight: 500).font).foregroundStyle(context.colors.secondaryText)
                        .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                    HStack(alignment: .center, spacing: 8) {
                        progressTrack
                        // Reserve the width of "100%" so stacked compact bars stay equal in length.
                        ZStack(alignment: .trailing) {
                            Text("100%").font(fixedText(denseSize, 12, weight: 700).font.monospacedDigit()).hidden()
                            Text(valueText).font(fixedText(denseSize, 12, weight: 700).font.monospacedDigit()).foregroundStyle(context.colors.secondaryText)
                        }.fixedSize()
                    }
                } else {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(progressLabel).font(fixedText(denseSize, 12, weight: 500).font).foregroundStyle(context.colors.secondaryText)
                            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                        Text(valueText).font(fixedText(denseSize, 12, weight: 700).font.monospacedDigit()).foregroundStyle(context.colors.secondaryText).fixedSize()
                    }
                    progressTrack
                }
            }
            // One VoiceOver element: the label is its name and the drawn percentage its value.
            .accessibilityElement(children: .ignore).accessibilityLabel(progressLabel).accessibilityValue(valueText)
        case "lp.input-field": input
        case "lp.select": select
        case "lp.checkbox": checkbox
        case "lp.choice-group": choiceGroup
        case "lp.slider": slider
        case "lp.form": form
        case "lp.tabs": tabs
        case "lp.popover": popover
        case "lp.async-state":
            VStack(alignment: .leading, spacing: 8) {
                // Web draws this title with the `title` role and the detail with `body`.
                Text(text(p, "title") ?? (text(p, "state") == "loading" ? "Loading" : "Content unavailable"))
                    .font(fixedText(titleSize, 21, weight: 500).font)
                if let detail = text(p, "detail") {
                    Text(detail).font(bodyText.font).foregroundStyle(context.colors.secondaryText)
                }
                if text(p, "state") == "loading" { Rectangle().fill(Color.secondary.opacity(0.2)).frame(height: 4).accessibilityHidden(true) }
            }.accessibilityValue(text(p, "state") ?? "loading")
        case "lp.icon":
            // Same Lucide geometry as Web and Compose; sm/md/lg follow the 16/20/24 CSS slots.
            if let iconName = text(p, "name"), let icon = LucideIcon(iconName, size: p["size"] as? String == "sm" ? iconSize : p["size"] as? String == "lg" ? iconSize * 1.5 : iconSize * 1.25) {
                icon.foregroundStyle(context.colors.icon(p["tone"] as? String))
                    .accessibilityLabel(text(p, "label") ?? "")
                    .accessibilityHidden((p["decorative"] as? Bool) ?? (text(p, "label") == nil))
            } else { Text(text(p, "label") ?? "Icon unavailable").font(.caption) }
        case "lp.image", "lp.media-frame", "lp.avatar": media
        case "lp.chart-elements":
            VStack(alignment: .leading, spacing: 8) {
                if let summary = text(p, "summary", "takeaway") { Text(summary) }
                ForEach(Array((p["values"] as? [[String: Any]] ?? []).enumerated()), id: \.offset) { _, row in
                    Text("\(text(row, "label", "name") ?? "Value"): \(text(row, "value") ?? "unavailable")").font(.subheadline)
                }
            }
        default:
            // Built-in Atlas compositions come first: a Host extension never replaces a built-in name.
            if let builder = AtlasStaticExtension.builders[node.component] ?? context.extensions[node.component] {
                builder(node, context)
            } else {
                switch unregisteredDraw(node) {
                case .fallbackText:
                    // Like Web: a Host component without a registered renderer draws its declared text.
                    AtlasFallbackView<EmptyView>(
                        node: node, colors: context.colors,
                        surfaceRadius: CGFloat(radiusFor(.surface, 8, context.appearance)),
                        appearance: context.appearance, degraded: nil
                    )
                case .hidden:
                    EmptyView()
                case .unsupported:
                    VStack(alignment: .leading, spacing: 8) { Text("Unsupported component: \(node.component)").font(.caption); children }
                }
            }
        }
    }
    /// R8: a title-row stat (`StaticComposedRows.isTitleRowStat`) on one line and one baseline: its
    /// value and unit (`titleRowStatValue`), then its label at caption size in the muted colour, 6pt
    /// on. When the line is too narrow (large text) the label moves under the value, and the value
    /// wraps before its unit; nothing is truncated or scaled down. VoiceOver reads one element, value
    /// and unit then label, as for every other stat.
    @ViewBuilder private var titleRowStatView: some View {
        let label = text(p, "label", "caption").map { Text($0).font(fixedText(captionSize, 13).font).foregroundStyle(context.colors.secondaryText) }
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: 6) { titleRowStatValue; label }.fixedSize()
            VStack(alignment: .leading, spacing: 0) {
                titleRowStatValue.fixedSize(horizontal: false, vertical: true)
                label?.fixedSize(horizontal: false, vertical: true)
            }
        }.accessibilityElement(children: .combine)
    }
    /// R8: the value in the row title's style (`lp.text` role `heading`), then its unit at body size.
    private var titleRowStatValue: Text {
        let heading = textStyle("lp.text", role: "heading")
        let failed = staticStatFailure(p) != nil
        let value = failed ? "—" : text(p, "value")
        var drawn = AttributedString(value ?? "")
        drawn.font = heading.font
        guard !failed, let unit = text(p, "unit") else { return Text(drawn) }
        var suffix = AttributedString((value == nil ? "" : staticStatUnitSeparator(unit)) + unit)
        suffix.font = bodyText.font
        return Text(drawn + suffix)
    }
    private var flowMinimum: CGFloat { p["minItemWidth"] as? String == "compact" ? 80 : p["minItemWidth"] as? String == "wide" ? 240 : 160 }
    private var gridMinimum: CGFloat {
        let minimum: CGFloat
        if let value = p["minItemWidth"] as? NSNumber { minimum = min(800, max(60, value.doubleValue)) }
        else { minimum = p["minItemWidth"] as? String == "compact" ? 80 : p["minItemWidth"] as? String == "wide" ? 240 : 160 }
        // Move a whole currency value into a wider cell before considering smaller text.
        let statMinimum = node.children.filter { canonical($0.component) == "lp.stat" }.map { child in
            let value = staticStatText(value: text(child.props, "value"), unit: text(child.props, "unit"))
            return (value as NSString).size(withAttributes: [.font: UIFont.systemFont(ofSize: statMinimumSize, weight: uiFontWeight(statText.weight))]).width + 1
        }.max() ?? 0
        return max(minimum, statMinimum)
    }
    private var isHeading: Bool { ["display", "headline", "title", "heading"].contains(p["role"] as? String ?? "") }
    /// The size and weight `lp.text`, `lp.kicker` and `lp.meta-row` draw with, and measure their
    /// words with (`minContent`). Web reads the theme roles for heading, dek, body and kicker; display,
    /// title, caption and meta rows are fixed in chat widgets and only grow with the text scale.
    private func textStyle(_ name: String, role: String?) -> AppearanceText.Style {
        switch role {
        case "display": return fixedText(displaySize, 24, weight: 500)
        case "headline", "title": return fixedText(titleSize, 21, weight: 500)
        case "heading": return roleText(.titleSmall, headingSize, 18, weight: 500)
        case "dek": return roleText(.bodyLarge, dekSize, 17)
        case "caption": return fixedText(captionSize, 13, weight: 500)
        default:
            if name == "lp.text" { return bodyText }
            return name == "lp.meta-row" ? fixedText(captionSize, 13, weight: 500) : labelText
        }
    }
    /// Web `--btn`: the `labelLarge` role, 14 / 500 in neutral.
    private var buttonText: AppearanceText.Style { roleText(.labelLarge, buttonSize, 14, weight: 500) }
    /// Web `--stat`, the `display` role: with an appearance its size through the text scale curve.
    private var statText: AppearanceText.Style { roleText(.display, statSize, 32, weight: 500) }
    /// The smallest a stat value shrinks to before it moves to a wider cell; never above its own size,
    /// so a theme with a small display size does not make it grow.
    private var statMinimumSize: CGFloat { min(fixedText(minimumStatSize, 18).size, statText.size) }
    /// Web caps a chip's radius at half a line plus padding, so a wrapped label keeps 14pt ends.
    private var chipRadius: CGFloat { CGFloat(chipRadiusFor(14, appearance)) }
    /// R2: the narrowest `node`, a child of the composed row `row`, can be drawn without breaking a
    /// word: its widest piece of text between two line-break opportunities plus what sits beside
    /// it, in the fonts this renderer draws with (a child shares this view's text sizes). A number,
    /// a button label or an icon counts whole. A nested row that wraps needs only its widest child.
    private func minContent(_ node: StaticNode, in row: StaticNode? = nil) -> CGFloat {
        let props = node.props
        func widest(_ value: String?, _ style: AppearanceText.Style) -> CGFloat {
            guard let value else { return 0 }
            let font = style.uiFont
            // One point of slack, so a word measured to the exact width is not wrapped by rounding.
            return StaticComposedRows.unbreakablePieces(value).map { ceil(($0 as NSString).size(withAttributes: [.font: font]).width) + 1 }.max() ?? 0
        }
        func icon(_ field: String, spacing: CGFloat) -> CGFloat { props[field] != nil ? iconSize + spacing : 0 }
        let name = canonical(node.component)
        if let row, StaticComposedRows.isThumbnail(node, in: row) { return CGFloat(StaticComposedRows.thumbnailSize) }
        switch name {
        case "lp.text", "lp.kicker", "lp.meta-row":
            let style = textStyle(name, role: props["role"] as? String)
            guard let value = text(props, "text", "value", "label") else { return 0 }
            return widest(name == "lp.text" ? value : value.uppercased(), style) + icon("leadingIcon", spacing: 6)
        case "lp.progress":
            return widest(staticProgressLabel(text(props, "label")), fixedText(denseSize, 12, weight: 500))
        case "lp.stat":
            if let row, StaticComposedRows.isTitleRowStat(node, in: row) {
                // R8: the compact stat wraps between its value, unit and label, so its widest piece counts.
                let heading = textStyle("lp.text", role: "heading")
                return max(widest(text(props, "value"), heading), widest(text(props, "unit"), bodyText),
                           widest(text(props, "label", "caption"), fixedText(captionSize, 13)))
            }
            // The value never wraps (`lineLimit(1)`), so all of it counts.
            let value = staticStatFailure(props) != nil ? "—" : staticStatText(value: text(props, "value"), unit: text(props, "unit"))
            return max(ceil((value as NSString).size(withAttributes: [.font: statText.uiFont]).width) + 1, widest(text(props, "label", "caption"), fixedText(captionSize, 13)))
        case "lp.button":
            let ghost = ["ghost", "danger"].contains(props["intent"] as? String ?? "")
            return widest(text(props, "label", "title") ?? "Content unavailable", buttonText) + (ghost ? 32 : 34)
                + icon("leadingIcon", spacing: 7) + icon("trailingIcon", spacing: 7)
        case "lp.chip":
            let hasIcon = staticChipIcon(tone: staticChipTone(props["tone"]), leadingIcon: props["leadingIcon"] as? String) != nil
            return widest(text(props, "label", "title") ?? "Content unavailable", labelText) + 18 + (hasIcon ? iconSize + 5 : 0)
        case "lp.icon":
            return props["size"] as? String == "sm" ? iconSize : props["size"] as? String == "lg" ? iconSize * 1.5 : iconSize * 1.25
        case "lp.avatar":
            return 40
        case "lp.stack":
            let children = node.children.map { minContent($0, in: node) }
            // A row that never wraps (only fixed children) needs all of them side by side.
            if node.props["axis"] as? String == "horizontal", !StaticComposedRows.flows(node), StaticComposedRows.widths(node) == nil {
                return children.reduce(0, +) + stackGap(props) * CGFloat(max(0, children.count - 1))
            }
            return children.max() ?? 0
        default:
            return 0
        }
    }
    /// Web: headings in ink; body, dek, caption and meta in ink-2; kicker in accent unless `default`.
    private var textColor: Color {
        if name == "lp.kicker" { return p["tone"] as? String == "default" ? context.colors.secondaryText : context.colors.accent }
        if name == "lp.text", let tone = p["tone"] as? String {
            switch tone {
            case "muted": return context.colors.secondaryText
            case "accent": return context.colors.accent
            case "info", "positive", "warning", "danger": return context.colors.tone(tone)
            default: break
            }
        }
        return isHeading ? context.colors.primaryText : context.colors.secondaryText
    }
    private func metaText(_ value: String) -> some View {
        Text(value.uppercased()).font(fixedText(captionSize, 13, weight: 500).font).foregroundStyle(context.colors.secondaryText).fixedSize(horizontal: false, vertical: true)
    }
    private var progressRange: (value: Double, total: Double) {
        let current = (p["value"] as? NSNumber ?? p["current"] as? NSNumber ?? p["index"] as? NSNumber)?.doubleValue ?? 0
        let maximum = (p["max"] as? NSNumber ?? p["total"] as? NSNumber)?.doubleValue ?? 100
        return (current, maximum)
    }
    private var fraction: Double { min(1, max(0, progressRange.value / max(1, progressRange.total))) }
    /// Web `.lp-progress-meter-track`: 6 tall, radius 3, filled from the leading edge (mirrored in RTL).
    /// The fill is clipped by the track, so its moving end is square as on Web and Compose.
    private var progressTrack: some View {
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                Rectangle().fill(context.colors.mutedSurface)
                Rectangle().fill(context.colors.accent).frame(width: proxy.size.width * fraction)
            }
        }.frame(height: 6).clipShape(RoundedRectangle(cornerRadius: 3)).accessibilityHidden(true)
    }
    @ViewBuilder private func propertyIcon(_ field: String) -> some View {
        labelIcon(p[field] as? String)
    }
    /// An icon beside a label. A chip's tone icon draws here too, so it matches an author's `leadingIcon`.
    @ViewBuilder private func labelIcon(_ name: String?) -> some View {
        if let name {
            if let icon = LucideIcon(name, size: iconSize) { icon.accessibilityHidden(true) }
            else { Text("Icon unavailable").font(.caption2) }
        }
    }
    private var inputError: String? {
        guard let value = text(p, "error"), !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return value
    }
    /// Moves keyboard and VoiceOver focus here when a refused submit names this field. A field
    /// in a tab that was just opened for it appears after the change, hence `onAppear`.
    /// A text field binds keyboard focus on the field itself (`bindsKeyboardFocus: false`);
    /// a toggle, picker, slider or option row takes it here, so a hardware keyboard or Full
    /// Keyboard Access lands on it too, not only VoiceOver.
    @ViewBuilder private func revealTarget<V: View>(_ view: V, bindsKeyboardFocus: Bool = true) -> some View {
        let target = view.accessibilityFocused($accessibilityFocused)
            .onChange(of: formReveal) { _, reveal in focusIfRevealed(reveal) }
            .onAppear { focusIfRevealed(formReveal) }
        if bindsKeyboardFocus { target.focused($inputFocused) } else { target }
    }
    /// What VoiceOver calls this control: its label, with "required" in place of the `*`.
    private var accessibleName: String {
        staticFieldAccessibleName(label, required: staticRequiredShown(p))
    }
    /// The keyboard a field offers for what it accepts (see `staticInputTraits`).
    private func entryTraits<V: View>(_ view: V) -> some View {
        let traits = staticInputTraits(p)
        return view
            .keyboardType(traits.keyboard.uiKeyboardType)
            .textContentType(traits.content?.uiTextContentType)
            .autocorrectionDisabled(!traits.autocorrect)
            .textInputAutocapitalization(traits.capitalization.textInputAutocapitalization)
    }
    /// The field Return moves to from this one, if any (a textarea keeps Return for new lines).
    private var nextTextField: String? { formNextTextField[node.id] }
    private func focusIfRevealed(_ reveal: StaticFormReveal?) {
        guard context.interactive, reveal?.nodeId == node.id else { return }
        inputFocused = true
        accessibilityFocused = true
    }
    @ViewBuilder private var inputControl: some View {
        let value = staticStringValue(p)
        if p["inputType"] as? String == "textarea" {
            let rows = min(12, max(2, (p["rows"] as? NSNumber)?.intValue ?? 4))
            ZStack(alignment: .topLeading) {
                if value.isEmpty, let placeholder = text(p, "placeholder") {
                    // Decoration inside the editor, not a second element read before it.
                    Text(placeholder).font(bodyText.font).foregroundStyle(context.colors.secondaryText).padding(.horizontal, 5).padding(.vertical, 8)
                        .accessibilityHidden(true)
                }
                entryTraits(TextEditor(text: live ? inputBinding(value, encode: { $0 }) : .constant(value)))
                    .focused($inputFocused)
                    .scrollContentBackground(.hidden)
                    .frame(minHeight: CGFloat(rows) * bodyText.size * 1.45)
            }
            .padding(.horizontal, 7)
        } else {
            HStack(spacing: 9) {
                propertyIcon("leadingIcon").foregroundStyle(context.colors.secondaryText)
                singleLineField(value)
                    .textFieldStyle(.plain).font(bodyText.font)
                    .focused($inputFocused)
                    // Return moves to the next text field of the form, as Compose's
                    // `ImeAction.Next` does; the last one says Done and ends editing.
                    .submitLabel(nextTextField == nil ? .done : .next)
                    .onSubmit { if let nextTextField { focusFormTextField?(nextTextField) } }
            }
            // Web `.lp-field-shell` sets a 9px gap next to the leading icon.
            .padding(.leading, 12)
            // A password field leaves room for its show/hide button (`passwordToggle`).
            .padding(.trailing, isPassword ? 44 : 12)
            // The text field inside is one line tall, so a tap on the icon or on the top or
            // bottom of the 44pt box would miss it; the whole box focuses the field.
            .frame(minHeight: fieldHeight)
            .contentShape(Rectangle())
            .onTapGesture { if editable { inputFocused = true } }
        }
    }
    private var isPassword: Bool { staticInputEntry(inputType: p["inputType"] as? String, validation: nil) == .password }
    /// A one-line field; a password is a `SecureField` until the user shows it. Both keep
    /// autocorrect and capitalisation off and are privacy-sensitive, so a locked screen or a
    /// screenshot redaction hides them. Neither names a content type, so iOS does not offer to
    /// fill in a saved password; iOS may still show its Passwords key in the keyboard bar for a
    /// secure field, which an app cannot turn off.
    @ViewBuilder private func singleLineField(_ value: String) -> some View {
        let binding = live ? inputBinding(value, encode: { $0 }) : .constant(value)
        let placeholder = text(p, "placeholder") ?? ""
        if isPassword {
            Group {
                if passwordShown { entryTraits(TextField(placeholder, text: binding)) } else { entryTraits(SecureField(placeholder, text: binding)) }
            }
            .privacySensitive()
        } else {
            entryTraits(TextField(placeholder, text: binding))
        }
    }
    /// The show/hide button of a password field. It names what a tap does, never the value, and
    /// keeps the keyboard on the field when the field swaps between secure and plain.
    private var passwordToggle: some View {
        Button {
            let focused = inputFocused
            passwordShown.toggle()
            if focused { Task { @MainActor in inputFocused = true } }
        } label: {
            Group { if let icon = LucideIcon(passwordShown ? "eye-off" : "eye", size: iconSize) { icon.foregroundStyle(context.colors.secondaryText) } }
                .frame(width: 44, height: fieldHeight)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(staticPasswordToggleLabel(shown: passwordShown, locale: staticSurfaceLanguage(context.rendererHints)))
        .disabled(!editable)
    }
    private var input: some View {
        // A local message comes first because it describes the value on screen; the Host's
        // own `error` shows otherwise. The Host error never blocks a submit, matching Web.
        let error = fieldError?.message ?? inputError
        return VStack(alignment: .leading, spacing: 6) {
            // The field carries the label as its name, so the drawn label is not read twice.
            fieldLabel(label).accessibilityHidden(true)
            revealTarget(inputControl
                .frame(minHeight: fieldHeight)
                .background(fieldFill, in: RoundedRectangle(cornerRadius: fieldRadius))
                // Web `.lp-field-shell` is a 7px hairline box; an invalid field takes the
                // danger *border* tone, not a full-strength red.
                .overlay {
                    RoundedRectangle(cornerRadius: fieldRadius)
                        .stroke(error == nil ? context.colors.border : context.colors.chip("danger").border)
                }
                .opacity(lockedOpacity)
                .accessibilityLabel(accessibleName).accessibilityValue(staticFieldAccessibilityValue(staticStringValue(p), password: isPassword))
                .accessibilityHint(error ?? readOnlyHint).disabled(!editable)
                // Outside the field's accessibility name and value, so the button is read on its own.
                .overlay(alignment: .trailing) { if isPassword { passwordToggle } }, bindsKeyboardFocus: false)
            if let hint = text(p, "hint") { fieldCaption(hint, context.colors.secondaryText) }
            if let error { fieldCaption(error, context.colors.tone("danger")) }
        }
        .onChange(of: formTextFocus) { _, request in
            guard context.interactive, request?.nodeId == node.id else { return }
            inputFocused = true
        }
    }

    /// Web `.lp-field-hint` / `.lp-field-error` both use the `--caption` token (12 / 500).
    private func fieldCaption(_ value: String, _ color: Color) -> some View {
        Text(value)
            .font(labelText.font)
            .foregroundStyle(color)
            .fixedSize(horizontal: false, vertical: true)
    }
    private var select: some View {
        let value = staticStringValue(p)
        let options = staticControlOptions(p)
        return VStack(alignment: .leading, spacing: 6) {
            controlLabel.accessibilityHidden(true)
            // The Picker's own title is its VoiceOver name; adding `.accessibilityLabel` on top
            // made iOS 26 read "Language, Language, required".
            revealTarget(Picker(accessibleName, selection: live ? inputBinding(value, encode: { $0 }) : .constant(value)) {
                if value.isEmpty, let placeholder = text(p, "placeholder") {
                    Text(placeholder).tag("")
                }
                ForEach(Array(options.enumerated()), id: \.offset) { _, option in
                    Text(option.label).fixedSize(horizontal: false, vertical: true).tag(option.value).disabled(option.disabled)
                }
            }
            .pickerStyle(.menu)
            .frame(maxWidth: .infinity, minHeight: fieldHeight, alignment: .leading)
            .background(fieldFill, in: RoundedRectangle(cornerRadius: fieldRadius))
            .overlay { RoundedRectangle(cornerRadius: fieldRadius).stroke(fieldError == nil ? context.colors.border : context.colors.chip("danger").border) }
            .accessibilityHint(fieldError?.message ?? readOnlyHint)
            .disabled(!editable))
            if let error = fieldError { fieldCaption(error.message, context.colors.tone("danger")) }
        }
    }
    private var checkbox: some View {
        let checked = staticBooleanValue(p)
        let strike = (p["lineThrough"] as? Bool) == true && checked
        return VStack(alignment: .leading, spacing: 6) {
            revealTarget(Toggle(isOn: live ? inputBinding(checked, encode: { $0 }) : .constant(checked)) {
                fieldLabel(label, color: strike ? context.colors.secondaryText : nil, strikethrough: strike)
            }
            .modifier(StaticToggleShape(appearance: appearance, surface: context.colors.surface))
            .tint(context.colors.accent)
            .frame(minHeight: fieldHeight)
            // The drawn label ends in a red `*`; the spoken name says "required" instead.
            .accessibilityLabel(accessibleName)
            .accessibilityHint(fieldError?.message ?? readOnlyHint)
            .disabled(!editable))
            if let error = fieldError { fieldCaption(error.message, context.colors.tone("danger")) }
        }
    }
    @ViewBuilder private var choiceGroup: some View {
        let options = staticControlOptions(p)
        let multiple = p["multiple"] as? Bool ?? false
        // A refused submit focuses the first option that can still be chosen.
        let focusIndex = options.firstIndex { !$0.disabled }
        let hint = fieldError?.message ?? readOnlyHint
        VStack(alignment: .leading, spacing: 4) {
            // Web names the group through its `<legend>`; here the legend stays the text read
            // before the options, spoken without the `*` glyph.
            controlLabel.accessibilityLabel(accessibleName)
            if multiple {
                let selected = staticStringValues(p)
                ForEach(Array(options.enumerated()), id: \.offset) { index, option in
                    let row = Toggle(isOn: live
                        ? Binding(
                            get: { selected.contains(option.value) },
                            // Writing the whole list back in option order keeps the stored
                            // value stable no matter which box the viewer touched.
                            set: { on in
                                var next = selected
                                if on { next.insert(option.value) } else { next.remove(option.value) }
                                context.updateInput(node, value: options.map(\.value).filter { next.contains($0) })
                            }
                        )
                        : .constant(selected.contains(option.value))
                    ) {
                        Text(option.label).fixedSize(horizontal: false, vertical: true)
                    }
                    .modifier(StaticToggleShape(appearance: appearance, surface: context.colors.surface))
                    .tint(context.colors.accent)
                    .frame(minHeight: fieldHeight)
                    .accessibilityHint(option.disabled ? "Unavailable" : hint)
                    // The group's own `disabled` (or its form's) locks every option, as Web's
                    // `<fieldset>` does.
                    .disabled(!editable || option.disabled)
                    if index == focusIndex { revealTarget(row) } else { row }
                }
            } else if (p["variant"] as? String) == "segmented" {
                let single = staticStringValue(p)
                let pad: CGFloat = CGFloat(appearance?.controls.tabTrackPadding ?? 3)
                let trackRadius: CGFloat = CGFloat(appearance?.controls.tabRadius ?? 10)
                let segmentRadius: CGFloat = CGFloat(appearance?.controls.tabSegmentRadius ?? 7)
                let trackFill = appearance?.control("tabSurface") ?? context.colors.border.opacity(0.45)
                let activeFill = appearance?.control("tabActiveSurface") ?? context.colors.surface
                let activeText = appearance?.control("tabActiveText") ?? context.colors.primaryText
                let inactiveText = appearance?.control("tabText") ?? context.colors.secondaryText
                let labelSize = fixedText(StaticTabMetrics.labelSize, StaticTabMetrics.labelSize).size
                let row = HStack(spacing: CGFloat(appearance?.controls.tabGap ?? 2)) {
                    ForEach(Array(options.enumerated()), id: \.offset) { index, option in
                        let chosen = option.value == single
                        let segment = RoundedRectangle(cornerRadius: segmentRadius)
                        let button = Button { context.updateInput(node, value: option.value) } label: {
                            Text(option.label)
                                .font(.system(size: labelSize, weight: chosen ? .semibold : .medium))
                                .lineLimit(1)
                                .fixedSize(horizontal: true, vertical: false)
                                .foregroundStyle(chosen ? activeText : inactiveText)
                                .padding(.horizontal, CGFloat(appearance?.controls.tabPaddingX ?? 14))
                                .frame(minHeight: max(44, fieldHeight) - pad * 2)
                                .background {
                                    if chosen {
                                        segment.fill(activeFill)
                                            .overlay(segment.stroke(context.colors.border, lineWidth: 1))
                                    }
                                }
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .opacity(option.disabled ? 0.5 : lockedOpacity)
                        .accessibilityAddTraits(chosen ? [.isSelected, .isButton] : .isButton)
                        .accessibilityHint(option.disabled ? "Unavailable" : hint)
                        .disabled(!editable || option.disabled)
                        if index == focusIndex { revealTarget(button) } else { button }
                    }
                }
                .padding(pad)
                .background(RoundedRectangle(cornerRadius: trackRadius).fill(trackFill))
                ViewThatFits(in: .horizontal) {
                    row.frame(maxWidth: .infinity, alignment: .leading)
                    ScrollView(.horizontal, showsIndicators: false) { row }
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            } else {
                // An inline Picker only lays out sensibly inside a Form or List. This is a
                // Widget in a Host's own layout, so the radio rows are drawn explicitly, in
                // the same shape Compose uses.
                let single = staticStringValue(p)
                ForEach(Array(options.enumerated()), id: \.offset) { index, option in
                    let chosen = option.value == single
                    let row = Button { context.updateInput(node, value: option.value) } label: {
                        HStack(spacing: appearance?.filledFields == true ? 10 : 8) {
                            if let appearance, appearance.filledFields {
                                FilledMark(appearance: appearance, checked: chosen, radio: true, surface: context.colors.surface)
                            } else {
                                Image(systemName: chosen ? "largecircle.fill.circle" : "circle")
                                    .foregroundStyle(chosen ? context.colors.accent : context.colors.secondaryText)
                            }
                            Text(option.label)
                                .fixedSize(horizontal: false, vertical: true)
                                .foregroundStyle(context.colors.primaryText)
                            Spacer(minLength: 0)
                        }
                        .frame(maxWidth: .infinity, minHeight: fieldHeight, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    // Drawn rows do not dim themselves; Web's disabled fieldset greys its inputs.
                    .opacity(lockedOpacity)
                    .accessibilityAddTraits(chosen ? [.isSelected, .isButton] : .isButton)
                    .accessibilityHint(option.disabled ? "Unavailable" : hint)
                    .disabled(!editable || option.disabled)
                    if index == focusIndex { revealTarget(row) } else { row }
                }
            }
            if let error = fieldError { fieldCaption(error.message, context.colors.tone("danger")) }
        }
    }
    private var slider: some View {
        let minimum = staticNumberValue(p, "min", fallback: 0)
        let maximum = staticNumberValue(p, "max", fallback: 100)
        let step = staticNumberValue(p, "step", fallback: 1)
        let rawValue = staticNumberValue(p, "value", fallback: minimum)
        let value = min(maximum, max(minimum, rawValue))
        let marks = staticSliderMarks(p, minimum: minimum, maximum: maximum)
        let valueText = staticSliderValueLabel(value: rawValue, marks: marks)
        let binding = live ? Binding(get: { value }, set: { position in
            if let snapped = staticSliderStepValue(position, minimum: minimum, maximum: maximum, step: step) {
                context.updateInput(node, value: snapped)
            }
        }) : .constant(value)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                controlLabel
                Spacer()
                // Web draws the live value with the `--meta` token, not the label token.
                Text(valueText)
                    .font(fixedText(captionSize, 13, weight: 500).font)
                    .foregroundStyle(context.colors.secondaryText)
            }
            // The slider carries both the label and the value, so this row is not read again.
            .accessibilityHidden(true)
            revealTarget(Slider(value: binding, in: minimum...maximum, step: step)
                // A filled theme's slider keeps the system's look in `controlColor.active`, at the theme's control height.
                .tint(appearance?.control("active") ?? context.colors.accent)
                .frame(minHeight: appearance?.filledFields == true ? fieldHeight : nil)
                .accessibilityLabel(accessibleName)
                .accessibilityValue(valueText)
                .accessibilityHint(fieldError?.message ?? readOnlyHint)
                .disabled(!editable))
            if !marks.isEmpty {
                StaticSliderMarksRow(
                    marks: marks,
                    currentValue: value,
                    labelFont: labelText.font,
                    activeColor: context.colors.primaryText,
                    mutedColor: context.colors.secondaryText,
                    tickColor: context.colors.border
                )
            } else {
                HStack {
                    Text(staticNumberLabel(p, "min", fallback: "0"))
                    Spacer()
                    Text(staticNumberLabel(p, "max", fallback: "100"))
                }.font(labelText.font).foregroundStyle(context.colors.secondaryText)
            }
            if let error = fieldError { fieldCaption(error.message, context.colors.tone("danger")) }
        }
    }
    private var form: some View {
        let enabled = staticFormSubmitIsEnabled(
            interactive: context.interactive,
            disabled: locked,
            hasSubmitAction: context.actionAvailable(node, actionKey: "submitAction")) && !context.actionBlocked(node, actionKey: "submitAction")
        // The one result the progress line, the submit button and the submit itself all read.
        let validation = staticValidateForm(node)
        let language = staticSurfaceLanguage(context.rendererHints)
        // Missing required fields mute the button without disabling it: tapping it shows what is missing.
        let incomplete = staticFormSubmitState(available: enabled, validation: validation) == .incomplete
        return VStack(alignment: .leading, spacing: 16) {
            if let title = text(p, "title") {
                Text(title).font(roleText(.titleSmall, headingSize, 18, weight: 500).font).accessibilityAddTraits(.isHeader)
            }
            if p["progress"] as? Bool == true, validation.requiredTotal > 0 {
                formProgress(done: validation.requiredDone, total: validation.requiredTotal, language: language)
            }
            // A form inside another form keeps its parent's state, so the outer submit reaches it.
            children
                .environment(\.lpFormShowErrors, formShowsErrors || refusedSubmit != nil)
                .environment(\.lpFormDisabled, locked)
                .environment(\.lpFormReveal, refusedSubmit ?? formReveal)
                .environment(\.lpFormNextTextField, staticTextFieldSuccessors(node))
                .environment(\.lpFormTextFocus, textFocus ?? formTextFocus)
                .environment(\.lpFormFocusTextField, { id in
                    textFocus = StaticFormReveal(nodeId: id, attempt: (textFocus?.attempt ?? 0) + 1)
                })
            // Web keeps the submit control available and checks validity on press: an invalid
            // form raises no action and focuses the first field that failed. `.borderedProminent`
            // plus `.disabled` greyed this control out in a read-only preview, so the same
            // bundle looked unavailable here and available on Web and Compose. The control is
            // drawn as an `lp.button` in the default intent instead.
            HStack(spacing: 7) {
                Text(text(p, "submitLabel") ?? "Submit")
                    .font(buttonText.font)
                    .foregroundStyle(incomplete ? context.colors.secondaryText : context.colors.actionText)
            }
            .padding(.vertical, 11).padding(.horizontal, 17).frame(minHeight: minTouch)
            // Web mutes a submit with required fields left to an 8% wash of the ink colour.
            .background(incomplete ? context.colors.primaryText.opacity(0.08) : context.colors.actionBackground)
            .clipShape(RoundedRectangle(cornerRadius: 7))
            // Web dims a disabled `.lp-btn`; a read-only preview keeps full contrast.
            .opacity(context.interactive && !enabled ? 0.55 : 1)
            .accessibilityElement(children: .combine).accessibilityAddTraits(.isButton)
            .accessibilityValue(readOnlyHint)
            // Still a working button, so it is not marked dimmed; it says what is left.
            .accessibilityHint(incomplete ? staticRequiredFieldsLeft(validation.requiredTotal - validation.requiredDone, locale: language) : "")
            .contentShape(Rectangle())
            .onTapGesture { submitForm(validation) }
            .disabled(!enabled)
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
    /// A form's "Required X/N" line. VoiceOver reads the sentence instead of the fraction, and
    /// hears it politely whenever it changes: only when X or N does, never while the user types
    /// within a field.
    private func formProgress(done: Int, total: Int, language: String?) -> some View {
        let copy = staticFormProgressCopy(done: done, total: total, locale: language)
        return Text(copy.shown)
            .font(labelText.font)
            .monospacedDigit()
            .foregroundStyle(done == total ? context.colors.tone("positive") : context.colors.secondaryText)
            .accessibilityLabel(copy.spoken)
            .onChange(of: StaticFormProgressCount(done: done, total: total)) { _, count in
                var announcement = AttributedString(staticFormProgressCopy(done: count.done, total: count.total, locale: language).spoken)
                announcement.accessibilitySpeechAnnouncementPriority = .low
                AccessibilityNotification.Announcement(announcement).post()
            }
    }
    /// Same rule as Web: an invalid form raises no Host action. Every failing field shows its
    /// message from now on, the first one takes focus, and VoiceOver hears why.
    private func submitForm(_ validation: StaticFormValidation) {
        guard !locked, !context.actionBlocked(node, actionKey: "submitAction") else { return }
        guard let invalid = validation.firstInvalid else {
            context.dispatchAction(node, actionKey: "submitAction")
            return
        }
        refusedSubmit = StaticFormReveal(nodeId: invalid.id, attempt: (refusedSubmit?.attempt ?? 0) + 1)
        if let error = staticFieldValidationError(component: invalid.component, props: invalid.props) {
            let field = text(invalid.props, "label") ?? ""
            AccessibilityNotification.Announcement(field.isEmpty ? error.message : "\(field): \(error.message)").post()
        }
    }
    private var activeTab: Int {
        let initial = staticInitialTabIndex(p, childCount: node.children.count)
        guard context.interactive, let selectedTab, node.children.indices.contains(selectedTab) else {
            return initial
        }
        return selectedTab
    }
    // Web `.lp-tab-list` / `.lp-tab` neutral metrics: Geist text tabs with a 2pt ink underline
    // over a 1pt hairline. Read-only previews keep full contrast; the root blocks hit testing.
    @ViewBuilder private var tabLabels: some View {
        let labels = staticTabLabels(p)
        let selected = activeTab
        ForEach(Array(labels.enumerated()), id: \.offset) { index, label in
            let isSelected = index == selected
            Button { selectedTab = index } label: {
                Text(label)
                    .font(fixedText(StaticTabMetrics.labelSize, StaticTabMetrics.labelSize).font)
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
                    .foregroundStyle(isSelected ? context.colors.primaryText : context.colors.secondaryText)
                    .padding(.horizontal, StaticTabMetrics.horizontalPadding)
                    .frame(minWidth: StaticTabMetrics.minWidth, minHeight: max(StaticTabMetrics.height, minTouch))
                    .overlay(alignment: .bottom) {
                        Rectangle().fill(isSelected ? context.colors.primaryText : Color.clear).frame(height: StaticTabMetrics.indicator)
                    }
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(isSelected ? .isSelected : [])
            .accessibilityHint(readOnlyHint)
        }
    }
    @ViewBuilder private var tabs: some View {
        let selected = activeTab
        let segmented = (p["variant"] as? String) == "segmented"
        let tabsInteractive = context.interactive && !context.answerStreaming
        VStack(alignment: .leading, spacing: StaticTabMetrics.panelGap) {
            // Explicit `variant == "segmented"` draws the segmented track even on the neutral surface.
            if let appearance, appearance.themedTabs || segmented {
                let labelSize = fixedText(StaticTabMetrics.labelSize, StaticTabMetrics.labelSize).size
                if segmented || appearance.controls.tabs == "segmented" {
                    SegmentedTabRow(appearance: appearance, labels: staticTabLabels(p), selected: selected, labelSize: labelSize,
                                    hint: readOnlyHint) { if tabsInteractive { selectedTab = $0 } }
                        .disabled(!tabsInteractive)
                } else {
                    FullWidthUnderlineTabRow(appearance: appearance, labels: staticTabLabels(p), selected: selected, labelSize: labelSize,
                                             outline: context.colors.border, hint: readOnlyHint) { if tabsInteractive { selectedTab = $0 } }
                        .disabled(!tabsInteractive)
                }
            } else if segmented {
                let labels = staticTabLabels(p)
                let labelSize = fixedText(StaticTabMetrics.labelSize, StaticTabMetrics.labelSize).size
                let pad: CGFloat = 3
                let segment = RoundedRectangle(cornerRadius: 7)
                let row = HStack(spacing: 2) {
                    ForEach(Array(labels.enumerated()), id: \.offset) { index, label in
                        let isSelected = index == selected
                        Button {
                            if tabsInteractive { selectedTab = index }
                        } label: {
                            Text(label)
                                .font(.system(size: labelSize, weight: isSelected ? .semibold : .medium))
                                .lineLimit(1)
                                .fixedSize(horizontal: true, vertical: false)
                                .foregroundStyle(isSelected ? context.colors.primaryText : context.colors.secondaryText)
                                .padding(.horizontal, 14)
                                .frame(minHeight: 44 - pad * 2)
                                .background {
                                    if isSelected {
                                        segment.fill(context.colors.surface)
                                            .overlay(segment.stroke(context.colors.border, lineWidth: 1))
                                    }
                                }
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(!tabsInteractive)
                        .accessibilityAddTraits(isSelected ? .isSelected : [])
                        .accessibilityHint(readOnlyHint)
                    }
                }
                .padding(pad)
                .background(RoundedRectangle(cornerRadius: 10).fill(context.colors.border.opacity(0.45)))
                ViewThatFits(in: .horizontal) {
                    row.frame(maxWidth: .infinity, alignment: .leading)
                    ScrollView(.horizontal, showsIndicators: false) { row }
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            } else {
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .top, spacing: StaticTabMetrics.gap) { tabLabels }.frame(maxWidth: .infinity, alignment: .leading)
                    ScrollView(.horizontal, showsIndicators: false) { HStack(alignment: .top, spacing: StaticTabMetrics.gap) { tabLabels } }
                }
                .background(alignment: .bottom) { Rectangle().fill(context.colors.border).frame(height: StaticTabMetrics.divider) }
                .disabled(!tabsInteractive)
            }
            if node.children.indices.contains(selected) {
                context.render(node.children[selected])
            } else {
                Text("Content unavailable").font(.caption).foregroundStyle(context.colors.secondaryText)
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
        // A refused submit whose first failing field sits in a hidden tab opens that tab, as Web does.
        .onChange(of: formReveal) { _, reveal in
            guard context.interactive, let target = reveal?.nodeId,
                  let index = node.children.firstIndex(where: { $0.containsNode(id: target) }) else { return }
            selectedTab = index
        }
    }
    private func popoverTriggerPalette(_ metrics: StaticPopoverTriggerMetrics) -> (fill: Color, foreground: Color, border: Color?) {
        let dangerText = context.colors.tone("danger")
        let dangerBorder = Color(red: 0.875, green: 0.604, blue: 0.58)
        if metrics.intent == "danger" {
            return (.clear, dangerText, dangerBorder)
        }
        if metrics.variant == "solid" && metrics.intent == "accent" {
            return (context.colors.accent, context.colors.onAccent, nil)
        }
        if metrics.variant == "solid" {
            return (context.colors.actionBackground, context.colors.actionText, nil)
        }
        if metrics.variant == "soft" {
            return (
                context.colors.border.opacity(0.35),
                metrics.intent == "accent" ? context.colors.accent : context.colors.primaryText,
                nil
            )
        }
        if metrics.variant == "ghost" {
            return (
                .clear,
                metrics.intent == "accent" ? context.colors.accent : context.colors.primaryText,
                metrics.intent == "accent" ? context.colors.accent : context.colors.border
            )
        }
        return (
            context.colors.surface,
            metrics.intent == "accent" ? context.colors.accent : context.colors.primaryText,
            metrics.intent == "accent" ? context.colors.accent : context.colors.border
        )
    }

    @ViewBuilder private var popover: some View {
        if node.children.count == 2 {
            let triggerNode = node.children[0]
            let contentNode = node.children[1]
            let canOpen = context.interactive && !context.answerStreaming
            let zh = staticSurfaceLanguage(context.rendererHints)?.lowercased().hasPrefix("zh") == true
            let explicitLabel = text(p, "label")
            let closeLabel = text(p, "closeLabel") ?? (zh ? "关闭" : "Close")
            let placement = (p["placement"] as? String) ?? "bottom"
            let arrowEdge: Edge = switch placement {
            case "top": .bottom
            case "start": .trailing
            case "end": .leading
            default: .top
            }
            let metrics = staticPopoverTriggerMetrics(
                variant: p["triggerVariant"] as? String,
                intent: p["triggerIntent"] as? String,
                size: p["triggerSize"] as? String,
                defaultMinHeight: minTouch
            )
            let triggerShape = RoundedRectangle(cornerRadius: 8)
            let palette = popoverTriggerPalette(metrics)
            let triggerContext = context.withTextColor(palette.foreground)
            Button {
                if canOpen { popoverPresented.toggle() }
            } label: {
                triggerContext.render(triggerNode)
                    .font(roleText(.labelLarge, buttonSize, metrics.fontSize, weight: 500).font)
                    .foregroundStyle(palette.foreground)
                    .padding(.horizontal, metrics.horizontalPadding)
                    .padding(.vertical, metrics.verticalPadding)
                    .frame(minHeight: metrics.minHeight)
                    .background(triggerShape.fill(palette.fill))
                    .overlay {
                        if let triggerBorder = palette.border {
                            triggerShape.stroke(triggerBorder, lineWidth: 1)
                        }
                    }
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!canOpen)
            .opacity(canOpen || !context.interactive ? 1 : 0.55)
            .accessibilityValue(popoverPresented ? (zh ? "已展开" : "Expanded") : (zh ? "已收起" : "Collapsed"))
            .accessibilityFocused($popoverTriggerAccessibilityFocused)
            .focused($popoverTriggerKeyboardFocused)
            .popover(isPresented: $popoverPresented, attachmentAnchor: .rect(.bounds), arrowEdge: arrowEdge) {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(alignment: .center, spacing: 8) {
                        if let explicitLabel {
                            Text(explicitLabel)
                                .font(fixedText(captionSize, 13, weight: 600).font)
                                .foregroundStyle(context.colors.primaryText)
                        }
                        Spacer(minLength: 0)
                        Button {
                            popoverPresented = false
                        } label: {
                            Group {
                                if let icon = LucideIcon("x", size: iconSize) {
                                    icon
                                } else {
                                    Image(systemName: "xmark")
                                }
                            }
                            .foregroundStyle(context.colors.secondaryText)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(closeLabel)
                    }
                    ViewThatFits(in: .vertical) {
                        context.render(contentNode)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .fixedSize(horizontal: false, vertical: true)
                        ScrollView {
                            context.render(contentNode)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .frame(height: 320)
                    }
                    .frame(maxHeight: 320, alignment: .topLeading)
                }
                .padding(14)
                .frame(minWidth: 220, idealWidth: 280, maxWidth: 320, alignment: .topLeading)
                .fixedSize(horizontal: false, vertical: true)
                .presentationCompactAdaptation(.popover)
            }
            .onChange(of: popoverPresented) { wasOpen, isOpen in
                if wasOpen && !isOpen {
                    popoverTriggerAccessibilityFocused = true
                    popoverTriggerKeyboardFocused = true
                }
            }
            .onChange(of: context.answerStreaming) { _, streaming in
                if streaming && popoverPresented { popoverPresented = false }
            }
        } else {
            Text("Content unavailable").font(.caption).foregroundStyle(context.colors.secondaryText)
        }
    }
    private var controlLabel: some View { fieldLabel(label) }

    /// Web `.lp-field-label` is 14px semibold in ink and marks a required field with a red
    /// asterisk (`.lp-field-label span`), which both natives used to draw in ink.
    private func fieldLabel(_ title: String, color: Color? = nil, strikethrough: Bool = false) -> some View {
        let resolvedColor = color ?? context.colors.primaryText
        return (Text(title).strikethrough(strikethrough, color: resolvedColor) + (staticRequiredShown(p)
            ? Text(staticRequiredMarkSeparator + "*").foregroundColor(context.colors.tone("danger"))
            : Text("")))
            .font(fixedText(fieldLabelSize, 14, weight: 600).font)
            .foregroundStyle(resolvedColor)
            .fixedSize(horizontal: false, vertical: true)
    }
    /// An `lp.image` that opens the viewer (`preview`) or runs its `tapAction`, on an interactive
    /// surface only; locked while the answer streams. Anything else draws the image as it is.
    @ViewBuilder private func tappableImage<Image: View>(alt: String, _ image: Image) -> some View {
        let action = node.actions["tapAction"] != nil
        if name == "lp.image", context.interactive, action || p["preview"] as? Bool == true {
            // The raw alt text, not the "Image" placeholder, so an image without one is named by its caption.
            let written = ((p["media"] ?? p["source"]) as? [String: Any]).flatMap { text($0, "alt") } ?? text(p, "alt") ?? ""
            StaticTappableImage(tap: action ? .action : .preview, alt: written, caption: text(p, "caption"), url: mediaURL(p),
                                images: context.images, loader: context.imageLoader,
                                enabled: action ? actionable : !context.answerStreaming,
                                reduceMotion: reduceMotion || appearance?.reducedMotion == true,
                                activate: { context.dispatchAction(node) }) { image }
        } else { image }
    }
    @ViewBuilder private var media: some View {
        let mediaObject = (p["media"] ?? p["source"] ?? p["image"]) as? [String: Any]
        let alt = text(mediaObject ?? [:], "alt") ?? text(p, "alt", "name", "label", "title") ?? "Image"
        let ratio = staticImageAspectRatio(p["ratio"] as? String)
        if name == "lp.media-frame", node.declaredActions.contains("tapAction") || node.actions["tapAction"] != nil {
            videoFrame
        } else if rowThumbnail, name == "lp.image" {
            // A composed row's thumbnail: a fixed square, cropped to fill, no caption. Without a
            // bitmap it is the same square in the placeholder colour, with no text inside.
            let side = StaticComposedRows.thumbnailSize
            Group {
                WidgetMediaImage(url: mediaURL(p), images: context.images, loader: context.imageLoader, alt: alt, thumbnail: true)
            }
            .frame(width: side, height: side).clipped().clipShape(RoundedRectangle(cornerRadius: CGFloat(radiusFor(.surface, 8, appearance))))
            .accessibilityElement(children: .ignore).accessibilityLabel(alt).accessibilityAddTraits(.isImage)
        } else if name == "lp.avatar", mediaURL(p) == nil {
            Text(String(alt.prefix(1)).uppercased()).font(.headline).frame(width: 40, height: 40).background(Color.secondary.opacity(0.12)).clipShape(Circle()).accessibilityLabel(alt)
        } else {
            // Web `.lp-figure`: the caption sits 8 below the media.
            VStack(alignment: .leading, spacing: 8) {
                if name == "lp.image", context.interactive, node.actions["tapAction"] == nil, p["preview"] as? Bool == true {
                    let written = ((p["media"] ?? p["source"]) as? [String: Any]).flatMap { text($0, "alt") } ?? text(p, "alt") ?? ""
                    StaticPreviewableMediaImage(
                        url: mediaURL(p),
                        images: context.images,
                        loader: context.imageLoader,
                        alt: alt,
                        writtenAlt: written,
                        caption: text(p, "caption"),
                        ratio: ratio,
                        cornerRadius: CGFloat(radiusFor(.surface, 8, appearance)),
                        enabled: !context.answerStreaming,
                        reduceMotion: reduceMotion || appearance?.reducedMotion == true
                    )
                } else {
                    tappableImage(alt: alt, Group {
                        WidgetMediaImage(url: mediaURL(p), images: context.images, loader: context.imageLoader, alt: alt, thumbnail: false)
                    }.aspectRatio(name == "lp.avatar" ? 1 : ratio, contentMode: .fit).frame(maxWidth: name == "lp.avatar" ? 40 : .infinity).clipped().clipShape(RoundedRectangle(cornerRadius: name == "lp.avatar" ? 20 : CGFloat(radiusFor(.surface, 8, appearance)))))
                }
                if name == "lp.media-frame", let title = text(p, "title") { Text(title).font(.caption).foregroundStyle(.secondary) }
                // `lp.image.caption` uses the caption role (12 / 500, muted), like Web's figcaption.
                if name == "lp.image", let caption = text(p, "caption") {
                    Text(caption).font(labelText.font).foregroundStyle(context.colors.secondaryText)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    @ViewBuilder private var videoFrame: some View {
        if let title = validDisplayText(text(p, "title"), maxLen: 200) {
            let action = context.action(node)
            let play = action.map { $0.kind == .event && $0.name == "playVideo"
                && validStableId($0.payload["id"] as? String) != nil && context.hostAccepts($0) } == true
            let url = validLinkUrl(text(p, "fallbackUrl"))
            let zh = staticIsChineseLanguage(staticSurfaceLanguage(context.rendererHints))
            let label = play ? (zh ? "播放" : "Play") : (zh ? "打开" : "Open")
            let disabled = !context.interactive || context.answerStreaming || (play && context.actionBlocked(node))
            VStack(alignment: .leading, spacing: 8) {
                Group {
                    if let poster = validImageUrl(text(p, "media")) {
                        WidgetMediaImage(url: poster, images: context.images, loader: context.imageLoader, alt: "", thumbnail: true)
                    } else {
                        context.colors.mutedSurface
                    }
                }
                .aspectRatio(16.0 / 9.0, contentMode: .fit)
                .frame(maxWidth: .infinity)
                .clipShape(RoundedRectangle(cornerRadius: CGFloat(radiusFor(.surface, 8, appearance))))
                .accessibilityHidden(true)
                Text(title).font(labelText.font).foregroundStyle(context.colors.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
                if play || url != nil {
                    Button {
                        if play { context.dispatchAction(node) }
                        else if let url { context.openUrlDirect(node, actionKey: "fallbackUrl", urlString: url) }
                    } label: {
                        HStack(spacing: 7) {
                            labelIcon(play ? "play" : "external-link")
                            Text(label).font(buttonText.font)
                        }
                        .padding(.horizontal, 16).padding(.vertical, 10)
                        .frame(maxWidth: .infinity, minHeight: minTouch)
                        .foregroundStyle(context.colors.primaryText)
                        .overlay { RoundedRectangle(cornerRadius: 7).stroke(context.colors.border) }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(label) \(title)")
                    .disabled(disabled)
                    .opacity(disabled ? 0.55 : 1)
                }
            }
        }
    }
}
/// Positions all slider ticks proportionally under the track.
@available(iOS 18.0, *)
private struct StaticSliderTicksLayout: Layout {
    let fractions: [Double]

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxHeight = subviews.map { $0.sizeThatFits(.unspecified).height }.max() ?? 0
        return CGSize(width: proposal.width ?? 0, height: maxHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (index, subview) in subviews.enumerated() {
            guard index < fractions.count else { continue }
            let size = subview.sizeThatFits(.unspecified)
            let rawX = bounds.width * fractions[index] - size.width / 2
            let clampedX = min(max(0, rawX), max(0, bounds.width - size.width))
            subview.place(at: CGPoint(x: bounds.minX + clampedX, y: bounds.minY), proposal: ProposedViewSize(size))
        }
    }
}

/// Positions only non-overlapping slider mark labels (all when wide; endpoints + active when narrow).
@available(iOS 18.0, *)
private struct StaticSliderMarkLabelsLayout: Layout {
    let marks: [StaticSliderMark]
    let currentValue: Double
    let gap: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let widths = subviews.enumerated().map { index, subview in
            index < marks.count && marks[index].label != nil ? Double(subview.sizeThatFits(.unspecified).width) : 0
        }
        let containerWidth = Double(proposal.width ?? 0)
        let placement = selectVisibleSliderMarkLabels(
            marks: marks,
            labelWidths: widths,
            containerWidth: containerWidth,
            gap: Double(gap),
            currentValue: currentValue
        )
        let maxHeight = placement.visible.compactMap { index -> CGFloat? in
            guard index < subviews.count else { return nil }
            return subviews[index].sizeThatFits(.unspecified).height
        }.max() ?? 0
        return CGSize(width: proposal.width ?? 0, height: maxHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let sizes = subviews.map { $0.sizeThatFits(.unspecified) }
        let widths = sizes.enumerated().map { index, size in
            index < marks.count && marks[index].label != nil ? Double(size.width) : 0
        }
        let placement = selectVisibleSliderMarkLabels(
            marks: marks,
            labelWidths: widths,
            containerWidth: Double(bounds.width),
            gap: Double(gap),
            currentValue: currentValue
        )
        for (index, subview) in subviews.enumerated() {
            guard placement.visible.contains(index), let left = placement.lefts[index] else {
                subview.place(at: CGPoint(x: bounds.minX, y: bounds.minY), proposal: ProposedViewSize(width: 0, height: 0))
                continue
            }
            subview.place(
                at: CGPoint(x: bounds.minX + CGFloat(left), y: bounds.minY),
                proposal: ProposedViewSize(sizes[index])
            )
        }
    }
}

@available(iOS 18.0, *)
private struct StaticSliderMarksRow: View {
    let marks: [StaticSliderMark]
    let currentValue: Double
    let labelFont: Font
    let activeColor: Color
    let mutedColor: Color
    let tickColor: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            StaticSliderTicksLayout(fractions: marks.map(\.fraction)) {
                ForEach(Array(marks.enumerated()), id: \.offset) { _, mark in
                    let active = abs(mark.value - currentValue) <= 1e-9
                    Rectangle()
                        .fill(active ? activeColor : tickColor)
                        .frame(width: 1, height: 4)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if marks.contains(where: { $0.label != nil }) {
                StaticSliderMarkLabelsLayout(marks: marks, currentValue: currentValue) {
                    ForEach(Array(marks.enumerated()), id: \.offset) { _, mark in
                        let active = abs(mark.value - currentValue) <= 1e-9
                        if let label = mark.label {
                            Text(label)
                                .font(labelFont)
                                .fontWeight(active ? .semibold : .medium)
                                .foregroundStyle(active ? activeColor : mutedColor)
                                .lineLimit(1)
                                .clipped()
                        } else {
                            Color.clear.frame(width: 0, height: 0)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .accessibilityHidden(true)
    }
}

/// Shares one resolved image between an `lp.image` thumbnail and its full-screen preview viewer,
/// so Host-rejected or failed images never open the preview modal.
@available(iOS 18.0, *)
@MainActor private struct StaticPreviewableMediaImage: View {
    let url: String?
    let images: [String: UIImage]
    let loader: (any WidgetImageLoader)?
    let alt: String
    let writtenAlt: String
    let caption: String?
    let ratio: CGFloat
    let cornerRadius: CGFloat
    let enabled: Bool
    let reduceMotion: Bool
    @State private var resolvedImage: UIImage?

    var body: some View {
        let canPreview = validImageUrl(url) != nil && (resolvedImage != nil || loader == nil)
        StaticTappableImage(
            tap: .preview,
            alt: writtenAlt,
            caption: caption,
            url: url,
            images: images,
            loader: loader,
            resolvedImage: resolvedImage,
            enabled: enabled && canPreview,
            reduceMotion: reduceMotion,
            activate: {}
        ) {
            WidgetMediaImage(
                url: url,
                images: images,
                loader: loader,
                alt: alt,
                thumbnail: false,
                onResolved: { resolvedImage = $0 }
            )
            .aspectRatio(ratio, contentMode: .fit)
            .frame(maxWidth: .infinity)
            .clipped()
            .clipShape(RoundedRectangle(cornerRadius: cornerRadius))
        }
    }
}

/// Geometry is reserved by the caller, independently of download progress.
@available(iOS 18.0, *)
struct WidgetMediaImage: View {
    let url: String?
    let images: [String: UIImage]
    let loader: (any WidgetImageLoader)?
    let alt: String
    let thumbnail: Bool
    /// The whole image inside the frame (the image viewer), rather than cropped to fill it.
    var fit = false
    var onResolved: ((UIImage?) -> Void)? = nil
    @Environment(\.displayScale) private var scale
    @State private var loaded: UIImage?
    @State private var loadedURLKey: String?
    @State private var completedKey: String?

    var body: some View {
        GeometryReader { geometry in
            let pixels = CGSize(width: ceil(geometry.size.width * scale), height: ceil(geometry.size.height * scale))
            let trimmed = url?.trimmingCharacters(in: .whitespacesAndNewlines)
            let safeUrl = validImageUrl(trimmed)
            let urlKey = "\(safeUrl ?? "")|\(loader.map { String(describing: ObjectIdentifier($0)) } ?? "")"
            let supplied = trimmed.flatMap { isExecutableUrl($0) ? nil : images[$0] }
            let requestKey = "\(urlKey)|\(pixels.width)|\(pixels.height)|\(supplied != nil)"
            let remoteURL = safeUrl.flatMap(URL.init(string:))
            let canLoad = loader != nil && remoteURL != nil
            let loading = supplied == nil && canLoad && completedKey != requestKey
            let resolved = supplied ?? (loadedURLKey == urlKey ? loaded : nil)
            Group {
                if let image = resolved {
                    Image(uiImage: image).resizable().aspectRatio(contentMode: fit ? .fit : .fill).accessibilityLabel(alt)
                } else {
                    ZStack {
                        Color.secondary.opacity(0.08)
                        if !thumbnail && !loading { Text("Image unavailable: \(alt)").font(.caption).padding(10) }
                    }
                }
            }
            .frame(width: geometry.size.width, height: geometry.size.height).clipped()
            .onChange(of: resolved) { _, next in
                onResolved?(next)
            }
            .onAppear {
                onResolved?(resolved)
            }
            .task(id: requestKey) {
                guard supplied == nil else {
                    onResolved?(supplied)
                    return
                }
                guard let safeUrl, let target = URL(string: safeUrl), let loader,
                      pixels.width > 0, pixels.height > 0 else {
                    if loadedURLKey != urlKey { loaded = nil }
                    onResolved?(nil)
                    return
                }
                let image = await loader.loadImage(url: target, pixelSize: pixels)
                guard !Task.isCancelled else { return }
                loaded = image
                loadedURLKey = urlKey
                completedKey = requestKey
                onResolved?(image)
            }
        }
    }
}

/// A fixed child of a composed row keeps its natural width and never shrinks, so its text never
/// breaks. Its own descendants lay out as usual inside that width.
@available(iOS 18.0, *)
private struct StaticRowFixedWidth: ViewModifier {
    let fixed: Bool
    @ViewBuilder func body(content: Content) -> some View {
        if fixed { content.environment(\.lpRowFixed, false).fixedSize(horizontal: true, vertical: false) } else { content }
    }
}
/// R7: a tappable composed row is one control. The whole row is the target; VoiceOver reads it
/// as one button named by the row's own content in order, with no label of its own. A heading
/// inside does not make the row a heading too (Web's `role="button"` drops it the same way).
/// It is not enabled while its action is blocked, and dims only while that action is under way.
/// While pending, VoiceOver hears the progress message the row does not draw: announced when it
/// starts and kept as the row's value. Every other node passes through unchanged.
@available(iOS 18.0, *)
private struct StaticRowTap: ViewModifier {
    let tappable: Bool
    let running: Bool
    let actionable: Bool
    let progressMessage: String?
    let activate: () -> Void
    @ViewBuilder func body(content: Content) -> some View {
        if tappable {
            content
                .opacity(running ? StaticComposedRows.runningOpacity : 1)
                .contentShape(Rectangle())
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isButton)
                .accessibilityRemoveTraits(.isHeader)
                .accessibilityValue(progressMessage ?? "", isEnabled: progressMessage != nil)
                .accessibilityAction { if actionable { activate() } }
                .onTapGesture { if actionable { activate() } }
                .disabled(!actionable)
                .onChange(of: progressMessage) { _, message in
                    if let message { AccessibilityNotification.Announcement(message).post() }
                }
        } else { content }
    }
}
/// A checkbox is a system switch; a filled theme draws it as a filled check box instead, as Web and
/// Compose do under `data-fields="filled"`. Without such a theme the switch is unchanged.
@available(iOS 18.0, *)
private struct StaticToggleShape: ViewModifier {
    let appearance: ResolvedAppearance?
    let surface: Color
    @ViewBuilder func body(content: Content) -> some View {
        if let appearance, appearance.filledFields {
            content.toggleStyle(FilledCheckToggleStyle(appearance: appearance, surface: surface))
        } else { content }
    }
}
/// Adds a VoiceOver hint only when there is one, so other elements keep an unchanged tree.
@available(iOS 18.0, *)
private struct StaticAccessibilityHint: ViewModifier {
    let hint: String?
    @ViewBuilder func body(content: Content) -> some View {
        if let hint { content.accessibilityHint(hint) } else { content }
    }
}
private extension StaticKeyboardKind {
    var uiKeyboardType: UIKeyboardType {
        switch self {
        case .standard: return .default
        case .emailAddress: return .emailAddress
        case .url: return .URL
        case .numbersAndPunctuation: return .numbersAndPunctuation
        }
    }
}

private extension StaticTextContent {
    var uiTextContentType: UITextContentType {
        switch self {
        case .emailAddress: return .emailAddress
        case .url: return .URL
        case .telephoneNumber: return .telephoneNumber
        }
    }
}

private extension StaticCapitalization {
    var textInputAutocapitalization: TextInputAutocapitalization {
        switch self {
        case .sentences: return .sentences
        case .never: return .never
        case .characters: return .characters
        }
    }
}
#endif
