#if canImport(UIKit)
import SwiftUI
import UIKit
import LittlePressContracts

public enum WidgetThemeMode { case bundle, system, light, dark }

/// Merges Host extensions into one registry, refusing anything that would shadow a built-in
/// component (Foundation or the built-in Atlas compositions).
///
/// A Host that could replace a Foundation component could change what a validated surface
/// means after it passed validation, so a collision is a programming error rather than a
/// last-one-wins merge.
@available(iOS 18.0, *)
@MainActor
func mergeStaticExtensions(_ extensions: [[String: StaticComponentBuilder]]) throws -> [String: StaticComponentBuilder] {
    var merged: [String: StaticComponentBuilder] = [:]
    for extensionSet in extensions {
        for name in extensionSet.keys.sorted() {
            guard !foundationStaticComponents.contains(name), foundationAliases[name] == nil else {
                throw StaticSurfaceError(message: "Extension cannot replace Foundation component \(name)")
            }
            guard !atlasStaticComponents.contains(name) else {
                throw StaticSurfaceError(message: "Extension cannot replace built-in Atlas component \(name)")
            }
            guard merged[name] == nil else {
                throw StaticSurfaceError(message: "Duplicate extension component \(name)")
            }
            merged[name] = extensionSet[name]
        }
    }
    return merged
}

/// Interactive, native SwiftUI entry for a validated LittlePress Widget bundle.
///
/// The renderer owns draft input state at the surface boundary and resets it when
/// `bundleJson` changes. `onInputChange` observes validated edits. `actionHandler` receives typed
/// invocations with resolved context, but this view never performs Host navigation, purchases,
/// tool calls or any other business work.
///
/// A Host injects private components with `extensions` and chooses light, dark, system or
/// artifact-owned appearance with `themeMode`. Inside `.littlePressAppearance(…)` the Widget draws
/// with the Host's theme and display settings instead of the neutral palette, and `.bundle` follows
/// the appearance's colour mode rather than the message's. The Widget measures at its natural height;
/// the Host owns page scrolling.
///
/// `saveFile` receives each `LPDownload_Default` file (sanitised name, MIME type, bytes) and reports
/// `.saved` or `.cancelled`, or throws. Without it, iOS offers the file in the system share sheet.
@available(iOS 18.0, *)
@MainActor public struct LittlePressWidgetSurface: View {
    private enum Source { case bundle(String), stream(LittlePressSurfaceStream) }
    private let source: Source
    private let extensions: [[String: StaticComponentBuilder]]
    private let imageLoader: (any WidgetImageLoader)?
    private let images: [String: UIImage]
    private let themeMode: WidgetThemeMode
    private let actionHandler: (any WidgetActionHandler)?
    private let onInputChange: (WidgetInputChange) -> Void
    private let aegisBlockBuilder: StaticAegisBlockBuilder?
    private let saveFile: LittlePressFileSaver?
    private let mapBuilder: StaticMapBuilder?
    private let isOffline: Bool

    public init(
        bundleJson: String,
        extensions: [[String: StaticComponentBuilder]] = [],
        images: [String: UIImage] = [:],
        themeMode: WidgetThemeMode = .bundle,
        actionHandler: (any WidgetActionHandler)? = nil,
        onInputChange: @escaping (WidgetInputChange) -> Void = { _ in },
        imageLoader: (any WidgetImageLoader)? = nil,
        aegisBlockBuilder: StaticAegisBlockBuilder? = nil,
        saveFile: LittlePressFileSaver? = nil,
        mapBuilder: StaticMapBuilder? = nil,
        isOffline: Bool = false
    ) {
        self.source = .bundle(bundleJson)
        self.extensions = extensions
        self.imageLoader = imageLoader
        self.images = images
        self.themeMode = themeMode
        self.actionHandler = actionHandler
        self.onInputChange = onInputChange
        self.aegisBlockBuilder = aegisBlockBuilder
        self.saveFile = saveFile
        self.mapBuilder = mapBuilder
        self.isOffline = isOffline
    }

    /// The same Widget, driven by a `LittlePressSurfaceStream`: the Host hands the stream one
    /// snapshot, then only the updates. Nothing is drawn before the first snapshot. The surface
    /// keeps its action session and component state across updates, and across snapshots of the
    /// same surface.
    public init(
        stream: LittlePressSurfaceStream,
        extensions: [[String: StaticComponentBuilder]] = [],
        images: [String: UIImage] = [:],
        themeMode: WidgetThemeMode = .bundle,
        actionHandler: (any WidgetActionHandler)? = nil,
        onInputChange: @escaping (WidgetInputChange) -> Void = { _ in },
        imageLoader: (any WidgetImageLoader)? = nil,
        aegisBlockBuilder: StaticAegisBlockBuilder? = nil,
        saveFile: LittlePressFileSaver? = nil,
        mapBuilder: StaticMapBuilder? = nil,
        isOffline: Bool = false
    ) {
        self.source = .stream(stream)
        self.extensions = extensions
        self.imageLoader = imageLoader
        self.images = images
        self.themeMode = themeMode
        self.actionHandler = actionHandler
        self.onInputChange = onInputChange
        self.aegisBlockBuilder = aegisBlockBuilder
        self.saveFile = saveFile
        self.mapBuilder = mapBuilder
        self.isOffline = isOffline
    }

    @State private var identities = WidgetIdentityTracker()

    public var body: some View {
        switch source {
        case .bundle(let bundleJson):
            // Identity by bundle keeps draft input from leaking into the next Widget; a streamed answer
            // keeps one identity until it is done (see `widgetSurfaceIdentity`).
            let current = identities.resolve(bundleJson)
            content(change: bundleJson, decoded: current.decoded).id(current.identity.key)
        case .stream(let stream):
            StreamedWidget(stream: stream) { shown, revision in
                content(change: "\(revision)", decoded: .success(shown)).id(shown.surfaceId)
            }
        }
    }

    private func content(change: String, decoded: Result<WidgetSurfaceState, Error>) -> WidgetContent {
        WidgetContent(
            change: change,
            decoded: decoded,
            extensions: extensions,
            imageLoader: imageLoader,
            images: images,
            themeMode: themeMode,
            actionHandler: actionHandler,
            onInputChange: onInputChange,
            aegisBlockBuilder: aegisBlockBuilder,
            saveFile: saveFile,
            mapBuilder: mapBuilder,
            isOffline: isOffline
        )
    }
}

/// Redraws when the stream shows a new revision; draws nothing before its first snapshot.
@available(iOS 18.0, *)
@MainActor private struct StreamedWidget<Content: View>: View {
    @ObservedObject var stream: LittlePressSurfaceStream
    @ViewBuilder let content: (WidgetSurfaceState, Int64) -> Content

    var body: some View {
        if let shown = stream.shown, let revision = stream.revision { content(shown, revision) }
    }
}

/// Decodes each bundle once and remembers the last identity, across body evaluations.
@MainActor final class WidgetIdentityTracker {
    private var bundle: String?
    private(set) var identity: WidgetIdentity?
    private var decoded: Result<WidgetSurfaceState, Error>?

    func resolve(_ bundleJson: String) -> (identity: WidgetIdentity, decoded: Result<WidgetSurfaceState, Error>) {
        if bundle != bundleJson || identity == nil || decoded == nil {
            let result = Result { try WidgetSurfaceDecoder.decode(Data(bundleJson.utf8), fieldCheck: staticCalculationFieldCheck) }
            identity = widgetSurfaceIdentity(previous: identity, bundleJson: bundleJson, next: try? result.get())
            decoded = result
            bundle = bundleJson
        }
        return (identity!, decoded!)
    }
}

@available(iOS 18.0, *)
@MainActor private struct WidgetContent: View {
    /// Changes with each bundle, or each revision of a stream: the state below starts over.
    let change: String
    let decoded: Result<WidgetSurfaceState, Error>
    let extensions: [[String: StaticComponentBuilder]]
    let imageLoader: (any WidgetImageLoader)?
    let images: [String: UIImage]
    let themeMode: WidgetThemeMode
    let actionHandler: (any WidgetActionHandler)?
    let onInputChange: (WidgetInputChange) -> Void
    let aegisBlockBuilder: StaticAegisBlockBuilder?
    let saveFile: LittlePressFileSaver?
    let mapBuilder: StaticMapBuilder?
    let isOffline: Bool

    @Environment(\.colorScheme) private var systemColorScheme
    @Environment(\.lpAppearanceSettings) private var hostAppearance
    @StateObject private var actionSession = WidgetActionSession()
    @State private var loaded: Result<WidgetSurfaceState, Error>?
    @State private var merged: [String: StaticComponentBuilder] = [:]

    var body: some View {
        Group {
            switch loaded {
            case .success(let widget):
                content(widget)
            case .failure(let error):
                // A Host embedding a server-supplied bundle should see a refusal, not a crash.
                WidgetUnavailable(message: (error as? StaticSurfaceError)?.message ?? "\(error)")
            case nil:
                Color.clear.frame(height: 0)
            }
        }
        // Temporary disappearance does not cancel a business operation or release its lock.
        // The parent's bundle identity creates a different StateObject for a new artifact.
        .onAppear(perform: load)
        // A streamed answer keeps this view: each longer bundle or update replaces the tree in place.
        .onChange(of: change) { _, _ in loaded = nil; load() }
    }

    private func load() {
        guard loaded == nil else { return }
        loaded = Result {
            merged = try mergeStaticExtensions(extensions)
            return try decoded.get()
        }
    }

    /// The Widget's own colour mode. With a Host appearance the message's mode is ignored: `.bundle`
    /// defers to the appearance (nil).
    private func darkTheme(_ widget: WidgetSurfaceState) -> Bool? {
        switch themeMode {
        case .light: return false
        case .dark: return true
        case .system: return systemColorScheme == .dark
        case .bundle:
            if hostAppearance != nil { return nil }
            switch widget.surface.rendererHints["mode"] as? String {
            case "light": return false
            case "dark": return true
            default: return systemColorScheme == .dark
            }
        }
    }

    @ViewBuilder private func content(_ widget: WidgetSurfaceState) -> some View {
        let dark = darkTheme(widget)
        StaticSurfaceView(
            surface: widget.surface,
            // Merged on every update, so renderers that capture the parent's state stay current;
            // `load()` keeps the first merge's collision error, which refuses the surface.
            extensions: (try? mergeStaticExtensions(extensions)) ?? merged,
            images: images,
            isDarkTheme: dark,
            surfaceId: widget.surfaceId,
            actionSession: actionSession,
            actionHandler: actionHandler,
            onInputChange: { change in
                if case .success(let current) = loaded,
                   let next = try? current.update(valuePath: change.valuePath, value: change.value) {
                    loaded = .success(next)
                }
                onInputChange(change)
            },
            interactive: true,
            imageLoader: imageLoader,
            answerStreaming: widget.answerState == "streaming",
            onLocalToggle: { path in
                guard case .success(let current) = loaded,
                      let next = try? current.toggleLocalFlag(path: path) else { return false }
                loaded = .success(next)
                return true
            },
            onLocalSetValue: { path, value in
                guard case .success(let current) = loaded,
                      let next = try? current.setLocalValue(path: path, value: value) else { return false }
                loaded = .success(next)
                return true
            },
            onCopyText: { text in
                UIPasteboard.general.string = text
            },
            aegisBlockBuilder: aegisBlockBuilder,
            saveFile: saveFile,
            platformSavesFiles: DownloadShareSheet.isAvailable,
            mapBuilder: mapBuilder,
            isOffline: isOffline
        )
    }
}

@available(iOS 18.0, *)
private struct WidgetUnavailable: View {
    let message: String
    var body: some View {
        Text(message)
            .font(.footnote)
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(12)
            .accessibilityLabel("Widget unavailable: \(message)")
    }
}
#endif
