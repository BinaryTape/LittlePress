package ai.littlepress.preview

import ai.littlepress.sdk.compose.a2ui.StaticA2uiSurface
import ai.littlepress.sdk.runtime.StaticSurfaceDecoder
import androidx.compose.ui.ImageComposeScene
import androidx.compose.ui.unit.Density
import java.awt.EventQueue
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

class AtlasCommerceDivergingPreviewTest {
    private val fixture: JsonObject by lazy {
        val file = File("../../ui-foundation/surface/contracts/fixtures/renderer/atlas-commerce-diverging.json")
        Json.parseToJsonElement(file.readText()).jsonObject
    }

    private fun measureSurfaceHeight(surface: ai.littlepress.sdk.runtime.StaticSurface, widthDp: Int, fontScale: Float): Int {
        var measured = 0
        EventQueue.invokeAndWait {
            val scene = ImageComposeScene(widthDp * 2, 4000, Density(2f, fontScale = fontScale)) {
                StaticA2uiSurface(surface, onContentHeight = { measured = it })
            }
            try {
                scene.render().close()
            } finally {
                scene.close()
            }
        }
        return measured
    }

    @Test
    fun divergingCardGrowsWithLargeFontAtNarrowWidth() {
        val fullSurface = StaticSurfaceDecoder.decode(fixture["surface"]!!.toString())
        val children = fullSurface.root.children
        assertEquals(1, children.size)

        for (child in children) {
            val single = ai.littlepress.sdk.runtime.StaticSurface(child, emptyList(), fullSurface.rendererHints)
            val normal = measureSurfaceHeight(single, widthDp = 320, fontScale = 1.0f)
            val large = measureSurfaceHeight(single, widthDp = 320, fontScale = 1.6f)
            assertTrue(large > normal, "${child.sourceId} must grow at 320dp under 1.6x fontScale (normal=$normal, large=$large)")
        }
    }
}
