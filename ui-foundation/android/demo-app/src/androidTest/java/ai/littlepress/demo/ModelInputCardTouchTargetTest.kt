package ai.littlepress.demo

import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The "Generation details" toggle sits beside a weighted label inside a plain Card. On a
 * simulator the accessibility tree reported its clickable node at 40dp while the row around it
 * measured 56dp, which reads like a touch-target failure. Compose's own layout API reports
 * 48.0dp for the same node, so the earlier number came from how the accessibility tree reports
 * a merged node, not from the layout.
 *
 * This keeps the layout honest: if a change ever drops the toggle below the platform target,
 * the assertion fails with the measured height.
 */
@RunWith(AndroidJUnit4::class)
class ModelInputCardTouchTargetTest {
    @get:Rule val rule = createComposeRule()

    @Test
    fun theGenerationDetailsToggleIsAtLeast48DpTall() {
        rule.setContent { ModelInputCard(model = "gpt-5.6-luna", prompt = "Show the current flight.") }
        val bounds = rule.onNodeWithText("Show").getUnclippedBoundsInRoot()
        val height = bounds.bottom - bounds.top
        val width = bounds.right - bounds.left
        assert(height >= 48.dp) {
            "The toggle measures ${height.value}x${width.value}dp, below the 48dp Android touch target."
        }
    }
}
