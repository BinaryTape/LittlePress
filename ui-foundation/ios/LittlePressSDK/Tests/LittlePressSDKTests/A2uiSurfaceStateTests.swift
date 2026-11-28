import XCTest
@testable import LittlePressSurfaceSpec

/// The SwiftUI-side decoder folds Foundation's public contract fixture.
final class A2uiSurfaceStateTests: XCTestCase {

    private struct GoldenExpectation {
        let fileName: String
        let surfaceId: String
        let rootComponent: String
    }

    private let goldenFixtures = [
        GoldenExpectation(fileName: "surface-artifact.json", surfaceId: "surface_restaurant_001", rootComponent: "lp.stack"),
    ]

    func testFoldsEveryGoldenFixtureIntoARenderableSurface() throws {
        for expectation in goldenFixtures {
            let messages = try A2uiStateMachine.readMessages(bundleData: loadFoundationFixture(named: expectation.fileName))
            XCTAssertFalse(messages.isEmpty, expectation.fileName)
            let state = A2uiStateMachine.fold(messages)

            XCTAssertEqual(state.surfaceId, expectation.surfaceId, expectation.fileName)
            XCTAssertTrue(state.isRenderable, expectation.fileName)
            XCTAssertTrue(state.issues.isEmpty, expectation.fileName)
            let root = state.rootComponentId.flatMap { state.components[$0] }
            XCTAssertEqual(root?["component"] as? String, expectation.rootComponent, expectation.fileName)

            // Every child id referenced anywhere must resolve in the flat table.
            for (id, component) in state.components {
                for child in component["children"] as? [Any] ?? [] {
                    guard let childId = child as? String else { continue }
                    XCTAssertNotNil(state.components[childId], "\(id) references missing child \(childId)")
                }
            }
        }
    }

    func testLocalArtifactIdentityMustMatchItsCreateMessage() throws {
        let data = try loadFoundationFixture(named: "surface-artifact.json")
        let text = try XCTUnwrap(String(data: data, encoding: .utf8))
        let invalid = text.replacingOccurrences(
            of: "\"surface_id\": \"surface_restaurant_001\"",
            with: "\"surface_id\": \"surface_other\""
        )

        XCTAssertTrue(try A2uiStateMachine.readMessages(bundleData: Data(invalid.utf8)).isEmpty)
    }

    func testBindingPathsResolveAgainstTheDataModel() throws {
        let messages = try A2uiStateMachine.readMessages(bundleData: loadFoundationFixture(named: "surface-artifact.json"))
        let state = A2uiStateMachine.fold(messages)
        let title = try XCTUnwrap(state.components["title"])

        XCTAssertEqual(
            A2uiStateMachine.resolveString(title["text"], dataModel: state.dataModel),
            "Three dinner times are available"
        )
    }

    func testUpdateDataModelWritesAndDeletesThroughThePointer() throws {
        let base = try A2uiStateMachine.readMessages(bundleData: loadFoundationFixture(named: "surface-artifact.json"))
        let update: [String: Any] = [
            "version": "v1.0",
            "updateDataModel": ["surfaceId": "surface_restaurant_001", "path": "/data/title", "value": "Partial update"],
        ]
        let removal: [String: Any] = [
            "version": "v1.0",
            "updateDataModel": [
                "surfaceId": "surface_restaurant_001",
                "path": "/data/subtitle",
                "value": NSNull(),
            ],
        ]

        let state = A2uiStateMachine.fold(base + [update, removal])

        XCTAssertTrue(state.issues.isEmpty)
        XCTAssertEqual(A2uiPointer.read(root: state.dataModel, pointer: "/data/title") as? String, "Partial update")
        XCTAssertNil(A2uiPointer.read(root: state.dataModel, pointer: "/data/subtitle"))
    }

    func testCreateSurfaceMayArriveBeforeItsStreamedComponents() {
        let create: [String: Any] = [
            "version": "v1.0",
            "createSurface": [
                "surfaceId": "surface_streaming",
                "dataModel": ["data": ["title": "Streaming"]],
            ],
        ]
        let update: [String: Any] = [
            "version": "v1.0",
            "updateComponents": [
                "surfaceId": "surface_streaming",
                "components": [
                    ["id": "root", "component": "LPStack_Default", "children": ["title"]],
                    ["id": "title", "component": "LPText_Default", "text": ["path": "/data/title"]],
                ],
            ],
        ]

        let created = A2uiStateMachine.fold([create])
        XCTAssertFalse(created.isRenderable)
        XCTAssertNil(created.rootComponentId)

        let updated = A2uiStateMachine.fold([update], previous: created)
        XCTAssertTrue(updated.isRenderable)
        XCTAssertEqual(updated.rootComponentId, "root")
    }

    func testDuplicateCreateAndAgentFunctionCallsRespectTheCatalogBoundary() throws {
        let base = try A2uiStateMachine.readMessages(bundleData: loadFoundationFixture(named: "surface-artifact.json"))
        let duplicate: [String: Any] = [
            "version": "v1.0",
            "createSurface": ["surfaceId": "surface_second"],
        ]
        let call: [String: Any] = [
            "version": "v1.0",
            "callRendererFunction": [
                "functionCallId": "call-1",
                "callFunction": [
                    "call": "formatDuration",
                    "catalogId": "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
                    "args": ["seconds": 61],
                ],
            ],
        ]
        let response: [String: Any] = [
            "version": "v1.0",
            "agentFunctionResponse": ["functionCallId": "agent-1", "value": ["ok": true]],
        ]

        let state = A2uiStateMachine.fold(base + [duplicate, call, response])

        XCTAssertEqual(state.surfaceId, "surface_restaurant_001")
        XCTAssertEqual(state.issues.map(\.kind), [.duplicateSurface, .functionNotAllowed])
        XCTAssertEqual(state.agentFunctionResponses.first?["functionCallId"] as? String, "agent-1")
    }

    func testMisroutedAndPrematureMessagesAreReportedNotApplied() throws {
        let base = try A2uiStateMachine.readMessages(bundleData: loadFoundationFixture(named: "surface-artifact.json"))
        let misrouted: [String: Any] = [
            "version": "v1.0",
            "updateDataModel": ["surfaceId": "someone_else", "path": "/data/x", "value": 1],
        ]

        let premature = A2uiStateMachine.fold([misrouted])
        XCTAssertEqual(premature.issues.first?.kind, .noSurface)

        let state = A2uiStateMachine.fold(base + [misrouted])
        XCTAssertEqual(state.issues.first?.kind, .surfaceMismatch)
        XCTAssertEqual(state.appliedMessageCount, base.count)
    }

    func testDeleteSurfaceEmptiesTheRuntimeAndRejectsLaterUpdates() throws {
        let base = try A2uiStateMachine.readMessages(bundleData: loadFoundationFixture(named: "surface-artifact.json"))
        let delete: [String: Any] = ["version": "v1.0", "deleteSurface": ["surfaceId": "surface_restaurant_001"]]
        let late: [String: Any] = [
            "version": "v1.0",
            "updateDataModel": ["surfaceId": "surface_restaurant_001", "path": "/data/x", "value": 1],
        ]

        let state = A2uiStateMachine.fold(base + [delete, late])

        XCTAssertTrue(state.deleted)
        XCTAssertFalse(state.isRenderable)
        XCTAssertTrue(state.components.isEmpty)
        XCTAssertEqual(state.issues.first?.kind, .deletedSurface)
    }

    private func loadFoundationFixture(named fileName: String) throws -> Data {
        let fileURL = try XCTUnwrap(
            Bundle.module.url(forResource: fileName, withExtension: nil, subdirectory: "Fixtures")
        )
        return try Data(contentsOf: fileURL)
    }
}
