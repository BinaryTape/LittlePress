package ai.littlepress.sdk.compose.a2ui

import androidx.compose.ui.graphics.ImageBitmap

/** Host-replaceable image loading. Sizes are physical pixels; cancellation follows the view. */
fun interface WidgetImageLoader {
    suspend fun load(url: String, widthPx: Int, heightPx: Int): ImageBitmap?
}
