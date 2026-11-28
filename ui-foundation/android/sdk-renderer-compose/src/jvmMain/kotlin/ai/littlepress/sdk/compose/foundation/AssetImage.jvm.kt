package ai.littlepress.sdk.compose.foundation

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.ImageBitmap

// The preview process has no request-controlled file or network asset resolver.
@Composable
internal actual fun rememberSurfaceImageBitmap(url: String?): ImageBitmap? = null
