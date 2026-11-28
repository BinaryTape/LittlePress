package ai.littlepress.sdk.export

import ai.littlepress.sdk.export.a2ui.A2uiIssueKind
import ai.littlepress.sdk.export.a2ui.A2uiPointer
import ai.littlepress.sdk.export.a2ui.A2uiStateMachine
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The Compose-side decoder folds Foundation's public contract fixture. Private
 * Atlas and Playground examples have their own integration coverage.
 */
class A2uiSurfaceStateTest {

    private data class GoldenExpectation(
        val fileName: String,
        val surfaceId: String,
        val rootComponent: String,
    )

    private val goldenFixtures = listOf(
        GoldenExpectation("surface-artifact.json", "surface_restaurant_001", "lp.stack"),
    )

    @Test
    fun foldsEveryGoldenFixtureIntoARenderableSurface() {
        for (expectation in goldenFixtures) {
            val messages = A2uiStateMachine.readMessages(loadFoundationFixture(expectation.fileName))
            assertTrue("${expectation.fileName} must carry messages", messages.isNotEmpty())
            val state = A2uiStateMachine.fold(messages)

            assertEquals(expectation.fileName, expectation.surfaceId, state.surfaceId)
            assertTrue("${expectation.fileName} must be renderable", state.renderable)
            assertTrue("${expectation.fileName} must fold without issues", state.issues.isEmpty())
            val root = state.components[state.rootComponentId]
            assertEquals(
                expectation.fileName,
                expectation.rootComponent,
                root?.get("component")?.jsonPrimitive?.content,
            )
            // Every child id referenced anywhere must resolve in the flat table.
            for ((id, component) in state.components) {
                val children = component["children"] ?: continue
                if (children is kotlinx.serialization.json.JsonArray) {
                    for (child in children) {
                        val childId = (child as? JsonPrimitive)?.takeIf { it.isString }?.content ?: continue
                        assertTrue("$id references missing child $childId", childId in state.components)
                    }
                }
            }
        }
    }

    @Test
    fun localArtifactIdentityMustMatchItsCreateMessage() {
        val invalid = loadFoundationFixture("surface-artifact.json").replaceFirst(
            "\"surface_id\": \"surface_restaurant_001\"",
            "\"surface_id\": \"surface_other\"",
        )

        assertTrue(A2uiStateMachine.readMessages(invalid).isEmpty())
    }

    @Test
    fun bindingPathsResolveAgainstTheDataModel() {
        val messages = A2uiStateMachine.readMessages(loadFoundationFixture("surface-artifact.json"))
        val state = A2uiStateMachine.fold(messages)
        val title = checkNotNull(state.components["title"])

        assertEquals(
            "Three dinner times are available",
            A2uiStateMachine.resolveString(title["text"], state.dataModel),
        )
    }

    @Test
    fun updateDataModelWritesAndDeletesThroughThePointer() {
        val base = A2uiStateMachine.readMessages(loadFoundationFixture("surface-artifact.json"))
        val update = Json.parseToJsonElement(
            """
            {"version":"v1.0","updateDataModel":{"surfaceId":"surface_restaurant_001","path":"/data/title","value":"Partial update"}}
            """.trimIndent(),
        ).jsonObject
        val removal = Json.parseToJsonElement(
            """
            {"version":"v1.0","updateDataModel":{"surfaceId":"surface_restaurant_001","path":"/data/subtitle","value":null}}
            """.trimIndent(),
        ).jsonObject

        val state = A2uiStateMachine.fold(base + listOf(update, removal))

        assertTrue(state.issues.isEmpty())
        assertEquals(
            "Partial update",
            A2uiPointer.read(state.dataModel, "/data/title")?.jsonPrimitive?.content,
        )
        assertNull(A2uiPointer.read(state.dataModel, "/data/subtitle"))
    }

    @Test
    fun createSurfaceMayArriveBeforeItsStreamedComponents() {
        val create = Json.parseToJsonElement(
            """
            {"version":"v1.0","createSurface":{"surfaceId":"surface_streaming","dataModel":{"data":{"title":"Streaming"}}}}
            """.trimIndent(),
        ).jsonObject
        val update = Json.parseToJsonElement(
            """
            {"version":"v1.0","updateComponents":{"surfaceId":"surface_streaming","components":[{"id":"root","component":"LPStack_Default","children":["title"]},{"id":"title","component":"LPText_Default","text":{"path":"/data/title"}}]}}
            """.trimIndent(),
        ).jsonObject

        val created = A2uiStateMachine.fold(listOf(create))
        assertFalse(created.renderable)
        assertNull(created.rootComponentId)

        val updated = A2uiStateMachine.fold(listOf(update), previous = created)
        assertTrue(updated.renderable)
        assertEquals("root", updated.rootComponentId)
    }

    @Test
    fun duplicateCreateAndAgentFunctionCallsRespectTheCatalogBoundary() {
        val base = A2uiStateMachine.readMessages(loadFoundationFixture("surface-artifact.json"))
        val duplicate = Json.parseToJsonElement(
            """
            {"version":"v1.0","createSurface":{"surfaceId":"surface_second"}}
            """.trimIndent(),
        ).jsonObject
        val call = Json.parseToJsonElement(
            """
            {"version":"v1.0","callRendererFunction":{"functionCallId":"call-1","callFunction":{"call":"formatDuration","catalogId":"https://littlepress.ai/a2ui/v1_0/atlas-catalog.json","args":{"seconds":61}}}}
            """.trimIndent(),
        ).jsonObject
        val response = Json.parseToJsonElement(
            """
            {"version":"v1.0","agentFunctionResponse":{"functionCallId":"agent-1","value":{"ok":true}}}
            """.trimIndent(),
        ).jsonObject

        val state = A2uiStateMachine.fold(base + listOf(duplicate, call, response))

        assertEquals("surface_restaurant_001", state.surfaceId)
        assertEquals(
            listOf(A2uiIssueKind.DUPLICATE_SURFACE, A2uiIssueKind.FUNCTION_NOT_ALLOWED),
            state.issues.map { it.kind },
        )
        assertEquals("agent-1", state.agentFunctionResponses.single()["functionCallId"]?.jsonPrimitive?.content)
    }

    @Test
    fun misroutedAndPrematureMessagesAreReportedNotApplied() {
        val base = A2uiStateMachine.readMessages(loadFoundationFixture("surface-artifact.json"))
        val misrouted = Json.parseToJsonElement(
            """
            {"version":"v1.0","updateDataModel":{"surfaceId":"someone_else","path":"/data/x","value":1}}
            """.trimIndent(),
        ).jsonObject

        val premature = A2uiStateMachine.fold(listOf(misrouted))
        assertEquals(A2uiIssueKind.NO_SURFACE, premature.issues.single().kind)

        val state = A2uiStateMachine.fold(base + listOf(misrouted))
        assertEquals(A2uiIssueKind.SURFACE_MISMATCH, state.issues.single().kind)
        assertEquals(base.size.toLong(), state.appliedMessageCount.toLong())
    }

    @Test
    fun deleteSurfaceEmptiesTheRuntimeAndRejectsLaterUpdates() {
        val base = A2uiStateMachine.readMessages(loadFoundationFixture("surface-artifact.json"))
        val delete = Json.parseToJsonElement(
            """
            {"version":"v1.0","deleteSurface":{"surfaceId":"surface_restaurant_001"}}
            """.trimIndent(),
        ).jsonObject
        val late = Json.parseToJsonElement(
            """
            {"version":"v1.0","updateDataModel":{"surfaceId":"surface_restaurant_001","path":"/data/x","value":1}}
            """.trimIndent(),
        ).jsonObject

        val state = A2uiStateMachine.fold(base + listOf(delete, late))

        assertTrue(state.deleted)
        assertFalse(state.renderable)
        assertTrue(state.components.isEmpty())
        assertEquals(A2uiIssueKind.DELETED_SURFACE, state.issues.single().kind)
    }

    private fun loadFoundationFixture(fileName: String): String {
        val classLoader = checkNotNull(javaClass.classLoader) { "Missing test classloader" }
        return checkNotNull(classLoader.getResourceAsStream(fileName)) {
            "Missing bundled Foundation fixture: $fileName"
        }
            .bufferedReader()
            .use { it.readText() }
    }
}
