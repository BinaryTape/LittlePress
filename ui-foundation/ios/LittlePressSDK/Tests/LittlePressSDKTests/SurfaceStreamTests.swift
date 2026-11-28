import XCTest
#if canImport(UIKit)
import SwiftUI
#endif
import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

/// A surface kept current with one snapshot and then updates draws what the whole bundles draw,
/// with the shared streaming steps of `answer-streaming.json`; anything late, missing, for another
/// surface or invalid leaves the surface as it was. Compose (`SurfaceStreamTest.kt`) asserts the same.
@MainActor final class SurfaceStreamTests: XCTestCase {
    private let surfaceId = "surface.answer-streaming"
    private var create: [String: Any] = [:]
    private var steps: [[String: Any]] = []

    override func setUpWithError() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "answer-streaming.json", withExtension: nil, subdirectory: "Fixtures"))
        let fixture = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        create = try XCTUnwrap(fixture["create"] as? [String: Any])
        steps = try XCTUnwrap(fixture["steps"] as? [[String: Any]]).map { try XCTUnwrap($0["message"] as? [String: Any]) }
    }

    #if canImport(UIKit)
    @available(iOS 18.0, *)
    func testWritingBlockCopiesTheExpectedBytes() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "writing-block.json", withExtension: nil, subdirectory: "Fixtures"))
        let fixture = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let surface = try XCTUnwrap(fixture["surface"])
        let state = try WidgetSurfaceDecoder.decode(JSONSerialization.data(withJSONObject: surface))
        let card = try XCTUnwrap(state.surface.root.children.first)
        let button = try XCTUnwrap(card.children.last)
        var copied: String?
        let streaming = StaticRenderContext(
            extensions: [:], images: [:], rendererHints: [:], surfaceId: state.surfaceId,
            interactive: true, answerStreaming: true, onCopyText: { copied = $0 }
        )
        streaming.dispatchAction(button)
        XCTAssertNil(copied)
        let complete = StaticRenderContext(
            extensions: [:], images: [:], rendererHints: [:], surfaceId: state.surfaceId,
            interactive: true, onCopyText: { copied = $0 }
        )
        complete.dispatchAction(button)
        let expected = try XCTUnwrap(fixture["copyText"] as? String)
        XCTAssertEqual(Data(try XCTUnwrap(copied).utf8), Data(expected.utf8))
    }
    #endif

    func testUpdatesDrawWhatTheWholeBundlesDraw() throws {
        let stream = LittlePressSurfaceStream()
        XCTAssertEqual(stream.snapshot(try artifact([create], 0)), .applied(revision: 0))
        for (index, message) in steps.enumerated() {
            XCTAssertEqual(stream.update(try update(Int64(index), Int64(index + 1), [message])), .applied(revision: Int64(index + 1)), "step \(index)")
            let whole = try WidgetSurfaceDecoder.decode(Data(try artifact([create] + steps.prefix(index + 1), Int64(index + 1)).utf8))
            XCTAssertEqual(describe(whole.surface.root), describe(try XCTUnwrap(stream.shown).surface.root), "step \(index)")
            XCTAssertEqual(whole.answerState, stream.shown?.answerState, "step \(index)")
        }
        XCTAssertEqual(stream.shown?.answerState, "done")
    }

    func testALateOrRepeatedUpdateOrSnapshotChangesNothing() throws {
        let stream = try streamed(to: 3)
        let shown = try XCTUnwrap(stream.shown)
        XCTAssertEqual(stream.update(try update(2, 3, [steps[2]])), .ignored(revision: 3))
        XCTAssertEqual(stream.update(try update(0, 1, [steps[0]])), .ignored(revision: 3))
        XCTAssertEqual(stream.snapshot(try artifact([create] + steps.prefix(2), 2)), .ignored(revision: 3))
        XCTAssertEqual(stream.snapshot(try artifact([create] + steps.prefix(3), 3)), .ignored(revision: 3))
        XCTAssertEqual(describe(shown.surface.root), describe(try XCTUnwrap(stream.shown).surface.root))
    }

    func testAMissingUpdateAsksForASnapshotAndTheStreamGoesOnFromIt() throws {
        let stream = try streamed(to: 3)
        XCTAssertEqual(stream.update(try update(4, 5, [steps[4]])), .needsSnapshot(reason: .baseMismatch))
        XCTAssertEqual(stream.revision, 3)
        XCTAssertEqual(stream.snapshot(try artifact([create] + steps.prefix(5), 5)), .applied(revision: 5))
        XCTAssertEqual(stream.update(try update(5, 6, [steps[5]])), .applied(revision: 6))
        let whole = try WidgetSurfaceDecoder.decode(Data(try artifact([create] + steps.prefix(6), 6).utf8))
        XCTAssertEqual(describe(whole.surface.root), describe(try XCTUnwrap(stream.shown).surface.root))
    }

    func testAnUpdateBeforeASnapshotOrForAnotherSurfaceAsksForASnapshot() throws {
        let stream = LittlePressSurfaceStream()
        XCTAssertEqual(stream.update(try update(0, 1, [steps[0]])), .needsSnapshot(reason: .noSnapshot))
        XCTAssertNil(stream.shown)
        stream.snapshot(try artifact([create], 0))
        XCTAssertEqual(stream.update(try update(0, 1, [steps[0]], surface: "surface.other")), .needsSnapshot(reason: .surfaceMismatch))
    }

    func testAnInvalidUpdateIsRefusedWholeAndTheSurfaceStaysAsItWas() throws {
        let stream = try streamed(to: 2)
        let before = describe(try XCTUnwrap(stream.shown).surface.root)
        let invalid = [
            // A surface is only ever created by a snapshot.
            try update(2, 3, [create]),
            // A valid first message does not carry an invalid second one.
            try update(2, 3, [steps[2], dataModel("runtimeState/answerState", "done")]),
            // A message for another surface inside this surface's update.
            try update(2, 3, [retarget(steps[2], "surface.other")]),
            // A write that would leave a gap in an array.
            try update(2, 3, [dataModel("/data/items/5", "x")]),
            // Not an update at all.
            "{\"contract_version\":\"1.0\",\"surface_id\":\"\(surfaceId)\",\"base_revision\":2,\"revision\":2,\"messages\":[]}",
            "not json",
        ]
        for json in invalid { XCTAssertEqual(stream.update(json), .needsSnapshot(reason: .invalidUpdate), json) }
        XCTAssertEqual(stream.revision, 2)
        // An invalid snapshot does not replace the surface either.
        XCTAssertEqual(stream.snapshot("{}"), .needsSnapshot(reason: .invalidUpdate))
        XCTAssertEqual(describe(try XCTUnwrap(stream.shown).surface.root), before)
    }

    func testADoneAnswerTakesOnlyItsWidgetsChanges() throws {
        let stream = try streamed(to: steps.count)
        let done = Int64(steps.count)
        let body: [String: Any] = ["version": "v1.0", "updateComponents": ["surfaceId": surfaceId, "components": [
            ["id": "b1", "component": "LPRichText_Default", "role": "body", "content": [["text": "Rewritten"]]],
        ]]]
        XCTAssertEqual(stream.update(try update(done, done + 1, [body])), .needsSnapshot(reason: .invalidUpdate))
        XCTAssertEqual(stream.update(try update(done, done + 1, [dataModel("/runtimeState/answerState", "streaming")])), .needsSnapshot(reason: .invalidUpdate))
        // The Host's refresh of the Widget's data still lands.
        XCTAssertEqual(stream.update(try update(done, done + 1, [dataModel("/data/total", "¥800")])), .applied(revision: done + 1))
        // A newer snapshot cannot do what an update cannot: change the answer itself.
        XCTAssertEqual(stream.snapshot(try artifact([create] + steps + [body], done + 2)), .needsSnapshot(reason: .invalidUpdate))
        // One with only the Widget's data changed is taken.
        XCTAssertEqual(stream.snapshot(try artifact([create] + steps + [dataModel("/data/total", "¥900")], done + 2)), .applied(revision: done + 2))
    }

    func testADoneAnswersSnapshotIsComparedByWhatIsDrawn() throws {
        // While streaming, a block that is no longer drawn stays among the components sent; a
        // fresh snapshot of the same done answer does not carry it, and still counts as unchanged.
        func text(_ id: String, _ value: String) -> [String: Any] { ["id": id, "component": "LPRichText_Default", "role": "body", "content": [["text": value]]] }
        func root(_ children: String...) -> [String: Any] {
            ["id": "root", "component": "LPStack_Default", "axis": "vertical", "gap": "md", "align": "stretch", "justify": "start", "wrap": false, "children": children]
        }
        func components(_ list: [String: Any]...) -> [String: Any] { ["version": "v1.0", "updateComponents": ["surfaceId": surfaceId, "components": list]] }
        func created(_ state: String, _ data: String?, _ list: [String: Any]...) -> [String: Any] {
            var model: [String: Any] = ["runtimeState": ["answerState": state]]
            if let data { model["data"] = ["total": data] }
            return ["version": "v1.0", "createSurface": ["surfaceId": surfaceId, "catalogId": "https://littlepress.ai/catalogs/base", "components": list, "dataModel": model]]
        }
        let stream = LittlePressSurfaceStream()
        stream.snapshot(try artifact([created("streaming", nil, root())], 0))
        XCTAssertEqual(stream.update(try update(0, 1, [components(root("b1", "tmp"), text("b1", "One"), text("tmp", "Gone soon"))])), .applied(revision: 1))
        XCTAssertEqual(stream.update(try update(1, 2, [components(root("b1")), dataModel("/runtimeState/answerState", "done")])), .applied(revision: 2))
        XCTAssertEqual(stream.snapshot(try artifact([created("done", "¥800", root("b1"), text("b1", "One"))], 3)), .applied(revision: 3))
    }

    func testARevisionPastTheSafeRangeIsRefusedNotRounded() throws {
        let stream = try streamed(to: 2)
        // 2^53 + 1 and 2^53: neither is read as the other, both are past the shared limit.
        for json in [
            try update(2, 9_007_199_254_740_993, [steps[2]]),
            try update(2, 9_007_199_254_740_992, [steps[2]]),
        ] { XCTAssertEqual(stream.update(json), .needsSnapshot(reason: .invalidUpdate), json) }
        XCTAssertEqual(stream.snapshot(try artifact([create] + steps.prefix(3), 9_007_199_254_740_992)), .needsSnapshot(reason: .invalidUpdate))
        XCTAssertEqual(stream.revision, 2)
        XCTAssertEqual(stream.update(try update(2, 9_007_199_254_740_991, [steps[2]])), .applied(revision: 9_007_199_254_740_991))
    }

    func testADoneAnswersLookIsPartOfTheAnswer() throws {
        let stream = try streamed(to: steps.count)
        var dark = create
        var payload = try XCTUnwrap(dark["createSurface"] as? [String: Any])
        payload["metadata"] = ["extensions": ["littlepress": ["mode": "dark"]]]
        dark["createSurface"] = payload
        XCTAssertEqual(stream.snapshot(try artifact([dark] + steps, Int64(steps.count + 1))), .needsSnapshot(reason: .invalidUpdate))
    }

    func testASnapshotOfAnotherSurfaceReplacesTheOneShown() throws {
        let stream = try streamed(to: steps.count)
        var other = create
        var payload = try XCTUnwrap(other["createSurface"] as? [String: Any])
        payload["surfaceId"] = "surface.next"
        other["createSurface"] = payload
        XCTAssertEqual(stream.snapshot(try artifact([other], 0)), .applied(revision: 0))
        XCTAssertEqual(stream.shown?.surfaceId, "surface.next")
    }

    func testStreamingAnswerImageUpdateResolvesImageSourcePath() throws {
        let stream = LittlePressSurfaceStream()
        let initialCreate: [String: Any] = [
            "version": "v1.0",
            "createSurface": [
                "surfaceId": surfaceId,
                "catalogId": "https://littlepress.ai/catalogs/base",
                "components": [
                    ["id": "root", "component": "LPStack_Default", "axis": "vertical", "gap": "md", "align": "stretch", "justify": "start", "wrap": false, "children": ["img1"]],
                    ["id": "img1", "component": "LPImage_Default", "alt": "Chart", "source": ["path": "/answer/images/img1"]],
                ],
                "dataModel": [
                    "answer": ["images": [:]],
                    "runtimeState": ["answerState": "streaming"],
                ],
            ],
        ]
        XCTAssertEqual(stream.snapshot(try artifact([initialCreate], 0)), .applied(revision: 0))
        XCTAssertEqual(stream.update(try update(0, 1, [dataModel("/answer/images/img1", "https://cdn.example.com/chart.png")])), .applied(revision: 1))
        let imageNode = try XCTUnwrap(stream.shown?.surface.root.children.first)
        XCTAssertEqual(imageNode.props["source"] as? String, "https://cdn.example.com/chart.png")
    }

    func testLocalActionsAndRenderPathsAcrossPlatforms() throws {
        let created: [String: Any] = [
            "version": "v1.0",
            "createSurface": [
                "surfaceId": surfaceId,
                "catalogId": "https://littlepress.ai/catalogs/base",
                "components": [
                    [
                        "id": "root", "component": "LPStack_Default", "axis": "vertical", "gap": "sm",
                        "align": "stretch", "justify": "start", "wrap": false,
                        "children": ["btn-toggle", "btn-set", "btn-copy", "txt", "list-a", "list-b"],
                    ],
                    [
                        "id": "btn-toggle", "component": "LPButton_Default", "label": "Toggle",
                        "tapAction": ["functionCall": ["call": "toggleLocalFlag", "args": ["path": "/data/expanded"]]],
                    ],
                    [
                        "id": "btn-set", "component": "LPButton_Default", "label": "Set",
                        "tapAction": ["functionCall": ["call": "setValue", "args": ["path": "/data/tab", "value": "details"]]],
                    ],
                    [
                        "id": "btn-copy", "component": "LPButton_Default", "label": "Copy",
                        "tapAction": ["functionCall": ["call": "copyText", "args": ["text": ["path": "/data/snippet"]]]],
                    ],
                    [
                        "id": "txt", "component": "LPText_Default", "role": "body",
                        "text": ["path": "/data/tab"], "visible": ["path": "/data/expanded"],
                    ],
                    [
                        "id": "list-a", "component": "LPStack_Default", "axis": "vertical", "gap": "sm",
                        "align": "stretch", "justify": "start", "wrap": false,
                        "children": ["componentId": "row-aegis", "path": "/data/items"],
                    ],
                    [
                        "id": "list-b", "component": "LPStack_Default", "axis": "vertical", "gap": "sm",
                        "align": "stretch", "justify": "start", "wrap": false,
                        "children": ["componentId": "row-aegis", "path": "/data/items"],
                    ],
                    ["id": "row-aegis", "component": "LPAegisBlock_Default", "fallback": ["strategy": "replace_with_text", "text": "Row Fallback"]],
                ],
                "dataModel": [
                    "data": ["expanded": false, "tab": "summary", "snippet": "swift test", "items": [["name": "r0"], ["name": "r1"]]],
                    "runtimeState": ["answerState": "done"],
                ],
            ],
        ]
        let state = try WidgetSurfaceDecoder.decode(Data(try artifact([created], 0).utf8))
        let toggleNode = state.surface.root.children[0]
        let copyNode = state.surface.root.children[2]
        let txtNode = state.surface.root.children[3]

        XCTAssertEqual(toggleNode.actions["tapAction"]?.payload["path"] as? String, "/data/expanded")
        XCTAssertEqual(copyNode.actions["tapAction"]?.payload["text"] as? String, "swift test")
        XCTAssertEqual(txtNode.props["visible"] as? Bool, false)

        let toggled = try state.toggleLocalFlag(path: "/data/expanded")
        XCTAssertEqual(toggled.surface.root.children[3].props["visible"] as? Bool, true)
        let updated = try toggled.setLocalValue(path: "/data/tab", value: "details")
        XCTAssertEqual(updated.surface.root.children[3].props["text"] as? String, "details")
        XCTAssertThrowsError(try state.toggleLocalFlag(path: "/runtimeState/answerState"))
        XCTAssertThrowsError(try state.setLocalValue(path: "/runtimeState/answerState", value: "done"))

        let listA = state.surface.root.children[4]
        let listB = state.surface.root.children[5]
        XCTAssertEqual(listA.children[1].id, listB.children[1].id)
        XCTAssertEqual(listA.children[1].renderPath, "root/4/1:row-aegis")
        XCTAssertEqual(listB.children[1].renderPath, "root/5/1:row-aegis")
    }

    func testLocalSetValueAndUserInputFollowLastWriteWinsThroughSubmit() throws {
        let created: [String: Any] = [
            "version": "v1.0",
            "createSurface": [
                "surfaceId": surfaceId,
                "catalogId": "https://littlepress.ai/catalogs/base",
                "components": [
                    [
                        "id": "root", "component": "LPStack_Default", "axis": "vertical", "gap": "sm",
                        "align": "stretch", "justify": "start", "wrap": false,
                        "children": ["btn-prefill", "booking-form"],
                    ],
                    [
                        "id": "btn-prefill", "component": "LPButton_Default", "label": "Prefill",
                        "tapAction": ["functionCall": ["call": "setValue", "args": ["path": "/data/guest", "value": "Grace"]]],
                    ],
                    [
                        "id": "booking-form", "component": "LPForm_Default",
                        "title": "Guest", "submitLabel": "Submit", "disabled": false,
                        "submitAction": ["event": ["name": "submit_guest", "context": ["guest": ["path": "/data/guest"]]]],
                        "children": ["guest-input"],
                    ],
                    [
                        "id": "guest-input", "component": "LPInputField_Default",
                        "fieldId": "guest", "valuePath": "/data/guest", "label": "Guest",
                        "inputType": "text", "validation": "none", "required": true, "disabled": false,
                    ],
                ],
                "dataModel": [
                    "data": ["guest": ""],
                    "runtimeState": ["answerState": "done"],
                ],
            ],
        ]
        var state = try WidgetSurfaceDecoder.decode(Data(try artifact([created], 0).utf8))

        // Path 1: setValue -> user input edit -> submit (manual edit wins in display and submit).
        state = try state.setLocalValue(path: "/data/guest", value: "Grace")
        XCTAssertEqual(state.surface.root.children[1].children[0].props["value"] as? String, "Grace")
        state = try state.update(valuePath: "/data/guest", value: "Ada")
        XCTAssertEqual(state.surface.root.children[1].children[0].props["value"] as? String, "Ada")
        XCTAssertEqual(state.surface.root.children[1].actions["submitAction"]?.payload["guest"] as? String, "Ada")

        // Path 2: user input edit -> setValue -> submit (later setValue wins in display and submit).
        state = try state.update(valuePath: "/data/guest", value: "Lin")
        XCTAssertEqual(state.surface.root.children[1].children[0].props["value"] as? String, "Lin")
        state = try state.setLocalValue(path: "/data/guest", value: "Grace")
        XCTAssertEqual(state.surface.root.children[1].children[0].props["value"] as? String, "Grace")
        XCTAssertEqual(state.surface.root.children[1].actions["submitAction"]?.payload["guest"] as? String, "Grace")

        // Scalar null parity with Web/Compose.
        state = try state.setLocalValue(path: "/data/guest", value: NSNull())
        XCTAssertTrue(state.surface.root.children[1].children[0].props["value"] is NSNull)
    }

    func testCheckboxLineThroughAndSliderMarksDecodeAcrossPlatforms() throws {
        let created: [String: Any] = [
            "version": "v1.0",
            "createSurface": [
                "surfaceId": surfaceId,
                "catalogId": "https://littlepress.ai/catalogs/base",
                "components": [
                    [
                        "id": "root", "component": "LPStack_Default", "axis": "vertical", "gap": "sm",
                        "align": "stretch", "justify": "start", "wrap": false,
                        "children": ["chk", "sld"],
                    ],
                    [
                        "id": "chk", "component": "LPCheckbox_Default",
                        "fieldId": "done", "valuePath": "/data/done", "label": "Ship release",
                        "required": false, "disabled": false, "lineThrough": true,
                    ],
                    [
                        "id": "sld", "component": "LPSlider_Default",
                        "fieldId": "seats", "valuePath": "/data/seats", "label": "Seats",
                        "min": 1, "max": 100, "step": 1, "disabled": false,
                        "marks": [["value": 1, "label": "1"], ["value": 50, "label": "50"], ["value": 100, "label": "100"]],
                    ],
                ],
                "dataModel": [
                    "data": ["done": true, "seats": 50],
                    "runtimeState": ["answerState": "streaming"],
                ],
            ],
        ]
        let state = try WidgetSurfaceDecoder.decode(Data(try artifact([created], 0).utf8))
        XCTAssertEqual(state.answerState, "streaming")
        XCTAssertEqual(state.surface.root.children[0].props["lineThrough"] as? Bool, true)
        let marks = try XCTUnwrap(state.surface.root.children[1].props["marks"] as? [[String: Any]])
        XCTAssertEqual(marks.count, 3)
        XCTAssertEqual((marks[1]["value"] as? NSNumber)?.doubleValue, 50)
        XCTAssertEqual(marks[1]["label"] as? String, "50")
    }

    #if canImport(UIKit)
    @available(iOS 18.0, *)
    func testLocalActionsAndAegisCapAndStreamingGating() throws {
        let created: [String: Any] = [
            "version": "v1.0",
            "createSurface": [
                "surfaceId": surfaceId,
                "catalogId": "https://littlepress.ai/catalogs/base",
                "components": [
                    [
                        "id": "root", "component": "LPStack_Default", "axis": "vertical", "gap": "sm",
                        "align": "stretch", "justify": "start", "wrap": false,
                        "children": ["btn-toggle", "btn-set", "btn-copy", "txt", "a0", "a1", "a2", "a3", "a4"],
                    ],
                    [
                        "id": "btn-toggle", "component": "LPButton_Default", "label": "Toggle",
                        "tapAction": ["functionCall": ["call": "toggleLocalFlag", "args": ["path": "/data/expanded"]]],
                    ],
                    [
                        "id": "btn-set", "component": "LPButton_Default", "label": "Set",
                        "tapAction": ["functionCall": ["call": "setValue", "args": ["path": "/data/tab", "value": "details"]]],
                    ],
                    [
                        "id": "btn-copy", "component": "LPButton_Default", "label": "Copy",
                        "tapAction": ["functionCall": ["call": "copyText", "args": ["text": ["path": "/data/snippet"]]]],
                    ],
                    [
                        "id": "txt", "component": "LPText_Default", "role": "body",
                        "text": ["path": "/data/tab"], "visible": ["path": "/data/expanded"],
                    ],
                    ["id": "a0", "component": "LPAegisBlock_Default", "visible": false, "fallback": ["strategy": "replace_with_text", "text": "F0"]],
                    ["id": "a1", "component": "LPAegisBlock_Default", "fallback": ["strategy": "replace_with_text", "text": "F1"]],
                    ["id": "a2", "component": "LPAegisBlock_Default", "fallback": ["strategy": "replace_with_text", "text": "F2"]],
                    ["id": "a3", "component": "LPAegisBlock_Default", "fallback": ["strategy": "replace_with_text", "text": "F3"]],
                    ["id": "a4", "component": "LPAegisBlock_Default", "fallback": ["strategy": "replace_with_text", "text": "F4"]],
                ],
                "dataModel": [
                    "data": ["expanded": false, "tab": "summary", "snippet": "swift test"],
                    "runtimeState": ["answerState": "done"],
                ],
            ],
        ]
        let state = try WidgetSurfaceDecoder.decode(Data(try artifact([created], 0).utf8))
        let toggleNode = state.surface.root.children[0]
        let setNode = state.surface.root.children[1]
        let copyNode = state.surface.root.children[2]
        let txtNode = state.surface.root.children[3]

        XCTAssertEqual(toggleNode.actions["tapAction"]?.payload["path"] as? String, "/data/expanded")
        XCTAssertEqual(copyNode.actions["tapAction"]?.payload["text"] as? String, "swift test")
        XCTAssertEqual(txtNode.props["visible"] as? Bool, false)

        let toggled = try state.toggleLocalFlag(path: "/data/expanded")
        XCTAssertEqual(toggled.surface.root.children[3].props["visible"] as? Bool, true)
        let updated = try toggled.setLocalValue(path: "/data/tab", value: "details")
        XCTAssertEqual(updated.surface.root.children[3].props["text"] as? String, "details")
        XCTAssertThrowsError(try state.toggleLocalFlag(path: "/runtimeState/answerState"))
        XCTAssertThrowsError(try state.setLocalValue(path: "/runtimeState/answerState", value: "done"))

        let admitted = admittedAegisBlockIds(state.surface.root)
        XCTAssertEqual(admitted, Set(["root/5:a1", "root/6:a2", "root/7:a3"]))

        // Repeated list template: 1-row and 4-row instances plus public LittlePressWidgetSurface aegisBlockBuilder wiring.
        func validArtifact(_ id: String) -> [String: Any] {
            [
                "schema_version": "1.0",
                "artifact_id": "aegis-\(id)",
                "artifact_revision": 1,
                "bridge_version": 1,
                "runtime": ["id": "aegis-quickjs-ui", "version": "1.0.0", "manifest_sha256": String(repeating: "a", count: 64)],
                "source": ["asset_key": "\(id).js", "media_type": "text/javascript", "size_bytes": 128, "sha256": String(repeating: "b", count: 64)],
                "dependencies": [],
                "inputs": [:],
                "outputs": [:],
                "required_actions": [],
                "client_effects": [],
                "fallback": ["text": "Fallback \(id)"],
            ]
        }
        let repeatCreated: [String: Any] = [
            "version": "v1.0",
            "createSurface": [
                "surfaceId": surfaceId,
                "catalogId": "https://littlepress.ai/catalogs/base",
                "components": [
                    ["id": "root", "component": "LPStack_Default", "axis": "vertical", "gap": "sm", "align": "stretch", "justify": "start", "wrap": false, "children": ["componentId": "row-aegis", "path": "/data/items"]],
                    ["id": "row-aegis", "component": "LPAegisBlock_Default", "artifact": validArtifact("row"), "fallback": ["strategy": "replace_with_text", "text": "Row Fallback"]],
                ],
                "dataModel": [
                    "data": ["items": [["name": "r0"]]],
                    "runtimeState": ["answerState": "done"],
                ],
            ],
        ]
        let oneRowJson = try artifact([repeatCreated], 0)
        let oneRowState = try WidgetSurfaceDecoder.decode(Data(oneRowJson.utf8))
        XCTAssertEqual(admittedAegisBlockIds(oneRowState.surface.root), Set(["root/0:row-aegis"]))

        var fourRowsCreated = repeatCreated
        var fourPayload = try XCTUnwrap(fourRowsCreated["createSurface"] as? [String: Any])
        fourPayload["dataModel"] = [
            "data": ["items": [["name": "r0"], ["name": "r1"], ["name": "r2"], ["name": "r3"]]],
            "runtimeState": ["answerState": "done"],
        ]
        fourRowsCreated["createSurface"] = fourPayload
        let fourRowsState = try WidgetSurfaceDecoder.decode(Data(try artifact([fourRowsCreated], 0).utf8))
        XCTAssertEqual(admittedAegisBlockIds(fourRowsState.surface.root), Set(["root/0:row-aegis", "root/1:row-aegis", "root/2:row-aegis"]))

        // Two sibling lists sharing the same row template and 2-row data: 3 admitted total, 4th excluded.
        let sharedCreated: [String: Any] = [
            "version": "v1.0",
            "createSurface": [
                "surfaceId": surfaceId,
                "catalogId": "https://littlepress.ai/catalogs/base",
                "components": [
                    ["id": "root", "component": "LPStack_Default", "axis": "vertical", "gap": "sm", "align": "stretch", "justify": "start", "wrap": false, "children": ["list-a", "list-b"]],
                    ["id": "list-a", "component": "LPStack_Default", "axis": "vertical", "gap": "sm", "align": "stretch", "justify": "start", "wrap": false, "children": ["componentId": "row-aegis", "path": "/data/items"]],
                    ["id": "list-b", "component": "LPStack_Default", "axis": "vertical", "gap": "sm", "align": "stretch", "justify": "start", "wrap": false, "children": ["componentId": "row-aegis", "path": "/data/items"]],
                    ["id": "row-aegis", "component": "LPAegisBlock_Default", "artifact": validArtifact("row"), "fallback": ["strategy": "replace_with_text", "text": "Row Fallback"]],
                ],
                "dataModel": [
                    "data": ["items": [["name": "r0"], ["name": "r1"]]],
                    "runtimeState": ["answerState": "done"],
                ],
            ],
        ]
        let sharedState = try WidgetSurfaceDecoder.decode(Data(try artifact([sharedCreated], 0).utf8))
        let sharedAdmitted = admittedAegisBlockIds(sharedState.surface.root)
        XCTAssertEqual(sharedAdmitted, Set(["root/0/0:row-aegis", "root/0/1:row-aegis", "root/1/0:row-aegis"]))
        let listA = sharedState.surface.root.children[0]
        let listB = sharedState.surface.root.children[1]
        XCTAssertEqual(listA.children[1].id, listB.children[1].id)
        XCTAssertTrue(sharedAdmitted.contains(listA.children[1].renderPath))
        XCTAssertFalse(sharedAdmitted.contains(listB.children[1].renderPath))

        // Public snapshot, stream, and static entries accept `aegisBlockBuilder`.
        let hook: StaticAegisBlockBuilder = { node, _ in AnyView(SwiftUI.Text("Mounted \(node.id)")) }
        _ = LittlePressWidgetSurface(bundleJson: oneRowJson, aegisBlockBuilder: hook)
        _ = LittlePressWidgetSurface(stream: LittlePressSurfaceStream(), aegisBlockBuilder: hook)
        _ = StaticSurfaceView(surface: oneRowState.surface, aegisBlockBuilder: hook)

        var toggledPath: String?
        var setPair: (String, String)?
        var copiedText: String?
        let streamingCtx = StaticRenderContext(
            extensions: [:], images: [:], rendererHints: [:], surfaceId: state.surfaceId, interactive: true,
            answerStreaming: true,
            onLocalToggle: { toggledPath = $0; return true },
            onLocalSetValue: { setPair = ($0, $1 as? String ?? ""); return true },
            onCopyText: { copiedText = $0 }
        )
        for node in [toggleNode, setNode, copyNode] {
            XCTAssertTrue(streamingCtx.actionAvailable(node))
            streamingCtx.dispatchAction(node)
        }
        XCTAssertNil(toggledPath)
        XCTAssertNil(setPair)
        XCTAssertNil(copiedText)

        let doneCtx = StaticRenderContext(
            extensions: [:], images: [:], rendererHints: [:], surfaceId: state.surfaceId, interactive: true,
            answerStreaming: false,
            onLocalToggle: { toggledPath = $0; return true },
            onLocalSetValue: { setPair = ($0, $1 as? String ?? ""); return true },
            onCopyText: { copiedText = $0 }
        )
        for node in [toggleNode, setNode, copyNode] { doneCtx.dispatchAction(node) }
        XCTAssertEqual(toggledPath, "/data/expanded")
        XCTAssertEqual(setPair?.0, "/data/tab")
        XCTAssertEqual(setPair?.1, "details")
        XCTAssertEqual(copiedText, "swift test")
    }

    @available(iOS 18.0, *)
    func testFormControlsStreamingGatingCheckboxLineThroughAndSliderMarks() throws {
        let created: [String: Any] = [
            "version": "v1.0",
            "createSurface": [
                "surfaceId": surfaceId,
                "catalogId": "https://littlepress.ai/catalogs/base",
                "components": [
                    [
                        "id": "root", "component": "LPForm_Default",
                        "title": "Preferences", "submitLabel": "Save", "disabled": false,
                        "submitAction": ["event": ["name": "save", "context": [:]]],
                        "children": ["f-input", "f-check", "f-slider"],
                    ],
                    [
                        "id": "f-input", "component": "LPInputField_Default",
                        "fieldId": "name", "valuePath": "/data/name", "label": "Name",
                        "inputType": "text", "validation": "none", "required": false, "disabled": false,
                    ],
                    [
                        "id": "f-check", "component": "LPCheckbox_Default",
                        "fieldId": "done", "valuePath": "/data/done", "label": "Ship release",
                        "required": false, "disabled": false, "lineThrough": true,
                    ],
                    [
                        "id": "f-slider", "component": "LPSlider_Default",
                        "fieldId": "seats", "valuePath": "/data/seats", "label": "Seats",
                        "min": 1, "max": 100, "step": 1, "disabled": false,
                        "marks": [
                            ["value": 100, "label": "100+"],
                            ["value": 1, "label": "1 seat"],
                            ["value": 50, "label": "50"],
                            ["value": 50],
                            ["value": 250, "label": "Out"],
                        ],
                    ],
                ],
                "dataModel": [
                    "data": ["name": "Ada", "done": true, "seats": 1],
                    "runtimeState": ["answerState": "streaming"],
                ],
            ],
        ]
        let state = try WidgetSurfaceDecoder.decode(Data(try artifact([created], 0).utf8))
        let inputNode = state.surface.root.children[0]
        let checkNode = state.surface.root.children[1]
        let sliderNode = state.surface.root.children[2]

        XCTAssertEqual(checkNode.props["lineThrough"] as? Bool, true)
        let marks = staticSliderMarks(sliderNode.props, minimum: 1, maximum: 100)
        XCTAssertEqual(marks.map(\.value), [1, 50, 100])
        XCTAssertEqual(marks.map(\.label), ["1 seat", "50", "100+"])
        XCTAssertEqual(staticSliderValueLabel(value: 1, marks: marks), "1 seat")
        XCTAssertEqual(staticSliderValueLabel(value: 25, marks: marks), "25")
        XCTAssertEqual(staticSliderValueLabel(value: 25.5, marks: marks), "25.5")
        XCTAssertEqual(staticSliderValueLabel(value: 100, marks: marks), "100+")

        // Narrow 320pt stress case with 5 multi-word marks: 0pt overlap for every active value.
        let fiveMarks = [
            StaticSliderMark(value: 0, label: "Starter", fraction: 0),
            StaticSliderMark(value: 25, label: "Small team", fraction: 0.25),
            StaticSliderMark(value: 50, label: "Growing team", fraction: 0.5),
            StaticSliderMark(value: 75, label: "Advanced team", fraction: 0.75),
            StaticSliderMark(value: 100, label: "Enterprise", fraction: 1),
        ]
        let widths: [Double] = [44, 68, 84, 92, 62]
        let wide = selectVisibleSliderMarkLabels(marks: fiveMarks, labelWidths: widths, containerWidth: 600, gap: 8, currentValue: 50)
        XCTAssertEqual(wide.visible, Set([0, 1, 2, 3, 4]))
        for activeMark in fiveMarks {
            let narrow = selectVisibleSliderMarkLabels(marks: fiveMarks, labelWidths: widths, containerWidth: 272, gap: 8, currentValue: activeMark.value)
            let ordered = narrow.visible.sorted()
            XCTAssertTrue(ordered.contains(0) && ordered.contains(4))
            for i in 1..<ordered.count {
                let prev = ordered[i - 1]
                let curr = ordered[i]
                let prevRight = (narrow.lefts[prev] ?? 0) + widths[prev]
                let currLeft = narrow.lefts[curr] ?? 0
                XCTAssertLessThanOrEqual(prevRight + 8, currLeft)
            }
            if activeMark.value == 50 {
                XCTAssertEqual(ordered, [0, 2, 4])
            }
        }

        // An oversized mark label wider than the track collapses under-track labels instead of overflowing.
        let oversizedMarks = [
            StaticSliderMark(value: 0, label: "Enterprise with priority onboarding and 24/7 admin support", fraction: 0),
            StaticSliderMark(value: 100, label: "Enterprise", fraction: 1),
        ]
        let overflowNarrow = selectVisibleSliderMarkLabels(marks: oversizedMarks, labelWidths: [352, 62], containerWidth: 248, gap: 8, currentValue: 0)
        XCTAssertTrue(overflowNarrow.visible.isEmpty)
        let overflowWide = selectVisibleSliderMarkLabels(marks: oversizedMarks, labelWidths: [352, 62], containerWidth: 520, gap: 8, currentValue: 0)
        XCTAssertEqual(overflowWide.visible, Set([0, 1]))

        var changes: [String] = []
        let streamingCtx = StaticRenderContext(
            extensions: [:], images: [:], rendererHints: [:], surfaceId: state.surfaceId,
            onInputChange: { changes.append("\($0.valuePath)=\($0.value)") },
            interactive: true,
            answerStreaming: true
        )
        streamingCtx.updateInput(inputNode, value: "Grace")
        streamingCtx.updateInput(checkNode, value: false)
        streamingCtx.updateInput(sliderNode, value: 50)
        XCTAssertTrue(changes.isEmpty)

        let doneCtx = StaticRenderContext(
            extensions: [:], images: [:], rendererHints: [:], surfaceId: state.surfaceId,
            onInputChange: { changes.append("\($0.valuePath)=\($0.value)") },
            interactive: true,
            answerStreaming: false
        )
        doneCtx.updateInput(inputNode, value: "Grace")
        doneCtx.updateInput(checkNode, value: false)
        doneCtx.updateInput(sliderNode, value: 50)
        XCTAssertEqual(changes, ["/data/name=Grace", "/data/done=false", "/data/seats=50"])
    }

    @available(iOS 18.0, *)
    func testLocalSetValueAndUserInputFollowLastWriteWinsViaRenderContext() async throws {
        let created: [String: Any] = [
            "version": "v1.0",
            "createSurface": [
                "surfaceId": surfaceId,
                "catalogId": "https://littlepress.ai/catalogs/base",
                "components": [
                    [
                        "id": "root", "component": "LPStack_Default", "axis": "vertical", "gap": "sm",
                        "align": "stretch", "justify": "start", "wrap": false,
                        "children": ["btn-prefill", "booking-form"],
                    ],
                    [
                        "id": "btn-prefill", "component": "LPButton_Default", "label": "Prefill",
                        "tapAction": ["functionCall": ["call": "setValue", "args": ["path": "/data/guest", "value": "Grace"]]],
                    ],
                    [
                        "id": "booking-form", "component": "LPForm_Default",
                        "title": "Guest", "submitLabel": "Submit", "disabled": false,
                        "submitAction": ["event": ["name": "submit_guest", "context": ["guest": ["path": "/data/guest"]]]],
                        "children": ["guest-input"],
                    ],
                    [
                        "id": "guest-input", "component": "LPInputField_Default",
                        "fieldId": "guest", "valuePath": "/data/guest", "label": "Guest",
                        "inputType": "text", "validation": "none", "required": true, "disabled": false,
                    ],
                ],
                "dataModel": [
                    "data": ["guest": ""],
                    "runtimeState": ["answerState": "done"],
                ],
            ],
        ]
        var state = try WidgetSurfaceDecoder.decode(Data(try artifact([created], 0).utf8))
        var submitted: [String] = []
        final class RecordingHandler: WidgetActionHandler {
            let record: (String) -> Void
            init(record: @escaping (String) -> Void) { self.record = record }
            func canHandle(_ action: WidgetAction) throws -> Bool { action.name == "submit_guest" }
            func execute(_ invocation: WidgetActionInvocation) async throws -> ActionOutcome {
                record(invocation.action.payload["guest"] as? String ?? "")
                return .succeeded(message: "Saved")
            }
        }
        let handler = RecordingHandler { submitted.append($0) }
        func makeCtx(_ session: WidgetActionSession) -> StaticRenderContext {
            StaticRenderContext(
                extensions: [:], images: [:], rendererHints: [:], surfaceId: state.surfaceId,
                onInputChange: { change in
                    if let next = try? state.update(valuePath: change.valuePath, value: change.value) {
                        state = next
                    }
                },
                interactive: true,
                actionSession: session,
                actionRoot: state.surface.root,
                actionHandler: handler,
                onLocalSetValue: { path, value in
                    guard let next = try? state.setLocalValue(path: path, value: value) else { return false }
                    state = next
                    return true
                }
            )
        }

        // Path 1: setValue -> user input edit -> submit.
        let session1 = WidgetActionSession()
        makeCtx(session1).dispatchAction(state.surface.root.children[0])
        XCTAssertEqual(state.surface.root.children[1].children[0].props["value"] as? String, "Grace")
        makeCtx(session1).updateInput(state.surface.root.children[1].children[0], value: "Ada")
        XCTAssertEqual(state.surface.root.children[1].children[0].props["value"] as? String, "Ada")
        makeCtx(session1).dispatchAction(state.surface.root.children[1], actionKey: "submitAction")
        try await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertEqual(submitted, ["Ada"])

        // Path 2: user input edit -> setValue -> submit.
        let session2 = WidgetActionSession()
        makeCtx(session2).updateInput(state.surface.root.children[1].children[0], value: "Lin")
        XCTAssertEqual(state.surface.root.children[1].children[0].props["value"] as? String, "Lin")
        makeCtx(session2).dispatchAction(state.surface.root.children[0])
        XCTAssertEqual(state.surface.root.children[1].children[0].props["value"] as? String, "Grace")
        makeCtx(session2).dispatchAction(state.surface.root.children[1], actionKey: "submitAction")
        try await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertEqual(submitted, ["Ada", "Grace"])
    }
    #endif

    private func streamed(to revision: Int) throws -> LittlePressSurfaceStream {
        let stream = LittlePressSurfaceStream()
        stream.snapshot(try artifact([create], 0))
        for index in 0..<revision { stream.update(try update(Int64(index), Int64(index + 1), [steps[index]])) }
        XCTAssertEqual(stream.revision, Int64(revision))
        return stream
    }

    /// The tree as drawn: component, source id, props and children, in a stable text form.
    private func describe(_ node: StaticNode) -> String {
        let props = (try? JSONSerialization.data(withJSONObject: node.props, options: [.sortedKeys])).map { String(decoding: $0, as: UTF8.self) } ?? "?"
        return "\(node.component)#\(node.sourceId)\(props)[\(node.children.map(describe).joined(separator: ","))]"
    }

    private func dataModel(_ path: String, _ value: String) -> [String: Any] {
        ["version": "v1.0", "updateDataModel": ["surfaceId": surfaceId, "path": path, "value": value]]
    }

    private func retarget(_ message: [String: Any], _ surface: String) -> [String: Any] {
        var copy = message
        let operation = message.keys.first { $0 != "version" }!
        var payload = message[operation] as! [String: Any]
        payload["surfaceId"] = surface
        copy[operation] = payload
        return copy
    }

    private func update(_ base: Int64, _ revision: Int64, _ messages: [[String: Any]], surface: String? = nil) throws -> String {
        let object: [String: Any] = ["contract_version": "1.0", "surface_id": surface ?? surfaceId, "base_revision": base, "revision": revision, "messages": messages]
        return String(decoding: try JSONSerialization.data(withJSONObject: object), as: UTF8.self)
    }

    private func artifact(_ messages: [[String: Any]], _ revision: Int64) throws -> String {
        let created = try XCTUnwrap(messages.first?["createSurface"] as? [String: Any])
        let pin: [String: Any] = ["version": "v1.0", "schema": "agent_to_renderer", "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48", "media_type": "application/a2ui+json"]
        let object: [String: Any] = ["surface_id": created["surfaceId"] ?? NSNull(), "revision": revision, "catalog": ["id": created["catalogId"] ?? NSNull()], "protocol": pin, "messages": messages]
        return String(decoding: try JSONSerialization.data(withJSONObject: object), as: UTF8.self)
    }
}
