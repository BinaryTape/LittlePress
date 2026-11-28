#if canImport(UIKit)
import XCTest
import SwiftUI
import UIKit
@testable import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

/// A Host `saveFile` that records each file and finishes only when the test says so.
@MainActor private final class RecordingSaver {
    struct Call { let name: String; let mime: String; let bytes: Data }
    var calls: [Call] = []
    private var waiting: [CheckedContinuation<LittlePressSaveResult, Error>] = []

    var saveFile: LittlePressFileSaver {
        { [unowned self] name, mime, bytes in
            self.calls.append(Call(name: name, mime: mime, bytes: bytes))
            return try await withCheckedThrowingContinuation { self.waiting.append($0) }
        }
    }
    func finish(_ result: Result<LittlePressSaveResult, Error>) {
        waiting.forEach { $0.resume(with: result) }
        waiting.removeAll()
    }
}

private struct SaveFailed: Error {}

/// `LPDownload_Default` drawn by the real renderer on the iOS Simulator
/// (`xcodebuild test -scheme LittlePressSDK-Package`); the bytes are checked in `DownloadExportTests`.
@available(iOS 18.0, *)
@MainActor final class StaticDownloadRenderTests: XCTestCase {
    private let label = "Download CSV"
    private let rows: [[String: Any]] = [["x": 1, "y": -2.5, "label": "A"], ["x": 2, "y": 0, "label": "B, the second"]]
    private let csv = "\u{FEFF}x,y,label\r\n1,-2.5,A\r\n2,0,\"B, the second\"\r\n"

    override func setUp() { super.setUp(); TestAccessibility.automation(true) }
    override func tearDown() { TestAccessibility.automation(false); super.tearDown() }

    private func bundle(rows: Any? = nil, columns: [String]? = ["x", "y", "label"], streaming: Bool = false, locale: String? = nil) throws -> Data {
        let pin: [String: Any] = ["version": "v1.0", "schema": "agent_to_renderer", "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48", "media_type": "application/a2ui+json"]
        var download: [String: Any] = ["id": "save", "component": "LPDownload_Default", "data": ["path": "/data/points"],
                                       "format": "csv", "filename": "../scatter.csv", "label": label]
        if let columns { download["columns"] = columns }
        let components: [[String: Any]] = [
            ["id": "root", "component": "LPStack_Default", "axis": "vertical", "children": ["intro", "save"]],
            ["id": "intro", "component": "LPText_Default", "text": "Points"],
            download,
        ]
        var model: [String: Any] = ["data": ["points": rows ?? self.rows]]
        if streaming { model["runtimeState"] = ["answerState": "streaming"] }
        var create: [String: Any] = ["surfaceId": "test", "catalogId": "catalog", "components": components, "dataModel": model]
        if let locale { create["metadata"] = ["extensions": ["littlepress": ["locale": locale]]] }
        let messages: [[String: Any]] = [["version": "v1.0", "createSurface": create]]
        return try JSONSerialization.data(withJSONObject: ["surface_id": "test", "catalog": ["id": "catalog"], "protocol": pin, "messages": messages])
    }

    private func host<V: View>(_ view: V) -> UIHostingController<AnyView> {
        let controller = UIHostingController(rootView: AnyView(view.frame(width: 390).frame(maxHeight: .infinity, alignment: .top)))
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 600))
        window.rootViewController = controller
        window.isHidden = false
        addTeardownBlock { @MainActor in window.isHidden = true }
        settle(controller, 1)
        return controller
    }
    private func settle(_ controller: UIViewController, _ seconds: Double = 0.4) {
        controller.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(seconds))
        controller.view.layoutIfNeeded()
    }
    private func elements(_ controller: UIViewController) -> [NSObject] { TestAccessibility.elements(controller.view) }
    private func labels(_ controller: UIViewController) -> [String] { elements(controller).compactMap(\.accessibilityLabel) }
    private func button(_ controller: UIViewController) throws -> NSObject {
        try XCTUnwrap(elements(controller).first { $0.accessibilityLabel == label }, "\(labels(controller))")
    }
    /// The widget with `saver` as its Host `saveFile`.
    private func widget(_ data: Data, saver: RecordingSaver) -> UIHostingController<AnyView> {
        host(LittlePressWidgetSurface(bundleJson: String(decoding: data, as: UTF8.self), saveFile: saver.saveFile))
    }

    func testWithNoWayToSaveTheButtonIsNotDrawn() throws {
        let widget = try WidgetSurfaceDecoder.decode(try bundle())
        func drawn(saveFile: LittlePressFileSaver?, platform: Bool) -> [String] {
            labels(host(StaticSurfaceView(surface: widget.surface, extensions: [:], images: [:], isDarkTheme: false, surfaceId: widget.surfaceId,
                                          onInputChange: { _ in }, interactive: true, saveFile: saveFile, platformSavesFiles: platform)))
        }
        let none = drawn(saveFile: nil, platform: false)
        XCTAssertTrue(none.contains("Points"), "\(none)")
        XCTAssertFalse(none.contains(label), "no fallback text either: \(none)")
        XCTAssertTrue(drawn(saveFile: nil, platform: true).contains(label), "the share sheet saves it")
        XCTAssertTrue(drawn(saveFile: RecordingSaver().saveFile, platform: false).contains(label), "the Host saves it")
        // On iOS a Widget without a Host `saveFile` offers the share sheet.
        XCTAssertTrue(DownloadShareSheet.isAvailable)
        XCTAssertTrue(labels(host(LittlePressWidgetSurface(bundleJson: String(decoding: try bundle(), as: UTF8.self)))).contains(label))
    }

    func testTheHostGetsTheSanitisedNameTheMimeAndTheBytesOnce() throws {
        let saver = RecordingSaver()
        let controller = widget(try bundle(), saver: saver)
        let save = try button(controller)
        XCTAssertTrue(save.accessibilityTraits.contains(.button))
        XCTAssertFalse(save.accessibilityTraits.contains(.notEnabled))
        XCTAssertTrue(save.accessibilityActivate())
        settle(controller)
        XCTAssertEqual(saver.calls.count, 1)
        XCTAssertEqual(saver.calls.first?.name, "scatter.csv")
        XCTAssertEqual(saver.calls.first?.mime, "text/csv;charset=utf-8")
        XCTAssertEqual(saver.calls.first?.bytes, Data(csv.utf8))

        // While the Host saves, the button is busy and further taps are ignored.
        XCTAssertTrue(try button(controller).accessibilityTraits.contains(.notEnabled))
        _ = try button(controller).accessibilityActivate()
        settle(controller)
        XCTAssertEqual(saver.calls.count, 1)

        saver.finish(.success(.saved))
        settle(controller)
        XCTAssertFalse(try button(controller).accessibilityTraits.contains(.notEnabled))
        XCTAssertEqual(labels(controller), ["Points", label], "saved: nothing is drawn under the button")
    }

    func testACancelledSaveGoesBackToIdleWithoutAnError() throws {
        let saver = RecordingSaver()
        let controller = widget(try bundle(), saver: saver)
        XCTAssertTrue(try button(controller).accessibilityActivate())
        settle(controller)
        saver.finish(.success(.cancelled))
        settle(controller)
        XCTAssertFalse(try button(controller).accessibilityTraits.contains(.notEnabled))
        XCTAssertEqual(labels(controller), ["Points", label])
    }

    func testAFailedSaveSaysSoUntilTheNextTap() throws {
        let saver = RecordingSaver()
        let controller = widget(try bundle(), saver: saver)
        XCTAssertTrue(try button(controller).accessibilityActivate())
        settle(controller)
        saver.finish(.failure(SaveFailed()))
        settle(controller)
        XCTAssertEqual(labels(controller), ["Points", label, "The file couldn't be saved. Try again."])
        XCTAssertFalse(try button(controller).accessibilityTraits.contains(.notEnabled), "a retry is allowed")

        XCTAssertTrue(try button(controller).accessibilityActivate())
        settle(controller)
        XCTAssertEqual(saver.calls.count, 2)
        XCTAssertEqual(labels(controller), ["Points", label], "the next tap clears the message")
        saver.finish(.success(.saved))
    }

    func testDataThatCannotBeWrittenNeverReachesTheHost() throws {
        let saver = RecordingSaver()
        // Objects without `columns`.
        let invalid = widget(try bundle(columns: nil), saver: saver)
        XCTAssertTrue(try button(invalid).accessibilityActivate())
        settle(invalid)
        XCTAssertEqual(labels(invalid), ["Points", label, "This data can't be saved as a file."])

        let big = [["x"]] + Array(repeating: [String(repeating: "a", count: 1024)], count: 1100)
        let tooLarge = widget(try bundle(rows: big), saver: saver)
        XCTAssertTrue(try button(tooLarge).accessibilityActivate())
        settle(tooLarge)
        XCTAssertEqual(labels(tooLarge), ["Points", label, "This file is larger than 1 MB, so it can't be saved."])
        XCTAssertTrue(saver.calls.isEmpty)
    }

    func testAChineseSurfaceSaysItInChinese() throws {
        let saver = RecordingSaver()
        let invalid = widget(try bundle(columns: nil, locale: "zh-CN"), saver: saver)
        XCTAssertTrue(try button(invalid).accessibilityActivate())
        settle(invalid)
        XCTAssertEqual(labels(invalid).last, "这份数据无法保存为文件。")

        let failing = widget(try bundle(locale: "zh-CN"), saver: saver)
        XCTAssertTrue(try button(failing).accessibilityActivate())
        settle(failing)
        saver.finish(.failure(SaveFailed()))
        settle(failing)
        XCTAssertEqual(labels(failing).last, "文件没有保存成功，请重试。")
        XCTAssertEqual(DownloadCopy(chinese: true).saved("名单.json"), "已保存 名单.json")
        XCTAssertEqual(DownloadCopy(chinese: false).saved("scatter.csv"), "Saved scatter.csv")
        XCTAssertEqual(DownloadCopy(chinese: true).tooLarge, "文件超过 1 MB，无法保存。")
    }

    func testTheButtonWaitsWhileTheAnswerStreams() throws {
        let saver = RecordingSaver()
        let controller = widget(try bundle(streaming: true), saver: saver)
        XCTAssertTrue(try button(controller).accessibilityTraits.contains(.notEnabled))
        _ = try button(controller).accessibilityActivate()
        settle(controller)
        XCTAssertTrue(saver.calls.isEmpty)
    }

    func testAPreviewDrawsTheButtonReadOnly() throws {
        let preview = host(StaticSurfaceView(surface: try StaticSurfaceDecoder.decode(try bundle())))
        let save = try button(preview)
        XCTAssertTrue(save.accessibilityTraits.contains(.notEnabled))
        XCTAssertEqual(save.accessibilityValue, "Read only preview")
    }

    func testTheShareSheetFileIsNamedAndRemovedAfterwards() async throws {
        let bytes = Data(csv.utf8)
        var seen: URL?
        let result = try await DownloadShareSheet.withTemporaryFile(name: "scatter.csv", bytes: bytes) { file -> LittlePressSaveResult in
            seen = file
            XCTAssertEqual(file.lastPathComponent, "scatter.csv")
            XCTAssertEqual(try Data(contentsOf: file), bytes)
            return .saved
        }
        XCTAssertEqual(result, .saved)
        let file = try XCTUnwrap(seen)
        XCTAssertFalse(FileManager.default.fileExists(atPath: file.deletingLastPathComponent().path), "the directory is gone")

        var failed: URL?
        do {
            _ = try await DownloadShareSheet.withTemporaryFile(name: "scatter.csv", bytes: bytes) { file -> LittlePressSaveResult in
                failed = file
                throw SaveFailed()
            }
            XCTFail("the error is passed on")
        } catch is SaveFailed {}
        XCTAssertNotEqual(failed, file, "each file has its own directory")
        XCTAssertFalse(FileManager.default.fileExists(atPath: try XCTUnwrap(failed).deletingLastPathComponent().path))
    }
}
#endif
