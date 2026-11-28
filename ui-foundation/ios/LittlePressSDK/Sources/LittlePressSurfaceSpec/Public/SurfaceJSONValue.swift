import Foundation

/// Any JSON value, kept as decoded. The generated Aegis runtime types use it for free-form fields.
public enum SurfaceJSONValue: Decodable, Sendable, Equatable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case object([String: SurfaceJSONValue])
    case array([SurfaceJSONValue])
    case null

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(Double.self) {
            self = .number(value)
        } else if let value = try? container.decode(String.self) {
            self = .string(value)
        } else if let value = try? container.decode([String: SurfaceJSONValue].self) {
            self = .object(value)
        } else if let value = try? container.decode([SurfaceJSONValue].self) {
            self = .array(value)
        } else {
            throw DecodingError.typeMismatch(
                SurfaceJSONValue.self,
                DecodingError.Context(
                    codingPath: decoder.codingPath,
                    debugDescription: "Unsupported Surface JSON value."
                )
            )
        }
    }
}

/// `JSONSerialization.jsonObject(with:)` with every number read as the double JavaScript reads.
///
/// For a decimal with many digits, such as `0.000024999999999999998` from `JSON.stringify`,
/// JSONSerialization returns an `NSDecimalNumber` whose `doubleValue` is not the nearest double:
/// it reads that one as `2.5e-05`, the same double as `0.000025`, so two points of a chart drew on
/// top of each other. Each such number is read again from its decimal text. Integers, booleans and
/// numbers JSONSerialization already returns as plain `NSNumber` are left as they are.
func decodeSurfaceJSON(_ data: Data) throws -> Any {
    surfaceJSONNumbers(try JSONSerialization.jsonObject(with: data))
}

func surfaceJSONNumbers(_ value: Any) -> Any {
    switch value {
    case let decimal as NSDecimalNumber:
        guard let exact = Double(decimal.stringValue) else { return decimal }
        return NSNumber(value: exact)
    case let object as [String: Any]:
        return object.mapValues(surfaceJSONNumbers)
    case let array as [Any]:
        return array.map(surfaceJSONNumbers)
    default:
        return value
    }
}
