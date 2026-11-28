package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.runtime.StaticNode
import ai.littlepress.sdk.runtime.WidgetSurfaceDecoder
import ai.littlepress.sdk.runtime.flag
import ai.littlepress.sdk.runtime.string
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * The shared form-progress cases from `ui-foundation/surface/contracts/fixtures/renderer/form-progress.json`,
 * synced here by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`: the required count, the field
 * a submit stops on and the submit button's state for each set of values. The Web renderer and
 * SwiftUI (`FormProgressConformanceTests.swift`) assert the same cases.
 */
class FormProgressConformanceTest {
    private val fixture = Json.parseToJsonElement(
        checkNotNull(javaClass.classLoader.getResourceAsStream("form-progress.json")) {
            "Missing synced Foundation fixture form-progress.json"
        }.bufferedReader().use { it.readText() },
    ).jsonObject
    private val formId = fixture.string("formId")!!

    private fun form(case: JsonObject): Pair<StaticNode, Boolean> {
        val messages = fixture.getValue("messages").jsonArray
        val create = messages.first().jsonObject.getValue("createSurface").jsonObject
        val model = create.getValue("dataModel").jsonObject
        val data = model.getValue("data").jsonObject
        val signup = JsonObject(data.getValue("signup").jsonObject + case.getValue("signup").jsonObject)
        val answerState = case.string("answerState") ?: "done"
        val updated = JsonObject(create + ("dataModel" to JsonObject(model +
            ("data" to JsonObject(data + ("signup" to signup))) +
            ("runtimeState" to JsonObject(mapOf("answerState" to JsonPrimitive(answerState)))))))
        val decoded = WidgetSurfaceDecoder.decode(artifact(listOf(JsonObject(messages.first().jsonObject + ("createSurface" to updated)))))
        return checkNotNull(decoded.surface.root.find(formId)) to (answerState == "streaming")
    }

    @Test
    fun everyCaseCountsTheRequiredFieldsAndStopsWhereWebDoes() {
        val cases = fixture.getValue("cases").jsonArray.map { it.jsonObject }
        assertTrue(cases.size >= 8)
        for (case in cases) {
            val name = case.string("name")!!
            val (form, streaming) = form(case)
            val validation = staticValidateForm(form)
            val available = formSubmitIsEnabled(interactive = true, disabled = form.props.flag("disabled") || streaming, hasSubmitAction = true)
            val submit = when (staticFormSubmitState(available, validation)) {
                StaticFormSubmitState.Unavailable -> "unavailable"
                StaticFormSubmitState.Incomplete -> "incomplete"
                StaticFormSubmitState.Ready -> "ready"
            }
            val expect = case.getValue("expect").jsonObject
            assertEquals(expect.getValue("requiredDone").jsonPrimitive.int, validation.requiredDone, name)
            assertEquals(expect.getValue("requiredTotal").jsonPrimitive.int, validation.requiredTotal, name)
            assertEquals(expect.string("firstInvalid"), validation.firstInvalid?.props?.string("fieldId"), name)
            assertEquals(expect.string("submit"), submit, name)
            // The refused submit reveals the same field.
            assertEquals(validation.firstInvalid?.id, firstInvalidField(form)?.id, name)
        }
    }

    @Test
    fun theProgressLineAndTheButtonDescriptionFollowTheSurfaceLanguage() {
        for (entry in fixture.getValue("copy").jsonArray.map { it.jsonObject }) {
            val done = entry.getValue("done").jsonPrimitive.int
            val total = entry.getValue("total").jsonPrimitive.int
            val locale = entry.string("locale")
            val copy = staticFormProgressCopy(done, total, locale)
            assertEquals(entry.string("shown"), copy.shown)
            assertEquals(entry.string("spoken"), copy.spoken)
            assertEquals(entry.string("left"), staticRequiredFieldsLeft(total - done, locale))
        }
    }

    @Test
    fun hiddenAndDisabledControlsAreNotCounted() {
        val base = fixture.getValue("cases").jsonArray.first().jsonObject
        val hidden = staticValidateForm(form(base).first).fields.map { it.node.props.string("fieldId") }
        assertEquals(listOf("name", "email", "date", "track", "site", "invoice", "terms"), hidden)
        val shown = JsonObject(base + ("signup" to buildJsonObject { put("invoice", true) }))
        val fields = staticValidateForm(form(shown).first).fields.map { it.node.props.string("fieldId") }
        assertEquals(listOf("name", "email", "date", "track", "site", "invoice", "company", "terms"), fields)
    }

    @Test
    fun aControlItsAuthorDisabledIsNotMarkedRequiredButAHeldOneIs() {
        val base = fixture.getValue("cases").jsonArray.first().jsonObject
        val (form, _) = form(base)
        fun all(node: StaticNode): List<StaticNode> = listOf(node) + node.children.flatMap(::all)
        val marked = all(form).filter { staticRequiredShown(it.props) }.map { it.props.string("fieldId") }
        // The referral code is `required disabled`: neither counted nor marked.
        assertEquals(listOf("name", "email", "date", "track", "company", "terms"), marked)
        assertEquals("Referral code", staticFieldAccessibleName("Referral code", staticRequiredShown(all(form).single { it.props.string("fieldId") == "code" }.props)))
        // Streaming holds the controls without changing their own `disabled`, so the marks stay.
        val (streaming, held) = form(JsonObject(base + ("answerState" to JsonPrimitive("streaming"))))
        assertTrue(held)
        assertTrue(staticRequiredShown(all(streaming).single { it.props.string("fieldId") == "name" }.props))
    }

    private fun artifact(messages: List<JsonElement>): String {
        val create = messages.first().jsonObject.getValue("createSurface").jsonObject
        return buildJsonObject {
            put("surface_id", create.getValue("surfaceId"))
            putJsonObject("catalog") { put("id", create.getValue("catalogId")) }
            putJsonObject("protocol") {
                put("version", "v1.0")
                put("schema", "agent_to_renderer")
                put("schema_commit", "05437cb7283a5f6e09eec4c4cd627d3f88072e48")
                put("media_type", "application/a2ui+json")
            }
            put("messages", JsonArray(messages))
        }.toString()
    }

    private fun StaticNode.find(sourceId: String): StaticNode? =
        if (this.sourceId == sourceId) this else children.firstNotNullOfOrNull { it.find(sourceId) }
}
