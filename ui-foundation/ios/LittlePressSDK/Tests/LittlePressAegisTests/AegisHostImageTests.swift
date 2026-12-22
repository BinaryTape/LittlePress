import CryptoKit
import Foundation
import LittlePressContracts
import XCTest
@testable import LittlePressAegis

final class AegisHostImageTests: XCTestCase {
    private let limits = AegisUiImageLimits(
        maxBytes: 2 * 1024 * 1024,
        totalBytes: 6 * 1024 * 1024,
        maxPixels: 4_000_000,
        maxSide: 4096,
        maxKeys: 8,
        maxNodes: 24,
        mediaTypes: ["image/png", "image/jpeg", "image/webp"]
    )

    private func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private func pngHeader(width: UInt32, height: UInt32) -> Data {
        var bytes = [UInt8](repeating: 0, count: 24)
        let sig: [UInt8] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]
        bytes.replaceSubrange(0..<16, with: sig)
        bytes[16] = UInt8((width >> 24) & 0xff)
        bytes[17] = UInt8((width >> 16) & 0xff)
        bytes[18] = UInt8((width >> 8) & 0xff)
        bytes[19] = UInt8(width & 0xff)
        bytes[20] = UInt8((height >> 24) & 0xff)
        bytes[21] = UInt8((height >> 16) & 0xff)
        bytes[22] = UInt8((height >> 8) & 0xff)
        bytes[23] = UInt8(height & 0xff)
        return Data(bytes)
    }

    private func jpegHeader(width: Int, height: Int) -> Data {
        Data([
            0xff, 0xd8,
            0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
            0xff, 0xc0, 0x00, 0x0b, 0x08,
            UInt8((height >> 8) & 0xff), UInt8(height & 0xff),
            UInt8((width >> 8) & 0xff), UInt8(width & 0xff),
            0x01, 0x01, 0x11, 0x00,
            0xff, 0xd9
        ])
    }

    private func webpVp8lHeader(width: Int, height: Int) -> Data {
        var bytes = [UInt8](repeating: 0, count: 30)
        bytes.replaceSubrange(0..<4, with: [UInt8]("RIFF".utf8))
        bytes.replaceSubrange(8..<12, with: [UInt8]("WEBP".utf8))
        bytes.replaceSubrange(12..<16, with: [UInt8]("VP8L".utf8))
        bytes[20] = 0x2f
        let bits = UInt32((width - 1) & 0x3fff) | (UInt32((height - 1) & 0x3fff) << 14)
        bytes[21] = UInt8(bits & 0xff)
        bytes[22] = UInt8((bits >> 8) & 0xff)
        bytes[23] = UInt8((bits >> 16) & 0xff)
        bytes[24] = UInt8((bits >> 24) & 0xff)
        return Data(bytes)
    }

    func testValidatorAcceptsRasterHeadersAndRejectsSvgAndBombs() {
        XCTAssertEqual(
            AegisHostImageValidator.inspect(pngHeader(width: 320, height: 200), limits: limits),
            VerifiedAegisHostImage(mediaType: "image/png", width: 320, height: 200)
        )
        XCTAssertEqual(
            AegisHostImageValidator.inspect(jpegHeader(width: 640, height: 480), limits: limits),
            VerifiedAegisHostImage(mediaType: "image/jpeg", width: 640, height: 480)
        )
        XCTAssertEqual(
            AegisHostImageValidator.inspect(webpVp8lHeader(width: 240, height: 180), limits: limits),
            VerifiedAegisHostImage(mediaType: "image/webp", width: 240, height: 180)
        )

        XCTAssertNil(AegisHostImageValidator.inspect(Data("<svg xmlns=\"http://www.w3.org/2000/svg\"/>".utf8), limits: limits))
        XCTAssertNil(AegisHostImageValidator.inspect(Data("GIF89a\u{01}\u{00}\u{01}\u{00}".utf8), limits: limits))
        XCTAssertNil(AegisHostImageValidator.inspect(pngHeader(width: 4097, height: 10), limits: limits))
        XCTAssertNil(AegisHostImageValidator.inspect(pngHeader(width: 2500, height: 2500), limits: limits))
        var oversize = Data(count: limits.maxBytes + 1)
        oversize.replaceSubrange(0..<24, with: pngHeader(width: 16, height: 16))
        XCTAssertNil(AegisHostImageValidator.inspect(oversize, limits: limits))

        XCTAssertTrue(AegisHostImageValidator.isValidKey("coffee_1.png"))
        XCTAssertFalse(AegisHostImageValidator.isValidKey("https://example.com/a.png"))
        XCTAssertFalse(AegisHostImageValidator.isValidKey("/data/photo"))
        XCTAssertFalse(AegisHostImageValidator.isValidKey("../secret"))
    }

    func testDualPinManifestValidationAndCacheIsolation() async throws {
        VerifiedAegisAssetsCache.shared.removeAll()
        func buildRuntimeBundle(version: String, withImageLimits: Bool) -> (AegisRuntimeReference, [String: Data]) {
            let salt = UUID().uuidString
            let files: [String: Data] = [
                "bootstrap.html": Data("<html><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'\"><!-- \(version) \(salt) --></html>".utf8),
                "bootstrap.js": Data("void 0;".utf8),
                "display.js": Data("void 0;".utf8),
                "worker.js": Data("void 0;".utf8),
            ]
            func assetJSON(_ key: String, _ media: String) -> String {
                let bytes = files[key]!
                return "{\"asset_key\":\"\(key)\",\"media_type\":\"\(media)\",\"size_bytes\":\(bytes.count),\"sha256\":\"\(sha256(bytes))\"}"
            }
            let limitsMember = withImageLimits
                ? ",\"image_limits\":{\"max_bytes\":2097152,\"total_bytes\":6291456,\"max_pixels\":4000000,\"max_side\":4096,\"max_keys\":8,\"max_nodes\":24,\"media_types\":[\"image/png\",\"image/jpeg\",\"image/webp\"]}"
                : ""
            let manifest = Data((
                "{\"schema_version\":\"1.0\",\"runtime_id\":\"aegis-quickjs-ui\",\"runtime_version\":\"\(version)\",\"bridge_version\":1," +
                "\"assets\":{\"bootstrap_html\":\(assetJSON("bootstrap.html", "text/html"))," +
                "\"bootstrap_script\":\(assetJSON("bootstrap.js", "text/javascript"))," +
                "\"display_script\":\(assetJSON("display.js", "text/javascript"))," +
                "\"worker_script\":\(assetJSON("worker.js", "text/javascript"))},\"modules\":[]\(limitsMember)}"
            ).utf8)
            var all = files
            all["manifest.json"] = manifest
            return (AegisRuntimeReference(id: "aegis-quickjs-ui", version: version, manifestSha256: sha256(manifest)), all)
        }

        let (ref200, bundle200) = buildRuntimeBundle(version: "2.0.0", withImageLimits: false)
        let (ref210, bundle210) = buildRuntimeBundle(version: "2.1.0", withImageLimits: true)
        final class Counter: @unchecked Sendable {
            private let lock = NSLock()
            var count = 0
            func inc() { lock.lock(); count += 1; lock.unlock() }
        }
        let reads200 = Counter()
        let reads210 = Counter()

        let rt200 = try await VerifiedAegisAssets.load(reference: ref200) { key in
            reads200.inc(); return bundle200[key]!
        }
        let rt210 = try await VerifiedAegisAssets.load(reference: ref210) { key in
            reads210.inc(); return bundle210[key]!
        }
        XCTAssertNil(rt200.imageLimits)
        XCTAssertEqual(rt210.imageLimits?.maxNodes, 24)

        let before200 = reads200.count
        let before210 = reads210.count
        _ = try await VerifiedAegisAssets.load(reference: ref200) { key in reads200.inc(); return bundle200[key]! }
        _ = try await VerifiedAegisAssets.load(reference: ref210) { key in reads210.inc(); return bundle210[key]! }
        XCTAssertEqual(reads200.count, before200)
        XCTAssertEqual(reads210.count, before210)

        // New -> Old degradation: 2.1.0 artifact falls back on 2.0.0-only policy.
        let source = Data("globalThis.__lpMount(App);".utf8)
        let artifact210 = Data((
            "{\"schema_version\":\"1.0\",\"artifact_id\":\"img\",\"artifact_revision\":1,\"bridge_version\":1," +
            "\"runtime\":{\"id\":\"aegis-quickjs-ui\",\"version\":\"2.1.0\",\"manifest_sha256\":\"\(ref210.manifestSha256)\"}," +
            "\"source\":{\"asset_key\":\"img.js\",\"media_type\":\"text/javascript\",\"size_bytes\":\(source.count),\"sha256\":\"\(sha256(source))\"}," +
            "\"dependencies\":[],\"inputs\":{},\"outputs\":{},\"required_actions\":[],\"client_effects\":[],\"fallback\":{\"text\":\"Old fallback\"}}"
        ).utf8)
        let oldPolicy = AegisHostPolicy(enabled: true, runtimes: [ref200], surfaceActions: [], registeredActions: [], clientEffects: [], fallbackText: "Default")
        let outcome = await AegisAdmission.prepare(artifactBytes: artifact210, policy: oldPolicy) { _, _ in source }
        if case let .fallback(reason, text) = outcome {
            XCTAssertEqual(reason.rawValue, "runtime_not_allowed")
            XCTAssertEqual(text, "Old fallback")
        } else {
            XCTFail("Expected 2.1.0 artifact to fall back on 2.0.0-only policy")
        }

        // Invalid 2.1.0 manifest without image_limits is rejected by decoder.
        let (_, bad210) = buildRuntimeBundle(version: "2.1.0", withImageLimits: false)
        XCTAssertThrowsError(try AegisUiRuntimeDecoder.manifest(bad210["manifest.json"]!))
    }

    func testUncooperativeImageReaderSettlesNilAtDeadline() async {
        let assets = VerifiedAegisAssets(
            bootstrapHTML: Data("<html></html>".utf8),
            bootstrapScript: Data("void 0;".utf8),
            displaySource: "void 0;",
            workerSource: "void 0;",
            ui: true,
            modules: [:],
            imageLimits: limits
        )
        let started = DispatchTime.now().uptimeNanoseconds
        let resolved = await assets.image(
            "coffee",
            reader: { _, _ in
                await withCheckedContinuation { (_: CheckedContinuation<Data?, Never>) in
                    // Intentionally never resumed, even after task cancellation.
                }
            },
            timeoutNanoseconds: 50_000_000
        )
        let elapsedMs = (DispatchTime.now().uptimeNanoseconds - started) / 1_000_000
        XCTAssertNil(resolved)
        XCTAssertLessThan(elapsedMs, 2_000)
    }

    func testExportPngValidatorAcceptsOnlyPngAndSanitizesFilenames() {
        XCTAssertEqual(
            AegisHostImageValidator.inspectPng(pngHeader(width: 360, height: 220), limits: limits),
            VerifiedAegisHostImage(mediaType: "image/png", width: 360, height: 220)
        )
        XCTAssertNil(AegisHostImageValidator.inspectPng(jpegHeader(width: 360, height: 220), limits: limits))
        XCTAssertNil(AegisHostImageValidator.inspectPng(webpVp8lHeader(width: 360, height: 220), limits: limits))
        XCTAssertNil(AegisHostImageValidator.inspectPng(Data("<svg/>".utf8), limits: limits))
        XCTAssertNil(AegisHostImageValidator.inspectPng(pngHeader(width: 4097, height: 10), limits: limits))
        XCTAssertNil(AegisHostImageValidator.inspectPng(pngHeader(width: 2500, height: 2500), limits: limits))

        XCTAssertEqual(AegisHostImageValidator.sanitizePngFilename("layered-sketch.png"), "layered-sketch.png")
        XCTAssertEqual(AegisHostImageValidator.sanitizePngFilename("layered-sketch.PNG"), "layered-sketch.png")
        XCTAssertEqual(AegisHostImageValidator.sanitizePngFilename("../secret/../../sketch.png"), "secret....sketch.png")
        XCTAssertEqual(AegisHostImageValidator.sanitizePngFilename("... .png"), "image.png")
        XCTAssertEqual(AegisHostImageValidator.sanitizePngFilename("画板\u{202E}导出"), "画板导出.png")
        XCTAssertEqual(AegisHostImageValidator.sanitizePngFilename(String(repeating: "a", count: 120)), String(repeating: "a", count: 80) + ".png")
        XCTAssertEqual(AegisHostImageValidator.sanitizePngFilename(nil), "image.png")
        XCTAssertEqual(AegisHostImageValidator.maxSaveBase64Length(limits), 2_796_204)
    }
}

#if os(iOS)
@available(iOS 18.0, *)
@MainActor
final class AegisViewStoreImageScopeTests: XCTestCase {
    private func makeConfig(
        imageAccess: AegisImageAccess?,
        imageSaveAccess: AegisImageSaveAccess? = nil,
        sceneScripts: Bool = false
    ) -> AegisConfiguration {
        let ref = AegisRuntimeReference(
            id: "aegis-quickjs-ui",
            version: "2.1.0",
            manifestSha256: String(repeating: "a", count: 64)
        )
        return AegisConfiguration(
            artifactBytes: Data("{}".utf8),
            policy: AegisHostPolicy(
                enabled: true,
                runtimes: [ref],
                surfaceActions: [],
                registeredActions: [],
                clientEffects: [],
                fallbackText: "Fallback"
            ),
            readSource: { _, _ in Data() },
            readRuntime: { _ in Data() },
            initialState: AegisSnapshot(revision: 0, inputs: [:]),
            actions: [:],
            setOutput: { _, _, _, _ in .rejected("none") },
            openURL: { _ in false },
            imageAccess: imageAccess,
            imageSaveAccess: imageSaveAccess,
            sceneScripts: sceneScripts
        )
    }

    /// Scene scripts are a permission: a program started with it must not live on once it is taken away.
    func testViewStoreInvalidatesControllerWhenSceneScriptsChange() {
        XCTAssertFalse(makeConfig(imageAccess: nil).sceneScripts, "off unless the Host says so")
        let store = AegisViewStore()
        defer { store.clear() }
        let allowed = store.controller(for: "board", configuration: makeConfig(imageAccess: nil, sceneScripts: true))
        XCTAssertTrue(allowed === store.controller(for: "board", configuration: makeConfig(imageAccess: nil, sceneScripts: true)))
        let denied = store.controller(for: "board", configuration: makeConfig(imageAccess: nil, sceneScripts: false))
        XCTAssertTrue(allowed.isDisposed)
        XCTAssertFalse(allowed === denied)
    }

    func testViewStoreInvalidatesControllerWhenImageSaveScopeChanges() {
        let store = AegisViewStore()
        defer { store.clear() }
        let saver: AegisImageSaver = { _, _, _ in }

        let first = store.controller(
            for: "block-save",
            configuration: makeConfig(imageAccess: nil, imageSaveAccess: AegisImageSaveAccess(scope: "answer-1", save: saver))
        )
        let same = store.controller(
            for: "block-save",
            configuration: makeConfig(imageAccess: nil, imageSaveAccess: AegisImageSaveAccess(scope: "answer-1", save: saver))
        )
        XCTAssertTrue(first === same)

        let rescoped = store.controller(
            for: "block-save",
            configuration: makeConfig(imageAccess: nil, imageSaveAccess: AegisImageSaveAccess(scope: "answer-2", save: saver))
        )
        XCTAssertTrue(first.isDisposed)
        XCTAssertFalse(first === rescoped)

        let disabled = store.controller(
            for: "block-save",
            configuration: makeConfig(imageAccess: nil, imageSaveAccess: nil)
        )
        XCTAssertTrue(rescoped.isDisposed)
        XCTAssertFalse(rescoped === disabled)
    }

    func testViewStoreInvalidatesControllerWhenImagePermissionsOrScopeChange() {
        let store = AegisViewStore()
        defer { store.clear() }
        let reader: AegisImageReader = { _, _ in nil }

        let first = store.controller(
            for: "block-1",
            configuration: makeConfig(imageAccess: AegisImageAccess(scope: "answer-1", allowedKeys: ["hotel_entrance"], read: reader))
        )
        // Same image scope & allowlist -> reused.
        let same = store.controller(
            for: "block-1",
            configuration: makeConfig(imageAccess: AegisImageAccess(scope: "answer-1", allowedKeys: ["hotel_entrance"], read: reader))
        )
        XCTAssertTrue(first === same)

        // Changing allowedKeys -> old controller disposed and replaced.
        let narrowed = store.controller(
            for: "block-1",
            configuration: makeConfig(imageAccess: AegisImageAccess(scope: "answer-1", allowedKeys: ["hotel_lobby"], read: reader))
        )
        XCTAssertTrue(first.isDisposed)
        XCTAssertFalse(first === narrowed)

        // Changing scope -> old controller disposed and replaced.
        let rescoped = store.controller(
            for: "block-1",
            configuration: makeConfig(imageAccess: AegisImageAccess(scope: "answer-2", allowedKeys: ["hotel_lobby"], read: reader))
        )
        XCTAssertTrue(narrowed.isDisposed)
        XCTAssertFalse(narrowed === rescoped)

        // Revoking imageAccess -> old controller disposed and replaced.
        let revoked = store.controller(
            for: "block-1",
            configuration: makeConfig(imageAccess: nil)
        )
        XCTAssertTrue(rescoped.isDisposed)
        XCTAssertFalse(rescoped === revoked)
    }
}
#endif
