import XCTest
@testable import LittlePressSwiftUI

final class MapWidgetTests: XCTestCase {
    func testParseMapPlacesValidatesBoundsDuplicatesLimitAndHttpsUrl() {
        let valid: [[String: Any]] = [
            [
                "id": "p1",
                "name": "Kyoto Station",
                "lat": 34.9858,
                "lng": 135.7588,
                "address": "Shimogyo Ward, Kyoto",
                "day": 1,
                "order": 1,
                "url": "https://example.com/places/kyoto-station",
            ],
            [
                "id": "p2",
                "name": "Kiyomizu-dera",
                "lat": 34.9949,
                "lng": 135.785,
                "day": 1,
                "order": 2,
            ],
            [
                "id": "p3",
                "name": "Arashiyama",
                "lat": 35.0168,
                "lng": 135.6713,
                "day": "Day 2",
                "url": "http://insecure.example.com/spot",
            ],
            [
                "id": "p4",
                "name": "Bad Link",
                "lat": 35.0100,
                "lng": 135.6800,
                "day": "Day 2",
                "url": "javascript:alert(1)",
            ],
        ]
        let parsed = parseMapPlaces(valid)
        XCTAssertEqual(parsed.count, 4)
        XCTAssertEqual(parsed[0].url, "https://example.com/places/kyoto-station")
        XCTAssertNil(parsed[1].url)
        // HTTP links are kept for Host/default opening; executable schemes are stripped.
        XCTAssertEqual(parsed[2].url, "http://insecure.example.com/spot")
        XCTAssertNil(parsed[3].url)

        XCTAssertEqual(parseMapPlaces([]), [])
        XCTAssertEqual(parseMapPlaces([
            ["id": "dup", "name": "A", "lat": 35.0, "lng": 135.0],
            ["id": "dup", "name": "B", "lat": 35.1, "lng": 135.1],
        ]), [])
        XCTAssertEqual(parseMapPlaces([["id": "p1", "name": "Bad lat", "lat": 91.0, "lng": 135.0]]), [])
        XCTAssertEqual(parseMapPlaces([["id": "p1", "name": "Bad lng", "lat": 35.0, "lng": -181.0]]), [])
        XCTAssertEqual(parseMapPlaces([["id": "p1", "name": "Bool lat", "lat": true, "lng": 135.0]]), [])

        let overLimit = (0...maxMapPlaces).map { idx -> [String: Any] in
            ["id": "p\(idx)", "name": "Stop \(idx)", "lat": 35.0, "lng": 135.0]
        }
        XCTAssertEqual(parseMapPlaces(overLimit), [])
    }

    func testSafeMapUrlRejectsEmptyUserinfoAndExecutableSchemes() {
        XCTAssertTrue(isSafeMapURL("https://example.com/places/1"))
        XCTAssertTrue(isSafeMapURL("https://example.com:8443/places/1"))
        XCTAssertTrue(isSafeMapURL("http://example.com/places/1"))
        XCTAssertTrue(isSafeMapURL("HTTPS://example.com/places/1"))
        XCTAssertTrue(isSafeMapURL("tel:+12025550123"))
        XCTAssertFalse(isSafeMapURL("https://@example.com/places/1"))
        XCTAssertFalse(isSafeMapURL("https://user:pass@example.com/places/1"))
        XCTAssertFalse(isSafeMapURL("javascript:alert(1)"))
        XCTAssertFalse(isSafeMapURL("data:text/html,<script>1</script>"))
    }

    func testGroupMapPlacesGroupsByDayAndOrdersStops() {
        let places = [
            MapPlace(id: "b", name: "Second", lat: 35.0, lng: 135.0, dayNumber: 1, order: 2),
            MapPlace(id: "a", name: "First", lat: 35.0, lng: 135.0, dayNumber: 1, order: 1),
            MapPlace(id: "c", name: "Day Two", lat: 35.0, lng: 135.0, dayNumber: 2, order: 1),
        ]
        let en = groupMapPlaces(places, chinese: false)
        XCTAssertEqual(en.map(\.label), ["Day 1", "Day 2"])
        XCTAssertEqual(en[0].places.map(\.id), ["a", "b"])
        let zh = groupMapPlaces(places, chinese: true)
        XCTAssertEqual(zh.map(\.label), ["第 1 天", "第 2 天"])
    }

    func testSharedFixtureValidationCasesEnforceUnicodeCodePointsAndExactInt() throws {
        let url = try XCTUnwrap(
            Bundle.module.url(forResource: "map-widget", withExtension: "json", subdirectory: "Fixtures")
                ?? Bundle.module.url(forResource: "map-widget", withExtension: "json"),
            "Missing synced map-widget.json fixture"
        )
        let data = try Data(contentsOf: url)
        let root = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        let cases = try XCTUnwrap(root["validationCases"] as? [[String: Any]])
        XCTAssertFalse(cases.isEmpty)

        for entry in cases {
            let name = try XCTUnwrap(entry["name"] as? String)
            let expectedCount = try XCTUnwrap(entry["rendererCount"] as? Int)
            let parsed = parseMapPlaces(entry["places"])
            XCTAssertEqual(parsed.count, expectedCount, name)
            if entry.keys.contains("expectedUrl") {
                let expectedUrl = entry["expectedUrl"] as? String
                XCTAssertEqual(parsed.first?.url, expectedUrl, name)
            }
            if entry.keys.contains("expectedOrder") {
                let expectedOrder = entry["expectedOrder"] as? Int
                XCTAssertEqual(parsed.first?.order, expectedOrder, name)
            }
        }

        // Explicitly verify Double(Int.max) never traps in exactInt conversion.
        let overflowPlaces: [[String: Any]] = [[
            "id": "int-max-double",
            "name": "Boundary",
            "lat": 35.0,
            "lng": 135.7,
            "day": Double(Int.max),
            "order": Double(Int.max),
        ]]
        let overflowParsed = parseMapPlaces(overflowPlaces)
        XCTAssertEqual(overflowParsed.count, 1)
        XCTAssertNil(overflowParsed[0].dayNumber)
        XCTAssertNil(overflowParsed[0].order)
    }
}
