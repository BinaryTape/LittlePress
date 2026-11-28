package ai.littlepress.sdk.compose.preview

import ai.littlepress.sdk.compose.LittlePressTheme
import ai.littlepress.sdk.compose.LocalLittlePressColors
import ai.littlepress.sdk.export.SurfaceTheme
import android.content.res.Configuration
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.JsonPrimitive

@Composable
internal fun LittlePressPreviewTheme(
    dark: Boolean? = null,
    content: @Composable () -> Unit,
) {
    val configuration = LocalConfiguration.current
    val resolvedDark = dark ?: (
        configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
        )
    LittlePressTheme(previewTheme(resolvedDark)) {
        content()
    }
}

@Composable
internal fun PreviewFrame(
    modifier: Modifier = Modifier,
    padding: PaddingValues = PaddingValues(18.dp),
    content: @Composable () -> Unit,
) {
    Column(
        modifier = modifier
            .fillMaxWidth()
            .background(LocalLittlePressColors.current.background)
            .padding(padding),
    ) {
        content()
    }
}

internal fun previewTheme(dark: Boolean = false): SurfaceTheme {
    val tokens = if (dark) {
        mapOf(
            "color.background" to "#141414",
            "color.surface" to "#1E1E1E",
            "color.mutedSurface" to "#292929",
            "color.text.primary" to "#F7F7F7",
            "color.text.secondary" to "#B8B8B8",
            "color.accent" to "#FFFFFF",
            "color.border" to "#3A3A3A",
            "color.action.background" to "#FFFFFF",
            "color.action.text" to "#141414",
        )
    } else {
        mapOf(
            "color.background" to "#FFFFFF",
            "color.surface" to "#FFFFFF",
            "color.mutedSurface" to "#F7F7F7",
            "color.text.primary" to "#222222",
            "color.text.secondary" to "#717171",
            "color.accent" to "#111111",
            "color.border" to "#E5E5E5",
            "color.action.background" to "#111111",
            "color.action.text" to "#FFFFFF",
        )
    }
    return SurfaceTheme(
        stylePack = if (dark) "preview_neutral_dark" else "preview_neutral_light",
        version = "0.4.0",
        mode = if (dark) "dark" else "light",
        tokens = tokens.mapValues { JsonPrimitive(it.value) },
    )
}
