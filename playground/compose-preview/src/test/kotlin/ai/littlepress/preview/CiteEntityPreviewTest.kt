package ai.littlepress.preview

import ai.littlepress.sdk.compose.a2ui.*
import ai.littlepress.sdk.export.ActionOutcome
import ai.littlepress.sdk.export.WidgetAction
import ai.littlepress.sdk.export.WidgetActionHandler
import ai.littlepress.sdk.export.WidgetActionInvocation
import ai.littlepress.sdk.export.WidgetActionKind
import ai.littlepress.sdk.runtime.*
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.ImageComposeScene
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.toComposeImageBitmap
import androidx.compose.ui.input.pointer.PointerButton
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import java.awt.EventQueue
import java.io.File
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import kotlin.test.*
import kotlinx.serialization.json.*
import org.jetbrains.skia.EncodedImageFormat
import org.jetbrains.skia.Image as SkiaImage
import org.jetbrains.skia.Paint
import org.jetbrains.skia.Surface as SkiaSurface

/**
 * Interactive Compose rendering tests for inline `<cite>`, `<entity>`, favicons,
 * and clickable `SourcesPanel_Default` rows through `LittlePressWidgetSurface`.
 */
@OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
class CiteEntityPreviewTest {
    private class RecordingActionHandler(
        private val acceptOpenUrl: Boolean = true,
        private val acceptEntityDetail: Boolean = false,
        private val acceptOpenSource: Boolean = false,
    ) : WidgetActionHandler {
        val actions = mutableListOf<WidgetAction>()

        override fun canHandle(action: WidgetAction): Boolean = when (action.name) {
            "openUrl" -> acceptOpenUrl
            "openEntityDetail" -> acceptEntityDetail
            "openSource" -> acceptOpenSource
            else -> false
        }

        override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> {
            actions += invocation.action
            return CompletableFuture.completedFuture(ActionOutcome.Succeeded(message = "Handled"))
        }
    }

    private fun solidBitmap(argb: Int, size: Int = 32): ImageBitmap {
        val surface = SkiaSurface.makeRasterN32Premul(size, size)
        try {
            val paint = Paint().apply { color = argb }
            surface.canvas.drawRect(org.jetbrains.skia.Rect.makeWH(size.toFloat(), size.toFloat()), paint)
            val snapshot: SkiaImage = surface.makeImageSnapshot()
            return snapshot.toComposeImageBitmap()
        } finally {
            surface.close()
        }
    }

    private fun nodes(scene: ImageComposeScene): List<SemanticsNode> = scene.semanticsOwners.flatMap { owner ->
        fun descendants(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::descendants)
        descendants(owner.rootSemanticsNode)
    }

    private fun SemanticsNode.spoken(): List<String> =
        config.getOrNull(SemanticsProperties.ContentDescription).orEmpty() +
            config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text }

    private fun ImageComposeScene.settle(frames: Int = 8) {
        repeat(frames) { render((it + 1) * 50_000_000L).close() }
    }

    private fun ImageComposeScene.tap(node: SemanticsNode) {
        val center = node.boundsInRoot.center
        sendPointerEvent(PointerEventType.Move, center)
        sendPointerEvent(PointerEventType.Press, center, button = PointerButton.Primary)
        sendPointerEvent(PointerEventType.Release, center, button = PointerButton.Primary)
    }

    private fun ImageComposeScene.maybeSavePng(filename: String) {
        val dir = System.getenv("LP_CITE_SCREENSHOT_DIR")?.takeIf { it.isNotBlank() } ?: return
        val out = File(dir, filename)
        out.parentFile?.mkdirs()
        val image = render(500_000_000L)
        try {
            val bytes = image.encodeToData(EncodedImageFormat.PNG)?.bytes
                ?: error("Failed to encode Compose PNG")
            out.writeBytes(bytes)
        } finally {
            image.close()
        }
    }

    private fun invokeCustomAction(scene: ImageComposeScene, labelSubstring: String) {
        val action = nodes(scene)
            .flatMap { it.config.getOrNull(SemanticsActions.CustomActions).orEmpty() }
            .firstOrNull { it.label.contains(labelSubstring) }
            ?: fail("Custom action '$labelSubstring' not found; actions=${nodes(scene).flatMap { it.config.getOrNull(SemanticsActions.CustomActions).orEmpty() }.map { it.label }}")
        assertTrue(action.action(), "Expected custom action '$labelSubstring' to succeed")
        scene.settle()
    }

    private fun buildArtifactJson(answerState: String = "done", blockStreaming: Boolean = false): String {
        val sourcesPath = buildJsonObject { put("path", "/answer/sources") }
        val entitiesPath = buildJsonObject { put("path", "/answer/entities") }
        val create = buildJsonObject {
            put("version", "v1.0")
            put("createSurface", buildJsonObject {
                put("surfaceId", "answer.cite-entity")
                put("catalogId", "https://littlepress.ai/catalogs/base")
                put("components", buildJsonArray {
                    add(buildJsonObject {
                        put("id", "root")
                        put("component", "LPStack_Default")
                        put("axis", "vertical")
                        put("gap", "md")
                        put("children", buildJsonArray {
                            add("heading")
                            add("p1")
                            add("sources")
                        })
                    })
                    add(buildJsonObject {
                        put("id", "heading")
                        put("component", "LPRichText_Default")
                        put("role", "heading")
                        put("content", buildJsonArray {
                            add(buildJsonObject { put("text", "Q3 Revenue Summary") })
                        })
                    })
                    add(buildJsonObject {
                        put("id", "p1")
                        put("component", "LPRichText_Default")
                        put("role", "body")
                        if (blockStreaming) put("streaming", true)
                        put("content", buildJsonArray {
                            add(buildJsonObject { put("text", "Revenue grew 18% led by ") })
                            add(buildJsonObject {
                                put("text", "Acme Corp")
                                put("entity", buildJsonObject {
                                    put("entityId", "e1")
                                    put("entities", entitiesPath)
                                })
                            })
                            add(buildJsonObject { put("text", " and ") })
                            add(buildJsonObject {
                                put("text", "Northwind Lab")
                                put("entity", buildJsonObject {
                                    put("entityId", "e2")
                                    put("entities", entitiesPath)
                                })
                            })
                            add(buildJsonObject { put("text", ". ") })
                            add(buildJsonObject {
                                put("text", "SEC Filing")
                                put("cite", buildJsonObject {
                                    put("sourceId", "s1")
                                    put("index", 1)
                                    put("sources", sourcesPath)
                                })
                            })
                            add(buildJsonObject { put("text", " ") })
                            add(buildJsonObject {
                                put("text", "Market Brief")
                                put("cite", buildJsonObject {
                                    put("sourceId", "s2")
                                    put("index", 2)
                                    put("sources", sourcesPath)
                                })
                            })
                        })
                    })
                    add(buildJsonObject {
                        put("id", "sources")
                        put("component", "SourcesPanel_Default")
                        put("items", sourcesPath)
                        put("itemAction", buildJsonObject {
                            put("functionCall", buildJsonObject {
                                put("call", "openUrl")
                                put("args", buildJsonObject {})
                            })
                        })
                    })
                })
                put("dataModel", buildJsonObject {
                    put("runtimeState", buildJsonObject { put("answerState", answerState) })
                    put("answer", buildJsonObject {
                        put("sources", buildJsonArray {
                            add(buildJsonObject {
                                put("id", "s1")
                                put("index", 1)
                                put("title", "Form 10-Q Quarterly Report")
                                put("url", "https://sec.example.com/10q-q3")
                                put("site", "SEC Filing")
                                put("faviconUrl", "https://cdn.example.com/sec-favicon.png")
                                put("excerpt", "Consolidated revenue increased 18% year over year.")
                            })
                            add(buildJsonObject {
                                put("id", "s2")
                                put("index", 2)
                                put("title", "Enterprise Cloud Benchmarks")
                                put("url", "https://brief.example.com/cloud-q3")
                                put("site", "Market Brief")
                            })
                            add(buildJsonObject {
                                put("id", "s3")
                                put("index", 3)
                                put("title", "Internal Filing Memo")
                                put("url", "DOC-2026-041")
                            })
                        })
                        put("entities", buildJsonObject {
                            put("e1", buildJsonObject {
                                put("id", "e1")
                                put("name", "Acme Corp")
                                put("category", "Company")
                                put("subtitle", "NYSE: ACME")
                                put("imageUrl", "https://cdn.example.com/acme-logo.png")
                                put("url", "https://acme.example.com/profile")
                                put("fields", buildJsonArray {
                                    add(buildJsonObject { put("label", "Revenue"); put("value", "$4.2B") })
                                    add(buildJsonObject { put("label", "Growth"); put("value", "+18% YoY") })
                                })
                            })
                            put("e2", buildJsonObject {
                                put("id", "e2")
                                put("name", "Northwind Lab")
                                put("category", "Research Group")
                                put("subtitle", "Internal Division")
                            })
                        })
                    })
                })
            })
        }
        val artifact = buildJsonObject {
            put("surface_id", "answer.cite-entity")
            put("revision", 1)
            put("catalog", buildJsonObject { put("id", "https://littlepress.ai/catalogs/base") })
            put("protocol", buildJsonObject {
                put("version", "v1.0")
                put("schema", "agent_to_renderer")
                put("schema_commit", "05437cb7283a5f6e09eec4c4cd627d3f88072e48")
                put("media_type", "application/a2ui+json")
            })
            put("messages", buildJsonArray { add(create) })
        }
        return artifact.toString()
    }

    @Test
    fun citePopoverOpenAndSourcesPanelRouteThroughHostOpenUrl() {
        val bundleJson = buildArtifactJson()
        val handler = RecordingActionHandler(acceptOpenUrl = true, acceptEntityDetail = false)
        val images = mapOf(
            "https://cdn.example.com/sec-favicon.png" to solidBitmap(0xFF1D4ED8.toInt()),
            "https://cdn.example.com/acme-logo.png" to solidBitmap(0xFF047857.toInt()),
        )
        EventQueue.invokeAndWait {
            val scene = ImageComposeScene(840, 1080, Density(2f)) {
                Box(modifier = Modifier.fillMaxSize().background(Color.White).padding(20.dp)) {
                    LittlePressWidgetSurface(
                        bundleJson = bundleJson,
                        actionHandler = handler,
                        images = images,
                    )
                }
            }
            try {
                scene.settle()
                val initialText = nodes(scene).flatMap { it.spoken() }
                assertTrue(initialText.any { it.contains("Sources") }, "Expected default Sources heading: $initialText")
                assertTrue(initialText.any { it.contains("Form 10-Q Quarterly Report") }, "Expected source title in panel")
                assertTrue(initialText.any { it.contains("Acme Corp") }, "Expected entity display name")

                // Open cite s1 popover
                invokeCustomAction(scene, "SEC Filing: Form 10-Q Quarterly Report")
                val popoverText = nodes(scene).flatMap { it.spoken() }
                assertTrue(popoverText.any { it.contains("Consolidated revenue increased 18%") }, "Expected cite excerpt in popover: $popoverText")
                assertTrue(popoverText.any { it == "Open" }, "Expected Open button in cite popover")
                scene.maybeSavePng("compose-cite-entity.png")

                // Tap Open in cite popover -> routes to Host openUrl (use SemanticsActions.OnClick since Popup has its own owner coordinates)
                val openBtn = nodes(scene).first { it.spoken().any { s -> s == "Open" } && it.config.getOrNull(SemanticsActions.OnClick) != null }
                assertTrue(openBtn.config[SemanticsActions.OnClick].action?.invoke() == true, "Expected Open click action to succeed")
                scene.settle()
                assertEquals(1, handler.actions.size, "Expected Host openUrl dispatch from cite popover")
                assertEquals("openUrl", handler.actions.last().name)
                assertEquals(WidgetActionKind.FunctionCall, handler.actions.last().kind)
                assertEquals("https://sec.example.com/10q-q3", handler.actions.last().payload.string("url"))

                // Close cite popover
                val closeBtn = nodes(scene).first { it.spoken().any { s -> s == "Close" } && it.config.getOrNull(SemanticsActions.OnClick) != null }
                assertTrue(closeBtn.config[SemanticsActions.OnClick].action?.invoke() == true, "Expected Close click action to succeed")
                scene.settle()
                assertFalse(nodes(scene).flatMap { it.spoken() }.any { it == "Open" }, "Expected cite popover closed")

                // Tap SourcesPanel row 2 -> routes to Host openUrl
                val source2 = nodes(scene).first { it.spoken().any { s -> s.contains("https://brief.example.com/cloud-q3") } }
                val source2OnClick = source2.config.getOrNull(SemanticsActions.OnClick)
                assertNotNull(source2OnClick, "Expected SourcesPanel row 2 to be clickable; spoken=${source2.spoken()} bounds=${source2.boundsInRoot}")
                scene.tap(source2)
                scene.settle()
                assertEquals(2, handler.actions.size, "Expected Host openUrl dispatch from SourcesPanel row; bounds=${source2.boundsInRoot} actions=${handler.actions}")
                assertEquals("openUrl", handler.actions.last().name)
                assertEquals("https://brief.example.com/cloud-q3", handler.actions.last().payload.string("url"))

                // Legacy reference number row (DOC-2026-041) stays readable and NOT clickable
                val legacyRow = nodes(scene).first { it.spoken().any { s -> s.contains("DOC-2026-041") } }
                assertNull(legacyRow.config.getOrNull(SemanticsActions.OnClick), "Reference number row must not be clickable")
            } finally {
                scene.close()
            }
        }
    }

    @Test
    fun tableCellsRenderInteractiveCiteAndEntityPopovers() {
        val sourcesPath = buildJsonObject { put("path", "/answer/sources") }
        val entitiesPath = buildJsonObject { put("path", "/answer/entities") }
        val tableArtifact = buildJsonObject {
            put("surface_id", "answer.table-cite")
            put("revision", 1)
            put("catalog", buildJsonObject { put("id", "https://littlepress.ai/catalogs/base") })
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
                        put("surfaceId", "answer.table-cite")
                        put("catalogId", "https://littlepress.ai/catalogs/base")
                        put("components", buildJsonArray {
                            add(buildJsonObject {
                                put("id", "root")
                                put("component", "LPStack_Default")
                                put("axis", "vertical")
                                put("gap", "md")
                                put("children", buildJsonArray { add("t1") })
                            })
                            add(buildJsonObject {
                                put("id", "t1")
                                put("component", "LPTable_Default")
                                put("columns", buildJsonArray {
                                    add(buildJsonObject { put("align", "start") })
                                    add(buildJsonObject { put("align", "start") })
                                })
                                put("header", buildJsonArray {
                                    add(buildJsonArray {
                                        add(buildJsonObject { put("content", buildJsonArray { add(buildJsonObject { put("text", "Company") }) }) })
                                        add(buildJsonObject { put("content", buildJsonArray { add(buildJsonObject { put("text", "Source") }) }) })
                                    })
                                })
                                put("rows", buildJsonArray {
                                    add(buildJsonArray {
                                        add(buildJsonObject {
                                            put("content", buildJsonArray {
                                                add(buildJsonObject {
                                                    put("text", "Acme Corp")
                                                    put("entity", buildJsonObject { put("entityId", "e1"); put("entities", entitiesPath) })
                                                })
                                            })
                                        })
                                        add(buildJsonObject {
                                            put("content", buildJsonArray {
                                                add(buildJsonObject {
                                                    put("text", "[1]")
                                                    put("cite", buildJsonObject { put("sourceId", "s1"); put("index", 1); put("sources", sourcesPath) })
                                                })
                                            })
                                        })
                                    })
                                })
                            })
                        })
                        put("dataModel", buildJsonObject {
                            put("runtimeState", buildJsonObject { put("answerState", "done") })
                            put("answer", buildJsonObject {
                                put("sources", buildJsonArray {
                                    add(buildJsonObject {
                                        put("id", "s1")
                                        put("index", 1)
                                        put("title", "Form 10-Q")
                                        put("url", "https://sec.example.com/10q")
                                        put("site", "SEC")
                                        put("excerpt", "Table citation excerpt.")
                                    })
                                })
                                put("entities", buildJsonObject {
                                    put("e1", buildJsonObject {
                                        put("id", "e1")
                                        put("name", "Acme Corp")
                                        put("category", "Company")
                                        put("subtitle", "NYSE: ACME")
                                    })
                                })
                            })
                        })
                    })
                })
            })
        }.toString()
        val handler = RecordingActionHandler(acceptOpenUrl = true, acceptEntityDetail = false)
        EventQueue.invokeAndWait {
            val scene = ImageComposeScene(840, 640, Density(2f)) {
                Box(modifier = Modifier.fillMaxSize().background(Color.White).padding(20.dp)) {
                    LittlePressWidgetSurface(bundleJson = tableArtifact, actionHandler = handler)
                }
            }
            try {
                scene.settle()
                invokeCustomAction(scene, "SEC: Form 10-Q")
                assertTrue(nodes(scene).flatMap { it.spoken() }.any { it.contains("Table citation excerpt.") })
                invokeCustomAction(scene, "Acme Corp")
                assertTrue(nodes(scene).flatMap { it.spoken() }.any { it == "NYSE: ACME" })
            } finally {
                scene.close()
            }
        }
    }

    @Test
    fun entitySupportsHostTakeoverAndBuiltInCardWithAndWithoutUrl() {
        val bundleJson = buildArtifactJson()

        // 1. Host accepts openEntityDetail -> dispatches event and does NOT open built-in popover
        val hostHandler = RecordingActionHandler(acceptOpenUrl = true, acceptEntityDetail = true)
        EventQueue.invokeAndWait {
            val scene = ImageComposeScene(840, 960, Density(2f)) {
                Box(modifier = Modifier.fillMaxSize().background(Color.White).padding(20.dp)) {
                    LittlePressWidgetSurface(
                        bundleJson = bundleJson,
                        actionHandler = hostHandler,
                    )
                }
            }
            try {
                scene.settle()
                invokeCustomAction(scene, "Acme Corp")
                assertEquals(1, hostHandler.actions.size, "Expected openEntityDetail event dispatched to Host")
                assertEquals("openEntityDetail", hostHandler.actions.single().name)
                assertEquals(WidgetActionKind.Event, hostHandler.actions.single().kind)
                assertEquals("e1", hostHandler.actions.single().payload.string("entityId"))
                assertEquals("Acme Corp", hostHandler.actions.single().payload.string("name"))
                assertFalse(nodes(scene).flatMap { it.spoken() }.any { it == "NYSE: ACME" }, "Built-in card should not open when Host handles entity detail")
            } finally {
                scene.close()
            }
        }

        // 2. Host declines openEntityDetail -> opens built-in entity card (with Open when url present, without Open when url absent)
        val fallbackHandler = RecordingActionHandler(acceptOpenUrl = true, acceptEntityDetail = false)
        EventQueue.invokeAndWait {
            val scene = ImageComposeScene(840, 960, Density(2f)) {
                Box(modifier = Modifier.fillMaxSize().background(Color.White).padding(20.dp)) {
                    LittlePressWidgetSurface(
                        bundleJson = bundleJson,
                        actionHandler = fallbackHandler,
                    )
                }
            }
            try {
                scene.settle()
                invokeCustomAction(scene, "Acme Corp")
                val e1Text = nodes(scene).flatMap { it.spoken() }
                assertTrue(e1Text.any { it == "Company" }, "Expected category in entity card: $e1Text")
                assertTrue(e1Text.any { it == "NYSE: ACME" }, "Expected subtitle in entity card")
                assertTrue(e1Text.any { it == "$4.2B" }, "Expected field value in entity card")
                val openBtn = nodes(scene).firstOrNull { it.spoken().any { s -> s == "Open" } && it.config.getOrNull(SemanticsActions.OnClick) != null }
                assertNotNull(openBtn, "Expected Open button for entity with url")
                assertTrue(openBtn.config[SemanticsActions.OnClick].action?.invoke() == true, "Expected entity Open click to succeed")
                scene.settle()
                assertEquals("https://acme.example.com/profile", fallbackHandler.actions.last().payload.string("url"))

                // Open entity without url -> no Open button
                invokeCustomAction(scene, "Northwind Lab")
                val e2Text = nodes(scene).flatMap { it.spoken() }
                assertTrue(e2Text.any { it == "Research Group" }, "Expected e2 category: $e2Text")
                assertTrue(e2Text.any { it == "Internal Division" }, "Expected e2 subtitle")
                assertFalse(e2Text.any { it == "Open" }, "Entity without url must not show Open button")
            } finally {
                scene.close()
            }
        }
    }

    @Test
    fun streamingLockDisablesCiteEntityAndSourcesPanelAndReplayDoesNotFetchImages() {
        val streamingBundle = buildArtifactJson(answerState = "streaming", blockStreaming = true)
        val handler = RecordingActionHandler(acceptOpenUrl = true, acceptEntityDetail = true)
        EventQueue.invokeAndWait {
            val scene = ImageComposeScene(840, 960, Density(2f)) {
                Box(modifier = Modifier.fillMaxSize().background(Color.White).padding(20.dp)) {
                    LittlePressWidgetSurface(
                        bundleJson = streamingBundle,
                        actionHandler = handler,
                    )
                }
            }
            try {
                scene.settle()
                val actions = nodes(scene).flatMap { it.config.getOrNull(SemanticsActions.CustomActions).orEmpty() }
                assertTrue(actions.isEmpty(), "Cite/entity actions must be inert while streaming: $actions")
                val sourceRow = nodes(scene).first { it.spoken().any { s -> s.contains("Form 10-Q Quarterly Report") } }
                scene.tap(sourceRow)
                scene.settle()
                assertTrue(handler.actions.isEmpty(), "SourcesPanel must be inert while streaming")
            } finally {
                scene.close()
            }

            // Static non-interactive snapshot renders cleanly without fetching images
            val decoded = WidgetSurfaceDecoder.decode(buildArtifactJson())
            val replayScene = ImageComposeScene(840, 960, Density(2f)) {
                Box(modifier = Modifier.fillMaxSize().background(Color.White).padding(20.dp)) {
                    StaticA2uiSurface(
                        surface = decoded.surface,
                        context = StaticRenderContext(surfaceId = decoded.surfaceId, interactive = false),
                    )
                }
            }
            try {
                replayScene.settle()
                val actions = nodes(replayScene).flatMap { it.config.getOrNull(SemanticsActions.CustomActions).orEmpty() }
                assertTrue(actions.isEmpty(), "Non-interactive replay must expose no interactive cite/entity actions")
            } finally {
                replayScene.close()
            }
        }
    }

    @Test
    fun codeAndFileCitationsRenderHighlightedPreviewAndRouteOpenSource() {
        val bundle = buildJsonObject {
            put("surface_id", "answer.code-file-cite")
            put("revision", 1)
            put("catalog", buildJsonObject { put("id", "https://littlepress.ai/catalogs/base") })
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
                        put("surfaceId", "answer.code-file-cite")
                        put("catalogId", "https://littlepress.ai/catalogs/base")
                        put("components", buildJsonArray {
                            add(buildJsonObject {
                                put("id", "root")
                                put("component", "LPStack_Default")
                                put("axis", "vertical")
                                put("gap", "md")
                                put("children", buildJsonArray { add("p1"); add("sources") })
                            })
                            add(buildJsonObject {
                                put("id", "p1")
                                put("component", "LPRichText_Default")
                                put("role", "body")
                                put("content", buildJsonArray {
                                    add(buildJsonObject { put("text", "Token expiry is checked in ") })
                                    add(buildJsonObject {
                                        put("text", "[1]")
                                        put("cite", buildJsonObject {
                                            put("sourceId", "c1")
                                            put("index", 1)
                                            put("sources", buildJsonObject { put("path", "/answer/sources") })
                                        })
                                    })
                                    add(buildJsonObject { put("text", " and ") })
                                    add(buildJsonObject {
                                        put("text", "[2]")
                                        put("cite", buildJsonObject {
                                            put("sourceId", "c2")
                                            put("index", 2)
                                            put("sources", buildJsonObject { put("path", "/answer/sources") })
                                        })
                                    })
                                    add(buildJsonObject { put("text", " per ") })
                                    add(buildJsonObject {
                                        put("text", "[3]")
                                        put("cite", buildJsonObject {
                                            put("sourceId", "f1")
                                            put("index", 3)
                                            put("sources", buildJsonObject { put("path", "/answer/sources") })
                                        })
                                    })
                                    add(buildJsonObject { put("text", ".") })
                                })
                            })
                            add(buildJsonObject {
                                put("id", "sources")
                                put("component", "SourcesPanel_Default")
                                put("items", buildJsonObject { put("path", "/answer/sources") })
                                put("itemAction", buildJsonObject {
                                    put("functionCall", buildJsonObject {
                                        put("call", "openUrl")
                                        put("args", buildJsonObject { put("url", buildJsonObject { put("path", "url") }) })
                                    })
                                })
                            })
                        })
                        put("dataModel", buildJsonObject {
                            put("runtimeState", buildJsonObject { put("answerState", "done") })
                            put("answer", buildJsonObject {
                                put("sources", buildJsonArray {
                                    add(buildJsonObject {
                                        put("id", "c1")
                                        put("kind", "code")
                                        put("index", 1)
                                        put("title", "JWT expiry guard")
                                        put("path", "src/auth/jwt.ts")
                                        put("lineStart", 42)
                                        put("lineEnd", 43)
                                        put("previewStartLine", 41)
                                        put("preview", "export function verifyExp(exp: number) {\n  const now = Date.now();\n  return now < exp * 1000;\n}\n")
                                    })
                                    add(buildJsonObject {
                                        put("id", "c2")
                                        put("kind", "code")
                                        put("index", 2)
                                        put("title", "Remote helper")
                                        put("path", "pkg/net.go")
                                        put("lineStart", 90)
                                        put("previewStartLine", 10)
                                        put("preview", "func dial() error {\n  return nil\n}")
                                        put("url", "https://git.example/pkg/net.go#L90")
                                    })
                                    add(buildJsonObject {
                                        put("id", "f1")
                                        put("kind", "file")
                                        put("index", 3)
                                        put("title", "Q4 Launch Plan")
                                        put("fileName", "Q4-plan.pdf")
                                        put("path", "docs/plans/Q4-plan.pdf")
                                        put("excerpt", "Rollout begins in November.")
                                    })
                                })
                            })
                        })
                    })
                })
            })
        }.toString()

        // 1. Host accepts openSource -> c1 popover shows preview + Open dispatching openSource {id: c1} ONLY; f1 row dispatches openSource {id: f1}
        val acceptHandler = RecordingActionHandler(acceptOpenUrl = true, acceptOpenSource = true)
        EventQueue.invokeAndWait {
            val scene = ImageComposeScene(840, 1020, Density(2f)) {
                Box(modifier = Modifier.fillMaxSize().background(Color.White).padding(20.dp)) {
                    LittlePressWidgetSurface(bundleJson = bundle, actionHandler = acceptHandler)
                }
            }
            try {
                scene.settle()
                invokeCustomAction(scene, "src/auth/jwt.ts:42-43: JWT expiry guard")
                val spoken = nodes(scene).flatMap { it.spoken() }
                assertTrue(spoken.any { it.contains("const now = Date.now();") }, "Expected code preview line: $spoken")
                assertTrue(spoken.any { it.trim() == "42" }, "Expected line number 42: $spoken")
                scene.maybeSavePng("compose-code-file-cite.png")
                val openBtn = nodes(scene).firstOrNull { it.spoken().any { s -> s == "Open" } && it.config.getOrNull(SemanticsActions.OnClick) != null }
                assertNotNull(openBtn, "Expected Open button when Host accepts openSource")
                assertTrue(openBtn.config[SemanticsActions.OnClick].action?.invoke() == true)
                scene.settle()
                assertEquals(1, acceptHandler.actions.size, "Expected 1 action after popover Open")
                assertEquals("openSource", acceptHandler.actions.last().name)
                assertEquals(WidgetActionKind.Event, acceptHandler.actions.last().kind)
                assertEquals(setOf("id"), acceptHandler.actions.last().payload.keys)
                assertEquals("c1", acceptHandler.actions.last().payload.string("id"))

                // Dismiss and tap SourcesPanel row for f1 -> openSource {id: f1}
                val closeBtn = nodes(scene).first { it.spoken().any { s -> s == "Close" } && it.config.getOrNull(SemanticsActions.OnClick) != null }
                assertTrue(closeBtn.config[SemanticsActions.OnClick].action?.invoke() == true)
                scene.settle()
                assertFalse(nodes(scene).flatMap { it.spoken() }.any { it == "Open" }, "Expected cite popover closed")
                val fileRow = nodes(scene).first { it.spoken().any { s -> s.contains("Rollout begins in November.") } && it.config.getOrNull(SemanticsActions.OnClick) != null }
                scene.tap(fileRow)
                scene.settle()
                assertEquals(2, acceptHandler.actions.size, "Expected 2 actions after tapping f1 row; actions=${acceptHandler.actions} bounds=${fileRow.boundsInRoot}")
                assertEquals("openSource", acceptHandler.actions.last().name)
                assertEquals(setOf("id"), acceptHandler.actions.last().payload.keys)
                assertEquals("f1", acceptHandler.actions.last().payload.string("id"))
            } finally {
                scene.close()
            }
        }

        // 2. Host declines openSource -> c1 popover omits Open; f1 SourcesPanel row is non-clickable; c2 (with url & out-of-range highlight) shows preview + Open -> openUrl
        val declineHandler = RecordingActionHandler(acceptOpenUrl = true, acceptOpenSource = false)
        EventQueue.invokeAndWait {
            val scene = ImageComposeScene(840, 1020, Density(2f)) {
                Box(modifier = Modifier.fillMaxSize().background(Color.White).padding(20.dp)) {
                    LittlePressWidgetSurface(bundleJson = bundle, actionHandler = declineHandler)
                }
            }
            try {
                scene.settle()
                invokeCustomAction(scene, "src/auth/jwt.ts:42-43: JWT expiry guard")
                val c1Spoken = nodes(scene).flatMap { it.spoken() }
                assertFalse(c1Spoken.any { it == "Open" }, "c1 without url must omit Open when Host declines openSource: $c1Spoken")
                val clickableFileRow = nodes(scene).firstOrNull {
                    it.spoken().any { s -> s.contains("Rollout begins in November.") } && it.config.getOrNull(SemanticsActions.OnClick) != null
                }
                assertNull(clickableFileRow, "f1 without url must not be clickable when Host declines openSource")

                // Open c2 (out-of-range highlight no-op, valid https url)
                invokeCustomAction(scene, "pkg/net.go:90: Remote helper")
                val c2Spoken = nodes(scene).flatMap { it.spoken() }
                assertTrue(c2Spoken.any { it.contains("func dial() error") }, "Expected c2 preview: $c2Spoken")
                val c2Open = nodes(scene).firstOrNull { it.spoken().any { s -> s == "Open" } && it.config.getOrNull(SemanticsActions.OnClick) != null }
                assertNotNull(c2Open, "Expected Open button for c2 with https url")
                assertTrue(c2Open.config[SemanticsActions.OnClick].action?.invoke() == true)
                scene.settle()
                assertEquals("openUrl", declineHandler.actions.last().name)
                assertEquals("https://git.example/pkg/net.go#L90", declineHandler.actions.last().payload.string("url"))
            } finally {
                scene.close()
            }
        }
    }

    @Test
    fun codeCitationLineNumbersAcceptIntegralJsonNumbersAndRejectInvalidTypes() {
        val rawBundle = """
            {
              "surface_id": "answer.code-line-numbers",
              "revision": 1,
              "catalog": {"id": "https://littlepress.ai/catalogs/base"},
              "protocol": {
                "version": "v1.0",
                "schema": "agent_to_renderer",
                "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48",
                "media_type": "application/a2ui+json"
              },
              "messages": [{
                "version": "v1.0",
                "createSurface": {
                  "surfaceId": "answer.code-line-numbers",
                  "catalogId": "https://littlepress.ai/catalogs/base",
                  "components": [
                    {"id": "root", "component": "LPStack_Default", "axis": "vertical", "gap": "md", "children": ["p1"]},
                    {
                      "id": "p1",
                      "component": "LPRichText_Default",
                      "role": "body",
                      "content": [
                        {"text": "[1]", "cite": {"sourceId": "exp", "index": 1, "sources": {"path": "/answer/sources"}}},
                        {"text": " "},
                        {"text": "[2]", "cite": {"sourceId": "str", "index": 2, "sources": {"path": "/answer/sources"}}},
                        {"text": " "},
                        {"text": "[3]", "cite": {"sourceId": "bool", "index": 3, "sources": {"path": "/answer/sources"}}},
                        {"text": " "},
                        {"text": "[4]", "cite": {"sourceId": "frac", "index": 4, "sources": {"path": "/answer/sources"}}},
                        {"text": " "},
                        {"text": "[5]", "cite": {"sourceId": "zero", "index": 5, "sources": {"path": "/answer/sources"}}},
                        {"text": " "},
                        {"text": "[6]", "cite": {"sourceId": "huge", "index": 6, "sources": {"path": "/answer/sources"}}},
                        {"text": " "},
                        {"text": "[7]", "cite": {"sourceId": "wrap", "index": 7, "sources": {"path": "/answer/sources"}}}
                      ]
                    }
                  ],
                  "dataModel": {
                    "runtimeState": {"answerState": "done"},
                    "answer": {
                      "sources": [
                        {"id": "exp", "kind": "code", "index": 1.0, "title": "Exponential int", "path": "src/num.ts", "lineStart": 1.2e1, "lineEnd": 1.4e1, "previewStartLine": 1.1e1, "preview": "const a = 1;\nconst b = 2;\n"},
                        {"id": "str", "kind": "code", "index": 2, "title": "String line", "path": "src/bad.ts", "lineStart": "12"},
                        {"id": "bool", "kind": "code", "index": 3, "title": "Bool line", "path": "src/bad.ts", "lineStart": true},
                        {"id": "frac", "kind": "code", "index": 4, "title": "Fractional line", "path": "src/bad.ts", "lineStart": 12.5},
                        {"id": "zero", "kind": "code", "index": 5, "title": "Zero line", "path": "src/bad.ts", "lineStart": 0},
                        {"id": "huge", "kind": "code", "index": 6, "title": "Out of range line", "path": "src/bad.ts", "lineStart": 1000001},
                        {"id": "wrap", "kind": "code", "index": 7, "title": "Uint64 wrap line", "path": "src/bad.ts", "lineStart": 18446744073709551628}
                      ]
                    }
                  }
                }
              }]
            }
        """.trimIndent()
        val handler = RecordingActionHandler(acceptOpenUrl = true, acceptOpenSource = true)
        EventQueue.invokeAndWait {
            val scene = ImageComposeScene(840, 480, Density(2f)) {
                Box(modifier = Modifier.fillMaxSize().background(Color.White).padding(20.dp)) {
                    LittlePressWidgetSurface(bundleJson = rawBundle, actionHandler = handler)
                }
            }
            try {
                scene.settle()
                val customLabels = nodes(scene)
                    .flatMap { it.config.getOrNull(SemanticsActions.CustomActions).orEmpty() }
                    .map { it.label }
                assertEquals(listOf("src/num.ts:12-14: Exponential int"), customLabels)
                invokeCustomAction(scene, "src/num.ts:12-14: Exponential int")
                val spoken = nodes(scene).flatMap { it.spoken() }
                assertTrue(spoken.any { it.trim() == "11" }, "Expected previewStartLine 1.1e1 rendered as 11: $spoken")
                assertTrue(spoken.any { it.contains("const a = 1;") }, "Expected preview body rendered: $spoken")
            } finally {
                scene.close()
            }
        }
    }
}
