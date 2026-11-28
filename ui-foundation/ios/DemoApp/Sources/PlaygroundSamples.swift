import Foundation
import LittlePressSwiftUI

/// The web Playground's Answer samples and Report presets, packaged with the app by the root
/// `playground/scripts/export-demo-samples.py`. The app reads only these files: no network and no model call.
struct PlaygroundSampleTitle: Decodable, Hashable {
    let en: String
    let zh: String
    var text: String { cityWalkText(en, zh) }
}

struct AnswerSampleEntry: Decodable, Identifiable, Hashable {
    let id: String
    let title: PlaygroundSampleTitle
}

/// One thing the Host sends the app while an answer is written: the first compiled artifact as a
/// whole `SurfaceArtifact`, then each later one as a `SurfaceUpdate`, both as JSON.
enum AnswerStreamEvent: Equatable {
    case snapshot(String)
    case update(String)
}

struct ReportSampleEntry: Decodable, Identifiable, Hashable {
    let id: String
    let title: PlaygroundSampleTitle
}

/// The fields shared by a Studio report and a saved report sample. The body is
/// one surface; each section points at the heading in it where the section starts.
struct ReportSample {
    let id: String
    let title: String
    let question: String?
    let issues: [String]
    let sections: [LittlePressReportSection]
    let bodyJson: String
}

/// Why a packaged file cannot be shown, in the interface language. Both carry the file's path
/// inside the app, such as `answers/mortgage.en.json`.
enum PlaygroundSampleError: Error, LocalizedError, Equatable {
    /// The app has no such file.
    case missing(String)
    /// The file is there but is not what the page reads: not JSON, or not the expected shape.
    case unreadable(String)
    var errorDescription: String? {
        switch self {
        case .missing(let path): return cityWalkText("The app has no sample file \(path).", "App 里没有样例文件 \(path)。")
        case .unreadable(let path): return cityWalkText("The sample file \(path) cannot be read.", "样例文件 \(path) 无法读取。")
        }
    }
}

struct PlaygroundSamples {
    /// The language of the packaged files that matches the interface: `en` or `zh`.
    static var language: String { cityWalkText("en", "zh") }

    private let bundle: Bundle

    init(bundle: Bundle = .main) { self.bundle = bundle }

    func answerSamples() throws -> [AnswerSampleEntry] {
        struct Index: Decodable { let version: Int; let samples: [AnswerSampleEntry] }
        let path = "answers/index.json"
        let data = try read(path)
        guard let index = try? JSONDecoder().decode(Index.self, from: data),
              index.version == 1, !index.samples.isEmpty else { throw PlaygroundSampleError.unreadable(path) }
        return index.samples
    }

    func answerEvents(_ id: String, language: String = PlaygroundSamples.language) throws -> [AnswerStreamEvent] {
        let path = "answers/\(id).\(language).json"
        let data = try read(path)
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let events = root["events"] as? [[String: Any]], !events.isEmpty else {
            throw PlaygroundSampleError.unreadable(path)
        }
        return try events.map { event in
            guard let body = event["body"] as? [String: Any], let json = Self.json(body) else {
                throw PlaygroundSampleError.unreadable(path)
            }
            switch event["kind"] as? String {
            case "snapshot": return .snapshot(json)
            case "update": return .update(json)
            default: throw PlaygroundSampleError.unreadable(path)
            }
        }
    }

    func reportSamples() throws -> [ReportSampleEntry] {
        struct Index: Decodable { let version: Int; let reports: [ReportSampleEntry] }
        let path = "reports/index.json"
        let data = try read(path)
        guard let index = try? JSONDecoder().decode(Index.self, from: data),
              index.version == 1, !index.reports.isEmpty else { throw PlaygroundSampleError.unreadable(path) }
        return index.reports
    }

    func report(_ id: String, language: String = PlaygroundSamples.language) throws -> ReportSample {
        let path = "reports/\(id).\(language).json"
        let data = try read(path)
        guard let document = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw PlaygroundSampleError.unreadable(path)
        }
        return try Self.report(document, id: id, invalid: PlaygroundSampleError.unreadable(path))
    }

    static func report(_ document: [String: Any], id: String, invalid: Error) throws -> ReportSample {
        guard document["format_version"] as? String == "0",
              let title = document["title"] as? String,
              let body = document["body"] as? [String: Any], let bodyJson = Self.json(body),
              let rawSections = document["sections"] as? [[String: Any]], !rawSections.isEmpty else {
            throw invalid
        }
        let sections = try rawSections.map { section in
            guard let id = section["id"] as? String, let title = section["title"] as? String,
                  let target = section["target"] as? [String: Any],
                  let componentId = target["component_id"] as? String else {
                throw invalid
            }
            return LittlePressReportSection(id: id, title: title, componentId: componentId)
        }
        let issues = (document["issues"] as? [[String: Any]] ?? []).compactMap { $0["message"] as? String }
        return ReportSample(id: id, title: title, question: document["question"] as? String, issues: issues,
                            sections: sections, bodyJson: bodyJson)
    }

    private static func json(_ value: [String: Any]) -> String? {
        guard let data = try? JSONSerialization.data(withJSONObject: value) else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    /// `path` is "<folder>/<name>.json": both folders are packaged as folder references.
    private func read(_ path: String) throws -> Data {
        let file = (path as NSString).lastPathComponent
        guard let url = bundle.url(forResource: (file as NSString).deletingPathExtension, withExtension: "json",
                                   subdirectory: (path as NSString).deletingLastPathComponent) else {
            throw PlaygroundSampleError.missing(path)
        }
        guard let data = try? Data(contentsOf: url) else { throw PlaygroundSampleError.unreadable(path) }
        return data
    }
}
