package ai.littlepress.demo

import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.composables.icons.lucide.ChevronDown
import com.composables.icons.lucide.ChevronRight
import com.composables.icons.lucide.Lucide
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** The chips above the examples; [ALL] shows the start of every kind. */
internal enum class ExampleFilter(val kind: ExampleKind?, val english: String, val chinese: String) {
    ALL(null, "All", "全部"),
    PROGRAMS(ExampleKind.PROGRAM, "Programs", "小程序"),
    WIDGETS(ExampleKind.WIDGET, "Widgets", "组件"),
    ANSWERS(ExampleKind.ANSWER, "Answers", "回答"),
    REPORTS(ExampleKind.REPORT, "Reports", "报告"),
}

/** How many programs and answers 全部 shows before "all". */
private const val OVERVIEW_PROGRAMS = 4
private const val OVERVIEW_ANSWERS = 3

/** 案例: everything packaged with the app, none of which needs a model. */
@Composable
internal fun ExamplesScreen(examples: Examples, button: TopBarButton, onOpen: (ExampleRef) -> Unit) {
    val t = demoText()
    var filter by rememberSaveable { mutableStateOf(ExampleFilter.ALL) }
    var openGroups by rememberSaveable { mutableStateOf(emptyList<String>()) }
    Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) {
        DemoTopBar(t("Examples", "案例"), button)
        Row(
            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            ExampleFilter.entries.forEach { item ->
                FilterChip(t(item.english, item.chinese), item == filter, Modifier.testTag("filter-${item.name.lowercase()}")) { filter = item }
            }
        }
        BoxWithConstraints(Modifier.weight(1f)) {
            val columns = when { maxWidth >= 1000.dp -> 5; maxWidth >= 720.dp -> 4; maxWidth >= 560.dp -> 3; else -> 2 }
            val all = filter == ExampleFilter.ALL
            LazyColumn(
                Modifier.fillMaxSize().testTag("examples-list"),
                contentPadding = PaddingValues(
                    start = 16.dp, end = 16.dp, top = 8.dp,
                    bottom = 24.dp + WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding(),
                ),
            ) {
                if (all || filter == ExampleFilter.PROGRAMS) {
                    if (all) header(t("Programs", "小程序"), t("All ${examples.index.programs.size}", "全部 ${examples.index.programs.size}")) { filter = ExampleFilter.PROGRAMS }
                    val shown = if (all) examples.index.programs.take(maxOf(OVERVIEW_PROGRAMS, columns)) else examples.index.programs
                    tiles(shown, columns, t.chinese) { onOpen(ExampleRef(ExampleKind.PROGRAM, it)) }
                }
                if (all || filter == ExampleFilter.WIDGETS) {
                    if (all) header(t("Widgets", "组件"))
                    tiles(examples.index.picturePresets, 3, t.chinese) { onOpen(ExampleRef(ExampleKind.WIDGET, it)) }
                    // The groups are one block of rows; an open one has its widgets indented under it.
                    val block = examples.index.presetGroups.flatMap { group ->
                        listOf<Pair<PresetGroup, ExampleEntry?>>(group to null) + if (group.id in openGroups) group.presets.map { group to it } else emptyList()
                    }
                    itemsIndexed(block, key = { _, (group, preset) -> preset?.let { "preset-${it.id}" } ?: "group-${group.id}" }) { index, (group, preset) ->
                        BlockRow(index, block.size) {
                            if (preset != null) {
                                EntryRow(preset, t.chinese, indent = 16.dp) { onOpen(ExampleRef(ExampleKind.WIDGET, preset.id)) }
                            } else {
                                val open = group.id in openGroups
                                GroupRow(group, open, t) { openGroups = if (open) openGroups - group.id else openGroups + group.id }
                            }
                        }
                    }
                }
                if (all || filter == ExampleFilter.ANSWERS) {
                    if (all) header(t("Answers", "回答"), t("All ${examples.answers.size}", "全部 ${examples.answers.size}")) { filter = ExampleFilter.ANSWERS }
                    rows("answer", if (all) examples.answers.take(OVERVIEW_ANSWERS) else examples.answers, t.chinese) { onOpen(ExampleRef(ExampleKind.ANSWER, it)) }
                }
                if (all || filter == ExampleFilter.REPORTS) {
                    if (all) header(t("Reports", "报告"))
                    rows("report", examples.reports, t.chinese) { onOpen(ExampleRef(ExampleKind.REPORT, it)) }
                }
            }
        }
    }
}

private fun LazyListScope.header(title: String, more: String? = null, onMore: () -> Unit = {}) = item("header-$title") {
    Row(Modifier.fillMaxWidth().padding(top = 4.dp).heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(
            title,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.weight(1f).semantics { heading() },
        )
        if (more != null) TextButton(onClick = onMore) { Text(more, color = MaterialTheme.colorScheme.onSurfaceVariant) }
    }
}

private fun LazyListScope.tiles(entries: List<ExampleEntry>, columns: Int, chinese: Boolean, onOpen: (String) -> Unit) {
    entries.chunked(columns).forEach { row ->
        item("tiles-${row.first().id}-$columns") {
            Row(Modifier.padding(bottom = 12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                row.forEach { entry -> PictureTile(entry.id, entry.title.text(chinese), Modifier.weight(1f)) { onOpen(entry.id) } }
                repeat(columns - row.size) { Box(Modifier.weight(1f)) }
            }
        }
    }
}

/** [entries] as one rounded block, each its own item so any of them can be scrolled to. */
private fun LazyListScope.rows(prefix: String, entries: List<ExampleEntry>, chinese: Boolean, onOpen: (String) -> Unit) =
    itemsIndexed(entries, key = { _, entry -> "$prefix-${entry.id}" }) { index, entry ->
        BlockRow(index, entries.size) { EntryRow(entry, chinese) { onOpen(entry.id) } }
    }

/** Row [index] of [count] in a filled block with rounded ends and hairlines between the rows. */
@Composable
private fun BlockRow(index: Int, count: Int, content: @Composable () -> Unit) {
    val top = if (index == 0) 14.dp else 0.dp
    val bottom = if (index == count - 1) 14.dp else 0.dp
    Column(
        Modifier.padding(bottom = if (index == count - 1) 12.dp else 0.dp).clip(RoundedCornerShape(top, top, bottom, bottom))
            .background(MaterialTheme.colorScheme.surfaceVariant),
    ) {
        if (index > 0) HorizontalDivider(Modifier.padding(start = 16.dp), color = MaterialTheme.colorScheme.outlineVariant)
        content()
    }
}

@Composable
private fun EntryRow(entry: ExampleEntry, chinese: Boolean, indent: Dp = 0.dp, onOpen: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onOpen).heightIn(min = 52.dp)
            .padding(start = 16.dp + indent, end = 16.dp, top = 12.dp, bottom = 12.dp).testTag("example-${entry.id}"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(entry.title.text(chinese), style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
        Icon(Lucide.ChevronRight, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(18.dp))
    }
}

@Composable
private fun GroupRow(group: PresetGroup, open: Boolean, t: DemoText, onToggle: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onToggle)
            .semantics { stateDescription = if (open) t("Expanded", "已展开") else t("Collapsed", "已收起") }
            .heightIn(min = 52.dp).padding(horizontal = 16.dp, vertical = 12.dp).testTag("group-${group.id}"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(group.title.text(t.chinese), style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
        Text("${group.presets.size}", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Icon(
            Lucide.ChevronDown, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(18.dp).rotate(if (open) 180f else 0f),
        )
    }
}

@Composable
private fun FilterChip(label: String, selected: Boolean, modifier: Modifier, onClick: () -> Unit) {
    Surface(
        shape = RoundedCornerShape(999.dp),
        color = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceVariant,
        contentColor = if (selected) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface,
        // The pill is 36dp tall; the touch target around it is 48dp.
        modifier = modifier.selectable(selected = selected, role = Role.Tab, onClick = onClick).padding(vertical = 6.dp),
    ) {
        Box(Modifier.heightIn(min = 36.dp).padding(horizontal = 16.dp), contentAlignment = Alignment.Center) {
            Text(label, style = MaterialTheme.typography.labelLarge, maxLines = 1)
        }
    }
}

/** An example worth a picture: its thumbnail with the title under it. */
@Composable
internal fun PictureTile(id: String, title: String, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Column(
        modifier.clip(RoundedCornerShape(14.dp)).clickable(role = Role.Button, onClick = onClick).testTag("example-$id"),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        val picture = exampleThumbnail(id)
        // The hairline keeps a picture with a white background apart from the page.
        val shape = RoundedCornerShape(14.dp)
        Box(
            Modifier.fillMaxWidth().aspectRatio(4f / 3f).clip(shape).background(MaterialTheme.colorScheme.surfaceVariant)
                .border(1.dp, MaterialTheme.colorScheme.outlineVariant, shape),
        ) {
            if (picture != null) Image(picture, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
        }
        Text(
            title,
            style = MaterialTheme.typography.bodyMedium,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(start = 2.dp, end = 2.dp, bottom = 4.dp),
        )
    }
}

/** `examples/thumbnails/<id>.webp`, read off the main thread; null until then, or without one. */
@Composable
private fun exampleThumbnail(id: String): ImageBitmap? {
    val assets = LocalContext.current.applicationContext.assets
    return produceState<ImageBitmap?>(null, id) {
        value = withContext(Dispatchers.IO) {
            runCatching { assets.open("examples/thumbnails/$id.webp").use { BitmapFactory.decodeStream(it) }?.asImageBitmap() }.getOrNull()
        }
    }.value
}
