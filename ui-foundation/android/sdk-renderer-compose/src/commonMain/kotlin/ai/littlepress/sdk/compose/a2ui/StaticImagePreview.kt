package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.compose.foundation.LpText
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.foundation.Image
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties

/** The words of the image viewer, as Web's (`renderer-web/src/core/ImagePreview.tsx`). */
internal object ImagePreviewCopy {
    const val open = "Open preview"
    const val close = "Close preview"
    /** The name of a tappable image with neither alt text nor a caption. */
    const val action = "Open image"
}

/** What a tappable image is called: its alt text, else its caption, else [ImagePreviewCopy.action]. */
internal fun tappableImageName(alt: String?, caption: String?): String =
    alt?.trim()?.takeIf { it.isNotEmpty() } ?: caption?.trim()?.takeIf { it.isNotEmpty() } ?: ImagePreviewCopy.action

/** The words under the image in the viewer: its caption, or else its alt text. */
internal fun imagePreviewText(alt: String?, caption: String?): String =
    caption?.trim()?.takeIf { it.isNotEmpty() } ?: alt?.trim().orEmpty()

/**
 * The renderer's own viewer for an `lp.image` with `preview`: the image fitted to the screen over a
 * dark backdrop, its caption (or alt text) under it, and a close button, which takes focus. Back on
 * Android and a tap on the backdrop close it as the button does ([onDismiss]).
 */
@Composable
internal fun ImagePreviewDialog(
    url: String?,
    alt: String?,
    caption: String?,
    ratio: Float,
    context: StaticRenderContext,
    preloadedBitmap: ImageBitmap? = null,
    onDismiss: () -> Unit,
) {
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        val close = remember { FocusRequester() }
        LaunchedEffect(Unit) { runCatching { close.requestFocus() } }
        // A tap anywhere outside the close button closes it too; TalkBack reads the image and its words as one.
        Box(Modifier.fillMaxSize().background(Color(0xDB000000)).clickable(onClick = onDismiss, onClickLabel = ImagePreviewCopy.close)) {
            Column(Modifier.fillMaxSize().padding(start = 16.dp, end = 16.dp, top = 64.dp, bottom = 24.dp),
                horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically)) {
                // The photo at its own shape, as large as the screen allows; the words stay under it.
                val bitmap = preloadedBitmap ?: url?.let { context.images[it] }
                val shape = bitmap?.let { it.width.toFloat() / it.height.coerceAtLeast(1) } ?: ratio
                Box(Modifier.weight(1f, fill = false), contentAlignment = Alignment.Center) {
                    if (bitmap != null) {
                        Image(
                            bitmap = bitmap,
                            contentDescription = alt,
                            modifier = Modifier.fillMaxWidth().aspectRatio(shape, matchHeightConstraintsFirst = true),
                            contentScale = ContentScale.Fit,
                        )
                    } else {
                        WidgetMediaImage(url, alt, Modifier.fillMaxWidth().aspectRatio(shape, matchHeightConstraintsFirst = true), context, ContentScale.Fit) {
                            LpText(alt ?: "Image unavailable", color = Color.White, sizeSp = 15)
                        }
                    }
                }
                imagePreviewText(alt, caption).takeIf { it.isNotEmpty() }?.let {
                    LpText(it, color = Color(0xFFF2F2F3), sizeSp = 15, textAlign = TextAlign.Center)
                }
            }
            Box(Modifier.align(Alignment.TopEnd).padding(12.dp).size(StaticControlMetrics.minHeight).clip(RoundedCornerShape(50))
                .background(Color(0x29FFFFFF)).focusRequester(close)
                .clickable(role = Role.Button, onClick = onDismiss).semantics { contentDescription = ImagePreviewCopy.close },
                contentAlignment = Alignment.Center) {
                StaticIcon("x", "image-preview", context, size = "md", color = Color.White, decorative = true)
            }
        }
    }
}
