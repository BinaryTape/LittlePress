package ai.littlepress.sdk.compose.atlas

import platform.Foundation.NSCharacterSet

internal actual fun isUnicodeLetter(codePoint: Int): Boolean =
    codePoint >= 0 && NSCharacterSet.letterCharacterSet.longCharacterIsMember(codePoint.toUInt())
