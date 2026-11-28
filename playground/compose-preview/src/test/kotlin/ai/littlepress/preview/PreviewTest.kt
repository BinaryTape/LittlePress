package ai.littlepress.preview

import ai.littlepress.sdk.compose.a2ui.*
import ai.littlepress.sdk.runtime.*
import androidx.compose.ui.ImageComposeScene
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.unit.Density
import java.awt.EventQueue
import java.io.ByteArrayInputStream
import java.io.File
import java.net.URI
import java.net.Socket
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import javax.imageio.ImageIO
import java.util.concurrent.TimeUnit
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.roundToInt
import kotlin.test.*
import kotlinx.serialization.json.*

class PreviewTest {
    private fun artifact(text: String = "Compose static preview") = buildJsonObject {
        put("surface_id", "test"); put("catalog", buildJsonObject { put("id", "base") })
        put("protocol", buildJsonObject {
            put("version", "v1.0"); put("schema", "agent_to_renderer")
            put("schema_commit", "05437cb7283a5f6e09eec4c4cd627d3f88072e48"); put("media_type", "application/a2ui+json")
        })
        put("messages", buildJsonArray { add(buildJsonObject {
            put("version", "v1.0"); put("createSurface", buildJsonObject {
                put("surfaceId", "test"); put("catalogId", "base")
                put("components", buildJsonArray {
                    add(buildJsonObject { put("id", "root"); put("component", "lp.stack"); put("axis", "vertical"); put("children", JsonArray(listOf("title", "body", "button", "input").map(::JsonPrimitive))) })
                    add(buildJsonObject { put("id", "title"); put("component", "lp.text"); put("role", "title"); put("text", "Foundation preview") })
                    add(buildJsonObject { put("id", "body"); put("component", "lp.text"); put("role", "body"); put("text", text) })
                    add(buildJsonObject { put("id", "button"); put("component", "lp.button"); put("label", "Continue"); put("leadingIcon", "check") })
                    add(buildJsonObject { put("id", "input"); put("component", "lp.input-field"); put("label", "Name"); put("value", "Read only") })
                })
            })
        }) })
    }
    private fun request(width: Int = 320, density: Int = 2, text: String = "Normal content", height: Int = 1600) = buildJsonObject {
        put("surface", artifact(text)); put("width_dp", width); put("density", density); put("height_dp", height)
    }.toString().toByteArray()

    /** A report-like surface: [paragraphs] long paragraphs, then an input field as the last component. */
    private fun fullPage(paragraphs: Int, extra: Map<String, JsonElement> = emptyMap()): ByteArray {
        val base = artifact()
        val create = base["messages"]!!.jsonArray[0].jsonObject["createSurface"]!!.jsonObject
        val ids = (1..paragraphs).map { "p$it" }
        val components = buildJsonArray {
            create["components"]!!.jsonArray.forEach { component ->
                if (component.jsonObject["id"]!!.jsonPrimitive.content == "root") {
                    add(JsonObject(component.jsonObject + ("children" to JsonArray((listOf("title") + ids + "input").map(::JsonPrimitive)))))
                } else add(component)
            }
            ids.forEach { id -> add(buildJsonObject { put("id", id); put("component", "lp.text"); put("role", "body"); put("text", "A report paragraph that wraps across several lines at phone width. ".repeat(20)) }) }
        }
        val message = buildJsonObject { put("version", "v1.0"); put("createSurface", JsonObject(create + ("components" to components))) }
        val surface = JsonObject(base + ("messages" to buildJsonArray { add(message) }))
        return JsonObject(buildJsonObject {
            put("surface", surface); put("width_dp", 412); put("fit_content", true)
        } + extra).toString().toByteArray()
    }

    @Test fun rejectsMalformedAndOverLimitInputs() {
        listOf(request(319), request(PreviewRequest.MAX_WIDTH_DP + 1), request(density = 3), request(height = 199), "{}".toByteArray()).forEach {
            assertEquals("badinput", assertFailsWith<PreviewInputException> { PreviewRequest.parse(it) }.code)
        }
        assertEquals(413, assertFailsWith<PreviewInputException> { PreviewRequest.parse(ByteArray(PreviewRequest.MAX_BYTES + 1)) }.status)
        assertEquals("badinput", assertFailsWith<PreviewInputException> { PreviewRequest.parse(byteArrayOf(-1)) }.code)
        assertTrue(asciiJson("[\"中文\"]").all { it.code < 128 })
    }

    @OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
    @Test fun readOnlyReportShowsARefusalBeforeLayoutOfAmplifiedText() {
        for (bound in listOf(false, true)) {
            val text = "x".repeat(16_000)
            val original = artifact()
            val originalCreate = original["messages"]!!.jsonArray[0].jsonObject["createSurface"]!!.jsonObject
            val components = JsonArray((0..13).map { index -> buildJsonObject {
                put("id", if (index == 0) "root" else "c$index")
                put("component", if (index == 13) "lp.text" else "lp.stack")
                if (index == 13) {
                    if (bound) put("text", buildJsonObject { put("path", "/data/big") }) else put("text", text)
                } else put("children", JsonArray(List(2) { JsonPrimitive("c${index + 1}") }))
            } })
            val create = JsonObject(originalCreate + mapOf("components" to components,
                "dataModel" to buildJsonObject { put("data", buildJsonObject { if (bound) put("big", text) }) }))
            val source = JsonObject(original + ("messages" to buildJsonArray { add(buildJsonObject {
                put("version", "v1.0"); put("createSurface", create)
            }) })).toString()
            val state = StaticSurfaceDecoder.decodeState(source)
            // Fail before rendering if the protection is absent: never lay out this attack.
            assertEquals("Resolved text exceeds input-sized budget at c13", assertFailsWith<IllegalArgumentException> {
                StaticSurfaceDecoder.prepare(state)
            }.message)
            EventQueue.invokeAndWait {
                val scene = ImageComposeScene(824, 600, Density(2f)) { A2uiFlowSurface(state, readOnly = true) }
                try {
                    scene.render().use { image ->
                        image.encodeToData(org.jetbrains.skia.EncodedImageFormat.PNG)!!.use { png ->
                            File(System.getProperty("preview.evidence"), "invalid-surface-${if (bound) "binding" else "literal"}.png")
                                .apply { parentFile.mkdirs() }.writeBytes(png.bytes)
                        }
                    }
                    val nodes = scene.semanticsOwners.flatMap { owner ->
                        fun descendants(node: androidx.compose.ui.semantics.SemanticsNode): List<androidx.compose.ui.semantics.SemanticsNode> = listOf(node) + node.children.flatMap(::descendants)
                        descendants(owner.rootSemanticsNode)
                    }
                    val visibleText = nodes.filter { it.config.contains(androidx.compose.ui.semantics.SemanticsProperties.Text) }
                        .flatMap { it.config[androidx.compose.ui.semantics.SemanticsProperties.Text] }.map { it.text }
                    assertTrue("Invalid surface" in visibleText, visibleText.toString())
                    assertTrue("Resolved text exceeds input-sized budget at c13" in visibleText, visibleText.toString())
                    assertFalse(nodes.any { it.config.contains(SemanticsActions.OnClick) })
                } finally { scene.close() }
            }
        }
    }

    @Test fun fixedProfilesUseOfficialPixelsAtAndroidStudioDensities() {
        val widthsDp = mapOf(
            "pixel-10-pro" to Triple(1280, 2856, 3f),
            "pixel-11-pro-fold-folded" to Triple(1080, 2342, 2.4375f),
            "pixel-11-pro-fold-unfolded" to Triple(2076, 2152, 2.4375f),
        ).mapValues { (profile, canvas) ->
            val parsed = PreviewRequest.parse(buildJsonObject {
                put("surface", artifact()); put("device_profile", profile)
            }.toString().toByteArray())
            assertEquals(canvas, Triple(parsed.widthPx, parsed.heightPx, parsed.density), profile)
            parsed.widthDp.roundToInt()
        }
        // Android Studio lists 427 dp and 852 dp; the folded screen works out at 443 dp.
        assertEquals(mapOf("pixel-10-pro" to 427, "pixel-11-pro-fold-folded" to 443, "pixel-11-pro-fold-unfolded" to 852), widthsDp)
    }

    @Test fun httpHealthPngAndErrors() {
        PreviewServer(0).use { server ->
            server.start()
            val client = HttpClient.newHttpClient()
            val base = "http://127.0.0.1:${server.port}"
            val health = client.send(HttpRequest.newBuilder(URI("$base/health")).GET().build(), HttpResponse.BodyHandlers.ofString())
            val healthBody = Json.parseToJsonElement(health.body()).jsonObject
            assertEquals(JsonPrimitive("ok"), healthBody["status"])
            assertEquals(JsonPrimitive("compose-desktop"), healthBody["renderer"])
            assertEquals(JsonPrimitive(StaticSurfaceDecoder.RENDERER_VERSION), healthBody["version"])
            val result = client.send(HttpRequest.newBuilder(URI("$base/render")).header("Content-Type", "application/json").POST(HttpRequest.BodyPublishers.ofByteArray(request())).build(), HttpResponse.BodyHandlers.ofByteArray())
            assertEquals(200, result.statusCode(), result.body().decodeToString().take(200))
            val png = ImageIO.read(ByteArrayInputStream(result.body()))
            assertEquals(png.width.toString(), result.headers().firstValue("X-LittlePress-Preview-Width").orElseThrow())
            assertEquals(png.height.toString(), result.headers().firstValue("X-LittlePress-Preview-Height").orElseThrow())
            assertEquals("no-store", result.headers().firstValue("Cache-Control").orElseThrow())
            assertEquals("[]", result.headers().firstValue("X-LittlePress-Preview-Diagnostics").orElseThrow())
            assertEquals("2", result.headers().firstValue("X-LittlePress-Preview-Density").orElseThrow())
            val device = buildJsonObject { put("surface", artifact()); put("device_profile", "pixel-10-pro") }
            val fixed = client.send(HttpRequest.newBuilder(URI("$base/render")).header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(device.toString())).build(), HttpResponse.BodyHandlers.ofByteArray())
            assertEquals(200, fixed.statusCode())
            assertEquals("3", fixed.headers().firstValue("X-LittlePress-Preview-Density").orElseThrow())
            val fixedPng = ImageIO.read(ByteArrayInputStream(fixed.body()))
            assertEquals(1280, fixedPng.width)
            assertEquals(2856, fixedPng.height)
            // The Fold's 2.4375 is sent unrounded; as "2" the service and the page would reject the image.
            val fold = buildJsonObject { put("surface", artifact()); put("device_profile", "pixel-11-pro-fold-folded") }
            val folded = client.send(HttpRequest.newBuilder(URI("$base/render")).header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(fold.toString())).build(), HttpResponse.BodyHandlers.ofByteArray())
            assertEquals(200, folded.statusCode())
            assertEquals("2.4375", folded.headers().firstValue("X-LittlePress-Preview-Density").orElseThrow())
            val foldedPng = ImageIO.read(ByteArrayInputStream(folded.body()))
            assertEquals(1080, foldedPng.width)
            assertEquals(2342, foldedPng.height)
            assertTrue(result.headers().firstValue("X-LittlePress-Preview-Content-Height").isEmpty)
            assertTrue(fixed.headers().firstValue("X-LittlePress-Preview-Content-Height").isEmpty)
            val page = client.send(HttpRequest.newBuilder(URI("$base/render")).header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofByteArray(fullPage(3))).build(), HttpResponse.BodyHandlers.ofByteArray())
            assertEquals(200, page.statusCode(), page.body().decodeToString().take(200))
            assertEquals("2", page.headers().firstValue("X-LittlePress-Preview-Density").orElseThrow())
            val pagePng = ImageIO.read(ByteArrayInputStream(page.body()))
            assertEquals(824, pagePng.width)
            assertEquals(pagePng.height / 2.0, page.headers().firstValue("X-LittlePress-Preview-Content-Height").orElseThrow().toDouble())
            val bad = client.send(HttpRequest.newBuilder(URI("$base/render")).header("Content-Type", "application/json").POST(HttpRequest.BodyPublishers.ofString("{}")).build(), HttpResponse.BodyHandlers.ofString())
            assertEquals(400, bad.statusCode())
            assertTrue(bad.body().contains("badinput"))
        }
    }

    @Test fun pngMatrixNormalLongAndTruncation() {
        val renderer = PreviewRenderer()
        val directory = File(System.getProperty("preview.evidence"))
        directory.mkdirs()
        listOf(320, 440, 640).forEach { width ->
            listOf("normal", "long").forEach { mode ->
                val text = if (mode == "normal") "Prepared content renders with the same shared components." else
                    "Long localized content: 中文段落与 EnglishWordsWithoutSpacesThatStillNeedToWrapClearly. ".repeat(12)
                lateinit var png: PreviewPng
                EventQueue.invokeAndWait { png = renderer.render(PreviewRequest.parse(request(width, text = text))) }
                val image = ImageIO.read(ByteArrayInputStream(png.bytes))
                assertEquals(width * 2, image.width)
                assertTrue(image.height in 1..3200)
                assertTrue(png.diagnostics.isEmpty(), png.diagnostics.toString())
                val distinct = mutableSetOf<Int>()
                for (y in 0 until image.height step 3) for (x in 0 until image.width step 3) distinct += image.getRGB(x, y)
                assertTrue(distinct.size > 30, "PNG must contain actual rendered content")
                File(directory, "$mode-$width.png").writeBytes(png.bytes)
            }
        }
        lateinit var clipped: PreviewPng
        EventQueue.invokeAndWait { clipped = renderer.render(PreviewRequest.parse(request(text = "Long content ".repeat(400), height = 200))) }
        assertTrue(clipped.diagnostics.any { it.startsWith("truncated:") })
        assertEquals(400, clipped.height)
    }

    @Test fun fullPageImageIsAsTallAsTheContentAtTwiceTheDensity() {
        lateinit var png: PreviewPng
        EventQueue.invokeAndWait { png = PreviewRenderer().render(PreviewRequest.parse(fullPage(4))) }
        val image = ImageIO.read(ByteArrayInputStream(png.bytes))
        val content = assertNotNull(png.contentHeightPx)
        // Taller than the 1000 dp measuring pass and than a phone screen, shorter than the cap.
        assertTrue(content in 2001 until 8000, "content height $content")
        assertEquals(824, image.width)
        assertEquals(content, image.height)
        assertEquals(image.height, png.height)
        assertTrue(png.diagnostics.isEmpty(), png.diagnostics.toString())
        // The last component (the input field) is drawn at the bottom, not cut off with the first pass.
        val bottom = mutableSetOf<Int>()
        for (y in image.height - 200 until image.height step 2) for (x in 0 until image.width step 2) bottom += image.getRGB(x, y)
        assertTrue(bottom.size > 10, "the bottom of a full page must contain rendered content")
        File(System.getProperty("preview.evidence"), "full-page.png").apply { parentFile.mkdirs() }.writeBytes(png.bytes)
    }

    @Test fun fullPageStopsAt4000DpAndReportsTheCut() {
        lateinit var png: PreviewPng
        EventQueue.invokeAndWait { png = PreviewRenderer().render(PreviewRequest.parse(fullPage(30))) }
        val image = ImageIO.read(ByteArrayInputStream(png.bytes))
        assertEquals(824, image.width)
        assertEquals(PreviewRequest.FIT_CONTENT_MAX_DP * 2, image.height)
        assertTrue(assertNotNull(png.contentHeightPx) > image.height)
        assertTrue(png.diagnostics.any { it.startsWith("truncated:") }, png.diagnostics.toString())
    }

    /**
     * A Flow Report body as the Report compiler writes it: [sections] sections, each a title, a
     * sentence, a grouped bar chart and a six-column table read from the data.
     */
    private fun longReport(sections: Int): ByteArray {
        val catalog = "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json"
        fun text(id: String, role: String, value: JsonElement) = buildJsonObject {
            put("id", id); put("component", "LPText_Default"); put("role", role); put("text", value)
        }
        fun path(value: String) = buildJsonObject { put("path", value) }
        val columns = listOf("Sales", "Refunds", "Net sales", "Cost of goods", "Marketing", "Contribution")
        val data = buildJsonObject {
            put("lead", "Paid ads sold more than the day before, but refunds, cost of goods and marketing spend together grew by more than its sales did.")
            put("days", buildJsonArray { add("23 Sep"); add("24 Sep") })
            put("bars", buildJsonArray {
                listOf("Organic" to (2100 to 2320), "Paid ads" to (300 to -620), "Affiliate" to (600 to 700)).forEach { (label, values) ->
                    add(buildJsonObject { put("label", label); put("previous", values.first); put("current", values.second) })
                }
            })
            put("table", buildJsonObject {
                put("columns", JsonArray(columns.map { buildJsonObject { put("label", it) } }))
                put("rows", JsonArray(listOf("Organic", "Paid ads", "Affiliate").map { label ->
                    buildJsonObject {
                        put("label", label)
                        put("cells", JsonArray(columns.indices.map { buildJsonObject { put("value", "${4_200 - it * 500}"); put("previous", "4,000") } }))
                    }
                }))
            })
        }
        val sectionIds = (1..sections).map { "column_$it" }
        val components = buildJsonArray {
            add(buildJsonObject {
                put("id", "root"); put("component", "LPStack_Default"); put("axis", "vertical"); put("gap", "md")
                put("children", JsonArray(sectionIds.map(::JsonPrimitive)))
            })
            sectionIds.forEachIndexed { index, id ->
                val part = listOf("title", "text", "chart", "table").map { "${it}_${index + 1}" }
                add(buildJsonObject {
                    put("id", id); put("component", "LPStack_Default"); put("axis", "vertical"); put("gap", "sm")
                    put("children", JsonArray(part.map(::JsonPrimitive)))
                })
                add(text(part[0], "title", JsonPrimitive("Which channel moved profit, part ${index + 1}")))
                add(text(part[1], "body", path("/data/lead")))
                add(buildJsonObject {
                    put("id", part[2]); put("component", "InsightChart_BarChart"); put("items", path("/data/bars"))
                    put("title", "Contribution profit by channel"); put("labelField", "label")
                    put("seriesFields", buildJsonArray { add("previous"); add("current") })
                    put("seriesLabels", path("/data/days")); put("unit", "SGD"); put("variant", "grouped")
                })
                add(buildJsonObject {
                    put("id", part[3]); put("component", "ComparisonTable_Default")
                    put("items", path("/data/table/rows")); put("columns", path("/data/table/columns"))
                    put("caption", "Amounts in SGD. The smaller number under each amount is the previous day.")
                })
            }
        }
        val surface = buildJsonObject {
            put("surface_id", "report"); put("catalog", buildJsonObject { put("id", catalog) })
            put("protocol", artifact()["protocol"]!!)
            put("messages", buildJsonArray { add(buildJsonObject {
                put("version", "v1.0"); put("createSurface", buildJsonObject {
                    put("surfaceId", "report"); put("catalogId", catalog); put("components", components)
                    put("dataModel", buildJsonObject { put("data", data) })
                })
            }) })
        }
        return buildJsonObject { put("surface", surface); put("width_dp", 395); put("fit_content", true) }.toString().toByteArray()
    }

    @Test fun aReportPastTheOldDecoderLimitsRendersAsOneFullPage() {
        // 110 report sections include charts and six-column tables: 551 definitions,
        // past the old 512-component limit. Larger inputs are not a rendering guarantee.
        val input = longReport(110)
        val started = System.nanoTime()
        lateinit var png: PreviewPng
        EventQueue.invokeAndWait { png = PreviewRenderer().render(PreviewRequest.parse(input)) }
        val seconds = (System.nanoTime() - started) / 1e9
        val image = ImageIO.read(ByteArrayInputStream(png.bytes))
        assertEquals(790, image.width)
        // The page is cut at 4000 dp and says so; the content below was laid out and measured.
        assertEquals(PreviewRequest.FIT_CONTENT_MAX_DP * 2, image.height)
        val content = assertNotNull(png.contentHeightPx)
        assertTrue(content > 10 * image.height, "content height $content")
        assertEquals(listOf("truncated"), png.diagnostics.map { it.substringBefore(':') }, png.diagnostics.toString())
        println("Long report, 110 sections and ${input.size} bytes: parsed and rendered in ${"%.2f".format(seconds)} s; content $content px at 2x")
        File(System.getProperty("preview.evidence"), "long-report.png").apply { parentFile.mkdirs() }.writeBytes(png.bytes)
    }

    @Test fun fullPageRequestIsTwiceTheDensityAndNeverAPhoneScreen() {
        val parsed = PreviewRequest.parse(fullPage(1))
        assertTrue(parsed.fitContent)
        assertEquals(2f, parsed.density)
        assertEquals(4000f, parsed.heightDp)
        assertFalse(PreviewRequest.parse(request()).fitContent)
        listOf(
            mapOf("device_profile" to JsonPrimitive("pixel-10-pro")),
            mapOf("density" to JsonPrimitive(1)),
            mapOf("height_dp" to JsonPrimitive(4001)),
            mapOf("fit_content" to JsonPrimitive("true")),
        ).forEach { extra ->
            assertFailsWith<PreviewInputException>(extra.toString()) { PreviewRequest.parse(fullPage(1, extra)) }
        }
        assertEquals("1570", contentHeightDp(3140, 2f))
        assertEquals("1570.5", contentHeightDp(3141, 2f))
        // The unfolded Pixel 11 Pro Fold page (852 dp less two 16 dp margins) is the widest one.
        assertEquals(820f, PreviewRequest.parse(fullPage(1, mapOf("width_dp" to JsonPrimitive(820)))).widthDp)
        assertFailsWith<PreviewInputException> { PreviewRequest.parse(fullPage(1, mapOf("width_dp" to JsonPrimitive(821)))) }
    }

    @OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
    @Test fun semanticsHaveNoClickOrEditActions() {
        EventQueue.invokeAndWait {
            val options = buildJsonArray { add(buildJsonObject { put("value", "one"); put("label", "One") }) }
            val controls = listOf("lp.select", "lp.checkbox", "lp.choice-group", "lp.slider").map { component ->
                StaticNode(component, component, buildJsonObject {
                    put("label", "Prepared field"); put("options", options)
                    put("value", if (component == "lp.slider") JsonPrimitive(2) else if (component == "lp.checkbox") JsonPrimitive(true) else JsonPrimitive("one"))
                    put("min", 0); put("max", 5); put("step", 1)
                }, emptyList())
            }
            val panel = StaticNode("panel", "lp.stack", buildJsonObject { put("axis", "vertical") }, controls)
            val tabs = StaticNode("tabs", "lp.tabs", buildJsonObject {
                put("labels", buildJsonArray { add("Fields") })
            }, listOf(panel))
            val form = StaticNode("form", "lp.form", buildJsonObject { put("submitLabel", "Submit") }, listOf(tabs))
            listOf(PreviewRequest.parse(request()).surface, StaticSurface(form, emptyList())).forEach { surface ->
                val scene = ImageComposeScene(640, 1200, Density(2f)) { StaticA2uiSurface(surface) }
                try {
                    scene.render().close()
                    val nodes = scene.semanticsOwners.flatMap { owner ->
                        fun descendants(node: androidx.compose.ui.semantics.SemanticsNode): List<androidx.compose.ui.semantics.SemanticsNode> = listOf(node) + node.children.flatMap(::descendants)
                        descendants(owner.rootSemanticsNode)
                    }
                    assertFalse(nodes.any { it.config.contains(SemanticsActions.OnClick) || it.config.contains(SemanticsActions.SetText) || it.config.contains(SemanticsActions.SetProgress) })
                } finally { scene.close() }
            }
        }
    }

    @OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
    @Test fun progressIsOneNodeReadOnceInBothVariants() {
        EventQueue.invokeAndWait {
            listOf("bar", "compact").forEach { variant ->
                val progress = StaticNode("p", "lp.progress", buildJsonObject {
                    put("value", 2); put("total", 3); put("label", "Uploads"); put("variant", variant)
                }, emptyList())
                val scene = ImageComposeScene(390, 400, Density(2f)) { StaticA2uiSurface(StaticSurface(progress, emptyList())) }
                try {
                    scene.render().close()
                    val nodes = scene.semanticsOwners.flatMap { owner ->
                        fun descendants(node: androidx.compose.ui.semantics.SemanticsNode): List<androidx.compose.ui.semantics.SemanticsNode> = listOf(node) + node.children.flatMap(::descendants)
                        descendants(owner.rootSemanticsNode)
                    }
                    val bars = nodes.filter { it.config.contains(androidx.compose.ui.semantics.SemanticsProperties.ProgressBarRangeInfo) }
                    assertEquals(1, bars.size, variant)
                    val bar = bars.single().config
                    assertEquals(listOf("Uploads"), bar[androidx.compose.ui.semantics.SemanticsProperties.ContentDescription], variant)
                    assertEquals("66%", bar[androidx.compose.ui.semantics.SemanticsProperties.StateDescription], variant)
                    // The drawn label and percentage must not surface as separate text nodes.
                    assertTrue(nodes.none { it.config.contains(androidx.compose.ui.semantics.SemanticsProperties.Text) }, variant)
                } finally { scene.close() }
            }
        }
    }

    @Test fun publicRegistryContains43CanonicalComponents() {
        assertEquals(43, foundationStaticComponents.size)
        assertTrue("lp.aegis-block" in foundationStaticComponents)
        assertTrue("lp.download" in foundationStaticComponents)
        assertTrue("lp.popover" in foundationStaticComponents)
    }

    @Test fun pixel10ProUsesExactNativePixelsAndRejectsMixedDimensions() {
        val input = buildJsonObject { put("surface", artifact()); put("device_profile", "pixel-10-pro") }
        val parsed = PreviewRequest.parse(input.toString().toByteArray())
        assertEquals(3f, parsed.density)
        assertEquals(1280f / 3f, parsed.widthDp)
        assertEquals(952f, parsed.heightDp)
        lateinit var png: PreviewPng
        EventQueue.invokeAndWait { png = PreviewRenderer().render(parsed) }
        val image = ImageIO.read(ByteArrayInputStream(png.bytes))
        assertEquals(1280, image.width)
        assertEquals(2856, image.height)
        assertEquals(image.width, png.width)
        assertEquals(image.height, png.height)
        File(System.getProperty("preview.evidence"), "pixel-10-pro.png").apply { parentFile.mkdirs() }.writeBytes(png.bytes)
        listOf("width_dp", "height_dp", "density").forEach { key ->
            val mixed = JsonObject(input + (key to JsonPrimitive(3)))
            assertFailsWith<PreviewInputException> { PreviewRequest.parse(mixed.toString().toByteArray()) }
        }
        val unknown = JsonObject(input + ("device_profile" to JsonPrimitive("other")))
        assertFailsWith<PreviewInputException> { PreviewRequest.parse(unknown.toString().toByteArray()) }
        assertFailsWith<PreviewInputException> { PreviewRequest.parse(request(density = 3)) }
    }

    @Test fun everyBuiltInComponentProducesPixelsThroughTheDefaultRegistry() {
        // No extension: Foundation primitives and built-in Atlas compositions all draw by default.
        assertTrue(builtInStaticComponents.containsAll(foundationStaticComponents))
        assertTrue(builtInStaticComponents.size > foundationStaticComponents.size)
        val renderer = PreviewRenderer()
        val output = File(System.getProperty("preview.evidence"), "capabilities").apply { mkdirs() }
        builtInStaticComponents.forEach { name ->
            val props = buildJsonObject {
                put("text", "Foundation content"); put("role", "body"); put("label", "Prepared value")
                put("title", "Visible title"); put("headline", "Visible headline"); put("kicker", "Section")
                put("body", "Supporting copy"); put("disclosureLabel", "Sponsored disclosure")
                put("ctaLabel", "Explore"); put("date", "NOV 28"); put("countdown", "02d 14h"); put("status", "live")
                put("price", buildJsonObject { put("was", "$24"); put("now", "$18") })
                put("poles", buildJsonObject { put("left", "Slower"); put("right", "Faster") })
                put("name", "check"); put("value", 42); put("total", 100)
                put("caption", "Verified values"); put("detail", "Read only state"); put("state", "error")
                put("valuePath", "/data/value"); put("axis", "horizontal"); put("gap", "sm")
                put("columns", buildJsonArray { add(buildJsonObject { put("label", "One") }) })
                put("items", buildJsonArray {
                    for (index in 1..3) add(buildJsonObject {
                        put("id", "item$index"); put("label", "Item $index"); put("title", "Item $index")
                        put("value", index * 10); put("left", index * 10); put("right", index * 15)
                        put("icon", "clock"); put("state", if (index == 2) "current" else "done")
                        put("cells", buildJsonArray { add(buildJsonObject { put("value", "Value $index"); put("highlight", true) }) })
                    })
                })
                put("values", buildJsonArray { add(buildJsonObject { put("label", "Value"); put("value", 42) }) })
                // The whole-answer blocks.
                put("content", buildJsonArray { add(buildJsonObject { put("text", "Answer text") }) })
                put("rows", buildJsonArray { add(buildJsonArray { add(buildJsonObject { put("content", buildJsonArray { add(buildJsonObject { put("text", "Cell") }) }) }) }) })
                put("code", "val answer = 42"); put("tex", "a^2 + b^2 = c^2")
                if (name == "lp.download") { put("format", "csv"); put("filename", "values") }
                if (name == "lp.aegis-block") {
                    put("fallback", buildJsonObject { put("strategy", "replace_with_text"); put("text", "Interactive preview fallback") })
                }
            }
            val child = StaticNode("child", "lp.text", buildJsonObject { put("text", "Nested content") }, emptyList())
            val surface = StaticSurface(StaticNode("root", name, props, listOf(child)), emptyList())
            lateinit var png: PreviewPng
            EventQueue.invokeAndWait { png = renderer.render(PreviewRequest(surface, 440, 1000, 1)) }
            assertFalse(png.diagnostics.any { it.startsWith("unsupported_") }, "$name: ${png.diagnostics}")
            assertTrue(png.bytes.size > 100, name)
            File(output, "$name.png").writeBytes(png.bytes)
        }
    }

    @Test fun savedWidgetsReplayOnlyWhenExplicitInputDirectoryIsProvided() {
        val input = System.getProperty("preview.inputDir")
        org.junit.Assume.assumeTrue("No private fixtures requested", input != null)
        val source = File(input!!)
        require(source.isAbsolute && source.isDirectory)
        val output = File(System.getProperty("preview.evidence"), "saved-widgets").apply { mkdirs() }
        val renderer = PreviewRenderer()
        val evidence = mutableListOf<JsonObject>()
        source.listFiles()!!.filter { it.extension == "json" }.sortedBy { it.name }.forEach { file ->
            val saved = Json.parseToJsonElement(file.readText()).jsonObject
            val section = (saved["result"] as? JsonObject)?.get("a2ui") ?: saved["a2ui"]
            val surface = if (section == null) saved else buildJsonObject { put("a2ui", section) }
            listOf("320", "440", "640", "pixel-10-pro").forEach { profile ->
                val body = buildJsonObject {
                    put("surface", surface)
                    if (profile == "pixel-10-pro") put("device_profile", profile)
                    else { put("width_dp", profile.toInt()); put("height_dp", 1600); put("density", 2) }
                }
                val parsed = PreviewRequest.parse(body.toString().toByteArray())
                lateinit var png: PreviewPng
                EventQueue.invokeAndWait { png = renderer.render(parsed) }
                assertTrue(png.diagnostics.isEmpty(), "${file.name}/$profile: ${png.diagnostics}")
                if (profile == "pixel-10-pro") { assertEquals(1280, png.width); assertEquals(2856, png.height) }
                File(output, "${file.nameWithoutExtension}-$profile.png").writeBytes(png.bytes)
                evidence += buildJsonObject { put("case", file.nameWithoutExtension); put("profile", profile); put("width", png.width); put("height", png.height); put("diagnostics", JsonArray(png.diagnostics.map(::JsonPrimitive))) }
            }
        }
        File(output, "manifest.json").writeText(JsonArray(evidence).toString())
    }

    @Test fun stuckRenderingFailsStopEvenWhenInterruptIsIgnored() {
        for (bodyDelayMillis in listOf(0L, 400L)) {
            val child = ProcessBuilder("${System.getProperty("java.home")}/bin/java", "-Djava.awt.headless=true", "-cp",
                System.getProperty("preview.testClasspath"), "ai.littlepress.preview.WatchdogProbe").redirectError(ProcessBuilder.Redirect.INHERIT).start()
            try {
                val output = child.inputStream.bufferedReader()
                val port = output.readLine().toInt()
                Socket("127.0.0.1", port).use { connection ->
                    connection.soTimeout = 1000
                    val body = request()
                    val wire = connection.getOutputStream()
                    wire.write(("POST /render HTTP/1.1\r\nHost: 127.0.0.1:$port\r\n" +
                        "Content-Type: application/json\r\nContent-Length: ${body.size}\r\n\r\n").toByteArray(Charsets.US_ASCII))
                    wire.flush()
                    Thread.sleep(bodyDelayMillis)
                    wire.write(body)
                    wire.flush()
                    val stopped = child.waitFor(5, TimeUnit.SECONDS)
                    val response = if (stopped) null else runCatching {
                        connection.getInputStream().bufferedReader().readLine()
                    }.getOrNull()
                    assertTrue(stopped, "Native render stall must terminate the whole worker; body delay=$bodyDelayMillis ms, response=$response")
                    assertEquals(70, child.exitValue())
                    assertEquals("rendering", output.readLine(), "The probe must enter rendering before testing fail-stop")
                }
            } finally { child.destroyForcibly(); child.waitFor(5, TimeUnit.SECONDS) }
        }
    }

    @Test fun deadlineMakesHealthUnhealthyAndQueueSaturationIsBounded() {
        val release = AtomicBoolean(false)
        val started = CountDownLatch(1)
        val terminated = CountDownLatch(1)
        PreviewServer(0, deadlineMillis = 300, terminate = { terminated.countDown() }, renderForTest = {
            started.countDown()
            while (!release.get()) { Thread.interrupted(); java.util.concurrent.locks.LockSupport.parkNanos(1_000_000) }
            PreviewPng(byteArrayOf(), 1, 1, emptyList())
        }).use { server ->
            try {
                server.start()
                val client = HttpClient.newHttpClient()
                val url = "http://127.0.0.1:${server.port}"
                val request = HttpRequest.newBuilder(URI("$url/render")).header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofByteArray(request())).build()
                val pending = List(6) { client.sendAsync(request, HttpResponse.BodyHandlers.ofString()) }
                assertTrue(started.await(2, TimeUnit.SECONDS))
                val responses = pending.map { it.get(3, TimeUnit.SECONDS) }
                assertTrue(responses.any { it.statusCode() == 503 && it.body().contains("busy") })
                assertTrue(responses.any { it.statusCode() == 500 && it.body().contains("renderfailed") })
                assertTrue(terminated.await(2, TimeUnit.SECONDS))
                val health = client.send(HttpRequest.newBuilder(URI("$url/health")).GET().build(), HttpResponse.BodyHandlers.ofString())
                assertEquals(503, health.statusCode())
            } finally { release.set(true) }
        }
    }
}
