import Foundation
import LittlePressSurfaceSpec

/// Local checks on one form control, the same rules the Web renderer runs as the user types
/// (`renderer-web/src/controls/fieldValidation.ts`) and the Compose renderer runs on submit. This
/// renderer runs them when a form is submitted and keeps them live afterwards. The shared case
/// table is `ui-foundation/surface/contracts/fixtures/renderer/field-validation.json`, copied into the
/// test bundle by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`.
///
/// The Host-supplied `error` prop is display-only and never changes the result, and a
/// disabled control is never checked.
struct StaticFieldValidationError: Equatable {
    let code: String
    let message: String
}

/// One refused submit; `attempt` makes a repeated submit on the same field refocus it.
struct StaticFormReveal: Equatable {
    let nodeId: String
    let attempt: Int
}

private let fieldMessages: [String: String] = [
    "required": "This field is required.",
    "invalid_email": "Enter a valid email address.",
    "invalid_url": "Enter a valid http or https URL.",
    "invalid_phone_e164": "Enter a phone number with country code, such as +65 9123 4567.",
    "invalid_phone_sg": "Enter a valid Singapore phone number.",
    "invalid_phone_cn": "Enter a valid mainland China phone number.",
    "invalid_phone_us": "Enter a valid US phone number.",
    "invalid_phone_gb": "Enter a valid UK phone number.",
    "invalid_iso_date": "Enter a valid date.",
    "invalid_time": "Enter a valid time.",
    "invalid_datetime": "Enter a valid date and time.",
    "invalid_number": "Enter a valid number.",
    "invalid_slider_value": "Choose a value within the allowed range.",
    "invalid_integer": "Enter a whole number without spaces, decimals or an exponent.",
]

private func fieldError(_ code: String) -> StaticFieldValidationError {
    StaticFieldValidationError(code: code, message: fieldMessages[code] ?? code)
}

let staticFieldComponents: Set<String> = ["lp.input-field", "lp.select", "lp.checkbox", "lp.choice-group", "lp.slider"]

func staticFieldValidationError(component: String, props: [String: Any]) -> StaticFieldValidationError? {
    if props["disabled"] as? Bool == true { return nil }
    let required = props["required"] as? Bool == true
    switch foundationAliases[component] ?? component {
    case "lp.input-field":
        return inputFieldError(props)
    case "lp.select":
        return required && (props["value"] as? String ?? "").isEmpty ? fieldError("required") : nil
    case "lp.checkbox":
        return required && !staticBooleanValue(props) ? fieldError("required") : nil
    case "lp.choice-group":
        let missing = props["multiple"] as? Bool == true
            ? staticStringValues(props).isEmpty
            : (props["value"] as? String ?? "").isEmpty
        return required && missing ? StaticFieldValidationError(code: "required", message: "Choose at least one option.") : nil
    case "lp.slider":
        let minimum = staticNumberValue(props, "min", fallback: 0)
        let maximum = staticNumberValue(props, "max", fallback: 100)
        let step = staticNumberValue(props, "step", fallback: 1)
        // A slider with no value starts at `min`, so an absent value is not an error.
        let value = staticNumberValue(props, "value", fallback: minimum)
        return staticSliderValueIsValid(value, minimum: minimum, maximum: maximum, step: step) ? nil : fieldError("invalid_slider_value")
    default:
        return nil
    }
}

/// The first control under `node`, in reading order, that fails its local check. A control its
/// own or an ancestor's `visible` hides is not drawn, so it is not checked (`staticValidateForm`).
func staticFirstInvalidField(_ node: StaticNode) -> StaticNode? {
    staticValidateForm(node).firstInvalid
}

extension StaticNode {
    func containsNode(id target: String) -> Bool {
        id == target || children.contains { $0.containsNode(id: target) }
    }
}

func staticSliderValueIsValid(_ value: Double, minimum: Double, maximum: Double, step: Double) -> Bool {
    guard value.isFinite, minimum.isFinite, maximum.isFinite, step.isFinite,
          minimum < maximum, step > 0, value >= minimum, value <= maximum else { return false }
    let steps = (value - minimum) / step
    return abs(steps - steps.rounded()) <= 1e-9
}

private let boundedInputTypes: Set<String> = ["date", "time", "datetime-local"]

private func inputFieldError(_ props: [String: Any]) -> StaticFieldValidationError? {
    let text = staticStringValue(props)
    let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if value.isEmpty { return props["required"] as? Bool == true ? fieldError("required") : nil }
    // The integer profile checks the text as typed: a space around the digits is an error.
    if props["validation"] as? String == "integer" {
        if let error = integerFieldError(text, props) { return error }
    } else if let code = profileError(value, profile: props["validation"] as? String ?? "none") { return fieldError(code) }
    let inputType = props["inputType"] as? String ?? "text"
    if let code = inputTypeError(value, inputType: inputType) { return fieldError(code) }
    guard boundedInputTypes.contains(inputType), let normalized = normalizeInputBound(value, inputType: inputType) else { return nil }
    let minimum = props["min"] as? String
    let maximum = props["max"] as? String
    if let minimum, let bound = normalizeInputBound(minimum, inputType: inputType), normalized < bound {
        return StaticFieldValidationError(code: "below_min", message: "Choose a value on or after \(minimum).")
    }
    if let maximum, let bound = normalizeInputBound(maximum, inputType: inputType), normalized > bound {
        return StaticFieldValidationError(code: "above_max", message: "Choose a value on or before \(maximum).")
    }
    return nil
}

/// Whole-string match. Digit classes are spelled `[0-9]`: ICU's `\d` also matches other
/// scripts' digits, which the Web and Compose renderers reject.
private func matches(_ pattern: String, _ value: String, caseInsensitive: Bool = false) -> Bool {
    guard let regex = try? NSRegularExpression(pattern: pattern, options: caseInsensitive ? [.caseInsensitive] : []) else { return false }
    let range = NSRange(value.startIndex..<value.endIndex, in: value)
    return regex.firstMatch(in: value, options: [.anchored], range: range)?.range == range
}

private func captures(_ pattern: String, _ value: String) -> [String]? {
    guard let regex = try? NSRegularExpression(pattern: pattern) else { return nil }
    let range = NSRange(value.startIndex..<value.endIndex, in: value)
    guard let match = regex.firstMatch(in: value, options: [.anchored], range: range), match.range == range else { return nil }
    return (1..<match.numberOfRanges).map { index in
        Range(match.range(at: index), in: value).map { String(value[$0]) } ?? ""
    }
}

private let timePattern = "([01][0-9]|2[0-3]):([0-5][0-9])(?::([0-5][0-9])(?:\\.([0-9]{1,3}))?)?"

private func profileError(_ value: String, profile: String) -> String? {
    let valid: Bool
    switch profile {
    case "email": valid = matches("[^\\s@]+@[^\\s@]+\\.[^\\s@]{2,}", value)
    case "url": valid = matches("https?://[^\\s/?#]+(?:[/?#]\\S*)?", value, caseInsensitive: true)
    case "phone-e164": valid = compactPhone(value).map { matches("\\+[1-9][0-9]{7,14}", $0) } ?? false
    case "phone-sg": valid = localPhone(value, international: "+65", country: "65", countryLength: 10).map { matches("[3689][0-9]{7}", $0) } ?? false
    case "phone-cn": valid = localPhone(value, international: "+86", country: "86", countryLength: 13).map { matches("1[3-9][0-9]{9}", $0) } ?? false
    case "phone-us": valid = localPhone(value, international: "+1", country: "1", countryLength: 11).map { matches("[2-9][0-9]{2}[2-9][0-9]{6}", $0) } ?? false
    case "phone-gb": valid = compactPhone(value).map { matches("\\+44[0-9]{10}", $0) || matches("0[0-9]{10}", $0) } ?? false
    case "iso-date": valid = isIsoDate(value)
    case "number": valid = isDecimalNumber(value)
    // `none`, `host` and anything unknown run no local format check, as on Web.
    default: return nil
    }
    // `phone-e164` -> `invalid_phone_e164`, `iso-date` -> `invalid_iso_date`.
    return valid ? nil : "invalid_" + profile.replacingOccurrences(of: "-", with: "_")
}

private func inputTypeError(_ value: String, inputType: String) -> String? {
    switch inputType {
    case "date": return isIsoDate(value) ? nil : "invalid_iso_date"
    case "time": return matches(timePattern, value) ? nil : "invalid_time"
    case "datetime-local":
        guard let separator = value.firstIndex(of: "T"), separator != value.startIndex else { return "invalid_datetime" }
        let valid = isIsoDate(String(value[..<separator])) && matches(timePattern, String(value[value.index(after: separator)...]))
        return valid ? nil : "invalid_datetime"
    case "number": return isDecimalNumber(value) ? nil : "invalid_number"
    default: return nil
    }
}

private func isDecimalNumber(_ value: String) -> Bool {
    matches("[+-]?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)(?:[eE][+-]?[0-9]+)?", value) && (Double(value)?.isFinite ?? false)
}

private func isIsoDate(_ value: String) -> Bool {
    guard let parts = captures("([0-9]{4})-([0-9]{2})-([0-9]{2})", value),
          let year = Int(parts[0]), let month = Int(parts[1]), let day = Int(parts[2]),
          (1...12).contains(month) else { return false }
    let leap = year % 400 == 0 || (year % 4 == 0 && year % 100 != 0)
    let daysInMonth = month == 2 ? (leap ? 29 : 28) : [4, 6, 9, 11].contains(month) ? 30 : 31
    return (1...daysInMonth).contains(day)
}

/// Web `normalizeInputBound`: compare dates as written and times as `HH:MM:SS.mmm`.
private func normalizeInputBound(_ value: String, inputType: String) -> String? {
    switch inputType {
    case "date": return isIsoDate(value) ? value : nil
    case "time": return normalizeTime(value)
    case "datetime-local":
        guard let separator = value.firstIndex(of: "T"), separator != value.startIndex else { return nil }
        let date = String(value[..<separator])
        guard isIsoDate(date), let time = normalizeTime(String(value[value.index(after: separator)...])) else { return nil }
        return "\(date)T\(time)"
    default: return nil
    }
}

private func normalizeTime(_ value: String) -> String? {
    guard let parts = captures(timePattern, value) else { return nil }
    let second = parts[2].isEmpty ? "00" : parts[2]
    let fraction = parts[3].padding(toLength: 3, withPad: "0", startingAt: 0)
    return "\(parts[0]):\(parts[1]):\(second).\(fraction)"
}

private func compactPhone(_ value: String) -> String? {
    let compact = value.replacingOccurrences(of: "[\\s().-]", with: "", options: .regularExpression)
    return matches("\\+?[0-9]+", compact) ? compact : nil
}

private func localPhone(_ value: String, international: String, country: String, countryLength: Int) -> String? {
    guard let phone = compactPhone(value) else { return nil }
    if phone.hasPrefix(international) { return String(phone.dropFirst(international.count)) }
    if phone.count == countryLength && phone.hasPrefix(country) { return String(phone.dropFirst(country.count)) }
    return phone
}

/// Web's `validation="integer"` rule (`fieldValidation.ts`): safe-integer text, then the decimal
/// string bounds `min` and `max`, then `step` counted from `min` (or 0). A bound that is not a safe
/// integer refuses every value, and a step that is not a positive safe integer counts as 1. The
/// calculation reading the field converts the same text the same way.
private func integerFieldError(_ text: String, _ props: [String: Any]) -> StaticFieldValidationError? {
    guard let current = staticSafeIntegerText(text) else { return fieldError("invalid_integer") }
    let minimum = props["min"].map(staticJsNumber)
    let maximum = props["max"].map(staticJsNumber)
    let declaredStep = props["step"].map(staticJsNumber) ?? 1
    let step = staticIsSafeInteger(declaredStep) && declaredStep > 0 ? Int64(declaredStep) : 1
    let below = minimum.map { !staticIsSafeInteger($0) || Double(current) < $0 } ?? false
    let above = maximum.map { !staticIsSafeInteger($0) || Double(current) > $0 } ?? false
    if below || above {
        let min = minimum.map(staticNumberText)
        let max = maximum.map(staticNumberText)
        let message: String
        if let min, let max { message = "Enter a whole number from \(min) to \(max)." }
        else if let min { message = "Enter a whole number of at least \(min)." }
        else { message = "Enter a whole number of at most \(max ?? "undefined")." }
        return StaticFieldValidationError(code: "integer_range", message: message)
    }
    let start = minimum.map { Int64($0) } ?? 0
    if (current - start) % step != 0 {
        return StaticFieldValidationError(code: "integer_step", message: "Enter a whole number in steps of \(step), starting at \(start).")
    }
    return nil
}

private let maxSafeInteger: Int64 = 9_007_199_254_740_991

func staticIsSafeInteger(_ value: Double) -> Bool {
    value.isFinite && value.rounded(.towardZero) == value && value.magnitude <= Double(maxSafeInteger)
}

/// Web `isSafeIntegerText`: up to 512 ASCII digits with an optional sign, within 2^53 − 1.
func staticSafeIntegerText(_ text: String) -> Int64? {
    let negative = text.hasPrefix("-")
    let digits = text.hasPrefix("+") || negative ? String(text.dropFirst()) : text
    guard text.utf16.count <= 512, !digits.isEmpty, digits.utf8.allSatisfy({ (48...57).contains($0) }) else { return nil }
    let significant = digits.drop { $0 == "0" }
    guard significant.count <= 16, let magnitude = Int64(significant.isEmpty ? "0" : String(significant)),
          magnitude <= maxSafeInteger else { return nil }
    return negative ? -magnitude : magnitude
}

/// JavaScript `Number(value)` for the JSON a bound prop can hold: numbers as they are, booleans as 1
/// and 0, null as 0, and text trimmed, empty as 0, otherwise a decimal, `Infinity` or a
/// `0x`/`0o`/`0b` integer. Anything else is NaN.
func staticJsNumber(_ value: Any) -> Double {
    if value is NSNull { return 0 }
    if let number = value as? NSNumber {
        if CFGetTypeID(number) == CFBooleanGetTypeID() { return number.boolValue ? 1 : 0 }
        return number.doubleValue
    }
    guard let raw = value as? String else { return .nan }
    let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if text.isEmpty { return 0 }
    if matches("[+-]?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)(?:[eE][+-]?[0-9]+)?", text) { return Double(text) ?? .nan }
    switch text {
    case "Infinity", "+Infinity": return .infinity
    case "-Infinity": return -.infinity
    default: break
    }
    let radix: Int
    switch text.prefix(2).lowercased() {
    case "0x": radix = 16
    case "0o": radix = 8
    case "0b": radix = 2
    default: return .nan
    }
    let digits = text.dropFirst(2)
    guard !digits.isEmpty else { return .nan }
    var total = 0.0
    for character in digits {
        guard let digit = character.hexDigitValue, digit < radix else { return .nan }
        total = total * Double(radix) + Double(digit)
    }
    return total
}
