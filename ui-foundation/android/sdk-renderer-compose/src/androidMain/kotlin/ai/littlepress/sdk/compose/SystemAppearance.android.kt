package ai.littlepress.sdk.compose

import ai.littlepress.sdk.compose.appearance.SystemAppearance
import android.app.UiModeManager
import android.content.Context
import android.os.Build
import android.provider.Settings
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext

/**
 * Dark mode, contrast (Android 14 "Contrast": medium or high counts as high), bold text (Android 12
 * "Bold text") and "Remove animations". Text size is left at 1: `sp` already applies the system font
 * scale, with Android's own non-linear curve.
 */
@Composable
internal actual fun rememberSystemAppearance(): SystemAppearance {
    val context = LocalContext.current
    val configuration = LocalConfiguration.current
    val dark = isSystemInDarkTheme()
    val highContrast = Build.VERSION.SDK_INT >= 34 &&
        (context.getSystemService(Context.UI_MODE_SERVICE) as? UiModeManager)?.contrast?.let { it >= 0.5f } == true
    val bold = Build.VERSION.SDK_INT >= 31 && configuration.fontWeightAdjustment >= 300
    val noAnimations = Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
    return SystemAppearance(dark = dark, textScale = 1.0, highContrast = highContrast, boldText = bold, reducedMotion = noAnimations)
}
