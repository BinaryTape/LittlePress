import Foundation
import Combine
import LittlePressSurfaceSpec

/// One surface the Host keeps current with a snapshot and then only updates, for
/// `LittlePressWidgetSurface(stream:)`. A whole answer is streamed this way: the first compile
/// result is the `snapshot`, and each later one reaches the device as a `SurfaceUpdate` (the
/// messages that changed, from `base_revision` to `revision`).
///
/// Neither call changes what is shown unless it returns `.applied`. On `.needsSnapshot` the Host
/// sends a whole snapshot (also after a reconnect or an app restart); `.ignored` needs nothing.
@MainActor public final class LittlePressSurfaceStream: ObservableObject {
    /// The surface drawn now, or nil before the first snapshot.
    @Published public private(set) var shown: WidgetSurfaceState?
    /// The revision drawn now, or nil before the first snapshot.
    public private(set) var revision: Int64?

    public init() {}

    /// Shows a whole `SurfaceArtifact`. One of another surface replaces what is shown; one of the
    /// same surface replaces it in place when its `revision` is newer. Once the answer is `done`, a
    /// snapshot of it is taken only if it changes nothing but the Widget, and is refused with
    /// `.invalidUpdate` otherwise (do not send it again); to show the whole answer anew, use a new
    /// stream.
    @discardableResult
    public func snapshot(_ artifactJson: String) -> SurfaceStreamResult {
        let data = Data(artifactJson.utf8)
        guard let next = try? WidgetSurfaceDecoder.decode(data, fieldCheck: staticCalculationFieldCheck), let nextRevision = try? widgetSnapshotRevision(data) ?? 0 else {
            return .needsSnapshot(reason: shown == nil ? .noSnapshot : .invalidUpdate)
        }
        if let current = shown, let currentRevision = revision, current.surfaceId == next.surfaceId {
            if nextRevision <= currentRevision { return .ignored(revision: currentRevision) }
            // The same rule as an update: a done answer is final, only its Widget can change.
            if current.answerState == "done", !current.differsOnlyInWidget(next) { return .needsSnapshot(reason: .invalidUpdate) }
        }
        shown = next
        revision = nextRevision
        return .applied(revision: nextRevision)
    }

    /// Applies a `SurfaceUpdate` to the surface shown. It must be for that surface and start from
    /// the revision shown. Once the answer is `done`, an update may change only its Widget (as a
    /// Widget refresh does, which also replaces what the user typed, like a new Widget bundle).
    @discardableResult
    public func update(_ updateJson: String) -> SurfaceStreamResult {
        guard let current = shown, let currentRevision = revision else { return .needsSnapshot(reason: .noSnapshot) }
        guard let update = try? WidgetSurfaceUpdate.decode(Data(updateJson.utf8)) else { return .needsSnapshot(reason: .invalidUpdate) }
        guard update.surfaceId == current.surfaceId else { return .needsSnapshot(reason: .surfaceMismatch) }
        guard update.revision > currentRevision else { return .ignored(revision: currentRevision) }
        guard update.baseRevision == currentRevision else { return .needsSnapshot(reason: .baseMismatch) }
        // A done answer is final; only the Host's refresh of the Widget after it still changes it.
        if current.answerState == "done", !update.onlyWidget { return .needsSnapshot(reason: .invalidUpdate) }
        guard let next = try? current.apply(update) else { return .needsSnapshot(reason: .invalidUpdate) }
        shown = next
        revision = update.revision
        return .applied(revision: update.revision)
    }
}
