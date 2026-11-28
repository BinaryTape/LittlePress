package ai.littlepress.demo

import ai.littlepress.sdk.compose.a2ui.LittlePressReportPage
import ai.littlepress.sdk.compose.a2ui.LittlePressReportSection
import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Scaffold
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp

/**
 * Saved reports from the web Playground's Report page, shown with the SDK's
 * [LittlePressReportPage]: the title, what the reader must check, the sections, and the body. A
 * section entry scrolls to the heading where that section starts in the body.
 */
@Composable
internal fun ReportSampleScreen(
    themeMode: ThemeMode,
    onThemeModeChange: (ThemeMode) -> Unit,
    samples: PlaygroundSamples? = null,
    onBack: () -> Unit,
) {
    val context = LocalContext.current
    val chinese = context.resources.configuration.locales[0].language == "zh"
    val source = remember(samples) { samples ?: PlaygroundSamples(context.applicationContext) }
    val entries = remember(source) { runCatching { source.reportSamples() } }.getOrNull()
    var selectedId by rememberSaveable { mutableStateOf<String?>(null) }
    val selected = entries?.let { list -> list.firstOrNull { it.id == selectedId } ?: list.first() }
    val language = if (chinese) "zh" else "en"
    // Read for each report, so choosing another one clears a failed read.
    val report = remember(source, selected?.id, language) {
        selected?.let { runCatching { source.report(it.id, language) }.getOrNull() }
    }
    BackHandler(onBack = onBack)

    Scaffold(topBar = { DemoTopBar(if (chinese) "报告样例" else "Report", themeMode, onThemeModeChange, onBack) }) { padding ->
        val page = Modifier.fillMaxSize().padding(padding).testTag("report-sample-scroll")
        if (entries == null || selected == null) {
            Column(page.verticalScroll(rememberScrollState()).padding(16.dp)) {
                CatalogError(if (chinese) "无法读取报告列表。" else "The reports could not be read.")
            }
            return@Scaffold
        }
        val picker: @Composable () -> Unit = {
            SamplePicker(
                label = if (chinese) "报告" else "Report",
                entries = entries,
                selected = selected,
                chinese = chinese,
                tag = "report-sample-picker",
            ) { selectedId = it.id }
        }
        if (report == null) {
            // Scrolls like the report page, so the picker and the message stay reachable on a short
            // screen or at a large font size.
            Column(page.verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                picker()
                CatalogError(if (chinese) "无法读取这份报告。" else "This report could not be read.")
            }
            return@Scaffold
        }
        // Another report is another document: its body and scroll position start over.
        key(report.id) {
            LittlePressReportPage(
                title = report.title,
                question = report.question,
                issues = report.issues,
                sections = report.sections.map { LittlePressReportSection(it.id, it.title, it.componentId) },
                modifier = page,
                header = { picker() },
            ) {
                LittlePressWidgetSurface(
                    bundleJson = report.bodyJson,
                    modifier = Modifier.fillMaxWidth(),
                    themeMode = themeMode.toWidgetThemeMode(),
                )
            }
        }
    }
}
