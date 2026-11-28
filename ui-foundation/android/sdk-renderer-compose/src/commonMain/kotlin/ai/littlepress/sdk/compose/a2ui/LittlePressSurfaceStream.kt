package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.SnapshotReason
import ai.littlepress.sdk.runtime.SurfaceStreamResult
import ai.littlepress.sdk.runtime.WidgetSurfaceDecoder
import ai.littlepress.sdk.runtime.WidgetSurfaceState
import ai.littlepress.sdk.runtime.WidgetSurfaceUpdate
import ai.littlepress.sdk.runtime.widgetSnapshotRevision
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * One surface the Host keeps current with a snapshot and then only updates, for
 * [LittlePressWidgetSurface]. A whole answer is streamed this way: the first compile result is
 * the [snapshot], and each later one reaches the device as a `SurfaceUpdate` (the messages that
 * changed, from `base_revision` to `revision`).
 *
 * Neither call changes what is shown unless it returns [SurfaceStreamResult.Applied]. On
 * [SurfaceStreamResult.NeedsSnapshot] the Host sends a whole snapshot (also after a reconnect or
 * an app restart); [SurfaceStreamResult.Ignored] needs nothing. Call both on the main thread.
 */
class LittlePressSurfaceStream {
    /** The surface drawn now, or null before the first snapshot. */
    var shown: WidgetSurfaceState? by mutableStateOf(null)
        private set

    /** The revision drawn now, or null before the first snapshot. */
    var revision: Long? = null
        private set

    /**
     * Shows a whole `SurfaceArtifact`. One of another surface replaces what is shown; one of the
     * same surface replaces it in place when its `revision` is newer. Once the answer is `done`, a
     * snapshot of it is taken only if it changes nothing but the Widget, and is refused with
     * [SnapshotReason.InvalidUpdate] otherwise (do not send it again); to show the whole answer
     * anew, use a new stream.
     */
    fun snapshot(artifactJson: String): SurfaceStreamResult {
        val (next, nextRevision) = try {
            WidgetSurfaceDecoder.decode(artifactJson, StaticCalculationFieldCheck) to (widgetSnapshotRevision(artifactJson) ?: 0L)
        } catch (_: IllegalArgumentException) {
            return SurfaceStreamResult.NeedsSnapshot(if (shown == null) SnapshotReason.NoSnapshot else SnapshotReason.InvalidUpdate)
        }
        val current = shown
        val currentRevision = revision
        if (current != null && currentRevision != null && current.surfaceId == next.surfaceId) {
            if (nextRevision <= currentRevision) return SurfaceStreamResult.Ignored(currentRevision)
            // The same rule as an update: a done answer is final, only its Widget can change.
            if (current.answerState == "done" && !current.differsOnlyInWidget(next)) {
                return SurfaceStreamResult.NeedsSnapshot(SnapshotReason.InvalidUpdate)
            }
        }
        shown = next
        revision = nextRevision
        return SurfaceStreamResult.Applied(nextRevision)
    }

    /**
     * Applies a `SurfaceUpdate` to the surface shown. It must be for that surface and start from
     * the revision shown. Once the answer is `done`, an update may change only its Widget (as a
     * Widget refresh does, which also replaces what the user typed, like a new Widget bundle).
     */
    fun update(updateJson: String): SurfaceStreamResult {
        val current = shown ?: return SurfaceStreamResult.NeedsSnapshot(SnapshotReason.NoSnapshot)
        val currentRevision = revision ?: return SurfaceStreamResult.NeedsSnapshot(SnapshotReason.NoSnapshot)
        val update = try { WidgetSurfaceUpdate.decode(updateJson) } catch (_: IllegalArgumentException) {
            return SurfaceStreamResult.NeedsSnapshot(SnapshotReason.InvalidUpdate)
        }
        if (update.surfaceId != current.surfaceId) return SurfaceStreamResult.NeedsSnapshot(SnapshotReason.SurfaceMismatch)
        if (update.revision <= currentRevision) return SurfaceStreamResult.Ignored(currentRevision)
        if (update.baseRevision != currentRevision) return SurfaceStreamResult.NeedsSnapshot(SnapshotReason.BaseMismatch)
        // A done answer is final; only the Host's refresh of the Widget after it still changes it.
        if (current.answerState == "done" && !update.onlyWidget) return SurfaceStreamResult.NeedsSnapshot(SnapshotReason.InvalidUpdate)
        val next = try { current.apply(update) } catch (_: IllegalArgumentException) {
            return SurfaceStreamResult.NeedsSnapshot(SnapshotReason.InvalidUpdate)
        }
        shown = next
        revision = update.revision
        return SurfaceStreamResult.Applied(update.revision)
    }
}
