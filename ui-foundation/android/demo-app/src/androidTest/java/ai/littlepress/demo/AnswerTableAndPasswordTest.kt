package ai.littlepress.demo

import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.semantics.CollectionInfo
import androidx.compose.ui.semantics.CollectionItemInfo
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/**
 * On a device: a table's section titles and header cells are headings, every cell tells TalkBack
 * its row and column (row spans included), and a password field hides its value until its toggle
 * shows it. Each test also writes a rendering to the app's external files (`table-*.png`,
 * `password-*.png`) to compare with Web and SwiftUI.
 */
@RunWith(AndroidJUnit4::class)
class AnswerTableAndPasswordTest {
    @get:Rule val composeRule = createAndroidComposeRule<ComponentActivity>()

    private fun cell(text: String, extra: String = "") = """{"content":[{"text":"$text"}]$extra}"""

    private fun bundle(components: String, data: String = "{}") = """
        {"surface_id":"answer","catalog":{"id":"catalog"},
         "protocol":{"version":"v1.0","schema":"agent_to_renderer","schema_commit":"05437cb7283a5f6e09eec4c4cd627d3f88072e48","media_type":"application/a2ui+json"},
         "messages":[{"version":"v1.0","createSurface":{"surfaceId":"answer","catalogId":"catalog",
           "components":[{"id":"root","component":"LPStack_Default","children":["t"]},$components],
           "dataModel":$data}}]}
    """.trimIndent()

    // `answer-blocks.json` b13: two sections and a footer.
    private val sections = bundle("""
        {"id":"t","component":"LPTable_Default",
         "columns":[{"align":"start"},{"align":"start"},{"align":"end"},{"align":"end"}],
         "header":[[${cell("门店")},${cell("品类")},${cell("一季度")},${cell("二季度")}]],
         "rows":[[${cell("华东", ",\"colSpan\":4")}],
                 [${cell("上海")},${cell("饮品")},${cell("¥1,200")},${cell("¥1,350")}],
                 [${cell("杭州")},${cell("甜点")},${cell("¥860")},${cell("¥910")}],
                 [${cell("华南", ",\"colSpan\":4")}],
                 [${cell("广州")},${cell("饮品")},${cell("¥980")},${cell("¥1,020")}],
                 [${cell("合计", ",\"colSpan\":2")},{"content":[{"text":"¥3,040","marks":["bold"]}]},${cell("¥3,280")}]],
         "sectionRows":[0,3],"footerRows":1}
    """.trimIndent())

    // `answer-blocks.json` b14: row spans in the header and the body.
    private val rowSpans = bundle("""
        {"id":"t","component":"LPTable_Default",
         "columns":[{"align":"start"},{"align":"start"},{"align":"start"}],
         "header":[[${cell("时间", ",\"rowSpan\":2")},${cell("本周", ",\"colSpan\":2,\"align\":\"center\"")}],
                   [${cell("周一")},${cell("周二")}]],
         "rows":[[${cell("09:00")},${cell("晨会", ",\"rowSpan\":2")},${cell("设计评审")}],
                 [${cell("10:00")},${cell("代码评审")}],
                 [${cell("11:00")},${cell("午餐", ",\"colSpan\":2")}]]}
    """.trimIndent())

    private val password = bundle("""
        {"id":"t","component":"LPInputField_Default","fieldId":"password","value":{"path":"/data/password"},
         "valuePath":"/data/password","inputType":"password","validation":"none","required":true,"label":"Password"}
    """.trimIndent(), """{"data":{"password":"s3cret-word"}}""")

    private fun show(bundle: String) {
        composeRule.setContent { Box(Modifier.padding(16.dp)) { LittlePressWidgetSurface(bundle) } }
        composeRule.waitForIdle()
        Thread.sleep(1_500) // The entrance animation.
    }

    private fun save(name: String) {
        val image = composeRule.onRoot().captureToImage().asAndroidBitmap()
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        File(context.getExternalFilesDir(null), name).outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun itemOf(text: String): CollectionItemInfo? =
        composeRule.onNodeWithText(text).fetchSemanticsNode().config.getOrNull(SemanticsProperties.CollectionItemInfo)

    private fun isHeading(text: String) =
        composeRule.onNodeWithText(text).fetchSemanticsNode().config.contains(SemanticsProperties.Heading)

    private fun assertCell(text: String, row: Int, rowSpan: Int, column: Int, columnSpan: Int) {
        val item = itemOf(text)
        assertNotNull(text, item)
        item!!
        assertEquals(text, listOf(row, rowSpan, column, columnSpan), listOf(item.rowIndex, item.rowSpan, item.columnIndex, item.columnSpan))
    }

    @Test fun sectionTitlesAreHeadingsAndEveryCellKnowsItsPlace() {
        show(sections)
        val table = composeRule.onNode(SemanticsMatcher.keyIsDefined(SemanticsProperties.CollectionInfo)).fetchSemanticsNode()
        val info: CollectionInfo = table.config[SemanticsProperties.CollectionInfo]
        assertEquals(7, info.rowCount)
        assertEquals(4, info.columnCount)
        assertTrue(isHeading("门店"))
        assertTrue(isHeading("华东"))
        assertTrue(isHeading("华南"))
        assertFalse(isHeading("上海"))
        assertFalse(isHeading("合计"))
        assertCell("华东", 1, 1, 0, 4)
        assertCell("杭州", 3, 1, 0, 1)
        assertCell("合计", 6, 1, 0, 2)
        assertCell("¥3,280", 6, 1, 3, 1)
        save("table-sections.png")
    }

    @Test fun rowSpanningCellsKeepTheGridPositions() {
        show(rowSpans)
        assertCell("时间", 0, 2, 0, 1)
        assertCell("本周", 0, 1, 1, 2)
        assertCell("周二", 1, 1, 2, 1)
        assertCell("晨会", 2, 2, 1, 1)
        // The next row starts after the covered column.
        assertCell("10:00", 3, 1, 0, 1)
        assertCell("代码评审", 3, 1, 2, 1)
        assertCell("午餐", 4, 1, 1, 2)
        save("table-rowspan.png")
    }

    @Test fun aPasswordStaysHiddenUntilItsToggleShowsIt() {
        show(password)
        val field = composeRule.onNode(hasSetTextAction())
        fun config() = field.fetchSemanticsNode().config
        assertTrue(config().contains(SemanticsProperties.Password))
        assertFalse(config().getOrNull(SemanticsProperties.EditableText)?.text.orEmpty().contains("s3cret"))
        assertFalse(config().getOrNull(SemanticsProperties.ContentDescription).orEmpty().any { "s3cret" in it })
        save("password-hidden.png")

        composeRule.onNode(hasContentDescription("Show password")).performClick()
        composeRule.waitForIdle()
        composeRule.onNode(hasContentDescription("Hide password")).assertExists()
        // Shown, the dots become the value, but the field stays a password to TalkBack (as an
        // Android EditText's password toggle does), so what is typed is still not read aloud.
        assertTrue(config().contains(SemanticsProperties.Password))
        assertEquals("s3cret-word", config().getOrNull(SemanticsProperties.EditableText)?.text)
        save("password-shown.png")

        composeRule.onNode(hasContentDescription("Hide password")).performClick()
        composeRule.waitForIdle()
        composeRule.onNode(hasContentDescription("Show password")).assertExists()
        assertFalse(config().getOrNull(SemanticsProperties.EditableText)?.text.orEmpty().contains("s3cret"))
    }
}
