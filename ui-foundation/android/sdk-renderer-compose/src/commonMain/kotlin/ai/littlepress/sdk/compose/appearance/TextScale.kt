package ai.littlepress.sdk.compose.appearance

import kotlin.math.floor

/**
 * Non-linear text scaling shared by every platform (docs/architecture/host-appearance.md §5.2),
 * the same table as the Web renderer's `src/appearance/textScale.ts`. Body text grows the most;
 * large titles and figures grow less.
 */
object TextScaleCurve {
    private val baseSizes = doubleArrayOf(8.0, 10.0, 12.0, 14.0, 18.0, 20.0, 24.0, 30.0, 100.0)
    private val curves: List<Pair<Double, DoubleArray>> = listOf(
        1.0 to doubleArrayOf(8.0, 10.0, 12.0, 14.0, 18.0, 20.0, 24.0, 30.0, 100.0),
        1.15 to doubleArrayOf(9.2, 11.5, 13.8, 16.4, 19.8, 21.8, 25.2, 30.0, 100.0),
        1.3 to doubleArrayOf(10.4, 13.0, 15.6, 18.8, 21.6, 23.6, 26.4, 30.0, 100.0),
        1.5 to doubleArrayOf(12.0, 15.0, 18.0, 22.0, 24.0, 26.0, 28.0, 30.0, 100.0),
        1.8 to doubleArrayOf(14.4, 18.0, 21.6, 24.4, 27.6, 30.8, 32.8, 34.8, 100.0),
        2.0 to doubleArrayOf(16.0, 20.0, 24.0, 26.0, 30.0, 34.0, 36.0, 38.0, 100.0),
    )

    private fun along(table: DoubleArray, size: Double): Double {
        if (size <= baseSizes[0]) return size * (table[0] / baseSizes[0])
        for (i in 1 until baseSizes.size) {
            val upper = baseSizes[i]
            if (size <= upper) {
                val lower = baseSizes[i - 1]
                val t = (size - lower) / (upper - lower)
                return table[i - 1] + (table[i] - table[i - 1]) * t
            }
        }
        return size
    }

    private fun round(value: Double): Double = floor(value * 100 + 0.5) / 100

    /** The size `size` becomes at text scale `scale`. */
    fun scale(size: Double, scale: Double): Double {
        if (scale <= 1) return round(size * scale)
        if (scale >= 2) return round(along(curves.last().second, size) * (scale / 2))
        for (i in 1 until curves.size) {
            val (upperScale, upperTable) = curves[i]
            if (scale <= upperScale) {
                val (lowerScale, lowerTable) = curves[i - 1]
                val t = (scale - lowerScale) / (upperScale - lowerScale)
                val low = along(lowerTable, size)
                return round(low + (along(upperTable, size) - low) * t)
            }
        }
        return round(size)
    }
}
