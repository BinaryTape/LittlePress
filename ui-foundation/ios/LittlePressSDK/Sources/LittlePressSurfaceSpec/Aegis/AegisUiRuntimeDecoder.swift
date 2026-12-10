import Foundation

/// Validates `aegis-quickjs-ui` bridge data against the Python owner's generated schemas. The
/// envelope has the first runtime's fields and three more kinds, `report` and `content_size` from
/// the page and `environment` from the Host, so it decodes into the same `AegisEnvelope`.
public enum AegisUiRuntimeDecoder {
    public static let runtimeId = "aegis-quickjs-ui"

    private static let schemas: [String: [String: Any]] = {
        let bytes = Data(aegisUiRuntimeSchemasJson.utf8)
        return (try! JSONSerialization.jsonObject(with: bytes)) as! [String: [String: Any]]
    }()

    public static func manifest(_ bytes: Data) throws -> AegisUiRuntimeManifest {
        let value = try AegisRuntimeDecoder.decode(bytes, schema: "manifest",
                                                   limit: AegisUiRuntimeLimits.manifestBytes, in: schemas)
        let manifest = try AegisRuntimeDecoder.project(value, as: AegisUiRuntimeManifest.self)
        let assets = manifest.assets
        let fixed = [assets.bootstrapHtml, assets.bootstrapScript, assets.displayScript, assets.workerScript]
        let total = (fixed + manifest.modules).reduce(Int64(0)) { $0 + $1.sizeBytes }
        guard total <= AegisUiRuntimeLimits.runtimeBytes,
              manifest.modules.count <= AegisUiRuntimeLimits.modules,
              Set(manifest.modules.map(\.assetKey)).count == manifest.modules.count else {
            throw AegisRuntimeDecodeError.invalidManifest
        }
        // A module is a script with a name of its own, as the Python owner checks.
        let reserved = Set(fixed.map(\.assetKey)).union(["manifest.json"])
        guard manifest.modules.allSatisfy({
            $0.mediaType == "text/javascript" && $0.assetKey.hasSuffix(".js") && !reserved.contains($0.assetKey) &&
                (1...Int64(AegisUiRuntimeLimits.runtimeBytes)).contains($0.sizeBytes)
        }) else { throw AegisRuntimeDecodeError.invalidManifest }
        switch manifest.runtimeVersion {
        case "2.0.0":
            guard manifest.imageLimits == nil else { throw AegisRuntimeDecodeError.invalidManifest }
        case "2.1.0", "2.2.0", "2.3.0":
            guard let limits = manifest.imageLimits,
                  limits.totalBytes >= limits.maxBytes,
                  Int64(limits.maxPixels) <= Int64(limits.maxSide) * Int64(limits.maxSide),
                  Set(limits.mediaTypes).count == limits.mediaTypes.count else {
                throw AegisRuntimeDecodeError.invalidManifest
            }
        default:
            throw AegisRuntimeDecodeError.invalidManifest
        }
        return manifest
    }

    /// Encodes a JSON value into compact UTF-8 bytes matching ECMAScript `JSON.stringify`
    /// (shortest decimal representation, unescaped forward slashes, sorted object keys).
    static func compactJSONData(_ data: Any, limit: Int? = nil) -> Data? {
        AegisRuntimeDecoder.compactJSONData(data, limit: limit)
    }

    /// Whether a `report` payload's `data` fits within `AegisUiRuntimeLimits.reportBytes` as compact
    /// UTF-8 JSON matching `JSON.stringify`.
    public static func reportDataFits(_ data: Any) -> Bool {
        AegisRuntimeDecoder.compactJSONData(data, limit: AegisUiRuntimeLimits.reportBytes) != nil
    }

    public static func envelope(_ value: Any) throws -> [String: Any] {
        let bytes = try AegisRuntimeDecoder.snapshot(value, limit: AegisUiRuntimeLimits.messageBytes)
        let parsed = try AegisRuntimeDecoder.decode(bytes, schema: "envelope",
                                                    limit: AegisUiRuntimeLimits.messageBytes, in: schemas)
        guard (try? JSONDecoder().decode(AegisEnvelope.self, from: bytes)) != nil else {
            throw AegisRuntimeDecodeError.invalidEnvelope
        }
        if parsed["kind"] as? String == "report" {
            guard let payload = parsed["payload"] as? [String: Any],
                  let data = payload["data"],
                  reportDataFits(data) else {
                throw AegisRuntimeDecodeError.invalidEnvelope
            }
        }
        return parsed
    }

    /// The Host environment (theme, locale, reduced motion and an optional appearance), as sent at
    /// launch and in `environment`.
    public static func environment(_ value: [String: Any]) throws -> [String: Any] {
        let bytes = try AegisRuntimeDecoder.snapshot(value, limit: AegisUiRuntimeLimits.messageBytes)
        return try AegisRuntimeDecoder.decode(bytes, schema: "environment",
                                              limit: AegisUiRuntimeLimits.messageBytes, in: schemas)
    }
}
