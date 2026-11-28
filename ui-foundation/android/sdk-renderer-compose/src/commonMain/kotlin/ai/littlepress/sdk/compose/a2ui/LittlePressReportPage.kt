package ai.littlepress.sdk.compose.a2ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.intl.Locale
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

/** A table-of-contents entry. [componentId] is the ID of a heading in the report's body surface. */
data class LittlePressReportSection(val id: String, val title: String, val componentId: String)

/**
 * A scrollable report: its title, the question it answers, what the reader must check, the
 * sections, and the body. Tapping a section scrolls the page so that section's heading is at the
 * top. [body] is the Host's own configured [LittlePressWidgetSurface] for the report body, with
 * its image loader, extensions and action handler; the page only finds the headings in it.
 * [header] scrolls with the document, for controls such as a report picker.
 */
@Composable
fun LittlePressReportPage(
    title: String,
    sections: List<LittlePressReportSection>,
    modifier: Modifier = Modifier,
    question: String? = null,
    issues: List<String> = emptyList(),
    header: @Composable ColumnScope.() -> Unit = {},
    body: @Composable () -> Unit,
) {
    val chinese = Locale.current.language == "zh"
    val scroll = rememberScrollState()
    val scope = rememberCoroutineScope()
    val anchors = remember(sections) { ReportAnchors(sections.mapTo(HashSet()) { it.componentId }) }
    Column(
        modifier = modifier
            .onGloballyPositioned { anchors.viewport = it }
            .verticalScroll(scroll)
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        header()
        Text(
            title,
            modifier = Modifier.semantics { heading() }.testTag("report-title"),
            style = MaterialTheme.typography.headlineSmall,
        )
        if (!question.isNullOrBlank()) {
            // The question the report answers, as the web page shows it beside the report.
            Column(Modifier.testTag("report-question"), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    if (chinese) "问题" else "Question",
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(question, style = MaterialTheme.typography.bodyLarge)
            }
        }
        if (issues.isNotEmpty()) ReportIssues(issues, chinese)
        if (sections.isNotEmpty()) ReportContents(sections) { section ->
            val offset = anchors.offsetOf(section.componentId) ?: return@ReportContents
            scope.launch { scroll.animateScrollTo((scroll.value + offset).coerceIn(0, scroll.maxValue)) }
        }
        CompositionLocalProvider(LocalReportAnchors provides anchors) { body() }
    }
}

/** What the reader must check before trusting the report, near the title as the web page shows it. */
@Composable
private fun ReportIssues(issues: List<String>, chinese: Boolean) {
    val shape = RoundedCornerShape(10.dp)
    Column(
        modifier = Modifier.fillMaxWidth()
            .background(CAUTION.copy(alpha = 0.12f), shape)
            .border(1.dp, CAUTION.copy(alpha = 0.35f), shape)
            .padding(12.dp)
            .testTag("report-issues"),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text(
            if (chinese) "需要核实" else "Needs checking",
            modifier = Modifier.semantics { heading() },
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold,
        )
        issues.forEach { issue ->
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("•", modifier = Modifier.clearAndSetSemantics {}, style = MaterialTheme.typography.bodyMedium)
                Text(issue, style = MaterialTheme.typography.bodyMedium)
            }
        }
    }
}

@Composable
private fun ReportContents(sections: List<LittlePressReportSection>, locate: (LittlePressReportSection) -> Unit) {
    Column(Modifier.fillMaxWidth()) {
        HorizontalDivider()
        sections.forEachIndexed { index, section ->
            Row(
                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)
                    // One element per entry, read as "2. Channel profitability…": clickable merges the two texts.
                    .clickable(role = Role.Button) { locate(section) }
                    .testTag("report-section-${section.id}")
                    .padding(vertical = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.Top,
            ) {
                Text("${index + 1}.", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyLarge)
                Text(section.title, style = MaterialTheme.typography.bodyLarge)
            }
        }
        HorizontalDivider()
    }
}

/**
 * Where the section headings are drawn. The renderer records the layout of every node whose ID is
 * a section's [LittlePressReportSection.componentId] (see `reportAnchor`); a tap measures it
 * against the page's viewport at that moment, so scrolling and later layout changes are included.
 */
internal class ReportAnchors(private val wanted: Set<String>) {
    var viewport: LayoutCoordinates? = null
    private val nodes = HashMap<String, LayoutCoordinates>()

    fun wants(id: String) = id in wanted

    fun record(id: String, coordinates: LayoutCoordinates) {
        nodes[id] = coordinates
    }

    /** How far [id]'s top is below the viewport's top, in pixels; null when it is not laid out. */
    fun offsetOf(id: String): Int? {
        val node = nodes[id]?.takeIf { it.isAttached } ?: return null
        val page = viewport?.takeIf { it.isAttached } ?: return null
        return page.localPositionOf(node, Offset.Zero).y.toInt()
    }
}

internal val LocalReportAnchors = staticCompositionLocalOf<ReportAnchors?> { null }

/** Records where this node is drawn when a report page wants it as a section target. */
@Composable
internal fun Modifier.reportAnchor(id: String): Modifier {
    val anchors = LocalReportAnchors.current ?: return this
    if (!anchors.wants(id)) return this
    return onGloballyPositioned { anchors.record(id, it) }
}

/** The tint of the "Needs checking" box, the orange the iOS page uses. */
private val CAUTION = Color(0xFFFF9500)
