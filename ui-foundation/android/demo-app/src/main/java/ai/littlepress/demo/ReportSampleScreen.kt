package ai.littlepress.demo

import ai.littlepress.sdk.compose.a2ui.LittlePressReportPage
import ai.littlepress.sdk.compose.a2ui.LittlePressReportSection
import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag

/**
 * Saved reports from the web Playground's Report page, shown with the SDK's
 * [LittlePressReportPage]: the title, what the reader must check, the sections, and the body. A
 * section entry scrolls to the heading where that section starts in the body.
 */
@Composable
internal fun ReportSampleScreen(
    id: String,
    title: String,
    place: ExamplePlace,
    samples: PlaygroundSamples? = null,
    onBack: () -> Unit,
) {
    val context = LocalContext.current
    val chinese = context.resources.configuration.locales[0].language == "zh"
    val source = remember(samples) { samples ?: PlaygroundSamples(context.applicationContext) }
    val language = if (chinese) "zh" else "en"
    val report = remember(source, id, language) { runCatching { source.report(id, language) }.getOrNull() }
    BackHandler(onBack = onBack)

    Scaffold(
        topBar = { DemoTopBar(title, TopBarButton.Back(onBack)) },
        bottomBar = { ExamplePager(place) },
        containerColor = MaterialTheme.colorScheme.background,
    ) { padding ->
        if (report == null) {
            ExamplePage(Modifier.padding(padding)) {
                ProblemCard(if (chinese) "无法读取这份报告。" else "This report could not be read.")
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
                modifier = Modifier.fillMaxSize().padding(padding).testTag("report-sample-scroll"),
            ) {
                LittlePressWidgetSurface(bundleJson = report.bodyJson, modifier = Modifier.fillMaxWidth())
            }
        }
    }
}
