import Foundation

public enum AegisRuntimeDecoder {
    private static let schemas: [String: [String: Any]] = {
        let bytes = Data(aegisRuntimeSchemasJson.utf8)
        return (try! JSONSerialization.jsonObject(with: bytes)) as! [String: [String: Any]]
    }()

    public static func manifest(_ bytes: Data) throws -> AegisRuntimeManifest {
        let value = try decode(bytes, schema: "manifest", limit: AegisRuntimeLimits.manifestBytes)
        let manifest = try project(value, as: AegisRuntimeManifest.self)
        let assets = manifest.assets
        let sizes = [assets.bootstrapHtml.sizeBytes, assets.bootstrapScript.sizeBytes,
                     assets.displayScript.sizeBytes, assets.workerScript.sizeBytes]
        guard sizes.reduce(Int64(0), +) <= AegisRuntimeLimits.runtimeBytes else {
            throw AegisRuntimeDecodeError.invalidManifest
        }
        return manifest
    }

    public static func envelope(_ value: Any) throws -> [String: Any] {
        let bytes = try snapshot(value, limit: AegisRuntimeLimits.messageBytes)
        let parsed = try decode(bytes, schema: "envelope", limit: AegisRuntimeLimits.messageBytes)
        guard (try? JSONDecoder().decode(AegisEnvelope.self, from: bytes)) != nil else {
            throw AegisRuntimeDecodeError.invalidEnvelope
        }
        return parsed
    }

    public static func state(revision: Int, inputs: [String: Any], artifact: AegisArtifact) throws -> [String: Any] {
        let state: [String: Any] = ["revision": revision, "inputs": inputs]
        let bytes = try snapshot(state, limit: AegisRuntimeLimits.messageBytes)
        let parsed = try decode(bytes, schema: "state", limit: AegisRuntimeLimits.messageBytes)
        guard (try? JSONDecoder().decode(AegisState.self, from: bytes)) != nil else {
            throw AegisRuntimeDecodeError.invalidState
        }
        for (name, value) in inputs {
            guard let port = artifact.inputs[name], output(value, port: port) else {
                throw AegisRuntimeDecodeError.invalidState
            }
        }
        return parsed
    }

    public static func actionOutcome(_ value: [String: Any]) throws -> [String: Any] {
        let bytes = try snapshot(value, limit: AegisRuntimeLimits.messageBytes)
        return try decode(bytes, schema: "action_outcome", limit: AegisRuntimeLimits.messageBytes)
    }

    public static func output(_ value: Any, port: AegisPort) -> Bool {
        if value is NSNull { return port.nullable }
        if !validJSON(value) { return false }
        switch port.type {
        case "json": return true
        case "string": return value is String
        case "boolean":
            guard let number = value as? NSNumber else { return false }
            return CFGetTypeID(number) == CFBooleanGetTypeID()
        case "number":
            guard let number = value as? NSNumber else { return false }
            return CFGetTypeID(number) != CFBooleanGetTypeID() && number.doubleValue.isFinite
        default: return false
        }
    }

    public static func validJSON(_ value: Any) -> Bool {
        (try? snapshot(value, limit: AegisRuntimeLimits.messageBytes)) != nil
    }

    static func project<T: Decodable>(_ value: [String: Any], as type: T.Type) throws -> T {
        do { return try JSONDecoder().decode(T.self, from: JSONSerialization.data(withJSONObject: value)) }
        catch { throw AegisRuntimeDecodeError.invalidManifest }
    }

    static func snapshot(_ value: Any, limit: Int) throws -> Data {
        guard let bytes = compactJSONData(value, limit: limit) else {
            throw AegisRuntimeDecodeError.boundedJSON
        }
        return bytes
    }

    /// Encodes a JSON value into compact UTF-8 bytes matching ECMAScript `JSON.stringify`
    /// (shortest decimal numbers, unescaped `/`, sorted object keys), enforcing container depth
    /// and an optional UTF-8 byte ceiling.
    static func compactJSONData(_ value: Any, limit: Int? = nil) -> Data? {
        var out = Data()
        var count = 0

        func append(_ bytes: Data) -> Bool {
            if let limit, out.count + bytes.count > limit { return false }
            out.append(bytes)
            return true
        }

        func appendASCII(_ text: String) -> Bool {
            let utf8 = text.utf8
            if let limit, out.count + utf8.count > limit { return false }
            out.append(contentsOf: utf8)
            return true
        }

        func appendString(_ text: String) -> Bool {
            guard let encoded = try? JSONSerialization.data(
                withJSONObject: text,
                options: [.fragmentsAllowed, .withoutEscapingSlashes]
            ) else { return false }
            return append(encoded)
        }

        func walk(_ item: Any, depth: Int) -> Bool {
            count += 1
            guard depth <= AegisRuntimeLimits.containerDepth else { return false }
            if let limit, count > limit { return false }
            if item is NSNull { return appendASCII("null") }
            if let string = item as? String { return appendString(string) }
            if let number = item as? NSNumber {
                guard let text = compactJSONNumber(number) else { return false }
                return appendASCII(text)
            }
            if let array = item as? [Any] {
                guard appendASCII("[") else { return false }
                for (index, element) in array.enumerated() {
                    if index > 0, !appendASCII(",") { return false }
                    if !walk(element, depth: depth + 1) { return false }
                }
                return appendASCII("]")
            }
            if let object = item as? [String: Any] {
                guard appendASCII("{") else { return false }
                let keys = object.keys.sorted()
                for (index, key) in keys.enumerated() {
                    if index > 0, !appendASCII(",") { return false }
                    guard appendString(key), appendASCII(":"), let child = object[key] else { return false }
                    if !walk(child, depth: depth + 1) { return false }
                }
                return appendASCII("}")
            }
            return false
        }

        guard walk(value, depth: 0) else { return nil }
        return out
    }

    /// Formats a JSON number using ECMAScript `Number::toString` rules (shortest round-trip
    /// decimal representation), avoiding Foundation `JSONSerialization`'s `0.10000000000000001`
    /// inflation.
    private static func compactJSONNumber(_ number: NSNumber) -> String? {
        if CFGetTypeID(number) == CFBooleanGetTypeID() {
            return number.boolValue ? "true" : "false"
        }
        if !CFNumberIsFloatType(number as CFNumber) {
            if let signed = Int64(exactly: number) { return String(signed) }
            if let unsigned = UInt64(exactly: number) { return String(unsigned) }
        }
        let value = number.doubleValue
        guard value.isFinite else { return nil }
        if value == 0 { return "0" }
        let negative = value < 0
        let raw = String(abs(value))
        let digits: String
        let exp10: Int
        if let eIdx = raw.firstIndex(of: "e") ?? raw.firstIndex(of: "E") {
            let mantissa = raw[..<eIdx]
            guard let expPart = Int(raw[raw.index(after: eIdx)...]) else { return nil }
            if let dotIdx = mantissa.firstIndex(of: ".") {
                let intPart = mantissa[..<dotIdx]
                let fracPart = mantissa[mantissa.index(after: dotIdx)...]
                digits = String(intPart) + String(fracPart)
                exp10 = expPart + intPart.count
            } else {
                digits = String(mantissa)
                exp10 = expPart + mantissa.count
            }
        } else if let dotIdx = raw.firstIndex(of: ".") {
            let intPart = raw[..<dotIdx]
            let fracPart = raw[raw.index(after: dotIdx)...]
            if intPart == "0" {
                let trimmed = fracPart.drop(while: { $0 == "0" })
                digits = String(trimmed)
                exp10 = -(fracPart.count - trimmed.count)
            } else {
                digits = String(intPart) + String(fracPart)
                exp10 = intPart.count
            }
        } else {
            digits = raw
            exp10 = raw.count
        }
        var significant = digits
        while significant.count > 1, significant.last == "0" { significant.removeLast() }
        let k = significant.count
        let n = exp10
        let formatted: String
        if k <= n && n <= 21 {
            formatted = significant + String(repeating: "0", count: n - k)
        } else if 0 < n && n <= 21 {
            let split = significant.index(significant.startIndex, offsetBy: n)
            formatted = "\(significant[..<split]).\(significant[split...])"
        } else if -6 < n && n <= 0 {
            formatted = "0." + String(repeating: "0", count: -n) + significant
        } else if k == 1 {
            let exponent = n - 1
            formatted = "\(significant)e\(exponent >= 0 ? "+" : "")\(exponent)"
        } else {
            let exponent = n - 1
            formatted = "\(significant.first!).\(significant.dropFirst())e\(exponent >= 0 ? "+" : "")\(exponent)"
        }
        return negative ? "-\(formatted)" : formatted
    }

    private static func decode(_ bytes: Data, schema name: String, limit: Int) throws -> [String: Any] {
        try decode(bytes, schema: name, limit: limit, in: schemas)
    }

    /// The same bounded parse and schema check against another runtime's generated schemas
    /// (`AegisUiRuntimeDecoder`), so the two runtimes cannot drift in how they read JSON.
    static func decode(_ bytes: Data, schema name: String, limit: Int,
                       in schemas: [String: [String: Any]]) throws -> [String: Any] {
        guard bytes.count <= limit, !bytes.starts(with: [0xEF, 0xBB, 0xBF]),
              let text = String(data: bytes, encoding: .utf8),
              AegisArtifactDecoder.boundedSyntax(text.utf8),
              let value = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any],
              let schema = schemas[name] else { throw AegisRuntimeDecodeError.boundedJSON }
        guard validate(value, rule: schema, root: schema) else {
            throw name == "manifest" ? AegisRuntimeDecodeError.invalidManifest :
                  name == "state" ? AegisRuntimeDecodeError.invalidState :
                  name == "action_outcome" ? AegisRuntimeDecodeError.invalidActionOutcome :
                  name == "environment" ? AegisRuntimeDecodeError.invalidEnvironment :
                  AegisRuntimeDecodeError.invalidEnvelope
        }
        return value
    }

    private static func validate(_ value: Any, rule: [String: Any], root: [String: Any]) -> Bool {
        if let reference = rule["$ref"] as? String {
            guard reference.hasPrefix("#/$defs/"),
                  let defs = root["$defs"] as? [String: [String: Any]],
                  let resolved = defs[String(reference.dropFirst(8))] else { return false }
            return validate(value, rule: resolved, root: root)
        }
        if let alternatives = rule["oneOf"] as? [[String: Any]],
           alternatives.filter({ validate(value, rule: $0, root: root) }).count != 1 { return false }
        if let alternatives = rule["anyOf"] as? [[String: Any]],
           !alternatives.contains(where: { validate(value, rule: $0, root: root) }) { return false }
        if let conditions = rule["allOf"] as? [[String: Any]] {
            for condition in conditions {
                if let test = condition["if"] as? [String: Any],
                   validate(value, rule: test, root: root),
                   let then = condition["then"] as? [String: Any],
                   !validate(value, rule: then, root: root) { return false }
            }
        }
        if let kind = rule["type"] as? String {
            switch kind {
            case "object": guard value is [String: Any] else { return false }
            case "array": guard value is [Any] else { return false }
            case "string": guard value is String else { return false }
            case "null": guard value is NSNull else { return false }
            case "boolean":
                guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return false }
            case "number", "integer":
                guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
                      number.doubleValue.isFinite else { return false }
                if kind == "integer" && number.doubleValue.rounded() != number.doubleValue { return false }
            default: return false
            }
        }
        if let constant = rule["const"], !equal(value, constant) { return false }
        if let choices = rule["enum"] as? [Any], !choices.contains(where: { equal(value, $0) }) { return false }
        if let object = value as? [String: Any] {
            let required = rule["required"] as? [String] ?? []
            guard required.allSatisfy({ object[$0] != nil }) else { return false }
            if let max = rule["maxProperties"] as? Int, object.count > max { return false }
            let properties = rule["properties"] as? [String: [String: Any]] ?? [:]
            let patterns = rule["patternProperties"] as? [String: [String: Any]] ?? [:]
            for (key, item) in object {
                if let child = properties[key] {
                    if !validate(item, rule: child, root: root) { return false }
                } else if let child = patterns.first(where: { matches(key, $0.key) })?.value {
                    if !validate(item, rule: child, root: root) { return false }
                } else if rule["additionalProperties"] as? Bool == false { return false }
            }
        }
        if let array = value as? [Any] {
            if let max = rule["maxItems"] as? Int, array.count > max { return false }
            if let min = rule["minItems"] as? Int, array.count < min { return false }
            if let child = rule["items"] as? [String: Any],
               !array.allSatisfy({ validate($0, rule: child, root: root) }) { return false }
        }
        if let string = value as? String {
            let length = string.unicodeScalars.count
            if let max = rule["maxLength"] as? Int, length > max { return false }
            if let min = rule["minLength"] as? Int, length < min { return false }
            if let pattern = rule["pattern"] as? String, !matches(string, pattern) { return false }
        }
        if let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() {
            if let min = rule["minimum"] as? NSNumber, number.doubleValue < min.doubleValue { return false }
            if let max = rule["maximum"] as? NSNumber, number.doubleValue > max.doubleValue { return false }
            if let min = rule["exclusiveMinimum"] as? NSNumber, number.doubleValue <= min.doubleValue { return false }
        }
        return true
    }

    private static func equal(_ left: Any, _ right: Any) -> Bool {
        if let a = left as? NSNumber, let b = right as? NSNumber {
            return CFGetTypeID(a) == CFGetTypeID(b) && a == b
        }
        if let a = left as? String, let b = right as? String { return a == b }
        if left is NSNull && right is NSNull { return true }
        return false
    }

    private static func matches(_ text: String, _ pattern: String) -> Bool {
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return false }
        return regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil
    }
}

public enum AegisRuntimeDecodeError: Error, Sendable {
    case boundedJSON
    case invalidManifest
    case invalidEnvelope
    case invalidState
    case invalidActionOutcome
    case invalidEnvironment
}
