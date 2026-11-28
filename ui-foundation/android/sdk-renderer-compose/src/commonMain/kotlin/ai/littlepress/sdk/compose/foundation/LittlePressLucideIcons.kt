package ai.littlepress.sdk.compose.foundation

import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathNode
import androidx.compose.ui.unit.dp

/** One drawable element of an icon, already in the 24x24 Lucide viewBox. */
internal data class LucideIconElement(val filled: Boolean, val path: List<PathNode>)

/**
 * Registry over Foundation's generated Lucide geometry, the same table the Web and
 * SwiftUI renderers draw. Names resolve through upstream's published aliases, so
 * `home` draws `house` exactly as on the other platforms.
 */
internal object LittlePressLucideIcons {
    val lucideVersion: String get() = LucideIconGeometry.lucideVersion

    /** Canonical name to encoding, indexed once from the generated chunks. */
    internal val encoded: Map<String, String> by lazy {
        buildMap {
            LucideIconGeometry.chunks.forEach { chunk ->
                chunk.split('\n').forEach { line ->
                    val tab = line.indexOf('\t')
                    if (tab > 0) put(line.substring(0, tab), line.substring(tab + 1))
                }
            }
        }
    }

    fun canonicalName(name: String): String? {
        val canonical = LucideIconGeometry.aliases[name] ?: name
        return canonical.takeIf { it in encoded }
    }

    fun isRegistered(name: String): Boolean = canonicalName(name) != null

    fun elements(name: String): List<LucideIconElement>? =
        canonicalName(name)?.let { encoded[it] }?.let(::parse)

    /**
     * Builds a vector with the upstream stroke contract: stroke width 2 in the 24-unit
     * box, round caps and joins. `Icon(tint = ...)` recolours both strokes and the
     * handful of filled dots, like `currentColor` on Web.
     */
    fun vector(name: String): ImageVector? {
        val canonical = canonicalName(name) ?: return null
        val builder = ImageVector.Builder(
            name = "lucide.$canonical",
            defaultWidth = 24.dp,
            defaultHeight = 24.dp,
            viewportWidth = 24f,
            viewportHeight = 24f,
        )
        parse(encoded.getValue(canonical)).forEach { element ->
            if (element.filled) {
                builder.addPath(pathData = element.path, fill = SolidColor(Color.Black))
            } else {
                builder.addPath(
                    pathData = element.path,
                    stroke = SolidColor(Color.Black),
                    strokeLineWidth = 2f,
                    strokeLineCap = StrokeCap.Round,
                    strokeLineJoin = StrokeJoin.Round,
                )
            }
        }
        return builder.build()
    }

    /**
     * Replays the compact "s M x y L x y C ... Z|f ..." encoding. The generator only
     * ever emits these four commands, so anything else is a build defect and drops
     * that element rather than drawing a wrong shape.
     */
    fun parse(encoded: String): List<LucideIconElement> = encoded.split('|').mapNotNull { element ->
        val tokens = element.split(' ').filter { it.isNotEmpty() }
        if (tokens.isEmpty()) return@mapNotNull null
        var index = 1
        fun number(): Float = tokens.getOrNull(index++)?.toFloatOrNull() ?: Float.NaN
        val path = mutableListOf<PathNode>()
        while (index < tokens.size) {
            when (tokens[index++]) {
                "M" -> path += PathNode.MoveTo(number(), number())
                "L" -> path += PathNode.LineTo(number(), number())
                "C" -> path += PathNode.CurveTo(number(), number(), number(), number(), number(), number())
                "Z" -> path += PathNode.Close
                else -> return@mapNotNull null
            }
        }
        LucideIconElement(filled = tokens[0] == "f", path = path)
    }

    // Built-in button icon shortcuts drawn from the same bundled geometry.
    val ArrowRight: ImageVector by lazy { requireNotNull(vector("arrow-right")) }
    val Handshake: ImageVector by lazy { requireNotNull(vector("handshake")) }
    val MessageCircle: ImageVector by lazy { requireNotNull(vector("message-circle")) }
    val Share2: ImageVector by lazy { requireNotNull(vector("share-2")) }
}
