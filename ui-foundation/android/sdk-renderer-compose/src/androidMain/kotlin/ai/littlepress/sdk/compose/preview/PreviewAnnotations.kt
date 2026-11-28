package ai.littlepress.sdk.compose.preview

import android.content.res.Configuration
import androidx.compose.ui.tooling.preview.Preview

@Preview(name = "phone", widthDp = 412, heightDp = 900, showBackground = true)
annotation class LittlePressPhonePreview

@Preview(name = "light", widthDp = 412, heightDp = 720, showBackground = true)
@Preview(
    name = "dark",
    widthDp = 412,
    heightDp = 720,
    showBackground = true,
    uiMode = Configuration.UI_MODE_NIGHT_YES,
)
annotation class LittlePressLightDarkPreview

@Preview(name = "large font", widthDp = 412, heightDp = 720, showBackground = true, fontScale = 1.35f)
annotation class LittlePressLargeFontPreview
