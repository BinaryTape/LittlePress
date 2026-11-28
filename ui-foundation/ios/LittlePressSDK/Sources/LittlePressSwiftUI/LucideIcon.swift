#if canImport(SwiftUI)
import Foundation
import SwiftUI

/// One drawable element of an icon, already in the 24×24 Lucide viewBox.
struct LucideIconElement {
    let filled: Bool
    let path: Path
}

/// Registry over the generated Lucide geometry. Names resolve through upstream's
/// published aliases, so `home` draws `house` exactly as the Web renderer does.
public enum LucideIcons {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var cache: [String: [LucideIconElement]] = [:]

    public static var lucideVersion: String { LucideIconGeometry.lucideVersion }

    public static func canonicalName(_ name: String) -> String? {
        let canonical = LucideIconGeometry.aliases[name] ?? name
        return LucideIconGeometry.encoded[canonical] == nil ? nil : canonical
    }

    public static func isRegistered(_ name: String) -> Bool { canonicalName(name) != nil }

    static func elements(for name: String) -> [LucideIconElement]? {
        guard let canonical = canonicalName(name), let encoded = LucideIconGeometry.encoded[canonical] else { return nil }
        lock.lock()
        if let cached = cache[canonical] { lock.unlock(); return cached }
        lock.unlock()
        let parsed = parse(encoded)
        lock.lock(); cache[canonical] = parsed; lock.unlock()
        return parsed
    }

    /// Replays the compact "s M x y L x y C … Z|f …" encoding. The generator only
    /// ever emits these four commands, so anything else is a build defect.
    static func parse(_ encoded: String) -> [LucideIconElement] {
        encoded.split(separator: "|").compactMap { element -> LucideIconElement? in
            var tokens = element.split(separator: " ")[...]
            guard let kind = tokens.popFirst() else { return nil }
            var path = Path()
            func number() -> CGFloat {
                guard let token = tokens.popFirst(), let value = Double(token) else { return .nan }
                return CGFloat(value)
            }
            while let command = tokens.popFirst() {
                switch command {
                case "M": path.move(to: CGPoint(x: number(), y: number()))
                case "L": path.addLine(to: CGPoint(x: number(), y: number()))
                case "C":
                    let c1 = CGPoint(x: number(), y: number())
                    let c2 = CGPoint(x: number(), y: number())
                    path.addCurve(to: CGPoint(x: number(), y: number()), control1: c1, control2: c2)
                case "Z": path.closeSubpath()
                default: return nil
                }
            }
            return LucideIconElement(filled: kind == "f", path: path)
        }
    }
}

/// Draws a Lucide icon from bundled geometry with the upstream stroke contract:
/// stroke width 2 in the 24-unit box, round caps and joins, `currentColor` via
/// the surrounding `foregroundStyle`. Filled elements (a handful of dots) fill.
public struct LucideIcon: View {
    private let elements: [LucideIconElement]
    private let size: CGFloat

    public init?(_ name: String, size: CGFloat) {
        guard let elements = LucideIcons.elements(for: name) else { return nil }
        self.elements = elements
        self.size = size
    }

    public var body: some View {
        let scale = size / 24
        let transform = CGAffineTransform(scaleX: scale, y: scale)
        let stroke = StrokeStyle(lineWidth: 2 * scale, lineCap: .round, lineJoin: .round)
        ZStack {
            ForEach(Array(elements.enumerated()), id: \.offset) { _, element in
                if element.filled {
                    element.path.applying(transform).fill(.foreground)
                } else {
                    element.path.applying(transform).stroke(.foreground, style: stroke)
                }
            }
        }
        .frame(width: size, height: size)
    }
}
#endif
