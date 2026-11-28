package ai.littlepress.sdk.compose.foundation

import ai.littlepress.sdk.compose.appearanceSp
import ai.littlepress.sdk.compose.appearanceWeight
import ai.littlepress.sdk.compose.TypeRole
import ai.littlepress.sdk.compose.roleTextStyle

import ai.littlepress.sdk.compose.LocalLittlePressColors
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
fun LpText(
    text: String,
    modifier: Modifier = Modifier,
    color: Color = LocalLittlePressColors.current.primaryText,
    sizeSp: Int = 16,
    weight: FontWeight = FontWeight.Normal,
    textAlign: TextAlign? = null,
) {
    Text(
        text = text,
        modifier = modifier,
        color = color,
        fontSize = appearanceSp(sizeSp),
        fontWeight = appearanceWeight(weight),
        lineHeight = (appearanceSp(sizeSp).value * 1.34f).sp,
        textAlign = textAlign,
    )
}

/**
 * Text in a theme role, where Web reads that role (`--heading`, `--body`, `--overline`, `--btn`, …).
 * Without an appearance it draws exactly as [LpText] with [sizeSp] and [weight].
 */
@Composable
internal fun LpRoleText(
    text: String,
    role: TypeRole,
    sizeSp: Int,
    modifier: Modifier = Modifier,
    color: Color = LocalLittlePressColors.current.primaryText,
    weight: FontWeight = FontWeight.Normal,
    textAlign: TextAlign? = null,
) {
    val style = roleTextStyle(role, sizeSp, weight)
    Text(text = text, modifier = modifier, color = color, fontSize = style.fontSize, fontWeight = style.fontWeight, lineHeight = style.lineHeight, textAlign = textAlign)
}

@Composable
fun LpSectionLabel(
    text: String,
    modifier: Modifier = Modifier,
) {
    LpText(
        text = text.uppercase(),
        modifier = modifier.padding(bottom = 8.dp),
        color = LocalLittlePressColors.current.accent,
        sizeSp = 12,
        weight = FontWeight.Bold,
    )
}

@Composable
fun LpCard(
    modifier: Modifier = Modifier,
    contentPadding: PaddingValues = PaddingValues(18.dp),
    content: @Composable () -> Unit,
) {
    val colors = LocalLittlePressColors.current
    Column(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(18.dp))
            .background(colors.surface)
            .border(1.dp, colors.border, RoundedCornerShape(18.dp))
            .padding(contentPadding),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        content()
    }
}

@Composable
fun LpButton(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    kind: LpButtonKind = LpButtonKind.Primary,
    icon: LpButtonIcon = LpButtonIcon.ArrowRight,
) {
    val colors = LocalLittlePressColors.current
    val background = when (kind) {
        LpButtonKind.Primary -> colors.actionBackground
        LpButtonKind.Secondary -> colors.mutedSurface
        LpButtonKind.Quiet -> Color.Transparent
    }
    val foreground = when (kind) {
        LpButtonKind.Primary -> colors.actionText
        LpButtonKind.Secondary,
        LpButtonKind.Quiet -> colors.accent
    }
    val border = when (kind) {
        LpButtonKind.Primary -> background
        LpButtonKind.Secondary -> colors.accent.copy(alpha = 0.42f)
        LpButtonKind.Quiet -> Color.Transparent
    }
    Row(
        modifier = modifier
            .defaultMinSize(minHeight = 48.dp)
            .clip(CircleShape)
            .background(background)
            .border(1.dp, border, CircleShape)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics(mergeDescendants = true) {
                contentDescription = label
                role = Role.Button
            }
            .padding(horizontal = 18.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = icon.imageVector,
            contentDescription = null,
            tint = foreground,
            modifier = Modifier.size(17.dp),
        )
        LpText(label, color = foreground, sizeSp = 14, weight = FontWeight.Bold)
    }
}

enum class LpButtonIcon {
    ArrowRight,
    Handshake,
    MessageCircle,
    Share,
}

private val LpButtonIcon.imageVector: ImageVector
    get() = when (this) {
        LpButtonIcon.ArrowRight -> LittlePressLucideIcons.ArrowRight
        LpButtonIcon.Handshake -> LittlePressLucideIcons.Handshake
        LpButtonIcon.MessageCircle -> LittlePressLucideIcons.MessageCircle
        LpButtonIcon.Share -> LittlePressLucideIcons.Share2
    }

enum class LpButtonKind {
    Primary,
    Secondary,
    Quiet,
}

@Composable
fun LpImage(
    url: String?,
    contentDescription: String?,
    modifier: Modifier = Modifier,
    height: Dp = 220.dp,
    contentScale: ContentScale = ContentScale.Crop,
) {
    val shape = RoundedCornerShape(18.dp)
    AssetImage(
        url = url,
        contentDescription = contentDescription,
        contentScale = contentScale,
        placeholderShape = shape,
        placeholderDescribesImage = true,
        modifier = modifier
            .fillMaxWidth()
            .height(height)
            .clip(shape),
    )
}

@Composable
fun LpDivider(modifier: Modifier = Modifier) {
    Spacer(
        modifier = modifier
            .fillMaxWidth()
            .height(1.dp)
            .background(LocalLittlePressColors.current.border),
    )
}

@Composable
fun LpNumberBadge(
    text: String,
    modifier: Modifier = Modifier,
    size: Dp = 38.dp,
) {
    val colors = LocalLittlePressColors.current
    Box(
        modifier = modifier
            .size(size)
            .clip(CircleShape)
            .background(colors.mutedSurface)
            .border(1.dp, colors.accent.copy(alpha = 0.42f), CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        LpText(text, color = colors.accent, sizeSp = 14, weight = FontWeight.Bold)
    }
}

@Composable
fun LpMetadataRow(
    text: String,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(
            modifier = Modifier
                .width(18.dp)
                .height(2.dp)
                .background(LocalLittlePressColors.current.accent),
        )
        LpText(text, color = LocalLittlePressColors.current.secondaryText, sizeSp = 13)
    }
}
