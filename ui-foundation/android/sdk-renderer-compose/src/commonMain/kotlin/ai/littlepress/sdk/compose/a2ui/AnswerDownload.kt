package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.compose.LocalLittlePressColors
import ai.littlepress.sdk.compose.TypeRole
import ai.littlepress.sdk.compose.foundation.LpRoleText
import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.string
import ai.littlepress.sdk.runtime.text
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive

/** The download button's messages; the surface `locale` / `language` picks Chinese for `zh…`, English otherwise. */
internal class DownloadCopy(
    val saved: (filename: String) -> String,
    val tooLarge: String,
    val invalidData: String,
    val saveFailed: String,
) {
    companion object {
        val english = DownloadCopy(
            saved = { "Saved $it" },
            tooLarge = "This file is larger than 1 MB, so it can't be saved.",
            invalidData = "This data can't be saved as a file.",
            saveFailed = "The file couldn't be saved. Try again.",
        )
        val chinese = DownloadCopy(
            saved = { "已保存 $it" },
            tooLarge = "文件超过 1 MB，无法保存。",
            invalidData = "这份数据无法保存为文件。",
            saveFailed = "文件没有保存成功，请重试。",
        )

        fun of(language: String?): DownloadCopy = if (isChineseLanguage(language)) chinese else english
    }
}

/**
 * `LPDownload_Default`: a button, drawn as `LPButton_Default` with the `ink` intent and a leading
 * `download` icon, that saves the value at `data` as a CSV or JSON file through the Host's
 * [LittlePressFileSaver] ([StaticRenderContext.saveFile]). Without a saver nothing is drawn.
 *
 * The button is disabled while the answer streams and ignores taps while a save is under way.
 * A saved file is announced politely; a cancelled save goes back to idle with no message; a
 * refused export or a failed save shows its reason under the button, announced politely and
 * cleared by the next tap. Messages never include the data, only the file name.
 * The bytes are `DownloadExport`'s, written off the main thread.
 */
@Composable
internal fun DownloadButton(node: StaticNode, modifier: Modifier, context: StaticRenderContext) {
    val saver = context.saveFile ?: return
    val p = node.props
    val format = DownloadFormat.of(p.string("format")) ?: return
    val label = p.text("label")?.takeIf { it.isNotBlank() } ?: return
    val colors = LocalLittlePressColors.current
    val copy = DownloadCopy.of(staticSurfaceLanguage(context.rendererHints))
    val scope = rememberCoroutineScope()
    var saving by remember(node.id) { mutableStateOf(false) }
    var error by remember(node.id) { mutableStateOf<String?>(null) }
    var announcement by remember(node.id) { mutableStateOf<String?>(null) }
    val streaming = context.answerStreaming
    val enabled = context.interactive && !streaming && !saving
    val foreground = colors.actionText
    val shape = RoundedCornerShape(StaticControlMetrics.radius)

    fun save() {
        if (saving || streaming) return
        saving = true
        error = null
        announcement = null
        val data = p["data"]
        // A column name that is not a string leaves no usable columns, so objects are refused.
        val columns = (p["columns"] as? JsonArray)?.map { (it as? JsonPrimitive)?.takeIf { cell -> cell.isString }?.content }
            ?.let { names -> if (names.any { it == null }) emptyList() else names.filterNotNull() }
        val name = DownloadExport.filename(p.text("filename").orEmpty(), format)
        scope.launch {
            try {
                val export = withContext(Dispatchers.Default) { DownloadExport.export(data, format, columns) }
                when (export) {
                    is DownloadExportResult.Refused -> error = when (export.error) {
                        DownloadError.TooLarge -> copy.tooLarge
                        DownloadError.InvalidData -> copy.invalidData
                    }
                    is DownloadExportResult.Bytes ->
                        if (saver.saveFile(name, format.mime, export.bytes) == LittlePressSaveResult.Saved) announcement = copy.saved(name)
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Throwable) {
                error = copy.saveFailed
            } finally {
                saving = false
            }
        }
    }

    Column(modifier, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Box {
            // Read by screen readers, never drawn; it sits under the button so touch exploration finds the button.
            announcement?.let {
                LpRoleText(it, TypeRole.LabelSmall, 12, Modifier.matchParentSize().drawWithContent {}
                    .semantics { liveRegion = LiveRegionMode.Polite })
            }
            Row(Modifier
                .hostDisabledAlpha(context.interactive, streaming)
                .defaultMinSize(minHeight = StaticControlMetrics.minHeight)
                .clip(shape).background(colors.actionBackground).border(1.dp, colors.actionBackground, shape)
                .then(if (context.interactive) Modifier.clickable(enabled = enabled, role = Role.Button, onClick = ::save) else Modifier)
                .semantics(mergeDescendants = true) {
                    role = Role.Button
                    if (!enabled) disabled()
                    if (!context.interactive) stateDescription = "Read only preview"
                }
                .padding(horizontal = 17.dp, vertical = 11.dp),
                horizontalArrangement = Arrangement.spacedBy(7.dp, Alignment.CenterHorizontally),
                verticalAlignment = Alignment.CenterVertically) {
                foundationIcon("download")?.let { Icon(it, contentDescription = null, modifier = Modifier.size(16.dp), tint = foreground) }
                LpRoleText(label, TypeRole.LabelLarge, 14, Modifier.weight(1f, fill = false), foreground, FontWeight.Medium)
            }
        }
        error?.let { FieldErrorCaption(it) }
    }
}
