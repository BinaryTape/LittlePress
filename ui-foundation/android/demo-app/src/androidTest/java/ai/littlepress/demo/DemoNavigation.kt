package ai.littlepress.demo

import android.content.Intent
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.test.platform.app.InstrumentationRegistry

private val appContext get() = InstrumentationRegistry.getInstrumentation().targetContext

/** The app opens on Chat; the packaged examples are one step away in the side menu. */
internal fun ComposeTestRule.openExamples() {
    onNodeWithTag("open-menu").performClick()
    onNodeWithTag("menu-examples").performClick()
    waitForIdle()
}

/** Opens [ref] (`answer/mortgage`) the way a person does: the menu, the kind's chip, its group, its row. */
internal fun ComposeTestRule.openExample(ref: String) {
    val example = checkNotNull(ExampleRef.parse(ref)) { "not an example: $ref" }
    openExamples()
    onNodeWithTag("filter-${ExampleFilter.entries.first { it.kind == example.kind }.name.lowercase()}").performClick()
    val list = onNodeWithTag("examples-list")
    if (example.kind == ExampleKind.WIDGET) {
        val index = ExampleIndex.parse(appContext.assets.open("examples/index.json").bufferedReader().use { it.readText() })
        val group = "group-${checkNotNull(index.groupOf(example.id)).id}"
        list.performScrollToNode(hasTestTag(group))
        onNodeWithTag(group).performClick()
    }
    list.performScrollToNode(hasTestTag("example-${example.id}"))
    // A widget worth a picture has a tile above its group's row; either opens it.
    onAllNodesWithTag("example-${example.id}")[0].performClick()
    waitForIdle()
}

/** Opens Generate with Playground from the end of the settings. */
internal fun ComposeTestRule.openStudio() {
    onNodeWithTag("open-menu").performClick()
    onNodeWithTag("open-settings").performClick()
    waitForIdle()
    onNodeWithTag("open-studio").performScrollTo().performClick()
    waitForIdle()
}

/** An answer plays when it opens; when it is through, the top bar offers to play it again. */
internal fun ComposeTestRule.waitForAnswer() =
    waitUntil(timeoutMillis = 30_000) { onAllNodesWithTag("answer-play").fetchSemanticsNodes().isNotEmpty() }

/** Starts the app on [ref], for tests that drive it from outside Compose. */
internal fun exampleIntent(ref: String): Intent = Intent(appContext, MainActivity::class.java).putExtra("example", ref)

/** Whether answers show their revision and length, as Settings → Developer sets it. */
internal fun showGenerationDetails(on: Boolean) {
    DemoPreferences(appContext).showDetails = on
}
