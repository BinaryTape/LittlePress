package ai.littlepress.demo

import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import ai.littlepress.sdk.compose.a2ui.WidgetImageLoader
import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.width
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.delay
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class WidgetImageLoadingTest {
    @get:Rule val composeRule = createAndroidComposeRule<ComponentActivity>()

    private fun bundle(url: String): String = buildJsonObject {
        put("surface_id", "photos")
        put("catalog", buildJsonObject { put("id", "catalog") })
        put("protocol", buildJsonObject {
            put("version", "v1.0"); put("schema", "agent_to_renderer")
            put("schema_commit", "05437cb7283a5f6e09eec4c4cd627d3f88072e48")
            put("media_type", "application/a2ui+json")
        })
        put("messages", buildJsonArray { add(buildJsonObject {
            put("version", "v1.0")
            put("createSurface", buildJsonObject {
                put("surfaceId", "photos"); put("catalogId", "catalog")
                put("components", buildJsonArray { add(buildJsonObject {
                    put("id", "root"); put("component", "LPImage_Default")
                    put("source", url); put("ratio", "wide"); put("alt", "Room")
                }) })
                put("dataModel", buildJsonObject {})
            })
        }) })
    }.toString()

    @Test fun hostImagesWinAndFailedURLsKeepTheFallback() {
        val supplied = Bitmap.createBitmap(32, 32, Bitmap.Config.ARGB_8888).asImageBitmap()
        val calls = mutableListOf<Triple<String, Int, Int>>()
        val loader = WidgetImageLoader { url, w, h ->
            calls.add(Triple(url, w, h)); delay(20)
            if (url.endsWith("room.webp")) supplied else null
        }
        val url = "https://example.com/room.webp"
        var current by mutableStateOf(url)
        var preloaded by mutableStateOf(mapOf(url to supplied))
        composeRule.setContent { LittlePressWidgetSurface(bundle(current), images = preloaded, imageLoader = loader) }
        composeRule.waitForIdle()
        composeRule.onNodeWithText("Image unavailable", substring = true).assertDoesNotExist()
        assertTrue("A Host-supplied image must not download", calls.isEmpty())
        composeRule.runOnIdle { preloaded = emptyMap() }
        composeRule.waitUntil(5_000) { calls.isNotEmpty() }
        composeRule.waitUntil(5_000) { composeRule.onAllNodesWithText("Image unavailable", substring = true).fetchSemanticsNodes().isEmpty() }
        assertEquals(url, calls.single().first)
        assertTrue("Loader receives measured physical pixels", calls.single().second > 0 && calls.single().third > 0)
        composeRule.onNodeWithText("Image unavailable", substring = true).assertDoesNotExist()
        composeRule.runOnIdle { current = "https://example.com/missing.webp" }
        composeRule.waitUntil(5_000) { calls.size == 2 && composeRule.onAllNodesWithText("Image unavailable: Room").fetchSemanticsNodes().isNotEmpty() }
        composeRule.onNodeWithText("Image unavailable: Room").assertExists()
    }
    @Test fun loadingDoesNotShowAFailure() {
        var started = false
        val loader = WidgetImageLoader { _, _, _ -> started = true; delay(2_000); null }
        composeRule.setContent { LittlePressWidgetSurface(bundle("https://example.com/slow.webp"), imageLoader = loader) }
        composeRule.waitUntil(5_000) { started }
        composeRule.onNodeWithText("Image unavailable", substring = true).assertDoesNotExist()
    }

    @Test fun resizingKeepsTheLoadedImageWhileTheNewSizeLoads() {
        val photo = Bitmap.createBitmap(32, 32, Bitmap.Config.ARGB_8888).asImageBitmap()
        var calls = 0
        val loader = WidgetImageLoader { _, _, _ -> calls++; delay(if (calls == 1) 20 else 2_000); photo }
        var width by mutableStateOf(300)
        composeRule.setContent {
            LittlePressWidgetSurface(bundle("https://example.com/room.webp"), modifier = Modifier.width(width.dp), imageLoader = loader)
        }
        composeRule.waitUntil(5_000) { composeRule.onAllNodesWithContentDescription("Room").fetchSemanticsNodes().isNotEmpty() && calls > 0 }
        composeRule.onNodeWithContentDescription("Room").assertExists()
        composeRule.runOnIdle { width = 200 }
        composeRule.waitUntil(5_000) { calls > 1 }
        composeRule.onNodeWithText("Image unavailable", substring = true).assertDoesNotExist()
        composeRule.onNodeWithContentDescription("Room").assertExists()
    }

}
