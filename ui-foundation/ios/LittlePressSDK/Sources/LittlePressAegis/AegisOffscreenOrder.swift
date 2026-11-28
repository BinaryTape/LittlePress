import Foundation

/// Items in the order they left the screen, each with the monotonic timestamp (ms) when it left.
/// Mirrors Android's `OffscreenOrder<T>`.
struct AegisOffscreenOrder<Element: Hashable> {
    private var items: [Element] = []
    private var leftAt: [Element: UInt64] = [:]

    var count: Int { items.count }
    var isEmpty: Bool { items.isEmpty }

    /// `item` left at `now`; one that left before moves to the tail and counts from `now`.
    mutating func left(_ item: Element, at now: UInt64) {
        if leftAt[item] != nil {
            items.removeAll { $0 == item }
        }
        items.append(item)
        leftAt[item] = now
    }

    /// Whether `item` was tracked; it no longer is.
    @discardableResult
    mutating func returned(_ item: Element) -> Bool {
        guard leftAt.removeValue(forKey: item) != nil else { return false }
        items.removeAll { $0 == item }
        return true
    }

    /// The items to release now, earliest first: all but the `keep` latest,
    /// and any that left `keepMs` or more ago.
    mutating func due(keep: Int, keepMs: UInt64, now: UInt64) -> [Element] {
        var out: [Element] = []
        while let first = items.first, let at = leftAt[first] {
            let elapsed = now >= at ? now - at : 0
            if items.count <= keep && elapsed < keepMs { break }
            items.removeFirst()
            leftAt.removeValue(forKey: first)
            out.append(first)
        }
        return out
    }

    /// When the earliest item becomes due by time, or `nil` when none can.
    func nextDue(keepMs: UInt64) -> UInt64? {
        guard let first = items.first, let at = leftAt[first] else { return nil }
        let (deadline, overflow) = at.addingReportingOverflow(keepMs)
        return overflow ? nil : deadline
    }

    mutating func removeAll(where predicate: (Element) -> Bool) -> [Element] {
        var removed: [Element] = []
        items.removeAll { item in
            if predicate(item) {
                leftAt.removeValue(forKey: item)
                removed.append(item)
                return true
            }
            return false
        }
        return removed
    }

    mutating func drain() -> [Element] {
        let all = items
        items.removeAll()
        leftAt.removeAll()
        return all
    }
}
