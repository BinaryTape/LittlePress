package ai.littlepress.sdk.compose.foundation

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.ImageBitmap

/**
 * iOS stub: returns null so every image renders as the labelled placeholder box.
 *
 * ADR 0004 keeps the Compose renderer CMP-compatible via a compile gate; real iOS image
 * decoding (bundle/NSData -> Skia [ImageBitmap]) lands with the iOS renderer pass, not here.
 */
@Composable
internal actual fun rememberSurfaceImageBitmap(url: String?): ImageBitmap? {
    @Suppress("UNUSED_EXPRESSION")
    url
    return null
}
