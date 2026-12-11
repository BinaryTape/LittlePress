package ai.littlepress.demo

import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** A `host:` node the app has no renderer for draws its declared text, as Web does. */
@RunWith(AndroidJUnit4::class)
class HostComponentFallbackTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private fun bundle(strategy: String) = """{"surface_id":"test","catalog":{"id":"base"},
      "protocol":{"version":"v1.0","schema":"agent_to_renderer","schema_commit":"05437cb7283a5f6e09eec4c4cd627d3f88072e48","media_type":"application/a2ui+json"},
      "messages":[{"version":"v1.0","createSurface":{"surfaceId":"test","catalogId":"base","components":[
        {"id":"root","component":"lp.stack","children":["title","host"]},
        {"id":"title","component":"lp.text","role":"title","text":"Tea set"},
        {"id":"host","component":"host:acme.sku-group-buy","props":{"title":"Tea set"},
         "fallback":{"strategy":"$strategy","text":"Open the app to join this group-buy offer."},
         "accessibility":{"label":"Join the Tea set group buy, 3 of 5 joined"}}],
       "dataModel":{"data":{}}}}]}"""

    @Test fun theFallbackIsReadAsItsOwnTextNotAsTheComponentsLabel() {
        rule.setContent { LittlePressWidgetSurface(bundleJson = bundle("replace_with_text")) }

        rule.onNodeWithText("Open the app to join this group-buy offer.").assertIsDisplayed()
        rule.onNodeWithContentDescription("Join the Tea set group buy, 3 of 5 joined").assertDoesNotExist()
    }

    @Test fun aRenderDegradedHostNodeDrawsNothing() {
        rule.setContent { LittlePressWidgetSurface(bundleJson = bundle("render_degraded")) }

        rule.onNodeWithText("Tea set").assertIsDisplayed()
        rule.onNodeWithText("Open the app to join this group-buy offer.").assertDoesNotExist()
        rule.onNodeWithText("Unsupported component", substring = true).assertDoesNotExist()
    }
}
