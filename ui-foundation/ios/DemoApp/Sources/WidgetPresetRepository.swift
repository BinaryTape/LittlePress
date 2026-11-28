import CryptoKit
import Foundation
import UIKit

/// The packaged Widget snapshots. The app reads only what it shipped with: no network, no
/// model, and no Playground source. Each bundle is checked against the hash the exporter
/// recorded, so a corrupted or swapped asset fails loudly instead of rendering.
struct WidgetPresetEntry: Decodable, Identifiable {
    let id: String
    let title: String
    let description: String
    let prompt: String
    let assetPath: String
    let sha256: String
    /// What made this saved result: a model provider, or `deterministic` for the offline engine.
    let providerId: String
    let model: String

    var isDeterministic: Bool { providerId == "deterministic" }
    /// A short, accurate source line for this result.
    var source: String { isDeterministic ? "offline deterministic engine" : model }
}

struct WidgetPresetCatalog: Decodable {
    let version: Int
    let sourceSha256: String
    let model: String
    let entries: [WidgetPresetEntry]

    /// "42 validated results: 35 generated with gpt-5.6-luna, 7 built by the offline
    /// deterministic engine." Counted per entry, because the catalog-level `model` names only
    /// the paid bake and later scenarios were built offline.
    var sourceSummary: String {
        var order: [String] = []
        var counts: [String: (entry: WidgetPresetEntry, count: Int)] = [:]
        for entry in entries {
            let key = "\(entry.providerId)/\(entry.model)"
            if counts[key] == nil { order.append(key); counts[key] = (entry, 0) }
            counts[key]?.count += 1
        }
        let parts = order.compactMap { counts[$0] }.map { group in
            group.entry.isDeterministic
                ? "\(group.count) built by the offline deterministic engine"
                : "\(group.count) generated with \(group.entry.model)"
        }
        if parts.count == 1, let only = order.first.flatMap({ counts[$0] }) {
            return only.entry.isDeterministic
                ? "\(entries.count) validated results built by the offline deterministic engine."
                : "\(entries.count) validated results generated with \(only.entry.model)."
        }
        return "\(entries.count) validated results: \(parts.joined(separator: ", "))."
    }
}

enum WidgetPresetError: Error, LocalizedError {
    case missing(String)
    case invalid(String)
    var errorDescription: String? {
        switch self {
        case .missing(let name): return "Packaged preset \(name) is missing."
        case .invalid(let detail): return detail
        }
    }
}

struct WidgetPresetRepository {
    private let bundle: Bundle

    init(bundle: Bundle = .main) { self.bundle = bundle }

    func loadCatalog() throws -> WidgetPresetCatalog {
        let catalog = try JSONDecoder().decode(WidgetPresetCatalog.self, from: try read("presets/index.json"))
        guard catalog.version == 1 else {
            throw WidgetPresetError.invalid("Unsupported preset catalog version: \(catalog.version)")
        }
        guard !catalog.entries.isEmpty else { throw WidgetPresetError.invalid("The preset catalog is empty.") }
        guard Set(catalog.entries.map(\.id)).count == catalog.entries.count else {
            throw WidgetPresetError.invalid("The preset catalog contains duplicate ids.")
        }
        return catalog
    }

    func loadBundle(_ entry: WidgetPresetEntry) throws -> String {
        guard entry.assetPath.hasPrefix("presets/"), !entry.assetPath.contains("..") else {
            throw WidgetPresetError.invalid("Invalid preset asset path.")
        }
        let data = try read(entry.assetPath)
        let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        guard digest == entry.sha256 else {
            throw WidgetPresetError.invalid("Preset bundle integrity check failed.")
        }
        guard let text = String(data: data, encoding: .utf8) else {
            throw WidgetPresetError.invalid("Preset bundle is not UTF-8.")
        }
        return text
    }

    /// Supply only exact URL strings backed by this app's bundled sample photos.
    func loadImages(for bundleJson: String) throws -> [String: UIImage] {
        let value = try JSONSerialization.jsonObject(with: Data(bundleJson.utf8))
        var requested = Set<String>()
        func collect(_ value: Any) {
            if let string = value as? String { requested.insert(string) }
            else if let object = value as? [String: Any] { object.values.forEach(collect) }
            else if let array = value as? [Any] { array.forEach(collect) }
        }
        collect(value)
        var images: [String: UIImage] = [:]
        for file in bundle.urls(forResourcesWithExtension: "webp", subdirectory: "images") ?? [] {
            let url = "https://littlepress.ai/samples/images/" + file.lastPathComponent
            guard requested.contains(url) else { continue }
            guard let image = UIImage(contentsOfFile: file.path) else { continue }
            images[url] = image
        }
        return images
    }

    /// `path` is always "presets/<name>.json": the exporter writes that shape and the app
    /// packages the directory as a folder reference, so the lookup stays exact.
    private func read(_ path: String) throws -> Data {
        let directory = (path as NSString).deletingLastPathComponent
        let file = (path as NSString).lastPathComponent
        guard let url = bundle.url(
            forResource: (file as NSString).deletingPathExtension,
            withExtension: (file as NSString).pathExtension,
            subdirectory: directory
        ) else { throw WidgetPresetError.missing(path) }
        return try Data(contentsOf: url)
    }
}
