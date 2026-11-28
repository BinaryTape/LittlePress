package ai.littlepress.demo

import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Reads the merged semantics tree the platform exposes to TalkBack, in the order a screen reader
 * walks it. The simulator has no spoken-output log, but this tree is what TalkBack receives; a node
 * with no name here is announced as an unlabeled control in every screen reader.
 */
@RunWith(AndroidJUnit4::class)
class WidgetAccessibilityTreeTest {
    @get:Rule
    val composeRule = createAndroidComposeRule<ComponentActivity>()

    private val assets = InstrumentationRegistry.getInstrumentation().targetContext.assets
    private val entries = Json.parseToJsonElement(
        assets.open("presets/index.json").bufferedReader().use { it.readText() },
    ).jsonObject.getValue("entries").jsonArray.map { it.jsonObject }

    @Test
    fun everyPresetExposesANamedControlForEachClickableNode() {
        var selected by mutableStateOf(0)
        composeRule.setContent { LittlePressWidgetSurface(bundleJson = bundleAt(selected)) }

        var clickableAcrossPresets = 0
        entries.indices.forEach { index ->
            composeRule.runOnIdle { selected = index }
            composeRule.waitForIdle()
            val preset = entries[index].getValue("id").jsonPrimitive.content
            val nodes = composeRule.onAllNodes(SemanticsMatcher("any node") { true })
                .fetchSemanticsNodes()
                .sortedWith(compareBy({ it.boundsInRoot.top }, { it.boundsInRoot.left }))

            var clickable = 0
            nodes.forEachIndexed { position, node ->
                val label = node.config.getOrNull(SemanticsProperties.Text)
                    ?.joinToString(" ") { it.text }?.trim().orEmpty()
                    .ifEmpty { node.config.getOrNull(SemanticsProperties.ContentDescription)?.joinToString(" ")?.trim().orEmpty() }
                val role = node.config.getOrNull(SemanticsProperties.Role)?.toString() ?: "-"
                val acts = if (node.config.contains(SemanticsActions.OnClick)) "click" else "-"
                Log.i("A11Y", "$preset #${position + 1} role=$role acts=$acts label=\"$label\"")
                if (acts == "click") {
                    clickable++
                    assertTrue(
                        "$preset: a clickable node at ${node.boundsInRoot} has no name to announce.",
                        label.isNotEmpty(),
                    )
                }
            }
            Log.i("A11Y", "$preset summary: ${nodes.size} nodes, $clickable clickable")
            clickableAcrossPresets += clickable
            assertTrue("$preset rendered no semantics nodes.", nodes.isNotEmpty())
        }
        assertTrue("No preset exposed a clickable control; the walk never reached a button.", clickableAcrossPresets > 0)
    }

    private fun bundleAt(index: Int): String {
        val path = entries[index].getValue("assetPath").toString().trim('"')
        return assets.open(path).bufferedReader().use { it.readText() }
    }
}
