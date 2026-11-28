import Foundation

/// The renderer half of `local-calculation-v1`: the seven fixed functions of `CalculationSpec`,
/// evaluated on the device with the semantics of Web's `renderer-web/src/controls/calculations.ts` and
/// Compose's `LocalCalculation.kt`.
///
/// - Values are exact rationals. Every step reduces, then refuses a numerator or denominator
///   beyond 2^53 − 1 (`calculation_overflow`); dividing by zero is `division_by_zero`.
/// - `roundMinor` and `formatMoney` round half away from zero; `formatMoney` writes `CNY 1.01`.
/// - A non-integer result shown as text keeps every digit (`0.3`), or is the reduced fraction
///   (`1/3`) when the decimal would not end.
/// - Only `divide.right` may be a literal, `100` or `10000`; every other operand binds data.
///   Calls nest at most `CalculationSpec.maxDepth` deep, and one input snapshot makes at most
///   `CalculationSpec.maxCallsPerEvaluation` calls (`calculation_budget`).
/// - A failure is a `CalculationFailure`, never null, zero or an old value.
///
/// The shared cases are `ui-foundation/surface/contracts/fixtures/renderer/local-calculation.json`.
public struct CalculationFailure: Equatable {
    public static let kind = "calculation-error"
    public let code: String
    public let message: String?
    public init(code: String, message: String? = nil) { self.code = code; self.message = message }

    /// How a failure travels in resolved props: Web's `CalculationFailure` object.
    public var json: [String: Any] {
        var object: [String: Any] = ["kind": Self.kind, "code": code]
        if let message { object["message"] = message }
        return object
    }

    /// The failure a resolved prop holds, or nil when it holds a value.
    public static func from(_ value: Any?) -> CalculationFailure? {
        guard let object = value as? [String: Any], object["kind"] as? String == kind, let code = object["code"] as? String else { return nil }
        return CalculationFailure(code: code, message: object["message"] as? String)
    }
}

/// What one binding path holds for a calculation: a value (nil when absent), or a refusal.
public enum CalculationRead {
    case value(Any?)
    case refused(CalculationFailure)
}

/// A function call naming one of the seven calculation functions.
public func isCalculationCall(_ value: Any?) -> Bool {
    guard let name = (value as? [String: Any])?["call"] as? String else { return false }
    return CalculationSpec.functions[name] != nil
}

/// The absolute binding paths a calculation reads, whatever it evaluates to: a relative path is
/// read inside the repeated `item`. A renderer shows these fields' local errors as they are
/// typed, since the amounts depending on them say only that they are unavailable.
public func calculationReadPaths(_ value: Any, item: String?) -> Set<String> {
    var paths: Set<String> = []
    func visit(_ node: Any?) {
        guard let object = node as? [String: Any] else { return }
        if isBinding(object), let path = object["path"] as? String {
            if path.hasPrefix("/") { paths.insert(path) } else if let item { paths.insert("\(item)/\(path)") }
            return
        }
        (object["args"] as? [String: Any])?.values.forEach(visit)
    }
    visit(value)
    return paths
}

/// One input snapshot: the call budget and the cache belong to it. A new edit or Host update gets
/// a new session. `read` resolves a binding path (absolute, or relative to the item).
public final class CalculationSession {
    private let read: (String, String?) -> CalculationRead
    private var cache: [String: Outcome] = [:]
    private var calls = 0

    public init(read: @escaping (String, String?) -> CalculationRead) { self.read = read }

    /// A snapshot of `dataModel` as a surface reads it: only under `/data`, a relative path inside
    /// its item, and a path in `invalidInputs` (a field the renderer refuses) fails with
    /// `invalid_input` and that field's message.
    public static func over(_ dataModel: Any?, invalidInputs: [String: String] = [:]) -> CalculationSession {
        CalculationSession { path, item in
            let absolute = path.hasPrefix("/") ? path : item.map { "\($0)/\(path)" }
            guard let absolute, absolute == "/data" || absolute.hasPrefix("/data/") else {
                return .refused(CalculationFailure(code: "invalid_calculation"))
            }
            if let message = invalidInputs[absolute] { return .refused(CalculationFailure(code: "invalid_input", message: message)) }
            return .value(A2uiPointer.read(root: dataModel, pointer: absolute))
        }
    }

    /// A string, a whole number (`NSNumber`), or a `CalculationFailure.json` object.
    public func resolve(_ value: Any, item: String? = nil) -> Any {
        // Imported JSON need not have passed the server: bound the static tree before anything else.
        var count = 0
        var forbiddenLiteral = false
        func bounded(_ node: Any, _ depth: Int) -> Bool {
            count += 1
            if count > CalculationSpec.maxCallsPerEvaluation * 8 || depth > CalculationSpec.maxDepth * 2 + 4 { return false }
            let children: [Any]
            if let object = node as? [String: Any] {
                children = Array(object.values)
                if isCalculationCall(object), let args = object["args"] as? [String: Any] {
                    let literals = CalculationSpec.literalArguments[object["call"] as? String ?? ""]
                    for (name, argument) in args where !isBinding(argument) && !isFunctionCall(argument) {
                        guard let literal = numberOf(argument), literals?[name]?.contains(where: { Double($0) == literal }) == true else {
                            forbiddenLiteral = true
                            continue
                        }
                    }
                }
            } else if let array = node as? [Any] {
                children = array
            } else { return true }
            return children.allSatisfy { bounded($0, depth + 1) }
        }
        if !bounded(value, 0) { return CalculationFailure(code: "calculation_budget").json }
        // Every branch is inspected before an unfinished draft can short-circuit evaluation.
        if forbiddenLiteral { return CalculationFailure(code: "invalid_calculation").json }
        let keyed: [Any] = [item ?? NSNull(), value]
        let key = (JSONSerialization.isValidJSONObject(keyed) ? try? JSONSerialization.data(withJSONObject: keyed, options: [.sortedKeys]) : nil)
            .map { String(decoding: $0, as: UTF8.self) } ?? "\(item ?? "")\u{0}\(value)"
        let outcome: Outcome
        if let cached = cache[key] { outcome = cached } else {
            outcome = evaluate(value, item: item, depth: 0)
            cache[key] = outcome
        }
        switch outcome {
        case .failed(let failure): return failure.json
        case .ok(.text(let text)): return text
        case .ok(.number(let rational)): return rational.display()
        }
    }

    private func evaluate(_ value: Any, item: String?, depth: Int) -> Outcome {
        if isBinding(value), let binding = value as? [String: Any], let path = binding["path"] as? String {
            if binding.count != 1 { return failed("invalid_calculation") }
            switch read(path, item) {
            case .refused(let failure): return .failed(failure)
            // Strings are only consumed by parseInteger or the currency parameter.
            case .value(let resolved): return (resolved as? String).map { .ok(.text($0)) } ?? integer(resolved)
            }
        }
        if let text = value as? String { return .ok(.text(text)) }
        if numberOf(value) != nil { return integer(value) }
        guard let call = value as? [String: Any], isFunctionCall(call), let name = call["call"] as? String,
              let arguments = CalculationSpec.functions[name], let args = call["args"] as? [String: Any],
              call["catalogId"].map({ ($0 as? String).map(CalculationSpec.acceptedCatalogIds.contains) ?? false }) ?? true,
              call.keys.allSatisfy(["call", "args", "catalogId"].contains) else { return failed("invalid_calculation") }
        if depth >= CalculationSpec.maxDepth { return failed("calculation_budget") }
        calls += 1
        if calls > CalculationSpec.maxCallsPerEvaluation { return failed("calculation_budget") }
        if args.count != arguments.count || !arguments.allSatisfy({ args[$0] != nil }) { return failed("invalid_calculation") }
        var values: [CalcValue] = []
        for argument in arguments {
            switch evaluate(args[argument]!, item: item, depth: depth + 1) {
            case .failed(let failure): return .failed(failure)
            case .ok(let value): values.append(value)
            }
        }
        let left = values[0]
        let right = values.count > 1 ? values[1] : nil
        if name == "parseInteger" {
            switch left {
            case .text(let text): return integerText(text)
            case .number(let rational): return rational.denominator == 1 ? .ok(left) : failed("invalid_integer")
            }
        }
        if name == "formatMoney" {
            guard case .text("CNY") = right else { return failed("unsupported_currency") }
            guard case .number(let minor) = left else { return failed("invalid_calculation") }
            return .ok(.text(minor.money()))
        }
        guard case .number(let a) = left else { return failed("invalid_calculation") }
        if name == "roundMinor" { return Rational.of(a.rounded(), 1) }
        guard case .number(let b) = right else { return failed("invalid_calculation") }
        switch name {
        case "add": return a.plus(b, negate: false)
        case "subtract": return a.plus(b, negate: true)
        case "multiply": return a.times(b)
        case "divide": return b.numerator == 0 ? failed("division_by_zero") : a.times(b.reciprocal())
        default: return failed("invalid_calculation")
        }
    }
}

private enum CalcValue {
    case text(String)
    case number(Rational)
}

private enum Outcome {
    case ok(CalcValue)
    case failed(CalculationFailure)
}

private func failed(_ code: String) -> Outcome { .failed(CalculationFailure(code: code)) }

/// Web `isDataBinding`: an object with a string `path` and no `call`.
private func isBinding(_ value: Any?) -> Bool {
    guard let object = value as? [String: Any] else { return false }
    return object["path"] is String && object["call"] == nil
}

/// Web `isFunctionCall`: an object with a string `call`.
private func isFunctionCall(_ value: Any?) -> Bool { (value as? [String: Any])?["call"] is String }

/// A JSON number as JavaScript reads it (the nearest double); nil for anything else, `true` included.
private func numberOf(_ value: Any?) -> Double? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
    return number.doubleValue
}

/// Web `integer()`: a whole JSON number or decimal integer text, within the safe range.
private func integer(_ value: Any?) -> Outcome {
    if let text = value as? String { return integerText(text) }
    guard let number = numberOf(value), number.isFinite, number.rounded(.towardZero) == number else { return failed("invalid_integer") }
    if number.magnitude > Double(CalculationSpec.maxSafeInteger) { return failed("calculation_overflow") }
    return Rational.of(Int64(number), 1)
}

/// 1–512 ASCII digits with an optional sign: no whitespace, fraction or exponent.
private func integerText(_ text: String) -> Outcome {
    let negative = text.hasPrefix("-")
    let digits = text.hasPrefix("+") || negative ? String(text.dropFirst()) : text
    guard text.utf16.count <= 512, !digits.isEmpty, digits.utf8.allSatisfy({ (48...57).contains($0) }) else { return failed("invalid_integer") }
    let significant = digits.drop { $0 == "0" }
    // 2^53 − 1 has 16 digits.
    guard significant.count <= 16, let magnitude = Int64(significant.isEmpty ? "0" : String(significant)),
          magnitude <= CalculationSpec.maxSafeInteger else { return failed("calculation_overflow") }
    return Rational.of(negative ? -magnitude : magnitude, 1)
}

/// A reduced fraction with a positive denominator; both parts stay within 2^53 − 1.
private struct Rational {
    let numerator: Int64
    let denominator: Int64

    static func of(_ numerator: Int64, _ denominator: Int64) -> Outcome {
        if denominator == 0 { return failed("division_by_zero") }
        let sign: Int64 = denominator < 0 ? -1 : 1
        let divisor = gcd(numerator, denominator)
        let n = sign * numerator / divisor
        let d = abs(denominator) / divisor
        if abs(n) > CalculationSpec.maxSafeInteger || d > CalculationSpec.maxSafeInteger { return failed("calculation_overflow") }
        return .ok(.number(Rational(numerator: n, denominator: d)))
    }

    func times(_ other: Rational) -> Outcome {
        // Cancelling across first keeps the result reduced, so the bound applies to it directly.
        let g1 = gcd(numerator, other.denominator)
        let g2 = gcd(other.numerator, denominator)
        guard let n = safeProduct(numerator / g1, other.numerator / g2),
              let d = safeProduct(denominator / g2, other.denominator / g1) else { return failed("calculation_overflow") }
        return .ok(.number(Rational(numerator: n, denominator: d)))
    }

    func reciprocal() -> Rational {
        numerator < 0 ? Rational(numerator: -denominator, denominator: -numerator) : Rational(numerator: denominator, denominator: numerator)
    }

    /// a/b ± c/d over the reduced denominator b·d/g, g = gcd(b, d). The numerator t is coprime with
    /// b/g and d/g, so the only factor left to cancel is gcd(t, g). t can pass 64 bits (|t| < 2^107)
    /// while the reduced result still fits, so it is kept as 128 bits.
    func plus(_ other: Rational, negate: Bool) -> Outcome {
        let g = gcd(denominator, other.denominator)
        let left = denominator / g
        let right = other.denominator / g
        let t = Wide.product(numerator, right).plus(Wide.product(negate ? -other.numerator : other.numerator, left))
        if t.isZero { return .ok(.number(Rational(numerator: 0, denominator: 1))) }
        let g2 = gcd(t.remainder(g), g)
        guard let n = t.quotient(g2), let d = safeProduct(left, right).flatMap({ safeProduct($0, g / g2) }) else {
            return failed("calculation_overflow")
        }
        return .ok(.number(Rational(numerator: n, denominator: d)))
    }

    /// The nearest whole number, half away from zero.
    func rounded() -> Int64 {
        let magnitude = abs(numerator)
        let bump: Int64 = (magnitude % denominator) * 2 >= denominator ? 1 : 0
        return (numerator < 0 ? -1 : 1) * (magnitude / denominator + bump)
    }

    /// `CNY -1.01`: the amount in minor units, rounded, with two minor digits.
    func money() -> String {
        let minor = rounded()
        let magnitude = abs(minor)
        let cents = magnitude % 100
        return "CNY \(minor < 0 ? "-" : "")\(magnitude / 100).\(cents < 10 ? "0" : "")\(cents)"
    }

    /// A whole number as a number; otherwise every decimal digit, or `n/d` when it would not end.
    func display() -> Any {
        if denominator == 1 { return NSNumber(value: numerator) }
        var factors = denominator
        for prime: Int64 in [2, 5] { while factors % prime == 0 { factors /= prime } }
        if factors != 1 { return "\(numerator)/\(denominator)" }
        let magnitude = abs(numerator)
        var remainder = magnitude % denominator
        var decimals = ""
        // A denominator of 2s and 5s below 2^53 ends within 53 digits.
        while remainder != 0 {
            remainder *= 10
            decimals += String(remainder / denominator)
            remainder %= denominator
        }
        return "\(numerator < 0 ? "-" : "")\(magnitude / denominator).\(decimals)"
    }
}

private func gcd(_ left: Int64, _ right: Int64) -> Int64 {
    var a = abs(left)
    var b = abs(right)
    while b != 0 { (a, b) = (b, a % b) }
    return a == 0 ? 1 : a
}

/// x·y when it stays within 2^53 − 1; both factors already do.
private func safeProduct(_ x: Int64, _ y: Int64) -> Int64? {
    if x == 0 || y == 0 { return 0 }
    return abs(y) > CalculationSpec.maxSafeInteger / abs(x) ? nil : x * y
}

/// A signed integer below 2^128 in magnitude, for the one intermediate that passes 64 bits.
private struct Wide {
    let negative: Bool
    let high: UInt64
    let low: UInt64

    var isZero: Bool { high == 0 && low == 0 }

    /// The exact product of two values within 2^53 − 1.
    static func product(_ x: Int64, _ y: Int64) -> Wide {
        let (high, low) = x.magnitude.multipliedFullWidth(by: y.magnitude)
        return Wide(negative: (x < 0) != (y < 0) && x != 0 && y != 0, high: high, low: low)
    }

    func plus(_ other: Wide) -> Wide {
        if negative == other.negative {
            let sum = low &+ other.low
            return Wide(negative: negative, high: high &+ other.high &+ (sum < low ? 1 : 0), low: sum)
        }
        let selfLarger = high != other.high ? high > other.high : low >= other.low
        let (larger, smaller) = selfLarger ? (self, other) : (other, self)
        let borrow: UInt64 = larger.low < smaller.low ? 1 : 0
        return Wide(negative: larger.negative, high: larger.high &- smaller.high &- borrow, low: larger.low &- smaller.low)
    }

    /// |self| mod `divisor`, for a divisor below 2^53.
    func remainder(_ divisor: Int64) -> Int64 { Int64(divide(UInt64(divisor)).remainder) }

    /// self / `divisor` when it divides exactly and fits the safe range, else nil.
    func quotient(_ divisor: Int64) -> Int64? {
        let (quotient, remainder) = divide(UInt64(divisor))
        guard remainder == 0, quotient.high == 0, quotient.low <= UInt64(CalculationSpec.maxSafeInteger) else { return nil }
        return negative ? -Int64(quotient.low) : Int64(quotient.low)
    }

    /// Long division a bit at a time: the remainder stays below the divisor, so below 2^54.
    private func divide(_ divisor: UInt64) -> (quotient: Wide, remainder: UInt64) {
        var remainder: UInt64 = 0
        var high: UInt64 = 0
        var low: UInt64 = 0
        for bit in stride(from: 127, through: 0, by: -1) {
            let next = bit >= 64 ? (self.high >> UInt64(bit - 64)) & 1 : (self.low >> UInt64(bit)) & 1
            remainder = (remainder << 1) | next
            if remainder >= divisor {
                remainder -= divisor
                if bit >= 64 { high |= 1 << UInt64(bit - 64) } else { low |= 1 << UInt64(bit) }
            }
        }
        return (Wide(negative: negative, high: high, low: low), remainder)
    }
}
