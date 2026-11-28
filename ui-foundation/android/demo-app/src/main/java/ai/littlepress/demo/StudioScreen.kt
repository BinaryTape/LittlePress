package ai.littlepress.demo

import ai.littlepress.demo.live.LiveTokenStore
import ai.littlepress.demo.live.usableOrigin
import ai.littlepress.sdk.compose.a2ui.LittlePressReportPage
import ai.littlepress.sdk.compose.a2ui.LittlePressReportSection
import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import ai.littlepress.sdk.compose.a2ui.rememberAndroidFileSaver
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.lifecycle.ViewModelProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp

/** What the studio is asked for. */
internal enum class StudioKind { WIDGET, REPORT }

/**
 * A Widget or a Report generated on the spot by the studio running on a computer: the user enters
 * the Playground service's address and the studio token, then a question and, for the offline
 * engine, some source material. A Widget is drawn by the SDK's `LittlePressWidgetSurface`, a
 * Report by its report page, as the packaged samples are. The token is kept for that address
 * only (the same store the live page uses).
 */
@Composable
internal fun StudioScreen(
    themeMode: ThemeMode,
    onThemeModeChange: (ThemeMode) -> Unit,
    onBack: () -> Unit,
) {
    val context = LocalContext.current
    // A Widget's download button saves through the system "Create document" picker.
    val saveFile = rememberAndroidFileSaver()
    val chinese = context.resources.configuration.locales[0].language == "zh"
    fun t(english: String, zh: String) = if (chinese) zh else english
    var address by rememberSaveable { mutableStateOf("") }
    var token by rememberSaveable { mutableStateOf("") }
    var question by rememberSaveable { mutableStateOf("") }
    var material by rememberSaveable { mutableStateOf("") }
    val activity = LocalActivity.current as ComponentActivity
    val model = remember(activity) { ViewModelProvider(activity)[StudioModel::class.java] }
    val ui by model.ui.collectAsState()
    var kind by rememberSaveable { mutableStateOf(StudioKind.WIDGET) }
    var addressProblem by rememberSaveable { mutableStateOf(false) }
    val leave = { model.leave(); onBack() }
    BackHandler {
        if (ui.report != null || ui.widget != null) model.clearResult() else leave()
    }

    fun generate() {
        val endpoint = StudioReportClient.endpoint(
            address,
            if (kind == StudioKind.WIDGET) StudioReportClient.WIDGET_PATH else StudioReportClient.PATH,
        )
        addressProblem = endpoint == null
        if (endpoint != null) model.generate(kind, endpoint, address, token, question.trim(), material.trim(), chinese)
    }

    Scaffold(topBar = { DemoTopBar(t("Generate with Playground", "Playground 现场生成"), themeMode, onThemeModeChange, leave) }) { padding ->
        val drawn = ui.widget
        if (drawn != null) {
            Column(
                modifier = Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState()).padding(16.dp)
                    .testTag("studio-widget"),
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                if (ui.running) {
                    // Still being built: what is drawn so far, and a way to stop.
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                        CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                        Text(t("Generating Widget…", "正在生成 Widget…"), modifier = Modifier.testTag("studio-widget-partial"))
                        OutlinedButton(onClick = model::stop, modifier = Modifier.testTag("studio-stop")) {
                            Text(t("Stop", "停止"))
                        }
                    }
                } else {
                    OutlinedButton(onClick = model::clearResult, modifier = Modifier.testTag("studio-new-widget")) {
                        Text(t("New question", "新问题"))
                    }
                }
                Text(ui.widgetQuestion, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                // Another generation is another surface; within one, each partial bundle updates
                // the same surface (the SDK keeps its identity while it streams).
                key(ui.widgetRun) {
                    LittlePressWidgetSurface(
                        bundleJson = drawn,
                        modifier = Modifier.fillMaxWidth(),
                        themeMode = themeMode.toWidgetThemeMode(),
                        saveFile = saveFile,
                    )
                }
            }
            return@Scaffold
        }
        val shown = ui.report
        if (shown != null) {
            key(shown.id) {
                LittlePressReportPage(
                    title = shown.title,
                    question = shown.question,
                    issues = shown.issues,
                    sections = shown.sections.map { LittlePressReportSection(it.id, it.title, it.componentId) },
                    modifier = Modifier.fillMaxSize().padding(padding).testTag("studio-report"),
                    header = {
                        OutlinedButton(onClick = model::clearResult, modifier = Modifier.testTag("studio-new-report")) {
                            Text(t("New report", "新报告"))
                        }
                    },
                ) {
                    LittlePressWidgetSurface(
                        bundleJson = shown.bodyJson,
                        modifier = Modifier.fillMaxWidth(),
                        themeMode = themeMode.toWidgetThemeMode(),
                        saveFile = saveFile,
                    )
                }
            }
            return@Scaffold
        }
        val busy = ui.running
        Column(
            modifier = Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(t("Playground connection", "连接 Playground"), style = MaterialTheme.typography.titleMedium)
            OutlinedTextField(
                value = address,
                onValueChange = { next ->
                    address = next
                    // A token belongs to one address: show the one kept for the new address, if any.
                    token = usableOrigin(next)?.let { LiveTokenStore.read(context, it) }.orEmpty()
                },
                label = { Text(t("Service address", "服务地址")) },
                placeholder = { Text("http://10.0.2.2:8200") },
                singleLine = true,
                enabled = !busy,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                modifier = Modifier.fillMaxWidth().testTag("studio-address"),
            )
            OutlinedTextField(
                value = token,
                onValueChange = { token = it },
                label = { Text(t("Playground token", "Playground 口令")) },
                singleLine = true,
                enabled = !busy,
                visualTransformation = PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                modifier = Modifier.fillMaxWidth().testTag("studio-token"),
            )
            Text(t("Ask for", "生成"), style = MaterialTheme.typography.titleMedium)
            SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                StudioKind.entries.forEachIndexed { index, option ->
                    SegmentedButton(
                        selected = kind == option,
                        onClick = { kind = option },
                        enabled = !busy,
                        shape = SegmentedButtonDefaults.itemShape(index, StudioKind.entries.size),
                        modifier = Modifier.testTag("studio-kind-${option.name.lowercase()}"),
                    ) { Text(if (option == StudioKind.WIDGET) "Widget" else t("Report", "报告")) }
                }
            }
            OutlinedTextField(
                value = question,
                onValueChange = { question = it },
                label = { Text(if (kind == StudioKind.WIDGET) t("Question", "问题") else t("What should the report answer?", "报告要回答什么问题？")) },
                enabled = !busy,
                minLines = 2,
                modifier = Modifier.fillMaxWidth().testTag("studio-question"),
            )
            OutlinedTextField(
                value = material,
                onValueChange = { material = it },
                label = { Text(t("Source material (optional)", "参考材料（选填）")) },
                enabled = !busy,
                minLines = 3,
                modifier = Modifier.fillMaxWidth().testTag("studio-material"),
            )
            if (busy) {
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                    Text(if (kind == StudioKind.WIDGET) t("Generating Widget…", "正在生成 Widget…") else t("Generating report…", "正在生成报告…"))
                }
                OutlinedButton(onClick = model::stop, modifier = Modifier.testTag("studio-stop")) {
                    Text(t("Stop waiting", "停止等待"))
                }
            } else {
                Button(
                    onClick = { generate() },
                    enabled = address.isNotBlank() && StudioReportClient.normalizedToken(token) != null && question.isNotBlank(),
                    modifier = Modifier.testTag("studio-generate"),
                ) { Text(if (kind == StudioKind.WIDGET) t("Generate Widget", "生成 Widget") else t("Generate report", "生成报告")) }
            }
            val problem = if (addressProblem) t(
                "Enter the Playground service address with http:// or https:// and no path.",
                "请输入以 http:// 或 https:// 开头的 Playground 服务地址，不带页面路径。",
            ) else ui.failure?.text(chinese)
            problem?.let { CatalogError(it) }
        }
    }
}
