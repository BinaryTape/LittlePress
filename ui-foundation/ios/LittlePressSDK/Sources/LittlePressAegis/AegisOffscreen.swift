#if os(iOS)
import Foundation
import LittlePressContracts
import UIKit

/// Programs off the screen, of either runtime (`aegis-quickjs-ui` and `aegis-quickjs-2d`), counted
/// across the whole app to bound WebKit memory.
/// A program is off the screen while its `AegisSurface` is not visible (for example, scrolled out
/// of a `LazyVStack`, `List` or `UICollectionView`).
///
/// The `keep` programs that left the screen most recently stay paused as they were. When one more
/// leaves, the earliest leaver is released, and so is any that stays off the screen for `keepMs`.
/// One that leaves before it has drawn its first frame is released at once and takes no place.
/// All offscreen programs are released when the app enters the background or receives a memory
/// warning; programs currently on screen are untouched.
///
/// Released means its `WKWebView` is destroyed. When the surface returns, the program starts over
/// from the Host's latest state: what it held itself is gone. Until the restart draws, the surface
/// keeps its previous height and shows a snapshot of its last frame when one could be captured
/// (3D, a 2D canvas or other accelerated content may not come through; a single-colour snapshot is
/// dropped and the area stays empty at the same height). A 2D program restarts at the same height
/// from the Host's state like a UI one. A program that failed or fell back is not counted. A
/// program starts only when its `AegisSurface` appears (or on an explicit `start()`), never when
/// its controller is created.
@available(iOS 18.0, *) @MainActor
public enum AegisOffscreen {
    // 1, as on Android: with 3 kept, a list of 3D programs ran out of WebView tile memory on a
    // Pixel 5. The page pool (`AegisPrewarm.poolSize`) keeps a released program's restart quick.
    public static let defaultKeep: Int = 1
    public static let defaultKeepMs: Int = 5 * 60_000

    private final class Box {
        weak var controller: AegisController?
        init(_ controller: AegisController) { self.controller = controller }
    }

    private static var order = AegisOffscreenOrder<ObjectIdentifier>()
    private static var boxes: [ObjectIdentifier: Box] = [:]
    private static var expiryTask: Task<Void, Never>?
    private static var observers: [NSObjectProtocol] = []
    static var clock: AegisClock = .system

    /// How many programs that left the screen most recently stay paused.
    /// Must be 0 or more; default is 1 (matching Android's `AegisOffscreen.keep`).
    public static var keep: Int = defaultKeep {
        didSet {
            precondition(keep >= 0, "keep must be 0 or more")
            settle()
        }
    }

    /// How long, in milliseconds, a program may stay off the screen before it is released anyway.
    /// Must be 0 or more; `Int.max` keeps them without a time limit. Default is 5 minutes.
    public static var keepMs: Int = defaultKeepMs {
        didSet {
            precondition(keepMs >= 0, "keepMs must be 0 or more")
            settle()
        }
    }

    /// Release every program currently off the screen.
    public static func releaseAll() {
        expiryTask?.cancel()
        expiryTask = nil
        let ids = order.drain()
        for id in ids {
            let controller = boxes.removeValue(forKey: id)?.controller
            controller?.releaseOffscreen(forGood: false)
        }
        settle()
    }

    /// The controller's surface left the screen. Releases for the controller leaving right now run
    /// on the next main-actor turn so view hierarchy teardown finishes first.
    static func left(_ controller: AegisController, drawn: Bool) {
        listen()
        let id = ObjectIdentifier(controller)
        if !drawn {
            order.returned(id)
            boxes.removeValue(forKey: id)
            Task { @MainActor [weak controller] in
                controller?.releaseOffscreen(forGood: false)
            }
            return
        }
        pruneDead()
        let now = nowMs()
        boxes[id] = Box(controller)
        order.left(id, at: now)
        let due = order.due(keep: keep, keepMs: effectiveKeepMs(), now: now)
        for dueId in due {
            let target = boxes.removeValue(forKey: dueId)?.controller
            if dueId == id {
                Task { @MainActor [weak target] in
                    target?.releaseOffscreen(forGood: false)
                }
            } else {
                target?.releaseOffscreen(forGood: false)
            }
        }
        armExpiry(now: now)
    }

    static func returned(_ controller: AegisController) {
        let id = ObjectIdentifier(controller)
        boxes.removeValue(forKey: id)
        if order.returned(id) {
            settle()
        }
    }

    static func settle() {
        expiryTask?.cancel()
        expiryTask = nil
        pruneDead()
        let now = nowMs()
        let due = order.due(keep: keep, keepMs: effectiveKeepMs(), now: now)
        for dueId in due {
            let target = boxes.removeValue(forKey: dueId)?.controller
            target?.releaseOffscreen(forGood: false)
        }
        armExpiry(now: now)
    }

    private static func pruneDead() {
        let dead = order.removeAll { boxes[$0]?.controller == nil }
        for id in dead { boxes.removeValue(forKey: id) }
    }

    private static func effectiveKeepMs() -> UInt64 {
        keepMs == Int.max ? UInt64.max : UInt64(max(keepMs, 0))
    }

    private static func nowMs() -> UInt64 {
        clock.now() / 1_000_000
    }

    private static func armExpiry(now: UInt64) {
        expiryTask?.cancel()
        expiryTask = nil
        guard let nextDeadlineMs = order.nextDue(keepMs: effectiveKeepMs()) else { return }
        let waitMs = nextDeadlineMs > now ? nextDeadlineMs - now : 0
        let waitNs = waitMs.multipliedReportingOverflow(by: 1_000_000).overflow ? UInt64.max : waitMs * 1_000_000
        let activeClock = clock
        expiryTask = Task { @MainActor in
            await activeClock.sleep(waitNs)
            guard !Task.isCancelled else { return }
            settle()
        }
    }

    private static func listen() {
        guard observers.isEmpty else { return }
        let center = NotificationCenter.default
        observers.append(center.addObserver(
            forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
        ) { _ in
            MainActor.assumeIsolated { releaseAll() }
        })
        observers.append(center.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: .main
        ) { _ in
            MainActor.assumeIsolated { releaseAll() }
        })
    }

#if DEBUG
    static var trackedCountForTesting: Int {
        pruneDead()
        return order.count
    }

    static func resetForTesting(clock: AegisClock = .system) {
        expiryTask?.cancel()
        expiryTask = nil
        _ = order.drain()
        boxes.removeAll()
        self.clock = clock
        keep = defaultKeep
        keepMs = defaultKeepMs
    }
#endif
}

/// One `AegisController` per Host key, for scrollable lists that discard offscreen views (such as
/// SwiftUI `LazyVStack`, `List`, or UIKit `UICollectionView`). Mirrors Android's `AegisViewStore`.
///
/// A program that scrolls back while `AegisOffscreen` still keeps it returns the same controller
/// and `WKWebView` with its in-memory state intact; one that was released restarts in the same
/// controller at its previous height. Of released controllers this store keeps the 8 most recently
/// released; older ones are disposed and only their height is remembered so a newly created
/// controller for that key takes the same height in the list while restarting.
///
/// A program `AegisOffscreen` does not keep (one that failed or fell back) is stopped once offscreen and counts as released the same way; when shown again,
/// it starts over.
///
/// Create one store per conversation screen, keep it alive for the screen's lifetime, and call
/// `clear()` when the screen closes:
/// ```swift
/// @State private var store = AegisViewStore()
/// // Inside LazyVStack / List:
/// AegisSurface(store: store, key: message.id, configuration: configuration)
/// // On screen close:
/// .onDisappear { store.clear() }
/// ```
@available(iOS 18.0, *) @MainActor
public final class AegisViewStore: ObservableObject {
    private static let keepReleased = 8

    @MainActor
    private final class Entry {
        let controller: AegisController
        let artifactBytes: Data
        let policy: AegisHostPolicy
        let allowedOpenURLOrigins: Set<String>
        let autoHeight: Bool
        let maxContentHeight: CGFloat
        let hasImageAccess: Bool
        let allowedImageKeys: Set<String>?
        let imageScope: AnyHashable?
        let hasImageSaveAccess: Bool
        let imageSaveScope: AnyHashable?
        let sceneScripts: Bool
        var appearance: AegisAppearance?

        init(controller: AegisController, configuration: AegisConfiguration) {
            self.controller = controller
            self.artifactBytes = configuration.artifactBytes
            self.policy = configuration.policy
            self.allowedOpenURLOrigins = configuration.allowedOpenURLOrigins
            self.autoHeight = configuration.autoHeight
            self.maxContentHeight = configuration.maxContentHeight
            self.hasImageAccess = configuration.imageAccess != nil
            self.allowedImageKeys = configuration.imageAccess?.allowedKeys
            self.imageScope = configuration.imageAccess?.scope
            self.hasImageSaveAccess = configuration.imageSaveAccess != nil
            self.imageSaveScope = configuration.imageSaveAccess?.scope
            self.sceneScripts = configuration.sceneScripts
            self.appearance = configuration.appearance
        }

        func matches(_ next: AegisConfiguration) -> Bool {
            !controller.isDisposed &&
                artifactBytes == next.artifactBytes &&
                policy == next.policy &&
                allowedOpenURLOrigins == next.allowedOpenURLOrigins &&
                autoHeight == next.autoHeight &&
                maxContentHeight == next.maxContentHeight &&
                hasImageAccess == (next.imageAccess != nil) &&
                allowedImageKeys == next.imageAccess?.allowedKeys &&
                imageScope == next.imageAccess?.scope &&
                hasImageSaveAccess == (next.imageSaveAccess != nil) &&
                imageSaveScope == next.imageSaveAccess?.scope &&
                sceneScripts == next.sceneScripts &&
                (next.appearance?.isValid ?? true)
        }
    }

    private var entries: [AnyHashable: Entry] = [:]
    private var released = AegisOffscreenOrder<AnyHashable>()
    private var heights: [AnyHashable: CGFloat] = [:]
    private var syncSequence: Int = 0

    public init() {}

    /// Returns the controller for `key`.
    ///
    /// A kept controller is reused when it has not been disposed and its artifact bytes, policy,
    /// allowed link origins, `autoHeight`, `maxContentHeight`, image access and `sceneScripts` match
    /// `configuration`. When only `appearance` changed (and is valid), the kept program receives the
    /// new appearance and redraws in place without restarting; when `initialState` has a newer
    /// revision, `updateState` delivers it. Otherwise the old controller is disposed and a fresh one
    /// is created.
    ///
    /// Note: on a cache hit, Host callbacks (`actions`, `setOutput`, `openURL`, `confirmAction`,
    /// `onReport`, `onModuleFailure`, `onStatus`) remain bound to the configuration that first
    /// created the controller. If the Host replaces its conversation or action handler, use a new
    /// `key` or call `clear()` so callbacks are not routed to the previous handler.
    public func controller(for key: AnyHashable, configuration: AegisConfiguration) -> AegisController {
        resolveController(for: key, configuration: configuration, applyInPlaceUpdates: true).controller
    }

    struct ResolvedEntry {
        let controller: AegisController
        let needsAppearanceUpdate: Bool
        let needsStateUpdate: Bool
        let syncToken: Int
        let replacedController: AegisController?
    }

    /// Internal lookup used by `AegisSurface(store:key:configuration:)` so SwiftUI `View.init`
    /// never mutates `@Published` properties on an already-observed controller mid-render.
    func resolveController(
        for key: AnyHashable,
        configuration: AegisConfiguration,
        applyInPlaceUpdates: Bool
    ) -> ResolvedEntry {
        var replacedController: AegisController?
        if let kept = entries[key] {
            if kept.matches(configuration) {
                released.returned(key)
                let appearanceChanged = kept.appearance != configuration.appearance
                let stateNewer = configuration.initialState.revision > kept.controller.currentRevision
                if applyInPlaceUpdates {
                    if appearanceChanged {
                        kept.controller.updateAppearance(configuration.appearance)
                        kept.appearance = configuration.appearance
                    }
                    if stateNewer {
                        kept.controller.updateState(configuration.initialState)
                    }
                    return ResolvedEntry(
                        controller: kept.controller,
                        needsAppearanceUpdate: false,
                        needsStateUpdate: false,
                        syncToken: 0,
                        replacedController: nil
                    )
                }
                let token: Int
                if appearanceChanged || stateNewer {
                    syncSequence &+= 1
                    token = syncSequence
                } else {
                    token = 0
                }
                return ResolvedEntry(
                    controller: kept.controller,
                    needsAppearanceUpdate: appearanceChanged,
                    needsStateUpdate: stateNewer,
                    syncToken: token,
                    replacedController: nil
                )
            }
            if applyInPlaceUpdates {
                forget(key, keepHeight: false)
            } else {
                // Defer disposal out of SwiftUI view construction so @Published mutations on the
                // outgoing controller do not trigger "Publishing changes from within view updates".
                replacedController = detach(key, keepHeight: false)
                if let outgoing = replacedController {
                    Task { @MainActor in
                        outgoing.dispose()
                    }
                }
            }
        }
        let rememberedHeight = heights.removeValue(forKey: key)
        let controller = AegisController(configuration: configuration, clock: .system, startHeight: rememberedHeight)
        controller.onReleasedOffscreen = { [weak self, weak controller] in
            guard let self, let controller else { return }
            self.releasedOffscreen(key: key, controller: controller)
        }
        controller.onAttached = { [weak self, weak controller] in
            guard let self, let controller, self.entries[key]?.controller === controller else { return }
            self.released.returned(key)
        }
        controller.onLeftUnkept = { [weak self, weak controller] in
            Task { @MainActor [weak self, weak controller] in
                guard let self, let controller, !controller.isOnScreen,
                      self.entries[key]?.controller === controller else { return }
                controller.stopOffscreen()
                self.releasedOffscreen(key: key, controller: controller)
            }
        }
        entries[key] = Entry(controller: controller, configuration: configuration)
        return ResolvedEntry(
            controller: controller,
            needsAppearanceUpdate: false,
            needsStateUpdate: false,
            syncToken: 0,
            replacedController: replacedController
        )
    }

    func applyDeferredUpdates(for key: AnyHashable, controller: AegisController, configuration: AegisConfiguration) {
        guard let kept = entries[key], kept.controller === controller else { return }
        if kept.appearance != configuration.appearance {
            kept.controller.updateAppearance(configuration.appearance)
            kept.appearance = configuration.appearance
        }
        if configuration.initialState.revision > kept.controller.currentRevision {
            kept.controller.updateState(configuration.initialState)
        }
    }

    /// Disposes every controller in this store and clears all remembered heights.
    public func clear() {
        for key in Array(entries.keys) {
            forget(key, keepHeight: false)
        }
        _ = released.drain()
        heights.removeAll()
    }

    private func releasedOffscreen(key: AnyHashable, controller: AegisController) {
        guard entries[key]?.controller === controller else { return }
        released.left(key, at: 0)
        for evicted in released.due(keep: Self.keepReleased, keepMs: UInt64.max, now: 0) {
            forget(evicted, keepHeight: true)
        }
    }

    private func detach(_ key: AnyHashable, keepHeight: Bool) -> AegisController? {
        guard let entry = entries.removeValue(forKey: key) else { return nil }
        released.returned(key)
        let controller = entry.controller
        if keepHeight {
            let height = controller.placeHeight()
            if height > 0 { heights[key] = height }
        }
        controller.onReleasedOffscreen = nil
        controller.onLeftUnkept = nil
        controller.onAttached = nil
        return controller
    }

    private func forget(_ key: AnyHashable, keepHeight: Bool) {
        detach(key, keepHeight: keepHeight)?.dispose()
    }

#if DEBUG
    func entryCountForTesting() -> Int { entries.count }
    func releasedCountForTesting() -> Int { released.count }
    func rememberedHeightForTesting(for key: AnyHashable) -> CGFloat? { heights[key] }
#endif
}
#endif
