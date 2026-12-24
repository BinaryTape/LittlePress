package ai.littlepress.demo

import android.view.KeyEvent as AndroidKeyEvent
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.composables.icons.lucide.ArrowLeft
import com.composables.icons.lucide.AudioLines
import com.composables.icons.lucide.ChevronRight
import com.composables.icons.lucide.LayoutGrid
import com.composables.icons.lucide.Lucide
import com.composables.icons.lucide.Menu
import com.composables.icons.lucide.MessagesSquare
import com.composables.icons.lucide.Settings

/** The app's own words in the person's language: Chinese where the system is, English elsewhere. */
internal class DemoText(val chinese: Boolean) : (String, String) -> String {
    override fun invoke(english: String, chinese: String): String = if (this.chinese) chinese else english
}

@Composable
internal fun demoText(): DemoText {
    val chinese = LocalConfiguration.current.locales[0].language == "zh"
    return remember(chinese) { DemoText(chinese) }
}

/** The sections of the app, switched from the side menu, as in the iOS demo. */
internal enum class DemoSection(val english: String, val chinese: String, val englishDetail: String, val chineseDetail: String) {
    CHAT("Chat", "对话", "Ask, and see the answer drawn", "提问，回答画成界面"),
    AEGIS("Aegis", "Aegis", "Build small programs by talking", "边说边做小程序"),
    EXAMPLES("Examples", "案例", "Try them without a model", "不用连模型，点开就能玩"),
}

/** The side menu: the logo, the three sections, and the one settings entry they share at the bottom. */
@Composable
internal fun DemoMenu(current: DemoSection, onChoose: (DemoSection) -> Unit, onSettings: () -> Unit) {
    val t = demoText()
    ModalDrawerSheet(
        modifier = Modifier.width(304.dp),
        drawerShape = RectangleShape,
        drawerContainerColor = MaterialTheme.colorScheme.background,
        windowInsets = WindowInsets.safeDrawing.only(WindowInsetsSides.Vertical + WindowInsetsSides.Start),
    ) {
        BoxWithConstraints {
            // Landscape and large text make the menu taller than the screen: it scrolls as one, with
            // the settings at the bottom edge whenever there is room.
            Column(Modifier.verticalScroll(rememberScrollState()).heightIn(min = maxHeight), Arrangement.SpaceBetween) {
                Column(Modifier.padding(horizontal = 12.dp)) {
                    Image(
                        painterResource(R.drawable.littlepress_lockup),
                        contentDescription = "LittlePress",
                        colorFilter = ColorFilter.tint(MaterialTheme.colorScheme.onBackground),
                        modifier = Modifier.padding(start = 12.dp, top = 20.dp, bottom = 20.dp).height(24.dp),
                    )
                    DemoSection.entries.forEach { item ->
                        MenuRow(
                            icon = when (item) {
                                DemoSection.CHAT -> Lucide.MessagesSquare
                                DemoSection.AEGIS -> Lucide.AudioLines
                                DemoSection.EXAMPLES -> Lucide.LayoutGrid
                            },
                            title = t(item.english, item.chinese),
                            detail = t(item.englishDetail, item.chineseDetail),
                            modifier = Modifier
                                .clip(RoundedCornerShape(12.dp))
                                .background(if (item == current) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.background)
                                .selectable(selected = item == current, role = Role.Tab) { onChoose(item) }
                                .testTag("menu-${item.name.lowercase()}"),
                        )
                        Spacer(Modifier.height(4.dp))
                    }
                }
                Column {
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    MenuRow(
                        icon = Lucide.Settings,
                        title = t("Settings", "设置"),
                        modifier = Modifier
                            .padding(12.dp)
                            .clip(RoundedCornerShape(12.dp))
                            .clickable(role = Role.Button, onClick = onSettings)
                            .testTag("open-settings"),
                    )
                }
            }
        }
    }
}

@Composable
private fun MenuRow(icon: ImageVector, title: String, modifier: Modifier, detail: String? = null) {
    Row(
        modifier = modifier.fillMaxWidth().heightIn(min = 52.dp).padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Icon(icon, contentDescription = null, modifier = Modifier.size(22.dp))
        Column {
            Text(title, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold)
            if (detail != null) {
                Text(detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

/** What the top bar's left button does. */
internal sealed interface TopBarButton {
    data class Menu(val open: () -> Unit) : TopBarButton
    data class Back(val go: () -> Unit) : TopBarButton
}

/**
 * The bar every screen shares: the menu or Back, the title, and the screen's own buttons. It grows
 * with the text instead of cutting it, so it needs no height of its own at any text size.
 */
@Composable
internal fun DemoTopBar(title: String, button: TopBarButton, actions: @Composable RowScope.() -> Unit = {}) {
    val t = demoText()
    Row(
        modifier = Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.background).statusBarsPadding().heightIn(min = 56.dp).padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        when (button) {
            is TopBarButton.Menu -> BarButton(Lucide.Menu, t("Menu", "菜单"), button.open, Modifier.testTag("open-menu"))
            is TopBarButton.Back -> BarButton(Lucide.ArrowLeft, t("Back", "返回"), button.go, Modifier.testTag("go-back"))
        }
        Text(
            title,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f).padding(horizontal = 8.dp).semantics { heading() },
        )
        actions()
    }
}

@Composable
internal fun BarButton(icon: ImageVector, description: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    IconButton(onClick = onClick, modifier = modifier.size(48.dp)) {
        Icon(icon, contentDescription = description, modifier = Modifier.size(22.dp))
    }
}

/**
 * An empty section: [content] rests just above the composer, where a thumb reaches it, and scrolls
 * when the screen is shorter than it is.
 */
@Composable
internal fun EmptySection(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    BoxWithConstraints(modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        Column(
            modifier = Modifier.verticalScroll(rememberScrollState()).widthIn(max = READING_WIDTH_DP.dp).fillMaxWidth().heightIn(min = maxHeight)
                .padding(horizontal = 20.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.Bottom,
            content = content,
        )
    }
}

/** The heading of an empty section. */
@Composable
internal fun SectionHeading(text: String, modifier: Modifier = Modifier) {
    Text(
        text,
        style = MaterialTheme.typography.headlineSmall,
        fontWeight = FontWeight.SemiBold,
        modifier = modifier.semantics { heading() },
    )
}

/** Rows of words to send as they are, each one tap away. */
@Composable
internal fun SuggestionRows(suggestions: List<String>, onChoose: (String) -> Unit) {
    Column {
        suggestions.forEachIndexed { index, suggestion ->
            if (index > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            Row(
                modifier = Modifier.fillMaxWidth().clickable(role = Role.Button) { onChoose(suggestion) }.heightIn(min = 52.dp).padding(vertical = 12.dp)
                    .testTag("suggestion-$index"),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text(suggestion, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                Icon(Lucide.ChevronRight, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(18.dp))
            }
        }
    }
}

/** What the person said, on the right in a grey bubble. */
@Composable
internal fun UserBubble(text: String, modifier: Modifier = Modifier) {
    Box(Modifier.fillMaxWidth().padding(start = 48.dp), contentAlignment = Alignment.CenterEnd) {
        Surface(
            shape = RoundedCornerShape(20.dp),
            color = MaterialTheme.colorScheme.primaryContainer,
            contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
            modifier = modifier,
        ) {
            Text(text, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp))
        }
    }
}

/**
 * The field at the bottom of Chat and Aegis: a grey pill with one round button in it, which the
 * section draws ([button]) because what it does changes (send, stop, call). Enter sends, on a
 * keyboard and on the screen; Shift+Enter starts a line.
 */
@Composable
internal fun Composer(
    text: String,
    onText: (String) -> Unit,
    placeholder: String,
    description: String,
    onSend: () -> Unit,
    modifier: Modifier = Modifier,
    fieldTag: String = "composer-input",
    button: @Composable () -> Unit,
) {
    var shiftHeld by remember { mutableStateOf(false) }
    Row(
        modifier = modifier.fillMaxWidth().clip(RoundedCornerShape(28.dp)).background(MaterialTheme.colorScheme.surfaceVariant)
            .padding(start = 20.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
        verticalAlignment = Alignment.Bottom,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(Modifier.weight(1f).heightIn(min = 48.dp, max = 160.dp).padding(vertical = 8.dp), contentAlignment = Alignment.CenterStart) {
            if (text.isEmpty()) {
                Text(
                    placeholder,
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            BasicTextField(
                value = text,
                onValueChange = { next -> if (!shiftHeld && isBareNewlineInsertion(text, next)) onSend() else onText(next) },
                textStyle = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface),
                cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                keyboardActions = KeyboardActions(onSend = { onSend() }),
                modifier = Modifier.fillMaxWidth().testTag(fieldTag).semantics { contentDescription = description }.onPreviewKeyEvent { event ->
                    val code = event.nativeKeyEvent.keyCode
                    if (code == AndroidKeyEvent.KEYCODE_SHIFT_LEFT || code == AndroidKeyEvent.KEYCODE_SHIFT_RIGHT) {
                        shiftHeld = event.type == KeyEventType.KeyDown
                    }
                    val enter = event.key == Key.Enter || event.key == Key.NumPadEnter
                    if (enter && !event.isShiftPressed && !shiftHeld) {
                        if (event.type == KeyEventType.KeyDown) onSend()
                        true
                    } else {
                        false
                    }
                },
            )
        }
        button()
    }
}

/** The composer's round button, in the ink colour. */
@Composable
internal fun ComposerButton(icon: ImageVector, description: String, onClick: () -> Unit, enabled: Boolean = true, modifier: Modifier = Modifier) {
    IconButton(
        onClick = onClick,
        enabled = enabled,
        colors = IconButtonDefaults.iconButtonColors(
            containerColor = MaterialTheme.colorScheme.primary,
            contentColor = MaterialTheme.colorScheme.onPrimary,
            disabledContainerColor = MaterialTheme.colorScheme.primaryContainer,
            disabledContentColor = MaterialTheme.colorScheme.onSurfaceVariant,
        ),
        modifier = modifier.size(48.dp).clip(CircleShape),
    ) { Icon(icon, contentDescription = description, modifier = Modifier.size(20.dp)) }
}

/**
 * True when [after] differs from [before] only by inserting a single `'\n'` character (e.g. an
 * IME or `adb input keyevent 66` committing Enter without Shift). Multi-line pastes return false.
 */
internal fun isBareNewlineInsertion(before: String, after: String): Boolean {
    if (after.length != before.length + 1) return false
    var i = 0
    while (i < before.length && before[i] == after[i]) i++
    return after[i] == '\n' && after.substring(i + 1) == before.substring(i)
}

/** The widest a conversation's lines get, on a tablet or in landscape. */
internal const val READING_WIDTH_DP = 720
