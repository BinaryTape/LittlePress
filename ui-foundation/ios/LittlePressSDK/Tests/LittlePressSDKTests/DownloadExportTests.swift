import CryptoKit
import XCTest
@testable import LittlePressSwiftUI

/// The bytes `LPDownload_Default` writes and the names it saves under, from the shared
/// `download-export.json` that Web and Compose check too.
final class DownloadExportTests: XCTestCase {
    private var fixture: [String: Any] = [:]
    /// Each case's `expected` text, read with `JSONDecoder`: `JSONSerialization` drops the leading
    /// U+FEFF (the CSV byte order mark) from the strings it decodes.
    private var expected: [String: String] = [:]

    private struct ExpectedCase: Decodable { let name: String; let expected: String? }
    private struct ExpectedCases: Decodable { let cases: [ExpectedCase] }

    /// Each case's `data` and `columns` as `JSONDecoder` reads them (keeping a leading U+FEFF), in
    /// Foundation types; a case whose data `JSONDecoder` cannot read has none.
    private var keptData: [String: Any] = [:]
    private var keptColumns: [String: [String]] = [:]

    private indirect enum AnyJSON: Decodable {
        case null, bool(Bool), number(Double), string(String), list([AnyJSON]), object([(String, AnyJSON)])

        private struct Key: CodingKey {
            var stringValue: String
            var intValue: Int? { nil }
            init(stringValue: String) { self.stringValue = stringValue }
            init?(intValue: Int) { nil }
        }

        init(from decoder: Decoder) throws {
            if let object = try? decoder.container(keyedBy: Key.self) {
                self = .object(try object.allKeys.map { ($0.stringValue, try object.decode(AnyJSON.self, forKey: $0)) })
                return
            }
            if var list = try? decoder.unkeyedContainer() {
                var items: [AnyJSON] = []
                while !list.isAtEnd { items.append(try list.decode(AnyJSON.self)) }
                self = .list(items)
                return
            }
            let single = try decoder.singleValueContainer()
            if single.decodeNil() { self = .null }
            else if let flag = try? single.decode(Bool.self) { self = .bool(flag) }
            else if let number = try? single.decode(Double.self) { self = .number(number) }
            else { self = .string(try single.decode(String.self)) }
        }

        var foundation: Any {
            switch self {
            case .null: return NSNull()
            case .bool(let flag): return NSNumber(value: flag)
            case .number(let number): return NSNumber(value: number)
            case .string(let text): return text
            case .list(let items): return items.map(\.foundation)
            case .object(let pairs):
                let object = NSMutableDictionary()
                for (key, value) in pairs { object[key] = value.foundation }
                return object
            }
        }
    }

    private struct KeptCase: Decodable {
        let name: String
        let data: AnyJSON?
        let columns: [String]?
        private enum CodingKeys: String, CodingKey { case name, data, columns }
        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            name = try container.decode(String.self, forKey: .name)
            data = try? container.decode(AnyJSON.self, forKey: .data)
            columns = try? container.decode([String].self, forKey: .columns)
        }
    }
    private struct KeptCases: Decodable { let cases: [KeptCase] }

    private func keptHasLeadingBOM(_ value: Any) -> Bool {
        if let text = value as? String { return text.unicodeScalars.first == "\u{FEFF}" }
        if let list = value as? [Any] { return list.contains(where: keptHasLeadingBOM) }
        if let object = value as? NSDictionary {
            return object.contains { keptHasLeadingBOM($0.key) || keptHasLeadingBOM($0.value) }
        }
        return false
    }

    override func setUpWithError() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "download-export.json", withExtension: nil, subdirectory: "Fixtures"))
        let data = try Data(contentsOf: url)
        fixture = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        for entry in try JSONDecoder().decode(ExpectedCases.self, from: data).cases { expected[entry.name] = entry.expected }
        for entry in try JSONDecoder().decode(KeptCases.self, from: data).cases {
            if let kept = entry.data { keptData[entry.name] = kept.foundation }
            if let columns = entry.columns { keptColumns[entry.name] = columns }
        }
    }

    func testEveryCaseWritesTheSharedBytes() throws {
        XCTAssertEqual(fixture["limitBytes"] as? Int, DownloadExport.limitBytes)
        let cases = try XCTUnwrap(fixture["cases"] as? [[String: Any]])
        XCTAssertFalse(cases.isEmpty)
        for entry in cases {
            let name = entry["name"] as? String ?? "?"
            let format = try XCTUnwrap(DownloadFormat(rawValue: entry["format"] as? String ?? ""), name)
            var value = try entry["generate"].map { try generated(XCTUnwrap($0 as? [String: Any])) } ?? entry["data"]
            // `JSONSerialization` drops a leading U+FEFF, so the cases about it read their data with
            // `JSONDecoder`, which keeps it, and the refusal itself is checked.
            var columns = entry["columns"]
            if let kept = keptData[name], keptHasLeadingBOM(kept) || keptHasLeadingBOM(keptColumns[name] ?? []) {
                value = kept
                columns = keptColumns[name]
            }
            let result = Result { try DownloadExport.export(value, format: format, columns: columns) }
            if entry["expected"] != nil {
                let text = try XCTUnwrap(expected[name], name)
                XCTAssertEqual(try result.get(), Data(text.utf8), name)
            } else if let size = entry["expectedBytes"] as? Int {
                let bytes = try result.get()
                XCTAssertEqual(bytes.count, size, name)
                let hash = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
                XCTAssertEqual(hash, entry["expectedSha256"] as? String, name)
            } else {
                let code = try XCTUnwrap(entry["error"] as? String, name)
                XCTAssertThrowsError(try result.get(), name) { error in
                    XCTAssertEqual((error as? DownloadExportError)?.code, code, name)
                }
            }
        }
    }

    func testEveryFilenameIsSanitisedTheSharedWay() throws {
        let names = try XCTUnwrap(fixture["filenames"] as? [[String: Any]])
        XCTAssertFalse(names.isEmpty)
        for entry in names {
            let input = try XCTUnwrap(entry["input"] as? String)
            let format = try XCTUnwrap(DownloadFormat(rawValue: entry["format"] as? String ?? ""))
            XCTAssertEqual(DownloadExport.filename(input, format: format), entry["expected"] as? String, input.debugDescription)
        }
    }

    func testMimeTypesMatchTheFixture() throws {
        let mime = try XCTUnwrap(fixture["mime"] as? [String: String])
        XCTAssertEqual(mime["csv"], DownloadFormat.csv.mime)
        XCTAssertEqual(mime["json"], DownloadFormat.json.mime)
    }

    /// "\r\n" is one `Character` but two code points: both are dropped, nothing else is.
    func testFilenamesWorkOnCodePointsNotCharacters() {
        XCTAssertEqual(DownloadExport.filename("a\r\nb", format: .csv), "ab.csv")
        XCTAssertEqual(DownloadExport.filename("e\u{301}t\u{E9}", format: .json), "e\u{301}t\u{E9}.json")
        XCTAssertEqual(DownloadExport.filename("a\u{200B}b\u{FEFF}c\u{2066}", format: .csv), "abc.csv")
    }

    func testNumbersAreWrittenAsJavaScriptWritesThem() {
        let cases: [(Double, String)] = [
            (1, "1"), (-0.0, "0"), (100, "100"), (-0.5, "-0.5"), (0.1, "0.1"), (1e21, "1e+21"), (1e-7, "1e-7"),
            (0.000001, "0.000001"), (1.5e300, "1.5e+300"), (123456789012345680000, "123456789012345680000"),
            (1e20, "100000000000000000000"), (1.2345e-10, "1.2345e-10"), (5e-324, "5e-324"),
            (Double.greatestFiniteMagnitude, "1.7976931348623157e+308"), (9007199254740993, "9007199254740992"),
            (0.1 + 0.2, "0.30000000000000004"), (123.456, "123.456"), (1e16, "10000000000000000"),
        ]
        for (value, text) in cases { XCTAssertEqual(DownloadExport.numberText(value), text, "\(value)") }
    }

    func testBooleansAndNumbersStayApartAfterDecoding() throws {
        let decoded = try JSONSerialization.jsonObject(with: Data(#"[[true, 1, 0, false, 1.0]]"#.utf8))
        let csv = try DownloadExport.export(decoded, format: .csv, columns: nil)
        XCTAssertEqual(String(decoding: csv, as: UTF8.self), "\u{FEFF}true,1,0,false,1\r\n")
    }

    /// `generate`: one header row of `header.char × header.count`, then `rows` rows of `cell.char × cell.count`.
    private func generated(_ spec: [String: Any]) throws -> [Any] {
        let header = try XCTUnwrap(spec["header"] as? [String: Any])
        let cell = try XCTUnwrap(spec["cell"] as? [String: Any])
        let rows = try XCTUnwrap(spec["rows"] as? Int)
        func repeated(_ part: [String: Any]) throws -> String {
            String(repeating: try XCTUnwrap(part["char"] as? String), count: try XCTUnwrap(part["count"] as? Int))
        }
        let row = [try repeated(cell)]
        return [[try repeated(header)]] + Array(repeating: row, count: rows)
    }
}
