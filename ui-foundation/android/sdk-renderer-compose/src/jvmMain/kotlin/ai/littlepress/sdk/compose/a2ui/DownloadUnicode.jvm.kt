package ai.littlepress.sdk.compose.a2ui

import java.text.Normalizer

internal actual fun nfc(text: String): String = Normalizer.normalize(text, Normalizer.Form.NFC)
