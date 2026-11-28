import Foundation

/// Schedules output proposals in arrival order; a new attempt clears the retired queue.
struct AegisOutputQueue {
    enum Next: Equatable { case start(String), stale(String) }
    private var pending: [(id: String, revision: Int)] = []
    private var running: String?

    mutating func enqueue(_ id: String, revision: Int) {
        pending.append((id, revision))
    }

    mutating func takeNext(currentRevision: Int) -> Next? {
        guard running == nil, !pending.isEmpty else { return nil }
        let entry = pending.removeFirst()
        guard entry.revision == currentRevision else { return .stale(entry.id) }
        running = entry.id
        return .start(entry.id)
    }

    mutating func finish(_ id: String) {
        if running == id { running = nil }
        else { pending.removeAll { $0.id == id } }
    }

    mutating func clear() {
        pending.removeAll()
        running = nil
    }
}

/// Host, owning-scene and on-screen visibility are independent reasons to stop delivery.
struct AegisActivityState {
    var manualPaused = false
    var sceneActive = false
    var onScreen = true
    var shouldRun: Bool { sceneActive && onScreen && !manualPaused }
}

/// Only executable guest requests consume the per-attempt replay budget.
struct AegisRequestHistory {
    enum Result { case control, inserted, paused, duplicate, full }
    private var ids = Set<String>()
    static let limit = 4_096

    mutating func record(_ id: String, kind: String, active: Bool) -> Result {
        guard kind == "set_output" || kind == "invoke" || kind == "client_effect" else { return .control }
        if ids.contains(id) { return .duplicate }
        guard ids.count < Self.limit else { return .full }
        ids.insert(id)
        return active ? .inserted : .paused
    }

    mutating func clear() { ids.removeAll() }
}

/// One monotonic budget for action decoding, both authorizations, describing, and handler work.
struct AegisActionDeadline {
    static let validTimeoutMs = 1...60_000
    private var endNanoseconds: UInt64

    init(timeoutMs: Int, nowNanoseconds: UInt64 = DispatchTime.now().uptimeNanoseconds) {
        precondition(Self.validTimeoutMs.contains(timeoutMs))
        let (end, overflow) = nowNanoseconds.addingReportingOverflow(UInt64(timeoutMs) * 1_000_000)
        endNanoseconds = overflow ? UInt64.max : end
    }

    func remainingNanoseconds(nowNanoseconds: UInt64 = DispatchTime.now().uptimeNanoseconds) -> UInt64 {
        nowNanoseconds >= endNanoseconds ? 0 : endNanoseconds - nowNanoseconds
    }

    func isExpired(nowNanoseconds: UInt64 = DispatchTime.now().uptimeNanoseconds) -> Bool {
        remainingNanoseconds(nowNanoseconds: nowNanoseconds) == 0
    }

    /// The budget pauses while the user reads a confirmation; it is not refilled.
    mutating func postpone(byNanoseconds waited: UInt64) {
        let (end, overflow) = endNanoseconds.addingReportingOverflow(waited)
        endNanoseconds = overflow ? UInt64.max : end
    }
}

/// Monotonic time for action deadlines and confirmations; tests substitute a manual clock.
struct AegisClock {
    let now: @MainActor () -> UInt64
    /// Returns early when the calling task is cancelled.
    let sleep: @MainActor (UInt64) async -> Void

    static var system: AegisClock {
        AegisClock(now: { DispatchTime.now().uptimeNanoseconds },
                   sleep: { try? await Task.sleep(nanoseconds: $0) })
    }
}

/// Out-of-frame confirmations, for links and for consequential actions
/// (docs/architecture/surface-pipeline.md).
enum AegisConfirmationLimits {
    static let expiryNanoseconds: UInt64 = 25_000_000_000
    /// Confirm ignores taps this soon after the panel appears.
    static let armNanoseconds: UInt64 = 500_000_000
    /// Cancellations or expiries in a row that stop further prompts until retry.
    static let refusals = 3
    /// A confirmed link settles before the fixed display's 30 second wait for the effect.
    static let linkSettleNanoseconds: UInt64 = 29_000_000_000
}

enum AegisLinkPolicy {
    static func allowed(_ raw: String, origins: Set<String>) -> URL? {
        guard !origins.isEmpty, raw.utf8.count <= 4_096,
              let parts = URLComponents(string: raw),
              let scheme = parts.scheme, ["http", "https"].contains(scheme),
              let host = parts.host, !host.isEmpty, host == host.lowercased(),
              parts.user == nil, parts.password == nil,
              !parts.percentEncodedPath.isEmpty,
              let url = parts.url, url.absoluteString == raw else { return nil }
        let hostText = host.contains(":") ? "[\(host)]" : host
        let standardPort = scheme == "https" ? 443 : 80
        guard parts.port != standardPort else { return nil }
        let origin = "\(scheme)://\(hostText)" + (parts.port.map { ":\($0)" } ?? "")
        guard origins.contains(origin) else { return nil }
        return url
    }
}
