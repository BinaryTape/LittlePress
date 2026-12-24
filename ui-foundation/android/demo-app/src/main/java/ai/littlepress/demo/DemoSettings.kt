package ai.littlepress.demo

import ai.littlepress.demo.live.AegisLiveController
import ai.littlepress.demo.live.AegisLiveUiState
import ai.littlepress.demo.live.LiveClient
import ai.littlepress.demo.live.LiveTokenStore
import ai.littlepress.demo.live.THINKING_LEVELS
import ai.littlepress.demo.live.VoiceProvider
import ai.littlepress.demo.live.runsOnPhone
import ai.littlepress.demo.live.usableOrigin
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.composables.icons.lucide.Check
import com.composables.icons.lucide.ChevronDown
import com.composables.icons.lucide.ChevronRight
import com.composables.icons.lucide.Lucide
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/**
 * An address and the secret sent to it, as they are typed. A secret read from storage belongs to its
 * address: another address gets what was [saved] for that one, so no service is sent the secret of
 * another. A secret typed here stays while the address is still being corrected.
 */
internal class AddressAndSecret(address: String, private val saved: (address: String) -> String) {
    var address by mutableStateOf(address)
        private set
    var secret by mutableStateOf(saved(address))
        private set
    private var typed = false

    fun enterAddress(next: String) {
        address = next
        if (!typed) secret = saved(next)
    }

    fun enterSecret(next: String) {
        secret = next
        typed = next.isNotEmpty()
    }

    /** Switches to a known address and the secret kept for it. */
    fun choose(known: String) {
        address = known
        secret = saved(known)
        typed = false
    }
}

/**
 * The app's one settings sheet, opened from the bottom of the side menu. The model, where things
 * are generated and the voice wait for Save, since they end the conversation they replace; the look
 * and the developer switches apply at once and stay whichever way the sheet is closed.
 */
@Composable
internal fun DemoSettingsSheet(
    scroll: ScrollState,
    live: AegisLiveUiState,
    controller: AegisLiveController,
    look: DemoLook,
    onLook: (DemoLook) -> Unit,
    showDetails: Boolean,
    onShowDetails: (Boolean) -> Unit,
    onSaved: () -> Unit,
    onClose: () -> Unit,
    onStudio: () -> Unit,
    onScrollTest: () -> Unit,
) {
    val context = LocalContext.current
    val t = demoText()
    val savedUrl = remember { ChatModelStore.baseUrl(context) }
    val savedModel = remember { ChatModelStore.model(context) }
    val endpoint = remember { AddressAndSecret(savedUrl) { ChatModelStore.key(context, it) } }
    var model by remember { mutableStateOf(savedModel) }
    var compiler by remember { mutableStateOf(ChatModelStore.compiler(context)) }
    val server = remember { AddressAndSecret(ChatModelStore.serverUrl(context)) { ChatModelStore.serverToken(context, it) } }
    var onPhone by remember { mutableStateOf(live.local) }
    // A blank address is this computer's development service, as the emulator reaches it.
    fun serviceAt(typed: String) = typed.trim().ifEmpty { LiveClient.EMULATOR_DEV_ORIGIN }
    val playground = remember {
        AddressAndSecret(if (live.origin == LiveClient.EMULATOR_DEV_ORIGIN) "" else live.origin) { LiveTokenStore.read(context, serviceAt(it)) }
    }
    var thinking by remember { mutableStateOf(live.thinking) }
    var sceneScripts by remember { mutableStateOf(live.sceneScripts) }
    var voice by remember { mutableStateOf(live.provider) }

    val service = serviceAt(playground.address)
    val token = playground.secret
    val usesServer = compiler == "server"
    val modelTouched = endpoint.address != savedUrl || endpoint.secret != ChatModelStore.key(context, savedUrl) || model != savedModel
    val modelReady = ChatEndpoint.of(endpoint.address, model, endpoint.secret) != null
    val voiceFits = !onPhone || runsOnPhone(voice)
    // Someone here for the text size or a service alone need not fill in a model first.
    val valid = (modelReady || !modelTouched) && voiceFits &&
        (!usesServer || server.address.trim().toHttpUrlOrNull() != null) &&
        (onPhone || (usableOrigin(service) != null && (token.isBlank() || !LiveClient.usableToken(token).isNullOrEmpty())))

    fun save() {
        if (modelTouched) ChatModelStore.save(context, endpoint.address, endpoint.secret, model)
        ChatModelStore.saveCompiler(context, compiler, server.address, server.secret)
        if (onPhone) {
            // Already here without a model, there is no conversation to start yet.
            if (modelReady || !live.local) controller.useLocal()
        } else {
            controller.useService(service, token)
            controller.chooseThinking(thinking)
        }
        controller.chooseSceneScripts(sceneScripts)
        controller.selectProvider(voice)
        onSaved()
        onClose()
    }

    Column(
        Modifier.fillMaxWidth().verticalScroll(scroll).padding(horizontal = 20.dp).padding(bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(20.dp),
    ) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = onClose) { Text(t("Cancel", "取消")) }
            Text(
                t("Settings", "设置"),
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                textAlign = TextAlign.Center,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = ::save, enabled = valid, modifier = Modifier.testTag("settings-save")) {
                Text(t("Save", "保存"), fontWeight = FontWeight.SemiBold)
            }
        }

        SettingsGroup(t("Model", "模型")) {
            ChatModelFields(endpoint, model, onModel = { model = it }, t = t)
            Note(t("Any OpenAI-compatible endpoint. The key stays on this phone and goes only to that address.", "兼容 OpenAI 接口的都能用。key 只存在这台手机上，只发给这个地址。"))
        }

        SettingsGroup(t("Generation and voice", "生成和语音")) {
            TwoWay(
                label = t("Chat answers are compiled", "对话的回答在哪里编译"),
                first = t("On this phone", "这台手机"), second = t("LittlePress service", "LittlePress 服务"),
                firstChosen = !usesServer, tag = "chat-compiler",
            ) { compiler = if (it) "device" else "server" }
            if (usesServer) {
                Field(server.address, server::enterAddress, t("Address", "地址"), "chat-server-url", placeholder = ChatModelStore.DEFAULT_SERVER_URL)
                Field(server.secret, server::enterSecret, "API token", "chat-server-token", secret = true)
                Note(t("On your computer: uv run --directory server/api python -m littlepress_api.server. Its token is in ~/.littlepress/token.", "在电脑上运行 uv run --directory server/api python -m littlepress_api.server，token 在 ~/.littlepress/token。"))
            }
            if (live.canRunLocally) {
                TwoWay(
                    label = t("Aegis builds programs", "Aegis 在哪里做程序"),
                    first = t("On this phone", "这台手机"), second = t("Playground", "Playground"),
                    firstChosen = onPhone, tag = "aegis-runs",
                ) { onPhone = it }
            }
            if (!onPhone) {
                Field(playground.address, playground::enterAddress, t("Address", "地址"), "aegis-service-origin", placeholder = LiveClient.EMULATOR_DEV_ORIGIN)
                Field(playground.secret, playground::enterSecret, t("Token", "口令"), "aegis-service-token", secret = true)
                val problem = live.originError ?: live.tokenError
                    ?: if (live.tokenRejected) t("The service did not accept this token.", "服务没有接受这个口令。") else null
                if (problem != null) Note(problem, bad = true)
                SettingDropdown(
                    label = t("Thinking", "思考"),
                    options = listOf(null) + THINKING_LEVELS,
                    selected = thinking,
                    name = { level ->
                        when (level) {
                            "none" -> t("Off", "关")
                            "low" -> t("Low", "低")
                            "high" -> t("High", "高")
                            else -> t("Model default", "模型默认")
                        }
                    },
                    onSelect = { thinking = it },
                )
                // These belong to the conversation the service is holding, and change at once.
                if (!live.local) ServiceConversation(live, controller, t)
            }
            SettingDropdown(
                label = t("Voice", "语音"),
                options = live.voices,
                selected = voice,
                name = { voiceName(it, t) },
                onSelect = { voice = it },
            )
            when {
                !voiceFits -> Note(t("${voiceName(voice, t)} needs the Playground service. On this phone, choose Phone speech or DeepSeek.", "${voiceName(voice, t)} 需要 Playground 服务。在手机上请选手机语音或 DeepSeek。"), bad = true)
                voice == VoiceProvider.DEVICE -> Note(t("Android's own recognition (Android 13 or later) and speech.", "用 Android 自带的语音识别（需 Android 13 及以上）和朗读。"))
                voice == VoiceProvider.DEEPSEEK && onPhone -> Note(t("Uses the key saved for DeepSeek under Model.", "用模型里为 DeepSeek 保存的 key。"))
            }
            SettingSwitch(
                t("Draw 3D with three.js", "用 three.js 画三维"), sceneScripts, "aegis-scene-scripts",
                note = t("The model writes the scene's code itself. It runs in a sandbox without network access.", "三维场景的代码由模型自己写，在没有网络的沙箱里运行。"),
            ) { sceneScripts = it }
        }

        SettingsGroup(t("Appearance", "外观")) {
            SettingDropdown(
                label = t("Light or dark", "深浅"),
                options = ThemeMode.entries,
                selected = look.mode,
                name = { mode ->
                    when (mode) {
                        ThemeMode.SYSTEM -> t("System", "跟随系统")
                        ThemeMode.LIGHT -> t("Light", "浅色")
                        ThemeMode.DARK -> t("Dark", "深色")
                    }
                },
                onSelect = { onLook(look.copy(mode = it)) },
            )
            SettingDropdown(
                label = t("Theme", "主题"),
                options = listOf<String?>(null) + CONTENT_THEME_IDS,
                selected = look.themeId,
                name = { id -> if (id == null) t("Default", "默认") else themeName(id, t) },
                onSelect = { onLook(look.copy(themeId = it)) },
            )
            SettingDropdown(
                label = t("Text size", "字号"),
                options = TEXT_SCALES,
                selected = look.textScale,
                name = { "${it}×".replace(".0×", "×") },
                onSelect = { onLook(look.copy(textScale = it)) },
            )
            Note(t("The theme colours answers, programs and examples; the app itself stays black and white.", "主题管回答、小程序和案例的颜色，应用本身保持黑白。"))
        }

        SettingsGroup(t("Developer", "开发者")) {
            SettingSwitch(
                t("Show generation details", "显示生成详情"), showDetails, "show-details",
                note = t("The revision, length and state under each answer.", "在回答下面显示版本、字数和状态。"), onChange = onShowDetails,
            )
            LinkRow(t("Generate with Playground on a computer", "用电脑上的 Playground 生成"), "open-studio", onStudio)
            LinkRow(t("Program scroll test", "程序滚动测试"), "open-scroll-test", onScrollTest)
        }
    }
}

/** The scenario, sources and document of the conversation a Playground service holds. */
@Composable
private fun ServiceConversation(live: AegisLiveUiState, controller: AegisLiveController, t: DemoText) {
    val editable = !live.renewing
    if (live.profiles.isNotEmpty()) {
        SettingDropdown(
            label = t("Scenario", "场景"),
            options = live.profiles,
            selected = live.activeProfile,
            name = { it?.name ?: t("None", "无") },
            onSelect = { profile -> profile?.let { controller.chooseProfile(it.id) } },
            // A call keeps its scenario; it can change once the call ends.
            unavailable = if (live.voiceLive) t("Can't change during a call", "通话中不能更换") else null,
        )
    }
    SettingSwitch(t("Local knowledge", "本地知识库"), live.sources.local, "aegis-source-local", enabled = editable) { controller.switchSource(local = it) }
    SettingSwitch(t("Web search", "联网搜索"), live.sources.web, "aegis-source-web", enabled = editable) { controller.switchSource(web = it) }
    OutlinedTextField(
        value = live.knowledge,
        onValueChange = controller::updateKnowledge,
        enabled = editable,
        label = { Text(t("Local knowledge document", "本地知识库文档")) },
        minLines = 4,
        maxLines = 8,
        textStyle = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
        modifier = Modifier.fillMaxWidth(),
    )
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        OutlinedButton(onClick = controller::saveKnowledge, enabled = live.session.isNotBlank() && editable) { Text(t("Save document", "保存文档")) }
        if (live.knowledgeNote.isNotBlank()) Note(live.knowledgeNote)
    }
}

@Composable
private fun SettingsGroup(title: String, content: @Composable ColumnScope.() -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        Text(title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 6.dp).semantics { heading() })
        content()
    }
}

@Composable
private fun Note(text: String, bad: Boolean = false) {
    Text(
        text, style = MaterialTheme.typography.bodySmall,
        color = if (bad) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

@Composable
private fun Field(value: String, onValue: (String) -> Unit, label: String, tag: String, placeholder: String? = null, secret: Boolean = false) {
    OutlinedTextField(
        value = value,
        onValueChange = onValue,
        singleLine = true,
        label = { Text(label) },
        placeholder = placeholder?.let { { Text(it) } },
        visualTransformation = if (secret) PasswordVisualTransformation() else androidx.compose.ui.text.input.VisualTransformation.None,
        modifier = Modifier.fillMaxWidth().testTag(tag),
    )
}

/** A choice between this phone and a service on a computer. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TwoWay(label: String, first: String, second: String, firstChosen: Boolean, tag: String, onFirst: (Boolean) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(label, style = MaterialTheme.typography.bodyMedium)
        SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().testTag(tag)) {
            listOf(true, false).forEachIndexed { index, isFirst ->
                SegmentedButton(
                    selected = firstChosen == isFirst,
                    onClick = { onFirst(isFirst) },
                    shape = SegmentedButtonDefaults.itemShape(index = index, count = 2),
                    modifier = Modifier.testTag(if (isFirst) "$tag-local" else "$tag-service"),
                ) { Text(if (isFirst) first else second, maxLines = 1, overflow = TextOverflow.Ellipsis) }
            }
        }
    }
}

@Composable
private fun SettingSwitch(label: String, checked: Boolean, tag: String, note: String? = null, enabled: Boolean = true, onChange: (Boolean) -> Unit) {
    Column {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag(tag).toggleable(value = checked, enabled = enabled, role = Role.Switch, onValueChange = onChange),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(label, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
            Switch(checked = checked, onCheckedChange = null, enabled = enabled)
        }
        if (note != null) Note(note)
    }
}

@Composable
private fun LinkRow(label: String, tag: String, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).heightIn(min = 48.dp).testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
        Icon(Lucide.ChevronRight, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(18.dp))
    }
}

/** The name a voice goes by in settings. */
private fun voiceName(provider: VoiceProvider, t: DemoText): String =
    if (provider == VoiceProvider.DEVICE) t("Phone speech", "手机语音") else provider.label

/** A preset's name for people; a preset added to the SDK later shows its ID until it gets one here. */
private fun themeName(id: String, t: DemoText): String = when (id) {
    "neutral" -> t("Neutral", "中性")
    "editorial" -> t("Editorial", "编辑风格")
    "minimal" -> t("Minimal", "极简")
    "system" -> t("System", "系统风格")
    "m3" -> t("Material 3", "Material 3")
    "companion" -> t("Companion", "陪伴")
    else -> id
}

/**
 * A pill button showing [current] that opens a menu of [options], the [selected] one checked. The
 * button's text shortens to fit the width it is given.
 *
 * With [unavailable] set it cannot be opened, but [current] stays fully readable (Material would
 * draw a disabled button at 38 % opacity); screen readers hear it as disabled, with [unavailable]
 * as the reason.
 */
@Composable
private fun <T> ChoiceButton(
    options: List<T>,
    selected: T?,
    current: String,
    name: (T) -> String,
    description: String,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
    unavailable: String? = null,
) {
    var open by remember { mutableStateOf(false) }
    Box(modifier) {
        OutlinedButton(
            onClick = { open = true },
            enabled = unavailable == null,
            shape = RoundedCornerShape(999.dp),
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
            contentPadding = PaddingValues(start = 16.dp, end = 12.dp, top = 6.dp, bottom = 6.dp),
            colors = ButtonDefaults.outlinedButtonColors(
                contentColor = MaterialTheme.colorScheme.onSurface,
                disabledContentColor = MaterialTheme.colorScheme.onSurfaceVariant,
            ),
            modifier = Modifier.semantics {
                contentDescription = description
                if (unavailable != null) stateDescription = unavailable
            },
        ) {
            Text(
                text = current,
                style = MaterialTheme.typography.bodyMedium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
            Spacer(Modifier.width(6.dp))
            Icon(Lucide.ChevronDown, contentDescription = null, modifier = Modifier.size(16.dp))
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            // The menu is its own window with the system's density: apply the screen's text size again.
            WindowTextScale {
                options.forEach { option ->
                    DropdownMenuItem(
                        text = { Text(name(option)) },
                        trailingIcon = if (option == selected) {
                            { Icon(Lucide.Check, contentDescription = null, modifier = Modifier.size(18.dp)) }
                        } else {
                            null
                        },
                        onClick = {
                            open = false
                            onSelect(option)
                        },
                    )
                }
            }
        }
    }
}

/** One setting on a row: its name, and a button showing the current choice that opens the others. */
@Composable
private fun <T> SettingDropdown(
    label: String,
    options: List<T>,
    selected: T,
    name: (T) -> String,
    onSelect: (T) -> Unit,
    unavailable: String? = null,
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(label, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
        ChoiceButton(
            options = options,
            selected = selected,
            current = name(selected),
            name = name,
            description = "$label: ${name(selected)}",
            onSelect = onSelect,
            unavailable = unavailable,
            // Measured before the label, so it keeps its own width at the end of the row.
            modifier = Modifier.widthIn(max = 220.dp),
        )
    }
}
