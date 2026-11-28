package ai.littlepress.preview

import ai.littlepress.sdk.compose.a2ui.LittlePressWidgetSurface
import ai.littlepress.sdk.compose.a2ui.MapAdapterState
import ai.littlepress.sdk.compose.a2ui.WidgetThemeMode
import ai.littlepress.sdk.export.ActionOutcome
import ai.littlepress.sdk.export.WidgetAction
import ai.littlepress.sdk.export.WidgetActionHandler
import ai.littlepress.sdk.export.WidgetActionInvocation
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.ui.ImageComposeScene
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import java.io.File
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.jetbrains.skia.EncodedImageFormat

class MapWidgetPreviewTest {
    private val fixtureFile: File
        get() {
            var dir: File? = File(System.getProperty("user.dir")).absoluteFile
            while (dir != null) {
                val candidate = File(dir, "ui-foundation/surface/contracts/fixtures/renderer/map-widget.json")
                if (candidate.exists()) return candidate
                dir = dir.parentFile
            }
            error("Unable to locate ui-foundation/surface/contracts/fixtures/renderer/map-widget.json")
        }

    private fun bundleWithPlaces(places: JsonArray, answerState: String = "done"): String = buildJsonObject {
        put("surface_id", "map_compose_test")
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
                    put("surfaceId", "map_compose_test")
                    put("catalogId", "https://littlepress.dev/catalogs/base/v1")
                    put("dataModel", buildJsonObject {
                        put("runtimeState", buildJsonObject { put("answerState", answerState) })
                        put("data", buildJsonObject { put("places", places) })
                    })
                    put("components", buildJsonArray {
                        add(buildJsonObject {
                            put("id", "root")
                            put("component", "LPStack_Default")
                            put("axis", "vertical")
                            put("gap", "md")
                            put("children", JsonArray(listOf(JsonPrimitive("intro"), JsonPrimitive("trip-map"))))
                        })
                        add(buildJsonObject {
                            put("id", "intro")
                            put("component", "LPRichText_Default")
                            put("role", "heading")
                            put("headingLevel", 2)
                            put("content", buildJsonArray {
                                add(buildJsonObject { put("text", "Kyoto 2-Day Itinerary") })
                            })
                        })
                        add(buildJsonObject {
                            put("id", "trip-map")
                            put("component", "LPMap_Default")
                            put("title", "Planned stops")
                            put("caption", "Day-grouped stops with Host-supplied links where available.")
                            put("connectRoute", true)
                            put("places", buildJsonObject { put("path", "/data/places") })
                        })
                    })
                })
            })
        })
    }.toString()

    private fun fixturePlaces(): JsonArray =
        Json.parseToJsonElement(fixtureFile.readText()).jsonObject["places"]!!.jsonArray

    @OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
    private fun allNodes(scene: ImageComposeScene): List<SemanticsNode> {
        val out = mutableListOf<SemanticsNode>()
        fun walk(node: SemanticsNode) {
            out.add(node)
            node.children.forEach(::walk)
        }
        scene.semanticsOwners.forEach { walk(it.unmergedRootSemanticsNode) }
        return out
    }

    private fun findByDesc(scene: ImageComposeScene, desc: String): SemanticsNode? =
        allNodes(scene).firstOrNull { node ->
            node.config.getOrNull(SemanticsProperties.ContentDescription)?.contains(desc) == true
        }

    private fun findByText(scene: ImageComposeScene, text: String): SemanticsNode? =
        allNodes(scene).firstOrNull { node ->
            node.config.getOrNull(SemanticsProperties.Text)?.any { it.text == text } == true
        }

    private fun invokeClick(node: SemanticsNode) {
        val action = node.config.getOrNull(SemanticsActions.OnClick)
        assertNotNull(action, "Expected clickable semantics action on node")
        action.action?.invoke()
    }

    @OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
    @Test
    fun defaultListGroupsByDayRoutesOpenUrlAndCapturesScreenshot() {
        val openedUrls = mutableListOf<String>()
        val handler = object : WidgetActionHandler {
            override fun canHandle(action: WidgetAction): Boolean = action.name == "openUrl"
            override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> {
                val url = (invocation.action.payload["url"] as? JsonPrimitive)?.content
                if (url != null) openedUrls.add(url)
                return CompletableFuture.completedFuture(ActionOutcome.Succeeded("Opened"))
            }
        }
        val bundle = bundleWithPlaces(fixturePlaces())
        val scene = ImageComposeScene(width = 820, height = 1280, density = Density(2f)) {
            Box(Modifier.fillMaxSize().background(Color(0xFFF4F4F5))) {
                LittlePressWidgetSurface(
                    bundleJson = bundle,
                    themeMode = WidgetThemeMode.Light,
                    actionHandler = handler,
                )
            }
        }
        try {
            repeat(10) { scene.render((it + 1) * 60_000_000L).close() }
            assertNotNull(findByText(scene, "Day 1"))
            assertNotNull(findByText(scene, "Day 2"))
            assertNotNull(findByText(scene, "Kyoto Station"))
            assertNotNull(findByText(scene, "Kiyomizu-dera"))
            assertNotNull(findByText(scene, "Kinkaku-ji"))

            // Open button exists ONLY for places with Host url (3 of 5).
            assertNotNull(findByDesc(scene, "Open Kyoto Station"))
            assertNotNull(findByDesc(scene, "Open Fushimi Inari Taisha"))
            assertNull(findByDesc(scene, "Open Kiyomizu-dera"))
            assertNotNull(findByDesc(scene, "Open Arashiyama Bamboo Grove"))
            assertNull(findByDesc(scene, "Open Kinkaku-ji"))

            // Select Fushimi Inari Taisha so selection state is verified and visible in screenshot.
            val fushimiRow = findByDesc(scene, "Fushimi Inari Taisha")
            assertNotNull(fushimiRow)
            invokeClick(fushimiRow)
            repeat(4) { scene.render((11 + it) * 60_000_000L).close() }
            val image = scene.render(1_000_000_000L)
            val updatedRow = findByDesc(scene, "Fushimi Inari Taisha")
            assertEquals(true, updatedRow?.config?.getOrNull(SemanticsProperties.Selected))

            // Open dispatches to Host openUrl.
            val openKyoto = findByDesc(scene, "Open Kyoto Station")
            assertNotNull(openKyoto)
            invokeClick(openKyoto)
            scene.render(1_100_000_000L).close()
            assertEquals(listOf("https://example.com/places/kyoto-station"), openedUrls)

            val shotDir = System.getenv("LP_MAP_SCREENSHOT_DIR")
            if (!shotDir.isNullOrBlank()) {
                val out = File(shotDir, "compose-map-default.png")
                out.parentFile?.mkdirs()
                val png = image.encodeToData(EncodedImageFormat.PNG)?.bytes
                assertNotNull(png)
                out.writeBytes(png)
            }
            image.close()
        } finally {
            scene.close()
        }
    }

    @OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
    @Test
    fun adapterSyncsSelectionFallsBackOnFailureAndSkipsStreamingOrOffline() {
        val places = fixturePlaces()
        val bundleDone = bundleWithPlaces(places, answerState = "done")
        val bundleStreaming = bundleWithPlaces(places, answerState = "streaming")

        // 1. Streaming must NOT mount adapter.
        val streamingMounts = AtomicInteger(0)
        val streamingScene = ImageComposeScene(width = 820, height = 1400, density = Density(2f)) {
            LittlePressWidgetSurface(
                bundleJson = bundleStreaming,
                themeMode = WidgetThemeMode.Light,
                mapRenderer = { state ->
                    streamingMounts.incrementAndGet()
                    Text("Adapter ${state.places.size}")
                },
            )
        }
        try {
            streamingScene.render()
            assertEquals(0, streamingMounts.get(), "Adapter must not mount while streaming")
        } finally {
            streamingScene.close()
        }

        // 2. Host-provided mapRenderer still mounts when isOffline is true; Host owns offline fallback.
        val offlineMounts = AtomicInteger(0)
        val offlineScene = ImageComposeScene(width = 820, height = 1400, density = Density(2f)) {
            LittlePressWidgetSurface(
                bundleJson = bundleDone,
                themeMode = WidgetThemeMode.Light,
                isOffline = true,
                mapRenderer = { state ->
                    offlineMounts.incrementAndGet()
                    Text("Adapter ${state.places.size}")
                },
            )
        }
        try {
            offlineScene.render()
            assertTrue(offlineMounts.get() > 0, "Host mapRenderer should still mount when isOffline is true")
            assertNotNull(findByText(offlineScene, "Kyoto Station"))
        } finally {
            offlineScene.close()
        }

        // 3. Done & online mounts adapter, syncs selection, and falls back cleanly on onFail.
        var latestState: MapAdapterState? = null
        val doneScene = ImageComposeScene(width = 820, height = 1500, density = Density(2f)) {
            LittlePressWidgetSurface(
                bundleJson = bundleDone,
                themeMode = WidgetThemeMode.Light,
                mapRenderer = { state ->
                    latestState = state
                    Column(Modifier.padding(8.dp)) {
                        Text("Adapter mounted (${state.places.size})")
                        Text(
                            "Select Kinkaku-ji",
                            modifier = Modifier.clickable { state.onSelectPlace("kinkaku-ji") },
                        )
                        Text(
                            "Trigger failure",
                            modifier = Modifier.clickable { state.onFail("tile-error") },
                        )
                    }
                },
            )
        }
        try {
            doneScene.render()
            assertNotNull(findByText(doneScene, "Adapter mounted (5)"))
            assertEquals(true, latestState?.connectRoute)

            // Adapter selects kinkaku-ji -> list row reflects selection.
            invokeClick(findByText(doneScene, "Select Kinkaku-ji")!!)
            doneScene.render()
            assertEquals("kinkaku-ji", latestState?.selectedPlaceId)
            assertEquals(true, findByDesc(doneScene, "Kinkaku-ji")?.config?.getOrNull(SemanticsProperties.Selected))

            // Adapter calls onFail -> unmounts adapter and keeps place list.
            invokeClick(findByText(doneScene, "Trigger failure")!!)
            doneScene.render()
            assertNull(findByText(doneScene, "Adapter mounted (5)"))
            assertNotNull(findByText(doneScene, "Kyoto Station"))
        } finally {
            doneScene.close()
        }
    }

    @OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
    @Test
    fun rejectsInvalidCoordinatesDuplicatesEmptyAndOverLimit() {
        val invalidLists = listOf(
            buildJsonArray {},
            buildJsonArray {
                add(buildJsonObject { put("id", "dup"); put("name", "A"); put("lat", 35.0); put("lng", 135.0) })
                add(buildJsonObject { put("id", "dup"); put("name", "B"); put("lat", 35.1); put("lng", 135.1) })
            },
            buildJsonArray {
                add(buildJsonObject { put("id", "p1"); put("name", "Out"); put("lat", 91.0); put("lng", 135.0) })
            },
            buildJsonArray {
                repeat(51) { i ->
                    add(buildJsonObject { put("id", "p$i"); put("name", "Stop $i"); put("lat", 35.0); put("lng", 135.0) })
                }
            },
        )
        for (places in invalidLists) {
            val scene = ImageComposeScene(width = 820, height = 600, density = Density(2f)) {
                LittlePressWidgetSurface(
                    bundleJson = bundleWithPlaces(places),
                    themeMode = WidgetThemeMode.Light,
                )
            }
            try {
                scene.render()
                assertNull(findByText(scene, "Planned stops"), "Invalid places must not render map list")
            } finally {
                scene.close()
            }
        }
    }
}
