package ai.littlepress.sdk.runtime

import ai.littlepress.sdk.export.a2ui.A2uiPointer
import kotlin.test.*
import kotlinx.serialization.json.*

class StaticSurfaceTest {
    @Test fun functionCallsPreserveKindAndResolveCurrentInputWithoutBecomingHostEvents() {
        val bundle = artifact("""[{"id":"root","component":"lp.stack","children":["note","send"]},
          {"id":"note","component":"lp.input-field","valuePath":"/data/note","label":"Note"},
          {"id":"send","component":"lp.button","label":"Open","tapAction":{"functionCall":{"call":"openUrl","args":{"url":{"path":"/data/note"}}}}}]""",
          """{"data":{"note":"https://example.com/first"}}""")
        val widget = WidgetSurfaceDecoder.decode(bundle).update("/data/note", JsonPrimitive("https://example.com/current"))
        val binding = widget.surface.root.children.last().actions.getValue("tapAction")
        assertEquals(ai.littlepress.sdk.export.WidgetActionKind.FunctionCall, binding.kind)
        assertEquals("openUrl", binding.name)
        assertEquals(JsonPrimitive("https://example.com/current"), binding.payload["url"])
        assertTrue(StaticSurfaceDecoder.decode(bundle).root.children.last().actions.isEmpty())
    }

    private fun artifact(components: String, data: String = "{}", extra: String = "") = """
        {"surface_id":"test","catalog":{"id":"base"},
         "protocol":{"version":"v1.0","schema":"agent_to_renderer","schema_commit":"05437cb7283a5f6e09eec4c4cd627d3f88072e48","media_type":"application/a2ui+json"},
         "messages":[{"version":"v1.0","createSurface":{"surfaceId":"test","catalogId":"base","components":$components,"dataModel":$data}}$extra]}
    """.trimIndent()

    /**
     * Every typeset formula names the answer's one glyph dictionary; resolving it into each formula
     * would charge the whole dictionary once per formula, and a math-heavy answer (40 formulas, a
     * 190 KB dictionary, as the typesetting gate's formulas make) would fail to decode.
     */
    @Test fun formulasKeepTheirGlyphPointerAndTheDictionaryIsReadOnce() {
        val outline = "f " + List(90) { "M 0.1 0.2 L 0.3 0.4 C 0.5 0.6 0.7 0.8 0.9 1 Z" }.joinToString(" ")
        val glyphs = buildJsonObject { repeat(172) { put("Main-Regular.${it.toString(16)}", outline) } }
        val geometry = """{"width":1,"height":0.7,"depth":0.2,"paths":"g Main-Regular.1 0 0.7","glyphs":{"path":"/answer/glyphs"}}"""
        val formulas = (0 until 40).joinToString(",") { """{"id":"m$it","component":"LPMath_Default","tex":"x_$it","geometry":$geometry}""" }
        val spans = """[{"text":"see "},{"text":"${'$'}n${'$'}","math":{"tex":"n","geometry":$geometry}}]"""
        val surface = StaticSurfaceDecoder.decode(artifact(
            """[{"id":"root","component":"lp.stack","children":[${(0 until 40).joinToString(",") { "\"m$it\"" }},"p"]},$formulas,
               {"id":"p","component":"LPRichText_Default","content":$spans}]""",
            """{"answer":{"glyphs":$glyphs}}""",
        ))
        assertTrue(glyphs.toString().length > 150_000)
        assertEquals(mapOf("/answer/glyphs" to glyphs), surface.mathGlyphs)
        val pointer = buildJsonObject { put("path", "/answer/glyphs") }
        assertEquals(pointer, surface.root.children.first().props.getValue("geometry").jsonObject["glyphs"])
        val span = (surface.root.children.last().props.getValue("content") as JsonArray)[1].jsonObject
        assertEquals(pointer, span.getValue("math").jsonObject.getValue("geometry").jsonObject["glyphs"])
        // Any other one-key `path` object is still a binding, also next to a key named `glyphs`.
        val bound = StaticSurfaceDecoder.decode(artifact(
            """[{"id":"root","component":"lp.text","text":"x","meta":{"glyphs":{"path":"/data/a"}}}]""", """{"data":{"a":"A"}}""",
        ))
        assertEquals(JsonPrimitive("A"), bound.root.props.getValue("meta").jsonObject["glyphs"])
        assertTrue(bound.mathGlyphs.isEmpty())
    }

    @Test fun repeatedRelativeAndAbsoluteBindings() {
        val input = artifact("""[
            {"id":"root","component":"lp.stack","children":{"componentId":"row","path":"/data/items"}},
            {"id":"row","component":"lp.list-row","itemId":{"path":"id"},"title":{"path":"title"},"meta":{"path":"/data/meta"}}
        ]""", """{"data":{"meta":"same","items":[{"id":"a","title":"First"},{"id":"b","title":"Second"}]}}""")
        val result = StaticSurfaceDecoder.decode(input)
        assertEquals(listOf("First", "Second"), result.root.children.map { it.props.text("title") })
        assertEquals(listOf("same", "same"), result.root.children.map { it.props.text("meta") })
        assertEquals(listOf("a", "b"), result.root.children.map { it.props.text("itemId") })
        assertEquals(2, result.root.children.map { it.id }.toSet().size)
    }
    @Test fun completeUpdatesFoldAndActionsDoNotExecute() {
        val input = artifact("""[{"id":"root","component":"lp.input-field","valuePath":"/data/value","tapAction":{"call":"bad"}}]""", """{"data":{"value":"old"}}""",
            """,{"version":"v1.0","updateDataModel":{"surfaceId":"test","path":"/data/value","value":"new"}}""")
        val result = StaticSurfaceDecoder.decode(input)
        assertEquals("new", result.root.props.text("value"))
        assertFalse("tapAction" in result.root.props)
    }
    @Test fun boundControlValuesKeepTheirJsonTypesAndFormActionsAreRemoved() {
        val input = artifact("""[
            {"id":"root","component":"lp.stack","children":["check","slider","choices","form"]},
            {"id":"check","component":"lp.checkbox","valuePath":"/data/check"},
            {"id":"slider","component":"lp.slider","valuePath":"/data/amount"},
            {"id":"choices","component":"lp.choice-group","valuePath":"/data/choices"},
            {"id":"form","component":"lp.form","submitAction":{"name":"save"}}
        ]""", """{"data":{"check":true,"amount":2.5,"choices":["a","b"]}}""")
        val children = StaticSurfaceDecoder.decode(input).root.children.associateBy { it.id }
        assertEquals(true, (children.getValue("check").props["value"] as JsonPrimitive).boolean)
        assertEquals(2.5, (children.getValue("slider").props["value"] as JsonPrimitive).double)
        assertEquals(listOf("a", "b"), (children.getValue("choices").props["value"] as JsonArray).map { it.jsonPrimitive.content })
        assertFalse("submitAction" in children.getValue("form").props)
    }
    @Test fun pinIdentityVersionsAndCloudManifestCannotBeBypassed() {
        val valid = artifact("""[{"id":"root","component":"lp.text","text":"Hello"}]""")
        assertFailsWith<IllegalArgumentException> { StaticSurfaceDecoder.decode(valid.replace("05437cb", "0000000")) }
        assertFailsWith<IllegalArgumentException> { StaticSurfaceDecoder.decode(valid.replace("\"surface_id\":\"test\"", "\"surface_id\":\"other\"")) }
        assertFailsWith<IllegalArgumentException> { StaticSurfaceDecoder.decode(valid.replace("\"version\":\"v1.0\",\"createSurface\"", "\"version\":\"v0.9\",\"createSurface\"")) }
        assertFailsWith<IllegalArgumentException> { StaticSurfaceDecoder.decode("""{"a2ui":$valid}""") }
    }
    @Test fun cycleDepthAndSparseArrayAreRejected() {
        assertFailsWith<IllegalArgumentException> { StaticSurfaceDecoder.decode(artifact("""[{"id":"root","component":"lp.stack","children":["root"]}]""")) }
        assertFailsWith<IllegalArgumentException> { StaticSurfaceDecoder.checkJsonBounds("[".repeat(10000)) }
        assertFailsWith<IllegalArgumentException> {
            StaticSurfaceDecoder.decode(artifact("""[{"id":"root","component":"lp.text"}]""", "{}",
                """,{"version":"v1.0","updateDataModel":{"surfaceId":"test","path":"/data/999999999","value":1}}"""))
        }
    }
    @Test fun repeatedAbsoluteRowsAndSharedComponentsRemainValid() {
        val repeated = artifact("""[{"id":"root","component":"lp.stack","children":{"componentId":"row","path":"/data/items"}},
            {"id":"row","component":"lp.stack","children":{"componentId":"leaf","path":"/data/items"}},
            {"id":"leaf","component":"lp.text","text":{"path":"title"}}]""",
            """{"data":{"items":[{"title":"First"},{"title":"Second"}]}}""")
        val rows = StaticSurfaceDecoder.decode(repeated).root.children
        assertEquals(2, rows.size)
        rows.forEach { assertEquals(listOf("First", "Second"), it.children.map { child -> child.props.text("text") }) }
        // A valid DAG may reuse a component in different branches, as Web does.
        val shared = StaticSurfaceDecoder.decode(artifact("""[
            {"id":"root","component":"lp.stack","children":["first","second"]},
            {"id":"first","component":"lp.stack","children":["shared"]},
            {"id":"second","component":"lp.stack","children":["shared"]},
            {"id":"shared","component":"lp.text","text":"Shared notice"}]"""))
        assertEquals(listOf("Shared notice", "Shared notice"), shared.root.children.map { it.children.single().props.text("text") })
        assertTrue(shared.diagnostics.isEmpty())
        val missing = StaticSurfaceDecoder.decode(artifact("""[{"id":"root","component":"lp.stack","children":["gone","gone"]}]"""))
        assertEquals(listOf("missing", "missing"), missing.root.children.map { it.component })
        assertEquals(listOf("missing_component", "missing_component"), missing.diagnostics.map { it.code })
    }
    @Test fun sharedGraphsAndAbsoluteRepeatsStopBeforeExcessiveExpansion() {
        fun graph(levels: Int): String = artifact(buildJsonArray {
            repeat(levels) { index -> add(buildJsonObject {
                put("id", if (index == 0) "root" else "c$index")
                put("component", if (index == levels - 1) "lp.text" else "lp.stack")
                if (index == levels - 1) put("text", "Leaf")
                else put("children", JsonArray(List(2) { JsonPrimitive("c${index + 1}") }))
            }) }
        }.toString())
        fun count(node: StaticNode): Int = 1 + node.children.sumOf(::count)
        assertEquals(4_095, count(StaticSurfaceDecoder.decode(graph(12)).root))
        repeat(2) {
            val error = assertFailsWith<IllegalArgumentException> { StaticSurfaceDecoder.decode(graph(16)) }
            assertTrue(error.message.orEmpty().matches(Regex("Resolved values exceed input-sized budget at c[0-9]+")))
        }
        for (leaf in listOf(""" ,{"id":"leaf","component":"lp.text","text":"Leaf"}""", "")) {
            val source = artifact("""[
                {"id":"root","component":"lp.stack","children":{"componentId":"row","path":"/items"}},
                {"id":"row","component":"lp.stack","children":{"componentId":"leaf","path":"/items"}}$leaf]""",
                buildJsonObject { put("items", JsonArray(List(160) { JsonNull })) }.toString())
            val error = assertFailsWith<IllegalArgumentException> { StaticSurfaceDecoder.decode(source) }
            assertEquals(if (leaf.isNotEmpty()) "Resolved values exceed input-sized budget at leaf" else "Resolved text exceeds input-sized budget at leaf", error.message)
        }
    }
    @Test fun resolvedPropertiesStopAmplificationAndKeepNormalReuse() {
        fun repeated(leaf: JsonObject, count: Int, model: JsonObject) = artifact(buildJsonArray {
            add(buildJsonObject { put("id", "root"); put("component", "lp.stack"); put("children", JsonArray(List(count) { JsonPrimitive("leaf") })) })
            add(leaf)
        }.toString(), model.toString())
        val big = "😀".repeat(8_000) // 16,000 UTF-16 units on both platforms.
        val model = buildJsonObject { put("data", buildJsonObject {
            put("big", big); put("numbers", JsonArray(List(1_000) { JsonPrimitive(it) }))
        }) }
        fun leaf(component: String = "lp.text", body: JsonObjectBuilder.() -> Unit) = buildJsonObject {
            put("id", "leaf"); put("component", component); body()
        }
        val literal = leaf { put("text", big) }
        val binding = leaf { put("text", buildJsonObject { put("path", "/data/big") }) }
        for (text in listOf(literal, binding)) {
            val error = assertFailsWith<IllegalArgumentException> { StaticSurfaceDecoder.decode(repeated(text, 32, model)) }
            assertEquals("Resolved text exceeds input-sized budget at leaf", error.message)
            assertEquals(16, StaticSurfaceDecoder.decode(repeated(text, 16, model)).root.children.size)
        }
        val numeric = leaf { put("numbers", buildJsonObject { put("path", "/data/numbers") }) }
        assertEquals("Resolved values exceed input-sized budget at leaf", assertFailsWith<IllegalArgumentException> {
            StaticSurfaceDecoder.decode(repeated(numeric, 128, model))
        }.message)
        val input = leaf("lp.input-field") { put("valuePath", "/data/big") }
        assertEquals("Resolved text exceeds input-sized budget at leaf", assertFailsWith<IllegalArgumentException> {
            WidgetSurfaceDecoder.decode(repeated(input, 32, model))
        }.message)
        val action = leaf("lp.button") { put("action", buildJsonObject { put("event", buildJsonObject {
            put("name", "save"); put("context", buildJsonObject { put("value", buildJsonObject { put("path", "/data/big") }) })
        }) }) }
        assertEquals(32, StaticSurfaceDecoder.decode(repeated(action, 32, model)).root.children.size)
        assertEquals("Resolved text exceeds input-sized budget at leaf", assertFailsWith<IllegalArgumentException> {
            WidgetSurfaceDecoder.decode(repeated(action, 32, model))
        }.message)
        val long = "x".repeat(300_000)
        val reused = StaticSurfaceDecoder.decode(repeated(binding, 2, buildJsonObject { put("data", buildJsonObject { put("big", long) }) }))
        assertEquals(listOf(long, long), reused.root.children.map { it.props.text("text") })

        // Light missing-reference nodes can still reach the separate node budget first.
        val nodeOnly = artifact("""[
            {"id":"root","component":"lp.stack","children":{"componentId":"row","path":"/items"}},
            {"id":"row","component":"lp.stack","children":{"componentId":"leaf","path":"/items"}}]""",
            buildJsonObject {
                put("items", JsonArray(List(220) { JsonNull }))
                put("padding", JsonArray(List(10_000) { JsonNull }))
                put("notice", "x".repeat(300_000))
            }.toString())
        assertEquals("Component expansion exceeds input-sized budget at leaf", assertFailsWith<IllegalArgumentException> {
            StaticSurfaceDecoder.decode(nodeOnly)
        }.message)
    }
    @Test fun explicitReportBeyondTwentyThousandNodesDecodes() {
        val ids = (1..20_001).map { "p$it" }
        val components = buildJsonArray {
            add(buildJsonObject {
                put("id", "root"); put("component", "lp.stack")
                put("children", JsonArray(ids.map(::JsonPrimitive)))
            })
            ids.forEach { id -> add(buildJsonObject {
                put("id", id); put("component", "lp.text"); put("text", "Report paragraph")
            }) }
        }
        val surface = StaticSurfaceDecoder.decode(artifact(components.toString()))
        assertEquals(20_001, surface.root.children.size)
        assertEquals("p20001", surface.root.children.last().id)
        assertTrue(surface.diagnostics.isEmpty())
    }
    @Test fun longReportAndRelativeNestedListsDecode() {
        // Past every limit the decoder once had: 512 component definitions, 512 items in one
        // array, 2,048 drawn nodes, 16,384 characters in one text, 32,768 resolved values,
        // 262,144 resolved characters, 2 MiB in all, and writes at item 512 or later.
        val paragraph = "A long report paragraph that runs on. ".repeat(21)
        val longText = "x".repeat(20_000)
        val ids = (1..3_000).map { "p$it" }
        val components = buildJsonArray {
            add(buildJsonObject {
                put("id", "root"); put("component", "lp.stack")
                put("children", JsonArray((listOf("long") + ids + "list").map(::JsonPrimitive)))
            })
            add(buildJsonObject { put("id", "long"); put("component", "lp.text"); put("text", longText) })
            ids.forEach { id -> add(buildJsonObject { put("id", id); put("component", "lp.text"); put("text", paragraph) }) }
            add(buildJsonObject {
                put("id", "list"); put("component", "lp.stack")
                put("children", buildJsonObject { put("componentId", "row"); put("path", "/data/rows") })
            })
            // A repeat inside a repeat that reads its own row is drawn once per cell.
            add(buildJsonObject {
                put("id", "row"); put("component", "lp.stack")
                put("children", buildJsonObject { put("componentId", "cell"); put("path", "cells") })
            })
            add(buildJsonObject { put("id", "cell"); put("component", "lp.text"); put("text", buildJsonObject { put("path", "label") }) })
        }
        val rows = JsonArray(List(1_000) { index ->
            buildJsonObject { put("cells", JsonArray(listOf("a", "b").map { buildJsonObject { put("label", "$it$index") } })) }
        })
        val writes = """,{"version":"v1.0","updateDataModel":{"surfaceId":"test","path":"/data/rows/1000","value":{"cells":[{"label":"added"}]}}}""" +
            """,{"version":"v1.0","updateDataModel":{"surfaceId":"test","path":"/data/rows/700/cells/0/label","value":"edited"}}"""
        val source = artifact(components.toString(), buildJsonObject { put("data", buildJsonObject { put("rows", rows) }) }.toString(), writes)
        assertTrue(source.length > 2 * 1024 * 1024)

        val surface = StaticSurfaceDecoder.decode(source)
        fun count(node: StaticNode): Int = 1 + node.children.sumOf(::count)
        assertEquals(1 + 1 + 3_000 + 1 + 1_001 + 2_001, count(surface.root))
        assertEquals(longText, surface.root.children.first().props.text("text"))
        assertEquals(paragraph, surface.root.children[3_000].props.text("text"))
        val list = surface.root.children.last().children
        assertEquals(1_001, list.size)
        assertEquals("edited", list[700].children[0].props.text("text"))
        assertEquals("added", list[1_000].children.single().props.text("text"))
        assertTrue(surface.diagnostics.isEmpty(), surface.diagnostics.toString())
    }
    @Test fun missingBindingDiagnosesRatherThanRunningFunction() {
        val result = StaticSurfaceDecoder.decode(artifact("""[{"id":"root","component":"lp.text","text":{"path":"/missing"},"unused":{"call":"evil"}}]"""))
        assertEquals(setOf("missing_binding", "unsupported_function"), result.diagnostics.map { it.code }.toSet())
    }
    @Test fun ordinaryBusinessPathsAndNumericObjectKeysAreNotArrayIndices() {
        val input = artifact("""[{"id":"root","component":"lp.text","text":{"path":"/data/byYear/2026"}}]""",
            """{"data":{"file":{"path":"/reports/2026"},"byYear":{"2026":"old"}}}""",
            """,{"version":"v1.0","updateDataModel":{"surfaceId":"test","path":"/data/byYear/2026","value":"new"}}""")
        assertEquals("new", StaticSurfaceDecoder.decode(input).root.props.text("text"))
    }
    @Test fun anArrayWriteReplacesOrAppendsButNeverLeavesAGap() {
        fun write(items: String, path: String) = StaticSurfaceDecoder.decodeState(
            artifact("""[{"id":"root","component":"lp.text"}]""", """{"data":{"items":$items}}""",
                """,{"version":"v1.0","updateDataModel":{"surfaceId":"test","path":"$path","value":"new"}}"""))
        // A write past the end would make the pointer writer fill the gap with nulls.
        listOf("[]", "null").forEach { items ->
            val refused = assertFailsWith<IllegalArgumentException> { write(items, "/data/items/2026") }
            assertEquals("Array write would leave a gap at /data/items/2026", refused.message)
        }
        assertEquals("Array write would leave a gap at /data/items/2", assertFailsWith<IllegalArgumentException> { write("""["a"]""", "/data/items/2") }.message)
        assertEquals("Array write needs an item number at /data/items/-1", assertFailsWith<IllegalArgumentException> { write("""["a"]""", "/data/items/-1") }.message)
        assertEquals("""["a","new"]""", A2uiPointer.read(write("""["a"]""", "/data/items/1").dataModel, "/data/items").toString())
        assertEquals("""["new"]""", A2uiPointer.read(write("null", "/data/items/0").dataModel, "/data/items").toString())
    }

    @Test fun interactiveStateWritesBindingsAndKeepsActionMetadataOutOfThePayload() {
        val input = artifact("""[
            {"id":"root","component":"lp.form","children":["email"],"submitAction":{"event":{"name":"profile.save","context":{"email":{"path":"/data/form/email"},"_littlepress":{"handler":"host","risk":"medium"}}}}},
            {"id":"email","component":"lp.input-field","fieldId":"email","valuePath":"/data/form/email","value":{"path":"/data/form/email"}}
        ]""", """{"data":{"form":{"email":"old@example.com"}}}""")

        val initial = WidgetSurfaceDecoder.decode(input)
        val email = initial.surface.root.children.single()
        assertEquals("old@example.com", email.props.text("value"))
        assertEquals("/data/form/email", email.valuePath)

        val updated = initial.update("/data/form/email", JsonPrimitive("new@example.com"))
        assertEquals("new@example.com", updated.surface.root.children.single().props.text("value"))
        val action = updated.surface.root.actions.getValue("submitAction")
        assertEquals("profile.save", action.name)
        assertEquals(setOf("email"), action.payload.keys)
        assertEquals("new@example.com", action.payload.text("email"))
        assertEquals("medium", action.metadata.text("risk"))
    }

    @Test fun interactiveInputsRejectUnboundOrSparseWrites() {
        val relative = artifact("""[{"id":"root","component":"lp.input-field","valuePath":"form/name"}]""")
        assertFailsWith<IllegalArgumentException> { WidgetSurfaceDecoder.decode(relative) }

        val valid = WidgetSurfaceDecoder.decode(artifact(
            """[{"id":"root","component":"lp.input-field","valuePath":"/data/items/0"}]""",
            """{"data":{"items":[]}}""",
        ))
        assertFailsWith<IllegalArgumentException> { valid.update("/data/items/999999", JsonPrimitive("bad")) }
        assertFailsWith<IllegalArgumentException> { valid.update("/data/other", JsonPrimitive("bad")) }
    }

    @Test fun legacyCloudBundleEnvelopeIsRejected() {
        val local = Json.parseToJsonElement(artifact("""[{"id":"root","component":"lp.text","text":"Hello"}]""")).jsonObject
        val legacy = buildJsonObject {
            put("a2ui", buildJsonObject {
                put("catalog_id", "base")
                put("protocol", local.getValue("protocol"))
                put("messages", local.getValue("messages"))
                put("release_manifest", buildJsonObject {
                    put("schema_version", "littlepress.release-manifest.v1")
                    put("surface", buildJsonObject { put("id", "test") })
                })
            })
        }.toString()
        assertFailsWith<IllegalArgumentException> { StaticSurfaceDecoder.decode(legacy) }
    }

    private val composedRows = """[
        {"id":"root","component":"lp.stack","children":["rows","cards","plain","listed"]},
        {"id":"rows","component":"LPStack_Default","axis":"vertical","children":{"componentId":"row","path":"/data/items"}},
        {"id":"row","component":"LPStack_Default","axis":"horizontal","children":["info","book","links"]},
        {"id":"info","component":"LPText_Default","text":{"path":"title"}},
        {"id":"book","component":"LPButton_Default","label":"Book",
         "action":{"event":{"name":"item.book","context":{"z":1,"id":{"path":"id"},"_littlepress":{"handler":"host"}}}}},
        {"id":"links","component":"lp.stack","children":{"componentId":"link","path":"links"}},
        {"id":"link","component":"lp.list-row","title":{"path":"label"}},
        {"id":"cards","component":"lp.stack","children":{"componentId":"card","path":"/data/items"}},
        {"id":"card","component":"lp.card","children":["empty"]},
        {"id":"empty","component":"lp.button","label":"Open","action":{"event":{"name":"item.open"}}},
        {"id":"plain","component":"lp.button","label":"Plain","action":{"event":{"name":"plain","context":{"id":"x"}}}},
        {"id":"listed","component":"lp.stack","children":{"componentId":"listed_row","path":"/data/items"}},
        {"id":"listed_row","component":"LPListRow_Default","title":{"path":"title"},"tapAction":{"event":{"name":"item.open","context":{"id":{"path":"id"}}}}}
    ]"""
    private val composedData = """{"data":{"items":[
        {"id":"a","title":"First","links":[{"label":"Docs"}]},
        {"id":"b","title":"Second","links":[]},
        {"id":"c","title":"Third","links":[]}]}}"""

    @Test fun onlyNonListRowTemplatesMakeComposedRows() {
        val root = StaticSurfaceDecoder.decode(artifact(composedRows, composedData)).root
        val (rows, cards, plain, listed) = root.children
        assertEquals("LPStack_Default", rows.composedTemplate)
        assertEquals("lp.card", cards.composedTemplate)
        assertNull(listed.composedTemplate)
        assertFalse(rows.composedRow || cards.composedRow || plain.composedRow || listed.composedRow)
        val row = rows.children.first()
        assertTrue(row.composedRow && row.children.all { it.composedRow })
        assertTrue(cards.children.all { it.composedRow && it.children.single().composedRow })
        // A list-row template stays a list row even when it repeats inside a composed row.
        val links = row.children.last()
        assertTrue(links.composedRow)
        assertNull(links.composedTemplate)
        assertFalse(links.children.single().composedRow)
        assertTrue(listed.children.none { it.composedRow })
    }

    @Test fun linkedInlineSpansBindOnlyInTheDeclaredInlinePositions() {
        val link = """{"functionCall":{"call":"openUrl","args":{"url":"https://example.com/bill"}}}"""
        val input = artifact("""[
            {"id":"root","component":"LPStack_Default","children":["text","table","other"]},
            {"id":"text","component":"LPRichText_Default","role":"body","content":[{"text":"See "},{"text":"the bill","action":$link},{"text":" or "},{"text":"help","action":{"functionCall":{"call":"openUrl","args":{"url":"https://example.com/help"}}}}]},
            {"id":"table","component":"LPTable_Default","columns":[{"align":"start"},{"align":"end"}],"header":[[{"content":[{"text":"Plan"}]},{"content":[{"text":"Rules","action":$link}]}]],"rows":[[{"content":[{"text":"A"}]},{"content":[{"text":"Terms","action":$link}]}]]},
            {"id":"other","component":"LPCard_Default","note":{"text":"Not a span","action":$link},"children":[]}
        ]""")
        val state = StaticSurfaceDecoder.decodeState(input)
        val interactive = StaticSurfaceDecoder.prepare(state, preserveInteractions = true).root
        val text = checkNotNull(interactive.find("text"))
        assertEquals(setOf("content/1", "content/3"), text.actions.keys)
        assertEquals("openUrl", text.actions.getValue("content/1").name)
        assertEquals("https://example.com/help", text.actions.getValue("content/3").payload.text("url"))
        // Two links in one paragraph are two bindings with their own identity.
        assertNotEquals(text.actions.getValue("content/1").payload, text.actions.getValue("content/3").payload)
        assertEquals(setOf("header/0/1/content/0", "rows/0/1/content/0"), checkNotNull(interactive.find("table")).actions.keys)
        // An object with `text` and `action` outside an inline position is ordinary data.
        assertTrue(checkNotNull(interactive.find("other")).actions.isEmpty())

        // A read-only snapshot binds nothing but keeps each link as written, for its style,
        // and reports no unexecuted function for it.
        val snapshot = StaticSurfaceDecoder.prepare(state)
        val shown = checkNotNull(snapshot.root.find("text"))
        assertTrue(shown.actions.isEmpty())
        val span = (shown.props["content"] as JsonArray)[1] as JsonObject
        assertEquals("openUrl", ((span["action"] as JsonObject)["functionCall"] as JsonObject).string("call"))
        assertEquals(listOf("other"), snapshot.diagnostics.filter { it.code == "unsupported_function" }.map { it.componentId })
    }

    private fun StaticNode.find(sourceId: String): StaticNode? =
        if (this.sourceId == sourceId) this else children.firstNotNullOfOrNull { it.find(sourceId) }

    @Test fun composedRowActionStateIsKeyedByTheResolvedPayload() {
        val state = StaticSurfaceDecoder.decodeState(artifact(composedRows, composedData))
        fun ids(surface: StaticSurface, stack: Int, pick: (StaticNode) -> StaticNode) = surface.root.children[stack].children.map { pick(it).id }
        val surface = StaticSurfaceDecoder.prepare(state, preserveInteractions = true)
        // Sorted keys, `_littlepress` left out.
        assertEquals(listOf("""book@{"id":"a","z":1}""", """book@{"id":"b","z":1}""", """book@{"id":"c","z":1}"""),
            ids(surface, 0) { it.children[1] })
        // The row itself and an action with no payload keep the item pointer.
        assertEquals("row@/data/items/0", surface.root.children[0].children[0].id)
        assertEquals(listOf("empty@/data/items/0", "empty@/data/items/1", "empty@/data/items/2"), ids(surface, 1) { it.children.single() })
        // Outside composed rows nothing changes: list rows and static nodes keep their identity.
        assertEquals("plain", surface.root.children[2].id)
        assertEquals(listOf("listed_row@/data/items/0", "listed_row@/data/items/1", "listed_row@/data/items/2"), ids(surface, 3) { it })
        // A read-only snapshot resolves no actions and keeps the pointer.
        assertEquals("book@/data/items/0", StaticSurfaceDecoder.prepare(state).root.children[0].children[0].children[1].id)

        // Reorder the rows: each button keeps the id of its item, list rows follow the position.
        val items = A2uiPointer.read(state.dataModel, "/data/items") as JsonArray
        val reordered = StaticSurfaceDecoder.prepare(
            StaticSurfaceDecoder.updateData(state, "/data/items", JsonArray(listOf(items[2], items[0], items[1]))),
            preserveInteractions = true,
        )
        assertEquals(listOf("""book@{"id":"c","z":1}""", """book@{"id":"a","z":1}""", """book@{"id":"b","z":1}"""),
            ids(reordered, 0) { it.children[1] })
        assertEquals(listOf("listed_row@/data/items/0", "listed_row@/data/items/1", "listed_row@/data/items/2"), ids(reordered, 3) { it })
    }

    @Test fun onlyTheNodeATemplateExpandsToIsAComposedRowRoot() {
        val root = StaticSurfaceDecoder.decode(artifact(composedRows, composedData)).root
        val (rows, cards, plain, listed) = root.children
        assertTrue(rows.children.all { it.composedRowRoot } && cards.children.all { it.composedRowRoot })
        // Not its descendants, not the repeating container, not anything outside a template.
        assertTrue((rows.children + cards.children).flatMap { it.children }.none { it.composedRowRoot })
        assertFalse(root.composedRowRoot || rows.composedRowRoot || cards.composedRowRoot || plain.composedRowRoot)
        // A list-row template makes no composed row, also when it repeats inside one.
        assertTrue(listed.children.none { it.composedRowRoot })
        assertTrue(rows.children.first().children.last().children.single().let { !it.composedRowRoot && !it.composedRow })
    }

    @Test fun aRowTapActionResolvesAgainstItsItemAndKeysTheRowByWhatItSends() {
        val input = artifact("""[
            {"id":"root","component":"lp.stack","children":{"componentId":"row","path":"/data/items"}},
            {"id":"row","component":"LPStack_Default","axis":"horizontal","children":["name"],
             "tapAction":{"event":{"name":"item.open","context":{"id":{"path":"id"},"_littlepress":{"handler":"host"}}}}},
            {"id":"name","component":"LPText_Default","text":{"path":"title"}}
        ]""", """{"data":{"items":[{"id":"a","title":"First"},{"id":"b","title":"Second"}]}}""")
        val rows = WidgetSurfaceDecoder.decode(input).surface.root.children
        // R5 identity: component id + the canonical payload, so the state follows the item.
        assertEquals(listOf("""row@{"id":"a"}""", """row@{"id":"b"}"""), rows.map { it.id })
        val tap = rows[1].actions.getValue("tapAction")
        assertEquals("item.open", tap.name)
        assertEquals(buildJsonObject { put("id", "b") }, tap.payload)
        assertEquals("host", tap.metadata.string("handler"))
        assertTrue(rows.all { it.composedRowRoot && "tapAction" !in it.props })
        // A read-only snapshot drops the action, so a preview draws the row as before.
        assertTrue(StaticSurfaceDecoder.decode(input).root.children.all { it.actions.isEmpty() && "tapAction" !in it.props })
    }

    @Test fun anItemIdStillNamesAComposedRowAction() {
        val input = artifact("""[
            {"id":"root","component":"lp.stack","children":{"componentId":"row","path":"/data/items"}},
            {"id":"row","component":"lp.stack","axis":"horizontal","children":["book"]},
            {"id":"book","component":"lp.button","itemId":{"path":"id"},"action":{"event":{"name":"book","context":{"id":{"path":"id"}}}}}
        ]""", """{"data":{"items":[{"id":"a"},{"id":"b"}]}}""")
        assertEquals(listOf("book@a", "book@b"),
            WidgetSurfaceDecoder.decode(input).surface.root.children.map { it.children.single().id })
    }

    @Test fun canonicalJsonSortsKeysAtEveryLevel() {
        val value = Json.parseToJsonElement("""{"b":[{"y":2,"x":"q\"uote"},null,true,1.50],"a":{"d":{},"c":"é"}}""")
        assertEquals("""{"a":{"c":"é","d":{}},"b":[{"x":"q\"uote","y":2},null,true,1.50]}""", StaticSurfaceDecoder.canonicalJson(value))
    }
}
