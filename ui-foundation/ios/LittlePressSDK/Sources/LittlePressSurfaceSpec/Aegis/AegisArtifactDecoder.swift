import Foundation

public struct AegisIssue: Sendable, Equatable {
    public let path: String
    public let rule: String

    public init(path: String, rule: String) {
        self.path = path
        self.rule = rule
    }
}

public struct AegisArtifactError: Error, Sendable, Equatable {
    public let issues: [AegisIssue]

    public init(issues: [AegisIssue]) {
        self.issues = issues
    }
}

public enum AegisArtifactDecoder {
    public enum AdmissionDescription: Sendable {
        case artifact(AegisArtifact)
        case unsupportedSchema
        case unsupportedBridge
    }

    private static let schema: [String: Any] = {
        let data = Data(aegisContractSchemaJson.utf8)
        return (try! JSONSerialization.jsonObject(with: data)) as! [String: Any]
    }()

    public static var fallbackTextMaxLength: Int {
        let defs = schema["$defs"] as! [String: Any]
        let fallback = defs["AegisFallback"] as! [String: Any]
        let properties = fallback["properties"] as! [String: Any]
        let text = properties["text"] as! [String: Any]
        return text["maxLength"] as! Int
    }

    public static func decode(_ input: Data) throws -> AegisArtifact {
        switch try decodeForAdmission(input) {
        case .artifact(let artifact): return artifact
        case .unsupportedSchema: throw AegisArtifactError(issues: [AegisIssue(path: "/schema_version", rule: "const")])
        case .unsupportedBridge: throw AegisArtifactError(issues: [AegisIssue(path: "/bridge_version", rule: "const")])
        }
    }

    public static func decodeForAdmission(_ input: Data) throws -> AdmissionDescription {
        guard input.count <= AegisContractLimits.jsonBytes else {
            throw AegisArtifactError(issues: [AegisIssue(path: "", rule: "bounded_json")])
        }
        // A Data value can share mutable storage with its owner. Admission owns its input.
        let bytes = Data(input.map { $0 })
        guard bytes.count <= AegisContractLimits.jsonBytes,
              !bytes.starts(with: [0xEF, 0xBB, 0xBF]),
              let json = String(data: bytes, encoding: .utf8),
              boundedSyntax(json.utf8) else {
            throw AegisArtifactError(issues: [AegisIssue(path: "", rule: "bounded_json")])
        }
        let value: Any
        do {
            value = try JSONSerialization.jsonObject(with: bytes, options: [.fragmentsAllowed])
        } catch {
            throw AegisArtifactError(issues: [AegisIssue(path: "", rule: "json_syntax")])
        }
        if let object = value as? [String: Any] {
            let properties = schema["properties"] as! [String: Any]
            let versionRule = properties["schema_version"] as! [String: Any]
            let bridgeRule = properties["bridge_version"] as! [String: Any]
            if let version = object["schema_version"] as? String,
               version != (versionRule["const"] as? String) { return .unsupportedSchema }
            if let bridge = object["bridge_version"] as? NSNumber,
               CFGetTypeID(bridge) != CFBooleanGetTypeID(), bridge.doubleValue.isFinite,
               bridge.doubleValue.rounded() == bridge.doubleValue,
               !equalJSON(bridge, bridgeRule["const"]!) { return .unsupportedBridge }
        }
        var issues: [AegisIssue] = []
        validate(value, against: schema, path: "", issues: &issues)
        guard issues.isEmpty else { throw AegisArtifactError(issues: issues) }
        // Project the parsed value, not the original token spelling. C1 validates
        // JavaScript/Python parsed numbers, including rounded integral doubles.
        do {
            let normalized = try JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed])
            return .artifact(try JSONDecoder().decode(AegisArtifact.self, from: normalized))
        }
        catch { throw AegisArtifactError(issues: [AegisIssue(path: "", rule: "typed_projection")]) }
    }

    static func boundedSyntax(_ bytes: String.UTF8View) -> Bool {
        let input = Array(bytes)
        var depth = 0
        var index = 0
        var quoted = false
        while index < input.count {
            let byte = input[index]
            if quoted {
                if byte == 34 { quoted = false }
                else if byte == 92 {
                    index += 1
                    guard index < input.count else { return false }
                    if input[index] == 117 {
                        guard let first = hexQuad(input, at: index + 1) else { return false }
                        index += 4
                        if (0xD800...0xDBFF).contains(first) {
                            guard index + 6 < input.count, input[index + 1] == 92,
                                  input[index + 2] == 117,
                                  let second = hexQuad(input, at: index + 3),
                                  (0xDC00...0xDFFF).contains(second) else { return false }
                            index += 6
                        } else if (0xDC00...0xDFFF).contains(first) { return false }
                    }
                }
            } else if byte == 34 { quoted = true }
            else if byte == 0xEF && index + 2 < input.count && input[index + 1] == 0xBB && input[index + 2] == 0xBF {
                return false
            }
            else if byte == 123 || byte == 91 {
                depth += 1
                if depth > AegisContractLimits.containerDepth { return false }
            } else if byte == 125 || byte == 93 { depth -= 1; if depth < 0 { return false } }
            index += 1
        }
        return !quoted && depth == 0
    }

    private static func hexQuad(_ bytes: [UInt8], at start: Int) -> Int? {
        guard start + 3 < bytes.count else { return nil }
        var value = 0
        for byte in bytes[start..<(start + 4)] {
            let digit: Int
            switch byte {
            case 48...57: digit = Int(byte - 48)
            case 65...70: digit = Int(byte - 65 + 10)
            case 97...102: digit = Int(byte - 97 + 10)
            default: return nil
            }
            value = value * 16 + digit
        }
        return value
    }

    private static func validate(_ value: Any, against rule: [String: Any], path: String, issues: inout [AegisIssue]) {
        if let reference = rule["$ref"] as? String {
            let name = String(reference.split(separator: "/").last ?? "")
            guard let defs = schema["$defs"] as? [String: Any], let target = defs[name] as? [String: Any] else {
                issues.append(AegisIssue(path: path, rule: "schema_reference")); return
            }
            validate(value, against: target, path: path, issues: &issues)
            return
        }
        let kind = rule["type"] as? String
        let number = value as? NSNumber
        let isBoolean = number.map { CFGetTypeID($0) == CFBooleanGetTypeID() } ?? false
        switch kind {
        case "object":
            guard let object = value as? [String: Any] else { issues.append(AegisIssue(path: path, rule: "type")); return }
            let properties = rule["properties"] as? [String: Any] ?? [:]
            let patterns = rule["patternProperties"] as? [String: Any] ?? [:]
            if let limit = rule["maxProperties"] as? Int, object.count > limit { issues.append(AegisIssue(path: path, rule: "maxProperties")) }
            for field in rule["required"] as? [String] ?? [] where object[field] == nil {
                issues.append(AegisIssue(path: child(path, field), rule: "required"))
            }
            for key in object.keys.sorted() {
                let fieldRule: [String: Any]?
                if let known = properties[key] as? [String: Any] { fieldRule = known }
                else { fieldRule = patterns.first(where: { matches(key, pattern: $0.key) })?.value as? [String: Any] }
                guard let fieldRule else {
                    // Dynamic names and unknown authority fields are untrusted input.
                    issues.append(AegisIssue(path: path, rule: patterns.isEmpty ? "additionalProperties" : "port_name"))
                    continue
                }
                validate(object[key]!, against: fieldRule, path: child(path, key), issues: &issues)
            }
        case "array":
            guard let array = value as? [Any] else { issues.append(AegisIssue(path: path, rule: "type")); return }
            if let limit = rule["maxItems"] as? Int, array.count > limit { issues.append(AegisIssue(path: path, rule: "maxItems")) }
            if rule["uniqueItems"] as? Bool == true {
                let strings = array.compactMap { $0 as? String }
                if Set(strings).count != strings.count { issues.append(AegisIssue(path: path, rule: "uniqueItems")) }
            }
            if let itemRule = rule["items"] as? [String: Any] {
                for (index, item) in array.enumerated() { validate(item, against: itemRule, path: child(path, String(index)), issues: &issues) }
            }
        case "string":
            guard let string = value as? String else { issues.append(AegisIssue(path: path, rule: "type")); return }
            let length = string.unicodeScalars.count
            if let minimum = rule["minLength"] as? Int, length < minimum { issues.append(AegisIssue(path: path, rule: "minLength")) }
            if let maximum = rule["maxLength"] as? Int, length > maximum { issues.append(AegisIssue(path: path, rule: "maxLength")) }
            if let pattern = rule["pattern"] as? String, !matches(string, pattern: pattern) { issues.append(AegisIssue(path: path, rule: "pattern")) }
        case "boolean":
            if !isBoolean { issues.append(AegisIssue(path: path, rule: "type")); return }
        case "integer":
            guard let number, !isBoolean, number.doubleValue.isFinite, number.doubleValue.rounded() == number.doubleValue else {
                issues.append(AegisIssue(path: path, rule: "type")); return
            }
            if let minimum = rule["minimum"] as? NSNumber, number.doubleValue < minimum.doubleValue { issues.append(AegisIssue(path: path, rule: "minimum")) }
            if let maximum = rule["maximum"] as? NSNumber, number.doubleValue > maximum.doubleValue { issues.append(AegisIssue(path: path, rule: "maximum")) }
        default: issues.append(AegisIssue(path: path, rule: "schema_type")); return
        }
        if let constant = rule["const"], !equalJSON(value, constant) { issues.append(AegisIssue(path: path, rule: "const")) }
        if let choices = rule["enum"] as? [Any], !choices.contains(where: { equalJSON(value, $0) }) {
            issues.append(AegisIssue(path: path, rule: "enum"))
        }
    }

    private static func equalJSON(_ lhs: Any, _ rhs: Any) -> Bool {
        if let a = lhs as? NSNumber, let b = rhs as? NSNumber {
            return CFGetTypeID(a) == CFGetTypeID(b) && a == b
        }
        if let a = lhs as? String, let b = rhs as? String { return a == b }
        return false
    }

    private static func matches(_ text: String, pattern: String) -> Bool {
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return false }
        return regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil
    }

    private static func child(_ path: String, _ name: String) -> String {
        path + "/" + name.replacingOccurrences(of: "~", with: "~0").replacingOccurrences(of: "/", with: "~1")
    }
}
