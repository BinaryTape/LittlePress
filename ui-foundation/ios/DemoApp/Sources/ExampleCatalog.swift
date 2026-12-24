import Foundation

/// What an example is, which decides the screen that opens it.
enum ExampleKind: String { case program, widget, answer, report }

/// One example by kind and id, written `program/kyoto` in the launch environment.
struct ExampleRef: Hashable {
    let kind: ExampleKind
    let id: String
}

extension ExampleRef {
    init?(_ text: String?) {
        let parts = text?.split(separator: "/", maxSplits: 1) ?? []
        guard parts.count == 2, let kind = ExampleKind(rawValue: String(parts[0])) else { return nil }
        self.init(kind: kind, id: String(parts[1]))
    }
}

struct ExampleTitle: Decodable, Hashable {
    let en: String
    let zh: String

    var text: String { cityWalkText(en, zh) }
}

struct ExampleEntry: Decodable, Hashable, Identifiable {
    let id: String
    let title: ExampleTitle
}

struct PresetGroup: Decodable, Hashable, Identifiable {
    let id: String
    let title: ExampleTitle
    let presets: [ExampleEntry]
}

/// `examples/index.json` of `ui-foundation/demo-assets`, which both phone demos package: the
/// programs in the order they are shown, the saved widgets by what they are for, and the few of
/// those worth a picture. Each program and picture has `examples/thumbnails/<id>.webp`.
struct ExampleIndex: Decodable {
    let version: Int
    let programs: [ExampleEntry]
    let picturePresets: [ExampleEntry]
    let presetGroups: [PresetGroup]

    func group(of preset: String) -> PresetGroup? {
        presetGroups.first { group in group.presets.contains { $0.id == preset } }
    }
}

/// Everything 案例 lists, read once from the packaged files.
struct Examples {
    let index: ExampleIndex
    let presets: WidgetPresetCatalog
    let answers: [ExampleEntry]
    let reports: [ExampleEntry]

    /// Read on first use; the files are packaged, so what went wrong once goes wrong again.
    static let packaged = Result { try load() }

    static func load(_ bundle: Bundle = .main) throws -> Examples {
        guard let url = bundle.url(forResource: "examples/index", withExtension: "json") else { throw WidgetPresetError.missing("examples/index.json") }
        let index = try JSONDecoder().decode(ExampleIndex.self, from: Data(contentsOf: url))
        guard index.version == 1 else { throw WidgetPresetError.invalid("Unsupported example index version: \(index.version)") }
        let samples = PlaygroundSamples(bundle: bundle)
        return try Examples(
            index: index,
            presets: WidgetPresetRepository(bundle: bundle).loadCatalog(),
            answers: samples.answerSamples(),
            reports: samples.reportSamples()
        )
    }

    /// The examples `ref` is shown among, in their order.
    func neighbours(of ref: ExampleRef) -> [ExampleEntry] {
        switch ref.kind {
        case .program: index.programs
        case .widget: index.group(of: ref.id)?.presets ?? []
        case .answer: answers
        case .report: reports
        }
    }

    func title(of ref: ExampleRef) -> String? { neighbours(of: ref).first { $0.id == ref.id }?.title.text }
}
