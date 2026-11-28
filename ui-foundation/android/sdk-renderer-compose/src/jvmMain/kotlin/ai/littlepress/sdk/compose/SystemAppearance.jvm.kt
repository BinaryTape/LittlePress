package ai.littlepress.sdk.compose

import ai.littlepress.sdk.compose.appearance.SystemAppearance
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.Composable

/** Only the colour scheme is read here; the other settings follow the Host. */
@Composable
internal actual fun rememberSystemAppearance(): SystemAppearance = SystemAppearance(dark = isSystemInDarkTheme())
