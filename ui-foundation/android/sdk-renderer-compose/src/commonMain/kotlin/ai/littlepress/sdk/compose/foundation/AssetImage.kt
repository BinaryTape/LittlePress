package ai.littlepress.sdk.compose.foundation

import ai.littlepress.sdk.compose.LocalLittlePressColors
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp

/**
 * The single platform seam of the LittlePress renderer.
 *
 * Surface Spec image references (`asset://...` today, remote URLs later) have to be turned
 * into an [ImageBitmap] by platform code. Android decodes through AssetManager +
 * BitmapFactory; iOS returns null for now, which makes every surface fall back to the
 * labelled placeholder box below instead of failing to compile. Replacing the iOS stub with
 * a real Skia decode is a drop-in change that needs no edits to any component.
 */
@Composable
internal expect fun rememberSurfaceImageBitmap(url: String?): ImageBitmap?

/**
 * Shared image primitive: renders the decoded bitmap when the platform could produce one,
 * otherwise a muted placeholder box carrying the alt text.
 */
@Composable
internal fun AssetImage(
    url: String?,
    contentDescription: String?,
    modifier: Modifier = Modifier,
    contentScale: ContentScale = ContentScale.Crop,
    placeholderShape: Shape = RectangleShape,
    placeholderDescribesImage: Boolean = false,
) {
    val bitmap = rememberSurfaceImageBitmap(url)
    val colors = LocalLittlePressColors.current
    if (bitmap != null) {
        Image(
            bitmap = bitmap,
            contentDescription = contentDescription,
            contentScale = contentScale,
            modifier = modifier,
        )
    } else {
        Box(
            modifier = modifier
                .background(colors.mutedSurface)
                .border(1.dp, colors.border, placeholderShape)
                .semantics {
                    if (placeholderDescribesImage && !contentDescription.isNullOrBlank()) {
                        this.contentDescription = contentDescription
                    }
                },
            contentAlignment = Alignment.Center,
        ) {
            LpText(contentDescription ?: "Image", color = colors.secondaryText, sizeSp = 13)
        }
    }
}
