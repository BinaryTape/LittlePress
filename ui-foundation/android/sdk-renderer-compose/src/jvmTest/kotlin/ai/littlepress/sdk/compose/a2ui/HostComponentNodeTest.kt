package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.export.WidgetAction
import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.WidgetSurfaceDecoder
import androidx.compose.runtime.AbstractApplier
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Composition
import androidx.compose.runtime.MonotonicFrameClock
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.Stable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Modifier
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** A Widget carrying a declared Host component node (`host-component.json`, shared with Web and SwiftUI). */
class HostComponentNodeTest {
    private val fixture: JsonObject =
        Json.parseToJsonElement(requireNotNull(javaClass.getResource("/host-component.json")).readText()).jsonObject

    private fun flatten(node: StaticNode): List<StaticNode> = listOf(node) + node.children.flatMap(::flatten)

    @Test
    fun aHostNodeDecodesBesideTheRestOfTheSurface() {
        val state = WidgetSurfaceDecoder.decode(fixture.getValue("artifact").toString())
        val nodes = flatten(state.surface.root)
        val name = fixture.getValue("host_component").jsonPrimitive.content
        val host = nodes.single { it.component == name }

        assertEquals(fixture.getValue("host_node_id").jsonPrimitive.content, host.id)
        assertTrue(nodes.size >= 3, "the title beside the Host node is kept: ${nodes.map { it.component }}")
        // An extension registered for the name reads the props and the action context resolved.
        assertEquals(fixture.getValue("resolved_props"), host.props.getValue("props"))
        assertEquals(
            fixture.getValue("fallback_text").jsonPrimitive.content,
            host.props.getValue("fallback").jsonObject.getValue("text").jsonPrimitive.content,
        )
        // The actions are bound (below), not kept as a resolved value.
        assertTrue("actions" !in host.props)
        assertEquals("SKU-1", host.actions.getValue("group_buy.join").payload.getValue("sku_id").jsonPrimitive.content)
    }

    private fun node(component: String, fallback: JsonObject?): StaticNode = StaticNode(
        id = "n",
        component = component,
        props = if (fallback == null) JsonObject(emptyMap()) else JsonObject(mapOf("fallback" to fallback)),
        children = emptyList(),
    )

    private fun strategy(value: String) = JsonObject(mapOf("strategy" to JsonPrimitive(value), "text" to JsonPrimitive("Open the app.")))

    @Test
    fun aHostNodeWithoutARendererDrawsWhatWebDraws() {
        val state = WidgetSurfaceDecoder.decode(fixture.getValue("artifact").toString())
        val host = flatten(state.surface.root).single { it.component.startsWith("host:") }

        assertEquals(UnregisteredDraw.FallbackText, unregisteredDraw(host))
        assertEquals(UnregisteredDraw.Hidden, unregisteredDraw(node("host:acme.card", strategy("hide"))))
        // Web's withFallback(..., null) draws nothing for render_degraded on a Host node.
        assertEquals(UnregisteredDraw.Hidden, unregisteredDraw(node("host:acme.card", strategy("render_degraded"))))
        // Only host: nodes honour a fallback; without one, the unsupported line, as on Web.
        assertEquals(UnregisteredDraw.Unsupported, unregisteredDraw(node("acme.card", strategy("replace_with_text"))))
        assertEquals(UnregisteredDraw.Unsupported, unregisteredDraw(node("host:acme.card", null)))
    }

    private fun interactiveHost(): StaticNode {
        return flatten(WidgetSurfaceDecoder.decode(fixture.getValue("artifact").toString()).surface.root)
            .single { it.component.startsWith("host:") }
    }

    @Test
    fun aHostNodeBindsEachDeclaredActionUnderItsName() {
        val host = interactiveHost()
        val binding = host.actions.getValue("group_buy.join")

        assertEquals(setOf("group_buy.join"), host.actions.keys)
        assertEquals("SKU-1", binding.payload.getValue("sku_id").jsonPrimitive.content)
        assertEquals("host", binding.metadata.getValue("handler").jsonPrimitive.content)
        assertTrue("group_buy.join" in host.declaredActions)
    }

    @Test
    fun anActionWhoseEventNameDiffersFromItsKeyIsDropped() {
        val artifact = fixture.getValue("artifact").toString().replace(
            "\"event\":{\"name\":\"group_buy.join\"",
            "\"event\":{\"name\":\"admin.delete_all\"",
        )
        val host = flatten(WidgetSurfaceDecoder.decode(artifact).surface.root)
            .single { it.component.startsWith("host:") }

        assertTrue(host.actions.isEmpty(), "${host.actions}")
    }

    @Test
    fun aRegisteredRendererGetsResolvedPropsAndAHandlerThatSendsTheAction() {
        val host = interactiveHost()
        val sent = mutableListOf<WidgetAction>()
        val context = StaticRenderContext(surfaceId = "s", onAction = { sent += it }, interactive = true)

        val props = hostComponentProps(host, host.component, context)
        props.actions.getValue("group_buy.join")()

        assertEquals(fixture.getValue("resolved_props"), props.props)
        assertEquals(fixture.getValue("host_node_id").jsonPrimitive.content, props.id)
        assertEquals("Group buy", props.accessibilityLabel)
        assertEquals(false, props.streaming)
        assertEquals(listOf("group_buy.join"), sent.map { it.name })
        assertEquals("SKU-1", sent.single().payload.getValue("sku_id").jsonPrimitive.content)
    }

    @Test
    fun aReadOnlySurfaceGivesTheRendererNoActions() {
        val host = interactiveHost()

        assertTrue(hostComponentProps(host, host.component, StaticRenderContext(surfaceId = "s")).actions.isEmpty())
    }

    @Test
    fun aBadNameIsSkippedNotThrownSoItsNodesDrawTheFallback() {
        val renderer: HostComponentRenderer = { _, _ -> }
        val skipped = mutableListOf<String>()

        val extension = hostComponents(
            mapOf("LPText_Default" to renderer, "host:Acme.x" to renderer, "host:acme.ok" to renderer),
            onSkippedName = { skipped += it },
        )

        assertEquals(setOf("host:acme.ok"), extension.components.keys)
        assertEquals(listOf("LPText_Default", "host:Acme.x"), skipped)
    }

    private fun host(change: (JsonObject) -> JsonObject): StaticNode {
        val artifact = fixture.getValue("artifact").jsonObject
        val messages = artifact.getValue("messages").jsonArray
        val create = messages[0].jsonObject.getValue("createSurface").jsonObject
        val components = create.getValue("components").jsonArray.map {
            val component = it.jsonObject
            if (component["component"]?.jsonPrimitive?.content?.startsWith("host:") == true) change(component) else component
        }
        val changed = JsonObject(artifact + ("messages" to JsonArray(listOf(JsonObject(messages[0].jsonObject +
            ("createSurface" to JsonObject(create + ("components" to JsonArray(components)))))))))
        return flatten(WidgetSurfaceDecoder.decode(changed.toString()).surface.root).single { it.component.startsWith("host:") }
    }

    private fun JsonObject.with(key: String, value: JsonElement) = JsonObject(this + (key to value))

    private fun event(name: String) = Json.parseToJsonElement("""{"event":{"name":"$name","context":{"sku_id":{"path":"/data/v4"}}}}""")

    @Test
    fun propsAndActionsNamedPathOrCallAreKeptOneByOne() {
        val node = host { component ->
            val props = component.getValue("props").jsonObject
                .with("path", JsonPrimitive("/a/b"))
                .with("call", JsonPrimitive("x"))
            component.with("props", props).with(
                "actions",
                JsonObject(mapOf("call" to event("call"), "message" to event("message"))),
            )
        }

        val props = node.props.getValue("props").jsonObject
        assertEquals(JsonPrimitive("/a/b"), props["path"])
        assertEquals(JsonPrimitive("x"), props["call"])
        assertEquals(JsonPrimitive("Tea set"), props["title"])
        assertEquals(setOf("call", "message"), node.actions.keys)
    }

    @Test
    fun aPropWhoseBindingHasNoValueIsLeftOutAsOnWeb() {
        val node = host { component ->
            component.with("props", component.getValue("props").jsonObject.with("price", Json.parseToJsonElement("""{"path":"/data/missing"}""")))
        }

        assertTrue("price" !in node.props.getValue("props").jsonObject)
    }

    @Test
    fun aTopLevelActionOrAnEmptyKeyOnAHostNodeBindsNothing() {
        val node = host { component ->
            component.with("action", Json.parseToJsonElement("""{"event":{"name":"admin.delete_all"}}"""))
                .with("actions", JsonObject(mapOf("action" to event("admin.delete_all"), "" to event(""))))
        }

        assertTrue(node.actions.isEmpty(), "${node.actions}")
        assertTrue(node.declaredActions.isEmpty(), "${node.declaredActions}")
    }

    @Test
    fun aNodeWithSeveralActionsGetsAHandlerForEach() {
        val node = host { component -> component.with("actions", JsonObject(mapOf("group_buy.join" to event("group_buy.join"), "group_buy.share" to event("group_buy.share")))) }
        val sent = mutableListOf<String>()
        val context = StaticRenderContext(surfaceId = "s", onAction = { sent += it.name }, interactive = true)

        val actions = hostComponentProps(node, node.component, context).actions
        actions.getValue("group_buy.share")()
        actions.getValue("group_buy.join")()

        assertEquals(setOf("group_buy.join", "group_buy.share"), actions.keys)
        assertEquals(listOf("group_buy.share", "group_buy.join"), sent)
    }

    @Test
    fun whileStreamingTheActionIsDisabledAndInert() {
        val host = interactiveHost()
        val sent = mutableListOf<WidgetAction>()
        val context = StaticRenderContext(surfaceId = "s", onAction = { sent += it }, interactive = true)
            .also { it.answerStreaming = true }

        val props = hostComponentProps(host, host.component, context)
        val join = props.actions.getValue("group_buy.join")
        join()

        assertTrue(props.streaming)
        assertEquals(false, join.enabled)
        assertEquals(false, join.pending)
        assertTrue(sent.isEmpty())
    }

    @Test
    fun propsWithTheSameValuesAreEqualSoTheRendererCanSkip() {
        val host = interactiveHost()
        val context = StaticRenderContext(surfaceId = "s", interactive = true)

        assertEquals(hostComponentProps(host, host.component, context), hostComponentProps(host, host.component, context))
        val built = HostComponentProps("offer", "host:acme.card", JsonObject(emptyMap()), emptyMap(), streaming = false, accessibilityLabel = null)
        assertEquals("offer", built.id)
    }

    @Test
    fun numericAccessibilityLabelStringifiesAsOnWeb() {
        val cases = listOf(
            129.0 to "129",
            82.4 to "82.4",
            -0.0 to "0",
            1e-6 to "0.000001",
            1e-7 to "1e-7",
            1e20 to "100000000000000000000",
            1e21 to "1e+21",
        )
        for ((number, expected) in cases) {
            val node = host { component ->
                component.with("accessibility", JsonObject(mapOf("label" to JsonPrimitive(number))))
            }
            val props = hostComponentProps(node, node.component, StaticRenderContext(surfaceId = "s"))
            assertEquals(expected, props.accessibilityLabel)
        }
    }

    @Stable
    private class RenderRecorder {
        var count: Int = 0
        var action: HostComponentAction? = null
    }

    @Composable
    private fun SkippableHostCard(props: HostComponentProps, recorder: RenderRecorder) {
        recorder.count += 1
        recorder.action = props.actions.getValue("group_buy.join")
    }

    @Test
    fun aSkippedHostRendererStillSendsTheLatestActionPayload() = runBlocking {
        val first = interactiveHost()
        val second = flatten(
            WidgetSurfaceDecoder.decode(
                fixture.getValue("artifact").toString().replace("\"SKU-1\"", "\"SKU-2\"")
            ).surface.root
        ).single { it.component.startsWith("host:") }

        val sent = mutableListOf<WidgetAction>()
        val context = StaticRenderContext(surfaceId = "s", onAction = { sent += it }, interactive = true)
        val recorder = RenderRecorder()
        val extension = hostComponents(
            mapOf(first.component to { props, _ -> SkippableHostCard(props, recorder) })
        )
        val adapter = extension.components.getValue(first.component)
        val currentNode = mutableStateOf(first)
        val frameClock = object : MonotonicFrameClock {
            override suspend fun <R> withFrameNanos(onFrame: (frameTimeNanos: Long) -> R): R {
                yield()
                return onFrame(0L)
            }
        }
        val recomposer = Recomposer(coroutineContext + frameClock)
        val applier = object : AbstractApplier<Unit>(Unit) {
            override fun insertTopDown(index: Int, instance: Unit) = Unit
            override fun insertBottomUp(index: Int, instance: Unit) = Unit
            override fun remove(index: Int, count: Int) = Unit
            override fun move(from: Int, to: Int, count: Int) = Unit
            override fun onClear() = Unit
        }
        val composition = Composition(applier, recomposer)
        val job = launch(frameClock) { recomposer.runRecomposeAndApplyChanges() }
        try {
            yield()
            composition.setContent {
                adapter.Render(currentNode.value, Modifier, context)
            }
            assertEquals(1, recorder.count)

            // Only the action payload changed ("SKU-1" -> "SKU-2"); props stay equal so Compose skips.
            currentNode.value = second
            Snapshot.sendApplyNotifications()
            yield()
            yield()

            assertEquals(1, recorder.count, "Host renderer should skip when only the action payload changed")
            requireNotNull(recorder.action)()
            assertEquals(listOf("SKU-2"), sent.map { it.payload.getValue("sku_id").jsonPrimitive.content })
        } finally {
            composition.dispose()
            recomposer.cancel()
            job.cancel()
        }
    }
}
