import XCTest
import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

/// A snapshot written by JavaScript's `JSON.stringify` carries a double as its shortest decimal,
/// such as `0.000024999999999999998`. `JSONSerialization` reads a long decimal like that as an
/// `NSDecimalNumber` whose `doubleValue` is `2.5e-05`, the same double as `0.000025`, so two points
/// a scatter chart must keep apart were drawn on top of each other. These bytes go through the
/// SDK's real decode path exactly as `JSON.stringify` writes them.
@MainActor final class SurfaceJSONNumbersTests: XCTestCase {
    private static let snapshot = #"""
    {"surface_id":"surface.numbers","catalog":{"id":"https://littlepress.ai/catalogs/base"},"protocol":{"version":"v1.0","schema":"agent_to_renderer","schema_commit":"05437cb7283a5f6e09eec4c4cd627d3f88072e48","media_type":"application/a2ui+json"},"messages":[{"version":"v1.0","createSurface":{"surfaceId":"surface.numbers","catalogId":"https://littlepress.ai/catalogs/base","components":[{"id":"root","component":"LPStack_Default","axis":"vertical","gap":"md","align":"stretch","justify":"start","wrap":false,"children":["chart"]},{"id":"chart","component":"InsightChart_ScatterChart","items":{"path":"/data/points"},"labelField":"x","seriesFields":["y"],"title":"Points"}],"dataModel":{"data":{"points":[{"x":0.000024999999999999998,"y":1},{"x":0.000025,"y":2}],"count":12,"big":12345678901234567890,"half":0.5,"flag":true,"off":false}}}}]}
    """#

    private func decoded() throws -> (StaticNode, [String: Any]) {
        let state = try StaticSurfaceDecoder.decodeState(Data(Self.snapshot.utf8))
        let data = try XCTUnwrap((state.dataModel as? [String: Any])?["data"] as? [String: Any])
        let root = try StaticSurfaceDecoder.prepare(state, preserveInteractions: true).root
        return (try XCTUnwrap(root.children.first { $0.sourceId == "chart" }), data)
    }

    func testTwoDoublesOneUnitApartStayApartThroughTheDecodePath() throws {
        let (chart, data) = try decoded()
        let xs = try XCTUnwrap(data["points"] as? [[String: Any]]).map { ($0["x"] as? NSNumber)?.doubleValue }
        XCTAssertEqual(xs, [0.000024999999999999998, 0.000025])
        XCTAssertNotEqual(xs[0], xs[1])
        let model = try XCTUnwrap(AtlasStaticExtension.scatterModel(chart))
        XCTAssertEqual(model.points.map { $0.left * 100 }, [0, 100], "Web draws them at 0% and 100%")
    }

    func testIntegersAndBooleansAreReadAsBefore() throws {
        let (_, data) = try decoded()
        let count = try XCTUnwrap(data["count"] as? NSNumber)
        XCTAssertFalse(count is NSDecimalNumber)
        XCTAssertEqual(count.intValue, 12)
        XCTAssertEqual(count.stringValue, "12")
        XCTAssertEqual((data["big"] as? NSNumber)?.doubleValue, 1.2345678901234567e19, "the double JavaScript reads")
        XCTAssertEqual((data["half"] as? NSNumber)?.doubleValue, 0.5)
        for (key, value) in [("flag", true), ("off", false)] {
            let flag = try XCTUnwrap(data[key] as? NSNumber, key)
            XCTAssertEqual(CFGetTypeID(flag), CFBooleanGetTypeID(), "\(key) stays a boolean")
            XCTAssertEqual(data[key] as? Bool, value, key)
        }
    }
}
