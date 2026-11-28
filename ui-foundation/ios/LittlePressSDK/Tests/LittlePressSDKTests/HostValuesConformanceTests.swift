import Foundation
import XCTest
@testable import LittlePressSwiftUI

final class HostValuesConformanceTests: XCTestCase {

    private struct Fixture: Decodable {
        struct UrlCase: Decodable {
            let name: String
            let value: String
            let maxLen: Int?
            let valid: Bool
        }
        struct TextCase: Decodable {
            let name: String
            let value: String
            let maxLen: Int
            let valid: Bool
        }
        struct IdCase: Decodable {
            let name: String
            let value: String
            let maxLen: Int?
            let valid: Bool
        }
        struct NfcCase: Decodable {
            let name: String
            let ids: [String]
            let unique: Bool
        }
        struct ExpectedSourceUrl: Decodable {
            let id: String
            let url: String
            let faviconUrl: String?
        }
        struct ExpectedEntityUrl: Decodable {
            let url: String
            let imageUrl: String
        }
        struct RoundTripCase: Decodable {
            let expectedSourceUrls: [ExpectedSourceUrl]
            let expectedEntityUrls: [String: ExpectedEntityUrl]
        }
        struct CompilerSection: Decodable {
            let roundTripCase: RoundTripCase
        }
        struct RendererSection: Decodable {
            let httpsUrlCases: [UrlCase]
            let displayTextCases: [TextCase]
            let stableIdCases: [IdCase]
            let nfcDedupeCases: [NfcCase]
        }

        let compiler: CompilerSection
        let renderer: RendererSection
    }

    private func loadFixture() throws -> Fixture {
        let url = try XCTUnwrap(
            Bundle.module.url(forResource: "host-values", withExtension: "json", subdirectory: "Fixtures")
                ?? Bundle.module.url(forResource: "host-values", withExtension: "json"),
            "Missing synced host-values.json fixture in LittlePressSDKTests bundle"
        )
        // Use Swift's JSONDecoder (not NSJSONSerialization, which strips leading U+FEFF via NSString).
        return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
    }

    func testConformsToSharedHostValuesFixture() throws {
        let fixture = try loadFixture()
        let renderer = fixture.renderer

        for entry in renderer.httpsUrlCases {
            XCTAssertEqual(
                validHttpsUrl(entry.value, maxLen: entry.maxLen ?? maxHttpsUrlLength),
                entry.valid ? entry.value : nil,
                "renderer.httpsUrl: \(entry.name)"
            )
        }

        for entry in renderer.displayTextCases {
            XCTAssertEqual(
                validDisplayText(entry.value, maxLen: entry.maxLen),
                entry.valid ? entry.value : nil,
                "renderer.displayText: \(entry.name)"
            )
        }

        for entry in renderer.stableIdCases {
            XCTAssertEqual(
                validStableId(entry.value, maxLen: entry.maxLen ?? maxStableIdLength),
                entry.valid ? entry.value : nil,
                "renderer.stableId: \(entry.name)"
            )
        }

        for entry in renderer.nfcDedupeCases {
            XCTAssertEqual(!hasDuplicateNfcIds(entry.ids), entry.unique, "renderer.nfcDedupe: \(entry.name)")
        }

        // Compiler-normalized round-trip artifact URLs must all pass the ASCII-only SwiftUI gate.
        let roundTrip = fixture.compiler.roundTripCase
        for source in roundTrip.expectedSourceUrls {
            XCTAssertEqual(validHttpsUrl(source.url), source.url, "roundTrip source url: \(source.id)")
            if let faviconUrl = source.faviconUrl {
                XCTAssertEqual(validHttpsUrl(faviconUrl), faviconUrl, "roundTrip faviconUrl: \(source.id)")
            }
        }
        for (entityId, urls) in roundTrip.expectedEntityUrls {
            XCTAssertEqual(validHttpsUrl(urls.url), urls.url, "roundTrip entity url: \(entityId)")
            XCTAssertEqual(validHttpsUrl(urls.imageUrl), urls.imageUrl, "roundTrip entity imageUrl: \(entityId)")
        }
    }
}
