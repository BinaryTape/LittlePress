package ai.littlepress.sdk.compose.appearance

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.double
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * The shared appearance cases from `ui-foundation/surface/contracts/fixtures/renderer/appearance.json`, synced
 * here by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`. The Web renderer asserts the same
 * cases (`test/appearance.test.mjs`), so a Host's theme resolves to the same values on both.
 */
class AppearanceConformanceTest {
    private fun resource(name: String): JsonObject = Json.parseToJsonElement(
        checkNotNull(javaClass.classLoader.getResourceAsStream(name)) { "Missing synced Foundation fixture $name" }
            .bufferedReader().use { it.readText() },
    ).jsonObject

    private val fixture = resource("appearance.json")
    private val presets = resource("theme-presets.json").getValue("presets").jsonObject

    private fun mergePatch(target: JsonElement?, patch: JsonElement): JsonElement {
        if (patch !is JsonObject) return patch
        val result = LinkedHashMap((target as? JsonObject) ?: emptyMap())
        for ((key, value) in patch) {
            if (value is JsonNull) result.remove(key) else result[key] = mergePatch(result[key], value)
        }
        return JsonObject(result)
    }

    private fun themeOf(reference: JsonElement): Theme =
        if (reference is JsonPrimitive) Theme(presets.getValue(reference.content).jsonObject)
        else Theme(mergePatch(presets.getValue(reference.jsonObject.getValue("base").jsonPrimitive.content), reference.jsonObject.getValue("patch")).jsonObject)

    private fun problem(o: JsonObject) = AppearanceProblem(
        path = o.getValue("path").jsonPrimitive.content,
        code = o.getValue("code").jsonPrimitive.content,
        against = (o["against"] as? JsonPrimitive)?.content,
        ratio = (o["ratio"] as? JsonPrimitive)?.double,
        minimum = (o["minimum"] as? JsonPrimitive)?.double,
    )

    @Test
    fun theShippedPresetsAreTheFoundationExport() {
        assertEquals(presets.keys.toList(), ThemePresets.all.keys.toList())
        for ((id, theme) in ThemePresets.all) assertEquals(presets.getValue(id), theme.json, id)
    }

    @Test
    fun themeChecksMatchTheSharedCases() {
        for (case in fixture.getValue("themeChecks").jsonArray.map { it.jsonObject }) {
            val theme = mergePatch(presets.getValue(case.getValue("base").jsonPrimitive.content), case.getValue("patch"))
            val expected = case.getValue("problems").jsonArray.map { problem(it.jsonObject) }
            assertEquals(expected, checkTheme(theme), case.getValue("name").jsonPrimitive.content)
        }
    }

    @Test
    fun completionMatchesTheSharedCases() {
        for (case in fixture.getValue("completion").jsonArray.map { it.jsonObject }) {
            val name = case.getValue("name").jsonPrimitive.content
            val complete = completeTheme(Theme(mergePatch(presets.getValue(case.getValue("base").jsonPrimitive.content), case.getValue("patch")).jsonObject))
            val mode = if (case.getValue("mode").jsonPrimitive.content == "dark") complete.dark else complete.light
            val expect = case.getValue("expect").jsonObject
            assertEquals(expect.getValue("color").jsonObject.mapValues { it.value.jsonPrimitive.content }, mode.color, "$name color")
            assertEquals(expect.getValue("controlColor").jsonObject.mapValues { it.value.jsonPrimitive.content }, mode.controlColor, "$name controlColor")
            val shadow = expect.getValue("shadow").jsonObject
            fun layers(key: String) = shadow.getValue(key).jsonArray.map {
                val l = it.jsonObject
                ShadowLayer(l.getValue("x").jsonPrimitive.double, l.getValue("y").jsonPrimitive.double, l.getValue("blur").jsonPrimitive.double,
                    l.getValue("spread").jsonPrimitive.double, l.getValue("color").jsonPrimitive.content)
            }
            assertEquals(layers("card"), mode.shadowCard, "$name shadow card")
            assertEquals(layers("controlTab"), mode.shadowControlTab, "$name shadow controlTab")
            val controls = expect.getValue("controls").jsonObject
            assertEquals(controls.getValue("tabs").jsonPrimitive.content, complete.controls.tabs, name)
            assertEquals(controls.getValue("tabsFullWidth").jsonPrimitive.boolean, complete.controls.tabsFullWidth, name)
            assertEquals(controls.getValue("fields").jsonPrimitive.content, complete.controls.fields, name)
        }
    }

    @Test
    fun textScaleFollowsTheSharedCurve() {
        val table = fixture.getValue("textScale").jsonObject
        val sizes = table.getValue("sizes").jsonArray.map { it.jsonPrimitive.double }
        val scales = table.getValue("scales").jsonArray.map { it.jsonPrimitive.double }
        val expect = table.getValue("expect").jsonArray
        scales.forEachIndexed { row, scale ->
            sizes.forEachIndexed { column, size ->
                assertEquals(expect[row].jsonArray[column].jsonPrimitive.double, TextScaleCurve.scale(size, scale), "$size at $scale")
            }
        }
    }

    @Test
    fun resolutionMatchesTheSharedCases() {
        for (case in fixture.getValue("resolution").jsonArray.map { it.jsonObject }) {
            val name = case.getValue("name").jsonPrimitive.content
            val a = case.getValue("appearance").jsonObject
            val s = case.getValue("system").jsonObject
            fun bool(o: JsonObject, key: String) = (o[key] as? JsonPrimitive)?.booleanOrNull
            val appearance = Appearance(
                theme = a["theme"]?.let(::themeOf),
                colorMode = (a["colorMode"] as? JsonPrimitive)?.content?.let { ColorMode.valueOf(it.replaceFirstChar(Char::uppercase)) },
                textScale = (a["textScale"] as? JsonPrimitive)?.doubleOrNull?.toFloat(),
                contrast = (a["contrast"] as? JsonPrimitive)?.content?.let { Contrast.valueOf(it.replaceFirstChar(Char::uppercase)) },
                boldText = bool(a, "boldText"),
                reducedMotion = bool(a, "reducedMotion"),
                minTouchTarget = (a["minTouchTarget"] as? JsonPrimitive)?.doubleOrNull?.toFloat(),
            )
            val system = SystemAppearance(
                dark = bool(s, "dark") ?: false,
                textScale = (s["textScale"] as? JsonPrimitive)?.doubleOrNull ?: 1.0,
                highContrast = bool(s, "highContrast") ?: false,
                boldText = bool(s, "boldText") ?: false,
                reducedMotion = bool(s, "reducedMotion") ?: false,
            )
            val platform = when (case.getValue("platform").jsonPrimitive.content) {
                "web" -> AppearancePlatform.Web
                "ios" -> AppearancePlatform.Ios
                else -> AppearancePlatform.Android
            }
            // `fallbackTheme`: the theme in use before this change (a provider passes it back in).
            val result = resolveAppearance(appearance, system, platform, fallbackTheme = case["fallbackTheme"]?.let(::themeOf))
            val r = result.resolved
            val expect = case.getValue("expect").jsonObject
            assertEquals(expect.getValue("themeId").jsonPrimitive.content, r.themeId, "$name themeId")
            assertEquals(expect.getValue("mode").jsonPrimitive.content == "dark", r.dark, "$name mode")
            assertEquals(expect.getValue("contrast").jsonPrimitive.content == "high", r.highContrast, "$name contrast")
            assertEquals(expect.getValue("textScale").jsonPrimitive.double, r.textScale, "$name textScale")
            assertEquals(expect.getValue("boldText").jsonPrimitive.boolean, r.boldText, "$name boldText")
            assertEquals(expect.getValue("reducedMotion").jsonPrimitive.boolean, r.reducedMotion, "$name reducedMotion")
            assertEquals(expect.getValue("minTouchTarget").jsonPrimitive.double, r.minTouchTarget, "$name minTouchTarget")
            assertEquals(expect.getValue("weights").jsonObject.mapValues { it.value.jsonPrimitive.int }, r.type.mapValues { it.value.weight }, "$name weights")
            assertEquals(expect.getValue("color").jsonObject.mapValues { it.value.jsonPrimitive.content }, r.color, "$name color")
            assertEquals(expect.getValue("controlColor").jsonObject.mapValues { it.value.jsonPrimitive.content }, r.controlColor, "$name controlColor")
            assertEquals(expect.getValue("problems").jsonArray.map { problem(it.jsonObject) }, result.problems, "$name problems")
            assertEquals(numbersAsDoubles(expect.getValue("aegis")), numbersAsDoubles(r.aegisAppearanceJson()), "$name aegis")
        }
    }

    /** JSON numbers compared by value, so Web's `128` and Kotlin's `128.0` are equal. */
    private fun numbersAsDoubles(element: JsonElement): Any? = when (element) {
        is JsonObject -> element.mapValues { numbersAsDoubles(it.value) }
        is JsonArray -> element.map(::numbersAsDoubles)
        is JsonPrimitive -> if (element.isString) element.content else element.booleanOrNull ?: element.doubleOrNull
    }
}
