package ai.littlepress.preview

import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import ai.littlepress.sdk.export.ActionOutcome
import ai.littlepress.sdk.export.WidgetAction
import ai.littlepress.sdk.export.WidgetActionHandler
import ai.littlepress.sdk.export.WidgetActionInvocation
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.ui.ImageComposeScene
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.Density
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.jetbrains.skia.EncodedImageFormat
import java.io.File
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import kotlin.test.Test
import kotlin.test.assertTrue

class FileListPreviewTest {
    @Test
    fun rendersFileListSurfaceAndCapturesOptionalScreenshot() {
        val fixtureFile = File("../../ui-foundation/surface/contracts/fixtures/renderer/file-list.json")
        assertTrue(fixtureFile.isFile, "Missing fixture at ${fixtureFile.absolutePath}")
        val fixture = Json.parseToJsonElement(fixtureFile.readText()).jsonObject
        val msgs = fixture.getValue("messages").jsonArray
        val surfaceId = msgs[0].jsonObject.getValue("createSurface").jsonObject.getValue("surfaceId").jsonPrimitive.content
        val answerState = msgs[1].jsonObject.getValue("updateDataModel").jsonObject.getValue("value").jsonPrimitive.content
        val files = msgs[2].jsonObject.getValue("updateDataModel").jsonObject.getValue("value").jsonArray
        val components = msgs[3].jsonObject.getValue("updateComponents").jsonObject.getValue("components").jsonArray

        val bundleJson = buildJsonObject {
            put("surface_id", surfaceId)
            put("catalog", buildJsonObject { put("id", "https://littlepress.dev/catalogs/base/v1") })
            put(
                "protocol",
                buildJsonObject {
                    put("version", "v1.0")
                    put("schema", "agent_to_renderer")
                    put("schema_commit", "05437cb7283a5f6e09eec4c4cd627d3f88072e48")
                    put("media_type", "application/a2ui+json")
                },
            )
            put(
                "messages",
                JsonArray(
                    listOf(
                        buildJsonObject {
                            put("version", "v1.0")
                            put(
                                "createSurface",
                                buildJsonObject {
                                    put("surfaceId", surfaceId)
                                    put("catalogId", "https://littlepress.dev/catalogs/base/v1")
                                    put("components", components)
                                    put(
                                        "dataModel",
                                        buildJsonObject {
                                            put("runtimeState", buildJsonObject { put("answerState", answerState) })
                                            put("data", buildJsonObject { put("files", files) })
                                        },
                                    )
                                },
                            )
                        },
                    ),
                ),
            )
        }.toString()

        val hostHandler = object : WidgetActionHandler {
            override fun canHandle(action: WidgetAction): Boolean = action.name == "openFile" || action.name == "openUrl"
            override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> =
                CompletableFuture.completedFuture(ActionOutcome.Succeeded("ok"))
        }

        val scene = ImageComposeScene(width = 780, height = 1220, density = Density(2f)) {
            LittlePressWidgetSurface(
                bundleJson = bundleJson,
                modifier = Modifier.fillMaxWidth(),
                actionHandler = hostHandler,
            )
        }
        try {
            repeat(12) { scene.render((it + 1) * 60_000_000L).close() }
            val image = scene.render(1_000_000_000L)
            val png = requireNotNull(image.encodeToData(EncodedImageFormat.PNG)).bytes
            image.close()
            assertTrue(png.size > 10_000, "Expected non-trivial Compose PNG, got ${png.size} bytes")
            System.getenv("LITTLEPRESS_FILE_LIST_SCREENSHOT")?.takeIf { it.isNotBlank() }?.let { outPath ->
                val out = File(outPath)
                out.parentFile?.mkdirs()
                out.writeBytes(png)
            }
        } finally {
            scene.close()
        }
    }
}
