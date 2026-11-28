package ai.littlepress.sdk.compose.foundation

import android.graphics.BitmapFactory
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext

@Composable
internal actual fun rememberSurfaceImageBitmap(url: String?): ImageBitmap? {
    val context = LocalContext.current
    return remember(url) {
        if (url?.startsWith("asset://") == true) {
            val assetPath = url.removePrefix("asset://").removePrefix("/")
            runCatching {
                context.assets.open(assetPath).use { BitmapFactory.decodeStream(it) }
            }.getOrNull()?.asImageBitmap()
        } else {
            null
        }
    }
}
