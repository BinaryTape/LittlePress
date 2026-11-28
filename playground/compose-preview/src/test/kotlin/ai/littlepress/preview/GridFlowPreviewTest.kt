package ai.littlepress.preview

import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import ai.littlepress.sdk.compose.a2ui.StaticComponentRenderer
import ai.littlepress.sdk.compose.a2ui.StaticRenderContext
import ai.littlepress.sdk.compose.a2ui.StaticRendererExtension
import ai.littlepress.sdk.compose.a2ui.WidgetImageLoader
import ai.littlepress.sdk.compose.a2ui.WidgetThemeMode
import ai.littlepress.sdk.runtime.StaticNode
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.ImageComposeScene
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.SubcomposeLayout
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.constrainHeight
import androidx.compose.ui.unit.dp
import java.awt.EventQueue
import java.io.ByteArrayInputStream
import java.util.concurrent.atomic.AtomicInteger
import javax.imageio.ImageIO
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import org.jetbrains.skia.EncodedImageFormat

@OptIn(ExperimentalComposeUiApi::class)
class GridFlowPreviewTest {
    private fun surface(components: String) = """
        {
          "surface_id": "layout-test",
          "catalog": {"id": "base"},
          "protocol": {
            "version": "v1.0", "schema": "agent_to_renderer",
            "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48",
            "media_type": "application/a2ui+json"
          },
          "messages": [{
            "version": "v1.0",
            "createSurface": {
              "surfaceId": "layout-test", "catalogId": "base", "components": [$components]
            }
          }]
        }
    """.trimIndent()

    @Test
    fun eachGridAndFlowItemMountsOnce() {
        val layouts = listOf(
            "LPGrid_Default" to "",
            "LPGrid_Default" to ""","itemSpans": [{"columns": 2}, {}]""",
            "LPFlow_Default" to ""","itemLayouts": [{"aspectRatio": "wide"}, {}]""",
        )
        for ((component, itemLayout) in layouts) {
            val requests = AtomicInteger()
            val mounts = AtomicInteger()
            val loader = WidgetImageLoader { _, _, _ ->
                requests.incrementAndGet()
                ImageBitmap(2, 2)
            }
            val extension = object : StaticRendererExtension {
                override val components = mapOf("test.host-block" to object : StaticComponentRenderer {
                    @Composable
                    override fun Render(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
                        DisposableEffect(Unit) {
                            mounts.incrementAndGet()
                            onDispose {}
                        }
                        // A Host block may use a layout that cannot answer intrinsic measurement queries.
                        SubcomposeLayout(modifier) { constraints ->
                            layout(constraints.minWidth, constraints.constrainHeight(24.dp.roundToPx())) {}
                        }
                    }
                })
            }
            val bundle = surface(
                """
                {"id":"root","component":"$component","columns":2$itemLayout,"children":["picture-card","host-card"]},
                {"id":"picture-card","component":"LPCard_Default","children":["picture"]},
                {"id":"host-card","component":"LPCard_Default","children":["host"]},
                {"id":"picture","component":"LPImage_Default","source":"https://images.example.test/picture.png","alt":"Picture"},
                {"id":"host","component":"test.host-block"}
                """.trimIndent()
            )
            render(bundle, loader, listOf(extension))
            assertEquals(1, requests.get(), "$component image load count")
            assertEquals(1, mounts.get(), "$component Host mount count")
        }
    }

    @Test
    fun aFlowCardFillsItsAspectRatioHeight() {
        val pixels = render(surface(
            """
            {"id":"root","component":"LPFlow_Default","columns":1,"itemLayouts":[{"aspectRatio":"portrait"}],"children":["card"]},
            {"id":"card","component":"LPCard_Default","tone":"info","children":["label"]},
            {"id":"label","component":"LPText_Default","text":"A short card"}
            """.trimIndent()
        ))
        val backdrop = pixels.getRGB(2, 596)
        val top = pixels.getRGB(200, 55)
        assertNotEquals(backdrop, top, "Expected a visibly tinted card")
        assertEquals(top, pixels.getRGB(200, 250), "The card tint should fill the height reserved for its portrait ratio")
    }

    private fun render(
        bundle: String,
        loader: WidgetImageLoader? = null,
        extensions: List<StaticRendererExtension> = emptyList(),
    ): java.awt.image.BufferedImage {
        lateinit var pixels: java.awt.image.BufferedImage
        EventQueue.invokeAndWait {
            val scene = ImageComposeScene(440, 600, Density(1f)) {
                LittlePressWidgetSurface(
                    bundle, extensions = extensions, themeMode = WidgetThemeMode.Light, imageLoader = loader,
                )
            }
            try {
                repeat(12) { scene.render((it + 1) * 40_000_000L).close() }
                scene.render(600_000_000L).use { image ->
                    checkNotNull(image.encodeToData(EncodedImageFormat.PNG)).use { png ->
                        pixels = ImageIO.read(ByteArrayInputStream(png.bytes))
                    }
                }
            } finally {
                scene.close()
            }
        }
        return pixels
    }
}
