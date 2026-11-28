import Foundation

/// Non-linear text scaling shared by every platform (docs/architecture/host-appearance.md §5.2),
/// the same table as the Web renderer's `src/appearance/textScale.ts` and Compose's `TextScale.kt`.
/// Body text grows the most; large titles and figures grow less.
///
/// This is the Host's text scale only. Dynamic Type is applied on top by the system, per text
/// style, as `@ScaledMetric` does for every size the renderer draws.
public enum TextScaleCurve {
    private static let baseSizes: [Double] = [8, 10, 12, 14, 18, 20, 24, 30, 100]
    private static let curves: [(scale: Double, table: [Double])] = [
        (1.0, [8, 10, 12, 14, 18, 20, 24, 30, 100]),
        (1.15, [9.2, 11.5, 13.8, 16.4, 19.8, 21.8, 25.2, 30, 100]),
        (1.3, [10.4, 13, 15.6, 18.8, 21.6, 23.6, 26.4, 30, 100]),
        (1.5, [12, 15, 18, 22, 24, 26, 28, 30, 100]),
        (1.8, [14.4, 18, 21.6, 24.4, 27.6, 30.8, 32.8, 34.8, 100]),
        (2.0, [16, 20, 24, 26, 30, 34, 36, 38, 100]),
    ]

    private static func along(_ table: [Double], _ size: Double) -> Double {
        if size <= baseSizes[0] { return size * (table[0] / baseSizes[0]) }
        for i in 1..<baseSizes.count where size <= baseSizes[i] {
            let lower = baseSizes[i - 1]
            let t = (size - lower) / (baseSizes[i] - lower)
            return table[i - 1] + (table[i] - table[i - 1]) * t
        }
        return size
    }

    private static func round(_ value: Double) -> Double { (value * 100 + 0.5).rounded(.down) / 100 }

    /// The size `size` becomes at text scale `scale`.
    public static func scale(_ size: Double, _ scale: Double) -> Double {
        if scale <= 1 { return round(size * scale) }
        if scale >= 2 { return round(along(curves[curves.count - 1].table, size) * (scale / 2)) }
        for i in 1..<curves.count where scale <= curves[i].scale {
            let (lowerScale, lowerTable) = curves[i - 1]
            let t = (scale - lowerScale) / (curves[i].scale - lowerScale)
            let low = along(lowerTable, size)
            return round(low + (along(curves[i].table, size) - low) * t)
        }
        return round(size)
    }
}
