package ai.littlepress.demo

import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import ai.littlepress.sdk.export.ActionOutcome
import ai.littlepress.sdk.export.WidgetAction
import ai.littlepress.sdk.export.WidgetActionHandler
import ai.littlepress.sdk.export.WidgetActionInvocation
import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.click
import androidx.compose.ui.test.performTouchInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage

/**
 * A tap on a whole-answer link on a device: a table link after a spanning cell reaches the Host
 * that takes `openUrl`, and opens through the platform's UriHandler when no Host takes it. The
 * last test writes a rendering of Chinese bold text to the app's files (`answer-cjk-bold.png`), to
 * check the mark with the device's fonts.
 */
@RunWith(AndroidJUnit4::class)
class AnswerLinkTest {
    @get:Rule val composeRule = createAndroidComposeRule<ComponentActivity>()

    private fun link(url: String) = buildJsonObject { put("functionCall", buildJsonObject { put("call", "openUrl"); put("args", buildJsonObject { put("url", url) }) }) }
    private fun span(text: String, vararg marks: String) = buildJsonObject {
        put("text", text)
        if (marks.isNotEmpty()) put("marks", buildJsonArray { marks.forEach { add(it) } })
    }

    private fun bundle(components: JsonArray): String = buildJsonObject {
        put("surface_id", "answer")
        put("catalog", buildJsonObject { put("id", "catalog") })
        put("protocol", buildJsonObject {
            put("version", "v1.0"); put("schema", "agent_to_renderer")
            put("schema_commit", "05437cb7283a5f6e09eec4c4cd627d3f88072e48")
            put("media_type", "application/a2ui+json")
        })
        put("messages", buildJsonArray { add(buildJsonObject {
            put("version", "v1.0")
            put("createSurface", buildJsonObject {
                put("surfaceId", "answer"); put("catalogId", "catalog")
                put("components", components)
                put("dataModel", buildJsonObject {})
            })
        }) })
    }.toString()

    private val tableWithLink = bundle(buildJsonArray {
        add(buildJsonObject { put("id", "root"); put("component", "LPStack_Default"); put("children", buildJsonArray { add("t") }) })
        add(buildJsonObject {
            put("id", "t"); put("component", "LPTable_Default")
            put("columns", buildJsonArray { repeat(3) { add(buildJsonObject { put("align", "start") }) } })
            put("rows", buildJsonArray { add(buildJsonArray {
                add(buildJsonObject { put("content", buildJsonArray { add(span("A wide note")) }); put("colSpan", 2) })
                add(buildJsonObject { put("content", buildJsonArray { add(buildJsonObject { put("text", "Terms"); put("action", link("https://example.com/terms")) }) }) })
            }) })
        })
    })

    private class OpenUrlHost : WidgetActionHandler {
        val urls = mutableListOf<String?>()
        override fun canHandle(action: WidgetAction) = action.name == "openUrl"
        override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> {
            urls += (invocation.action.payload["url"] as? JsonPrimitive)?.content
            return CompletableFuture.completedFuture(ActionOutcome.Succeeded("Opened."))
        }
    }

    /** The cell's text spans the cell, so the tap lands on the word itself, near the text's start. */
    private fun tapStartOf(text: String) {
        composeRule.onNodeWithText(text).performTouchInput { click(androidx.compose.ui.geometry.Offset(12f, centerY)) }
    }

    @Test fun aLinkAfterASpanningCellReachesTheHost() {
        val host = OpenUrlHost()
        composeRule.setContent { LittlePressWidgetSurface(tableWithLink, actionHandler = host) }
        composeRule.waitForIdle()
        tapStartOf("Terms")
        composeRule.waitUntil(5_000) { host.urls.isNotEmpty() }
        assertEquals(listOf("https://example.com/terms"), host.urls)
    }

    @Test fun aLinkNoHostTakesOpensThroughThePlatform() {
        val opened = mutableListOf<String>()
        val uriHandler = object : UriHandler { override fun openUri(uri: String) { opened += uri } }
        composeRule.setContent {
            CompositionLocalProvider(LocalUriHandler provides uriHandler) { LittlePressWidgetSurface(tableWithLink) }
        }
        composeRule.waitForIdle()
        tapStartOf("Terms")
        composeRule.waitUntil(5_000) { opened.isNotEmpty() }
        assertEquals(listOf("https://example.com/terms"), opened)
    }

    @Test fun chineseBoldIsDrawnWithTheDeviceFonts() {
        val answer = bundle(buildJsonArray {
            add(buildJsonObject { put("id", "root"); put("component", "LPStack_Default"); put("children", buildJsonArray { add("h"); add("p") }) })
            add(buildJsonObject { put("id", "h"); put("component", "LPRichText_Default"); put("role", "heading"); put("content", buildJsonArray { add(span("三种还款方式怎么选")) }) })
            add(buildJsonObject { put("id", "p"); put("component", "LPRichText_Default"); put("role", "body"); put("content", buildJsonArray {
                add(span("等额本息", "bold")); add(span("：每月还款额固定。")); add(span("等额本金", "bold")); add(span("：月供逐月减少。"))
            }) })
        })
        composeRule.setContent { LittlePressWidgetSurface(answer) }
        composeRule.waitForIdle()
        Thread.sleep(1_500) // The entrance animation.
        val image = composeRule.onRoot().captureToImage().asAndroidBitmap()
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        File(context.getExternalFilesDir(null), "answer-cjk-bold.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
