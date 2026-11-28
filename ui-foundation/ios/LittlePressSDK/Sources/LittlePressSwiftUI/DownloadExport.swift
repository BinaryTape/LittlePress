import Foundation

/// What a Host's `saveFile` reports for one `LPDownload_Default` file.
public enum LittlePressSaveResult: Sendable, Equatable {
    /// The file was saved or handed on; the surface announces "Saved {filename}".
    case saved
    /// The reader dismissed the save; the button goes back to idle without an error.
    case cancelled
}

/// Saves one `LPDownload_Default` file for the Host: `name` is already sanitised and ends in `.csv`
/// or `.json`, `mime` is `text/csv;charset=utf-8` or `application/json`, and `bytes` is the whole
/// file (at most 1 MiB). Throwing shows "The file couldn't be saved. Try again." under the button.
public typealias LittlePressFileSaver = @MainActor (_ name: String, _ mime: String, _ bytes: Data) async throws -> LittlePressSaveResult

/// The two file formats `LPDownload_Default` writes.
enum DownloadFormat: String {
    case csv, json

    var mime: String { self == .csv ? "text/csv;charset=utf-8" : "application/json" }
}

/// Why a value cannot be written; the codes match `download-export.json`.
enum DownloadExportError: Error, Equatable {
    /// The file would be larger than `DownloadExport.limitBytes`.
    case tooLarge
    /// The value is not a list of rows (objects with `columns`, or lists) of scalar cells.
    case invalidData

    var code: String { self == .tooLarge ? "too_large" : "invalid_data" }
}

/// Turns the value an `LPDownload_Default` binds into the exact bytes Web and Compose write
/// (`ui-foundation/surface/contracts/fixtures/renderer/download-export.json`), and its `filename` into the name the
/// file is saved under. Values are what `JSONSerialization` decodes: `NSNull`, `NSNumber` (booleans are
/// `CFBoolean`), `String`, `[Any]` and `[String: Any]`.
enum DownloadExport {
    static let limitBytes = 1_048_576

    /// The file's bytes, or `DownloadExportError`. The shape is checked before anything is written;
    /// writing stops as soon as the file passes the limit, so no truncated file is ever returned.
    static func export(_ value: Any?, format: DownloadFormat, columns: Any?) throws -> Data {
        let table = try shape(value, columns: columns)
        var out = ByteCounter()
        switch format {
        case .csv: try writeCSV(table, into: &out)
        case .json: try writeJSON(table, into: &out)
        }
        return Data(out.bytes)
    }

    // MARK: Shape

    enum Cell {
        case null, bool(Bool), number(Double), string(String)
    }

    enum Table {
        /// Rows are objects, written in `columns` order (CSV) or with those keys first (JSON).
        case objects(columns: [String], rows: [[String: Cell]])
        /// Rows are lists; the first one is the header.
        case rows([[Cell]])
    }

    private static func cell(_ value: Any) throws -> Cell {
        if value is NSNull { return .null }
        if let string = value as? String { return .string(string) }
        if let number = value as? NSNumber {
            if CFGetTypeID(number) == CFBooleanGetTypeID() { return .bool(number.boolValue) }
            // `JSONSerialization` keeps long numbers as `NSDecimalNumber`, whose `doubleValue` is not
            // the nearest double (123456789012345680000 would come out as …567e+20); its decimal
            // text parses to the double JavaScript reads.
            if let decimal = number as? NSDecimalNumber, let parsed = Double(decimal.description(withLocale: nil)) {
                return .number(parsed)
            }
            return .number(number.doubleValue)
        }
        throw DownloadExportError.invalidData
    }

    static func shape(_ value: Any?, columns: Any?) throws -> Table {
        guard let list = value as? [Any] else { throw DownloadExportError.invalidData }
        let names: [String]?
        if let columns {
            guard let strings = columns as? [String] else { throw DownloadExportError.invalidData }
            names = strings
        } else { names = nil }
        // Checked before the rows become Swift dictionaries, which would merge the keys at issue, and
        // before an empty list returns, so its columns are checked as well.
        if leadingBOM(list, columns: names ?? []) || unicodeClash(list, columns: names ?? []) {
            throw DownloadExportError.invalidData
        }
        if list.isEmpty {
            // Nothing tells the kind of rows apart: `columns` means objects (a header is written).
            if let names, !names.isEmpty { return .objects(columns: names, rows: []) }
            return .rows([])
        }
        let objects = list.compactMap { $0 as? [String: Any] }
        if objects.count == list.count {
            guard let names, !names.isEmpty else { throw DownloadExportError.invalidData }
            return .objects(columns: names, rows: try objects.map { try $0.mapValues(cell) })
        }
        let lists = list.compactMap { $0 as? [Any] }
        if objects.isEmpty, lists.count == list.count {
            return .rows(try lists.map { try $0.map(cell) })
        }
        throw DownloadExportError.invalidData
    }

    /// Whether a column, a key or a text cell starts with U+FEFF. `JSONSerialization` drops that
    /// character at the start of a string and Web and Kotlin keep it, so the file would differ: it is
    /// refused (the answer compiler refuses such data before it is sent). Inside a string every
    /// platform keeps it.
    static func leadingBOM(_ list: [Any], columns: [String]) -> Bool {
        func starts(_ value: Any?) -> Bool { (value as? String)?.unicodeScalars.first == "\u{FEFF}" }
        if columns.contains(where: starts) { return true }
        return list.contains { row in
            if let object = row as? NSDictionary {
                return object.contains { starts($0.key) || starts($0.value) }
            }
            return (row as? [Any])?.contains(where: starts) ?? false
        }
    }

    /// Whether two names are one text in two Unicode forms (equal in NFC, different code points): two
    /// columns, two keys of one row, or a key and the column that names it. Swift's `String` and
    /// `Dictionary` treat such names as one while Web and Kotlin keep them apart, so a value would be
    /// dropped or another cell filled; the file is refused instead. Read from the `NSDictionary`
    /// `JSONSerialization` makes, which still holds both keys.
    static func unicodeClash(_ list: [Any], columns: [String]) -> Bool {
        func scalars(_ text: String) -> [UInt32] { text.unicodeScalars.map(\.value) }
        func nfc(_ text: String) -> [UInt32] { scalars(text.precomposedStringWithCanonicalMapping) }
        var named: [[UInt32]: [UInt32]] = [:]
        for column in columns {
            let form = nfc(column)
            if let earlier = named[form], earlier != scalars(column) { return true }
            named[form] = scalars(column)
        }
        for row in list {
            guard let object = row as? NSDictionary else { continue }
            var seen = Set<[UInt32]>()
            for case let key as String in object.allKeys {
                let form = nfc(key)
                if !seen.insert(form).inserted { return true }
                if let column = named[form], column != scalars(key) { return true }
            }
        }
        return false
    }

    // MARK: CSV

    private static let crlf = "\r\n"

    private static func writeCSV(_ table: Table, into out: inout ByteCounter) throws {
        try out.append([0xEF, 0xBB, 0xBF])
        switch table {
        case .objects(let columns, let rows):
            try writeRecord(columns.map { csvText(.string($0)) }, into: &out)
            for row in rows {
                try writeRecord(columns.map { csvText(row[$0] ?? .null) }, into: &out)
            }
        case .rows(let rows):
            let width = rows.map(\.count).max() ?? 0
            for row in rows {
                let cells = row.map(csvText) + Array(repeating: "", count: width - row.count)
                try writeRecord(cells, into: &out)
            }
        }
    }

    private static func writeRecord(_ cells: [String], into out: inout ByteCounter) throws {
        for (index, cell) in cells.enumerated() {
            if index > 0 { try out.append(",") }
            try out.append(cell)
        }
        try out.append(crlf)
    }

    /// One cell's text: numbers as `String(n)` (never guarded), strings guarded against formulas and
    /// quoted per RFC 4180 when they hold `"`, `,`, CR or LF.
    static func csvText(_ cell: Cell) -> String {
        switch cell {
        case .null: return ""
        case .bool(let value): return value ? "true" : "false"
        case .number(let value): return numberText(value)
        case .string(let value):
            var text = value
            if startsLikeFormula(value) { text = "'" + text }
            let scalars = text.unicodeScalars
            if scalars.contains(where: { $0 == "\"" || $0 == "," || $0 == "\r" || $0 == "\n" }) {
                return "\"" + text.replacingOccurrences(of: "\"", with: "\"\"") + "\""
            }
            return text
        }
    }

    /// A string a spreadsheet would run: it starts with TAB or CR, or its first character after
    /// leading ASCII whitespace is `=`, `+`, `-` or `@`.
    private static func startsLikeFormula(_ value: String) -> Bool {
        let scalars = value.unicodeScalars
        guard let first = scalars.first else { return false }
        if first == "\t" || first == "\r" { return true }
        let whitespace: Set<Unicode.Scalar> = [" ", "\t", "\n", "\r", "\u{0B}", "\u{0C}"]
        guard let lead = scalars.first(where: { !whitespace.contains($0) }) else { return false }
        return lead == "=" || lead == "+" || lead == "-" || lead == "@"
    }

    // MARK: JSON

    private static func writeJSON(_ table: Table, into out: inout ByteCounter) throws {
        switch table {
        case .objects(let columns, let rows):
            try writeList(rows.count, into: &out) { index, out in
                let row = rows[index]
                let known = Set(columns)
                let rest = row.keys.filter { !known.contains($0) }
                    .sorted { Array($0.utf16).lexicographicallyPrecedes(Array($1.utf16)) }
                let keys = columns.filter { row[$0] != nil } + rest
                if keys.isEmpty { try out.append("{}"); return }
                try out.append("{\n")
                for (position, key) in keys.enumerated() {
                    if position > 0 { try out.append(",\n") }
                    try out.append("    ")
                    try out.append(jsonString(key))
                    try out.append(": ")
                    try out.append(jsonText(row[key]!))
                }
                try out.append("\n  }")
            }
        case .rows(let rows):
            try writeList(rows.count, into: &out) { index, out in
                let row = rows[index]
                if row.isEmpty { try out.append("[]"); return }
                try out.append("[\n")
                for (position, cell) in row.enumerated() {
                    if position > 0 { try out.append(",\n") }
                    try out.append("    ")
                    try out.append(jsonText(cell))
                }
                try out.append("\n  ]")
            }
        }
        try out.append("\n")
    }

    /// The outer list, `JSON.stringify(value, null, 2)` style; `entry` writes each row at indent 2.
    private static func writeList(_ count: Int, into out: inout ByteCounter,
                                  entry: (Int, inout ByteCounter) throws -> Void) throws {
        if count == 0 { try out.append("[]"); return }
        try out.append("[\n")
        for index in 0..<count {
            if index > 0 { try out.append(",\n") }
            try out.append("  ")
            try entry(index, &out)
        }
        try out.append("\n]")
    }

    static func jsonText(_ cell: Cell) -> String {
        switch cell {
        case .null: return "null"
        case .bool(let value): return value ? "true" : "false"
        case .number(let value): return value.isFinite ? numberText(value) : "null"
        case .string(let value): return jsonString(value)
        }
    }

    /// `JSON.stringify` of a string: `"` and `\` escaped, \b \f \n \r \t as short escapes, other
    /// C0 controls as lowercase `\u00xx`; everything else (U+007F, U+2028, `/`) written as is.
    static func jsonString(_ value: String) -> String {
        var result = "\""
        for scalar in value.unicodeScalars {
            switch scalar {
            case "\"": result += "\\\""
            case "\\": result += "\\\\"
            case "\u{08}": result += "\\b"
            case "\u{0C}": result += "\\f"
            case "\n": result += "\\n"
            case "\r": result += "\\r"
            case "\t": result += "\\t"
            default:
                if scalar.value < 0x20 {
                    let hex = String(scalar.value, radix: 16)
                    result += "\\u" + String(repeating: "0", count: 4 - hex.count) + hex
                } else {
                    result.unicodeScalars.append(scalar)
                }
            }
        }
        return result + "\""
    }

    // MARK: Numbers

    /// ECMAScript `Number.prototype.toString()`: the shortest round-trip digits (Swift's
    /// `description` finds them) laid out the way JavaScript lays them out.
    static func numberText(_ value: Double) -> String {
        if value.isNaN { return "NaN" }
        if value.isInfinite { return value < 0 ? "-Infinity" : "Infinity" }
        if value == 0 { return "0" }
        if value < 0 { return "-" + numberText(-value) }
        // `description` is `ddd.ddd` or `d.ddde±x`, with the shortest digits that round-trip.
        let text = value.description
        let parts = text.split(separator: "e", maxSplits: 1)
        let mantissa = parts[0]
        let exponent = parts.count > 1 ? Int(parts[1])! : 0
        let point = mantissa.split(separator: ".", maxSplits: 1, omittingEmptySubsequences: false)
        let integer = String(point[0])
        let fraction = point.count > 1 ? String(point[1]) : ""
        var digits = Array(integer + fraction)
        // value = 0.digits × 10^n
        var n = integer.count + exponent
        while digits.first == "0" { digits.removeFirst(); n -= 1 }
        while digits.last == "0" { digits.removeLast() }
        let s = String(digits)
        let k = digits.count
        if k <= n && n <= 21 {
            return s + String(repeating: "0", count: n - k)
        }
        if 0 < n && n <= 21 {
            return String(digits[0..<n]) + "." + String(digits[n...])
        }
        if -6 < n && n <= 0 {
            return "0." + String(repeating: "0", count: -n) + s
        }
        let e = n - 1
        let sign = e >= 0 ? "+" : "-"
        if k == 1 { return s + "e" + sign + String(abs(e)) }
        return String(digits[0]) + "." + String(digits[1...]) + "e" + sign + String(abs(e))
    }

    // MARK: Filenames

    /// The name the file is saved under: only safe characters, without a `.csv`/`.json` the author
    /// added, no leading or trailing spaces and dots, at most 80 code points, then the format's own
    /// extension. Works on Unicode scalars: "\r\n" is one `Character` but two code points.
    static func filename(_ input: String, format: DownloadFormat) -> String {
        var scalars = Array(input.unicodeScalars.lazy.filter(allowedInFilename))
        for suffix in [".csv", ".json"] where hasSuffixIgnoringASCIICase(scalars, suffix) {
            scalars.removeLast(suffix.unicodeScalars.count)
            break
        }
        scalars = trimmed(scalars, leading: true)
        scalars = trimmed(Array(scalars.prefix(80)), leading: false)
        var name = String(String.UnicodeScalarView(scalars))
        if name.isEmpty { name = "download" }
        return name + "." + format.rawValue
    }

    private static func allowedInFilename(_ scalar: Unicode.Scalar) -> Bool {
        let v = scalar.value
        switch v {
        case 0x41...0x5A, 0x61...0x7A, 0x30...0x39: return true
        case 0x20, 0x2E, 0x5F, 0x2D, 0x28, 0x29: return true // space . _ - ( )
        case 0x200B...0x200F, 0x2028, 0x2029, 0x202A...0x202E, 0x2066...0x2069, 0xFEFF: return false
        case 0xD800...0xDFFF: return false
        default: return v >= 0xA0
        }
    }

    private static func hasSuffixIgnoringASCIICase(_ scalars: [Unicode.Scalar], _ suffix: String) -> Bool {
        let tail = Array(suffix.unicodeScalars)
        guard scalars.count >= tail.count else { return false }
        return zip(scalars.suffix(tail.count), tail).allSatisfy { a, b in
            let lower = (0x41...0x5A).contains(a.value) ? a.value + 0x20 : a.value
            return lower == b.value
        }
    }

    /// Without spaces and dots at the end, and at the start too when `leading`.
    private static func trimmed(_ scalars: [Unicode.Scalar], leading: Bool) -> [Unicode.Scalar] {
        let trim: (Unicode.Scalar) -> Bool = { $0 == " " || $0 == "." }
        var slice = scalars[...]
        if leading { while let first = slice.first, trim(first) { slice = slice.dropFirst() } }
        while let last = slice.last, trim(last) { slice = slice.dropLast() }
        return Array(slice)
    }
}

/// Collects the file's UTF-8 bytes and fails with `too_large` the moment they pass the limit.
struct ByteCounter {
    private(set) var bytes: [UInt8] = []
    let limit: Int

    init(limit: Int = DownloadExport.limitBytes) { self.limit = limit }

    mutating func append(_ text: String) throws { try append(text.utf8) }

    mutating func append<S: Sequence>(_ more: S) throws where S.Element == UInt8 {
        bytes.append(contentsOf: more)
        if bytes.count > limit { throw DownloadExportError.tooLarge }
    }
}
