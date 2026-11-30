@testable import LittlePressAegis
import XCTest

final class AegisPrewarmPoolTests: XCTestCase {
    private final class FakePage {
        let id: String
        var destroyed = false

        init(_ id: String) {
            self.id = id
        }
    }

    func testAddPreparedWhenLimitIsZeroDestroysPageAndRecoversWhenRestored() {
        var pool = AegisSparePool<FakePage> { $0.destroyed = true }
        pool.limit = 0
        let discarded = FakePage("discarded")
        XCTAssertFalse(pool.addPrepared(discarded))
        XCTAssertTrue(discarded.destroyed)
        XCTAssertEqual(pool.count, 0)

        pool.limit = 2
        let kept = FakePage("kept")
        XCTAssertTrue(pool.addPrepared(kept))
        XCTAssertFalse(kept.destroyed)
        XCTAssertEqual(pool.count, 1)
        XCTAssertTrue(pool.take { $0.id == "kept" } === kept)
        XCTAssertEqual(pool.count, 0)
    }

    func testAddPreparedTrimsOldestToFitLimit() {
        var pool = AegisSparePool<FakePage> { $0.destroyed = true }
        pool.limit = 1
        let first = FakePage("first")
        let second = FakePage("second")
        XCTAssertTrue(pool.addPrepared(first))
        XCTAssertTrue(pool.addPrepared(second))
        XCTAssertTrue(first.destroyed)
        XCTAssertFalse(second.destroyed)
        XCTAssertEqual(pool.count, 1)
        XCTAssertTrue(pool.take { _ in true } === second)

        pool.limit = 2
        let a = FakePage("a")
        let b = FakePage("b")
        let c = FakePage("c")
        XCTAssertTrue(pool.addPrepared(a))
        XCTAssertTrue(pool.addPrepared(b))
        XCTAssertTrue(pool.addPrepared(c))
        XCTAssertTrue(a.destroyed)
        XCTAssertFalse(b.destroyed)
        XCTAssertFalse(c.destroyed)
        XCTAssertEqual(pool.count, 2)
    }

    func testLoweringLimitDrainsExcessAndClearRemovesAll() {
        var pool = AegisSparePool<FakePage> { $0.destroyed = true }
        let a = FakePage("a")
        let b = FakePage("b")
        pool.addPrepared(a)
        pool.addPrepared(b)
        pool.limit = 1
        XCTAssertTrue(a.destroyed)
        XCTAssertFalse(b.destroyed)
        XCTAssertEqual(pool.count, 1)

        pool.clear()
        XCTAssertTrue(b.destroyed)
        XCTAssertEqual(pool.count, 0)
        XCTAssertNil(pool.take { _ in true })
    }

    func testRecycleChecksLimitAndResetCallback() {
        var pool = AegisSparePool<FakePage> { $0.destroyed = true }
        pool.limit = 0
        let whenZero = FakePage("zero")
        XCTAssertFalse(pool.recycle(whenZero) { _ in true })
        XCTAssertTrue(whenZero.destroyed)

        pool.limit = 1
        let failedReset = FakePage("failed")
        XCTAssertFalse(pool.recycle(failedReset) { _ in false })
        XCTAssertTrue(failedReset.destroyed)

        let pooled = FakePage("pooled")
        XCTAssertTrue(pool.recycle(pooled) { _ in true })
        XCTAssertFalse(pooled.destroyed)
        XCTAssertEqual(pool.count, 1)

        let overflow = FakePage("overflow")
        XCTAssertFalse(pool.recycle(overflow) { _ in true })
        XCTAssertTrue(overflow.destroyed)
        XCTAssertEqual(pool.count, 1)
    }
}
