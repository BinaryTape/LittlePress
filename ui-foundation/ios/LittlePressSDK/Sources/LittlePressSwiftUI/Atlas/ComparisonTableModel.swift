import Foundation

// Cell reading for ComparisonTable_Default, free of SwiftUI so the contract tests compile it
// directly (like SeriesChartModel.swift). A JSON number is printed the way a chart prints it
// (`displayNumber`: "12,400", "−620", no rounding); text is drawn exactly as written, with no unit
// conversion. Web and Compose apply the same rule.

/// A cell field as drawn, or nil when there is nothing to draw. A bare scalar cell is its own value.
func comparisonCellText(_ cell: Any, _ key: String) -> String? {
    let record = cell as? [String: Any] ?? (key == "value" ? ["value": cell] : [:])
    return chartValueText(record, key).flatMap { $0.isEmpty ? nil : $0 }
}

/// The status tones a cell may carry: the chip tone set (`ui-chip`, `LPChip_Default`).
let comparisonCellTones = ["default", "accent", "info", "positive", "warning", "danger"]

/// A cell's status tone, or nil when it has none. The server refuses any other value; an older or
/// hand-written surface that still carries one (the old `neutral` too) is drawn without a tone. The
/// tone only colours the cell: its text names the state, so nothing is lost without colour. Mirrors
/// Web's and Compose's `cellTone`.
func comparisonCellTone(_ cell: Any) -> String? {
    guard let tone = (cell as? [String: Any])?["tone"] as? String, comparisonCellTones.contains(tone) else { return nil }
    return tone
}

/// Which value columns hold numbers: at least one value, and every value present is a JSON number.
/// Text such as "12,000" and booleans do not count; a missing cell does not count against the column.
func comparisonNumericColumns(_ items: [[String: Any]], count: Int) -> [Bool] {
    (0..<max(count, 0)).map { index in
        var seen = false
        for item in items {
            guard let cells = item["cells"] as? [Any], index < cells.count else { continue }
            let value: Any?
            if let record = cells[index] as? [String: Any] { value = record["value"] } else { value = cells[index] }
            guard let value, !(value is NSNull) else { continue }
            guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
                  number.doubleValue.isFinite else { return false }
            seen = true
        }
        return seen
    }
}

/// Where a value column's text sits in its box: at the line's end for numbers, centred otherwise.
enum ComparisonColumnAlignment: Equatable { case end, center }

/// How one value column lines up. The header and every cell of the column use the same answer, so
/// a header always sits over its values: a numeric column puts both at the end of the line
/// (SwiftUI's `.trailing`, which mirrors in right-to-left layouts), a text column centres both.
/// The pinned row-label column is not a value column; it stays leading. Mirrors Web's and
/// Compose's `columnAlignment`.
func comparisonColumnAlignment(_ numeric: [Bool], _ index: Int) -> ComparisonColumnAlignment {
    index >= 0 && index < numeric.count && numeric[index] ? .end : .center
}

/// A column's unit ("SGD", "%", "days"), or nil when it has none. It is display only: whether the
/// column lines up at the end still depends only on its values. Mirrors Web's and Compose's `columnUnit`.
func comparisonColumnUnit(_ column: [String: Any]) -> String? {
    guard let unit = column["unit"] as? String, !unit.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
    return unit
}

/// A column header as VoiceOver hears it with each value: "Sales (SGD)". The unit is drawn as its own
/// smaller line under the label, so the brackets are spoken only; Web and Compose read the same name.
func comparisonColumnHeaderText(_ label: String, unit: String?) -> String {
    unit.map { "\(label) (\($0))" } ?? label
}

/// What VoiceOver reads for one row: the pinned label with every value and its previous value.
func comparisonRowDescription(label: String, columns: [String], cells: [Any]) -> String {
    ([label] + cells.indices.map { index in
        let value = comparisonCellText(cells[index], "value") ?? comparisonCellText(cells[index], "label") ?? ""
        let previous = comparisonCellText(cells[index], "previous").map { ", previous: \($0)" } ?? ""
        return "\(index < columns.count ? columns[index] : "Value"): \(value)\(previous)"
    }).joined(separator: ". ")
}
