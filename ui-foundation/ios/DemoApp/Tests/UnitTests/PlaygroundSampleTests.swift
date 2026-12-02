import XCTest
import LittlePressContracts
import LittlePressSwiftUI
@testable import LittlePressDemo

/// Every packaged Answer recording and Report document, in both languages, read the way the
/// demo pages read them.
@MainActor final class PlaygroundSampleTests: XCTestCase {
    private let samples = PlaygroundSamples()
    private let languages = ["en", "zh"]

    func testEveryAnswerRecordingStreamsToAFinishedAnswer() throws {
        let entries = try samples.answerSamples()
        XCTAssertEqual(entries.map(\.id), ["loan-interactive", "booking-form", "mortgage", "dedupe", "compound", "appblock-counter", "appblock-host-image", "appblock-layered-sketch", "appblock-physics-canvas", "appblock-scene3d-graph", "appblock-cinematic-world", "appblock-cinematic-galaxy"])
        for entry in entries {
            for language in languages {
                let label = "\(entry.id).\(language)"
                let events = try samples.answerEvents(entry.id, language: language)
                guard case .snapshot(let first) = events.first else { return XCTFail("\(label) does not start with a snapshot") }
                XCTAssertGreaterThanOrEqual(events.count, 5, "\(label) should include intermediate progress and a final event")

                let stream = LittlePressSurfaceStream()
                XCTAssertEqual(stream.snapshot(first), .applied(revision: 1), label)
                XCTAssertEqual(stream.shown?.answerState, "streaming", label)
                XCTAssertEqual(stream.shown?.surface.diagnostics, [], "\(label) snapshot")
                for (index, event) in events.dropFirst().enumerated() {
                    let result: SurfaceStreamResult
                    switch event {
                    case .snapshot(let json):
                        let value = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any]
                        let programs = value?["scripts"] as? [[String: Any]]
                        XCTAssertFalse(programs?.isEmpty ?? true, "\(label): an extra snapshot brings a program")
                        result = stream.snapshot(json)
                    case .update(let json):
                        result = stream.update(json)
                    }
                    guard case .applied = result else { return XCTFail("\(label): an event was not applied") }
                    // Every part drawn along the way, not only the finished answer, decodes cleanly.
                    XCTAssertEqual(stream.shown?.surface.diagnostics, [], "\(label) update \(index + 1)")
                }
                let shown = try XCTUnwrap(stream.shown, label)
                XCTAssertEqual(shown.answerState, "done", label)
                // Nothing the SwiftUI renderer would replace with a fallback either.
                XCTAssertEqual(StaticSurfaceView.diagnostics(surface: shown.surface), [], label)
                XCTAssertGreaterThan(shown.surface.root.children.count, 2, "\(label) has too few blocks")
                XCTAssertFalse(text(shown.surface.root).isEmpty, label)
            }
        }
    }

    /// The same playback the page uses, all at once: nothing refused and the answer done.
    func testPlaybackAppliesEveryEvent() throws {
        let events = try samples.answerEvents("mortgage", language: "en")
        let playback = AnswerPlayback(events: events, paced: false)
        XCTAssertTrue(playback.done)
        XCTAssertFalse(playback.playing)
        XCTAssertEqual(playback.refused, [])
        XCTAssertEqual(playback.snapshots + playback.updates, events.count)
        XCTAssertTrue(playback.status.hasSuffix(cityWalkText("done", "已完成")), playback.status)
        XCTAssertTrue(text(try XCTUnwrap(playback.stream.shown).surface.root).contains("Equal payments or equal principal?"))
    }

    func testPlaybackOwnsProgramsAndStopClearsThem() throws {
        let events = try samples.answerEvents("appblock-counter", language: "en")
        let playback = AnswerPlayback(events: events, paced: false)
        let program = try XCTUnwrap(playback.scripts.values.first)
        XCTAssertFalse(try XCTUnwrap(Data(base64Encoded: program)).isEmpty)
        XCTAssertEqual(playback.scripts.count, 1)
        playback.stop()
        XCTAssertTrue(playback.scripts.isEmpty)
    }

    func testEveryReportSectionPointsAtAHeadingInItsBody() throws {
        let entries = try samples.reportSamples()
        XCTAssertGreaterThanOrEqual(entries.count, 2)
        for entry in entries {
            for language in languages {
                let label = "\(entry.id).\(language)"
                let report = try samples.report(entry.id, language: language)
                XCTAssertFalse(report.title.isEmpty, label)
                XCTAssertFalse(report.question?.isEmpty ?? true, label)
                XCTAssertFalse(report.sections.isEmpty, label)
                let widget = try WidgetSurfaceDecoder.decode(Data(report.bodyJson.utf8))
                XCTAssertEqual(widget.surface.diagnostics, [], label)
                for section in report.sections {
                    let heading = try XCTUnwrap(find(widget.surface.root, section.componentId), "\(label) \(section.id)")
                    XCTAssertEqual(heading.props["text"] as? String, section.title, "\(label) \(section.id)")
                }
                XCTAssertEqual(Set(report.sections.map(\.componentId)).count, report.sections.count, label)
            }
        }
    }

    /// The packaged files carry only what the page shows: how the report was made stays out.
    func testPackagedReportsLeaveOutHowTheyWereMade() throws {
        for entry in try samples.reportSamples() {
            for language in languages {
                let url = try XCTUnwrap(Bundle.main.url(forResource: "\(entry.id).\(language)", withExtension: "json", subdirectory: "reports"))
                let document = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
                XCTAssertEqual(Set(document.keys), ["format_version", "title", "question", "issues", "sections", "body"], entry.id)
            }
        }
    }

    /// Opening the page on a sample that cannot be read leaves the picker usable, and choosing
    /// another sample clears the error and waits for Play.
    func testTheAnswerPageRecoversFromABrokenSample() throws {
        let language = PlaygroundSamples.language
        let bundle = try temporaryBundle([
            "answers/index.json": #"{"version": 1, "samples": [{"id": "broken", "title": {"en": "Broken", "zh": "坏的"}}, {"id": "mortgage", "title": {"en": "Mortgage", "zh": "房贷"}}]}"#,
            "answers/broken.\(language).json": "not json",
            "answers/mortgage.\(language).json": try packaged("answers/mortgage.\(language).json"),
        ])
        let model = AnswerSampleModel(samples: PlaygroundSamples(bundle: bundle))
        model.load()
        XCTAssertNil(model.listError)
        XCTAssertEqual(model.entries.map(\.id), ["broken", "mortgage"])
        XCTAssertEqual(model.selected, "broken")
        XCTAssertEqual(model.sampleError, PlaygroundSampleError.unreadable("answers/broken.\(language).json").errorDescription)
        model.play()
        XCTAssertNil(model.playback, "Nothing to play")

        model.select("mortgage")
        XCTAssertNil(model.sampleError)
        XCTAssertNotNil(model.events)
        XCTAssertNil(model.playback, "A sample waits for Play")
        model.play()
        let playback = try XCTUnwrap(model.playback)
        XCTAssertTrue(playback.playing)

        // Back to the broken one: the playback stops and the error returns.
        model.select("broken")
        XCTAssertFalse(playback.playing)
        XCTAssertNil(model.playback)
        XCTAssertNotNil(model.sampleError)
    }

    /// Choosing a report that cannot be read shows why; choosing a good one afterwards shows it.
    func testTheReportPageRecoversFromABrokenReport() throws {
        let language = PlaygroundSamples.language
        let bundle = try temporaryBundle([
            "reports/index.json": #"{"version": 1, "reports": [{"id": "field-ops-1", "title": {"en": "Field", "zh": "现场"}}, {"id": "broken", "title": {"en": "Broken", "zh": "坏的"}}]}"#,
            "reports/field-ops-1.\(language).json": try packaged("reports/field-ops-1.\(language).json"),
            "reports/broken.\(language).json": #"{"format_version": "0", "title": "No sections"}"#,
        ])
        let model = ReportSampleModel(samples: PlaygroundSamples(bundle: bundle))
        model.load()
        XCTAssertEqual(model.report?.id, "field-ops-1")
        XCTAssertNil(model.reportError)

        model.select("broken")
        XCTAssertNil(model.report)
        XCTAssertEqual(model.reportError, PlaygroundSampleError.unreadable("reports/broken.\(language).json").errorDescription)

        model.select("field-ops-1")
        XCTAssertNil(model.reportError)
        XCTAssertEqual(model.report?.id, "field-ops-1")
    }

    func testAMissingListIsReportedInTheInterfaceLanguage() throws {
        let model = ReportSampleModel(samples: PlaygroundSamples(bundle: try temporaryBundle([:])))
        model.load()
        XCTAssertEqual(model.listError, PlaygroundSampleError.missing("reports/index.json").errorDescription)
        XCTAssertEqual(model.listError, cityWalkText("The app has no sample file reports/index.json.", "App 里没有样例文件 reports/index.json。"))
    }

    /// A folder with the given files, read the way the app reads its own bundle.
    private func temporaryBundle(_ files: [String: String]) throws -> Bundle {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        for (path, text) in files {
            let url = root.appendingPathComponent(path)
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data(text.utf8).write(to: url)
        }
        return try XCTUnwrap(Bundle(url: root))
    }

    private func packaged(_ path: String) throws -> String {
        let name = ((path as NSString).lastPathComponent as NSString).deletingPathExtension
        let url = try XCTUnwrap(Bundle.main.url(forResource: name, withExtension: "json", subdirectory: (path as NSString).deletingLastPathComponent))
        return try String(contentsOf: url, encoding: .utf8)
    }

    private func find(_ node: StaticNode, _ id: String) -> StaticNode? {
        if node.id == id { return node }
        for child in node.children { if let found = find(child, id) { return found } }
        return nil
    }

    /// All the plain text in a surface's components, for spot checks.
    private func text(_ node: StaticNode) -> String {
        var parts: [String] = []
        if let text = node.props["text"] as? String { parts.append(text) }
        if let spans = node.props["content"] as? [[String: Any]] { parts.append(spans.compactMap { $0["text"] as? String }.joined()) }
        return (parts + node.children.map(text)).joined(separator: "\n")
    }
}
