package ai.littlepress.demo

import ai.littlepress.sdk.compose.a2ui.HostComponentRenderer
import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import ai.littlepress.sdk.compose.a2ui.hostComponents
import ai.littlepress.sdk.export.ActionOutcome
import ai.littlepress.sdk.export.WidgetAction
import ai.littlepress.sdk.export.WidgetActionHandler
import ai.littlepress.sdk.export.WidgetActionInvocation
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** The Host draws its own `host:` component inside a Widget (the node of `host-component.json`). */
@RunWith(AndroidJUnit4::class)
class HostComponentRegistrationTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private val bundle = """{"surface_id":"test","catalog":{"id":"base"},
      "protocol":{"version":"v1.0","schema":"agent_to_renderer","schema_commit":"05437cb7283a5f6e09eec4c4cd627d3f88072e48","media_type":"application/a2ui+json"},
      "messages":[{"version":"v1.0","createSurface":{"surfaceId":"test","catalogId":"base","components":[
        {"id":"root","component":"lp.stack","children":["title","host"]},
        {"id":"title","component":"lp.text","role":"title","text":{"path":"/data/v0"}},
        {"id":"host","component":"host:acme.sku-group-buy",
         "props":{"title":{"path":"/data/v0"},"joined":{"path":"/data/v2"},"target":{"path":"/data/v3"}},
         "fallback":{"strategy":"replace_with_text","text":"Open the app to join this group-buy offer."},
         "actions":{"group_buy.join":{"event":{"name":"group_buy.join","context":{"sku_id":{"path":"/data/v4"},
           "_littlepress":{"handler":"host","risk":"medium","loadingBehavior":"component","invokesModel":false}}}}},
         "accessibility":{"label":"Group buy"}}],
       "dataModel":{"data":{"v0":"Tea set","v2":3,"v3":5,"v4":"SKU-1"}}}}]}"""

    private val groupBuy: HostComponentRenderer = { host, modifier ->
        Column(modifier.semantics { host.accessibilityLabel?.let { contentDescription = it } }) {
            val joined = host.props.getValue("joined").jsonPrimitive.content
            val target = host.props.getValue("target").jsonPrimitive.content
            Text("${host.props.getValue("title").jsonPrimitive.content}: $joined of $target joined")
            host.actions["group_buy.join"]?.let { join ->
                Button(onClick = { join() }, enabled = join.enabled) { Text(if (join.pending) "Joining" else "Join group") }
            }
        }
    }

    @Test fun aRegisteredComponentDrawsAndItsButtonSendsTheAction() {
        val sent = mutableListOf<WidgetAction>()
        rule.setContent {
            LittlePressWidgetSurface(
                bundleJson = bundle,
                extensions = listOf(hostComponents(mapOf("host:acme.sku-group-buy" to groupBuy))),
                actionHandler = object : WidgetActionHandler {
                    override fun canHandle(action: WidgetAction) = true
                    override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> {
                        sent += invocation.action
                        return CompletableFuture.completedFuture(ActionOutcome.Succeeded("Joined"))
                    }
                },
            )
        }

        rule.onNodeWithText("Tea set: 3 of 5 joined").assertIsDisplayed()
        rule.onNodeWithContentDescription("Group buy").assertIsDisplayed()
        rule.onNodeWithText("Join group").performClick()
        rule.runOnIdle {
            assertEquals(listOf("group_buy.join"), sent.map { it.name })
            assertEquals("SKU-1", sent.single().payload.getValue("sku_id").jsonPrimitive.content)
        }
        rule.onNodeWithText("Joined").assertExists()
    }

    @Test fun whileTheActionRunsTheHostsButtonIsPendingAndDisabled() {
        val running = CompletableFuture<ActionOutcome>()
        rule.setContent {
            LittlePressWidgetSurface(
                bundleJson = bundle,
                extensions = listOf(hostComponents(mapOf("host:acme.sku-group-buy" to groupBuy))),
                actionHandler = object : WidgetActionHandler {
                    override fun canHandle(action: WidgetAction) = true
                    override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> = running
                },
            )
        }

        rule.onNodeWithText("Join group").performClick()

        rule.onNodeWithText("Joining").assertIsNotEnabled()
        rule.runOnIdle { running.complete(ActionOutcome.Succeeded("Joined")) }
        rule.onNodeWithText("Joined").assertExists()
    }

    @Test fun anUnregisteredComponentDrawsItsDeclaredFallback() {
        rule.setContent { LittlePressWidgetSurface(bundleJson = bundle) }

        rule.onNodeWithText("Open the app to join this group-buy offer.").assertIsDisplayed()
        rule.onNodeWithText("Join group").assertDoesNotExist()
    }
}
