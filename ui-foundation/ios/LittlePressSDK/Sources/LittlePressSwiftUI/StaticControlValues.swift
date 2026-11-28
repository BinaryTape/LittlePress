import CoreGraphics
import Foundation
import CoreFoundation

struct StaticControlOption: Equatable {
    let value: String
    let label: String
    let disabled: Bool
}

struct StaticSliderMark: Equatable {
    let value: Double
    let label: String?
    let fraction: Double
}

func staticControlOptions(_ props: [String: Any]) -> [StaticControlOption] {
    (props["options"] as? [[String: Any]] ?? []).compactMap { option in
        guard let value = option["value"] as? String, let label = option["label"] as? String else { return nil }
        return StaticControlOption(value: value, label: label, disabled: option["disabled"] as? Bool ?? false)
    }
}

/// A bound number as Web prints it, with JavaScript's `String(number)`: every number this
/// renderer draws as text goes through here, so 82.4 reads "82.4" on all three renderers.
///
/// The digits are the shortest ones that read back as the same `Double`. `NSNumber.stringValue`
/// must not be used: it prints 16 significant digits, so the 82.4 `JSONSerialization` returns
/// reads "82.40000000000001". Swift's `description` holds the shortest digits but lays them out
/// differently ("1e-07", "100.0"), so they are placed by ECMAScript's Number::toString rule:
/// in full from 1e-6 up to below 1e21, exponent form outside it ("1e-7", "1e+21"). -0 prints "0".
func staticNumberText(_ value: Double) -> String {
    guard value.isFinite else { return value.isNaN ? "NaN" : value < 0 ? "-Infinity" : "Infinity" }
    guard value != 0 else { return "0" }
    let printed = value.magnitude.description
    var mantissa = printed
    var exponent = 0
    if let mark = printed.firstIndex(where: { $0 == "e" || $0 == "E" }) {
        mantissa = String(printed[..<mark])
        exponent = Int(printed[printed.index(after: mark)...]) ?? 0
    }
    let parts = mantissa.split(separator: ".", maxSplits: 1, omittingEmptySubsequences: false)
    var digits = Array(parts[0] + (parts.count > 1 ? parts[1] : ""))
    // The value is 0.d1d2…dk × 10^point; leading zeros move the point, trailing ones do not.
    var point = parts[0].count + exponent
    while digits.first == "0" { digits.removeFirst(); point -= 1 }
    while digits.last == "0" { digits.removeLast() }
    let count = digits.count
    let text: String
    if count <= point && point <= 21 {
        text = String(digits) + String(repeating: "0", count: point - count)
    } else if 0 < point && point <= 21 {
        text = String(digits[..<point]) + "." + String(digits[point...])
    } else if -6 < point && point <= 0 {
        text = "0." + String(repeating: "0", count: -point) + String(digits)
    } else {
        let power = point - 1
        let lead = count == 1 ? String(digits) : String(digits[0]) + "." + String(digits[1...])
        text = lead + "e" + (power < 0 ? "-" : "+") + String(abs(power))
    }
    return value < 0 ? "-" + text : text
}

func staticStringValue(_ props: [String: Any]) -> String {
    if let text = props["value"] as? String { return text }
    if let number = props["value"] as? NSNumber,
       CFGetTypeID(number) != CFBooleanGetTypeID(), number.doubleValue.isFinite {
        return staticNumberText(number.doubleValue)
    }
    return ""
}

func staticBooleanValue(_ props: [String: Any]) -> Bool {
    props["value"] as? Bool ?? false
}

func staticStringValues(_ props: [String: Any]) -> Set<String> {
    Set(props["value"] as? [String] ?? [])
}

func staticNumberValue(_ props: [String: Any], _ key: String, fallback: Double) -> Double {
    let value = (props[key] as? NSNumber)?.doubleValue ?? fallback
    return value.isFinite ? value : fallback
}

func staticNumberLabel(_ props: [String: Any], _ key: String, fallback: String) -> String {
    guard let value = props[key] as? NSNumber else { return fallback }
    return staticNumberText(value.doubleValue)
}

/// Snap the native position to the declared decimal stops before writing it to the data model.
func staticSliderStepValue(_ position: Double, minimum: Double, maximum: Double, step: Double) -> Double? {
    guard position.isFinite, minimum < maximum, step > 0 else { return nil }
    let stop = ((min(max(position, minimum), maximum) - minimum) / step).rounded(.toNearestOrEven)
    guard stop.isFinite else { return nil }

    // The origin can carry more decimal places than the step, for example -0.45 with step 0.1.
    let places = max(sliderDecimalPlaces(minimum), sliderDecimalPlaces(step))
    let scale = Double("1e" + String(places)) ?? .infinity
    func value(at index: Double) -> Double {
        let value = minimum + index * step
        let scaled = value * scale
        return scaled.isFinite ? scaled.rounded(.toNearestOrEven) / scale : value
    }

    let snapped = value(at: stop)
    // An upper bound between two stops leaves the lower one as the last valid value.
    let result = snapped > maximum ? value(at: stop - 1) : snapped
    guard (minimum...maximum).contains(result) else { return nil }
    return result == 0 ? 0 : result
}

private func sliderDecimalPlaces(_ value: Double) -> Int {
    let parts = value.description.split(maxSplits: 1) { $0 == "e" || $0 == "E" }
    let mantissa = parts[0].split(separator: ".", maxSplits: 1)
    let fraction = mantissa.count == 2 ? mantissa[1].reversed().drop(while: { $0 == "0" }).count : 0
    let exponent = parts.count == 2 ? Int(parts[1]) ?? 0 : 0
    return max(0, fraction - exponent)
}

func staticSliderMarks(_ props: [String: Any], minimum: Double, maximum: Double) -> [StaticSliderMark] {
    guard minimum.isFinite, maximum.isFinite, maximum > minimum else { return [] }
    let span = maximum - minimum
    let raw = props["marks"] as? [[String: Any]] ?? []
    let parsed: [StaticSliderMark] = raw.compactMap { entry in
        guard let num = entry["value"] as? NSNumber,
              CFGetTypeID(num) != CFBooleanGetTypeID() else { return nil }
        let value = num.doubleValue
        guard value.isFinite, value >= minimum, value <= maximum else { return nil }
        let rawLabel = entry["label"] as? String
        let label = rawLabel.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
        let fraction = min(1, max(0, (value - minimum) / span))
        return StaticSliderMark(value: value, label: label, fraction: fraction)
    }.sorted { $0.value < $1.value }
    var deduped: [StaticSliderMark] = []
    for mark in parsed {
        if let prev = deduped.last, abs(prev.value - mark.value) <= 1e-9 {
            if prev.label == nil, mark.label != nil {
                deduped[deduped.count - 1] = mark
            }
            continue
        }
        deduped.append(mark)
    }
    return deduped
}

func staticSliderValueLabel(value: Double, marks: [StaticSliderMark]) -> String {
    if let match = marks.first(where: { abs($0.value - value) <= 1e-9 }), let label = match.label, !label.isEmpty {
        return label
    }
    return staticNumberText(value)
}

struct StaticSliderMarkPlacement {
    let visible: Set<Int>
    let lefts: [Int: Double]
}

/// Selects which slider mark labels fit below the track with zero horizontal overlap.
/// Matches Web's `selectVisibleSliderMarkLabels` and Compose's `selectVisibleSliderMarkLabels`.
func selectVisibleSliderMarkLabels(
    marks: [StaticSliderMark],
    labelWidths: [Double],
    containerWidth: Double,
    gap: Double = 8,
    currentValue: Double
) -> StaticSliderMarkPlacement {
    let labeled = marks.indices.filter {
        $0 < labelWidths.count && labelWidths[$0] > 0 && !(marks[$0].label ?? "").isEmpty
    }
    if labeled.isEmpty { return StaticSliderMarkPlacement(visible: [], lefts: [:]) }
    guard containerWidth > 0 else {
        return StaticSliderMarkPlacement(visible: Set(labeled), lefts: [:])
    }

    var spans: [Int: (left: Double, right: Double)] = [:]
    for index in labeled {
        let mark = marks[index]
        let width = labelWidths[index]
        let rawLeft: Double
        if mark.fraction <= 0.01 {
            rawLeft = 0
        } else if mark.fraction >= 0.99 {
            rawLeft = containerWidth - width
        } else {
            rawLeft = containerWidth * mark.fraction - width / 2
        }
        let left = min(max(0, rawLeft), max(0, containerWidth - width))
        spans[index] = (left, left + width)
    }

    func fits(_ indices: [Int]) -> Bool {
        for index in indices {
            if labelWidths[index] > containerWidth { return false }
        }
        guard indices.count > 1 else { return true }
        for i in 1..<indices.count {
            guard let prev = spans[indices[i - 1]], let curr = spans[indices[i]] else { continue }
            if prev.right + gap > curr.left { return false }
        }
        return true
    }

    func build(_ indices: [Int]) -> StaticSliderMarkPlacement {
        var lefts: [Int: Double] = [:]
        for index in indices {
            if let span = spans[index] { lefts[index] = span.left }
        }
        return StaticSliderMarkPlacement(visible: Set(indices), lefts: lefts)
    }

    if fits(labeled) { return build(labeled) }

    let first = labeled[0]
    let last = labeled[labeled.count - 1]
    let active = labeled.first { abs(marks[$0].value - currentValue) <= 1e-9 }

    var candidates: [Int] = [first]
    if let active, active != first, active != last { candidates.append(active) }
    if last != first { candidates.append(last) }
    if fits(candidates) { return build(candidates) }

    let endpoints = last != first ? [first, last] : [first]
    if fits(endpoints) { return build(endpoints) }

    if let active, fits([active]) { return build([active]) }
    if fits([first]) { return build([first]) }
    return StaticSliderMarkPlacement(visible: [], lefts: [:])
}

func staticInitialTabIndex(_ props: [String: Any], childCount: Int) -> Int {
    guard childCount > 0 else { return 0 }
    let requested = (props["initialIndex"] as? NSNumber)?.intValue ?? 0
    return (0..<childCount).contains(requested) ? requested : 0
}

/// Web `.lp-tab-list` / `.lp-tab` neutral metrics: Geist text tabs with an ink underline.
enum StaticTabMetrics {
    static let height: CGFloat = 48
    static let minWidth: CGFloat = 44
    static let horizontalPadding: CGFloat = 2
    static let gap: CGFloat = 24
    static let panelGap: CGFloat = 16
    static let indicator: CGFloat = 2
    static let divider: CGFloat = 1
    static let labelSize: CGFloat = 14
}

/// Web keeps a form's submit control pressable and checks validity when it is pressed:
/// an invalid form raises no Host action and moves focus to the first field that failed.
/// Only the Host's own `disabled`, a missing submit action, or a read-only surface take
/// the control away. Compose and the Web renderer apply this same rule.
func staticFormSubmitIsEnabled(interactive: Bool, disabled: Bool, hasSubmitAction: Bool) -> Bool {
    interactive && !disabled && hasSubmitAction
}

func staticTabLabels(_ props: [String: Any]) -> [String] {
    props["labels"] as? [String] ?? []
}

struct StaticPopoverTriggerMetrics: Equatable {
    let variant: String
    let intent: String
    let minHeight: CGFloat
    let horizontalPadding: CGFloat
    let verticalPadding: CGFloat
    let fontSize: CGFloat
}

func staticPopoverTriggerMetrics(
    variant rawVariant: String?,
    intent rawIntent: String?,
    size rawSize: String?,
    defaultMinHeight: CGFloat = 44
) -> StaticPopoverTriggerMetrics {
    let validIntents: Set<String> = ["ink", "accent", "ghost", "danger"]
    let validVariants: Set<String> = ["solid", "soft", "outline", "ghost"]
    let explicitIntent = rawIntent.flatMap { validIntents.contains($0) ? $0 : nil }
    let explicitVariant = rawVariant.flatMap { validVariants.contains($0) ? $0 : nil }
    let variant: String = explicitVariant ?? {
        switch explicitIntent {
        case "danger": return "outline"
        case "ghost": return "ghost"
        case "accent", "ink": return "solid"
        default: return "outline"
        }
    }()
    let intent: String = explicitIntent ?? {
        switch variant {
        case "solid": return "accent"
        case "ghost": return "ghost"
        default: return "ink"
        }
    }()
    let minHeight: CGFloat
    let hPad: CGFloat
    let vPad: CGFloat
    let fontSize: CGFloat
    switch rawSize {
    case "sm":
        minHeight = 36; hPad = 12; vPad = 7; fontSize = 13
    case "lg":
        minHeight = 48; hPad = 20; vPad = 13; fontSize = 15
    default:
        minHeight = defaultMinHeight; hPad = 16; vPad = 10; fontSize = 14
    }
    return StaticPopoverTriggerMetrics(
        variant: variant,
        intent: intent,
        minHeight: minHeight,
        horizontalPadding: hPad,
        verticalPadding: vPad,
        fontSize: fontSize
    )
}
