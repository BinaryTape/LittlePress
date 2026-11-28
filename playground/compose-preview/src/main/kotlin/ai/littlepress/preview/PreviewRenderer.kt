@file:OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
package ai.littlepress.preview

import ai.littlepress.sdk.compose.a2ui.*
import androidx.compose.material3.LocalTextStyle
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.ImageComposeScene
import androidx.compose.ui.graphics.toComposeImageBitmap
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.platform.Font
import androidx.compose.ui.unit.Density
import org.jetbrains.skia.EncodedImageFormat
import org.jetbrains.skia.Surface
import java.awt.EventQueue
import java.io.File

/**
 * CJK glyphs come from Noto Sans CJK, the font a real Android device uses.
 *
 * This worker runs on the host JVM, so without it Chinese text would fall back to the
 * host OS font. The file keeps no Latin glyphs, so Latin still resolves the way it does
 * today. `playground/scripts/fetch-preview-fonts.sh` downloads it; the preview still
 * renders without it.
 */
internal object PreviewFonts {
    private const val DEFAULT_PATH = "build/preview-fonts/NotoSansCJKsc-CJK.otf"

    val cjk: FontFamily? by lazy {
        val file = File(System.getenv("LITTLEPRESS_PREVIEW_CJK_FONT") ?: DEFAULT_PATH)
        if (file.isFile) {
            FontFamily(Font(file))
        } else {
            System.err.println("No CJK preview font at ${file.absolutePath}; CJK text uses the host OS font. Run playground/scripts/fetch-preview-fonts.sh")
            null
        }
    }
}

/** Lets the read-only preview draw `LPDownload_Default`; a read-only button is never tapped, so nothing is saved. */
private val PreviewFileSaver = LittlePressFileSaver { _, _, _ -> LittlePressSaveResult.Cancelled }

/** [contentHeightPx] is the measured content height, before any cut to the canvas. */
data class PreviewPng(val bytes: ByteArray, val width: Int, val height: Int, val diagnostics: List<String>, val contentHeightPx: Int? = null)

/** Every scene and Skia resource is created, rendered and released on the AWT UI thread. */
class PreviewRenderer(private val extensions: List<StaticRendererExtension> = emptyList()) {
    fun render(request: PreviewRequest): PreviewPng {
        check(EventQueue.isDispatchThread()) { "Render must run on the UI thread" }
        val diagnostics = linkedSetOf<String>()
        fun diagnostic(value: String) { if (diagnostics.size < 20) diagnostics += value.take(240) }
        request.surface.diagnostics.forEach { diagnostic("${it.code}: ${it.componentId}: ${it.message}") }
        var contentHeight = request.heightPx
        val context = StaticRenderContext(
            extensions = extensions.flatMap { it.components.entries }.associate { it.key to it.value },
            icons = extensions.flatMap { it.icons.entries }.associate { it.key to it.value },
            // An image Skia cannot decode is left out, so the renderer draws its usual placeholder.
            images = request.images.mapNotNull { (url, bytes) ->
                runCatching { org.jetbrains.skia.Image.makeFromEncoded(bytes).toComposeImageBitmap() }.getOrNull()?.let { url to it }
            }.toMap(),
            report = { diagnostic("${it.code}: ${it.componentId}: ${it.message}") },
        ).also {
            // A download button draws only when the Host can save. The preview is read only and
            // never saves, but shows the button the way an app with a saver does.
            it.saveFile = PreviewFileSaver
        }
        val cjk = PreviewFonts.cjk
        fun scene(heightPx: Int) = ImageComposeScene(width = request.widthPx, height = heightPx, density = Density(request.density.toFloat())) {
            if (cjk == null) {
                StaticA2uiSurface(request.surface, context = context, onContentHeight = { contentHeight = it })
            } else {
                CompositionLocalProvider(LocalTextStyle provides LocalTextStyle.current.copy(fontFamily = cjk)) {
                    StaticA2uiSurface(request.surface, context = context, onContentHeight = { contentHeight = it })
                }
            }
        }
        // A full page is laid out once on a phone-height canvas to measure the content, then
        // rendered again on a canvas as tall as the content, so short content never pays for
        // a 4000 dp canvas.
        var scene = scene(if (request.fitContent) minOf(request.heightPx, FIT_CONTENT_FIRST_PASS_PX) else request.heightPx)
        try {
            var frame = scene.render()
            if (request.fitContent && contentHeight > frame.height && frame.height < request.heightPx) {
                frame.close()
                scene.close()
                scene = scene(contentHeight.coerceAtMost(request.heightPx))
                frame = scene.render()
            }
            frame.use { image ->
                val height = if (request.deviceProfile != null) request.heightPx else contentHeight.coerceIn(1, request.heightPx)
                if (contentHeight > request.heightPx) {
                    val warning = "truncated: content height $contentHeight exceeds viewport ${request.heightPx} pixels"
                    if (diagnostics.size >= 20) diagnostics.remove(diagnostics.last())
                    diagnostic(warning)
                }
                val measured = contentHeight
                if (height == image.height) {
                    image.encodeToData(EncodedImageFormat.PNG)?.use { data ->
                        return PreviewPng(data.bytes, image.width, image.height, diagnostics.toList(), measured)
                    } ?: error("PNG encoding failed")
                }
                Surface.makeRasterN32Premul(image.width, height).use { target ->
                    target.canvas.drawImage(image, 0f, 0f)
                    target.makeImageSnapshot().use { output ->
                        output.encodeToData(EncodedImageFormat.PNG)?.use { data ->
                            return PreviewPng(data.bytes, output.width, output.height, diagnostics.toList(), measured)
                        } ?: error("PNG encoding failed")
                    }
                }
            }
        } finally { scene.close() }
    }

    private companion object {
        /** About one phone screen (1000 dp at 2x) for the measuring pass of a full page. */
        const val FIT_CONTENT_FIRST_PASS_PX = 1000 * PreviewRequest.FIT_CONTENT_DENSITY
    }
}
