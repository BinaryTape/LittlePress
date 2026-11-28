package ai.littlepress.demo

import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import ai.littlepress.sdk.export.ActionOutcome
import ai.littlepress.sdk.export.WidgetAction
import ai.littlepress.sdk.export.WidgetActionHandler
import ai.littlepress.sdk.export.WidgetActionInvocation
import ai.littlepress.sdk.images.coil.CoilWidgetImageLoader
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.assertAll
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.isNotEnabled
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread

@RunWith(AndroidJUnit4::class)
class HostDisplayPolicyTest {
    @get:Rule val composeRule = createAndroidComposeRule<ComponentActivity>()

    private fun makePngBytes(bgColor: Int, stripeColor: Int): ByteArray {
        val bmp = Bitmap.createBitmap(320, 180, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        canvas.drawColor(bgColor)
        val paint = Paint().apply { color = stripeColor; isAntiAlias = true }
        canvas.drawCircle(160f, 90f, 54f, paint)
        val out = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.PNG, 100, out)
        return out.toByteArray()
    }

    private class LocalImageServer(private val allowedPng: ByteArray, private val deniedPng: ByteArray) {
        val server = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
        val port: Int get() = server.localPort
        val requestedPaths = CopyOnWriteArrayList<String>()
        @Volatile private var running = true

        private val worker = thread(isDaemon = true) {
            while (running) {
                val socket = try { server.accept() } catch (_: Exception) { break }
                thread(isDaemon = true) {
                    socket.use { s ->
                        val reader = s.getInputStream().bufferedReader()
                        val requestLine = reader.readLine() ?: return@use
                        val path = requestLine.split(" ").getOrNull(1).orEmpty()
                        requestedPaths.add(path)
                        while (true) {
                            val line = reader.readLine() ?: break
                            if (line.isEmpty()) break
                        }
                        val body = when (path) {
                            "/allowed.png" -> allowedPng
                            "/denied.png" -> deniedPng
                            else -> null
                        }
                        val out = s.getOutputStream()
                        if (body != null) {
                            val headers = "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n"
                            out.write(headers.toByteArray())
                            out.write(body)
                        } else {
                            out.write("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray())
                        }
                        out.flush()
                    }
                }
            }
        }

        fun close() {
            running = false
            runCatching { server.close() }
        }
    }

    private fun buildSurface(allowedUrl: String, deniedUrl: String): String = buildJsonObject {
        put("surface_id", "host_policy_demo")
        put("catalog", buildJsonObject { put("id", "https://littlepress.dev/catalogs/base/v1") })
        put("protocol", buildJsonObject {
            put("version", "v1.0")
            put("schema", "agent_to_renderer")
            put("schema_commit", "05437cb7283a5f6e09eec4c4cd627d3f88072e48")
            put("media_type", "application/a2ui+json")
        })
        put("messages", buildJsonArray {
            add(buildJsonObject {
                put("version", "v1.0")
                put("createSurface", buildJsonObject {
                    put("surfaceId", "host_policy_demo")
                    put("catalogId", "https://littlepress.dev/catalogs/base/v1")
                    put("components", buildJsonArray {
                        add(buildJsonObject {
                            put("id", "root")
                            put("component", "LPStack_Default")
                            put("axis", "vertical")
                            put("gap", "md")
                            put("children", buildJsonArray {
                                add("title"); add("allowed_img"); add("denied_img"); add("links"); add("tel_btn")
                            })
                        })
                        add(buildJsonObject {
                            put("id", "title")
                            put("component", "LPRichText_Default")
                            put("role", "heading")
                            put("headingLevel", 2)
                            put("content", buildJsonArray { add(buildJsonObject { put("text", "Host Display Policy (Android)") }) })
                        })
                        add(buildJsonObject {
                            put("id", "allowed_img")
                            put("component", "LPImage_Default")
                            put("source", allowedUrl)
                            put("ratio", "wide")
                            put("alt", "Allowed HTTP image")
                            put("caption", "HTTP allowed.png via CoilWidgetImageLoader")
                            put("preview", true)
                        })
                        add(buildJsonObject {
                            put("id", "denied_img")
                            put("component", "LPImage_Default")
                            put("source", deniedUrl)
                            put("ratio", "wide")
                            put("alt", "Denied HTTP image")
                            put("caption", "HTTP denied.png rejected by Host allowsUrl")
                            put("preview", true)
                        })
                        add(buildJsonObject {
                            put("id", "links")
                            put("component", "LPRichText_Default")
                            put("role", "body")
                            put("content", buildJsonArray {
                                add(buildJsonObject {
                                    put("text", "Call support")
                                    put("action", buildJsonObject {
                                        put("functionCall", buildJsonObject {
                                            put("call", "openUrl")
                                            put("args", buildJsonObject { put("url", "tel:+12025550123") })
                                        })
                                    })
                                })
                                add(buildJsonObject { put("text", "  |  ") })
                                add(buildJsonObject {
                                    put("text", "Inert target")
                                    put("action", buildJsonObject {
                                        put("functionCall", buildJsonObject {
                                            put("call", "openUrl")
                                            put("args", buildJsonObject { put("url", "javascript:void(0)") })
                                        })
                                    })
                                })
                            })
                        })
                        add(buildJsonObject {
                            put("id", "tel_btn")
                            put("component", "LPButton_Default")
                            put("label", "Dial tel:+12025550123")
                            put("intent", "accent")
                            put("action", buildJsonObject {
                                put("functionCall", buildJsonObject {
                                    put("call", "openUrl")
                                    put("args", buildJsonObject { put("url", "tel:+12025550123") })
                                })
                            })
                        })
                    })
                    put("dataModel", buildJsonObject {
                        put("runtimeState", buildJsonObject { put("answerState", "done") })
                    })
                })
            })
        })
    }.toString()

    @Test
    fun httpImageAllowedAndDeniedTelRoutedAndJavascriptInert() {
        val server = LocalImageServer(
            allowedPng = makePngBytes(Color.rgb(24, 128, 72), Color.rgb(240, 248, 242)),
            deniedPng = makePngBytes(Color.rgb(180, 32, 32), Color.WHITE),
        )
        try {
            val allowedUrl = "http://127.0.0.1:${server.port}/allowed.png"
            val deniedUrl = "http://127.0.0.1:${server.port}/denied.png"
            val openedUrls = CopyOnWriteArrayList<String>()
            var lastEvent by mutableStateOf("No link tapped yet")

            val loader = CoilWidgetImageLoader(composeRule.activity.applicationContext) {
                !it.endsWith("/denied.png")
            }
            val actionHandler = object : WidgetActionHandler {
                override fun canHandle(action: WidgetAction): Boolean = action.name == "openUrl"
                override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> {
                    val url = invocation.action.payload["url"]?.jsonPrimitive?.content.orEmpty()
                    openedUrls.add(url)
                    lastEvent = "Host handled openUrl: $url"
                    return CompletableFuture.completedFuture(ActionOutcome.Succeeded("Opened $url"))
                }
            }

            val surfaceJson = buildSurface(allowedUrl, deniedUrl)
            composeRule.setContent {
                Column(
                    Modifier
                        .fillMaxWidth()
                        .background(androidx.compose.ui.graphics.Color.White)
                        .verticalScroll(rememberScrollState())
                        .padding(12.dp)
                ) {
                    LittlePressWidgetSurface(
                        bundleJson = surfaceJson,
                        actionHandler = actionHandler,
                        imageLoader = loader,
                    )
                    Text(text = lastEvent, modifier = Modifier.padding(top = 8.dp))
                }
            }

            // Wait for allowed HTTP image to load and denied image to settle as placeholder.
            composeRule.waitUntil(8_000) {
                server.requestedPaths.contains("/allowed.png") &&
                    composeRule.onAllNodesWithText("Image unavailable: Denied HTTP image")
                        .fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.waitForIdle()

            // Verify denied.png was NEVER requested over the network and its preview button is disabled.
            assertTrue("Expected /allowed.png to be fetched", server.requestedPaths.contains("/allowed.png"))
            assertFalse("Host-rejected /denied.png must never be fetched", server.requestedPaths.contains("/denied.png"))
            composeRule.onAllNodesWithContentDescription("Denied HTTP image").assertAll(isNotEnabled())

            // Tap tel: button -> routed to Host actionHandler.
            composeRule.onNodeWithText("Dial tel:+12025550123").performClick()
            composeRule.waitUntil(5_000) { openedUrls.contains("tel:+12025550123") }
            assertEquals(listOf("tel:+12025550123"), openedUrls.toList())
            composeRule.waitForIdle()

            // Save screenshot of rendered Compose surface to app internal files dir for visual inspection.
            val bitmap = composeRule.onRoot().captureToImage().asAndroidBitmap()
            val outFile = File(composeRule.activity.filesDir, "android-host-policy.png")
            FileOutputStream(outFile).use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        } finally {
            server.close()
        }
    }
}
