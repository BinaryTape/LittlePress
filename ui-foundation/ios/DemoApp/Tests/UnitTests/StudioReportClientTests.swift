import XCTest
@testable import LittlePressDemo

final class StudioReportClientTests: XCTestCase {
    func testTokenPastedFromATerminal() {
        XCTAssertEqual(StudioReportClient.normalizedToken(" example\r\n"), "example")
        XCTAssertNil(StudioReportClient.normalizedToken(" \t\n"))
        XCTAssertNil(StudioReportClient.normalizedToken("first\nsecond"))
    }

    func testServiceAddressMustBeAnOrigin() {
        XCTAssertEqual(StudioReportClient.endpoint(" http://mac.local:8200/ ")?.absoluteString,
                       "http://mac.local:8200/api/service/report-generations/stream")
        for input in ["mac.local", "file:///tmp/demo", "https://user@studio.local", "https://studio.local/?x=1",
                      "https://studio.local/#lp-token=example", "https://studio.local/playground"] {
            XCTAssertNil(StudioReportClient.endpoint(input))
        }
    }

    func testOnlyCompletedReportFromThisRequestCanBeShown() throws {
        let partial = Data(#"{"event":"progress","report":{"title":"Draft"}}"#.utf8)
        XCTAssertNil(try StudioReportClient.completed(partial, id: "r"))
        for data in [#"{"event":"completed","request_id":"other","report":{}}"#,
                     #"{"event":"completed","request_id":"r","report":{}}"#,
                     #"{"event":"failed"}"#, #"{"event":"cancelled"}"#] {
            XCTAssertThrowsError(try StudioReportClient.completed(Data(data.utf8), id: "r"))
        }
    }

    func testOnlyCompletedWidgetFromThisRequestCanBeShown() throws {
        XCTAssertNil(try StudioReportClient.completedWidget(Data(#"{"event":"progress"}"#.utf8), id: "r"))
        for data in [#"{"event":"completed","request_id":"other","artifact":{}}"#,
                     #"{"event":"completed","request_id":"r"}"#,
                     #"{"event":"completed","request_id":"r","artifact":{"messages":[]}}"#,
                     #"{"event":"failed"}"#] {
            XCTAssertThrowsError(try StudioReportClient.completedWidget(Data(data.utf8), id: "r"))
        }
        XCTAssertEqual(StudioReportClient.endpoint("http://mac.local:8200", path: StudioReportClient.widgetPath)?.absoluteString,
                       "http://mac.local:8200/api/service/widget-generations/stream")
    }

    func testPartialWidgetIsDrawnOnlyWhenItIsThisRequestsAndReadable() throws {
        XCTAssertNil(StudioReportClient.partialWidget(Data(#"{"event":"surface","request_id":"other","artifact":{}}"#.utf8), id: "r"))
        XCTAssertNil(StudioReportClient.partialWidget(Data(#"{"event":"surface","request_id":"r","artifact":{"messages":[]}}"#.utf8), id: "r"))
        XCTAssertNil(StudioReportClient.partialWidget(Data(#"{"event":"progress","request_id":"r"}"#.utf8), id: "r"))
        // The engine sends a section at a time as `progress` (stage `streaming`) with an artifact.
        let body = try PlaygroundSamples().report("field-ops-1", language: "en").bodyJson
        XCTAssertNotNil(StudioReportClient.partialWidget(Data(#"{"event":"progress","stage":"streaming","request_id":"r","artifact":\#(body)}"#.utf8), id: "r"))
        XCTAssertNil(StudioReportClient.partialWidget(Data(#"{"event":"completed","request_id":"r","artifact":\#(body)}"#.utf8), id: "r"))
        XCTAssertNil(StudioReportClient.partialWidget(Data("not json".utf8), id: "r"))
        // A partial event is never the answer.
        XCTAssertNil(try StudioReportClient.completedWidget(Data(#"{"event":"surface","request_id":"r","artifact":{}}"#.utf8), id: "r"))
    }
}
