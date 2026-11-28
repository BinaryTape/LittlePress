package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.export.ActionOutcome
import ai.littlepress.sdk.export.WidgetAction
import ai.littlepress.sdk.export.WidgetActionHandler
import ai.littlepress.sdk.export.WidgetActionInvocation
import ai.littlepress.sdk.runtime.WidgetSurfaceDecoder
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class LocalActionsAndPropsTest {
    @Test
    fun writingBlockCopiesTheExpectedBytes() {
        val source = requireNotNull(javaClass.getResource("/writing-block.json")).readText()
        val fixture = Json.parseToJsonElement(source).jsonObject
        val state = WidgetSurfaceDecoder.decode(fixture.getValue("surface").toString())
        val copyButton = state.surface.root.children.single().children.last()
        var copied: String? = null
        val context = StaticRenderContext(surfaceId = state.surfaceId, interactive = true).also {
            it.onCopyText = { value -> copied = value }
        }
        context.answerStreaming = true
        context.dispatchAction(copyButton)
        assertEquals(null, copied)
        context.answerStreaming = false
        context.dispatchAction(copyButton)
        val expected = fixture.getValue("copyText").jsonPrimitive.content.encodeToByteArray()
        assertContentEquals(expected, requireNotNull(copied).encodeToByteArray())
    }

    private fun bundle(
        components: kotlinx.serialization.json.JsonArray,
        answerState: String = "done",
        data: kotlinx.serialization.json.JsonObject = buildJsonObject {
            put("expanded", false)
            put("tab", "summary")
            put("snippet", "echo ok")
        },
    ): String = buildJsonObject {
        put("contract_version", "1.0")
        put("surface_id", "surface.local-actions")
        putJsonObject("protocol") {
            put("version", "v1.0")
            put("schema", "agent_to_renderer")
            put("schema_commit", "05437cb7283a5f6e09eec4c4cd627d3f88072e48")
            put("media_type", "application/a2ui+json")
        }
        putJsonObject("catalog") {
            put("id", "https://littlepress.ai/catalogs/base")
            put("version", "0.1")
        }
        putJsonArray("messages") {
            add(buildJsonObject {
                put("version", "v1.0")
                putJsonObject("createSurface") {
                    put("surfaceId", "surface.local-actions")
                    put("catalogId", "https://littlepress.ai/catalogs/base")
                    put("components", components)
                    putJsonObject("dataModel") {
                        put("data", data)
                        putJsonObject("runtimeState") { put("answerState", answerState) }
                    }
                }
            })
        }
    }.toString()

    @Test
    fun localToggleAndSetValueKeepActionPathIntactAndRestrictToData() {
        val components = buildJsonArray {
            add(buildJsonObject {
                put("id", "root")
                put("component", "LPStack_Default")
                put("axis", "vertical")
                put("gap", "sm")
                put("align", "stretch")
                put("justify", "start")
                put("wrap", false)
                putJsonArray("children") { add(JsonPrimitive("btn-toggle")); add(JsonPrimitive("btn-set")); add(JsonPrimitive("btn-copy")); add(JsonPrimitive("txt")) }
            })
            add(buildJsonObject {
                put("id", "btn-toggle")
                put("component", "LPButton_Default")
                put("label", "Toggle")
                putJsonObject("tapAction") {
                    putJsonObject("functionCall") {
                        put("call", "toggleLocalFlag")
                        putJsonObject("args") { put("path", "/data/expanded") }
                    }
                }
            })
            add(buildJsonObject {
                put("id", "btn-set")
                put("component", "LPButton_Default")
                put("label", "Set")
                putJsonObject("tapAction") {
                    putJsonObject("functionCall") {
                        put("call", "setValue")
                        putJsonObject("args") { put("path", "/data/tab"); put("value", "details") }
                    }
                }
            })
            add(buildJsonObject {
                put("id", "btn-copy")
                put("component", "LPButton_Default")
                put("label", "Copy")
                putJsonObject("tapAction") {
                    putJsonObject("functionCall") {
                        put("call", "copyText")
                        putJsonObject("args") { putJsonObject("text") { put("path", "/data/snippet") } }
                    }
                }
            })
            add(buildJsonObject {
                put("id", "txt")
                put("component", "LPText_Default")
                put("role", "body")
                putJsonObject("text") { put("path", "/data/tab") }
                putJsonObject("visible") { put("path", "/data/expanded") }
            })
        }
        val state = WidgetSurfaceDecoder.decode(bundle(components))
        val toggleBtn = state.surface.root.children[0]
        val setBtn = state.surface.root.children[1]
        val copyBtn = state.surface.root.children[2]
        val txtNode = state.surface.root.children[3]

        // 1-key `path` arg map must NOT be mistreated as a data binding.
        assertEquals(JsonPrimitive("/data/expanded"), toggleBtn.actions["tapAction"]?.payload?.get("path"))
        assertEquals(JsonPrimitive("echo ok"), copyBtn.actions["tapAction"]?.payload?.get("text"))
        assertEquals(false, (txtNode.props["visible"] as? JsonPrimitive)?.booleanOrNull)

        val toggled = state.toggleLocalFlag("/data/expanded")
        assertEquals(true, (toggled.surface.root.children[3].props["visible"] as? JsonPrimitive)?.booleanOrNull)

        val updated = toggled.setLocalValue("/data/tab", JsonPrimitive("details"))
        assertEquals(JsonPrimitive("details"), updated.surface.root.children[3].props["text"])

        // Writes outside `/data/` must be rejected.
        assertFailsWith<IllegalArgumentException> { state.toggleLocalFlag("/runtimeState/answerState") }
        assertFailsWith<IllegalArgumentException> { state.setLocalValue("/runtimeState/answerState", JsonPrimitive("done")) }
    }

    @Test
    fun renderContextDispatchesLocalActionsAndGatesStreaming() = runBlocking {
        val components = buildJsonArray {
            add(buildJsonObject {
                put("id", "root")
                put("component", "LPStack_Default")
                put("axis", "vertical")
                put("gap", "sm")
                put("align", "stretch")
                put("justify", "start")
                put("wrap", false)
                putJsonArray("children") { add(JsonPrimitive("btn-toggle")); add(JsonPrimitive("btn-set")); add(JsonPrimitive("btn-copy")); add(JsonPrimitive("btn-host")) }
            })
            add(buildJsonObject {
                put("id", "btn-toggle")
                put("component", "LPButton_Default")
                put("label", "Toggle")
                putJsonObject("tapAction") {
                    putJsonObject("functionCall") {
                        put("call", "toggleLocalFlag")
                        putJsonObject("args") { put("path", "/data/expanded") }
                    }
                }
            })
            add(buildJsonObject {
                put("id", "btn-set")
                put("component", "LPButton_Default")
                put("label", "Set")
                putJsonObject("tapAction") {
                    putJsonObject("functionCall") {
                        put("call", "setValue")
                        putJsonObject("args") { put("path", "/data/tab"); put("value", "details") }
                    }
                }
            })
            add(buildJsonObject {
                put("id", "btn-copy")
                put("component", "LPButton_Default")
                put("label", "Copy")
                putJsonObject("tapAction") {
                    putJsonObject("functionCall") {
                        put("call", "copyText")
                        putJsonObject("args") { put("text", "copied!") }
                    }
                }
            })
            add(buildJsonObject {
                put("id", "btn-host")
                put("component", "LPButton_Default")
                put("label", "Host")
                putJsonObject("tapAction") {
                    putJsonObject("event") { put("name", "submit"); putJsonObject("context") {} }
                }
            })
        }
        val state = WidgetSurfaceDecoder.decode(bundle(components, answerState = "streaming"))
        var toggledPath: String? = null
        var setPair: Pair<String, JsonPrimitive>? = null
        var copied: String? = null
        var hostCalls = 0
        val handler = object : WidgetActionHandler {
            override fun canHandle(action: WidgetAction) = true
            override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> {
                hostCalls += 1
                return CompletableFuture.completedFuture(ActionOutcome.Succeeded("ok"))
            }
        }
        val session = WidgetActionSession(this) { handler }
        val ctx = StaticRenderContext(surfaceId = state.surfaceId, interactive = true).also {
            it.actionSession = session
            it.actionRoot = state.surface.root
            it.answerStreaming = true
            it.onLocalToggle = { p -> toggledPath = p; true }
            it.onLocalSetValue = { p, v -> setPair = p to v; true }
            it.onCopyText = { t -> copied = t }
        }
        val nodes = state.surface.root.children
        // All local & host actions are available but inert while streaming.
        nodes.forEach { assertTrue(ctx.actionAvailable(it)) }
        nodes.forEach { ctx.dispatchAction(it) }
        yield()
        assertEquals(null, toggledPath)
        assertEquals(null, setPair)
        assertEquals(null, copied)
        assertEquals(0, hostCalls)

        // Once streaming completes, every action runs cleanly.
        ctx.answerStreaming = false
        nodes.forEach { ctx.dispatchAction(it) }
        yield()
        assertEquals("/data/expanded", toggledPath)
        assertEquals("/data/tab" to JsonPrimitive("details"), setPair)
        assertEquals("copied!", copied)
        assertEquals(1, hostCalls)
        session.dispose()
    }

    @Test
    fun admittedAegisBlockIdsCapsAtThreeAndSkipsHiddenBlocks() {
        fun validArtifact(id: String) = buildJsonObject {
            put("schema_version", "1.0")
            put("artifact_id", "aegis-$id")
            put("artifact_revision", 1)
            put("bridge_version", 1)
            putJsonObject("runtime") {
                put("id", "aegis-quickjs-ui")
                put("version", "1.0.0")
                put("manifest_sha256", "a".repeat(64))
            }
            putJsonObject("source") {
                put("asset_key", "$id.js")
                put("media_type", "text/javascript")
                put("size_bytes", 128)
                put("sha256", "b".repeat(64))
            }
            putJsonArray("dependencies") {}
            putJsonObject("inputs") {}
            putJsonObject("outputs") {}
            putJsonArray("required_actions") {}
            putJsonArray("client_effects") {}
            putJsonObject("fallback") { put("text", "Fallback $id") }
        }
        val components = buildJsonArray {
            add(buildJsonObject {
                put("id", "root")
                put("component", "LPStack_Default")
                put("axis", "vertical")
                put("gap", "sm")
                put("align", "stretch")
                put("justify", "start")
                put("wrap", false)
                putJsonArray("children") {
                    add(JsonPrimitive("a0"))
                    add(JsonPrimitive("a1"))
                    add(JsonPrimitive("a2"))
                    add(JsonPrimitive("a3"))
                    add(JsonPrimitive("a4"))
                }
            })
            listOf("a0" to false, "a1" to true, "a2" to true, "a3" to true, "a4" to true).forEach { (id, visible) ->
                add(buildJsonObject {
                    put("id", id)
                    put("component", "LPAegisBlock_Default")
                    if (!visible) put("visible", false)
                    put("artifact", validArtifact(id))
                    putJsonObject("fallback") { put("strategy", "replace_with_text"); put("text", "Fallback $id") }
                })
            }
        }
        val state = WidgetSurfaceDecoder.decode(bundle(components))
        val admitted = admittedAegisBlockIds(state.surface.root)
        assertEquals(setOf("root/1:a1", "root/2:a2", "root/3:a3"), admitted)
        assertFalse("root/0:a0" in admitted)
        assertFalse("root/4:a4" in admitted)

        // Repeated list template: 1-row list admits row 0; 4-row list admits rows 0..2 and degrades row 3.
        val repeatComponents = buildJsonArray {
            add(buildJsonObject {
                put("id", "root")
                put("component", "LPStack_Default")
                put("axis", "vertical")
                put("gap", "sm")
                put("align", "stretch")
                put("justify", "start")
                put("wrap", false)
                putJsonObject("children") { put("componentId", "row-aegis"); put("path", "/data/items") }
            })
            add(buildJsonObject {
                put("id", "row-aegis")
                put("component", "LPAegisBlock_Default")
                put("artifact", validArtifact("row"))
                putJsonObject("fallback") { put("strategy", "replace_with_text"); put("text", "Row Fallback") }
            })
        }
        val oneRow = WidgetSurfaceDecoder.decode(bundle(repeatComponents, data = buildJsonObject {
            putJsonArray("items") { add(buildJsonObject { put("name", "one") }) }
        }))
        assertEquals(setOf("root/0:row-aegis"), admittedAegisBlockIds(oneRow.surface.root))

        val fourRows = WidgetSurfaceDecoder.decode(bundle(repeatComponents, data = buildJsonObject {
            putJsonArray("items") { repeat(4) { i -> add(buildJsonObject { put("name", "r$i") }) } }
        }))
        assertEquals(
            setOf("root/0:row-aegis", "root/1:row-aegis", "root/2:row-aegis"),
            admittedAegisBlockIds(fourRows.surface.root),
        )

        // Two sibling lists sharing the same row template and 2-row data: 3 admitted total, 4th excluded.
        val sharedComponents = buildJsonArray {
            add(buildJsonObject {
                put("id", "root")
                put("component", "LPStack_Default")
                put("axis", "vertical")
                put("gap", "sm")
                put("align", "stretch")
                put("justify", "start")
                put("wrap", false)
                putJsonArray("children") { add(JsonPrimitive("list-a")); add(JsonPrimitive("list-b")) }
            })
            listOf("list-a", "list-b").forEach { listId ->
                add(buildJsonObject {
                    put("id", listId)
                    put("component", "LPStack_Default")
                    put("axis", "vertical")
                    put("gap", "sm")
                    put("align", "stretch")
                    put("justify", "start")
                    put("wrap", false)
                    putJsonObject("children") { put("componentId", "row-aegis"); put("path", "/data/items") }
                })
            }
            add(buildJsonObject {
                put("id", "row-aegis")
                put("component", "LPAegisBlock_Default")
                put("artifact", validArtifact("row"))
                putJsonObject("fallback") { put("strategy", "replace_with_text"); put("text", "Row Fallback") }
            })
        }
        val sharedLists = WidgetSurfaceDecoder.decode(bundle(sharedComponents, data = buildJsonObject {
            putJsonArray("items") { repeat(2) { i -> add(buildJsonObject { put("name", "r$i") }) } }
        }))
        val sharedAdmitted = admittedAegisBlockIds(sharedLists.surface.root)
        assertEquals(
            setOf("root/0/0:row-aegis", "root/0/1:row-aegis", "root/1/0:row-aegis"),
            sharedAdmitted,
        )
        val listA = sharedLists.surface.root.children[0]
        val listB = sharedLists.surface.root.children[1]
        assertEquals(listA.children[1].id, listB.children[1].id)
        assertTrue(listA.children[1].renderPath in sharedAdmitted)
        assertFalse(listB.children[1].renderPath in sharedAdmitted)
    }

    @Test
    fun formControlsLockAndBlockInputChangesWhileStreamingAndParseSliderMarks() {
        val components = buildJsonArray {
            add(buildJsonObject {
                put("id", "root")
                put("component", "LPForm_Default")
                put("title", "Preferences")
                put("submitLabel", "Save")
                put("disabled", false)
                putJsonObject("submitAction") {
                    putJsonObject("event") { put("name", "save"); putJsonObject("context") {} }
                }
                putJsonArray("children") {
                    add(JsonPrimitive("f-input"))
                    add(JsonPrimitive("f-check"))
                    add(JsonPrimitive("f-slider"))
                }
            })
            add(buildJsonObject {
                put("id", "f-input")
                put("component", "LPInputField_Default")
                put("fieldId", "name")
                put("valuePath", "/data/name")
                put("label", "Name")
                put("inputType", "text")
                put("validation", "none")
                put("required", false)
                put("disabled", false)
            })
            add(buildJsonObject {
                put("id", "f-check")
                put("component", "LPCheckbox_Default")
                put("fieldId", "done")
                put("valuePath", "/data/done")
                put("label", "Ship release")
                put("required", false)
                put("disabled", false)
                put("lineThrough", true)
            })
            add(buildJsonObject {
                put("id", "f-slider")
                put("component", "LPSlider_Default")
                put("fieldId", "seats")
                put("valuePath", "/data/seats")
                put("label", "Seats")
                put("min", 1)
                put("max", 100)
                put("step", 1)
                put("disabled", false)
                putJsonArray("marks") {
                    add(buildJsonObject { put("value", 100); put("label", "100+") })
                    add(buildJsonObject { put("value", 1); put("label", "1 seat") })
                    add(buildJsonObject { put("value", 50); put("label", "50") })
                    add(buildJsonObject { put("value", 50) }) // duplicate ignored
                    add(buildJsonObject { put("value", 250); put("label", "Out") }) // out-of-range ignored
                }
            })
        }
        val state = WidgetSurfaceDecoder.decode(bundle(
            components,
            answerState = "streaming",
            data = buildJsonObject {
                put("name", "Ada")
                put("done", true)
                put("seats", 1)
            },
        ))
        val formNode = state.surface.root
        val inputNode = formNode.children[0]
        val checkNode = formNode.children[1]
        val sliderNode = formNode.children[2]

        // Checkbox lineThrough survives decoding.
        assertEquals(true, (checkNode.props["lineThrough"] as? JsonPrimitive)?.booleanOrNull)

        // Slider marks are sorted, deduplicated, clamped to [min, max], and format matching values.
        val marks = staticSliderMarks(sliderNode.props, minimum = 1.0, maximum = 100.0)
        assertEquals(listOf(1.0, 50.0, 100.0), marks.map { it.value })
        assertEquals(listOf("1 seat", "50", "100+"), marks.map { it.label })
        assertEquals("1 seat", staticSliderValueLabel(1.0, marks))
        assertEquals("25", staticSliderValueLabel(25.0, marks))
        assertEquals("25.5", staticSliderValueLabel(25.5, marks))
        assertEquals("100+", staticSliderValueLabel(100.0, marks))

        // Streaming locks every control and suppresses updateInput; finishing unlocks them.
        val changes = mutableListOf<String>()
        val ctx = StaticRenderContext(
            surfaceId = state.surfaceId,
            interactive = true,
            onInputChange = { changes += "${it.valuePath}=${it.value}" },
        ).also { it.answerStreaming = true }
        val formState = StaticFormState(disabled = false)
        assertTrue(formState.locks(inputNode, ctx))
        assertTrue(formState.locks(checkNode, ctx))
        assertTrue(formState.locks(sliderNode, ctx))
        ctx.updateInput(inputNode, JsonPrimitive("Grace"))
        ctx.updateInput(checkNode, JsonPrimitive(false))
        ctx.updateInput(sliderNode, JsonPrimitive(50))
        assertTrue(changes.isEmpty())

        ctx.answerStreaming = false
        assertFalse(formState.locks(inputNode, ctx))
        assertFalse(formState.locks(checkNode, ctx))
        assertFalse(formState.locks(sliderNode, ctx))
        ctx.updateInput(inputNode, JsonPrimitive("Grace"))
        ctx.updateInput(checkNode, JsonPrimitive(false))
        ctx.updateInput(sliderNode, JsonPrimitive(50))
        assertEquals(listOf("/data/name=\"Grace\"", "/data/done=false", "/data/seats=50"), changes)
    }

    @Test
    fun localSetValueAndUserInputFollowLastWriteWinsThroughSubmit() = runBlocking {
        val components = buildJsonArray {
            add(buildJsonObject {
                put("id", "root")
                put("component", "LPStack_Default")
                put("axis", "vertical")
                put("gap", "sm")
                put("align", "stretch")
                put("justify", "start")
                put("wrap", false)
                putJsonArray("children") { add(JsonPrimitive("btn-prefill")); add(JsonPrimitive("booking-form")) }
            })
            add(buildJsonObject {
                put("id", "btn-prefill")
                put("component", "LPButton_Default")
                put("label", "Prefill")
                putJsonObject("tapAction") {
                    putJsonObject("functionCall") {
                        put("call", "setValue")
                        putJsonObject("args") { put("path", "/data/guest"); put("value", "Grace") }
                    }
                }
            })
            add(buildJsonObject {
                put("id", "booking-form")
                put("component", "LPForm_Default")
                put("title", "Guest")
                put("submitLabel", "Submit")
                put("disabled", false)
                putJsonObject("submitAction") {
                    putJsonObject("event") {
                        put("name", "submit_guest")
                        putJsonObject("context") {
                            putJsonObject("guest") { put("path", "/data/guest") }
                        }
                    }
                }
                putJsonArray("children") { add(JsonPrimitive("guest-input")) }
            })
            add(buildJsonObject {
                put("id", "guest-input")
                put("component", "LPInputField_Default")
                put("fieldId", "guest")
                put("valuePath", "/data/guest")
                put("label", "Guest")
                put("inputType", "text")
                put("validation", "none")
                put("required", true)
                put("disabled", false)
            })
        }

        var widget = WidgetSurfaceDecoder.decode(bundle(
            components,
            data = buildJsonObject { put("guest", "") },
        ))
        val submitted = mutableListOf<String>()
        val handler = object : WidgetActionHandler {
            override fun canHandle(action: WidgetAction): Boolean = action.name == "submit_guest"
            override fun execute(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> {
                submitted += (invocation.action.payload["guest"] as? JsonPrimitive)?.content.orEmpty()
                return CompletableFuture.completedFuture(ActionOutcome.Succeeded("Saved"))
            }
        }

        fun makeContext(session: WidgetActionSession) = StaticRenderContext(
            surfaceId = widget.surfaceId,
            interactive = true,
            onInputChange = { change -> widget = widget.update(change.valuePath, change.value) },
        ).also {
            it.actionSession = session
            it.actionRoot = widget.surface.root
            it.onLocalSetValue = { path, value ->
                widget = widget.setLocalValue(path, value)
                true
            }
        }

        // Path 1: setValue -> user input edit -> submit (manual edit wins in display and submit).
        val session1 = WidgetActionSession(this) { handler }
        makeContext(session1).dispatchAction(widget.surface.root.children[0])
        assertEquals("Grace", (widget.surface.root.children[1].children[0].props["value"] as? JsonPrimitive)?.content)
        makeContext(session1).updateInput(widget.surface.root.children[1].children[0], JsonPrimitive("Ada"))
        assertEquals("Ada", (widget.surface.root.children[1].children[0].props["value"] as? JsonPrimitive)?.content)
        makeContext(session1).dispatchAction(widget.surface.root.children[1], "submitAction")
        yield()
        assertEquals(listOf("Ada"), submitted)

        // Path 2: user input edit -> setValue -> submit (later setValue wins in display and submit).
        val session2 = WidgetActionSession(this) { handler }
        makeContext(session2).updateInput(widget.surface.root.children[1].children[0], JsonPrimitive("Lin"))
        assertEquals("Lin", (widget.surface.root.children[1].children[0].props["value"] as? JsonPrimitive)?.content)
        makeContext(session2).dispatchAction(widget.surface.root.children[0])
        assertEquals("Grace", (widget.surface.root.children[1].children[0].props["value"] as? JsonPrimitive)?.content)
        makeContext(session2).dispatchAction(widget.surface.root.children[1], "submitAction")
        yield()
        assertEquals(listOf("Ada", "Grace"), submitted)
    }

    @Test
    fun sliderMarkLabelsStayOverlapFreeAt320dpAndShowAllWhenWide() {
        val marks = listOf(
            StaticSliderMark(0.0, "Starter", 0f),
            StaticSliderMark(25.0, "Small team", 0.25f),
            StaticSliderMark(50.0, "Growing team", 0.5f),
            StaticSliderMark(75.0, "Advanced team", 0.75f),
            StaticSliderMark(100.0, "Enterprise", 1f),
        )
        val labelWidths = listOf(44, 68, 84, 92, 62)

        val wide = selectVisibleSliderMarkLabels(marks, labelWidths, containerWidth = 600, gapPx = 8, currentValue = 50.0)
        assertEquals(setOf(0, 1, 2, 3, 4), wide.visible)

        val narrowWidth = 272
        for (activeMark in marks) {
            val narrow = selectVisibleSliderMarkLabels(marks, labelWidths, containerWidth = narrowWidth, gapPx = 8, currentValue = activeMark.value)
            val ordered = narrow.visible.sorted()
            assertTrue(0 in ordered && 4 in ordered, "endpoints should remain visible for ${activeMark.label}")
            for (i in 1 until ordered.size) {
                val prev = ordered[i - 1]
                val curr = ordered[i]
                val prevRight = narrow.lefts.getValue(prev) + labelWidths[prev]
                val currLeft = narrow.lefts.getValue(curr)
                assertTrue(prevRight + 8 <= currLeft, "overlap between $prev and $curr at ${activeMark.label}")
            }
            if (activeMark.value == 50.0) {
                assertEquals(listOf(0, 2, 4), ordered)
            }
        }

        // An oversized mark label wider than the track collapses under-track labels instead of overflowing.
        val oversizedMarks = listOf(
            StaticSliderMark(0.0, "Enterprise with priority onboarding and 24/7 admin support", 0f),
            StaticSliderMark(100.0, "Enterprise", 1f),
        )
        val overflowNarrow = selectVisibleSliderMarkLabels(oversizedMarks, listOf(352, 62), containerWidth = 248, gapPx = 8, currentValue = 0.0)
        assertTrue(overflowNarrow.visible.isEmpty())
        val overflowWide = selectVisibleSliderMarkLabels(oversizedMarks, listOf(352, 62), containerWidth = 520, gapPx = 8, currentValue = 0.0)
        assertEquals(setOf(0, 1), overflowWide.visible)
    }
}
