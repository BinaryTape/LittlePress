package ai.littlepress.sdk.compose.foundation

import ai.littlepress.sdk.compose.preview.LittlePressLargeFontPreview
import ai.littlepress.sdk.compose.preview.LittlePressLightDarkPreview
import ai.littlepress.sdk.compose.preview.LittlePressPhonePreview
import ai.littlepress.sdk.compose.preview.LittlePressPreviewTheme
import ai.littlepress.sdk.compose.preview.PreviewFrame
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

@LittlePressPhonePreview
@Composable
fun LpTextPreview() {
    LittlePressPreviewTheme {
        PreviewFrame {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                LpSectionLabel("Foundation text")
                LpText("LittlePress native editorial surface", sizeSp = 28, weight = FontWeight.Bold)
                LpText("中文长内容需要足够行高、稳定换行，以及不会被固定高度卡住的段落容器。", sizeSp = 17)
                LpText(
                    "Secondary metadata · 72 min · Updated now",
                    color = ai.littlepress.sdk.compose.LocalLittlePressColors.current.secondaryText,
                    sizeSp = 13,
                )
            }
        }
    }
}

@LittlePressLightDarkPreview
@Composable
fun LpButtonPreview() {
    LittlePressPreviewTheme {
        PreviewFrame {
            Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                LpSectionLabel("Buttons")
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    LpButton("查看合作", onClick = {}, icon = LpButtonIcon.Handshake)
                    LpButton("评论", onClick = {}, kind = LpButtonKind.Secondary, icon = LpButtonIcon.MessageCircle)
                }
                LpButton("分享总结", onClick = {}, kind = LpButtonKind.Quiet, icon = LpButtonIcon.Share)
            }
        }
    }
}

@LittlePressPhonePreview
@Composable
fun LpButtonDarkPreview() {
    LittlePressPreviewTheme(dark = true) {
        PreviewFrame {
            Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                LpSectionLabel("Buttons dark")
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    LpButton("查看合作", onClick = {}, icon = LpButtonIcon.Handshake)
                    LpButton("评论", onClick = {}, kind = LpButtonKind.Secondary, icon = LpButtonIcon.MessageCircle)
                }
                LpButton("分享总结", onClick = {}, kind = LpButtonKind.Quiet, icon = LpButtonIcon.Share)
            }
        }
    }
}

@LittlePressLargeFontPreview
@Composable
fun LpButtonLargeFontPreview() {
    LittlePressPreviewTheme {
        PreviewFrame {
            Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                LpSectionLabel("Large font")
                LpButton("写下你的看法", onClick = {}, icon = LpButtonIcon.MessageCircle)
            }
        }
    }
}

@LittlePressPhonePreview
@Composable
fun LpCardPreview() {
    LittlePressPreviewTheme {
        PreviewFrame {
            LpCard(
                contentPadding = PaddingValues(20.dp),
            ) {
                LpSectionLabel("Card")
                LpText("A calm container for editorial modules", sizeSp = 22, weight = FontWeight.Bold)
                LpText("Cards should wrap long text and keep the reading order exactly as shown.", sizeSp = 16)
                LpDivider()
                LpMetadataRow("Preview metadata row")
            }
        }
    }
}

@LittlePressPhonePreview
@Composable
fun LpImageFallbackPreview() {
    LittlePressPreviewTheme {
        PreviewFrame {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                LpSectionLabel("Image fallback")
                LpImage(
                    url = "asset://surfaces/missing-preview-image.png",
                    contentDescription = "Episode cover fallback",
                    modifier = Modifier.fillMaxWidth(),
                    height = 260.dp,
                )
                LpText("Missing media must still produce a stable, labelled surface.", sizeSp = 15)
            }
        }
    }
}

@LittlePressPhonePreview
@Composable
fun LpPrimitiveSetPreview() {
    LittlePressPreviewTheme {
        PreviewFrame {
            Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                LpSectionLabel("Primitive set")
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.fillMaxWidth()) {
                    LpNumberBadge("01")
                    LpNumberBadge("中")
                    LpNumberBadge("A")
                }
                LpDivider(modifier = Modifier.padding(vertical = 4.dp))
                LpMetadataRow("Native preview · 412dp width · no emulator")
            }
        }
    }
}
